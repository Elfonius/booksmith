// Pure helpers of the real-exe smoke (moved out of real-smoke.mjs; the bodies are unchanged).
// They need no exe, browser or network; unit tested (scripts/smoke/modules.test.mjs, scripts/real-smoke.test.mjs).

/** Timer wait (pure). */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- pure helpers (tested)

/** The app's own origins; every network request outside these is an "external request". */
export const INTERNAL_ORIGINS = new Set([
  'http://tauri.localhost',
  'http://ipc.localhost',
  'http://bsasset.localhost',
]);

/** Non-network schemes (data/blob/about) do not count as requests. */
const NON_NETWORK_SCHEMES = new Set(['data:', 'blob:', 'about:']);

/** External (non-app-origin) request URLs. */
export function externalRequests(urls) {
  const out = [];
  for (const raw of urls) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      out.push(raw);
      continue;
    }
    if (NON_NETWORK_SCHEMES.has(parsed.protocol)) continue;
    if (!INTERNAL_ORIGINS.has(parsed.origin)) out.push(raw);
  }
  return out;
}

/**
 * Is the page the app's own page (`http://tauri.localhost`)? When attached over CDP, WebView2
 * may still be on `about:blank`; in that case `reload()` cancels the real first navigation
 * (`ERR_ABORTED`) and the window stays white (a random white window on reopen after closing).
 */
export function isAppPageUrl(url) {
  try {
    return new URL(url).origin === 'http://tauri.localhost';
  } catch {
    return false;
  }
}

/** Tauri IPC command name -> count; only `http://ipc.localhost/<command>` requests (a query/path suffix is ignored). */
export function ipcCommandCounts(urls) {
  const counts = {};
  for (const raw of urls) {
    const match = /^http:\/\/ipc\.localhost\/([^/?#]+)/.exec(raw);
    if (match === null) continue;
    counts[match[1]] = (counts[match[1]] ?? 0) + 1;
  }
  return counts;
}

/** The request count of a given IPC command. */
export function countIpcRequests(urls, cmd) {
  return ipcCommandCounts(urls)[cmd] ?? 0;
}

/** The IPC command count among requests after `fromIndex` (inclusive): requests before the observed document are not counted. */
export function countIpcRequestsSince(urls, fromIndex, cmd) {
  return countIpcRequests(urls.slice(Math.max(0, fromIndex)), cmd);
}

/**
 * When CDP attached, had the first document already loaded as the app's own page? If so, that document's startup
 * console/IPC cannot be observed (`attachedAfterLoad`); if it attached on `about:blank` or while loading,
 * the first document is seen from the start.
 */
export function attachedAfterLoad({ url, readyState }) {
  return isAppPageUrl(url) && readyState === 'complete';
}

/** Extracts the error codes (`'code': 'error....'`) in the `src/ipc/errorKey.ts` source. */
export function parseErrorCodes(source) {
  const codes = [];
  for (const match of source.matchAll(/'?([a-z][a-z-]*)'?:\s*'error\./g)) codes.push(match[1]);
  return codes;
}

/** Does the notification show a raw error code (does it contain a code string or is it not a sentence)? */
export function toastLooksLikeRawCode(text, codes) {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return true;
  // Code tokens are lower case + hyphen only; they do not occur in a natural sentence (e.g. `unsupported-extension`).
  // No case folding is needed: a raw code would always be shown with this spelling.
  if (codes.some((code) => trimmed.includes(code))) return true;
  return trimmed.split(/\s+/).length < 4;
}

/** Is the first element the expected id (ordering evidence)? */
export function firstIs(ids, expected) {
  return Array.isArray(ids) && ids.length > 0 && ids[0] === expected;
}

/** The shortest distance between a point and a rectangle (0 if the point is inside). Rect: {x, y, w, h}. */
export function distanceToRect(point, rect) {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.w));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.h));
  return Math.hypot(dx, dy);
}

/**
 * The shortest distance between two rectangles (0 if they intersect/touch). Rect: {x, y, w, h}. For the selection bubble: a wide bubble
 * pinned to the window edge leans against the selection with its body, not with its top-left corner.
 */
export function rectGap(a, b) {
  const dx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), 0);
  const dy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h), 0);
  return Math.hypot(dx, dy);
}

/** The first entry containing `needle` in the sequential toast log (null if none). */
export function findToast(toasts, needle) {
  return toasts.find((toast) => String(toast.text).includes(needle)) ?? null;
}

/** The Win32 class name of the main window (tao/Tauri). Tells it apart from the process's other top-level windows. */
export const MAIN_WINDOW_CLASS = 'Tauri Window';

/** The close-latency limit: after pressing X the window must close within this time. */
export const CLOSE_LIMIT_MS = 3000;

/** The number of windows posted from the `close-window.ps1` output (`POSTED n`); 0 if there is no window. */
export function parseCloseOutput(out) {
  const match = /POSTED (\d+)/.exec(String(out ?? ''));
  return match === null ? 0 : Number(match[1]);
}

/** Did the close measurement pass: the request went out, the process exited with code 0 within the limit. */
export function closeVerdict(measure, limitMs = CLOSE_LIMIT_MS) {
  return (
    measure.posted > 0 && measure.exited === true && measure.exitCode === 0 && measure.ms <= limitMs
  );
}

/**
 * The close-step decision. `pass`: the close measurement passed. `skip` ONLY if all three of these hold: we are on CI
 * (`CI === 'true'`), the app process is still alive (`exited === false`, i.e. waiting for the close timed
 * out) and the close script explicitly reported `NO_WINDOW`. A crashed/exited app, PowerShell failing to start,
 * a timeout or empty output is always `fail` (these cases are not evidence that there is no window).
 */
export function classifyClose(measure, env, limitMs = CLOSE_LIMIT_MS) {
  if (closeVerdict(measure, limitMs)) return 'pass';
  const noWindowReported = String(measure.output ?? '').includes('NO_WINDOW');
  const noWindow = measure.posted === 0 && measure.exited === false && noWindowReported;
  if (noWindow && env?.CI === 'true') return 'skip';
  return 'fail';
}

/**
 * Close request: the `WM_SYSCOMMAND/SC_CLOSE` that the user's X button produces, **only to the main
 * window** (class `Tauri Window`) and only to the given process id. `taskkill /PID` (without /F) and
 * `Process.CloseMainWindow` send WM_CLOSE to the process's *first* top-level window; this is sometimes Windows'
 * `MicrosoftWindowsTooltip` window and the app never closes (the root cause of the intermittent "3 of 5 hangs":
 * measured, not an app bug). No general keyboard/mouse input.
 */
export const CLOSE_PS1 = `
param([int]$ProcId)
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class CloseWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static int Close(uint pid) {
    int n = 0;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid) return true;
      var c = new StringBuilder(64); GetClassName(h, c, 64);
      if (c.ToString() != "${MAIN_WINDOW_CLASS}") return true;
      PostMessage(h, 0x0112, (IntPtr)0xF060, IntPtr.Zero);
      n++; return true;
    }, IntPtr.Zero);
    return n;
  }
}
"@
$n = [CloseWin]::Close([uint32]$ProcId)
if ($n -gt 0) { Write-Output "POSTED $n"; exit 0 } else { Write-Output 'NO_WINDOW'; exit 2 }
`;

// ---------------------------------------------------------------- console listener liveness probe

/** The prefix of the probe message; the page writes `console.info('[bs-probe] <nonce>')`. */
export const PROBE_PREFIX = '[bs-probe] ';

/** A single-use probe id from the session label + process + time + a random part. */
export const makeProbeNonce = (label = '') =>
  `${label}-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The probe message to be written to the page. */
export const probeText = (nonce) => `${PROBE_PREFIX}${nonce}`;

/** The id if it is a probe message, otherwise `null`. */
export function parseProbe(text) {
  const value = String(text ?? '');
  return value.startsWith(PROBE_PREFIX) ? value.slice(PROBE_PREFIX.length).trim() : null;
}

/**
 * Records a console message: a probe message goes to `rec.probes` (it does not enter the console counts), the others to `rec.console`.
 * `entry`: `{ session, type, text, atMs }`.
 */
export function recordConsoleMessage(rec, entry) {
  const nonce = parseProbe(entry.text);
  if (nonce === null) {
    rec.console.push(entry);
    return;
  }
  rec.probes ??= [];
  rec.probes.push({ session: entry.session, nonce });
}

/**
 * The decision of step 8: every session's listener probe must have been caught; with no sessions it does not pass either ("0 errors" without evidence).
 * @param {{ label?: string; consoleProbe?: boolean }[]} sessions
 */
export function consoleListenerCheck(sessions) {
  const missing = sessions
    .filter((entry) => entry.consoleProbe !== true)
    .map((entry) => entry.label ?? '?');
  return { ok: sessions.length > 0 && missing.length === 0, missing, sessions: sessions.length };
}

// ---------------------------------------------------------------- console accountability and the IPC idle criterion

const toRegExp = (pattern) => {
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern.source, pattern.flags);
  re.lastIndex = 0; // a pattern with g/y flags must not carry state between entries
  return re;
};

/**
 * Matches console entries against the steps' expected-error declarations. Only entries within the step's own range
 * (`from` inclusive, `to` exclusive), of the declared type (`type`, default `error`), matching the pattern and not exceeding the `max`
 * budget count as "expected"; every other `error`/`warning` is unexpected.
 * There is no known-warning list: no message is covered without a declaration.
 * `ranges[i].expect[j].pattern` may be a RegExp or `{ source, flags }` (the form read from JSON).
 */
function classifyConsole(entries, ranges) {
  const claimed = new Set();
  const expected = [];
  for (const range of ranges) {
    const used = range.expect.map(() => 0);
    let count = 0;
    const to = Math.min(range.to, entries.length);
    for (let index = Math.max(0, range.from); index < to; index += 1) {
      const entry = entries[index];
      if (claimed.has(index) || (entry.type !== 'error' && entry.type !== 'warning')) continue;
      const hit = range.expect.findIndex(
        (item, j) =>
          (item.type ?? 'error') === entry.type &&
          used[j] < item.max &&
          toRegExp(item.pattern).test(entry.text),
      );
      if (hit === -1) continue;
      used[hit] += 1;
      claimed.add(index);
      count += 1;
    }
    if (count > 0) expected.push({ stepId: range.stepId, count });
  }
  return { claimed, expected };
}

/** Undeclared (or out-of-scope/over-budget) `error`/`warning` entries; the FAIL examples of step 8. */
export function unexpectedConsole(entries, ranges) {
  const { claimed } = classifyConsole(entries, ranges);
  return entries.filter(
    (entry, index) => !claimed.has(index) && (entry.type === 'error' || entry.type === 'warning'),
  );
}

export function attributeConsole(entries, ranges) {
  const { expected } = classifyConsole(entries, ranges);
  const unexpected = unexpectedConsole(entries, ranges);
  return {
    unexpectedErrors: unexpected.filter((entry) => entry.type === 'error').length,
    unexpectedWarnings: unexpected.filter((entry) => entry.type === 'warning').length,
    expected,
  };
}

/** Is IPC idle: no call in flight and `quietMs` has passed since the last activity (on the in-page `performance.now()` axis). */
export function isIpcIdle({ inflight, lastActivityMs, nowMs, quietMs }) {
  return inflight === 0 && nowMs - lastActivityMs >= quietMs;
}
