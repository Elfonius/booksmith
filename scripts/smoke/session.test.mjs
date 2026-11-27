// Unit tests for the session contract, ensureState and seedLibrary. Uses a fake session producer;
// there is no real process, browser or network.
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { stepResult, writeLaunchFailureSummary } from '../real-smoke.mjs';
import { ensureState, isStepSkip, seedLibrary } from './helpers.mjs';
import {
  CDP_TIMEOUT_CI_MS,
  CDP_TIMEOUT_LOCAL_MS,
  DEFAULT_TEST_ROOT,
  DIAG_TAIL_BYTES,
  LaunchError,
  SessionDeadError,
  acquireExeLock,
  assertUnderTestRoot,
  attachConsoleCapture,
  cdpSnapshot,
  cdpTimeoutMs,
  createSessionRef,
  createStepCtx,
  findFreePort,
  killLiveChildren,
  launchSession,
  liveChildren,
  maskProfilePaths,
  proveConsoleListener,
  relaunch,
  resolveExe,
  takeOverStaleLock,
  testEnv,
  testRoot,
  trackChild,
  untrackChild,
} from './session.mjs';

const fakeChild = (exitCode = null) => ({ exitCode, signalCode: null });
const noop = async () => undefined;

/** A ref with a fake session producer; close and kill calls go to `log` (no real taskkill). */
function makeRef(log = []) {
  let n = 0;
  return createSessionRef({
    launch: async (label) => {
      n += 1;
      log.push(`launch:${label}`);
      return { page: { n }, child: fakeChild(), pid: n, label };
    },
    close: async (session) => {
      log.push(`close:${session.pid}`);
    },
    kill: (session) => {
      log.push(`kill:${session.pid}`);
    },
  });
}
const makeCtx = (ref) => createStepCtx(ref, {});

test('ctx.page follows a relaunch: it never returns the page of a dead session', async () => {
  const ref = makeRef();
  await ref.launch();
  const ctx = makeCtx(ref);
  const first = ctx.page;
  await ctx.relaunch();
  assert.notEqual(ctx.page, first);
  assert.equal(ctx.page.n, 2);
  assert.equal(ctx.session.pid, 2);
});

test('ctx.page throws SessionDeadError when the process has exited', async () => {
  const ref = createSessionRef({
    launch: async () => ({ page: { n: 1 }, child: fakeChild(0), pid: 1 }),
    close: noop,
  });
  await ref.launch();
  const ctx = makeCtx(ref);
  assert.throws(() => ctx.page, SessionDeadError);
  assert.throws(() => ctx.session, SessionDeadError);
});

test('ctx.page throws SessionDeadError before any session was launched', () => {
  const ctx = makeCtx(makeRef());
  assert.throws(() => ctx.page, SessionDeadError);
  assert.ok(new SessionDeadError('x') instanceof Error);
});

test('relaunch closes the old session before launching the new one; kill9 kills first', async () => {
  const log = [];
  const ref = makeRef(log);
  await ref.launch('A');
  await relaunch(ref, { label: 'B1' });
  await relaunch(ref, { how: 'kill9', label: 'B2' });
  assert.deepEqual(log, ['launch:A', 'close:1', 'launch:B1', 'kill:2', 'close:2', 'launch:B2']);
});

test('onLaunch is told about every new session (initial launch and relaunch)', async () => {
  const seen = [];
  const ref = createSessionRef({
    launch: async (label) => ({ page: {}, child: fakeChild(), pid: seen.length + 1, label }),
    close: noop,
    onLaunch: (session) => seen.push(session.label),
  });
  await ref.launch('A');
  await relaunch(ref, { label: 'B' });
  assert.deepEqual(seen, ['A', 'B']);
});

test('ensureState seeds when data is missing and navigates to the required screen', async () => {
  const calls = [];
  const ctx = {
    seed: async () => calls.push('seed'),
    openFirst: async () => calls.push('openFirst'),
    h: { backToLibrary: async () => calls.push('back') },
    state: { cards: 0, screen: 'library' },
  };
  await ensureState(ctx, { data: 'seeded', screen: 'reader' });
  assert.deepEqual(calls, ['seed', 'openFirst']);
  assert.equal(ctx.state.screen, 'reader');
});

test('ensureState goes back to the library from the reader and skips seeding for empty data', async () => {
  const calls = [];
  const ctx = {
    page: {},
    seed: async () => calls.push('seed'),
    openFirst: async () => calls.push('openFirst'),
    h: { backToLibrary: async () => calls.push('back') },
    state: { cards: 0, screen: 'reader' },
  };
  await ensureState(ctx, { data: 'empty', screen: 'library' });
  assert.deepEqual(calls, ['back']);
  assert.equal(ctx.state.screen, 'library');
  await ensureState(ctx, { data: 'empty', screen: 'any' });
  assert.deepEqual(calls, ['back']);
});

test('R2: ensureState treats data:any as no data prerequisite (step 11 self-isolates)', async () => {
  const calls = [];
  const ctx = {
    page: {},
    seed: async () => calls.push('seed'),
    openFirst: async () => calls.push('openFirst'),
    h: { backToLibrary: async () => calls.push('back') },
    state: { cards: 25, screen: 'library' },
  };
  await ensureState(ctx, { data: 'any', screen: 'any' });
  assert.deepEqual(calls, []);
});

test('F4: ensureState skips data:empty when the library is non-empty (never a product red)', async () => {
  const calls = [];
  const ctx = {
    page: {},
    seed: async () => calls.push('seed'),
    openFirst: async () => calls.push('openFirst'),
    h: { backToLibrary: async () => calls.push('back') },
    state: { cards: 25, screen: 'library' },
  };
  await assert.rejects(
    () => ensureState(ctx, { data: 'empty', screen: 'library' }),
    (error) =>
      isStepSkip(error) === true &&
      error.code === 'BS_STEP_SKIP' &&
      error.reason === 'requires empty library (seeded run)',
  );
  // A skip does no preparation: no seed, no openFirst, no fallback.
  assert.deepEqual(calls, []);
  assert.equal(ctx.state.screen, 'library');
});

/** A fake page where every `open_picked_path` call adds a card on the next reload. */
function fakeSeedCtx(initialCards) {
  const picked = [];
  let cards = initialCards;
  let pending = 0;
  const page = {
    evaluate: async (_fn, args) => {
      if (args === undefined) return { inflight: 0, lastActivityMs: 0, nowMs: 10_000 }; // refreshLibrary's idle polling
      const [cmd, payload] = args;
      if (cmd === 'test_register_book') {
        picked.push(payload.path);
        pending += 1;
        return { ok: true, value: { path: payload.path } };
      }
      return { ok: true, value: {} };
    },
    reload: async () => {
      cards += pending;
      pending = 0;
    },
  };
  const ctx = {
    page,
    corpus: { files: ['f1', 'f2', 'f3'], rotated: 'r' },
    state: { cards: 0, screen: 'library' },
    h: {
      backToLibrary: async () => undefined,
      waitLibraryReady: async () => undefined,
      libraryCards: async () =>
        Array.from({ length: cards }, (_, index) => ({ id: String(index), title: '' })),
    },
  };
  return { ctx, picked };
}

test('seedLibrary tops the library up to the count via open_picked_path and is idempotent', async () => {
  const { ctx, picked } = fakeSeedCtx(1);
  await seedLibrary(ctx, 3);
  assert.deepEqual(picked, ['f2', 'f3']);
  assert.equal(ctx.state.cards, 3);
  assert.equal(ctx.state.screen, 'library');
  await seedLibrary(ctx, 3);
  assert.deepEqual(picked, ['f2', 'f3']);
});

test('M-3: ensureState never opens the first card from an unknown screen without establishing it', async () => {
  const calls = [];
  const make = (detected) => ({
    seed: async () => calls.push('seed'),
    openFirst: async () => calls.push('openFirst'),
    detectScreen: async () => detected,
    h: { backToLibrary: async () => calls.push('back') },
    state: { cards: 25, screen: 'unknown' },
  });
  // The measured screen is the reader: openFirst is not needed.
  const reader = make('reader');
  await ensureState(reader, { data: 'seeded', screen: 'reader' });
  assert.deepEqual(calls, ['seed']);
  // The measured screen is the library: the library is established first, then the first card is opened.
  calls.length = 0;
  const library = make('library');
  await ensureState(library, { data: 'seeded', screen: 'reader' });
  assert.deepEqual(calls, ['seed', 'openFirst']);
  // If the screen cannot be determined, a clear error; no navigation is done.
  calls.length = 0;
  const unknown = make('unknown');
  await assert.rejects(ensureState(unknown, { data: 'seeded', screen: 'reader' }), /unknown/);
  assert.deepEqual(calls, ['seed']);
  // 'any' needs no screen (for empty the library must be empty too).
  await ensureState(
    { ...make('unknown'), state: { cards: 0, screen: 'unknown' } },
    { data: 'empty', screen: 'any' },
  );
});

// ---------------------------------------------------------------- BS_EXE, whole-run lock, free port

/** A temporary directory; deleted after the test. */
function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('resolveExe prefers BS_EXE when the file exists; a missing BS_EXE is a hard error (F2)', () => {
  const root = tempDir('bs-b04-exe-');
  try {
    const custom = path.join(root, 'custom', 'booksmith-tauri.exe');
    fs.mkdirSync(path.dirname(custom), { recursive: true });
    fs.writeFileSync(custom, 'not a real exe');
    const cargoTarget = path.join(root, 'cargo', 'target');
    const cargoExe = path.join(cargoTarget, 'release', 'booksmith-tauri.exe');
    fs.mkdirSync(path.dirname(cargoExe), { recursive: true });
    fs.writeFileSync(cargoExe, 'not a real exe');
    assert.equal(resolveExe({ BS_EXE: custom, CARGO_TARGET_DIR: cargoTarget }, root), custom);
    // If the explicitly requested exe is missing no other exe is tested: an error (CI or local makes no difference).
    assert.throws(
      () =>
        resolveExe({ BS_EXE: path.join(root, 'missing.exe'), CARGO_TARGET_DIR: cargoTarget }, root),
      /BS_EXE does not exist/,
    );
    // If BS_EXE is not given at all, the newest of the target directories (the old behavior).
    assert.equal(resolveExe({ CARGO_TARGET_DIR: cargoTarget }, root), cargoExe);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('testEnv: BOOKSMITH_TEST_ROOT is the single common root; BS_TEST_ROOT overrides it', () => {
  const root = tempDir('bs-adr067-root-');
  const outside = tempDir('bs-adr067-outside-');
  const corpus = path.join(root, 'smoke-tmp', 'bs-real-shots', 'corpus');
  fs.mkdirSync(corpus, { recursive: true });
  try {
    // The default is the repo `target/` (absolute); existing variables are kept.
    const defaults = testEnv({ KEEP: '1' });
    assert.equal(defaults.KEEP, '1');
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    assert.equal(DEFAULT_TEST_ROOT, path.join(repo, 'target'));
    assert.equal(defaults.BOOKSMITH_TEST_ROOT, DEFAULT_TEST_ROOT);
    assert.ok(path.isAbsolute(defaults.BOOKSMITH_TEST_ROOT));
    // If BS_TEST_ROOT is given, that is used.
    const overridden = testEnv({ BS_TEST_ROOT: root }, { corpus });
    assert.equal(overridden.BOOKSMITH_TEST_ROOT, path.resolve(root));
    assert.equal(testRoot({ BS_TEST_ROOT: root }), path.resolve(root));
    // If the corpus is outside the root, a clear error (it does not pass silently).
    for (const outsideCorpus of [outside, path.join(outside, 'corpus')]) {
      assert.throws(
        () => testEnv({ BS_TEST_ROOT: root }, { corpus: outsideCorpus }),
        /korpus test kökü dışında/,
      );
    }
    // Boundary: `root-other` does not count as under the root `root`.
    assert.throws(
      () => assertUnderTestRoot(`${root}-other`, { root, label: 'korpus' }),
      /korpus test kökü dışında/,
    );
    // An explicit root must be an existing folder (the product silently ignores an invalid root).
    assert.throws(
      () => testEnv({ BS_TEST_ROOT: path.join(root, 'missing') }),
      /test kökü bulunamadı/,
    );
    // A network path cannot be a test root (grants.rs rejects UNC).
    assert.throws(
      () => testEnv({ BS_TEST_ROOT: '\\\\sunucu\\paylasim' }),
      /test kökü ağ yolu olamaz/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('acquireExeLock is exclusive: a second acquire waits while the holder lives, then times out', async () => {
  const root = tempDir('bs-b04-lock-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  let first = null;
  try {
    first = await acquireExeLock({ lockPath });
    const content = fs.readFileSync(lockPath, 'utf8');
    assert.match(content, new RegExp(`^pid=${process.pid}$`, 'm'));
    assert.match(content, /^started=\d{4}-\d{2}-\d{2}T/m);
    assert.match(content, /^script=/m);
    const began = Date.now();
    await assert.rejects(acquireExeLock({ lockPath, waitMs: 300, pollMs: 50 }), /timed out/);
    assert.ok(Date.now() - began >= 250, 'the second acquire polled before giving up');
    assert.equal(fs.readFileSync(lockPath, 'utf8'), content, 'the holder lock was not touched');
  } finally {
    first?.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('acquireExeLock waits for a release and then succeeds', async () => {
  const root = tempDir('bs-b04-wait-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  try {
    const first = await acquireExeLock({ lockPath });
    setTimeout(() => first.release(), 150);
    const second = await acquireExeLock({ lockPath, waitMs: 5000, pollMs: 20 });
    assert.ok(fs.existsSync(lockPath));
    second.release();
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a stale lock whose pid is dead is taken over', async () => {
  const root = tempDir('bs-b04-stale-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  try {
    const deadPid = spawnSync(process.execPath, ['-e', '0']).pid;
    assert.throws(() => process.kill(deadPid, 0), 'the fixture pid must be dead');
    fs.writeFileSync(lockPath, `pid=${deadPid}\nstarted=2000-01-01T00:00:00.000Z\nscript=old\n`);
    const lock = await acquireExeLock({ lockPath, waitMs: 1000, pollMs: 20 });
    assert.match(fs.readFileSync(lockPath, 'utf8'), new RegExp(`^pid=${process.pid}$`, 'm'));
    lock.release();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('release removes the lock file and a second release is harmless', async () => {
  const root = tempDir('bs-b04-release-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  try {
    const lock = await acquireExeLock({ lockPath });
    assert.equal(fs.existsSync(lockPath), true);
    lock.release();
    assert.equal(fs.existsSync(lockPath), false);
    assert.doesNotThrow(() => lock.release());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('findFreePort returns a port number that can be listened on', async () => {
  const port = await findFreePort();
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536, `port ${port}`);
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
});

/** Produces a dead pid (a child process that has exited). */
const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid;

test('F3: a stale lock taken over by rename is won by exactly one caller; a fresh holder is restored', () => {
  const root = tempDir('bs-b04-rename-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  try {
    const stale = `pid=${deadPid()}\nstarted=2000-01-01T00:00:00.000Z\nscript=old\n`;
    fs.writeFileSync(lockPath, stale);
    assert.equal(
      takeOverStaleLock(lockPath, stale),
      true,
      'the first taker renames the stale lock',
    );
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(
      takeOverStaleLock(lockPath, stale),
      false,
      'the second taker finds nothing to win',
    );
    // If the stale content read and the renamed file do not match (a fresh lock came in between) it is put back.
    const fresh = `pid=${process.pid}\nstarted=${new Date().toISOString()}\nscript=other\n`;
    fs.writeFileSync(lockPath, fresh);
    assert.equal(takeOverStaleLock(lockPath, stale), false);
    assert.equal(fs.readFileSync(lockPath, 'utf8'), fresh, 'the fresh holder keeps its lock');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('F3: two waiters racing for one stale lock: exactly one acquires, the other times out', async () => {
  const root = tempDir('bs-b04-race-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  try {
    fs.writeFileSync(lockPath, `pid=${deadPid()}\nstarted=2000-01-01T00:00:00.000Z\nscript=old\n`);
    const results = await Promise.allSettled([
      acquireExeLock({ lockPath, waitMs: 300, pollMs: 20 }),
      acquireExeLock({ lockPath, waitMs: 300, pollMs: 20 }),
    ]);
    const won = results.filter((result) => result.status === 'fulfilled');
    const lost = results.filter((result) => result.status === 'rejected');
    assert.equal(won.length, 1, 'exactly one waiter owns the lock');
    assert.equal(lost.length, 1);
    assert.match(String(lost[0].reason?.message), /timed out/);
    won[0].value.release();
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('F4: a lock older than 2 h is stale even when its pid is alive; a 1 h old lock is not', async () => {
  const root = tempDir('bs-b04-age-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  try {
    fs.writeFileSync(
      lockPath,
      `pid=${process.pid}\nstarted=2000-01-01T00:00:00.000Z\nscript=old\n`,
    );
    const lock = await acquireExeLock({ lockPath, waitMs: 1000, pollMs: 20 });
    assert.match(fs.readFileSync(lockPath, 'utf8'), new RegExp(`^pid=${process.pid}$`, 'm'));
    lock.release();
    const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
    fs.writeFileSync(lockPath, `pid=${process.pid}\nstarted=${hourAgo}\nscript=recent\n`);
    await assert.rejects(acquireExeLock({ lockPath, waitMs: 200, pollMs: 20 }), /timed out/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an unparseable lock (empty or garbage) waits while fresh and is taken over once older than 10 s', async () => {
  const root = tempDir('bs-b04-garbage-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  try {
    for (const content of ['', 'garbage without a pid']) {
      fs.writeFileSync(lockPath, content);
      await assert.rejects(acquireExeLock({ lockPath, waitMs: 200, pollMs: 20 }), /timed out/);
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(lockPath, old, old);
      const lock = await acquireExeLock({ lockPath, waitMs: 1000, pollMs: 20 });
      assert.match(fs.readFileSync(lockPath, 'utf8'), new RegExp(`^pid=${process.pid}$`, 'm'));
      lock.release();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the lock is released when the process exits without release(): normal exit and an uncaught error', () => {
  const sessionUrl = new URL('./session.mjs', import.meta.url).href;
  for (const tail of ['', "throw new Error('boom');"]) {
    const root = tempDir('bs-b04-exit-');
    const lockPath = path.join(root, 'booksmith-exe.lock');
    try {
      const code = `const { acquireExeLock } = await import(${JSON.stringify(sessionUrl)});
        await acquireExeLock({ lockPath: ${JSON.stringify(lockPath)} });
        console.log('LOCKED');
        ${tail}`;
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        encoding: 'utf8',
      });
      // The child must prove it really reached the lock; otherwise "no file" is an empty pass.
      assert.match(child.stdout, /LOCKED/, `child reached the lock: ${child.stderr}`);
      assert.equal(fs.existsSync(lockPath), false, tail || 'normal exit');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------- no orphan exe left behind

test('I-3: release kills every tracked live child BEFORE it removes the lock, and forgets them', async () => {
  const root = tempDir('bs-i3-order-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  try {
    const events = [];
    const lock = await acquireExeLock({
      lockPath,
      kill: (pid) => events.push({ pid, lockStillThere: fs.existsSync(lockPath) }),
    });
    trackChild(910001);
    trackChild(910002);
    untrackChild(910002); // a process that exits on its own is not killed
    lock.release();
    assert.deepEqual(events, [{ pid: 910001, lockStillThere: true }]);
    assert.equal(fs.existsSync(lockPath), false, 'the lock is removed after the kill');
    assert.deepEqual(liveChildren(), []);
    lock.release(); // a second release is harmless, it does not kill again
    assert.equal(events.length, 1);
  } finally {
    for (const pid of liveChildren()) untrackChild(pid);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('I-3: killLiveChildren survives a throwing killer and clears the set; SIGINT and SIGTERM handlers come and go with the lock', async () => {
  trackChild(910003);
  trackChild(910004);
  const seen = [];
  killLiveChildren((pid) => {
    seen.push(pid);
    throw new Error('already gone');
  });
  assert.deepEqual(seen.sort(), [910003, 910004]);
  assert.deepEqual(liveChildren(), []);

  const root = tempDir('bs-i3-signals-');
  try {
    const before = [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')];
    const lock = await acquireExeLock({ lockPath: path.join(root, 'x.lock') });
    assert.equal(process.listenerCount('SIGINT'), before[0] + 1);
    assert.equal(process.listenerCount('SIGTERM'), before[1] + 1);
    lock.release();
    assert.deepEqual([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')], before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('I-3: a crashing run kills its tracked child process and still removes the lock (real process tree)', async () => {
  const root = tempDir('bs-i3-crash-');
  const lockPath = path.join(root, 'booksmith-exe.lock');
  const sessionUrl = new URL('./session.mjs', import.meta.url).href;
  try {
    const code = `const { acquireExeLock, trackChild } = await import(${JSON.stringify(sessionUrl)});
      const { spawn } = await import('node:child_process');
      // detached: libuv puts non-detached children in a Windows job object (they die with the parent); to prove the orphan exe
      // scenario (a process that escaped the job object) it is started detached.
      const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
      kid.unref();
      trackChild(kid.pid);
      await acquireExeLock({ lockPath: ${JSON.stringify(lockPath)} });
      console.log('KID=' + kid.pid);
      throw new Error('boom');`;
    const run = spawn(process.execPath, ['--input-type=module', '-e', code], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    run.stdout.on('data', (chunk) => (out += chunk));
    await new Promise((resolve) => run.on('close', resolve));
    const kid = Number(/KID=(\d+)/.exec(out)?.[1]);
    assert.ok(kid > 0, `child reported a pid: ${out}`);
    const alive = () => {
      try {
        process.kill(kid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 80 && alive(); i += 1) await new Promise((r) => setTimeout(r, 50));
    const stillAlive = alive();
    if (stillAlive) process.kill(kid); // so that the test itself does not leave an orphan
    assert.equal(stillAlive, false, 'the tracked child was killed on exit');
    assert.equal(fs.existsSync(lockPath), false, 'the lock was removed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- live evidence of the console listener

/** Fake page: holds the listeners registered with `on`; `emitConsole` emits a console message. */
function fakeConsolePage({ echo }) {
  const handlers = { console: [], pageerror: [] };
  const page = {
    on: (name, handler) => handlers[name]?.push(handler),
    emitConsole: (type, text) =>
      handlers.console.forEach((handler) => handler({ type: () => type, text: () => text })),
    // In-page `console.info(text)`: if the listener is attached the message is echoed with `echo`.
    evaluate: async (_fn, text) => {
      if (echo) page.emitConsole('info', text);
    },
  };
  return page;
}

test('M-2: the probe is captured by a live listener, kept out of rec.console, and proves liveness', async () => {
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  const page = fakeConsolePage({ echo: true });
  attachConsoleCapture(page, rec, 'A');
  assert.equal(await proveConsoleListener(page, rec, 'A', { timeoutMs: 200 }), true);
  assert.equal(rec.probes.length, 1);
  assert.equal(rec.console.length, 0, 'probe messages never enter console counts');
  page.emitConsole('error', 'real error');
  assert.deepEqual(
    rec.console.map((entry) => [entry.session, entry.type, entry.text]),
    [['A', 'error', 'real error']],
  );
});

test('M-2: a listener that never sees the probe is reported as not attached', async () => {
  const rec = { console: [], pageErrors: [], requests: [] };
  const page = fakeConsolePage({ echo: false });
  attachConsoleCapture(page, rec, 'A');
  assert.equal(await proveConsoleListener(page, rec, 'A', { timeoutMs: 120 }), false);
  assert.deepEqual(rec.probes, []);
});

// ---------------------------------------------------------------- launch diagnostics

/**
 * A fake exe process: there is no real process; `stdout`/`stderr` are EventEmitters instead of real `child_process` pipes.
 * `emit` lets the test produce output while waiting for the full CDP.
 */
function fakeLaunchChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

/**
 * Runs `launchSession` with a fake process + a fake CDP waiter and captures the rejection. There is no real spawn/taskkill
 * (`spawnFn`/`kill` are injected); `waitForCdp` calls `emit(child)` and returns `outcome`.
 */
async function rejectLaunch({
  pid,
  vars,
  outcome = 'timeout',
  emit = () => undefined,
  mask,
  kill = () => undefined,
  args = [],
}) {
  const child = fakeLaunchChild(pid);
  const spawned = [];
  const settled = await launchSession({
    env: { vars },
    exe: 'fake-booksmith-tauri.exe',
    rec: {},
    label: 'T',
    port: 9222,
    args,
    spawnFn: (exe, args, options) => {
      spawned.push({ exe, args, options });
      return child;
    },
    waitForCdp: async () => {
      emit(child);
      return outcome;
    },
    mask,
    kill,
  }).then(
    (session) => ({ session, error: null }),
    (error) => ({ session: null, error }),
  );
  untrackChild(child.pid);
  return { ...settled, child, spawned };
}

test('launchSession: a CDP timeout carries stdoutTail/stderrTail (last 8 KB) and the WebView2 log path', async () => {
  const outText = `${'O'.repeat(DIAG_TAIL_BYTES * 2)}STDOUT-TAIL-MARKER`;
  const errText = `${'E'.repeat(DIAG_TAIL_BYTES + 500)}STDERR-TAIL-MARKER`;
  const vars = {
    CI: 'false',
    USERPROFILE: 'C:\\Users\\smoke-user',
    APPDATA: 'C:\\Users\\smoke-user\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\smoke-user\\AppData\\Local',
  };
  const initialArgs = ['C:\\books\\synthetic.pdf'];
  const { error, spawned } = await rejectLaunch({
    pid: 940_101,
    vars,
    args: initialArgs,
    emit: (child) => {
      child.stdout.emit('data', Buffer.from(outText));
      child.stderr.emit('data', Buffer.from(errText));
    },
  });
  assert.ok(error instanceof LaunchError, `expected LaunchError, got ${error}`);
  // The last 8 KB: the tail is kept (the first overflowing part is dropped).
  assert.ok(error.stdoutTail.endsWith('STDOUT-TAIL-MARKER'));
  assert.ok(error.stderrTail.endsWith('STDERR-TAIL-MARKER'));
  assert.ok(error.stdoutTail.length <= DIAG_TAIL_BYTES, `stdout tail ${error.stdoutTail.length}`);
  assert.ok(error.stderrTail.length <= DIAG_TAIL_BYTES, `stderr tail ${error.stderrTail.length}`);
  assert.match(error.message, /CDP port did not open within 30 s \(port 9222\)/);
  assert.match(error.message, /WebView2 log/);
  // The WebView2 log is in the WebView2 profile under the isolated LOCALAPPDATA (the real profile path is masked).
  assert.equal(error.webview2LogDir, '%LOCALAPPDATA%\\BookSmith\\webview2');
  assert.equal(error.webview2LogFile, '%LOCALAPPDATA%\\BookSmith\\webview2\\debug.log');
  assert.equal(error.cdpPort, 9222);
  assert.equal(error.cdpTimeoutMs, CDP_TIMEOUT_LOCAL_MS);
  // The first launch argument is passed to the exe unchanged.
  assert.deepEqual(spawned[0].args, initialArgs);
  // Launch environment: the CDP port and the WebView2 log are in the SAME variable; the exe output is collected through a pipe.
  const args = spawned[0].options.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
  assert.match(args, /--remote-debugging-port=9222/);
  assert.match(args, /--enable-logging --v=1/);
  assert.equal(spawned[0].options.env.BOOKSMITH_TEST_CDP_PORT, '9222');
  // At every launch the child process's env carries BOOKSMITH_TEST_ROOT (the test hook reads it at process
  // start; if the harness forgets this variable, books cannot be added).
  assert.equal(spawned[0].options.env.BOOKSMITH_TEST_ROOT, DEFAULT_TEST_ROOT);
  assert.equal(spawned[0].options.env.USERPROFILE, vars.USERPROFILE); // the existing env is kept
  assert.equal(spawned[0].options.stdio[1], 'pipe');
  assert.equal(spawned[0].options.stdio[2], 'pipe');
});

test('launchSession: CDP wait is 120 s on CI, 30 s locally, BS_CDP_TIMEOUT_MS overrides both', async () => {
  assert.equal(CDP_TIMEOUT_CI_MS, 120_000);
  assert.equal(CDP_TIMEOUT_LOCAL_MS, 30_000);
  assert.equal(cdpTimeoutMs({ CI: 'true' }), CDP_TIMEOUT_CI_MS);
  assert.equal(cdpTimeoutMs({}), CDP_TIMEOUT_LOCAL_MS);
  assert.equal(cdpTimeoutMs({ CI: 'false' }), CDP_TIMEOUT_LOCAL_MS);
  assert.equal(cdpTimeoutMs({ CI: 'true', BS_CDP_TIMEOUT_MS: '45000' }), 45_000);
  assert.equal(cdpTimeoutMs({ BS_CDP_TIMEOUT_MS: '120000' }), 120_000);
  // An invalid/zero override is ignored (no indefinite wait).
  assert.equal(cdpTimeoutMs({ BS_CDP_TIMEOUT_MS: '0' }), CDP_TIMEOUT_LOCAL_MS);
  assert.equal(cdpTimeoutMs({ CI: 'true', BS_CDP_TIMEOUT_MS: 'nope' }), CDP_TIMEOUT_CI_MS);
  // launchSession passes this duration to the CDP waiter (the error carries the same value).
  for (const [vars, expected] of [
    [{ CI: 'true' }, CDP_TIMEOUT_CI_MS],
    [{ CI: 'false' }, CDP_TIMEOUT_LOCAL_MS],
    [{ BS_CDP_TIMEOUT_MS: '8000' }, 8000],
  ]) {
    const { error } = await rejectLaunch({ pid: 940_200 + expected / 1000, vars });
    assert.equal(error.cdpTimeoutMs, expected);
    assert.match(error.message, new RegExp(`within ${expected / 1000} s`));
  }
});

test('launchSession: an app that exits before CDP opens fails fast with the exit code and its output', async () => {
  const { error } = await rejectLaunch({
    pid: 940_301,
    vars: { LOCALAPPDATA: 'C:\\Work\\AppData\\Local' },
    outcome: 'exited',
    emit: (child) => {
      child.exitCode = 3;
      child.stdout.emit('data', Buffer.from('startup failed: no window\n'));
    },
  });
  assert.match(error.message, /exited \(code 3\) before CDP opened/);
  assert.equal(error.exitCode, 3);
  assert.match(error.stdoutTail, /startup failed/);
});

test('launchSession: a spawn error fails at once with the spawn reason (no CDP timeout wait)', async () => {
  // The spawn error's own message also carries the exe path (under the real profile): it must be masked.
  const exe =
    'C:\\Users\\ada-lovelace\\Desktop\\Papers\\Claude\\BookSmith\\target\\release\\booksmith-tauri.exe';
  const spawnError = Object.assign(new Error(`spawn ${exe} EACCES`), { code: 'EACCES' });
  const began = Date.now();
  const { error } = await rejectLaunch({
    pid: undefined, // the process never started: no pid, exitCode stays null
    vars: {
      USERPROFILE: 'C:\\Users\\ada-lovelace',
      LOCALAPPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Local',
    },
    emit: (child) => {
      child.emit('error', spawnError);
    },
    kill: () => {
      throw new Error('kill must not run for a process that never started');
    },
  });
  assert.ok(error instanceof LaunchError, `expected LaunchError, got ${error}`);
  assert.match(error.message, /could not be started/);
  assert.match(error.message, /EACCES/);
  assert.match(error.message, /spawn .*booksmith-tauri\.exe/);
  assert.equal(error.outcome, 'spawn-error');
  assert.equal(error.spawnErrorCode, 'EACCES');
  assert.match(error.spawnErrorMessage, /spawn .*booksmith-tauri\.exe/);
  assert.match(error.spawnErrorMessage, /%USERPROFILE%\\Desktop\\Papers/);
  assert.doesNotMatch(error.spawnErrorMessage, /ada-lovelace/i);
  assert.doesNotMatch(error.message, /ada-lovelace/i);
  assert.equal(error.stdoutTail, '');
  // For an empty tail the 100 ms drain is not awaited; the CDP timeout (30/120 s) is never awaited.
  assert.ok(error.elapsedMs < 90, `elapsed ${error.elapsedMs} ms`);
  assert.ok(Date.now() - began < 1000, 'returned without the CDP timeout');
});

test('diag_never_contains_user_profile_path', async () => {
  const vars = {
    USERPROFILE: 'C:\\Users\\ada-lovelace',
    APPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Local',
  };
  const masked = maskProfilePaths(
    'open C:\\Users\\ada-lovelace\\AppData\\Local\\BookSmith\\webview2\\debug.log and c:/users/ada-lovelace/AppData/Local/x',
    vars,
  );
  assert.doesNotMatch(masked, /ada-lovelace/i);
  assert.match(masked, /%LOCALAPPDATA%/);
  assert.match(masked, /%USERPROFILE%/);
  // Even if the exe's own output writes the real profile, no user name remains in any of the diagnostic fields.
  const { error } = await rejectLaunch({
    pid: 940_401,
    vars,
    emit: (child) => {
      child.stdout.emit(
        'data',
        Buffer.from('profile: C:\\Users\\ada-lovelace\\AppData\\Roaming\\BookSmith\n'),
      );
      child.stderr.emit(
        'data',
        Buffer.from('cache: C:/Users/ada-lovelace/AppData/Local/BookSmith/cache\n'),
      );
    },
  });
  const diagnostics = [
    error.message,
    error.stdoutTail,
    error.stderrTail,
    error.webview2LogDir,
    error.webview2LogFile,
  ].join('\n');
  assert.doesNotMatch(diagnostics, /ada-lovelace/i);
  assert.match(error.stdoutTail, /%APPDATA%/);
  assert.match(error.stderrTail, /%LOCALAPPDATA%/);
});

test('diag masking: 8.3 short names and a bare username are masked too (word boundary, case-insensitive)', () => {
  const vars = {
    USERPROFILE: 'C:\\Users\\ada-lovelace',
    APPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Local',
  };
  const masked = maskProfilePaths(
    [
      'short: C:\\Users\\ADA-LO~1\\AppData\\Local\\BookSmith\\webview2',
      'bare: ada-lovelace opened the app',
      'bare upper: ADA-LOVELACE',
      'driveless: \\\\server\\Users\\ada-lovelace\\share',
    ].join('\n'),
    vars,
  );
  // The 8.3 short name (ADA-LO~1) is masked as a `Users\<name>` form without computing the name.
  assert.match(masked, /%USERPROFILE%\\AppData\\Local\\BookSmith/);
  assert.match(masked, /%USERNAME% opened the app/);
  assert.match(masked, /%USERNAME%/);
  assert.doesNotMatch(masked, /ada-lovelace/i);
  assert.doesNotMatch(masked, /ADA-LO~1/i);
  assert.doesNotMatch(masked, /%USERPROFILE%\\Desktop/i);
  // Word boundary: a longer word that carries the user name only as a PREFIX is unchanged.
  assert.equal(maskProfilePaths('token ada-lovelace2 stays', vars), 'token ada-lovelace2 stays');
});

test('diag masking: the repo mask runs before the profile mask (repo under %USERPROFILE%\\Desktop never leaks)', async () => {
  const vars = {
    USERPROFILE: 'C:\\Users\\ada-lovelace',
    APPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Local',
  };
  const repo = 'C:\\Users\\ada-lovelace\\Desktop\\Papers\\Claude\\BookSmith';
  const repoMask = (value) => String(value).replaceAll(repo, '<repo>');
  const { error } = await rejectLaunch({
    pid: 940_501,
    vars,
    mask: repoMask,
    emit: (child) => {
      child.stderr.emit(
        'data',
        Buffer.from(`exe: ${repo}\\target\\release\\booksmith-tauri.exe\n`),
      );
      child.stdout.emit(
        'data',
        Buffer.from('app data: C:\\Users\\ada-lovelace\\AppData\\Roaming\\BookSmith\n'),
      );
    },
  });
  const text = [error.message, error.stdoutTail, error.stderrTail, error.webview2LogDir].join('\n');
  // The repo path goes through the repo mask FIRST; the profile mask can no longer turn it into `%USERPROFILE%\Desktop\...`.
  assert.match(text, /<repo>\\target\\release/);
  assert.doesNotMatch(text, /ada-lovelace|Papers/i);
  assert.doesNotMatch(text, /%USERPROFILE%[\\/]Desktop/i);
  assert.match(error.stdoutTail, /%APPDATA%\\BookSmith/);
});

test('real-smoke: a fatal launch failure still writes real-smoke-summary.json (verdict.fatal, stage launch)', () => {
  const root = tempDir('bs-ui1-summary-');
  try {
    const summaryFile = path.join(root, 'real-smoke-summary.json');
    const error = new LaunchError('CDP port did not open within 120 s (port 9)', {
      stdoutTail: 'out tail',
      stderrTail: 'err tail',
      webview2LogDir: '%LOCALAPPDATA%\\BookSmith\\webview2',
      webview2LogFile: '%LOCALAPPDATA%\\BookSmith\\webview2\\debug.log',
      exitCode: null,
      signalCode: null,
      cdpPort: 9,
      cdpTimeoutMs: 120_000,
      outcome: 'timeout',
      elapsedMs: 120_000,
      browserFlags: ['--type=browser --remote-debugging-port=9'],
      listeners: ['127.0.0.1:9'],
    });
    const written = writeLaunchFailureSummary({
      summaryFile,
      meta: {
        exe: 'x.exe',
        dataDir: '%TEMP%\\run-x',
        target: 'exe',
        quick: false,
        startedAt: '2026-11-05T00:00:00.000Z',
      },
      cdpPort: 9,
      // Step states recorded before the fatal error are kept.
      steps: [stepResult('1', 'empty library', true), stepResult('2', 'add 25 books', false)],
      allowSkip: new Set(),
      error,
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(summaryFile, 'utf8')), written);
    assert.equal(written.verdict.fatal, true);
    assert.equal(written.verdict.stage, 'launch');
    assert.equal(written.verdict.pass, false);
    assert.equal(written.verdict.total, 2);
    assert.deepEqual(written.verdict.failed, ['2']);
    assert.equal(written.partial, false);
    assert.match(written.verdict.error, /CDP port did not open/);
    assert.deepEqual(
      written.steps.map((step) => [step.id, step.pass]),
      [
        ['1', true],
        ['2', false],
      ],
    );
    assert.equal(written.diagnostics.stdoutTail, 'out tail');
    assert.equal(written.diagnostics.stderrTail, 'err tail');
    assert.equal(written.diagnostics.webview2LogDir, '%LOCALAPPDATA%\\BookSmith\\webview2');
    assert.equal(written.diagnostics.cdpPort, 9);
    assert.equal(written.diagnostics.cdpTimeoutMs, 120_000);
    assert.deepEqual(written.diagnostics.browserFlags, [
      '--type=browser --remote-debugging-port=9',
    ]);
    assert.deepEqual(written.diagnostics.listeners, ['127.0.0.1:9']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('real-smoke: the fatal summary never contains the profile path or the username (repo mask first)', () => {
  const root = tempDir('bs-ui1-summary-mask-');
  try {
    const summaryFile = path.join(root, 'real-smoke-summary.json');
    const vars = {
      USERPROFILE: 'C:\\Users\\ada-lovelace',
      APPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\ada-lovelace\\AppData\\Local',
    };
    const repo = 'C:\\Users\\ada-lovelace\\Desktop\\Papers\\Claude\\BookSmith';
    const error = new LaunchError(`spawn ${repo}\\target\\release\\booksmith-tauri.exe EACCES`, {
      stdoutTail: 'data: C:\\Users\\ada-lovelace\\AppData\\Roaming\\BookSmith\n',
      stderrTail: `exe: ${repo}\\target\\release\\booksmith-tauri.exe\n`,
      webview2LogDir: 'C:\\Users\\ada-lovelace\\AppData\\Local\\BookSmith\\webview2',
      webview2LogFile: 'C:\\Users\\ada-lovelace\\AppData\\Local\\BookSmith\\webview2\\debug.log',
      exitCode: null,
      signalCode: null,
      cdpPort: 1,
      cdpTimeoutMs: 1000,
      outcome: 'spawn-error',
      spawnErrorCode: 'EACCES',
      spawnErrorMessage: `spawn ${repo}\\target\\release\\booksmith-tauri.exe EACCES`,
      elapsedMs: 1,
    });
    const written = writeLaunchFailureSummary({
      summaryFile,
      meta: { target: 'exe', quick: false },
      cdpPort: 1,
      steps: [],
      error,
      // The repo mask FIRST: the profile mask cannot turn the repo path into `%USERPROFILE%\Desktop\...`.
      mask: (value) => String(value).replaceAll(repo, '<repo>'),
      profileVars: vars,
    });
    const text = JSON.stringify(written);
    assert.match(text, /<repo>/);
    assert.doesNotMatch(text, /ada-lovelace|Papers/i);
    assert.doesNotMatch(text, /%USERPROFILE%[\\/]Desktop/i);
    assert.match(written.diagnostics.stdoutTail, /%APPDATA%\\BookSmith/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cdpSnapshot: keeps only WebView2 debugging flags and the CDP listener; non-Windows is null', () => {
  assert.deepEqual(cdpSnapshot({ port: 9222, platform: 'linux' }), {
    browserFlags: null,
    listeners: null,
  });
  const run = (file) =>
    file === 'netstat.exe'
      ? '  TCP    127.0.0.1:9222    0.0.0.0:0    LISTENING    4242\r\n  TCP    0.0.0.0:445    0.0.0.0:0    LISTENING    4\r\n'
      : '"C:/Users/secret/msedgewebview2.exe" --type=browser --remote-debugging-port=9222 --enable-logging --v=1 --user-data-dir=C:/Users/secret/x';
  const snapshot = cdpSnapshot({ port: 9222, run, platform: 'win32' });
  assert.deepEqual(snapshot.listeners, ['127.0.0.1:9222']);
  assert.deepEqual(snapshot.browserFlags, [
    '--type=browser --remote-debugging-port=9222 --enable-logging --v=1',
  ]);
  assert.doesNotMatch(JSON.stringify(snapshot), /secret/, 'no profile path in the snapshot');
  // If the command does not run the diagnosis does not drop.
  const broken = cdpSnapshot({
    port: 9222,
    run: () => {
      throw new Error('boom');
    },
    platform: 'win32',
  });
  assert.deepEqual(broken, { browserFlags: [], listeners: [] });
});
