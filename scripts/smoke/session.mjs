// Session lifecycle: exe resolution, process, close request, CDP connection (moved out of real-smoke.mjs).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { refreshLibrary } from './helpers.mjs';
import { AUDIO_TRACKER_SCRIPT, INIT_SCRIPT } from './hooks.mjs';
import {
  attachedAfterLoad as wasLoadedAtAttach,
  isAppPageUrl,
  makeProbeNonce,
  parseCloseOutput,
  probeText,
  recordConsoleMessage,
  sleep,
} from './pure.mjs';

/**
 * If `BS_EXE` is given, only that one (an error if missing: an explicitly requested exe is never silently replaced by another exe);
 * if not given, the newest among `CARGO_TARGET_DIR/release` and `repo/target/release`.
 */
export function resolveExe(env, repo) {
  if (env.BS_EXE) {
    if (!fs.existsSync(env.BS_EXE)) throw new Error(`BS_EXE does not exist: ${env.BS_EXE}`);
    return env.BS_EXE;
  }
  const candidates = [
    ...(env.CARGO_TARGET_DIR
      ? [path.join(env.CARGO_TARGET_DIR, 'release', 'booksmith-tauri.exe')]
      : []),
    path.join(repo, 'target', 'release', 'booksmith-tauri.exe'),
  ];
  return (
    candidates
      .filter((candidate) => fs.existsSync(candidate))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] ?? candidates[0]
  );
}

// ---------------------------------------------------------------- test root

/** The repo root (`scripts/smoke/` two directories up); the default test root is the `target` here. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * `BOOKSMITH_TEST_ROOT` is read only at process start; the test hooks
 * (`test_register_book`/`test_register_folder`) accept only paths under this root.
 * The harness default is the repo `target/` folder (the corpus and `smoke-tmp*` are here);
 * if `BS_TEST_ROOT` is given, that is used.
 */
export const DEFAULT_TEST_ROOT = path.join(REPO_ROOT, 'target');

/** The test root in `vars`: `BS_TEST_ROOT` -> a ready `BOOKSMITH_TEST_ROOT` -> `target/`. */
export function testRoot(vars = {}) {
  const override = typeof vars?.BS_TEST_ROOT === 'string' ? vars.BS_TEST_ROOT.trim() : '';
  if (override !== '') return path.resolve(override);
  const existing =
    typeof vars?.BOOKSMITH_TEST_ROOT === 'string' ? vars.BOOKSMITH_TEST_ROOT.trim() : '';
  if (existing !== '') return path.resolve(existing);
  return DEFAULT_TEST_ROOT;
}

/** Is `candidate` under `root`? Case-insensitive on Windows; the boundary is `\` (target2 != target). */
function isUnderTestRoot(candidate, root) {
  const normalize = (value) => {
    let out = path.resolve(value);
    while (out.length > path.parse(out).root.length && /[\\/]$/.test(out)) out = out.slice(0, -1);
    return out.toLowerCase();
  };
  const child = normalize(candidate);
  const parent = normalize(root);
  if (child === parent) return true;
  return child.startsWith(parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`);
}

/** An explicitly given test root must be a local, existing folder (grants.rs ignores a network/device root). */
function assertLocalTestRoot(root) {
  if (/^[\\/]{2}/.test(root)) throw new Error(`test kökü ağ yolu olamaz: ${root}`);
  if (path.parse(root).root.toLowerCase() === root.toLowerCase())
    throw new Error(`test kökü sürücü kökü olamaz: ${root}`);
  let stat;
  try {
    stat = fs.statSync(root);
  } catch {
    throw new Error(`test kökü bulunamadı: ${root} (BOOKSMITH_TEST_ROOT)`);
  }
  if (!stat.isDirectory()) throw new Error(`test kökü klasör değil: ${root}`);
}

/**
 * Validates a harness path against the test root. If it is outside it throws a clear error (it does not pass silently:
 * otherwise the product returns `test-root-required` and the steps fail in a chain). Returns the normalized
 * absolute path; `test_register_*` must take this path.
 */
export function assertUnderTestRoot(candidate, { root = testRoot(), label = 'yol' } = {}) {
  const resolved = path.resolve(candidate);
  if (!isUnderTestRoot(resolved, root)) {
    throw new Error(`${label} test kökü dışında: ${resolved} (test kökü: ${root})`);
  }
  return resolved;
}

/**
 * The environment to give to the exe: current variables are kept, `BOOKSMITH_TEST_ROOT` is added.
 * If `corpus`/`work` are given they are verified not to be outside the test root.
 * @param {NodeJS.ProcessEnv} vars
 * @param {{ corpus?: string, work?: string }} [paths]
 * @returns {NodeJS.ProcessEnv}
 */
export function testEnv(vars = process.env, { corpus, work } = {}) {
  const explicit =
    (typeof vars?.BS_TEST_ROOT === 'string' && vars.BS_TEST_ROOT.trim() !== '') ||
    (typeof vars?.BOOKSMITH_TEST_ROOT === 'string' && vars.BOOKSMITH_TEST_ROOT.trim() !== '');
  const root = testRoot(vars);
  // Validate only an explicitly given root: if the default `target/` does not exist the product ignores the hook but
  // unit tests (without an exe) can still run.
  if (explicit) assertLocalTestRoot(root);
  if (corpus !== undefined) assertUnderTestRoot(corpus, { root, label: 'korpus' });
  if (work !== undefined) assertUnderTestRoot(work, { root, label: 'çalışma klasörü' });
  return { ...vars, BOOKSMITH_TEST_ROOT: root };
}

// ---------------------------------------------------------------- whole-run lock and a free port

/** The default path of the exe lock: `%TEMP%\booksmith-exe.lock`. */
export const EXE_LOCK_FILE = path.join(os.tmpdir(), 'booksmith-exe.lock');

/** A lock whose pid cannot be read (it may be being written) is considered stale after this time. */
const UNPARSEABLE_LOCK_STALE_MS = 10_000;

/** Reads the process id from the lock contents (the `pid=<n>` line). */
const lockPidOf = (text) => {
  const match = /^pid=(\d+)\s*$/m.exec(text);
  return match === null ? null : Number(match[1]);
};

/** Is the process alive? `EPERM` (the process exists, no access) counts as alive. */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** If the lock age exceeds this value it is stale (even if its pid is alive): after a restart a pid can be reused. */
export const LOCK_MAX_AGE_MS = 2 * 60 * 60_000;

/** Reads the lock file: contents, pid, `started` time and modification time; null if the file is missing or unreadable. */
function readLock(lockPath) {
  try {
    const text = fs.readFileSync(lockPath, 'utf8');
    const started = /^started=(.+)$/m.exec(text);
    const startedMs = started === null ? NaN : Date.parse(started[1].trim());
    return {
      text,
      pid: lockPidOf(text),
      startedMs: Number.isNaN(startedMs) ? null : startedMs,
      mtimeMs: fs.statSync(lockPath).mtimeMs,
    };
  } catch {
    return null;
  }
}

/** Is it stale: older than 2 hours (for every pid); otherwise the pid is dead; for a lock whose pid cannot be read an mtime older than 10 s. */
function isStaleLock(owner, now = Date.now()) {
  if (owner.startedMs !== null && now - owner.startedMs > LOCK_MAX_AGE_MS) return true;
  if (owner.pid !== null) return !pidAlive(owner.pid);
  return now - owner.mtimeMs > UNPARSEABLE_LOCK_STALE_MS;
}

/**
 * Atomically take over a stale lock: the file is renamed to a unique name. Two waiters cannot rename the same stale file
 * (the second gets ENOENT). If the renamed content differs from the stale content that was read
 * (a fresh lock came in between) it is put back and false is returned. Returns: whether this call took over the stale lock.
 */
export function takeOverStaleLock(lockPath, staleText) {
  const parked = `${lockPath}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    fs.renameSync(lockPath, parked);
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
  let parkedText = null;
  try {
    parkedText = fs.readFileSync(parked, 'utf8');
  } catch {
    parkedText = null;
  }
  if (parkedText === staleText) {
    fs.rmSync(parked, { force: true });
    return true;
  }
  // The wrong lock was moved: put it back (if there is no new one); if a new lock exists the file is left so that it can be diagnosed.
  if (!fs.existsSync(lockPath)) fs.renameSync(parked, lockPath);
  return false;
}

// ---------------------------------------------------------------- live child processes

/** The exe processes this script started that have not yet exited. When the lock is released (including SIGINT/exit) these are killed first. */
const liveChildPids = new Set();

/** Tracks a started exe (killed on exit or when the lock is released). */
export function trackChild(pid) {
  if (Number.isInteger(pid)) liveChildPids.add(pid);
}

/** Stops tracking (the process exited on its own). */
export function untrackChild(pid) {
  liveChildPids.delete(pid);
}

/** The tracked live process ids (for tests and diagnosis). */
export const liveChildren = () => [...liveChildPids];

/** Kills every tracked process with its tree and clears the tracking. `kill` can be substituted in a test. */
export function killLiveChildren(kill = killTree) {
  for (const pid of [...liveChildPids]) {
    liveChildPids.delete(pid);
    try {
      kill(pid);
    } catch {
      /* the process had already exited */
    }
  }
}

/**
 * A single exe for the whole run. The lock file is created exclusively with `wx` and held until the run ends
 * (including restarts). If a lock exists and its owner's pid is alive it waits at most `waitMs` at a `pollMs` interval, then errors.
 * A lock whose owner has died (stale) is taken over. `release()` is idempotent;
 * it is also called on process exit, SIGINT and SIGTERM. BEFORE the lock file is deleted, exes started from this process
 * that have not yet exited are killed (otherwise an orphan exe left without a lock holds the single-instance lock and the isolated
 * data directory; the next run says "already running" or waits 20 minutes). Returns: `{ lockPath, release }`.
 */
export async function acquireExeLock({
  lockPath = EXE_LOCK_FILE,
  waitMs = 20 * 60_000,
  pollMs = 10_000,
  script = path.basename(process.argv[1] ?? 'node'),
  kill = killTree,
} = {}) {
  const content = `pid=${process.pid}\nstarted=${new Date().toISOString()}\nscript=${script}\n`;
  const deadline = Date.now() + waitMs;
  let announced = false;
  for (;;) {
    let fd = null;
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    if (fd !== null) {
      try {
        fs.writeSync(fd, content);
      } catch (error) {
        fs.closeSync(fd);
        fs.rmSync(lockPath, { force: true });
        throw error;
      }
      fs.closeSync(fd);
      break;
    }
    const owner = readLock(lockPath);
    if (owner !== null && isStaleLock(owner)) {
      // Atomic takeover: of two waiters only one gets the stale file; the second retries.
      takeOverStaleLock(lockPath, owner.text);
      continue;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out after ${waitMs} ms waiting for the exe lock ${lockPath} (held by pid ${owner?.pid ?? 'unknown'})`,
      );
    }
    if (!announced) {
      console.log(`exe lock: waiting for pid ${owner?.pid ?? 'unknown'} (${lockPath})`);
      announced = true;
    }
    await sleep(owner === null ? 25 : pollMs);
  }
  let released = false;
  const onSignal = () => {
    release();
    process.exit(130);
  };
  const release = () => {
    if (released) return;
    released = true;
    process.off('exit', release);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    killLiveChildren(kill); // exes first, then the lock
    if (readLock(lockPath)?.pid === process.pid) fs.rmSync(lockPath, { force: true });
  };
  process.on('exit', release);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  return { lockPath, release };
}

/** A free local TCP port: bind to 0, read the number the operating system gave and close (the CDP port). */
export function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

export function appProcessCount() {
  try {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        '(Get-Process booksmith-tauri -ErrorAction SilentlyContinue | Measure-Object).Count',
      ],
      { encoding: 'utf8' },
    );
    return Number(out.trim());
  } catch {
    return -1;
  }
}

export function killTree(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* had already exited */
  }
}

/**
 * Window close request: the equivalent of the X button (`CLOSE_PS1`). It returns as soon as the `POSTED` output is seen
 * (the script's exit is not awaited), so that the `waitExit` measurement right after it is not miscounted.
 */
export function requestClose(scriptPath, pid) {
  return new Promise((resolve) => {
    const child = spawn(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-ProcId', String(pid)],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    );
    let out = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({ posted: parseCloseOutput(out), output: out.trim() });
    };
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.includes('POSTED') || out.includes('NO_WINDOW')) finish();
    });
    child.on('close', finish);
    child.on('error', finish);
  });
}

export async function waitExit(child, timeoutMs) {
  const start = Date.now();
  while (child.exitCode === null && child.signalCode === null && Date.now() - start < timeoutMs) {
    await sleep(25);
  }
  return { exited: child.exitCode !== null || child.signalCode !== null, ms: Date.now() - start };
}

/** The source of a console message (`file:line:column`); if the location is unknown the field is not added at all (for diagnosis). */
function consoleWhere(message) {
  const at = typeof message.location === 'function' ? message.location() : null;
  return at?.url ? { where: `${at.url.split('/').pop()}:${at.lineNumber}:${at.columnNumber}` } : {};
}

/**
 * Writes the page console and page errors to `rec`. Probe messages (`[bs-probe] ...`) go to `rec.probes` and
 * never enter the console counts (`recordConsoleMessage`).
 */
export function attachConsoleCapture(page, rec, label, launchedAt = Date.now()) {
  page.on('console', (message) => {
    recordConsoleMessage(rec, {
      session: label,
      type: message.type(),
      text: String(message.text()).slice(0, 300),
      ...consoleWhere(message),
      atMs: Date.now() - launchedAt,
    });
  });
  page.on('pageerror', (error) => {
    rec.pageErrors.push({ session: label, text: String(error.message ?? error).slice(0, 300) });
  });
}

/**
 * Proves the console listener is live: a single known probe message is written from the page
 * and is expected to be seen in `rec.probes`. If not seen, `false` (step 8 and the matrix count this as FAIL:
 * "0 errors" can also be true because the listener saw nothing).
 */
export async function proveConsoleListener(page, rec, label, { timeoutMs = 3000 } = {}) {
  const nonce = makeProbeNonce(label);
  rec.probes ??= [];
  await page.evaluate((text) => console.info(text), probeText(nonce));
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (rec.probes.some((entry) => entry.nonce === nonce)) return true;
    if (Date.now() >= end) return false;
    await sleep(25);
  }
}

// ---------------------------------------------------------------- launch diagnostics

/** The amount of last output kept in the error diagnosis: the exe's own stdout/stderr tail (8 KB). */
export const DIAG_TAIL_BYTES = 8 * 1024;
/** A cold start is slow on CI: wait 120 s for CDP (30 s was not enough on CI). */
export const CDP_TIMEOUT_CI_MS = 120_000;
/** Locally the same startup should be within 30 s; if exceeded, the error is given with the diagnosis. */
export const CDP_TIMEOUT_LOCAL_MS = 30_000;

/**
 * CDP wait time: `BS_CDP_TIMEOUT_MS` (a positive number) overrides both defaults; otherwise 120 s with `CI=true`,
 * 30 s if not. A zero/invalid override is ignored (there is no indefinite-wait path).
 */
export function cdpTimeoutMs(vars = {}) {
  const override = Number(vars?.BS_CDP_TIMEOUT_MS);
  if (Number.isFinite(override) && override > 0) return override;
  return vars?.CI === 'true' ? CDP_TIMEOUT_CI_MS : CDP_TIMEOUT_LOCAL_MS;
}

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Erases the real user profile from diagnostic text: APPDATA/LOCALAPPDATA/USERPROFILE values return to a
 * placeholder; every `...\Users\<name>` form (with a drive, without a drive, UNC and the 8.3 short name `ADA-LO~1`,
 * without computing the name) becomes `%USERPROFILE%`; a bare user name that appears independent of a path becomes `%USERNAME%` with a word boundary and
 * case-insensitively (even if the exe writes the profile to its own output, the summary and the CI artifact
 * carry no personal path).
 */
export function maskProfilePaths(value, vars = {}) {
  let out = String(value ?? '');
  const replaceValue = (raw, placeholder) => {
    if (typeof raw !== 'string' || raw === '') return;
    for (const form of new Set([raw, raw.replaceAll('\\', '/'), raw.replaceAll('/', '\\')]))
      out = out.split(form).join(placeholder);
  };
  replaceValue(vars?.APPDATA, '%APPDATA%');
  replaceValue(vars?.LOCALAPPDATA, '%LOCALAPPDATA%');
  replaceValue(vars?.USERPROFILE, '%USERPROFILE%');
  // There is no need to compute the 8.3 short name: whatever the name part under `Users` is, it is a profile.
  out = out.replace(/(?:[A-Za-z]:)?[\\/]+Users[\\/]+[^\\/\s]+/gi, '%USERPROFILE%');
  const profile = typeof vars?.USERPROFILE === 'string' ? vars.USERPROFILE : '';
  const username = /[\\/]([^\\/]+)[\\/]?$/.exec(profile)?.[1] ?? '';
  if (username !== '') {
    out = out.replace(new RegExp(`\\b${escapeRegExp(username)}\\b`, 'gi'), '%USERNAME%');
  }
  return out;
}

/** A CDP/launch error: carries the diagnostic fields (stdout/stderr tail, WebView2 log path) on the error. */
export class LaunchError extends Error {
  constructor(message, diagnostics = {}) {
    super(message);
    this.name = 'LaunchError';
    Object.assign(this, diagnostics);
  }
}

/** Keeps only the last `limit` BYTES of a pipe (a multi-byte character may be split at the start of the tail); empty if there is no stream. */
function tailCollector(stream, limit = DIAG_TAIL_BYTES) {
  const chunks = [];
  let size = 0;
  if (stream && typeof stream.on === 'function') {
    stream.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      chunks.push(buffer);
      size += buffer.length;
      // Memory is bounded: chunks older than twice the last `limit` are dropped.
      while (size > limit * 2 && chunks.length > 1) {
        size -= chunks[0].length;
        chunks.shift();
      }
    });
    stream.on('error', () => {
      /* the pipe closed: diagnostics gathering does not amplify the error */
    });
  }
  return () => Buffer.concat(chunks).subarray(-limit).toString('utf8');
}

/** The WebView2 log: the profile directory of `src-tauri/src/lib.rs` (under the isolated LOCALAPPDATA) and the Chromium log file. */
function webview2LogPaths(vars) {
  const localAppData = typeof vars?.LOCALAPPDATA === 'string' ? vars.LOCALAPPDATA : '';
  if (localAppData === '') return { dir: null, file: null };
  const dir = path.join(localAppData, 'BookSmith', 'webview2');
  const file =
    ['debug.log', 'chrome_debug.log']
      .map((name) => path.join(dir, name))
      .find((candidate) => fs.existsSync(candidate)) ?? path.join(dir, 'debug.log');
  return { dir, file };
}

/**
 * The diagnosis placed on the error object: the tails and the log path are MASKED (no real user profile).
 * The two maskers work independently: FIRST the repo/temp mask (`mask`), THEN the profile mask
 * (`maskProfilePaths`). The reverse order turned the repo path into `%USERPROFILE%\Desktop\...` and left the repo mask
 * ineffective (personal folder names stayed in the summary).
 */
function launchDiagnostics({
  child,
  vars,
  port,
  timeoutMs,
  launchedAt,
  outcome,
  stdoutTail,
  stderrTail,
  mask = (value) => String(value),
  spawnError = null,
  snapshot = null,
}) {
  const scrub = (value) => maskProfilePaths(mask(String(value ?? '')), vars);
  const log = webview2LogPaths(vars);
  return {
    outcome: spawnError === null ? outcome : 'spawn-error',
    stdoutTail: scrub(stdoutTail),
    stderrTail: scrub(stderrTail),
    webview2LogDir: log.dir === null ? null : scrub(log.dir),
    webview2LogFile: log.file === null ? null : scrub(log.file),
    spawnErrorCode: spawnError === null ? null : (spawnError.code ?? null),
    spawnErrorMessage: spawnError === null ? null : scrub(spawnError.message),
    exitCode: child.exitCode ?? null,
    signalCode: child.signalCode ?? null,
    cdpPort: port,
    cdpTimeoutMs: timeoutMs,
    elapsedMs: Date.now() - launchedAt,
    // If CDP did not open: the WebView2 flags and listeners (null: not probed).
    browserFlags: snapshot?.browserFlags ?? null,
    listeners: snapshot?.listeners ?? null,
  };
}

/** A diagnosis summary fitted into the error message (the full tails are on the error object). */
function diagnosticsPreview(diagnostics) {
  const parts = [];
  if (diagnostics.stdoutTail) parts.push(`stdout: ${diagnostics.stdoutTail.slice(-500)}`);
  if (diagnostics.stderrTail) parts.push(`stderr: ${diagnostics.stderrTail.slice(-500)}`);
  if (diagnostics.webview2LogDir) parts.push(`WebView2 log: ${diagnostics.webview2LogDir}`);
  return parts.length === 0 ? '' : `; ${parts.join(' | ')}`;
}

/**
 * A one-time diagnosis when CDP does not open (BEFORE the kill): the `--remote-debugging-port`/`--enable-logging` flags in the command line
 * of the WebView2 browser processes (was the environment variable applied?) and the 127.0.0.1
 * listeners. Runs only on Windows and with a real `spawn`; an error does not drop the diagnosis. The command line
 * is filtered down to only these flags (no path/user name enters the summary).
 */
export function cdpSnapshot({ port, run = execFileSync, platform = process.platform } = {}) {
  if (platform !== 'win32') return { browserFlags: null, listeners: null };
  const sh = (file, args) => {
    try {
      return String(run(file, args, { timeout: 15_000, windowsHide: true, encoding: 'utf8' }));
    } catch {
      return '';
    }
  };
  const flags = sh('powershell.exe', [
    '-NoProfile',
    '-Command',
    'Get-CimInstance Win32_Process -Filter "Name=\'msedgewebview2.exe\'" | ForEach-Object { $_.CommandLine }',
  ])
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) =>
      (line.match(/--(remote-debugging-port|enable-logging|v|type)(=\S*)?/g) ?? []).join(' '),
    );
  const browserFlags = [...new Set(flags)].slice(0, 12);
  const listeners = sh('netstat.exe', ['-ano', '-p', 'tcp'])
    .split('\n')
    .filter((line) => /LISTENING/.test(line) && /127\.0\.0\.1|\[::1\]|0\.0\.0\.0/.test(line))
    .map((line) => line.trim().split(/\s+/).slice(1, 2).join(' '))
    .filter((address) => address.endsWith(`:${port}`) || /:(9222|1420)$/.test(address));
  return { browserFlags, listeners };
}

/** Polls until CDP `/json/version` opens. Returns: 'ok' | 'timeout' | 'exited' (the exe exited first). */
async function waitCdp(port, timeoutMs, isDead = () => false) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (isDead()) return 'exited';
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return 'ok';
    } catch {
      /* the port has not opened yet */
    }
    await sleep(150);
  }
  return 'timeout';
}

/**
 * Launches the exe with isolated data, connects to CDP, sets up the measurement hooks and reloads once when idle
 * (the observed document starts from the first IPC). The exe output is collected through a pipe (the last 8 KB is for diagnosis) and the WebView2
 * log is turned on with `--enable-logging --v=1` (the log is in the WebView2 profile under the isolated LOCALAPPDATA).
 * If CDP does not open, `LaunchError` carries the stdout/stderr tail and the log path (first launch on CI).
 * `spawnFn`/`waitForCdp`/`kill` are injected in a test; the real ones are used in production. `args` is passed to the exe
 * unchanged; `observeInitial` observes the reader opened by the first launch argument without reloading.
 */
export async function launchSession({
  env,
  exe,
  rec,
  label,
  port,
  args = [],
  spawnFn = spawn,
  waitForCdp = waitCdp,
  kill = killTree,
  mask = (value) => String(value),
  onboardingDone = true,
  /**
   * If `true`, NO reload to the library is done after connecting. This lets the reader path opened by the first launch
   * argument (`booksmith.exe <file>`) be observed;
   * the default `false` keeps the behavior of all existing calls.
   */
  observeInitial = false,
}) {
  // The test hook works only with this variable read at process start; add it
  // at every launch (even if the caller does not use `testEnv`) and keep the existing environment.
  const vars = testEnv(env?.vars ?? {});
  const timeoutMs = cdpTimeoutMs(vars);
  const child = spawnFn(exe, args, {
    env: {
      ...vars,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --enable-logging --v=1`,
      // The main path: the in-app test hook (the BOOKSMITH_TEST_ROOT gate; on CI the environment
      // variable above did not reach WebView2).
      BOOKSMITH_TEST_CDP_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  });
  const launchedAt = Date.now();
  const stdoutTail = tailCollector(child.stdout);
  const stderrTail = tailCollector(child.stderr);
  // 'error' (ENOENT/EACCES, a corrupt/wrong-architecture exe, ...): the process never started. This also counts as death;
  // otherwise exitCode/signalCode would stay null and 30/120 s would be waited for nothing.
  let spawnError = null;
  child.once('error', (error) => {
    spawnError = error;
  });
  trackChild(child.pid); // killed on SIGINT/exit before the lock is released
  child.once('exit', () => untrackChild(child.pid));
  const isDead = () => spawnError !== null || child.exitCode !== null || child.signalCode !== null;
  const outcome = await waitForCdp(port, timeoutMs, isDead);
  if (outcome !== 'ok') {
    // A fake `spawn` injected in a test produces no real process: it is probed only on a real launch.
    const snapshot = spawnFn === spawn && !isDead() ? cdpSnapshot({ port }) : null;
    if (child.pid !== undefined) kill(child.pid); // a process that never started is not killed
    if (spawnError === null) await sleep(100); // the last lines in the pipe should drop (taskkill closes that process)
    const diagnostics = launchDiagnostics({
      child,
      vars,
      port,
      timeoutMs,
      launchedAt,
      outcome,
      stdoutTail: stdoutTail(),
      stderrTail: stderrTail(),
      mask,
      spawnError,
      snapshot,
    });
    const reason =
      spawnError !== null
        ? `the app could not be started: ${spawnError.code ? `${spawnError.code} ` : ''}${spawnError.message}`
        : outcome === 'exited'
          ? `the app exited (code ${child.exitCode ?? child.signalCode ?? 'unknown'}) before CDP opened on port ${port} after ${diagnostics.elapsedMs} ms`
          : `CDP port did not open within ${Math.round(timeoutMs / 1000)} s (port ${port})`;
    const scrub = (value) => maskProfilePaths(mask(String(value ?? '')), vars);
    throw new LaunchError(`${scrub(reason)}${diagnosticsPreview(diagnostics)}`, diagnostics);
  }
  // playwright-core is loaded only after CDP opens; if the connection cannot be made the process must not be left orphaned
  // (otherwise the next run says "already running").
  try {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const context = browser.contexts()[0];
    if (!context) throw new Error('no browser context');
    const page = context.pages()[0] ?? (await context.waitForEvent('page', { timeout: 15_000 }));
    attachConsoleCapture(page, rec, label, launchedAt);
    page.on('request', (request) => rec.requests.push(request.url()));
    await context.addInitScript({ content: INIT_SCRIPT });
    await context.addInitScript({ content: AUDIO_TRACKER_SCRIPT });
    // The state at connect time is read with no waiting: if the first document had already loaded its startup would be invisible.
    const attachedAfterLoad = wasLoadedAtAttach({
      url: page.url(),
      readyState: await page.evaluate(() => document.readyState).catch(() => 'unknown'),
    });
    // First let the real app page arrive (when attached over CDP, WebView2 may still be on `about:blank`).
    {
      const end = Date.now() + 20_000;
      while (!isAppPageUrl(page.url()) && Date.now() < end) await sleep(50);
    }
    await page.waitForLoadState('load', { timeout: 20_000 }).catch(() => undefined);
    // The hook is injected into the current document first (idempotent; `addInitScript` covers later documents).
    await page.evaluate(INIT_SCRIPT);
    await page.evaluate(AUDIO_TRACKER_SCRIPT);
    // On isolated (empty) data the first-launch welcome opens as a modal and covers the screenshots. If the run does not
    // measure the welcome (the default) the setting is written; the single reload (below) opens without ever showing it. A run that
    // measures the welcome passes `onboardingDone: false`. Errors are silent: if the setting cannot be written the run gives its own error anyway.
    if (onboardingDone) {
      await page
        .evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('setting_set', {
            key: 'onboarding.done',
            valueJson: 'true',
          }),
        )
        .catch(() => undefined);
    }
    // If a first launch argument is being tested a reload would break the path: the connected document is kept.
    if (observeInitial) {
      const observedFromStart = await page.evaluate(() => window.__bsIpc !== undefined);
      if (!observedFromStart) throw new Error('observer missing after attach');
      const consoleProbe = await proveConsoleListener(page, rec, label);
      return {
        child,
        browser,
        page,
        pid: child.pid,
        port,
        launchedAt,
        label,
        attachedAfterLoad,
        observedFromStart,
        observedFromIndex: rec.requests.length,
        libraryReadyBeforeReload: false,
        consoleProbe,
      };
    }
    // The startup console/IPC of the first document loaded before connecting is invisible (`attachedAfterLoad`). A SINGLE reload is done so that
    // the observed document starts from the first IPC call; so that an interrupted in-flight call does not produce
    // a false warning, the library settles and IPC goes idle first (`refreshLibrary`, the single reload point).
    const libraryReadyBeforeReload = await page
      .waitForFunction(
        () =>
          document.querySelector('.bs-bk-skel') === null &&
          document.querySelector('.bs-bk:not(.bs-bk-skel), .bs-lib-invite') !== null,
        null,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false); // the timeout is not silent: it is written to the session record (it can be legitimate if it is not the library screen)
    let observedFromIndex = rec.requests.length;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await refreshLibrary(page, {
          beforeReload: () => {
            observedFromIndex = rec.requests.length;
          },
        });
        break;
      } catch (error) {
        // Only the cancellation of the first navigation (`ERR_ABORTED`, also measured in pdf-smoke) is retried; not a stuck IPC.
        if (attempt === 3 || !/ERR_ABORTED/.test(String(error?.message ?? error))) throw error;
        await sleep(500);
      }
    }
    const observedFromStart = await page.evaluate(() => window.__bsIpc !== undefined);
    if (!observedFromStart) throw new Error('observer missing after the observed reload');
    // Is the listener live? (a probe is written and it is verified to be caught; if not caught step 8 / the matrix FAIL)
    const consoleProbe = await proveConsoleListener(page, rec, label);
    return {
      child,
      browser,
      page,
      pid: child.pid,
      port,
      launchedAt,
      label,
      attachedAfterLoad,
      observedFromStart,
      observedFromIndex,
      libraryReadyBeforeReload,
      consoleProbe,
    };
  } catch (error) {
    if (child.pid !== undefined) kill(child.pid);
    if (error instanceof LaunchError) throw error;
    // Errors after CDP has opened should carry the same diagnosis (tails + the WebView2 log path, masked):
    // the fatal summary and the CI artifact stay readable on a connection error too.
    const diagnostics = launchDiagnostics({
      child,
      vars,
      port,
      timeoutMs,
      launchedAt,
      outcome: 'error',
      stdoutTail: stdoutTail(),
      stderrTail: stderrTail(),
      mask,
    });
    const failure = error instanceof Error ? error : new Error(String(error));
    Object.assign(failure, diagnostics);
    throw failure;
  }
}

export async function closeSession(session) {
  try {
    await session.browser.close();
  } catch {
    /* the connection was already closed */
  }
  killTree(session.pid);
  await sleep(500);
}

// ---------------------------------------------------------------- session contract

/** A step tried to reach the page of a session whose process had exited (or never started). */
export class SessionDeadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SessionDeadError';
  }
}

/** True if the process has exited (or there is no session at all). */
export const isSessionDead = (session) => !session || hasExited(session);

const hasExited = (session) => {
  const child = session.child;
  return (
    child !== undefined && child !== null && (child.exitCode != null || child.signalCode != null)
  );
};

/**
 * The single source that holds the live session. `launch(label)` starts a new process (the producer is supplied from outside; fake
 * in a test). `close`/`kill` default to `closeSession`/`killTree(pid)`; `onLaunch` is called on every new session
 * (the caller updates its own `session`/`page` variables from here).
 */
export function createSessionRef({
  launch,
  close = closeSession,
  kill = (s) => killTree(s.pid),
  onLaunch,
}) {
  let current = null;
  let count = 0;
  return {
    get current() {
      return current;
    },
    async launch(label = `S${count + 1}`) {
      count += 1;
      const session = await launch(label);
      current = session;
      onLaunch?.(session);
      return session;
    },
    close: (session) => close(session),
    kill: (session) => kill(session),
  };
}

/**
 * The single relaunch helper: closes the old session (with `how: 'kill9'` it first kills the process hard, i.e.
 * `pagehide` does not run) and starts a new one with the same isolated data. `label` is the session label (visible in the console record).
 */
export async function relaunch(ref, o = {}) {
  const old = ref.current;
  if (old) {
    if (o.how === 'kill9') ref.kill(old);
    await ref.close(old);
  }
  await ref.launch(o.label);
}

/**
 * Step context: `page`/`session` come from the live session on every read (the old page does not
 * come back after a relaunch); `SessionDeadError` if the process has exited. `base` gives the remaining fields (rec, env, exe, h, state, ...).
 */
export function createStepCtx(ref, base) {
  const live = () => {
    const session = ref.current;
    if (!session) throw new SessionDeadError('no live session (not launched yet)');
    if (hasExited(session)) throw new SessionDeadError('the app process has exited');
    return session;
  };
  const ctx = { ...base, relaunch: (o) => relaunch(ref, o) };
  Object.defineProperties(ctx, {
    page: { enumerable: true, get: () => live().page },
    session: { enumerable: true, get: () => live() },
  });
  return ctx;
}
