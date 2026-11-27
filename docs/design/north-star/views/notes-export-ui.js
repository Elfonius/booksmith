/* views/notes-export-ui.js — Export preview (a window opened from Notes): scope, format tabs (Markdown / JSON / CSV), a preview generated from REAL content,
   neutralization summary + a "hostile quote" sample, copy, download as file (Blob; multi-book Markdown -> ZIP), result summary, error state (shown with ?exportfail=1).
   The file is generated locally; nothing is sent over the network. Generation: views/notes-export.js (pure functions). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, NX = BS.nx, ST = BS.notesStore, E = BS.notesExport;
  var FORMATS = ['markdown', 'json', 'csv'], MAXLINES = 46;

  function fmtBytes(n) { return n < 1024 ? t('nx.bytes', { n: BS.fmt.num(n) }) : t('nx.kb', { n: new Intl.NumberFormat(BS.lang, { maximumFractionDigits: 1 }).format(n / 1024) }); }
  function sumText(n, b) { return t('nt.count', { count: n }) + ' · ' + t('nx.books', { count: b }); }

  NX.openExport = function (o) {
    var ctx = o.ctx, state = { fmt: 'markdown', scope: o.selected && o.selected.length ? 'selected' : (o.book ? 'book' : 'shown'), book: o.book || null, file: 0 };
    var all = ST.all(), libBooks = {};
    all.forEach(function (a) { libBooks[a.book] = 1; });
    var bookIds = Object.keys(libBooks).map(function (id) { return NX.book(id); }).filter(Boolean).sort(function (a, b) { return BS.cmpTr(a.title, b.title); });
    if (!state.book && bookIds.length) state.book = bookIds[0].id;
    var res = null, preview = el('pre.nx-pre', { tabindex: '0', 'aria-label': t('nx.preview.label') }), pv = el('div.nx-pv'), summary = el('div.nx-summary', { role: 'status', 'aria-live': 'polite' }), errBox = el('div.nx-error', { role: 'alert', hidden: '' });
    var safety = el('div.nx-safety'), fileSel = null, scopeBox = el('fieldset.nx-scope'), tabs = el('div.nx-tabs', { role: 'tablist', 'aria-label': t('nx.format.label') });

    function itemsFor() {
      var s = state.scope;
      if (s === 'selected') return o.selected.map(function (id) { return ST.get(id); }).filter(function (a) { return a && !a.deleted_at; });
      if (s === 'shown') return o.shown.filter(function (a) { return !a.deleted_at; });
      if (s === 'book') return all.filter(function (a) { return a.book === state.book; });
      return all;
    }
    function compute() { return E.build(state.fmt, itemsFor(), NX.book, { t: t }); }

    function buildScope() {
      scopeBox.textContent = ''; scopeBox.appendChild(el('legend.nx-legend2', t('nx.scope')));
      var opts = [['selected', t('nx.scope.selected', { count: o.selected ? o.selected.length : 0 }), !(o.selected && o.selected.length)], ['shown', t('nx.scope.shown', { count: o.shown.length }), !o.shown.length], ['book', t('nx.scope.book'), !bookIds.length], ['library', t('nx.scope.library', { count: all.length }), !all.length]];
      opts.forEach(function (op) {
        var r = el('input', { type: 'radio', name: 'nx-scope', value: op[0], checked: state.scope === op[0] ? '' : null, disabled: op[2] ? '' : null });
        r.addEventListener('change', function () { state.scope = op[0]; state.file = 0; refresh(); });
        var row = el('label.nx-radio2', r, el('span', op[1]));
        if (op[0] === 'book') {
          var sel = el('select.nx-select', { 'aria-label': t('nx.scope.book.pick') }, bookIds.map(function (b) { return el('option', { value: b.id, selected: b.id === state.book ? '' : null }, b.title); }));
          sel.addEventListener('change', function () { state.book = sel.value; state.scope = 'book'; state.file = 0; r.checked = true; refresh(); });
          row.appendChild(sel);
        }
        scopeBox.appendChild(row);
      });
    }
    function buildTabs() {
      tabs.textContent = '';
      FORMATS.forEach(function (f) {
        var b = el('button.nx-tab', { type: 'button', role: 'tab', id: 'nx-tab-' + f, 'aria-selected': state.fmt === f ? 'true' : 'false', 'aria-controls': 'nx-panel', tabindex: state.fmt === f ? '0' : '-1' }, t('nx.fmt.' + f), el('span.nx-tab-s', t('nx.fmt.' + f + '.sub')));
        b.addEventListener('click', function () { state.fmt = f; state.file = 0; hideMsgs(); refresh(); });
        b.addEventListener('keydown', function (e) {
          var i = FORMATS.indexOf(f), d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
          e.preventDefault(); state.fmt = FORMATS[(i + d + FORMATS.length) % FORMATS.length]; state.file = 0; hideMsgs(); refresh(); tabs.querySelector('[aria-selected="true"]').focus();
        });
        tabs.appendChild(b);
      });
    }
    function hideMsgs() { summary.textContent = ''; errBox.hidden = true; errBox.textContent = ''; }

    function buildPreview() {
      pv.textContent = ''; var files = res.files;
      if (!res.notes) { pv.appendChild(el('p.nx-none', t('nx.none'))); return; }
      var head = el('div.nx-pv-h');
      if (files.length > 1) {
        fileSel = el('select.nx-select', { 'aria-label': t('nx.file.pick') }, files.map(function (f, i) { return el('option', { value: String(i), selected: i === state.file ? '' : null }, f.name); }));
        fileSel.addEventListener('change', function () { state.file = parseInt(fileSel.value, 10); drawPre(); });
        head.append(el('span.nx-pv-t', t('nx.files.zip', { count: files.length, name: res.name })), fileSel);
      } else head.append(el('span.nx-pv-t', files[0].name));
      pv.append(head, preview); drawPre();
    }
    function drawPre() {
      var f = res.files[Math.min(state.file, res.files.length - 1)], lines = f.text.split(/\r?\n/);
      preview.textContent = lines.slice(0, MAXLINES).join('\n') + (lines.length > MAXLINES ? '\n' + t('nx.more', { count: lines.length - MAXLINES }) : '');
      preview.setAttribute('data-fmt', state.fmt);
    }
    /* Neutralization: summary + sample (compare the quote visibly) */
    function buildSafety() {
      safety.textContent = '';
      if (state.fmt !== 'markdown') { safety.appendChild(el('p.nx-safe-p', NX.icon('check'), el('span', state.fmt === 'json' ? t('nx.safe.json') : t('nx.safe.csv')))); return; }
      var esc = res.escaped, n = esc.length;
      safety.appendChild(el('p.nx-safe-p', NX.icon('check'), el('span', n ? t('nx.safe.n', { count: n }) : t('nx.safe.0'))));
      if (!n) return;
      var kinds = {}; esc.forEach(function (x) { x.kinds.forEach(function (k) { kinds[k] = 1; }); });
      safety.appendChild(el('ul.nx-kinds', Object.keys(kinds).map(function (k) { return el('li', t('nx.kind.' + k)); })));
      var worst = esc.slice().sort(function (a, b) { return b.kinds.length - a.kinds.length; })[0], a = ST.get(worst.id), src = a.quote || a.note;
      var det = el('details.nx-ex', el('summary', t('nx.ex.show')), el('div.nx-ex-b',
        el('p.nx-ex-l', t('nx.ex.before')), el('pre.nx-ex-p', src), el('p.nx-ex-l', t('nx.ex.after')), el('pre.nx-ex-p', E.escape(src)), el('p.nx-ex-n', t('nx.ex.note'))));
      safety.appendChild(det);
    }

    function refresh() { res = compute(); buildScope(); buildTabs(); buildPreview(); buildSafety(); counts.textContent = res.notes ? sumText(res.notes, res.books) : ''; copyBtn.disabled = dlBtn.disabled = !res.notes; panel.setAttribute('aria-labelledby', 'nx-tab-' + state.fmt); }

    var counts = el('p.nx-counts'), copyBtn = el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: doCopy }, NX.icon('copy'), t('nx.copy')), dlBtn = el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: doDownload }, NX.icon('download'), t('nx.download'));
    function fail(msg) { errBox.hidden = false; errBox.textContent = ''; errBox.append(NX.icon('warn'), el('div', el('b', t('nx.err.h')), el('p', msg), el('p', t('nx.err.safe')), el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { errBox.hidden = true; doDownload(); } }, t('nx.err.retry')))); summary.textContent = ''; BS.announce(t('nx.err.h')); }
    function textForCopy() { return res.zip ? res.files[Math.min(state.file, res.files.length - 1)].text : res.files[0].text; }
    function doCopy() {
      hideMsgs(); if (!res.notes) return;
      NX.copyText(textForCopy()).then(function (ok) { if (ok) { summary.textContent = t('nx.copied', { sum: t('nt.count', { count: res.zip ? res.files[state.file].notes : res.notes }), name: res.zip ? res.files[state.file].name : res.name }); ui.toast(t('nt.copied')); } else fail(t('nx.err.clip')); });
    }
    function doDownload() {
      hideMsgs(); if (!res.notes) return;
      if (BS.params().get('exportfail') === '1') { fail(t('nx.err.disk')); return; }
      try {
        var blob = E.toBlob(res, {}), url = URL.createObjectURL(blob), a = el('a', { href: url, download: res.name, hidden: '' });
        doc.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
        summary.textContent = ''; summary.append(NX.icon('check'), el('div', el('b', t('nx.done.h')),
          el('p', t('nx.done.p', { sum: sumText(res.notes, res.books), name: res.name, size: fmtBytes(blob.size) })), el('p.nx-nonet', t('nx.nonet'))));
        BS.announce(t('nx.done.h') + ' ' + res.name);
      } catch (e) { fail(t('nx.err.disk')); }
    }

    var panel = el('div.nx-panel', { id: 'nx-panel', role: 'tabpanel' }, pv, safety);
    var body = el('div.nx-exp', el('p.nx-lead', t('nx.lead')), scopeBox, tabs, panel, counts, errBox, summary,
      el('div.nx-exp-a', el('p.nx-nonet2', NX.icon('check'), el('span', t('nx.nonet'))), copyBtn, dlBtn));
    refresh();
    var d = ui.dialog({ title: t('nx.title'), body: body, actions: [{ label: t('ui.close') }] });
    d.classList.add('nx-dialog');
    return d;
  };
})();
