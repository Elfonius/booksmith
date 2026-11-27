/* views/portable.js — "Portable room": folder add window (skeleton + count -> summary -> confirm -> done),
   restore-from-backup confirmation and the "Found: ... — Link" block in the missing-file tag. Prototype: there is no real scan, file or backup;
   the numbers are examples (the product counterpart comes from Rust: src/screens/roots/*). Dictionary: views/i18n.portable.js (key prefixes roots.*, relink.*, restore.*).
   The four themes (Smithy day/night, Minimal light/dark) and TR/EN share the same code; colors come from tokens. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, M = BS.misc;
  var P = (BS.portable = {});

  /* Sample scan result (the product gets it from Rust). */
  var SAMPLE = { folder: 'Kitaplarim', found: 10, fresh: 8, dup: 1, corrupt: 1, unsupported: 3 };

  function row(label, value) { return el('div.pt-row', el('dt', label), el('dd', BS.fmt.num ? BS.fmt.num(value) : String(value))); }

  function setPhase(d, body, actions) {
    var b = d.querySelector('.ns-dialog-b'), a = d.querySelector('.ns-dialog-a');
    b.textContent = ''; [].concat(body).forEach(function (n) { if (n) b.appendChild(n); });
    a.textContent = '';
    actions.forEach(function (act) {
      a.appendChild(el('button.ns-btn' + (act.primary ? '.ns-btn-primary' : '.ns-btn-plate'), { type: 'button', onclick: act.onClick }, act.label));
    });
    var first = a.querySelector('button.ns-btn-primary') || a.querySelector('button'); if (first) first.focus();
  }

  function progress(text, count, pct) {
    return el('div.pt-progress', { 'aria-busy': 'true' },
      el('p', { role: 'status', 'aria-live': 'polite' }, text),
      M.bar(pct, { busy: pct === null, label: text }),
      el('p.pt-note', count),
      el('div.pt-skel', { 'aria-hidden': 'true' }, el('span.ns-skel'), el('span.ns-skel'), el('span.ns-skel')));
  }

  function summaryBody() {
    var s = SAMPLE;
    return [
      el('p.pt-head', t('roots.sum.head', { count: s.found, folder: s.folder })),
      el('dl.pt-sum', { 'aria-label': t('roots.sum.list') },
        row(t('roots.sum.new'), s.fresh), row(t('roots.sum.dup'), s.dup), row(t('roots.sum.corrupt'), s.corrupt), row(t('roots.sum.unsupported'), s.unsupported)),
      el('p.pt-note', t('roots.sum.dup.note')),
      el('p.pt-note', t('roots.sum.corrupt.note')),
      el('ul.pt-samples', el('li', el('bdi', 'bozuk.epub'), el('span', t('roots.reason.bad-signature')))),
      el('p.pt-note', t('roots.sum.promise')),
    ];
  }

  /* Add folder: the picker does not open in the prototype; the result is a sample. */
  P.folderDialog = function () {
    var timer = 0, d = ui.dialog({ title: t('roots.dialog.title'), keepOpen: true, body: [], actions: [] });
    d.addEventListener('close', function () { clearTimeout(timer); });
    function stop() { clearTimeout(timer); d.close(); }
    setPhase(d, progress(t('roots.scanning', { folder: SAMPLE.folder }), t('roots.scanning.count', { count: 128 }), null), [{ label: t('roots.stop'), onClick: stop }]);
    timer = setTimeout(function () {
      setPhase(d, summaryBody(), [{ label: t('roots.sum.cancel'), onClick: stop }, { label: t('roots.sum.import', { count: SAMPLE.fresh }), primary: true, onClick: importNow }]);
      BS.announce(t('roots.sum.head', { count: SAMPLE.found, folder: SAMPLE.folder }));
    }, 1100);
    function importNow() {
      setPhase(d, progress(t('roots.importing'), t('roots.importing.count', { done: 3, total: SAMPLE.fresh }), 3 / SAMPLE.fresh), [{ label: t('roots.stop'), onClick: stop }]);
      timer = setTimeout(function () { d.close(); ui.toast(t('roots.done', { count: SAMPLE.fresh, folder: SAMPLE.folder })); }, 1100);
    }
    return d;
  };

  /* Restore-from-backup confirmation (Settings > Data). */
  P.restoreDialog = function (whenIso) {
    var when = BS.fmt.date ? BS.fmt.date(whenIso) : whenIso;
    var body = [
      el('dl.pt-sum', row(t('restore.then', { when: when }), 12), row(t('restore.now'), 14)),
      el('p', t('restore.safety')), el('p.pt-note', t('restore.warn', { when: when })), el('p.pt-note', t('restore.reload')),
    ];
    /* Numbers are written as "books · notes"; in the prototype a single column holds sample values. */
    return ui.dialog({ title: t('restore.title'), body: body, actions: [{ label: t('restore.cancel') }, { label: t('restore.confirm'), primary: true, onClick: function () { ui.toast(t('restore.done', { when: when })); } }] });
  };

  /* Tag: searching for a missing file -> Found (suggestion; confirmation is up to the user). */
  P.relinkBlock = function () {
    var box = el('div.pt-relink', { 'aria-busy': 'true' }, el('p', { role: 'status' }, t('relink.searching')), el('div.pt-skel', { 'aria-hidden': 'true' }, el('span.ns-skel'), el('span.ns-skel')));
    setTimeout(function () {
      box.textContent = ''; box.removeAttribute('aria-busy');
      box.appendChild(el('div.pt-found', { role: 'status' }, el('span.pt-file', t('relink.found', { file: 'yeniden-adlandirilmis.pdf' })), el('span.pt-note', t('relink.found.d')),
        el('div.pt-act', el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: function () { ui.toast(t('relink.done')); } }, t('relink.link')))));
      box.appendChild(el('div.pt-act', el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { ui.toast(t('lib.proto.picker')); } }, t('relink.choose'))));
    }, 700);
    return box;
  };
})();
