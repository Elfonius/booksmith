/* px.js — runtime setup of `--bs-px`.
 *
 * The art pixel targets 2 CSS px; when the display scale (devicePixelRatio) is fractional, 2 CSS px = 2.5 device pixels
 * produces uneven edges. Fix: --bs-px = round(2 · dpr) / dpr  (at least 1 device pixel). So
 * 100% → 2 px, 125% → 2.4 px (3 device pixels), 150% → 2 px, 200% → 2 px (4 device pixels) — always whole device pixels.
 * When dpr changes (window moved to another display, display scale changed) it is rewritten via matchMedia.
 *
 * Classic script: in the browser <script src="px.js"> -> window.BookSmithPx; in Node the pure `compute` can be tested via require().
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(null);
  else root.BookSmithPx = factory(root);
})(typeof self !== 'undefined' ? self : this, function (win) {
  'use strict';

  // Target art pixel (CSS px); returns the --bs-px value (CSS px) for a given dpr.
  function compute(dpr, target) {
    var d = Math.max(1, Math.round((target || 2) * dpr));
    return d / dpr;
  }

  function apply(el) {
    var dpr = win.devicePixelRatio || 1;
    var px = compute(dpr);
    (el || win.document.documentElement).style.setProperty('--bs-px', px + 'px');
    // Base art pixel: sub-regions (e.g. Library shelf) derive integer multiples from this without self-referential cycles.
    (el || win.document.documentElement).style.setProperty('--bs-px-base', px + 'px');
    return px;
  }

  // Writes on the first call and re-arms itself when the scale changes. The returned function removes the listener.
  function watch(el) {
    var mq = null;
    var onChange = function () { install(); };
    function install() {
      if (mq) mq.removeEventListener('change', onChange);
      apply(el);
      mq = win.matchMedia('(resolution: ' + (win.devicePixelRatio || 1) + 'dppx)');
      mq.addEventListener('change', onChange);
    }
    install();
    return function stop() { if (mq) mq.removeEventListener('change', onChange); };
  }

  return { compute: compute, apply: apply, watch: watch };
});
