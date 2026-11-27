/* views/misc-onboarding.js — First launch (?view=onboarding): 3 calm steps. (1) "Welcome to your workshop" + winter scene (Smithy) / plain welcome (Minimal),
   (2) theme (4 thumbnails) + language, applied live, (3) "Bring your first book": Add book + a drag-and-drop hint.
   Skip at every step (Esc = skip); focus goes to the heading at every step; the privacy sentence is a single line. Files are not touched; the file picker is a prototype notice.
   URL: ?step=1|2|3 (frozen step for screenshots/tests). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, M = BS.misc;
  var S = null, R = {}, cleanups = [];

  function finish(toast) { BS.ls('onboarded', '1'); if (toast) ui.toast(t('onb.skipped')); BS.go('library'); }
  function go(n, focus) { S.step = n; BS.setParams({ step: n }); render(); if (focus !== false) { var h = R.card.querySelector('.ob-h'); if (h) h.focus(); } BS.announce(t('onb.progress', { n: n }) + '. ' + t('onb.step.' + n)); }
  function addBook() { ui.toast(t('onb.proto.picker')); finish(false); }
  function addFolder() { finish(false); BS.portable.folderDialog(); }

  /* ------------------------------------------------ steps */
  function visual() {
    if (S.step !== 1) return null;
    if (M.smithy()) return el('div.ob-scene', { role: 'img', 'aria-label': t('onb.s1.scene') }, el('span.ob-scene-img', { 'aria-hidden': 'true' }));
    return el('div.ob-mark', { 'aria-hidden': 'true' }, el('span.ob-spark', BS.icon('spark')));
  }
  function stepBody() {
    var h = el('h1.ob-h', { tabindex: '-1' }, t('onb.s' + S.step + '.h'));
    if (S.step === 1) return [h, el('p.ob-p', t('onb.s1.p'))];
    if (S.step === 2) return [h, el('p.ob-p', t('onb.s2.p')),
      el('div.ob-sec', el('h2.ob-sh', M.lab(t('set.app.theme'))), M.themeCards({ small: true })),
      el('div.ob-sec', el('h2.ob-sh', M.lab(t('set.lang.h'))), M.langCards())];
    return [h, el('p.ob-p', t('onb.s3.p')),
      el('div.ob-add',
        el('div.ob-add-btns',
          el('button.ns-btn.ns-btn-primary.ob-addbook', { type: 'button', onclick: addBook, 'data-fk': 'add' }, M.icon('plus'), el('span', t('onb.add'))),
          el('button.ns-btn.ns-btn-plate.ob-addfolder', { type: 'button', onclick: addFolder, 'data-fk': 'addfolder' }, t('onb.folder'))),
        el('p.ob-drop', M.icon('folder'), el('span', t('onb.s3.drop'))), el('p.ob-drop-n', t('onb.s3.folder')))];
  }
  function render() {
    var c = R.card; c.textContent = '';
    var steps = el('ol.ob-steps', { 'aria-label': t('onb.progress', { n: S.step }) });
    [1, 2, 3].forEach(function (n) { steps.appendChild(el('li.ob-step', { 'aria-current': n === S.step ? 'step' : null, 'data-done': n < S.step ? '1' : null }, el('span.ob-sn', { 'aria-hidden': 'true' }, n < S.step ? BS.icon('check') : String(n)), el('span.ob-sl', t('onb.step.' + n)))); });
    var acts = el('div.ob-acts',
      el('span.ob-acts-l',
        el('button.ns-btn.ns-btn-plate.ob-skip', { type: 'button', onclick: function () { finish(true); } }, t('onb.skip')),
        S.step === 3 ? el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { go(S.step - 1); } }, t('onb.back')) : null),
      S.step < 3 ? el('span.ob-acts-r',
        S.step > 1 ? el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { go(S.step - 1); } }, t('onb.back')) : null,
        el('button.ns-btn.ns-btn-primary.ob-next', { type: 'button', onclick: function () { go(S.step + 1); } }, t('onb.next'))) : null);
    var vis = visual();
    c.append(el('div.ob-body', steps, vis, el('div.ob-main', stepBody()), el('p.ob-priv', t('onb.privacy'))), acts);
  }
  function build(ctx) {
    ctx.body.textContent = '';
    R = { card: el('div.ob-card' + (M.smithy() ? '.ns-frame' : ''), { role: 'dialog', 'aria-modal': 'true', 'aria-label': t('onb.s' + S.step + '.h') }) };
    ctx.body.appendChild(el('div.ob', R.card)); render();
  }

  BS.register('onboarding', {
    css: ['views/misc.css', 'views/misc-settings.css', 'views/misc-onboarding.css'], chrome: 'bare',
    render: function (ctx) {
      var step = parseInt(ctx.params.get('step'), 10);
      S = { step: [1, 2, 3].indexOf(step) >= 0 ? step : 1, ctx: ctx };
      ctx.topbar.textContent = ''; ctx.body.classList.add('mi'); build(ctx);
      function onChange(e) { var ch = e.detail.changed; if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0 || ch.indexOf('layout') >= 0) M.rerender(ctx.body, function () { build(ctx); var h = R.card.querySelector('.ob-h'); if (h && S.step === 2) h.focus(); }); }
      function onKey(e) { if (e.key === 'Escape' && !doc.querySelector('dialog[open]')) { e.preventDefault(); finish(true); } }
      doc.addEventListener('bs:change', onChange); doc.addEventListener('keydown', onKey);
      cleanups.push(function () { doc.removeEventListener('bs:change', onChange); doc.removeEventListener('keydown', onKey); });
      BS.miscDebug = BS.miscDebug || {}; BS.miscDebug.onb = { step: function () { return S.step; } };
    },
    destroy: function () { cleanups.forEach(function (f) { f(); }); cleanups = []; if (S && S.ctx) S.ctx.body.classList.remove('mi'); if (BS.miscDebug) delete BS.miscDebug.onb; S = null; R = {}; },
  });
})();
