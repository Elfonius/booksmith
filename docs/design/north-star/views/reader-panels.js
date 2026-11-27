/* views/reader-panels.js — Reader: selection toolbar, highlight/note editor, region note, side panel (Contents · Bookmarks · Thumbnails · Notes · Apprentice),
   View dialog (mode picker, fit, reading theme, wheel, quiet reading) and shortcut help. Attaches to the BS.rd namespace (the reader.js core). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, RD = BS.rd, doc = document, clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  var TABS = ['toc', 'bm', 'thumbs', 'notes', 'ai'];   // Tabs of the Panel button; ai: Apprentice (views/ai.js, RD.aiBody)
  var TAB_ICON = { toc: 'toc', bm: 'markline', thumbs: 'thumbs', notes: 'quill', ai: 'spark' };
  RD.PANELS = TABS.concat(['search', 'look']);   // panel=<name> query parameter: tabs + inline search + View dialog
  var lastColor = 'yellow';
  var zoomAutoOpened = false;   // ?zoomlist=open: the list opens automatically only once (screenshot state)

  function S() { return RD.S; }
  function hlLabel(c) { return t('rd.hl.' + RD.HLK[c]); }
  function hlChip(c) { return el('span.rd-chip', { 'data-c': c }, el('span.rd-chip-sw', RD.ico(RD.HLK[c])), el('span.rd-chip-t', hlLabel(c))); }

  /* ---------------------------------------------------------------- copy + quote */
  RD.quoteText = function (h) {
    var s = S(), pg = RD.pageOfHl(h) || h.page, b = s.M.book;
    return t('rd.quote.fmt', { quote: h.quote, author: b.author, book: b.title, page: pg });
  };
  RD.copyText = function (txt) {
    function fallback() { var ta = el('textarea.rd-copybuf', { 'aria-hidden': 'true', tabindex: '-1' }); ta.value = txt; doc.body.appendChild(ta); ta.select(); try { doc.execCommand('copy'); } catch (e) { /* copy blocked */ } ta.remove(); }
    try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).catch(fallback); else fallback(); } catch (e) { fallback(); }
    RD.lastCopied = txt; ui.toast(t('rd.copied'));
  };

  /* ---------------------------------------------------------------- create / change / delete highlight */
  function chapterTitleOfUnit(u) { var s = S(), un = s.M.units[u]; if (!un) return ''; if (un.ch != null) { var c = s.M.chapters[un.ch]; return c ? c.title : ''; } var ci = RD.chapterIndexAt({ pg: un.page }); return ci >= 0 ? s.M.chapters[ci].title : ''; }
  RD.addHl = function (color, o) {
    var s = S(), segs = RD.selSegs; if (!segs || !segs.length) return null; o = o || {};
    var quote = segs.map(function (g) { return s.M.units[g.u].text.slice(g.a, g.b); }).join(' ');
    var h = { id: 'u' + Date.now().toString(36) + Math.floor(Math.random() * 99), book: s.M.book.id, color: color, kind: 'text', quote: quote, note: '', chapter: chapterTitleOfUnit(segs[0].u), page: s.eng.pageOfUnit(segs[0].u, segs[0].a), date: BS.data.today, seg: segs, user: true };
    return RD.commitHl(h, o);
  };
  RD.commitHl = function (h, o) {
    var s = S(); o = o || {}; lastColor = h.color; BS.data.highlights.push(h); RD.persistHl(); RD.repaintAll(); RD.hideSel();
    var sel = window.getSelection(); if (sel) sel.removeAllRanges();
    if (!BS.ls('rd.hltip')) { BS.ls('rd.hltip', '1'); ui.toast(t('rd.hl.tip')); }
    setTimeout(function () { BS.announce(t('rd.hl.added', { label: hlLabel(h.color) })); }, 60); spark(h);
    if (RD.sessionNote) RD.sessionNote();
    return h;
  };
  function spark(h) {
    if (RD.reduced()) return; var s = S(), m = s.view.querySelector('mark[data-hl="' + h.id + '"][data-end], .rd-region[data-hl="' + h.id + '"]'); if (!m) return;
    var r = m.getBoundingClientRect(), sr = s.stage.getBoundingClientRect(), sp = el('i.rd-spark', { 'aria-hidden': 'true', style: { left: (r.right - sr.left) + 'px', top: (r.top - sr.top) + 'px' } }); s.stage.appendChild(sp); setTimeout(function () { sp.remove(); }, 600);
  }
  RD.deleteHl = function (h) {
    var s = S(), list = BS.data.highlights, i = list.indexOf(h); if (i < 0) return; list.splice(i, 1);
    var o = RD.jget('rd.hl', { added: [], edits: {}, deleted: [] }); if (!h.user) { o.deleted = o.deleted || []; o.deleted.push(h.id); RD.jset('rd.hl', o); }
    RD.persistHl(); RD.repaintAll(); RD.updateSparks();
    var box = el('div.rd-undo.ns-toast.ns-panel', { role: 'status' }, el('span', t('rd.hl.deleted')), el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () {
      list.splice(Math.min(i, list.length), 0, h); var o2 = RD.jget('rd.hl', { added: [], edits: {}, deleted: [] }); o2.deleted = (o2.deleted || []).filter(function (x) { return x !== h.id; }); RD.jset('rd.hl', o2); RD.persistHl(); RD.repaintAll(); RD.updateSparks(); box.remove(); BS.announce(t('rd.hl.restored'));
    } }, t('rd.undo')));
    s.ctx.shell.layer.appendChild(box); setTimeout(function () { box.remove(); }, 6000);
  };

  /* ---------------------------------------------------------------- editor (click a highlight) */
  RD.openHlEditor = function (id, anchorEl) {
    var s = S(), h = BS.data.highlights.filter(function (x) { return x.id === id; })[0]; if (!h) return;
    var sr = s.stage.getBoundingClientRect(), ar = anchorEl.getBoundingClientRect();
    var proxy = el('div.rd-anchor', { 'aria-hidden': 'true', style: { left: (ar.left - sr.left) + 'px', top: (ar.top - sr.top) + 'px', width: ar.width + 'px', height: ar.height + 'px' } }); s.stage.appendChild(proxy);
    var box = el('div.rd-edit.rd-npaper'), pop;
    function build() {
      box.textContent = '';
      var row = el('div.rd-colors', { role: 'radiogroup', 'aria-label': t('rd.hl.color') });
      RD.COLORS.forEach(function (c) {
        var b = el('button.rd-cbtn', { type: 'button', role: 'radio', 'aria-checked': c === h.color ? 'true' : 'false', 'data-c': c, 'data-k': c }, el('span.rd-chip-sw', RD.ico(RD.HLK[c])), el('span.rd-chip-t', hlLabel(c)));
        b.addEventListener('click', function () { h.color = c; lastColor = c; RD.persistHl(); RD.repaintAll(); build(); var n = box.querySelector('[data-k="' + c + '"]'); if (n) n.focus(); });
        row.appendChild(b);
      });
      var ta = el('textarea.rd-note', { rows: '3', 'aria-label': t('rd.note.label'), placeholder: t('rd.note.ph') }); ta.value = h.note || '';
      ta.addEventListener('input', function () { h.note = ta.value; });
      ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); pop.close(); } });
      var acts = el('div.rd-eacts',
        h.quote ? el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { RD.copyText(RD.quoteText(h)); } }, RD.ico('copy'), el('span', t('rd.copyq'))) : null,
        el('button.ns-btn.ns-btn-plate.rd-del', { type: 'button', onclick: function () { pop.close(true); RD.deleteHl(h); S().view.focus({ preventScroll: true }); } }, RD.ico('trash'), el('span', t('rd.delete'))),
        el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: function () { pop.close(); } }, t('rd.done')));
      /* Note: Node.append() turns null into a "null" text node; add the conditional element separately (el() skips null, append does not). */
      box.appendChild(el('div.rd-ehead', hlChip(h.color), el('span.rd-epage', t('rd.page.n', { page: RD.pageOfHl(h) || h.page }))));
      if (h.quote) box.appendChild(el('blockquote.rd-equote', { lang: s.M.lang }, h.quote));
      box.append(row, ta, acts);
    }
    build();
    pop = ui.popover({ anchor: proxy, content: box, placement: 'below', label: t('rd.edit.label'), focus: null, onClose: function () { proxy.remove(); RD.persistHl(); RD.repaintAll(); RD.updateSparks(); if (RD.S) RD.S.view.focus({ preventScroll: true }); } });
    box.parentNode.classList.add('rd-editpop');
    setTimeout(function () { var ta = box.querySelector('textarea'); if (ta) ta.focus(); }, 0);
    return pop;
  };
  RD.noteHere = function () {
    var s = S(), h;
    if (s.selShown && RD.selSegs) { h = RD.addHl(lastColor); }
    else {
      if (s.M.kind === 'comic' || s.M.scan) { ui.toast(t('rd.note.region.hint')); RD.toggleRegion(true); return; }
      var pos = s.eng.pos(), u = s.M.kind === 'reflow' ? pos.u : (function () { var us = s.M.units.filter(function (x) { return x.page === pos.pg; }); return us.length ? us[0].i : -1; })();
      if (u < 0) { ui.toast(t('rd.note.region.hint')); RD.toggleRegion(true); return; }
      h = RD.commitHl({ id: 'u' + Date.now().toString(36) + 'n', book: s.M.book.id, color: lastColor, kind: 'text', quote: '', note: '', chapter: chapterTitleOfUnit(u), page: s.eng.pageOfUnit(u, 0), date: BS.data.today, seg: [{ u: u, a: 0, b: 0 }], user: true });
    }
    if (h) setTimeout(function () { var m = s.view.querySelector('mark[data-hl="' + h.id + '"]'); if (m) RD.openHlEditor(h.id, m); }, 30);
  };
  /* ?note=1: shows the page note BOX and the top-edge marker.
     The record is in memory only (`_demo`); persistence is the product's job. */
  RD.demoNote = function () {
    var s = S(); if (!s || !s.ready || !s.eng || !s.eng.state) return false;
    var page = s.eng.state().page;
    var note = s.pageNotes.filter(function (n) { return n.id === 'demo-page-note'; })[0];
    if (!note) {
      note = { id: 'demo-page-note', page: page, text: t('rd.pagenote.demo'), _demo: true };
      s.pageNotes.push(note);
    }
    RD.updatePageNoteMarker();
    setTimeout(function () { RD.openPageNote(s.pagemark, note.id); }, 30);
    return true;
  };

  /* Page note box: multi-line field + Save/Cancel; Delete on an existing
     note. Deleting does NOT ask for confirmation: the note disappears immediately
     and the same in-memory record returns with [Undo] (product: window.__bsPageNoteUndo).
     With empty text Save is disabled, and the reason is a visible hint.
     `opener`: the control focus returns to on close (the marker or the Note button). */
  RD.openPageNote = function (opener, wantedId) {
    var s = S(); if (!s || !s.ready) return;
    var page = s.eng.state().page;
    var notes = s.pageNotes.filter(function (n) { return n.page === page; });
    var note = (wantedId ? notes.filter(function (n) { return n.id === wantedId; })[0] : notes[0]) || notes[0] || { id: null, page: page, text: '' };
    if (s.notePop) { s.notePop.remove(); s.notePop = null; }
    s.noteAnchor = opener || null;
    var box = el('div.rd-pagenote.ns-panel', { role: 'dialog', 'aria-label': t('rd.note.page', { page: page }), 'data-bs-page-note-box': '' });
    var head = el('div.rd-pagenote-head', RD.ico('pagenote'), el('span.rd-pagenote-title', t('rd.note.page', { page: page })));
    var field = el('textarea.rd-pagenote-text', { 'data-bs-note-text': '', rows: '4', 'aria-label': t('rd.note.label'), placeholder: t('rd.note.ph.page') });
    field.value = note.text || '';
    var hint = el('p.rd-pagenote-hint', { id: 'rd-note-empty-hint', 'data-bs-hint': '', role: 'status', 'aria-live': 'polite' }, t('rd.note.emptyHint'));
    var keys = el('p.rd-pagenote-hint', { 'data-bs-keys-hint': '' }, t('rd.note.keys'));
    var save = el('button.ns-btn.ns-btn-primary.rd-nbtn', { type: 'button', 'data-bs-note-save': '' }, t('rd.note.save'));
    function syncSave() {
      var empty = field.value.trim() === '';
      hint.hidden = !empty;
      keys.hidden = empty;
      save.disabled = empty;
      if (empty) { field.setAttribute('aria-describedby', 'rd-note-empty-hint'); save.setAttribute('aria-describedby', 'rd-note-empty-hint'); }
      else { field.removeAttribute('aria-describedby'); save.removeAttribute('aria-describedby'); }
    }
    function close(restore) {
      box.remove(); s.notePop = null;
      if (restore && s.noteAnchor && doc.contains(s.noteAnchor)) s.noteAnchor.focus();
    }
    var actions = el('div.rd-pagenote-actions');
    if (note.id) {
      var del = el('button.ns-btn.ns-btn-plate.rd-nbtn.rd-cbtn-danger', { type: 'button', 'data-bs-note-delete': '' }, t('rd.pagenote.delete'));
      del.addEventListener('click', function () {
        var removed = { id: note.id, page: note.page, text: note.text };
        s.pageNotes = s.pageNotes.filter(function (n) { return n.id !== note.id; });
        RD.updatePageNoteMarker(); close(true);
        var undoBox = el('div.rd-undo.ns-toast.ns-panel', { role: 'status' },
          el('span', t('rd.note.deleted')),
          el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () {
            s.pageNotes.push(removed); RD.updatePageNoteMarker(); undoBox.remove();
          } }, t('rd.undo')));
        (s.ctx.shell.layer || doc.body).appendChild(undoBox);
        setTimeout(function () { undoBox.remove(); }, 6000);
      });
      actions.appendChild(del);
    }
    var cancel = el('button.ns-btn.ns-btn-plate.rd-nbtn', { type: 'button', 'data-bs-note-cancel': '' }, t('rd.note.cancel'));
    cancel.addEventListener('click', function () { close(true); });
    save.addEventListener('click', function () {
      var text = field.value.trim();
      if (text === '') { syncSave(); field.focus(); return; }
      if (!note.id) { note.id = 'pn' + Date.now().toString(36); s.pageNotes.push(note); }
      note.text = text;
      RD.updatePageNoteMarker(); ui.toast(t('rd.note.saved')); close(true);
    });
    actions.append(el('span.rd-fsp'), cancel, save);
    field.addEventListener('input', syncSave);
    field.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!save.disabled) save.click(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    });
    box.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    });
    box.append(el('div.rd-npaper', head, field, hint, keys, actions));
    s.stage.appendChild(box);
    s.notePop = box;
    syncSave();
    setTimeout(function () { field.focus(); }, 0);
  };

  /* ---------------------------------------------------------------- region note */
  RD.toggleRegion = function (force) {
    var s = S(), v = force != null ? force : !s.regionMode; s.regionMode = v; s.root.setAttribute('data-region', v ? '1' : '0');
    if (s.btn.region) s.btn.region.setAttribute('aria-pressed', v ? 'true' : 'false');
    if (!v && s.eng.regionKbd) s.eng.regionKbd(false);
    if (v) BS.announce(t('rd.region.on'));
  };
  /* R: if the region tool is not open, opens it and places a keyboard frame in the middle of the page; closes it if open (depends on the single-key toggle). */
  RD.regionKey = function () {
    var s = S(); if (s.M.kind === 'reflow') return;
    if (s.regionMode) { RD.toggleRegion(false); BS.announce(t('rd.region.off')); return; }
    RD.toggleRegion(true);
    if (s.eng.regionKbd && s.eng.regionKbd(true)) BS.announce(t('rd.region.kbd.on'));
  };
  RD.createRegion = function (g) {
    var s = S(), h = { id: 'u' + Date.now().toString(36) + 'r', book: s.M.book.id, color: lastColor, kind: 'region', quote: '', note: '', chapter: '', page: g.page, rect: [g.x, g.y, g.w, g.h], date: BS.data.today, user: true };
    RD.toggleRegion(false); RD.commitHl(h);
    setTimeout(function () { var m = s.eng.regionRect(h.id); if (m) RD.openHlEditor(h.id, m); }, 30);
  };
  /* button/keyboard steps follow the percent steps (fit = 100%; free range 25%-800%); fit mode is released. */
  RD.ZOOM_STOPS = [25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500, 600, 800];
  RD.zoomStep = function (dir) {
    var s = S(); if (!s.eng.setZoom) return;
    var fit = s.eng.fitZoom ? s.eng.fitZoom() : 1, pct = (s.eng.zoomNow() / Math.max(1e-6, fit)) * 100, next = null, i;
    if (dir > 0) { for (i = 0; i < RD.ZOOM_STOPS.length; i++) if (RD.ZOOM_STOPS[i] > pct + 0.5) { next = RD.ZOOM_STOPS[i]; break; } if (next === null) next = 800; }
    else { for (i = RD.ZOOM_STOPS.length - 1; i >= 0; i--) if (RD.ZOOM_STOPS[i] < pct - 0.5) { next = RD.ZOOM_STOPS[i]; break; } if (next === null) next = 25; }
    s.eng.setZoom('custom', (fit * next) / 100);
  };

  /* ---------------------------------------------------------------- selection toolbar */
  function segsFromRange(range) {
    var s = S(), a = range.startContainer, b = range.endContainer;
    function ue(n) { var e = n.nodeType === 1 ? n : n.parentElement; return e && e.closest ? e.closest('[data-u]') : null; }
    var ea = ue(a), eb = ue(b); if (!ea || !eb || !s.view.contains(ea) || !s.view.contains(eb)) return null;
    var uA = +ea.getAttribute('data-u'), uB = +eb.getAttribute('data-u'), offA = RD.textOffset(ea, a, range.startOffset), offB = RD.textOffset(eb, b, range.endOffset), segs = [], u;
    if (uB < uA) return null;
    for (u = uA; u <= uB; u++) { var len = s.M.units[u].text.length, x = u === uA ? offA : 0, y = u === uB ? offB : len; if (y > x) segs.push({ u: u, a: x, b: y }); }
    return segs.length ? segs : null;
  }
  function buildSel() {
    var s = S(), bar = el('div.rd-sel.ns-plate', { role: 'toolbar', 'aria-label': t('rd.sel.label'), hidden: true });
    /* [Highlight (marker)] [Note (quill)] | 5 ember-paint drops + the name of the last color | copy. A drop = highlight with that color in one click; Highlight writes the last color. */
    var pick = el('div.rd-hlpick', { role: 'group', 'aria-label': t('rd.hl.color') }), cap = el('span.rd-hl-cap');
    function syncSel() {
      Array.prototype.forEach.call(pick.querySelectorAll('.rd-hl-dot'), function (d) { if (d.getAttribute('data-c') === lastColor) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current'); });
      cap.textContent = hlLabel(lastColor);
    }
    RD.syncSel = syncSel;
    RD.COLORS.forEach(function (c, i) {
      var b = el('button.rd-cbtn.rd-hl-dot', { type: 'button', 'data-c': c, title: hlLabel(c) + ' (' + (i + 1) + ')', 'aria-label': t('rd.sel.hl', { label: hlLabel(c), key: String(i + 1) }) }, el('span.rd-chip-sw'));
      b.addEventListener('click', function () { RD.addHl(c); s.view.focus({ preventScroll: true }); }); pick.appendChild(b);
    });
    bar.append(
      el('button.rd-cbtn.rd-cact', { type: 'button', onclick: function () { RD.addHl(lastColor); s.view.focus({ preventScroll: true }); } }, RD.ico('marker'), el('span.rd-chip-t', t('rd.highlight'))),
      el('button.rd-cbtn.rd-cact', { type: 'button', onclick: function () { RD.noteHere(); } }, RD.ico('quill'), el('span.rd-chip-t', t('rd.sel.note')), el('kbd', 'N')),
      el('span.rd-sep', { 'aria-hidden': 'true' }), pick, cap, el('span.ns-pv', { title: t('ui.pv.tip') }, t('ui.pv')), el('span.rd-sep', { 'aria-hidden': 'true' }),
      el('button.rd-cbtn.rd-cact', { type: 'button', onclick: function () { var q = (RD.selSegs || []).map(function (g) { return s.M.units[g.u].text.slice(g.a, g.b); }).join(' '); RD.copyText(RD.quoteText({ quote: q, page: s.cur.page })); } }, RD.ico('copy'), el('span.rd-chip-t', t('rd.sel.copy'))));
    syncSel();
    bar.addEventListener('mousedown', function (e) { if (e.target.closest('button')) e.preventDefault(); });
    bar.addEventListener('keydown', function (e) { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { var bs = Array.prototype.slice.call(bar.querySelectorAll('button')), i = bs.indexOf(doc.activeElement); if (i >= 0) { e.preventDefault(); bs[(i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length].focus(); } } else if (e.key === 'Escape') { e.stopPropagation(); RD.hideSel(); s.view.focus({ preventScroll: true }); } });
    s.sheet.after(bar); s.selBar = bar;
  }
  RD.hideSel = function () { var s = S(); if (!s || !s.selBar) return; s.selBar.hidden = true; s.selShown = false; };
  /* ?sel=1 selection demo — selects a range from the current unit (or optional selu/sela/selb);
     selectionchange triggers checkSel and the selection bar becomes visible. A prototype screenshot helper. */
  RD.demoSel = function (u, a, b) {
    var s = S(); if (!s || !s.ready || !s.eng || !s.eng.unitEl) return false;
    var pos = s.eng.pos() || {}, uu = u != null ? +u : (pos.u != null ? pos.u : -1);
    if (!(uu >= 0) || !s.M.units[uu]) {
      var us = s.M.units.filter(function (x) { return x.page === pos.pg; });
      uu = us.length ? us[0].i : -1;
    }
    var el0 = uu >= 0 ? s.eng.unitEl(uu) : null;
    if (!el0) return false;
    var text = s.M.units[uu].text || '';
    var from = a != null ? Math.max(0, Math.min(+a || 0, text.length)) : 0;
    var to = b != null ? Math.max(from, Math.min(+b || 0, text.length)) : Math.min(text.length, from + 18);
    if (to <= from) return false;
    var range = RD.rangeFor(el0, from, to);
    if (!range) return false;
    var selection = window.getSelection(); if (!selection) return false;
    selection.removeAllRanges(); selection.addRange(range);
    return true;
  };
  function checkSel() {
    var s = S(); if (!s || !s.ready) return; var sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { if (!s.selBar.contains(doc.activeElement)) RD.hideSel(); return; }
    var range = sel.getRangeAt(0), segs = segsFromRange(range); if (!segs) { if (!s.selBar.contains(doc.activeElement)) RD.hideSel(); return; }
    RD.selSegs = segs; s.selShown = true; s.selBar.hidden = false; if (RD.syncSel) RD.syncSel(); RD.wake('sel');
    var rr = range.getBoundingClientRect(), sr = s.stage.getBoundingClientRect(), bw = s.selBar.offsetWidth, bh = s.selBar.offsetHeight, gapv = 10;
    var left = clamp(rr.left + rr.width / 2 - sr.left - bw / 2, 4, sr.width - bw - 4), top = rr.top - sr.top - bh - gapv; if (top < 56) top = rr.bottom - sr.top + gapv;
    s.selBar.style.left = left + 'px'; s.selBar.style.top = top + 'px';
  }
  RD.extendSel = function (k) {
    var s = S(), sel = window.getSelection(); if (!sel.modify) return;
    if (!sel.rangeCount || sel.isCollapsed) {
      var pos = s.eng.pos(), u = s.M.kind === 'reflow' ? pos.u : (function () { var us = s.M.units.filter(function (x) { return x.page === pos.pg; }); return us.length ? us[0].i : -1; })(), e = u >= 0 ? s.eng.unitEl(u) : null;
      if (!e) return; var r = RD.rangeFor(e, s.M.kind === 'reflow' ? pos.o : 0, s.M.kind === 'reflow' ? pos.o : 0); if (!r) return; sel.removeAllRanges(); sel.addRange(r);
    }
    var fwd = k === 'ArrowRight' || k === 'ArrowDown'; sel.modify('extend', fwd ? 'forward' : 'backward', k === 'ArrowLeft' || k === 'ArrowRight' ? 'word' : 'line');
  };

  /* ---------------------------------------------------------------- side panel (Panel button; tabs: Contents · Bookmarks · Thumbnails · Notes · Apprentice) */
  function focusables(n) { return Array.prototype.slice.call(n.querySelectorAll('button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"]),textarea')).filter(function (x) { return x.offsetParent !== null; }); }
  RD.openPanel = function (name, o) {
    var s = S(); if (!s) return; o = o || {};
    /* Search is an inline bar: the side panel does not open. View is a separate window (RD.openLook). */
    if (name === 'search') { if (s.searchOpen && !o.silent) RD.closeSearch(true); else RD.openSearch(); return; }
    if (name === 'look') { if (!(o.silent && s.lookPop)) RD.openLook(s.btn.look); return; }
    if (TABS.indexOf(name) < 0) name = s.lastTab || 'toc';
    if (s.panel === name && !o.silent) { RD.closePanel(true); return; }
    var wasOpen = !!s.panel; if (!wasOpen) s.panelTrigger = doc.activeElement;
    s.panel = name; s.lastTab = name; s.root.setAttribute('data-panel', name); s.panelHost.hidden = false; buildPanel(); RD.wake('panel');
    s.btn.panel.setAttribute('aria-pressed', 'true');
    setTimeout(function () { var f = s.panelHost.querySelector('[role=tab][aria-selected=true]'); if (f) f.focus(); if (s.eng.relayout) s.eng.relayout(); }, 0);
  };
  RD.togglePanel = function () { var s = S(); if (!s) return; if (s.panel) RD.closePanel(true); else RD.openPanel(s.lastTab || 'toc'); };
  RD.closePanel = function (restore) {
    var s = S(); if (!s || !s.panel) return; s.panel = null; s.root.setAttribute('data-panel', 'none'); s.panelHost.hidden = true; s.panelHost.textContent = '';
    if (RD.clearFindUi) RD.clearFindUi();
    s.btn.panel.setAttribute('aria-pressed', 'false');
    if (restore) { var tr = s.panelTrigger; if (tr && tr.focus && doc.contains(tr)) tr.focus(); else s.view.focus({ preventScroll: true }); }
    if (s.eng.relayout) setTimeout(function () { s.eng.relayout(); }, 0);
  };
  function buildPanel() {
    var s = S(), host = s.panelHost; host.textContent = '';
    var box = el('div.rd-panel.ns-panel', { role: 'dialog', 'aria-label': t('rd.panel.label') });
    var tabs = el('div.rd-tabs', { role: 'tablist', 'aria-label': t('rd.panel.label') });
    TABS.forEach(function (k) {
      var b = el('button.rd-tab', { type: 'button', role: 'tab', id: 'rd-tab-' + k, 'data-tab': k, title: t('rd.tab.' + k), 'aria-selected': k === s.panel ? 'true' : 'false', 'aria-controls': 'rd-pb', tabindex: k === s.panel ? '0' : '-1' }, RD.ico(TAB_ICON[k]), el('span', t('rd.tab.' + k)));
      b.addEventListener('click', function () { RD.openPanel(k, { silent: true }); });
      b.addEventListener('keydown', function (e) { var i = TABS.indexOf(k), d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); RD.openPanel(TABS[(i + d + TABS.length) % TABS.length], { silent: true }); } });
      tabs.appendChild(b);
    });
    var close = el('button.rd-pclose', { type: 'button', 'aria-label': t('rd.panel.close'), onclick: function () { RD.closePanel(true); } }, RD.ico('x'));
    var body = el('div.rd-pbody.ns-scroll', { id: 'rd-pb', role: 'tabpanel', 'aria-labelledby': 'rd-tab-' + s.panel });
    body.appendChild(({ toc: tocBody, bm: bmBody, thumbs: thumbsBody, notes: notesBody, ai: function () { return RD.aiBody(); } })[s.panel]());
    box.append(el('div.rd-phead', tabs, close), el('div.rd-pframe', body)); host.appendChild(box);   /* Body container (Smithy: parchment/leather + stitch ring; Minimal: display contents) */
    box.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab') return; var f = focusables(box); if (!f.length) return;
      if (e.shiftKey && doc.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && doc.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    if (s.panel === 'thumbs') markThumbs(true);
  }
  RD.panelRefresh = function (name) {
    var s = S(); if (!s) return;
    if (name === 'look') { refreshLook(); return; }
    if (s.panel !== name) return; var a = doc.activeElement, k = a && a.getAttribute && a.getAttribute('data-k'), inside = s.panelHost.contains(a), top = s.panelHost.querySelector('.rd-pbody') ? s.panelHost.querySelector('.rd-pbody').scrollTop : 0;
    if (name === 'search') { renderHits(); return; }
    buildPanel(); var pb = s.panelHost.querySelector('.rd-pbody'); if (pb) pb.scrollTop = top; if (inside && k) { var n = s.panelHost.querySelector('[data-k="' + k + '"]'); if (n) n.focus(); }
  };
  var lastThumb = 0;
  function markThumbs(force) {
    var s = S(); if (!s || s.panel !== 'thumbs' || !s.cur) return; var pg = s.cur.page;
    if (!force && pg === lastThumb) return; lastThumb = pg;
    Array.prototype.forEach.call(s.panelHost.querySelectorAll('.rd-thumb'), function (b) {
      if (+b.getAttribute('data-pg') === pg) { b.setAttribute('aria-current', 'true'); if (force || !s.panelHost.contains(doc.activeElement)) b.scrollIntoView({ block: 'nearest' }); } else b.removeAttribute('aria-current');
    });
  }
  RD.panelOnMove = function (ch) {
    var s = S(); if (s.panel === 'thumbs') { markThumbs(false); return; } if (s.panel !== 'toc') return;
    Array.prototype.forEach.call(s.panelHost.querySelectorAll('.rd-toc-i'), function (b) { if (+b.getAttribute('data-ch') === ch) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
  };

  /* Contents: sections only (bookmarks are a separate tab) */
  function tocBody() {
    var s = S(), wrap = el('div.rd-toc'), M = s.M, cur = RD.chapterIndexAt(s.pos);
    wrap.appendChild(el('h3.rd-ph', t('rd.toc.h')));
    if (!M.chapters.length) { wrap.appendChild(el('p.rd-empty', t('rd.toc.empty'))); return wrap; }
    var starts = s.eng.chapterStarts ? s.eng.chapterStarts() : [], ul = el('ul.rd-list');
    M.chapters.forEach(function (c, i) {
      ul.appendChild(el('li', el('button.rd-item.rd-toc-i', { type: 'button', 'data-ch': i, 'data-k': 'ch' + i, 'aria-current': i === cur ? 'true' : null, onclick: function () { RD.goChapter(i); } },
        el('span.rd-i-l', { lang: M.lang }, el('small', t('rd.toc.n', { n: i + 1 })), el('span', c.title)), el('span.rd-i-r', starts[i] ? String(starts[i].page) : ''))));
    });
    wrap.appendChild(ul); return wrap;
  }

  /* Bookmarks: this book's bookmarks + a "mark this page" button; shows the way when empty */
  function bmBody() {
    var s = S(), wrap = el('div.rd-bms'), M = s.M;
    wrap.appendChild(el('h3.rd-ph', t('rd.bm.h', { count: s.bm.length })));
    wrap.appendChild(el('button.ns-btn.ns-btn-plate.rd-bmadd', { type: 'button', 'data-k': 'bm-toggle', onclick: function () { RD.toggleBookmark(); } }, RD.ico(s.bmHere ? 'mark' : 'markline'), el('span', t(s.bmHere ? 'rd.bm.remove' : 'rd.bm.add'))));
    if (!s.bm.length) { wrap.append(el('p.rd-empty', t('rd.bm.empty')), el('p.rd-hint', t('rd.bm.empty.how'))); return wrap; }
    var bl = el('ul.rd-list');
    s.bm.slice().sort(function (a, b) { return s.eng.pageOfPos(a.pos) - s.eng.pageOfPos(b.pos); }).forEach(function (b) {
      var pg = s.eng.pageOfPos(b.pos);
      bl.appendChild(el('li', el('div.rd-bmrow', el('button.rd-item', { type: 'button', 'data-k': 'bm' + b.id, onclick: function () { RD.jump(b.pos, { instant: true }); } }, el('span.rd-i-l', { lang: M.lang }, b.label || b.chapter || t('rd.page.n', { page: pg })), el('span.rd-i-r', t('rd.page.n', { page: pg }))),
        el('button.rd-icobtn', { type: 'button', 'aria-label': t('rd.bm.del'), onclick: function () { s.bm = s.bm.filter(function (x) { return x !== b; }); RD.jset('rd.bm.' + M.book.id, s.bm); RD.updateBm(); RD.panelRefresh('bm'); } }, RD.ico('x')))));
    });
    wrap.appendChild(bl); return wrap;
  }

  /* Thumbnails: one tile per page (page-1 ratio), the current page marked, a ribbon on a bookmarked page; click = go */
  function thumbsBody() {
    var s = S(), st = s.eng.state(), n = Math.min(st.pages, 800), ul = el('ul.rd-thumbs'), marked = {}, starts = {};
    s.bm.forEach(function (b) { marked[s.eng.pageOfPos(b.pos)] = true; });
    (s.eng.chapterStarts ? s.eng.chapterStarts() : []).forEach(function (c) { starts[c.page] = true; });
    function go(p) { return function () { RD.jumpPage(p); }; }
    for (var p = 1; p <= n; p++) {
      ul.appendChild(el('li', el('button.rd-thumb', { type: 'button', 'data-pg': p, 'data-k': 'tp' + p, 'data-bm': marked[p] ? '1' : null, 'aria-current': p === st.page ? 'true' : null, 'aria-label': t('rd.page.n', { page: p }), onclick: go(p) },
        el('span.rd-thumb-pg', { 'data-ch': starts[p] ? '1' : null }, el('i.rd-pv-bars')), el('span.rd-thumb-n', String(p)))));
    }
    lastThumb = 0;
    return el('div.rd-thumbwrap', el('h3.rd-ph', t('rd.thumbs.h', { count: st.pages })), ul);
  }

  /* ---- search (BS.fold: "isik" -> "ışık") ---- */
  var SR = { q: '', hits: [], cur: -1 };
  function runSearch(q) {
    var s = S(), M = s.M, fq = BS.fold(q); SR.q = q; SR.hits = []; SR.cur = -1;
    if (fq.length >= 2) {
      M.units.forEach(function (u) {
        if (!u._fm) u._fm = RD.foldMap(u.text); var from = 0, i;
        while ((i = u._fm.s.indexOf(fq, from)) >= 0) { SR.hits.push({ u: u.i, a: u._fm.map[i], b: u._fm.map[i + fq.length - 1] + 1 }); from = i + Math.max(1, fq.length); }
      });
    }
    renderHits(); if (SR.hits.length) { SR.cur = 0; s.eng.showFind(SR.hits, 0); } else s.eng.clearFind && s.eng.clearFind();
    markCur();
    SL.open = fq.length >= 2; SL.cur = -1; renderSearchList();
    if (RD.updateSearchBar) RD.updateSearchBar();
  }
  function chapterOfHit(h) { var s = S(), u = s.M.units[h.u]; return u.ch != null ? s.M.chapters[u.ch].title : (RD.chapterIndexAt({ pg: u.page }) >= 0 ? s.M.chapters[RD.chapterIndexAt({ pg: u.page })].title : ''); }
  function renderHits() {
    var s = S(); if (!s.panelHost) return; var ul = s.panelHost.querySelector('.rd-hits'), cnt = s.panelHost.querySelector('.rd-count'); if (!ul) return;
    ul.textContent = ''; var fq = BS.fold(SR.q);
    if (cnt) cnt.textContent = !SR.q ? '' : fq.length < 2 ? t('rd.search.min') : t('rd.search.count', { count: SR.hits.length });
    if (SR.q && fq.length >= 2 && !SR.hits.length) ul.appendChild(el('li.rd-empty', t('rd.search.none', { q: SR.q })));
    SR.hits.slice(0, 80).forEach(function (h, i) {
      var un = s.M.units[h.u], a = Math.max(0, h.a - 26), b = Math.min(un.text.length, h.b + 40);
      var btn = el('button.rd-item.rd-hit', { type: 'button', 'data-i': i, 'data-k': 'hit' + i, lang: s.M.lang, onclick: function () { selectHit(i, true); } },
        el('span.rd-hit-c', chapterOfHit(h)), el('span.rd-hit-s', (a > 0 ? '… ' : '') + un.text.slice(a, h.a), el('mark', un.text.slice(h.a, h.b)), un.text.slice(h.b, b) + (b < un.text.length ? ' …' : '')));
      ul.appendChild(el('li', btn));
    });
    markCur();
  }
  function markCur() { var s = S(); if (!s.panelHost) return; Array.prototype.forEach.call(s.panelHost.querySelectorAll('.rd-hit'), function (b) { if (+b.getAttribute('data-i') === SR.cur) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }); }
  function selectHit(i, push) {
    var s = S(); if (!SR.hits.length) return; SR.cur = (i + SR.hits.length) % SR.hits.length; var h = SR.hits[SR.cur];
    var pos = s.eng.posOfAnchor(h); if (push) RD.jump(pos, { instant: true, center: true }); else s.eng.goTo(pos, { instant: true, center: true });
    s.eng.showFind(SR.hits, SR.cur); markCur(); BS.announce(t('rd.search.at', { n: SR.cur + 1, count: SR.hits.length }));
    SL.cur = -1; renderSearchList();
    if (RD.updateSearchBar) RD.updateSearchBar();
  }

  /* ---- search result list ----
     A dropdown list under the search bar (not a panel): location label + ~60 characters of context, match <mark>.
     Focus stays in the input (aria-activedescendant). Down/Up select a row, Enter goes to the selected result and closes the list, Esc closes only the list.
     At most 500 rows are drawn; a narrowing note for more. The search bar and the next/previous arrows work independently of the list. */
  var SL = { open: false, cur: -1 }, SL_MAX = 500;
  function locOfHit(h) {
    var s = S(), u = s.M.units[h.u];
    if (s.M.kind === 'fixed') return t('rd.search.loc.page', { page: u.page });
    var ch = chapterOfHit(h);
    return ch || t('rd.search.loc.chapter', { n: (u.ch != null ? u.ch : 0) + 1 });
  }
  function snippetOfHit(h) {
    var u = S().M.units[h.u], x = u.text, a = Math.max(0, h.a - 26), b = Math.min(x.length, h.b + 40);
    if (a > 0) { var i = x.slice(a, h.a).search(/\s/); if (i >= 0) a += i + 1; }
    if (b < x.length) { var j = x.slice(h.b, b).search(/\s\S*$/); if (j >= 0) b = h.b + j + 1; }
    return [(a > 0 ? '… ' : '') + x.slice(a, h.a).replace(/\s+/g, ' '), x.slice(h.a, h.b), x.slice(h.b, b).replace(/\s+/g, ' ') + (b < x.length ? ' …' : '')];
  }
  function activeListIndex() { return SL.cur >= 0 ? SL.cur : SR.cur; }
  function renderSearchList() {
    var s = S(); if (!s || !s.searchResults) return;
    var box = s.searchResults, fq = BS.fold(SR.q), show = SL.open && fq.length >= 2, n = Math.min(SR.hits.length, SL_MAX), act = activeListIndex();
    box.hidden = !show; box.textContent = '';
    s.searchInput.setAttribute('aria-expanded', show && n > 0 ? 'true' : 'false');
    if (!show) { s.searchInput.removeAttribute('aria-activedescendant'); return; }
    box.appendChild(el('div.rd-sres-head', el('span.rd-sres-count', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, t('rd.search.count', { count: n }))));
    if (!n) { box.appendChild(el('p.rd-sres-empty', t('rd.search.none', { q: SR.q }))); s.searchInput.removeAttribute('aria-activedescendant'); return; }
    var ul = el('ul.rd-sres-list', { id: 'rd-sres-list', role: 'listbox', 'aria-label': t('rd.search.listlabel'), lang: s.M.lang });
    SR.hits.slice(0, SL_MAX).forEach(function (h, i) {
      var sn = snippetOfHit(h);
      var li = el('li.rd-sres-i', { id: 'rd-sres-' + i, role: 'option', 'aria-selected': i === act ? 'true' : 'false', 'data-i': i, 'data-k': 'sres' + i },
        el('span.rd-sres-loc', locOfHit(h)), el('span.rd-sres-snip', sn[0], el('mark', sn[1]), sn[2]));
      li.addEventListener('click', function () { commitHit(i); });
      ul.appendChild(li);
    });
    box.appendChild(ul);
    if (SR.hits.length > SL_MAX) box.appendChild(el('p.rd-sres-more', t('rd.search.more')));
    s.searchInput.setAttribute('aria-activedescendant', 'rd-sres-' + act);
    var cur = ul.children[act]; if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }
  function commitHit(i) { selectHit(i, true); SL.open = false; renderSearchList(); }
  RD.searchListOpen = function () { return !!SL.open && !!SR.q; };
  RD.searchListClose = function () { if (!SL.open) return; SL.open = false; SL.cur = -1; renderSearchList(); };
  RD.searchListKey = function (e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return false;
    var n = Math.min(SR.hits.length, SL_MAX);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!n) return false;
      if (!SL.open) { SL.open = true; SL.cur = -1; renderSearchList(); return true; }
      var base = activeListIndex(); SL.cur = (base + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; renderSearchList(); return true;
    }
    if (e.key === 'Enter' && !e.shiftKey && SL.open && n) { commitHit(activeListIndex()); return true; }
    return false;
  };
  RD.searchState = function () { return { q: SR.q, hits: SR.hits.length, index: SR.cur }; };
  RD.searchStepHit = function (delta) { if (!SR.hits.length) return; selectHit(SR.cur + delta, true); };
  RD.searchFor = function (q, o) {
    o = o || {};
    var s = S();
    if (!s) return;
    if (!s.searchOpen) RD.openSearch();
    if (s.searchInput) { s.searchInput.value = q; if (!o.silent) s.searchInput.focus(); }
    runSearch(q);
  };
  RD.clearFindUi = function () { var s = S(); if (s && s.eng && s.eng.clearFind) s.eng.clearFind(); };
  function searchBody() {
    var wrap = el('div.rd-search'), inp = el('input', { type: 'search', 'aria-label': t('rd.search.label'), placeholder: t('rd.search.ph'), autocomplete: 'off', spellcheck: 'false', 'data-k': 'q' }); inp.value = SR.q || '';
    var form = el('form.rd-sform', { role: 'search' }, el('div.ns-search', BS.themedIcon('search'), inp),
      el('button.rd-icobtn', { type: 'button', 'aria-label': t('rd.search.prev'), onclick: function () { selectHit(SR.cur - 1, true); } }, RD.ico('chevl')), el('button.rd-icobtn', { type: 'button', 'aria-label': t('rd.search.next'), onclick: function () { selectHit(SR.cur + 1, true); } }, RD.ico('chevr')));
    var tm = 0; inp.addEventListener('input', function () { clearTimeout(tm); tm = setTimeout(function () { runSearch(inp.value); }, 120); });
    form.addEventListener('submit', function (e) { e.preventDefault(); if (SR.q !== inp.value) runSearch(inp.value); else selectHit(SR.cur + 1, true); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); selectHit(SR.cur - 1, true); } });
    wrap.append(form, el('p.rd-count', { 'aria-live': 'polite' }), el('p.rd-hint', t('rd.search.hint')), el('ul.rd-list.rd-hits'));
    setTimeout(renderHits, 0); return wrap;
  }

  /* ---- notes: this book's highlights, grouped by section ---- */
  function notesBody() {
    var s = S(), M = s.M, wrap = el('div.rd-notes'), groups = [], orphans = [];
    RD.indexHl();
    s.hls.forEach(function (h) {
      var a = RD.anchorOf(h), key, ord;
      if (!a) { orphans.push(h); return; }
      if (a.region) { var ci = M.kind === 'reflow' ? 0 : RD.chapterIndexAt({ pg: a.region.page }); key = ci >= 0 && M.chapters[ci] ? M.chapters[ci].title : ''; ord = a.region.page * 1000 + a.region.y * 100; }
      else { key = chapterOfHit({ u: a.segs[0].u }); ord = a.segs[0].u * 10000 + a.segs[0].a; }
      var g = groups.filter(function (x) { return x.key === key; })[0]; if (!g) { g = { key: key, items: [], ord: ord }; groups.push(g); } g.items.push({ h: h, ord: ord }); g.ord = Math.min(g.ord, ord);
    });
    groups.sort(function (x, y) { return x.ord - y.ord; });
    if (!s.hls.length) { wrap.appendChild(el('div.rd-empty', el('p', t('rd.notes.empty')), el('p.rd-hint', t('rd.notes.empty.how')))); return wrap; }
    wrap.appendChild(el('h3.rd-ph', t('rd.notes.h', { count: s.hls.length }), el('span.ns-pv', { title: t('ui.pv.tip') }, t('ui.pv'))));
    function item(h) {
      var pg = RD.pageOfHl(h), q = h.quote || (h.kind === 'region' ? t('rd.notes.region') : t('rd.notes.pagenote'));
      return el('li.rd-nrow', el('button.rd-item.rd-note', { type: 'button', 'data-k': 'n' + h.id, 'data-c': h.color, onclick: function () { RD.goHl(h); } },
        hlChip(h.color), el('span.rd-nq', { lang: h.quote ? M.lang : null }, q), h.note ? el('span.rd-nn', h.note) : null, el('span.rd-i-r', pg ? t('rd.page.n', { page: pg }) : t('rd.notes.orphan.short'))),
        el('button.rd-icobtn', { type: 'button', 'aria-label': t('rd.edit.label'), onclick: function () { if (RD.goHl(h)) setTimeout(function () { var m = s.view.querySelector('mark[data-hl="' + h.id + '"], .rd-region[data-hl="' + h.id + '"]'); if (m) RD.openHlEditor(h.id, m); }, 120); } }, RD.ico('note')));
    }
    groups.forEach(function (g) { var ul = el('ul.rd-list'); g.items.sort(function (x, y) { return x.ord - y.ord; }).forEach(function (it) { ul.appendChild(item(it.h)); }); wrap.append(el('h4.rd-gh', { lang: M.lang }, g.key || t('rd.notes.nochap')), ul); });
    if (orphans.length) { var ul2 = el('ul.rd-list'); orphans.forEach(function (h) { ul2.appendChild(el('li.rd-nrow', el('div.rd-item.rd-note.rd-orphan', hlChip(h.color), el('span.rd-nq', h.quote || t('rd.notes.pagenote')), h.note ? el('span.rd-nn', h.note) : null, el('span.rd-i-r', t('rd.notes.orphan.short'))))); }); wrap.append(el('h4.rd-gh', t('rd.notes.orphan')), el('p.rd-hint', t('rd.notes.orphan.hint')), ul2); }
    return wrap;
  }

  /* ---- view: reading theme + typography (reflow) / zoom (fixed page) + shell settings ---- */
  function seg(titleKey, opts, cur, set, k) {
    var g = el('div.rd-field', { role: 'group', 'aria-label': t(titleKey) }, el('h3.rd-ph', t(titleKey))), row = el('div.rd-seg');
    opts.forEach(function (o) { row.appendChild(el('button.ns-chip', { type: 'button', 'aria-pressed': String(o.v === cur), 'data-k': k + '-' + o.v, onclick: function () { set(o.v); } }, o.label)); });
    g.appendChild(row); return g;
  }
  /* Radio group (page layout): role=radio + aria-checked, arrow-key navigation; the selection is redrawn, focus is kept in panelRefresh */
  function radioSeg(titleKey, hintKey, opts, cur, set, k, asCards) {
    var g = el('div.rd-field', { role: 'radiogroup', 'aria-label': t(titleKey) }, el('h3.rd-ph', t(titleKey))), row = el('div.' + (asCards ? 'rd-cards' : 'rd-seg'));
    opts.forEach(function (o, i) {
      var b = asCards
        ? el('button.rd-card', { type: 'button', role: 'radio', 'aria-checked': String(o.v === cur), tabindex: o.v === cur ? '0' : '-1', 'data-k': k + '-' + o.v, onclick: function () { set(o.v); } }, RD.ico(o.icon), el('span.rd-card-t', o.label))
        : el('button.ns-chip', { type: 'button', role: 'radio', 'aria-checked': String(o.v === cur), tabindex: o.v === cur ? '0' : '-1', 'data-k': k + '-' + o.v, onclick: function () { set(o.v); } }, o.label);
      b.addEventListener('keydown', function (e) {
        var d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0; if (!d) return;
        e.preventDefault(); var nx = opts[(i + d + opts.length) % opts.length];
        var nb = row.querySelector('[data-k="' + k + '-' + nx.v + '"]'); if (nb) nb.focus();   // focus first: when the panel is redrawn panelRefresh restores the new chip
        set(nx.v);
      });
      row.appendChild(b);
    });
    g.appendChild(row); if (hintKey) g.appendChild(el('p.rd-hint', t(hintKey)));
    return g;
  }
  function sw(labelKey, hintKey, key, after) {
    var s = S(), on = !!s.ST[key], b = el('button.rd-sw', { type: 'button', role: 'switch', 'aria-checked': String(on), 'data-k': 'sw-' + key, onclick: function () { RD.setSetting(key, !s.ST[key], false); if (after) after(); } }, el('span.rd-sw-k', { 'aria-hidden': 'true' }), el('span.rd-sw-t', el('b', t(labelKey)), hintKey ? el('small', t(hintKey)) : null));
    return b;
  }
  /* ---------------------------------------------------------------- picker
     A themed dropdown instead of the native <select>: button[aria-haspopup=listbox] + role=listbox/option.
     States: closed, open, hover, selected (state-selected + check), focused (focus-ring), disabled.
     Keyboard: arrows/Home/End, Enter/Space selects, Esc/Tab hands focus back to the trigger; typing searches with BS.fold. */
  function themedSelect(o) {
    var wrap = el('div.rd-tsel', { 'data-k': o.k });
    function selectedIndex() { var n = 0; o.options.forEach(function (x, i) { if (x.v === o.value) n = i; }); return n; }
    var trigger = el('button.rd-tsel-t', {
      type: 'button', 'data-k': o.k, 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
      'aria-label': t(o.labelKey), disabled: o.disabled ? '' : null,
    }, el('span.rd-tsel-v', o.label), RD.ico('chevr', 'rd-tsel-c'));
    wrap.appendChild(trigger);
    var list = null, active = selectedIndex(), buf = '', timer = 0;

    function rows() { return list ? Array.prototype.slice.call(list.querySelectorAll('[role="option"]')) : []; }
    function setActive(i) { active = i; rows().forEach(function (r, j) { r.tabIndex = j === i ? '0' : '-1'; }); }
    function onOutside(e) { if (list && !wrap.contains(e.target)) close(false); }
    function close(restore) {
      if (!list) return;
      var node = list;
      list = null;   // focusout must not re-enter: the event fires synchronously during removal
      if (node.parentNode === wrap) wrap.removeChild(node);
      trigger.setAttribute('aria-expanded', 'false'); trigger.removeAttribute('aria-controls');
      doc.removeEventListener('pointerdown', onOutside, true);
      buf = ''; if (timer) { clearTimeout(timer); timer = 0; }
      if (restore && trigger.isConnected) trigger.focus();
    }
    function choose(i) {
      var next = o.options[i];
      if (!next) return;
      o.onChange(next.v);
      close(false);
      // onChange may have rebuilt the panel (setZoom -> panelRefresh): focus the new trigger.
      setTimeout(function () {
        var t2 = wrap.isConnected ? trigger : doc.querySelector('.rd-tsel-t[data-k="' + o.k + '"]');
        if (t2) t2.focus();
      }, 0);
    }
    function onKey(e) {
      var rs = rows(); if (!rs.length) return;
      var i = rs.indexOf(doc.activeElement); if (i < 0) i = active;
      var d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (d) { e.preventDefault(); setActive((i + d + rs.length) % rs.length); rs[active].focus(); return; }
      if (e.key === 'Home') { e.preventDefault(); setActive(0); rs[0].focus(); return; }
      if (e.key === 'End') { e.preventDefault(); setActive(rs.length - 1); rs[rs.length - 1].focus(); return; }
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); return; }
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(i); return; }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        buf += e.key; if (timer) clearTimeout(timer);
        timer = setTimeout(function () { buf = ''; }, 600);
        var q = BS.fold(buf), m = -1;
        o.options.some(function (x, j) { if (BS.fold(x.label).indexOf(q) === 0) { m = j; return true; } return false; });
        if (m >= 0) { setActive(m); rows()[m].focus(); }
      }
    }
    function onBlur(e) { if (e.relatedTarget && wrap.contains(e.relatedTarget)) return; close(false); }
    function open() {
      if (o.disabled || list) return;
      active = selectedIndex();
      list = el('div.rd-tsel-list.ns-panel', { role: 'listbox', id: o.k + '-list', 'aria-label': t(o.labelKey) });
      o.options.forEach(function (x, i) {
        var row = el('div.rd-tsel-o', { role: 'option', 'aria-selected': String(i === active), tabindex: i === active ? '0' : '-1', 'data-v': x.v },
          el('span.rd-tsel-check', { 'aria-hidden': 'true' }, RD.ico('check')),
          el('span.rd-tsel-l', x.label));
        row.addEventListener('focus', function () { setActive(i); });
        row.addEventListener('click', function () { choose(i); });
        list.appendChild(row);
      });
      wrap.appendChild(list);
      trigger.setAttribute('aria-expanded', 'true'); trigger.setAttribute('aria-controls', list.id);
      // Position: below or above relative to the scroll container; if it overflows horizontally, align to the right.
      var tr = trigger.getBoundingClientRect(), lr = list.getBoundingClientRect();
      var scroller = trigger.closest('.rd-pbody');
      var box = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight, right: window.innerWidth };
      var up = tr.bottom + lr.height > box.bottom && tr.top - lr.height >= box.top;
      wrap.setAttribute('data-drop', up ? 'up' : 'down');
      if (tr.left + lr.width > box.right) wrap.setAttribute('data-align', 'end'); else wrap.removeAttribute('data-align');
      list.addEventListener('keydown', onKey);
      list.addEventListener('focusout', onBlur);
      list.addEventListener('mousedown', function (e) { if (!e.target.closest || !e.target.closest('.rd-tsel-o')) e.preventDefault(); });
      doc.addEventListener('pointerdown', onOutside, true);
      // Opening focus is on the selected row; position in the next frame (after layout).
      requestAnimationFrame(function () { var r = rows()[active]; if (r) r.focus(); });
    }
    trigger.addEventListener('click', function () { if (list) close(false); else open(); });
    trigger.addEventListener('keydown', function (e) {
      if (o.disabled || list) return;
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
    });
    if (o.autoOpen) setTimeout(function () { if (wrap.isConnected) open(); }, 0);
    return wrap;
  }

  /* View dialog: a window that opens under the button; the page stays in place, the change is visible immediately.
     Fixed page: page layout cards (Continuous · Single · Double) -> fit/zoom -> reading theme -> wheel -> switches (direction, quiet reading, strip, single key, warming). */
  /* text layout = preset (Comfortable/Balanced/Compact/Custom) + line spacing, column width, font, margin. Applied instantly, keeps the position.
     On a fixed page (PDF/comic) the controls are disabled and a hint states the reason. Product counterpart: TypographySection.tsx (Aa/View dialog). */
  function typoBlock(ST, disabled) {
    var cur = ST.preset || RD.presetOf(ST);
    function grp(titleKey, opts, cv, set, k) {
      var g = seg(titleKey, opts, cv, set, k);
      if (disabled) Array.prototype.forEach.call(g.querySelectorAll('button'), function (b) { b.disabled = true; });
      return g;
    }
    var preset = grp('typo.preset', ['comfortable', 'balanced', 'compact', 'custom'].map(function (v) { return { v: v, label: t('typo.preset.' + v) }; }), cur, function (v) { if (v !== 'custom') RD.applyPreset(v); }, 'pre');
    return el('div.rd-typo', { 'data-k': 'typo', 'data-supported': disabled ? 'false' : 'true' }, el('h3.rd-ph', t('typo.title')), preset,
      grp('typo.lines', RD.LH.map(function (v, i) { return { v: v, label: t('typo.lines.' + ['tight', 'normal', 'relaxed'][i]) }; }), ST.lh, function (v) { RD.setSetting('lh', v); }, 'lh'),
      grp('typo.measure', [{ v: 's', label: t('typo.measure.narrow') }, { v: 'm', label: t('typo.measure.medium') }, { v: 'l', label: t('typo.measure.wide') }], ST.measure || 'm', function (v) { RD.setSetting('measure', v); }, 'ms'),
      grp('rd.font', [{ v: 'book', label: t('rd.font.book') }, { v: 'serif', label: t('rd.font.serif') }, { v: 'sans', label: t('rd.font.sans') }], ST.font, function (v) { RD.setSetting('font', v); }, 'ft'),
      ST.font === 'book' ? el('p.rd-hint', { 'data-k': 'font-hint' }, t(disabled ? 'typo.font.book.fixed' : 'typo.font.book.d')) : null,
      grp('rd.margin', [{ v: 's', label: t('rd.margin.s') }, { v: 'm', label: t('rd.margin.m') }, { v: 'l', label: t('rd.margin.l') }], ST.margin, function (v) { RD.setSetting('margin', v); }, 'mg'),
      el('p.rd-hint', { 'data-k': 'typo-hint' }, t(disabled ? 'typo.unsupported' : 'typo.hint')));
  }
  /* PDF edge trim: Off / Auto / Manual; manual has four edge sliders (top, bottom, left, right; at most 40%). Does not touch the file,
     notes and highlights stay in place. Product counterpart: the trim section of ViewPopover.tsx + useCrop.ts. */
  var CROP_EDGE_KEYS = [['t', 'rd.crop.edge.top'], ['b', 'rd.crop.edge.bottom'], ['l', 'rd.crop.edge.left'], ['r', 'rd.crop.edge.right']];
  function setCropMode(s, v) {
    var cs = s.eng.cropState(); s.cropMsg = null;
    if (v === 'auto') {
      var m = s.eng.measureCrop();
      if (m) { s.eng.setCrop('auto', m); BS.announce(t('rd.crop.hint.auto')); }
      else { s.cropMsg = 'none'; s.eng.setCrop('auto', { t: 0, r: 0, b: 0, l: 0 }); BS.announce(t('rd.crop.none')); }
      return;
    }
    s.eng.setCrop(v, cs.m);
  }
  function cropBlock(s) {
    var cs = s.eng.cropState(), g = radioSeg('rd.crop.title', null, [
      { v: 'off', label: t('rd.crop.off') }, { v: 'auto', label: t('rd.crop.auto') }, { v: 'manual', label: t('rd.crop.manual') },
    ], cs.mode, function (v) { setCropMode(s, v); }, 'crop');
    g.setAttribute('data-k', 'crop-field');
    if (cs.mode === 'manual') {
      var box = el('div.rd-crop-edges', { role: 'group', 'aria-label': t('rd.crop.edges'), 'data-k': 'crop-edges' });
      CROP_EDGE_KEYS.forEach(function (e) {
        var k = e[0], val = el('span.rd-val', t('rd.crop.percent', { pct: Math.round(cs.m[k] * 100) }));
        var inp = el('input.rd-range', { type: 'range', min: '0', max: '40', step: '1', value: String(Math.round(cs.m[k] * 100)), 'aria-label': t(e[1]), 'aria-valuetext': t('rd.crop.percent', { pct: Math.round(cs.m[k] * 100) }), 'data-k': 'crop-' + k });
        inp.addEventListener('input', function () {
          var m = s.eng.cropState().m; m[k] = +inp.value / 100; s.eng.setCrop('manual', m, { quiet: true });
          val.textContent = t('rd.crop.percent', { pct: +inp.value }); inp.setAttribute('aria-valuetext', val.textContent);
        });
        box.appendChild(el('div.rd-crop-edge', el('span.rd-crop-l', { 'aria-hidden': 'true' }, t(e[1])), inp, val));
      });
      g.appendChild(box);
    }
    g.appendChild(el('p.rd-hint', { role: 'status', 'data-k': 'crop-hint', 'data-state': cs.mode === 'auto' && s.cropMsg === 'none' ? 'none' : cs.mode }, t(cs.mode === 'auto' && s.cropMsg === 'none' ? 'rd.crop.none' : 'rd.crop.hint.' + cs.mode)));
    return g;
  }
  function lookBody() {
    var s = S(), ST = s.ST, wrap = el('div.rd-look'), reflow = s.M.kind === 'reflow', fixed = s.M.kind === 'fixed';
    /* The wheel setting lives only in the reader's View dialog; default Scroll. */
    if (!BS.wheelMode) BS.wheelMode = BS.ls('wheelMode') === 'zoom' ? 'zoom' : 'scroll';
    var themes = el('div.rd-themes', { role: 'radiogroup', 'aria-label': t('rd.rt.h') });
    /* First card: follow the app theme (default); its own color is the reading theme currently being followed */
    ['auto'].concat(BS.READING_THEMES).forEach(function (rt) {
      var sw = rt === 'auto' ? BS.rtFor(BS.theme) : rt;
      themes.appendChild(el('button.rd-theme', { type: 'button', role: 'radio', 'aria-checked': String(rt === BS.rtChoice), 'data-reading-theme': sw, 'data-k': 'rt-' + rt, onclick: function () { BS.set({ readingTheme: rt }); RD.panelRefresh('look'); } }, el('span.rd-theme-a', t('rd.theme.sample')), el('span.rd-theme-n', t(rt === 'auto' ? 'rt.auto' : 'rt.' + rt))));
    });
    if (reflow) {
      wrap.append(el('h3.rd-ph', t('rd.rt.h')), themes);
      var size = el('input.rd-range', { type: 'range', min: String(RD.STEPS[0]), max: String(RD.STEPS[RD.STEPS.length - 1]), step: '1', value: String(ST.step), 'aria-label': t('rd.size'), 'data-k': 'size' });
      size.addEventListener('input', function () { RD.setSetting('step', +size.value); size.nextSibling.textContent = t('rd.size.val', { pct: sizePct() }); });
      function sizePct() { var base = parseFloat(getComputedStyle(doc.documentElement).getPropertyValue('--bs-font-size-reading')) || 18; return Math.round((base + ST.step * 2) / base * 100); }
      wrap.append(el('div.rd-field', el('h3.rd-ph', t('rd.size')), el('div.rd-rrow', el('span.rd-aa.rd-aa-s', { 'aria-hidden': 'true' }, 'A'), size, el('span.rd-aa.rd-aa-l', { 'aria-hidden': 'true' }, 'A')), el('span.rd-val', t('rd.size.val', { pct: sizePct() }))),
        typoBlock(ST, false),
        seg('rd.align', [{ v: 'left', label: t('rd.align.left') }, { v: 'justify', label: t('rd.align.justify') }], ST.align, function (v) { RD.setSetting('align', v); }, 'al'),
        seg('rd.mode', [{ v: 'paged', label: t('rd.mode.paged') }, { v: 'scroll', label: t('rd.mode.scroll') }], ST.mode, function (v) { RD.setSetting('mode', v); BS.setParams({ mode: v }); }, 'md'),
        sw('rd.hyph', 'rd.hyph.hint', 'hyph'));
    } else {
      if (fixed) {
        wrap.append(radioSeg('rd.layout', null, [
          { v: 'continuous', label: t('rd.layout.continuous'), icon: 'pages' },
          { v: 'single', label: t('rd.layout.single'), icon: 'page1' },
          { v: 'double', label: t('rd.layout.double'), icon: 'page2' },
        ], RD.pageMode(), function (v) { RD.setPageMode(v); }, 'pg', true));
        if (RD.pageMode() === 'double' && s.root.getAttribute('data-spread') === '1') wrap.append(el('p.rd-hint', t('rd.layout.fallback')));
      }
      if (fixed) wrap.append(typoBlock(ST, true));   // disabled on a fixed page + hint (no non-working control)
      var zp = Math.round((s.eng.zoomNow ? s.eng.zoomNow() : 1) * 100);
      var zl = BS.params().get('zoomlist');
      var presets = [50, 75, 100, 125, 150, 200];
      if (presets.indexOf(zp) < 0) presets.push(zp);
      presets.sort(function (a, b) { return a - b; });
      var autoOpen = (zl === 'open' || zl === '1') && !zoomAutoOpened;
      if (autoOpen) zoomAutoOpened = true;
      /* Fit (two chips) + percent preset (a single picker): the same as the percent menu in the toolbar; it drives the same setting. */
      var fitRow = el('div.rd-zoomrow');
      [['width', 'rd.fit.width'], ['page', 'rd.fit.page']].forEach(function (x) {
        fitRow.appendChild(el('button.ns-chip', { type: 'button', 'aria-pressed': String(ST.fit === x[0]), 'data-k': 'zm-' + x[0], onclick: function () { s.eng.setZoom(x[0]); } }, t(x[1])));
      });
      /* Zoom is a single control: fit modes + [-][value/preset][+] steps (zoomout/zoomin sprites). */
      var stepRow = el('div.rd-zstep',
        el('button.ns-chip.rd-zbtn', { type: 'button', 'data-k': 'zm-out', 'aria-label': t('rd.zoom.out'), title: t('rd.zoom.out'), onclick: function () { RD.zoomStep(-1); } }, RD.ico('zoomout')),
        themedSelect({
          k: 'zm-preset', labelKey: 'rd.zpreset', label: t('rd.zoom.val', { pct: zp }), value: String(zp),
          options: presets.map(function (p) { return { v: String(p), label: t('rd.zoom.val', { pct: p }) }; }),
          disabled: zl === 'disabled', autoOpen: autoOpen,
          onChange: function (v) { s.eng.setZoom('custom', +v / 100); },
        }),
        el('button.ns-chip.rd-zbtn', { type: 'button', 'data-k': 'zm-in', 'aria-label': t('rd.zoom.in'), title: t('rd.zoom.in'), onclick: function () { RD.zoomStep(1); } }, RD.ico('zoomin')));
      wrap.append(el('div.rd-field', { 'data-k': 'zm-field' }, el('h3.rd-ph', t('rd.zoom')), fitRow, stepRow));
      if (fixed && s.eng.cropState && s.eng.cropState().supported) wrap.append(cropBlock(s));   // PDF edge trim; not in a comic
      wrap.append(el('h3.rd-ph', t('rd.rt.h')), themes);
    }
    /* The meaning of the plain wheel (scroll / zoom); Ctrl+wheel zooms in both settings. */
    wrap.append(radioSeg('rd.wheel.title', 'rd.wheel.hint', [
      { v: 'scroll', label: t('rd.wheel.scroll') },
      { v: 'zoom', label: t('rd.wheel.zoom') },
    ], BS.wheelMode, function (v) { BS.wheelMode = v; BS.ls('wheelMode', v); RD.panelRefresh('look'); }, 'wh'));
    wrap.append(el('h3.rd-ph.rd-ph2', t('rd.more.h')), sw('rd.quiet', 'rd.quiet.hint', 'quiet'));
    if (fixed) wrap.append(sw('rd.dir', 'rd.dir.hint', 'rtl'));
    wrap.append(sw('rd.strip', 'rd.strip.hint', 'strip', function () { RD.panelRefresh('look'); }), sw('rd.keys', 'rd.keys.hint', 'keys'), sw('rd.warm', 'rd.warm.hint', 'warm'));
    /* Theme for this book: if per-book remembering is on, the book's own reading theme; a button to return to the app default */
    if (BS.bookTheme && BS.bookScope) wrap.append(BS.bookTheme.panelNode(s.M.book.id, function () { RD.resetBookDefaults(); }));
    /* Scrolling is INSIDE the paper: the stitch ring and the inner padding stay fixed; the last section does not cross the stitch's inner limit
       (same contract as the product ViewPopover `.bs-rd-lookscroll`). */
    var scroll = el('div.rd-lookscroll');
    while (wrap.firstChild) scroll.appendChild(wrap.firstChild);
    wrap.appendChild(scroll);
    return wrap;
  }
  RD.openLook = function (anchor) {
    var s = S(); if (!s) return; anchor = anchor || s.btn.look;
    if (s.lookPop) { s.lookPop.close(); return; }
    var box = lookBody(), pop;
    pop = ui.popover({ anchor: anchor, content: box, placement: 'bottom-end', label: t('rd.look'), onClose: function () {
      s.lookPop = null; s.lookBox = null; if (s.btn && s.btn.look) s.btn.look.setAttribute('aria-pressed', 'false'); if (RD.S === s && RD.wake) RD.wake();
    } });
    s.lookPop = pop; s.lookBox = box; pop.el.classList.add('rd-lookpop'); anchor.setAttribute('aria-pressed', 'true'); pop.place();
    var sc = pop.el.querySelector('.rd-lookscroll'); if (sc) sc.scrollTop = 0;
    return pop;
  };
  function refreshLook() {
    var s = S(); if (!s || !s.lookPop || !s.lookBox) return;
    var a = doc.activeElement, k = a && a.getAttribute && a.getAttribute('data-k'), inside = s.lookBox.contains(a);
    var oldSc = s.lookPop.el.querySelector('.rd-lookscroll'), top = oldSc ? oldSc.scrollTop : 0;
    var nb = lookBody();
    s.lookBox.replaceWith(nb); s.lookBox = nb;
    var newSc = s.lookPop.el.querySelector('.rd-lookscroll'); if (newSc) newSc.scrollTop = top;
    s.lookPop.place();
    if (inside && k) { var n = nb.querySelector('[data-k="' + k + '"]'); if (n) n.focus(); }
  }

  /* ---------------------------------------------------------------- shortcut help ("?" and the More menu): grouped, keys as separate chips */
  var KEYS = [
    ['rd.kg.read', [['rd.k.page', 'rd.k.page.v'], ['rd.k.edge', 'rd.k.edge.v'], ['rd.k.hist', 'rd.k.hist.v'], ['rd.k.toc', 'rd.k.toc.v'], ['rd.k.search', 'rd.k.search.v'], ['rd.k.bm', 'rd.k.bm.v']]],
    ['rd.kg.zoom', [['rd.k.zoom', 'rd.k.zoom.v'], ['rd.k.fitw', 'rd.k.fitw.v'], ['rd.k.fitp', 'rd.k.fitp.v'], ['rd.k.wheel', 'rd.k.wheel.v'], ['rd.k.layout', 'rd.k.layout.v']]],
    ['rd.kg.mark', [['rd.k.sel', 'rd.k.sel.v'], ['rd.k.hl', 'rd.k.hl.v'], ['rd.k.notesel', 'rd.k.notesel.v'], ['rd.k.note', 'rd.k.note.v'], ['rd.k.region', 'rd.k.region.v']]],
    ['rd.kg.win', [['rd.k.full', 'rd.k.full.v'], ['rd.k.esc', 'rd.k.esc.v'], ['rd.k.help', 'rd.k.help.v']]],
  ];
  RD.helpDialog = function () {
    var groups = el('div.rd-keygroups');
    KEYS.forEach(function (g) {
      var dl = el('dl.rd-keys');
      g[1].forEach(function (r) { dl.append(el('dt', t(r[0])), el('dd', t(r[1]).split(' · ').map(function (k) { return el('kbd', k); }))); });
      groups.append(el('section.rd-kg', el('h3.rd-ph', BS.isSmithy() ? t(g[0]).toLocaleUpperCase(BS.lang) : t(g[0])), dl));
    });
    /* WCAG 2.1.4: the single-key shortcuts toggle sits here too (the same setting as in the View dialog). */
    var swKeys = sw('rd.keys', 'rd.keys.hint', 'keys', function () { swKeys.setAttribute('aria-checked', String(!!S().ST.keys)); });
    var d = ui.dialog({ title: t('rd.help'), body: [el('p.rd-hint', t('rd.k.quiet')), swKeys, groups, el('p.rd-hint', t('rd.k.wcag'))], actions: [{ label: t('rd.done'), primary: true }] });
    d.classList.add('rd-helpdlg');
  };

  /* ---------------------------------------------------------------- binding */
  RD.wire = function () {
    var s = S(); buildSel(); var raf = 0;
    RD.on(doc, 'selectionchange', function () { cancelAnimationFrame(raf); raf = requestAnimationFrame(checkSel); });
    RD.on(s.view, 'click', function (e) { var m = e.target.closest && e.target.closest('mark[data-hl]'), sel = window.getSelection(); if (m && (!sel || sel.isCollapsed)) { e.preventDefault(); RD.openHlEditor(m.getAttribute('data-hl'), m); } });
    RD.on(s.view, 'mouseover', function (e) { var m = e.target.closest && e.target.closest('mark[data-note]'); if (m && m.getAttribute('data-note')) { var h = BS.data.highlights.filter(function (x) { return x.id === m.getAttribute('data-hl'); })[0]; if (h && h.note) ui.tipLater(m, function () { return el('span', h.note); }, 'below'); } });
    RD.on(s.view, 'mouseout', function (e) { if (e.target.closest && e.target.closest('mark[data-note]')) ui.hideTip(); });
    RD.on(s.view, 'keydown', function (e) { if ((e.key === 'Enter') && e.target.classList && e.target.classList.contains('rd-region')) RD.openHlEditor(e.target.getAttribute('data-hl'), e.target); });
    RD.on(doc, 'pointerdown', function (e) { if (s.selShown && !s.selBar.contains(e.target) && !s.view.contains(e.target)) RD.hideSel(); });
  };
})();
