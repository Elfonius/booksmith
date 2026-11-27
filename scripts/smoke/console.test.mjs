// Tests for console accountability, the IPC-idle criterion, the idempotent observer and the reload ban.
// No exe, browser or network needed; the in-page script is evaluated in `node:vm` on a fake window/document.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { INIT_SCRIPT } from './hooks.mjs';
import { refreshLibrary } from './helpers.mjs';
import {
  attachedAfterLoad,
  attributeConsole,
  consoleListenerCheck,
  countIpcRequestsSince,
  isIpcIdle,
  makeProbeNonce,
  parseProbe,
  probeText,
  recordConsoleMessage,
  unexpectedConsole,
} from './pure.mjs';

const E404 = {
  type: 'error',
  text: 'Failed to load resource: the server responded with a status of 404',
};

test('attributeConsole: a declared error inside its step range is expected, not a failure', () => {
  const entries = [E404];
  const ranges = [
    {
      stepId: '23',
      from: 0,
      to: 1,
      expect: [{ pattern: /status of 404/, max: 2, why: 'missing file' }],
    },
  ];
  assert.deepEqual(attributeConsole(entries, ranges), {
    unexpectedErrors: 0,
    unexpectedWarnings: 0,
    expected: [{ stepId: '23', count: 1 }],
  });
});

test('attributeConsole: the same error outside the range, over budget, or undeclared is a failure', () => {
  const declared = { pattern: /status of 404/, max: 2, why: 'x' };
  assert.equal(attributeConsole([E404], []).unexpectedErrors, 1); // no range
  assert.equal(
    attributeConsole([E404, E404, E404], [{ stepId: '23', from: 0, to: 3, expect: [declared] }])
      .unexpectedErrors,
    1,
  ); // 3 > max 2
  assert.equal(
    attributeConsole([E404], [{ stepId: '23', from: 0, to: 1, expect: [] }]).unexpectedErrors,
    1,
  ); // not reported
  // The same error outside the range also slips through next to a range with a reported error.
  const out = attributeConsole(
    [E404, E404],
    [{ stepId: '23', from: 0, to: 1, expect: [declared] }],
  );
  assert.equal(out.unexpectedErrors, 1);
  assert.deepEqual(out.expected, [{ stepId: '23', count: 1 }]);
});

test('attributeConsole: the two reload messages are NOT silently known; any warning counts', () => {
  const w = [
    {
      type: 'warning',
      text: 'IPC custom protocol failed, Tauri will now use the postMessage interface instead TypeError: Failed to fetch',
    },
    {
      type: 'warning',
      text: "[TAURI] Couldn't find callback id 1234. This might happen when the app is reloaded while Rust is running an asynchronous operation.",
    },
  ];
  assert.equal(attributeConsole(w, []).unexpectedWarnings, 2);
});

test('attributeConsole: declared type is respected and other console types are ignored', () => {
  const warn = { type: 'warning', text: 'deprecated thing' };
  const log = { type: 'log', text: 'hello' };
  const ranges = [
    {
      stepId: '5',
      from: 0,
      to: 3,
      expect: [{ pattern: /deprecated/, max: 1, why: 'w', type: 'warning' }],
    },
  ];
  assert.deepEqual(attributeConsole([warn, log, E404], ranges), {
    unexpectedErrors: 1, // 404 not reported; a report of type 'warning' does not cover the error
    unexpectedWarnings: 0,
    expected: [{ stepId: '5', count: 1 }],
  });
});

test('attributeConsole: a global-flag pattern matches every entry (no lastIndex carry-over)', () => {
  const ranges = [
    { stepId: '9', from: 0, to: 3, expect: [{ pattern: /status of 404/g, max: 3, why: 'x' }] },
  ];
  assert.equal(attributeConsole([E404, E404, E404], ranges).unexpectedErrors, 0);
});

test('isIpcIdle needs no in-flight call and a quiet window', () => {
  assert.equal(isIpcIdle({ inflight: 0, lastActivityMs: 1000, nowMs: 1400, quietMs: 300 }), true);
  assert.equal(isIpcIdle({ inflight: 1, lastActivityMs: 0, nowMs: 5000, quietMs: 300 }), false);
  assert.equal(isIpcIdle({ inflight: 0, lastActivityMs: 1000, nowMs: 1100, quietMs: 300 }), false);
});

test('INIT_SCRIPT is idempotent: a second evaluation keeps toasts and builds exactly one observer', () => {
  let observers = 0;
  const document = {
    readyState: 'complete',
    documentElement: {},
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const window = {
    document,
    addEventListener() {},
    MutationObserver: class {
      constructor() {
        observers += 1;
      }
      observe() {}
    },
  };
  const ctx = vm.createContext({
    window,
    document,
    MutationObserver: window.MutationObserver,
    performance: { now: () => 0 },
    localStorage: { setItem() {} },
  });
  vm.runInContext(INIT_SCRIPT, ctx);
  window.__bsIpc.toasts.push({ text: 'kept', t: 0 });
  vm.runInContext(INIT_SCRIPT, ctx);
  // An array in the vm realm carries a different Array prototype; it is brought to the main realm with Array.from.
  assert.deepEqual(
    Array.from(window.__bsIpc.toasts, (t) => t.text),
    ['kept'],
  );
  assert.equal(observers, 1);
});

/** A fake window with INIT_SCRIPT evaluated inside vm; `fetch` can be supplied, time is advanced by hand. */
function bootPage({ fetch, readyState = 'complete' } = {}) {
  const listeners = [];
  const clock = { now: 100 };
  const document = {
    readyState,
    documentElement: {},
    querySelectorAll: () => [],
    addEventListener: (type, fn) => listeners.push([type, fn]),
  };
  const window = {
    document,
    addEventListener() {},
    fetch,
    MutationObserver: class {
      observe() {}
    },
  };
  const ctx = vm.createContext({
    window,
    document,
    MutationObserver: window.MutationObserver,
    performance: { now: () => clock.now },
    localStorage: { setItem() {} },
  });
  vm.runInContext(INIT_SCRIPT, ctx);
  return { window, document, ctx, clock, listeners };
}

test('INIT_SCRIPT counts in-flight ipc fetches until the body is consumed and wraps fetch only once', async () => {
  let release;
  let bodyDone;
  const response = {
    json: () => new Promise((resolve) => (bodyDone = () => resolve({}))),
  };
  const base = () => new Promise((resolve) => (release = () => resolve(response)));
  const { window, ctx, clock } = bootPage({ fetch: base });
  vm.runInContext(INIT_SCRIPT, ctx); // the second evaluation does not re-wrap fetch
  const pending = window.fetch('http://ipc.localhost/library_books');
  assert.equal(window.__bsIpc.inflight, 1);
  clock.now = 250;
  release();
  await pending;
  // Headers arrived but the body was not read: still in flight.
  assert.equal(window.__bsIpc.inflight, 1);
  const body = response.json();
  clock.now = 400;
  bodyDone();
  await body;
  assert.equal(window.__bsIpc.inflight, 0);
  assert.equal(window.__bsIpc.lastActivity, 400);
  // Non-IPC requests are not counted.
  const other = window.fetch('http://tauri.localhost/x.js');
  assert.equal(window.__bsIpc.inflight, 0);
  release();
  await other;
});

test('INIT_SCRIPT arms the observer on DOMContentLoaded while the document is still loading', () => {
  const { listeners, window } = bootPage({ readyState: 'loading' });
  assert.deepEqual(
    listeners.map(([type]) => type),
    ['DOMContentLoaded'],
  );
  assert.deepEqual(window.__bsIpc.toasts.length, 0);
});

test('attributeConsole: overlapping ranges claim an entry once, the earlier range first', () => {
  const declared = { pattern: /status of 404/, max: 5, why: 'x' };
  const out = attributeConsole(
    [E404, E404],
    [
      { stepId: 'a', from: 0, to: 2, expect: [declared] },
      { stepId: 'b', from: 1, to: 2, expect: [declared] },
    ],
  );
  assert.deepEqual(out, {
    unexpectedErrors: 0,
    unexpectedWarnings: 0,
    expected: [{ stepId: 'a', count: 2 }],
  });
});

test('unexpectedConsole lists only the unclaimed errors and warnings', () => {
  const warn = { type: 'warning', text: 'w' };
  const ranges = [{ stepId: '5', from: 0, to: 1, expect: [{ pattern: /404/, max: 1, why: 'x' }] }];
  assert.deepEqual(unexpectedConsole([E404, warn, { type: 'log', text: 'l' }, E404], ranges), [
    warn,
    E404,
  ]);
});

/** A fake page: `probes` return in order (the last value repeats); reload calls fall into the log. */
function fakePage(probes) {
  const log = { probes: 0, reloads: 0 };
  return {
    log,
    evaluate: async () => {
      const value = probes[Math.min(log.probes, probes.length - 1)];
      log.probes += 1;
      return typeof value === 'function' ? value() : value;
    },
    reload: async () => {
      log.reloads += 1;
    },
  };
}
const FAST = { quietMs: 300, timeoutMs: 400, pollMs: 5 };

test('refreshLibrary waits while IPC is busy and reloads only after it goes idle', async () => {
  const busy = { inflight: 1, lastActivityMs: 0, nowMs: 5000 };
  const idle = { inflight: 0, lastActivityMs: 0, nowMs: 5000 };
  const page = fakePage([busy, busy, idle]);
  await refreshLibrary(page, FAST);
  assert.equal(page.log.probes, 3);
  assert.equal(page.log.reloads, 1);
});

test('refreshLibrary throws instead of reloading when IPC never goes idle', async () => {
  const page = fakePage([{ inflight: 2, lastActivityMs: 0, nowMs: 5000 }]);
  await assert.rejects(refreshLibrary(page, FAST), /IPC not idle after 0\.4 s: 2 in flight/);
  assert.equal(page.log.reloads, 0);
});

test('refreshLibrary throws when the in-page counter is missing', async () => {
  const page = fakePage([null]);
  await assert.rejects(refreshLibrary(page, FAST), /counter is missing/);
  assert.equal(page.log.reloads, 0);
});

test('launchSession installs the hook, then reloads exactly once through refreshLibrary', () => {
  const src = readFileSync(new URL('./session.mjs', import.meta.url), 'utf8').replace(
    /^\s*(\/\/|\*).*$/gm,
    '',
  );
  assert.match(src, /page\.evaluate\(INIT_SCRIPT\)/);
  assert.equal((src.match(/refreshLibrary\(/g) ?? []).length, 1);
  assert.match(src, /observedFromStart/);
});

// Reload forms: dot/space/optional chain, square brackets, location.reload, goto to the same URL.
const RELOAD_FORMS = [
  /\breload\s*\??\.?\s*\(/,
  /\[\s*['"`]reload['"`]\s*\]/,
  /location\s*\.\s*(assign|replace)\s*\(/,
  /\.goto\s*\(\s*(page|[\w.]+)\.url\s*\(\s*\)/,
];

test('no reload form remains outside refreshLibrary in the smoke modules and real-smoke.mjs', () => {
  const strip = (text) => text.replace(/^\s*(\/\/|\*).*$/gm, '');
  for (const f of [
    '../real-smoke.mjs',
    './session.mjs',
    './pure.mjs',
    './hooks.mjs',
    './runner.mjs',
  ]) {
    const text = strip(readFileSync(new URL(f, import.meta.url), 'utf8'));
    for (const form of RELOAD_FORMS) assert.doesNotMatch(text, form, `${f} ${form}`);
  }
  const helpers = strip(readFileSync(new URL('./helpers.mjs', import.meta.url), 'utf8'));
  assert.equal((helpers.match(/\breload\s*\??\.?\s*\(/g) ?? []).length, 1); // only inside refreshLibrary
  for (const form of RELOAD_FORMS.slice(1)) assert.doesNotMatch(helpers, form, `helpers ${form}`);
});

test('countIpcRequestsSince ignores requests before the observed-document snapshot', () => {
  const urls = [
    'http://ipc.localhost/library_books',
    'http://ipc.localhost/library_books',
    'http://tauri.localhost/x.js',
    'http://ipc.localhost/library_books',
  ];
  assert.equal(countIpcRequestsSince(urls, 0, 'library_books'), 3);
  assert.equal(countIpcRequestsSince(urls, 2, 'library_books'), 1);
  assert.equal(countIpcRequestsSince(urls, 4, 'library_books'), 0);
});

test('attachedAfterLoad can be true or false depending on the document at attach time', () => {
  const app = 'http://tauri.localhost/';
  assert.equal(attachedAfterLoad({ url: app, readyState: 'complete' }), true);
  assert.equal(attachedAfterLoad({ url: app, readyState: 'loading' }), false);
  assert.equal(attachedAfterLoad({ url: 'about:blank', readyState: 'complete' }), false);
});

test('refreshLibrary calls beforeReload right before the reload, after idle', async () => {
  const order = [];
  const page = {
    evaluate: async () => ({ inflight: 0, lastActivityMs: 0, nowMs: 5000 }),
    reload: async () => order.push('reload'),
  };
  await refreshLibrary(page, { beforeReload: () => order.push('before') });
  assert.deepEqual(order, ['before', 'reload']);
});

// ---------------------------------------------------------------- pure parts of the probe

test('M-2: probe text round-trips, nonces are unique, and only [bs-probe] messages parse', () => {
  const a = makeProbeNonce('A');
  const b = makeProbeNonce('A');
  assert.notEqual(a, b);
  assert.equal(parseProbe(probeText(a)), a);
  assert.equal(parseProbe('some warning [bs-probe] x'), null);
  assert.equal(parseProbe(undefined), null);
});

test('M-2: recordConsoleMessage routes probes to rec.probes and everything else to rec.console', () => {
  const rec = { console: [], pageErrors: [], requests: [] };
  recordConsoleMessage(rec, { session: 'A', type: 'info', text: probeText('n1'), atMs: 1 });
  recordConsoleMessage(rec, { session: 'A', type: 'error', text: 'boom', atMs: 2 });
  assert.deepEqual(rec.probes, [{ session: 'A', nonce: 'n1' }]);
  assert.equal(rec.console.length, 1);
  assert.equal(rec.console[0].text, 'boom');
});

test('M-2: consoleListenerCheck passes only when sessions exist and every probe was captured', () => {
  assert.deepEqual(consoleListenerCheck([{ label: 'A', consoleProbe: true }]), {
    ok: true,
    missing: [],
    sessions: 1,
  });
  assert.equal(consoleListenerCheck([]).ok, false, 'no session at all is not proof');
  const bad = consoleListenerCheck([
    { label: 'A', consoleProbe: true },
    { label: 'B1', consoleProbe: false },
    { label: 'B2' },
  ]);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.missing, ['B1', 'B2']);
});

test('B0 final-review wiring: step 8 needs the listener probe, summaries are written progressively, the matrix asserts theme/lang and uses a free port', () => {
  const strip = (text) => text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
  const smoke = strip(readFileSync(new URL('../real-smoke.mjs', import.meta.url), 'utf8'));
  assert.match(smoke, /consoleListenerCheck\(meta\.sessions\)/);
  assert.match(smoke, /listener\.ok &&/, 'step 8 pass condition includes the listener proof');
  assert.match(smoke, /consoleProbe: launched\.consoleProbe === true/);
  assert.match(
    smoke,
    /records?\s*=\s*\(step\)[\s\S]*writeSummary\(true\)/,
    'record() writes a partial summary',
  );
  assert.doesNotMatch(
    smoke,
    /fs\.writeFileSync\(SUMMARY_FILE/,
    'the summary is only written atomically',
  );

  const matrix = strip(readFileSync(new URL('../real-matrix.mjs', import.meta.url), 'utf8'));
  assert.match(matrix, /themeLang/);
  assert.match(matrix, /consoleProbe/);
  assert.match(matrix, /findFreePort\(\)/);
  assert.match(matrix, /writePartial\(\)/);
  assert.doesNotMatch(matrix, /fs\.writeFileSync\(path\.join\(OUT, 'report\.json'\)/);
});
