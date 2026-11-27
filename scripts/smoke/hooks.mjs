// In-page measurement hook (moved out of real-smoke.mjs; idempotent, with an IPC in-flight counter).

/**
 * Injected with `page.evaluate` into every document and (after CDP attaches) the current document: a toast observer,
 * the `ipc.localhost` fetch in-flight counter (`inflight`, `lastActivity`; passive measurement only, requests are unchanged) and a
 * pagehide stamp. The counter sees only calls that start after installation and only the global `fetch` path (the postMessage
 * return is not counted); a call ends when the response body is consumed (after at most 1 s), the callback itself is
 * covered by the `quietMs` quiet window. Idempotent: a second evaluation does not reset `window.__bsIpc` and does not install a
 * second observer, so no reload (the source of the messages that cut in-flight IPC calls) is needed.
 */
export const INIT_SCRIPT = `(() => {
  const w = window;
  if (w.__bsIpc) return;
  w.__bsIpc = { toasts: [], inflight: 0, lastActivity: 0 };
  const seen = new Set();
  const scan = () => {
    for (const node of document.querySelectorAll('.bs-toast')) {
      if (seen.has(node)) continue;
      seen.add(node);
      w.__bsIpc.toasts.push({ text: node.textContent || '', t: performance.now() });
    }
  };
  const arm = () => {
    new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
    scan();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arm, { once: true });
  else arm();
  if (typeof w.fetch === 'function') {
    const base = w.fetch;
    w.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (url.indexOf('//ipc.localhost/') === -1) return base.call(this, input, init);
      const ipc = w.__bsIpc;
      ipc.inflight += 1;
      ipc.lastActivity = performance.now();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        ipc.inflight -= 1;
        ipc.lastActivity = performance.now();
      };
      const result = base.call(this, input, init);
      result.then((res) => {
        // The call ends once the response body is consumed (Tauri reads the body with json() and calls back).
        // If the body is never read, the counter still drops after 1 s, so it cannot hang.
        if (res && typeof res === 'object') {
          for (const m of ['json', 'text', 'arrayBuffer', 'blob', 'formData', 'bytes']) {
            const orig = res[m];
            if (typeof orig !== 'function') continue;
            res[m] = function () {
              const p = orig.apply(res, arguments);
              p.then(done, done);
              return p;
            };
          }
          if (typeof setTimeout === 'function') setTimeout(done, 1000);
        } else done();
      }, done);
      return result;
    };
  }
  w.addEventListener('pagehide', () => {
    try { localStorage.setItem('bsSmokePageHide', String(Date.now())); } catch (e) { /* yok */ }
  });
})();`;

/**
 * Web Audio observer (step 64): WRAPS the `AudioContext` constructor; records the contexts, the `start`/`stop` calls of
 * `createBufferSource`/`createOscillator` nodes and the `close`/`suspend` state under `window.__u64Audio`. It is
 * installed from the very start in every document: ambience is a single app-level controller and on the first
 * user gesture (e.g. the click that opens a card) can create a context BEFORE step 64 starts; the step's
 * own late wrapping would never see that context (the "SKIP: no audio output" misreading). Idempotent; if `AudioContext`
 * is missing it writes `available:false`. Passive measurement only: sound/product behaviour does not change.
 */
export const AUDIO_TRACKER_SCRIPT = `(() => {
  const w = window;
  if (w.__u64Audio) return;
  const Orig = w.AudioContext || w.webkitAudioContext || null;
  if (Orig === null || typeof Orig !== 'function') {
    w.__u64Audio = { available: false, tracked: [] };
    return;
  }
  const tracked = [];
  class Tracked extends Orig {
    constructor(...args) {
      super(...args);
      Object.defineProperty(this, '__u64', {
        value: { starts: 0, stops: 0, closed: false, suspended: false },
      });
      tracked.push(this);
    }
    close(...args) {
      this.__u64.closed = true;
      return super.close(...args);
    }
    suspend(...args) {
      this.__u64.suspended = true;
      return super.suspend(...args);
    }
  }
  for (const name of ['createBufferSource', 'createOscillator']) {
    const original = Orig.prototype[name];
    if (typeof original !== 'function') continue;
    Tracked.prototype[name] = function (...args) {
      const node = original.apply(this, args);
      const record = this.__u64;
      const start = typeof node.start === 'function' ? node.start.bind(node) : null;
      const stop = typeof node.stop === 'function' ? node.stop.bind(node) : null;
      if (start !== null) {
        node.start = (...callArgs) => {
          if (record) record.starts += 1;
          return start(...callArgs);
        };
      }
      if (stop !== null) {
        node.stop = (...callArgs) => {
          if (record) record.stops += 1;
          return stop(...callArgs);
        };
      }
      return node;
    };
  }
  w.AudioContext = Tracked;
  if (w.webkitAudioContext) w.webkitAudioContext = Tracked;
  w.__u64Audio = { available: true, tracked };
})();`;
