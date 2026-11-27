/* views/reader-return.js — Reader: Return. (a) The "You were here" receipt: a small one-line note on open that fades by itself
   (after a gap of >= 3 days or when a note was left; only once); it does not affect the quiet-reading bar, does not swallow clicks
   (only the Close button is clickable), role="status" polite, closes with Esc/Close, no animation under reduced-motion.
   (b) "Leave a note for later": the "..." menu and Ctrl+K; a single line, optional, nothing is asked on close.
   Product counterpart: src/screens/reader/ResumeSlip.tsx, ResumeNoteDialog.tsx. Prototype data: local record (bs.rd.next.<book>). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, RD = BS.rd, doc = document;
  var SLIP_MS = 5000, GAP_DAYS = 3;
  function S() { return RD.S; }
  function nextKey(id) { return 'rd.next.' + id; }
  function demoNext(book) { var d = BS.data.resumeDemo && BS.data.resumeDemo[book.id]; return d && d.next ? d.next : null; }
  RD.nextNote = function (book) {
    var own = BS.ls(nextKey(book.id)), p = new URLSearchParams(location.search);
    if (own) return own;
    return p.get('next') === '1' ? demoNext(book) : null;
  };
  function gapDays(book) { return book.lastOpened ? Math.round((new Date(BS.data.today) - new Date(book.lastOpened)) / 864e5) : 0; }

  /* The receipt text: note for later > last note > none (heading only). */
  function slipText(book) {
    var next = RD.nextNote(book);
    if (next) return next;
    var hls = BS.data.highlightsOf(book.id).filter(function (h) { return h.note; }).sort(function (x, y) { return y.date.localeCompare(x.date); });
    return hls[0] ? hls[0].note : '';
  }

  RD.returnSlip = function (resumed) {
    var s = S(); if (!s || !s.root || !resumed) return;
    var book = s.M.book, p = new URLSearchParams(location.search), forced = p.get('slip') === '1';
    if (!forced && gapDays(book) < GAP_DAYS && !RD.nextNote(book)) return;
    var text = slipText(book), gone = false, timer = 0;
    var close = el('button.rd-slip-x', { type: 'button', 'aria-label': t('resume.slip.close') }, RD.ico('x'));
    var box = el('div.rd-slip.ns-plate', { role: 'status', 'aria-live': 'polite', 'data-bs-resume-slip': '' },
      el('span.rd-slip-h', t('resume.slip.h')), text ? el('span.rd-slip-t', '“' + text + '”') : null, close);
    function dismiss() { if (gone) return; gone = true; clearTimeout(timer); doc.removeEventListener('keydown', onKey, true); box.remove(); }
    function onKey(e) { if (e.key === 'Escape') dismiss(); }
    close.addEventListener('click', dismiss);
    doc.addEventListener('keydown', onKey, true);
    s.root.appendChild(box);
    timer = setTimeout(dismiss, SLIP_MS);
    s.off.push([box, 'remove', dismiss]);
  };

  RD.leaveNote = function (opener) {
    var s = S(); if (!s || !s.ready) return;
    var book = s.M.book, current = BS.ls(nextKey(book.id)) || '';
    var field = el('input.rd-next-in', { type: 'text', maxlength: '200', 'aria-label': t('resume.leave.label'), placeholder: t('resume.leave.ph'), 'data-bs-next-note': '' });
    field.value = current;
    var body = el('div.rd-next', el('label.rd-next-l', t('resume.leave.label'), field), el('p.rd-next-h', t('resume.leave.hint')));
    var actions = [{ label: t('resume.leave.cancel') }];
    if (current) actions.push({ label: t('resume.leave.clear'), onClick: function () { BS.ls(nextKey(book.id), ''); ui.toast(t('resume.leave.cleared')); } });
    actions.push({ label: t('resume.leave.save'), primary: true, onClick: function () {
      var v = field.value.trim();
      BS.ls(nextKey(book.id), v); ui.toast(t(v ? 'resume.leave.saved' : 'resume.leave.cleared'));
    } });
    var d = ui.dialog({ title: t('resume.leave.title'), body: body, actions: actions });
    field.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); var v = field.value.trim(); BS.ls(nextKey(book.id), v); d.close(); ui.toast(t(v ? 'resume.leave.saved' : 'resume.leave.cleared')); } });
    field.focus();
    if (opener) d.addEventListener('close', function () { if (doc.contains(opener)) opener.focus(); });
  };

  /* Command palette (Ctrl+K): palette.js loads after this file, so it is registered when the reader opens (idempotent). */
  RD.returnInit = function () {
    if (!BS.commands) return;
    BS.commands.register({ id: 'read.leave-note', group: 'reading', title: 'resume.leave', kw: 'resume.leave.kw',
      when: function () { var X = RD.S; return !!(X && X.ready); }, run: function () { RD.leaveNote(null); } });
  };
})();
