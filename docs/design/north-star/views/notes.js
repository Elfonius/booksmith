/* views/notes.js — Notes and highlights, a SINGLE screen (?view=notes; kind filter type=all|hl|note; the old ?view=highlights redirects here) and shared parts (BS.nx: icons, card helpers, undo notification, clipboard).
   Features: All / By book -> section / By meaning views; filters for meaning, book, tag, "notes only", anchor state, date range;
   Turkish-folded search (BS.fold: quote, note, book, section, tag); sorting; card actions (jump to source, copy as quote, edit, change meaning, delete + undo, relink);
   multi-select + bulk export; quote of the day, daily review and a random note (shown as a preview); orphaned/to-verify anchors; empty/loading/no-result states; keyboard.
   State in the URL: grp, mean, bk, tag, notes, attn, range, from, to, q, sort, state, stress. Data: BS.notesStore (views/content.notes.js). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, ND = BS.notesData, ST = BS.notesStore, NX = BS.nx = {};
  var COLORS = ND.COLORS, MEAN = ND.MEANING, SVGNS = 'http://www.w3.org/2000/svg';

  /* ================================================================ SHARED: icons */
  /* Smithy: 7x7 pixel bitmap (integer pixels, crispEdges). Minimal: line icon. A missing name -> shell icon (BS.icon). */
  var BITMAP = {
    star: ['...x...', '..xxx..', 'xxxxxxx', '.xxxxx.', '..xxx..', '.xx.xx.', '.x...x.'],
    bulb: ['..xxx..', '.xxxxx.', '.xxxxx.', '..xxx..', '..x.x..', '..xxx..', '...x...'],
    def: ['.......', 'xxxxxxx', '.......', '.......', 'xxxxxxx', '.......', '.......'],
    ask: ['..xxx..', '.xx.xx.', '....xx.', '...xx..', '...x...', '.......', '...x...'],
    quote: ['.xx.xx.', 'xxx.xxx', 'xxx.xxx', '.xx.xx.', '..x..x.', '.x..x..', '.......'],
    download: ['...x...', '...x...', '...x...', 'xxxxxxx'.replace(/x/g, 'x'), '.xxxxx.', '..xxx..', 'xxxxxxx'],
    copy: ['..xxxx.', '..x..x.', 'xxxx.x.', 'x..x.x.', 'x..xxx.', 'x..x...', 'xxxx...'],
    edit: ['.....xx', '....xxx', '...xxx.', '..xxx..', '.xxx...', '.xx....', 'xx.....'],
    trash: ['..xxx..', 'xxxxxxx', '.x.x.x.', '.x.x.x.', '.x.x.x.', '.xxxxx.', '.......'],
    jump: ['....x..', '.....x.', 'xxxxxxx', '.....x.', '....x..', '.......', '.......'],
    note: ['.......', 'xxxxxxx', '.......', 'xxxxxxx', '.......', 'xxxxx..', '.......'],
    ribbon: ['.xxxxx.', '.xxxxx.', '.xxxxx.', '.xxxxx.', '.xx.xx.', '.x...x.', '.......'],
    spark: ['...x...', '...x...', '.xxxxx.', 'xxxxxxx', '.xxxxx.', '...x...', '...x...'],
    shuffle: ['xx...xx', '..x.x..', '...x...', '..x.x..', 'xx...xx', '.......', '.......'],
    image: ['xxxxxxx', 'x.....x', 'x.x...x', 'x..x.xx', 'x.xxxxx', 'x.....x', 'xxxxxxx']
  };
  var LINE = {
    star: 'M12 3.5l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6-4.5-4.2 6.1-.7z',
    bulb: 'M9 18h6M10 21h4M12 3.5a5.5 5.5 0 0 0-3.2 10c.8.7 1.2 1.5 1.2 2.5h4c0-1 .4-1.8 1.2-2.5A5.5 5.5 0 0 0 12 3.5z',
    def: 'M5 9h14M5 15h14',
    ask: 'M9.2 9a3 3 0 1 1 4.2 2.7c-.9.5-1.4 1-1.4 2.3M12 17.6h.01',
    download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 19.5h14',
    copy: 'M9 9h10v10H9zM5 15V5h10',
    edit: 'M5 19l1-4L16.5 4.5l3 3L9 18zM14.5 6.5l3 3',
    trash: 'M5 7h14M9 7V4.5h6V7M7 7l1 12.5h8L17 7M10 11v5M14 11v5',
    jump: 'M7 17L17 7M9 7h8v8',
    shuffle: 'M4 7h3.5c4 0 5 10 9 10H20M4 17h3.5c1.5 0 2.5-1.5 3.5-3M20 7h-3.5c-1.5 0-2.7 1.4-3.5 3M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5',
    image: 'M4.5 5.5h15v13h-15zM4.5 15.5l4-4 3.5 3.5 2.5-2.5 5 5'
  };
  function svgEl(name, attrs) { var n = doc.createElementNS(SVGNS, name); Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; }
  function bitmap(name) {
    var rows = BITMAP[name], w = rows[0].length, h = rows.length, svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + h, 'class': 'nx-bm', 'aria-hidden': 'true', focusable: 'false', 'shape-rendering': 'crispEdges' });
    rows.forEach(function (r, y) { var x = 0; while (x < w) { if (r.charAt(x) === 'x') { var s = x; while (x < w && r.charAt(x) === 'x') x++; svg.appendChild(svgEl('rect', { x: s, y: y, width: x - s, height: 1 })); } else x++; } });
    return svg;
  }
  NX.icon = function (name) {
    if (BS.isSmithy() && BITMAP[name]) return bitmap(name);
    if (LINE[name]) { var s = svgEl('svg', { viewBox: '0 0 24 24', 'class': 'ns-svg', 'aria-hidden': 'true', focusable: 'false' }); s.appendChild(svgEl('path', { d: LINE[name] })); return s; }
    return BS.icon(name === 'ribbon' ? 'bookmarks' : name === 'note' ? 'notes' : name === 'quote' ? 'quote' : name);
  };
  var MICON = { important: 'star', idea: 'bulb', definition: 'def', question: 'ask', quote: 'quote' };
  /* Meaning tile: solid color + shape (color alone carries no meaning; the label is written next to it) */
  NX.tile = function (color) { return el('span.nx-tile', { 'data-c': color, 'aria-hidden': 'true' }, NX.icon(MICON[MEAN[color]])); };
  NX.meanLabel = function (color) { return t('nt.m.' + MEAN[color]); };
  NX.lab = function (s) { return BS.isSmithy() ? s.toLocaleUpperCase(BS.lang) : s; };      // correct dotted/dotless I: upper-casing on the app side
  NX.langOf = function (s) { return /[çğıöşüÇĞİÖŞÜ]/.test(s) ? 'tr' : 'en'; };            // the quote is in the book's language (not the UI language)
  NX.book = function (id) { return BS.data.book(id); };
  NX.readerUrl = function (a) { return BS.url('reader', { book: a.book, hl: a.id }); };
  NX.sourceText = function (a) { var b = NX.book(a.book); return t('nt.src', { book: b ? b.title : '', where: a.chapter ? a.chapter + ' · ' : '', page: String(a.page) }); };

  /* Copy as quote: "..." — Author, Book, p. 42 */
  NX.quoteText = function (a) {
    var b = NX.book(a.book) || { title: '', author: '' }, body = a.quote || a.note;
    return t('nt.copy.format', { quote: body, author: b.author, title: b.title, page: String(a.page) });
  };
  NX.copyText = function (text) {
    function fallback() {
      try { var ta = el('textarea', { 'aria-hidden': 'true', readonly: '', tabindex: '-1', style: { position: 'fixed', opacity: '0', left: '0', top: '0' } }); ta.value = text; doc.body.appendChild(ta); ta.select(); var ok = doc.execCommand('copy'); ta.remove(); return ok; } catch (e) { return false; }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallback(); });
    return Promise.resolve(fallback());
  };

  /* Undoable notification (10 s, Ctrl+Z): a single instance; the view wires Ctrl+Z with NX.undoLast */
  var undoState = null;
  NX.undoLast = function () { if (undoState) { var u = undoState; u.run(); return true; } return false; };
  NX.undoToast = function (ctx, text, onUndo) {
    if (undoState) undoState.dismiss();
    var box = el('div.ns-toast.ns-panel.nx-toast', { role: 'status' }), timer = 0, st;
    function dismiss() { clearTimeout(timer); box.remove(); if (undoState === st) undoState = null; }
    function run() { dismiss(); onUndo(); }
    box.append(el('span.nx-toast-t', text), el('button.ns-btn.ns-btn-quiet.nx-toast-b', { type: 'button', onclick: run }, t('nt.undo')));
    ctx.shell.layer.appendChild(box); st = undoState = { run: run, dismiss: dismiss };
    BS.announce(text + ' ' + t('nt.undo.hint')); timer = setTimeout(dismiss, 10000);
    return st;
  };
  NX.hideUndo = function () { if (undoState) undoState.dismiss(); };

  /* Anchor badge: absent if ok; repaired / check / orphaned stay visible (a note is never deleted or silently moved) */
  NX.anchorBadge = function (a) {
    if (!a.anchor || a.anchor === 'ok') return null;
    return el('span.nx-anchor', { 'data-s': a.anchor, title: t('nt.anchor.' + a.anchor + '.tip') }, NX.icon(a.anchor === 'repaired' ? 'check' : 'warn'), el('span', t('nt.anchor.' + a.anchor)));
  };
  /* Relink (orphaned / to verify): no silent move; the user picks the new position in the reader */
  NX.reattachDialog = function (a) {
    var b = NX.book(a.book), orphan = a.anchor === 'orphaned';
    return ui.dialog({ title: t('nt.reattach.title'), body: [
      el('div.ns-warnrow', BS.icon('warn'), el('p', orphan ? t('nt.reattach.orphan') : t('nt.reattach.check'))),
      el('p', el('b', b ? b.title : ''), ' · ', a.chapter + ' · ' + t('nt.page', { page: String(a.page) })),
      a.quote ? el('blockquote.nx-dq', { lang: NX.langOf(a.quote) }, a.quote) : null,
      el('p', t('nt.reattach.how')), el('p.nx-dq-safe', t('nt.reattach.safe'))],
    actions: [{ label: t('ui.cancel') }, { label: t('nt.reattach.go'), primary: true, onClick: function () { BS.go('reader', { book: a.book, hl: a.id, reattach: '1' }); } }] });
  };

  /* Search highlight: maps the ranges matched in the folded text onto the ORIGINAL text (BS.fold is a length-preserving character mapping) */
  function foldMap(text) {
    var fl = '', map = [], i, j, f, ch;
    for (i = 0; i < text.length; i++) { ch = text.charAt(i); f = /\s/.test(ch) ? ' ' : BS.fold(ch); for (j = 0; j < f.length; j++) { fl += f.charAt(j); map.push(i); } }
    return { fl: fl, map: map };
  }
  NX.markNodes = function (text, tokens) {
    if (!tokens || !tokens.length || !text) return [text];
    var fm = foldMap(text), ranges = [], out = [], pos = 0;
    tokens.forEach(function (tk) { var i = 0; while (tk && (i = fm.fl.indexOf(tk, i)) >= 0) { ranges.push([fm.map[i], fm.map[i + tk.length - 1] + 1]); i += tk.length; } });
    if (!ranges.length) return [text];
    ranges.sort(function (a, b) { return a[0] - b[0]; });
    ranges.forEach(function (r) { if (r[1] <= pos) return; var s = Math.max(r[0], pos); if (s > pos) out.push(text.slice(pos, s)); out.push(el('mark.nx-mark', text.slice(s, r[1]))); pos = r[1]; });
    if (pos < text.length) out.push(text.slice(pos));
    return out;
  };

  /* ================================================================ NOTEBOOK */
  var TYPES = ['all', 'hl', 'note'], GRPS = ['all', 'book', 'meaning'], SORTS = ['new', 'old', 'pos'], RANGES = ['all', '7', '30', '90', '365'];
  var S = null, R = {}, shown = [], rows = [], cleanups = [], fillToken = 0, fillTimer = 0, flushFill = function () {}, lastRand = null;

  function pick(v, list, d) { return list.indexOf(v) >= 0 ? v : d; }
  function meanKeys() { return COLORS.map(function (c) { return MEAN[c]; }); }
  function colorOfMean(k) { for (var i = 0; i < COLORS.length; i++) if (MEAN[COLORS[i]] === k) return COLORS[i]; return null; }

  function initState(c) {
    var p = c.params;
    ST.init(Math.min(2000, parseInt(p.get('stress'), 10) || 0));
    S = {
      type: pick(p.get('type'), TYPES, 'all'), grp: pick(p.get('grp') || BS.ls('nt.grp'), GRPS, 'all'), sort: pick(p.get('sort') || BS.ls('nt.sort'), SORTS, 'new'),
      mean: (p.get('mean') || '').split(',').filter(function (k) { return meanKeys().indexOf(k) >= 0; }),
      bk: p.get('bk') || 'all', tag: p.get('tag') || '', notes: p.get('notes') === '1', attn: p.get('attn') === '1',
      range: pick(p.get('range'), RANGES, 'all'), from: p.get('from') || '', to: p.get('to') || '', q: p.get('q') || '',
      state: pick(p.get('state'), ['ready', 'loading', 'empty'], 'ready'), sel: {}, selMode: false, focus: null, collapsed: {}, edit: null
    };
  }
  function persist() { BS.ls('nt.grp', S.grp); BS.ls('nt.sort', S.sort); }
  function urlState() {
    BS.setParams({ type: S.type === 'all' ? null : S.type, grp: S.grp === 'all' ? null : S.grp, sort: S.sort === 'new' ? null : S.sort, mean: S.mean.join(',') || null, bk: S.bk === 'all' ? null : S.bk, tag: S.tag || null,
      notes: S.notes ? '1' : null, attn: S.attn ? '1' : null, range: S.range === 'all' ? null : S.range, from: S.from || null, to: S.to || null, q: S.q || null });
  }
  function items() { return S.state === 'empty' ? [] : ST.all(); }

  /* ---------------------------------------------------------------- filtering + sorting */
  function matches(a, tokens, skipMean) {
    if (!skipMean && S.mean.length && S.mean.indexOf(MEAN[a.color]) < 0) return false;
    if (S.type === 'hl' && a.kind === 'page_note') return false;       // Highlights: text or region marks
    if (S.type === 'note' && !a.note) return false;                     // Notes: every record that has note text (including ones attached to a highlight)
    if (S.bk !== 'all' && a.book !== S.bk) return false;
    if (S.tag && a.tags.indexOf(S.tag) < 0) return false;
    if (S.notes && !a.note) return false;
    if (S.attn && (a.anchor === 'ok')) return false;
    if (S.range !== 'all') { var lim = new Date(BS.data.today).getTime() - parseInt(S.range, 10) * 864e5; if (new Date(a.date).getTime() < lim) return false; }
    if (S.from && a.date < S.from) return false;
    if (S.to && a.date > S.to) return false;
    for (var i = 0; i < tokens.length; i++) if (a._f.indexOf(tokens[i]) < 0) return false;
    return true;
  }
  function tokensOf() { return BS.fold(S.q).split(' ').filter(Boolean); }
  function bookTitle(a) { var b = NX.book(a.book); return b ? b.title : ''; }
  function cmpPos(a, b) { return BS.cmpTr(bookTitle(a), bookTitle(b)) || a.page - b.page || a.created_at.localeCompare(b.created_at); }
  function derive() {
    var tokens = tokensOf(), list = items().filter(function (a) { return matches(a, tokens, false); });
    var by = { new: function (a, b) { return b.created_at.localeCompare(a.created_at) || cmpPos(a, b); }, old: function (a, b) { return a.created_at.localeCompare(b.created_at) || cmpPos(a, b); }, pos: cmpPos }[S.sort];
    return list.sort(by);
  }
  function facetCounts() {
    var tokens = tokensOf(), out = {}; COLORS.forEach(function (c) { out[c] = 0; });
    items().forEach(function (a) { if (matches(a, tokens, true)) out[a.color]++; });
    return out;
  }
  function filterCount() { return (S.bk !== 'all' ? 1 : 0) + (S.tag ? 1 : 0) + (S.notes ? 1 : 0) + (S.attn ? 1 : 0) + (S.range !== 'all' ? 1 : 0) + (S.from || S.to ? 1 : 0); }
  function anyFilter() { return filterCount() > 0 || S.mean.length > 0 || !!S.q || S.type !== 'all'; }

  /* ---------------------------------------------------------------- row plan (All / By book -> section / By meaning) */
  function planRows() {
    rows = [];
    if (S.grp === 'all') { shown.forEach(function (a) { rows.push({ k: 'card', a: a }); }); return; }
    var groups = [], map = {};
    if (S.grp === 'book') {
      shown.forEach(function (a) { var g = map[a.book]; if (!g) { g = map[a.book] = { key: 'b:' + a.book, book: NX.book(a.book), list: [], last: '' }; groups.push(g); } g.list.push(a); if (a.created_at > g.last) g.last = a.created_at; });
      groups.sort(function (x, y) { return S.sort === 'new' ? y.last.localeCompare(x.last) : S.sort === 'old' ? x.last.localeCompare(y.last) : BS.cmpTr(x.book.title, y.book.title); });
      groups.forEach(function (g) {
        rows.push({ k: 'bh', g: g });
        if (S.collapsed[g.key]) return;
        var ch = {}, order = [];
        g.list.forEach(function (a) { var key = a.chapter || ('p' + a.page); if (!ch[key]) { ch[key] = { title: a.chapter, min: a.page, list: [] }; order.push(key); } ch[key].list.push(a); if (a.page < ch[key].min) ch[key].min = a.page; });
        order.sort(function (x, y) { return ch[x].min - ch[y].min; });
        order.forEach(function (key) { rows.push({ k: 'ch', c: ch[key] }); ch[key].list.sort(function (a, b) { return a.page - b.page || a.created_at.localeCompare(b.created_at); }).forEach(function (a) { rows.push({ k: 'card', a: a }); }); });
      });
      return;
    }
    COLORS.forEach(function (c) { map[c] = { key: 'm:' + c, color: c, list: [] }; });
    shown.forEach(function (a) { map[a.color].list.push(a); });
    COLORS.forEach(function (c) { var g = map[c]; if (!g.list.length) return; rows.push({ k: 'mh', g: g }); if (!S.collapsed[g.key]) g.list.forEach(function (a) { rows.push({ k: 'card', a: a }); }); });
  }

  /* ---------------------------------------------------------------- card */
  function cardLabel(a) {
    var parts = [NX.meanLabel(a.color)]; if (a.quote) parts.push(a.quote); if (a.note) parts.push(t('nt.note.label') + ': ' + a.note);
    parts.push(NX.sourceText(a)); if (a.anchor !== 'ok') parts.push(t('nt.anchor.' + a.anchor));
    return parts.join('. ');
  }
  function check(a) {
    var b = el('button.nx-check', { type: 'button', role: 'checkbox', 'aria-checked': S.sel[a.id] ? 'true' : 'false', tabindex: '-1', 'aria-label': t('nt.select.one') }, NX.icon('check'));
    return b;
  }
  function actBtn(cls, icon, label, extra) { return el('button.nx-act.' + cls, Object.assign({ type: 'button', tabindex: '-1', 'aria-label': label, title: label }, extra || {}), NX.icon(icon)); }
  function regionEl(a) {
    var b = NX.book(a.book), r = a.region || { x: 0.1, y: 0.2, w: 0.5, h: 0.3 };
    var box = el('span.nx-region-box', { style: { '--rx': r.x, '--ry': r.y, '--rw': r.w, '--rh': r.h } });
    return el('div.nx-region', { role: 'img', 'aria-label': t('nt.region.alt', { page: String(a.page) }) }, el('span.nx-region-pg', { style: { backgroundImage: BS.data.coverUrl(b) } }, box), el('span.nx-region-t', t('nt.region', { page: String(a.page) })));
  }
  function cardEl(a) {
    var tokens = R.tokens || [], b = NX.book(a.book), sel = !!S.sel[a.id];
    var card = el('article.nx-card.ns-plate', { role: 'listitem', tabindex: '-1', 'data-id': a.id, 'data-c': a.color, 'data-kind': a.kind, 'data-anchor': a.anchor, 'data-sel': sel ? '1' : null, 'aria-label': cardLabel(a) });
    var head = el('div.nx-head', check(a), el('span.nx-mean', NX.tile(a.color), el('span.nx-mean-t', NX.meanLabel(a.color))), NX.anchorBadge(a), el('span.nx-date', BS.fmt.date(a.date)));
    var body = el('div.nx-body');
    if (a.kind === 'region') body.appendChild(regionEl(a));
    if (a.quote) body.appendChild(el('blockquote.nx-quote', { lang: NX.langOf(a.quote) }, NX.markNodes(a.quote, tokens)));
    if (a.note) body.appendChild(el('p.nx-note', { lang: NX.langOf(a.note) }, NX.icon('note'), el('span.nx-note-t', NX.markNodes(a.note, tokens))));
    var meta = el('div.nx-meta', el('a.nx-src', { href: NX.readerUrl(a), tabindex: '-1', title: t('nt.jump') }, NX.markNodes(NX.sourceText(a), tokens)));
    a.tags.forEach(function (tg) { meta.appendChild(el('button.nx-tag', { type: 'button', tabindex: '-1', 'data-tag': tg, title: t('nt.tag.filter', { tag: tg }) }, '#' + tg)); });
    var acts = el('div.nx-actions', el('a.nx-act.nx-a-jump', { href: NX.readerUrl(a), tabindex: '-1', 'aria-label': t('nt.jump'), title: t('nt.jump') }, NX.icon('jump')),
      actBtn('nx-a-copy', 'copy', t('nt.copy'), { 'data-do': 'copy' }), actBtn('nx-a-edit', 'edit', t('nt.edit'), { 'data-do': 'edit' }),
      actBtn('nx-a-more', 'more', t('nt.more'), { 'data-do': 'more', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }));
    card.append(el('span.nx-bar', { 'aria-hidden': 'true' }), head, body, meta, acts);
    if (a.anchor === 'orphaned' || a.anchor === 'check') {
      card.appendChild(el('div.nx-warn', el('span.nx-warn-t', t('nt.anchor.' + a.anchor + '.note')), el('button.nx-link', { type: 'button', tabindex: '-1', 'data-do': 'reattach' }, t('nt.reattach'))));
    }
    return card;
  }
  function groupHead(r) {
    var g = r.g, collapsed = !!S.collapsed[g.key], isBook = r.k === 'bh', n = g.list.length;
    var label = isBook ? g.book.title : NX.meanLabel(g.color);
    var toggle = el('button.nx-gh-toggle', { type: 'button', tabindex: '-1', 'data-rove': '1', 'data-key': g.key, 'aria-expanded': collapsed ? 'false' : 'true', 'aria-label': t('nt.group.aria', { name: label, count: n }) },
      el('span.nx-chev', { 'aria-hidden': 'true' }, BS.icon('chevron-down')),
      isBook ? el('span.nx-gh-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(g.book) } }) : NX.tile(g.color),
      el('span.nx-gh-t', label), isBook ? el('span.nx-gh-a', g.book.author) : null, el('span.nx-gh-n', t('nt.count.n', { count: n })));
    var h = el('div.nx-gh', { 'data-k': r.k, 'data-c': isBook ? null : g.color }, toggle);
    if (isBook) h.appendChild(el('a.nx-gh-open', { href: BS.url('reader', { book: g.book.id }), tabindex: '-1' }, t('nt.open.book'), BS.icon('arrow-right')));
    return h;
  }
  function rowEl(r) {
    if (r.k === 'card') return cardEl(r.a);
    if (r.k === 'ch') return el('h4.nx-ch', { role: 'presentation' }, r.c.title || t('nt.page', { page: String(r.c.min) }), el('span.nx-ch-p', t('nt.page', { page: String(r.c.min) })));
    return groupHead(r);
  }

  /* ---------------------------------------------------------------- list drawing (first screen immediately, the rest piece by piece in idle time) */
  function renderList(keepScroll) {
    var box = R.list, top = keepScroll && R.scroll ? R.scroll.scrollTop : 0, token = ++fillToken; clearTimeout(fillTimer);
    box.textContent = ''; box.removeAttribute('aria-busy'); R.tokens = tokensOf();
    R.nt.setAttribute('data-grp', S.grp); R.nt.setAttribute('data-state', S.state);
    if (S.state === 'loading') return renderSkeleton();
    if (!shown.length) return renderEmpty();
    planRows();
    var i = 0, total = rows.length, first = 7, chunk = 24;
    function step(n) { var frag = doc.createDocumentFragment(); for (var c = 0; c < n && i < total; c++, i++) frag.appendChild(rowEl(rows[i])); box.appendChild(frag); }
    step(first);
    function more() { if (token !== fillToken) return; if (i >= total) { markRove(); return; } step(chunk); fillTimer = setTimeout(more, 0); }
    if (i < total) fillTimer = setTimeout(more, 0);
    flushFill = function () { if (token === fillToken && i < total) { step(total - i); } };
    markRove(); if (keepScroll) R.scroll.scrollTop = top;
  }
  function roves() { return Array.prototype.slice.call(R.list.querySelectorAll('.nx-card, .nx-gh-toggle')); }
  function setRove(node, focus) {
    roves().forEach(function (n) { n.tabIndex = -1; Array.prototype.forEach.call(n.querySelectorAll('.nx-act, .nx-check, .nx-tag, .nx-src, .nx-link'), function (b) { b.tabIndex = -1; }); });
    if (!node) return; node.tabIndex = 0;
    if (node.classList.contains('nx-card')) Array.prototype.forEach.call(node.querySelectorAll('.nx-act, .nx-check, .nx-tag, .nx-src, .nx-link'), function (b) { b.tabIndex = 0; });
    if (focus) { node.focus(); node.scrollIntoView({ block: 'nearest' }); }
    S.focus = node.getAttribute('data-id') || node.getAttribute('data-key');
  }
  function markRove() { var list = roves(), cur = null; list.forEach(function (n) { if ((n.getAttribute('data-id') || n.getAttribute('data-key')) === S.focus) cur = n; }); var n = cur || list[0]; list.forEach(function (x) { x.tabIndex = -1; }); if (n) n.tabIndex = 0; }

  function renderSkeleton() {
    R.list.setAttribute('aria-busy', 'true'); R.list.appendChild(el('p.ns-sr', { role: 'status' }, t('nt.loading')));
    for (var i = 0; i < 6; i++) R.list.appendChild(el('div.nx-card.nx-skel.ns-plate', { 'aria-hidden': 'true' }, el('span.nx-sk.ns-skel'), el('span.nx-sk.l1.ns-skel'), el('span.nx-sk.l2.ns-skel'), el('span.nx-sk.l3.ns-skel')));
  }
  function renderEmpty() {
    var none = items().length > 0, lib = !none;
    var acts = lib ? [el('a.ns-btn.ns-btn-primary', { href: BS.url('library') }, t('nt.empty.go'))]
      : [S.q ? el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { setQuery(''); R.input.focus(); } }, t('nt.none.clearq')) : null, el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: resetFilters }, t('nt.none.reset'))];
    var legend = el('ul.nx-legend', { 'aria-label': t('nt.m.label') }, COLORS.map(function (c) { return el('li', NX.tile(c), el('span', NX.meanLabel(c))); }));
    var card = el('div.nx-invite.ns-frame', { role: 'status' }, el(lib ? 'span.nx-invite-art.ns-empty-host' : 'span.nx-invite-art', { 'aria-hidden': 'true' }, lib ? el('img.ns-empty-sprite', { src: '../identity/art-v2/common/empty/empty-notes.png', alt: '' }) : null, el('span.ns-empty-icon', lib ? NX.icon('note') : BS.icon('search'))),
      el('h2', lib ? t('nt.empty.h') : (S.q ? t('nt.none.hq', { q: S.q }) : t('nt.none.h'))),
      el('p', lib ? t('nt.empty.p') : t('nt.none.p')),
      lib ? el('ol.nx-steps', el('li', t('nt.empty.s1')), el('li', t('nt.empty.s2')), el('li', t('nt.empty.s3'))) : null, lib ? legend : null,
      el('div.nx-invite-row', acts));
    R.list.appendChild(card);
  }

  /* ---------------------------------------------------------------- toolbar */
  function chip(label, pressed, onclick, extra) { return el('button.ns-chip' + (extra || ''), { type: 'button', 'aria-pressed': pressed ? 'true' : 'false', onclick: onclick }, label); }
  function setQuery(v) { S.q = v; R.input.value = v; R.clear.hidden = !v; update(true); }
  var qTimer = 0;
  function buildTopbar() {
    var title = el('div.mi-head-t', el('h1.mi-title', t('nt.title')), R.sub = el('p.mi-sub'));  /* shared page heading slab (product: shell/PageHead.tsx) */
    R.input = el('input', { type: 'search', placeholder: t('nt.search.placeholder'), 'aria-label': t('nt.search.label'), autocomplete: 'off', spellcheck: 'false', value: S.q, 'aria-controls': 'nx-list' });
    R.clear = el('button.ns-clear', { type: 'button', 'aria-label': t('nt.search.clear'), hidden: S.q ? null : '', onclick: function () { setQuery(''); R.input.focus(); } }, BS.icon('x'));
    R.input.addEventListener('input', function () { R.clear.hidden = !R.input.value; S.q = R.input.value; clearTimeout(qTimer); qTimer = setTimeout(function () { update(true); }, 60); });
    R.input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && R.input.value) { e.preventDefault(); e.stopPropagation(); setQuery(''); }
      else if (e.key === 'ArrowDown') { var f = roves()[0]; if (f) { e.preventDefault(); flushFill(); setRove(f, true); } }
    });
    var search = el('label.ns-search', { role: 'search' }, BS.themedIcon('search'), R.input, el('span.ns-kbd', { 'aria-hidden': 'true' }, '/'), R.clear);
    var exp = el('button.ns-btn.ns-btn-primary.nx-export', { type: 'button', 'aria-haspopup': 'dialog', onclick: openExport }, NX.icon('download'), el('span', t('nt.export')));
    return [title, search, exp];
  }
  function buildToolbar() {
    R.types = el('div.ns-seg.nx-types', { role: 'group', 'aria-label': t('nt.type.label') }, TYPES.map(function (k) { return chip(t('nt.type.' + k), S.type === k, function () { S.type = k; update(true, true); }); }));
    R.views = el('div.ns-seg.nx-views', { role: 'group', 'aria-label': t('nt.view.label') }, GRPS.map(function (g) { return chip(t('nt.view.' + g), S.grp === g, function () { S.grp = g; persist(); update(true, true); }); }));
    var fbtn = el('button.ns-chip.nx-menu-btn', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: function () { openFilters(fbtn); } }, t('nt.filters'), BS.icon('chevron-down'));
    var sbtn = el('button.ns-chip.nx-menu-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: function () { openSort(sbtn); } }, t('nt.sort.by', { name: t('nt.sort.' + S.sort) }), BS.icon('chevron-down'));
    var selbtn = chip(t('nt.select'), S.selMode, function () { setSelMode(!S.selMode); }, '.nx-selbtn');
    R.fbtn = fbtn; R.sbtn = sbtn; R.selbtn = selbtn; R.count = el('p.nx-count', { 'aria-hidden': 'true' });
    R.today = el('button.ns-chip.nx-today-btn', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: function () { openTodayPopover(R.today); } }, BS.icon('spark'), t('nt.today.btn'));
    R.means = el('div.nx-means', { role: 'group', 'aria-label': t('nt.m.label') }, el('span.nx-means-h', { 'aria-hidden': 'true' }, t('nt.m.label')), COLORS.map(function (c) {
      var b = el('button.ns-chip.nx-mchip', { type: 'button', 'data-c': c, 'aria-pressed': 'false', onclick: function () { toggleMean(MEAN[c]); } }, NX.tile(c), el('span.nx-mchip-t', NX.meanLabel(c)), el('span.nx-mchip-n', '0'));
      return b;
    }));
    return el('div.nx-toolbar', el('div.nx-row', el('div.nx-segs', R.types, R.views), el('div.nx-tools', R.count, R.today, fbtn, sbtn, selbtn)), R.means);
  }
  function toggleMean(k) { var i = S.mean.indexOf(k); if (i >= 0) S.mean.splice(i, 1); else S.mean.push(k); update(true); }
  function setSelMode(on) { S.selMode = on; if (!on) S.sel = {}; R.nt.setAttribute('data-sel-mode', on ? '1' : '0'); refreshSel(); renderList(true); R.selbtn.setAttribute('aria-pressed', on ? 'true' : 'false'); }

  function openSort(anchor) {
    ui.menu(anchor, [{ id: 'sort', items: SORTS.map(function (s) { return { id: s, label: t('nt.sort.' + s), checked: S.sort === s }; }) }], function (id) { S.sort = id; persist(); update(true, true); }, { label: t('nt.sort.label') });
  }
  /* Filter panel: book, tag, date range (+ custom date), "notes only", "needs attention" */
  function openFilters(anchor) {
    var all = items(), bookIds = {}, tags = {};
    all.forEach(function (a) { bookIds[a.book] = (bookIds[a.book] || 0) + 1; a.tags.forEach(function (x) { tags[x] = (tags[x] || 0) + 1; }); });
    var bks = Object.keys(bookIds).map(NX.book).filter(Boolean).sort(function (a, b) { return BS.cmpTr(a.title, b.title); });
    var tagList = Object.keys(tags).sort(BS.cmpTr);
    function sel(id, label, opts, val) { return el('label.nx-field', el('span.nx-field-l', label), el('select.nx-select', { id: id }, opts.map(function (o) { return el('option', { value: o[0], selected: o[0] === val ? '' : null }, o[1]); }))); }
    var sb = sel('nx-f-book', t('nt.f.book'), [['all', t('nt.f.all')]].concat(bks.map(function (b) { return [b.id, b.title + ' (' + bookIds[b.id] + ')']; })), S.bk);
    var st = sel('nx-f-tag', t('nt.f.tag'), [['', t('nt.f.all')]].concat(tagList.map(function (x) { return [x, '#' + x + ' (' + tags[x] + ')']; })), S.tag);
    var sr = sel('nx-f-range', t('nt.f.range'), RANGES.map(function (r) { return [r, t('nt.range.' + r)]; }), S.range);
    var df = el('input.nx-datein', { type: 'date', id: 'nx-f-from', value: S.from, 'aria-label': t('nt.f.from') }), dt = el('input.nx-datein', { type: 'date', id: 'nx-f-to', value: S.to, 'aria-label': t('nt.f.to') });
    var cn = el('input', { type: 'checkbox', id: 'nx-f-notes', checked: S.notes ? '' : null }), ca = el('input', { type: 'checkbox', id: 'nx-f-attn', checked: S.attn ? '' : null });
    var body = el('div.nx-filters', sb, st, sr, el('div.nx-field', el('span.nx-field-l', t('nt.f.custom')), el('div.nx-daterow', df, el('span', { 'aria-hidden': 'true' }, '–'), dt)),
      el('label.nx-check2', cn, el('span', t('nt.f.notes'))), el('label.nx-check2', ca, el('span', t('nt.f.attn'))),
      el('div.nx-filters-a', el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { resetFilters(); pop.close(); } }, t('nt.f.reset')), el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: function () { pop.close(); } }, t('nt.f.done'))));
    function apply() { S.bk = sb.querySelector('select').value; S.tag = st.querySelector('select').value; S.range = sr.querySelector('select').value; S.from = df.value; S.to = dt.value; S.notes = cn.checked; S.attn = ca.checked; update(true); }
    body.addEventListener('change', apply);
    var pop = ui.popover({ anchor: anchor, content: body, label: t('nt.filters'), role: 'dialog' });
  }
  function resetFilters() { S.type = 'all'; S.mean = []; S.bk = 'all'; S.tag = ''; S.notes = false; S.attn = false; S.range = 'all'; S.from = ''; S.to = ''; update(true); }

  /* ---------------------------------------------------------------- selection bar and bulk actions */
  function selIds() { return Object.keys(S.sel).filter(function (k) { return S.sel[k]; }); }
  function buildSelbar() {
    R.selbar = el('div.nx-selbar', { role: 'toolbar', 'aria-label': t('nt.sel.label'), hidden: '' },
      R.selN = el('span.nx-sel-n', { 'aria-live': 'polite' }),
      el('button.ns-btn.ns-btn-quiet', { type: 'button', onclick: selectAllShown }, t('nt.sel.all')),
      el('button.ns-btn.ns-btn-quiet', { type: 'button', onclick: function () { S.sel = {}; refreshSel(); markCards(); } }, t('nt.sel.clear')),
      el('span.nx-sel-sp'),
      el('button.ns-btn.nx-sel-b', { type: 'button', onclick: copySelected }, NX.icon('copy'), t('nt.sel.copy')),
      el('button.ns-btn.nx-sel-b', { type: 'button', onclick: exportSelected }, NX.icon('download'), t('nt.sel.export')),
      el('button.ns-btn.nx-sel-b.nx-danger', { type: 'button', onclick: deleteSelected }, NX.icon('trash'), t('nt.sel.delete')));
    return R.selbar;
  }
  function refreshSel() {
    var n = selIds().length; R.selbar.hidden = !S.selMode && !n; R.selN.textContent = t('nt.sel.n', { count: n });
  }
  function markCards() { Array.prototype.forEach.call(R.list.querySelectorAll('.nx-card'), function (c) { var on = !!S.sel[c.getAttribute('data-id')]; if (on) c.setAttribute('data-sel', '1'); else c.removeAttribute('data-sel'); var ck = c.querySelector('.nx-check'); if (ck) ck.setAttribute('aria-checked', on ? 'true' : 'false'); }); }
  function selectAllShown() { flushFill(); shown.forEach(function (a) { S.sel[a.id] = true; }); refreshSel(); markCards(); }
  var lastClicked = null;
  function toggleSel(id, range) {
    if (range && lastClicked && lastClicked !== id) {
      var ids = shown.map(function (a) { return a.id; }), i = ids.indexOf(lastClicked), j = ids.indexOf(id), lo = Math.min(i, j), hi = Math.max(i, j), on = !S.sel[id];
      for (var k = lo; k >= 0 && k <= hi; k++) S.sel[ids[k]] = on;
    } else S.sel[id] = !S.sel[id];
    lastClicked = id; if (!S.selMode && selIds().length) { S.selMode = true; R.nt.setAttribute('data-sel-mode', '1'); R.selbtn.setAttribute('aria-pressed', 'true'); }
    refreshSel(); markCards();
  }
  function selectedItems() { return selIds().map(function (id) { return ST.get(id); }).filter(Boolean); }
  function copySelected() {
    var list = selectedItems(); if (!list.length) return;
    NX.copyText(list.map(NX.quoteText).join('\n\n')).then(function (ok) { ui.toast(ok ? t('nt.copied.n', { count: list.length }) : t('nt.copy.fail')); });
  }
  function exportSelected() { openExport(); }
  function deleteSelected() {
    var ids = selIds(); if (!ids.length) return;
    ids.forEach(function (id) { ST.remove(id); }); S.sel = {}; lastClicked = null;
    NX.undoToast(R.ctx, t('nt.deleted.n', { count: ids.length }), function () { ids.forEach(function (id) { ST.restore(id); }); update(false, true); BS.announce(t('nt.restored.n', { count: ids.length })); });
    update(false, true);
  }
  function openExport() {
    if (!BS.nx.openExport) { ui.toast(t('nt.export.unavailable')); return; }
    BS.nx.openExport({ selected: selIds(), shown: shown.slice(), book: S.bk !== 'all' ? S.bk : null, ctx: R.ctx });
  }

  /* ---------------------------------------------------------------- card actions */
  function cardOf(node) { return node.closest && node.closest('.nx-card'); }
  function noteOf(card) { return ST.get(card.getAttribute('data-id')); }
  function doCopy(a) { NX.copyText(NX.quoteText(a)).then(function (ok) { ui.toast(ok ? t('nt.copied') : t('nt.copy.fail')); }); }
  function doDelete(card) {
    var a = noteOf(card), next = card.nextElementSibling && card.nextElementSibling.classList.contains('nx-card') ? card.nextElementSibling : card.previousElementSibling;
    ST.remove(a.id); delete S.sel[a.id];
    NX.undoToast(R.ctx, t('nt.deleted'), function () { ST.restore(a.id); update(false, true); BS.announce(t('nt.restored')); var c = R.list.querySelector('.nx-card[data-id="' + a.id + '"]'); if (c) setRove(c, true); });
    var focusId = next && next.getAttribute('data-id'); update(false, true);
    var tgt = focusId && R.list.querySelector('.nx-card[data-id="' + focusId + '"]'); if (tgt) setRove(tgt, true); else if (roves()[0]) setRove(roves()[0], true);
  }
  function doMeaning(a, color) { ST.update(a.id, { color: color }); var card = R.list.querySelector('.nx-card[data-id="' + a.id + '"]'); if (card) replaceCard(card, a.id); refreshFacets(); BS.announce(t('nt.meaning.set', { name: NX.meanLabel(color) })); }
  function replaceCard(card, id) { var n = cardEl(ST.get(id)), had = card.contains(doc.activeElement); card.replaceWith(n); if (had) setRove(n, true); else markRove(); return n; }

  function startEdit(card) {
    var a = noteOf(card); if (!a || card.querySelector('.nx-edit')) return;
    var ta = el('textarea.nx-ta', { rows: '3', 'aria-label': t('nt.edit.note'), placeholder: t('nt.edit.ph') }); ta.value = a.note;
    var tags = el('input.nx-input', { type: 'text', 'aria-label': t('nt.edit.tags'), placeholder: t('nt.edit.tags.ph'), value: a.tags.join(', ') });
    var color = a.color, grp = el('div.nx-radios', { role: 'radiogroup', 'aria-label': t('nt.m.label') }, COLORS.map(function (c) {
      var b = el('button.nx-radio', { type: 'button', role: 'radio', 'aria-checked': c === color ? 'true' : 'false', 'data-c': c }, NX.tile(c), el('span', NX.meanLabel(c)));
      b.addEventListener('click', function () { color = c; Array.prototype.forEach.call(grp.children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); }); });
      return b;
    }));
    function close(save) {
      if (save) ST.update(a.id, { note: ta.value.trim(), color: color, tags: tags.value.split(',').map(function (x) { return x.trim().replace(/^#/, ''); }).filter(Boolean) });
      var n = replaceCard(card, a.id); setRove(n, true); if (save) { refreshFacets(); BS.announce(t('nt.saved')); }
    }
    var form = el('div.nx-edit', { role: 'group', 'aria-label': t('nt.edit.h') },
      el('label.nx-field', el('span.nx-field-l', t('nt.edit.note')), ta), grp, el('label.nx-field', el('span.nx-field-l', t('nt.edit.tags')), tags),
      el('div.nx-edit-a', el('span.nx-hint', t('nt.edit.hint')), el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { close(false); } }, t('ui.cancel')), el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: function () { close(true); } }, t('nt.save'))));
    form.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); close(true); } });
    card.setAttribute('data-editing', '1'); card.append(form); setRove(card, false); ta.focus();
  }
  function openCardMenu(card, anchor) {
    var a = noteOf(card), warn = a.anchor === 'orphaned' || a.anchor === 'check';
    var groups = [{ radio: false, items: [{ id: 'edit', label: t('nt.edit') }, { id: 'copy', label: t('nt.copy') }, { id: 'qcard', label: t('nt.qcard') }].concat(warn ? [{ id: 'reattach', label: t('nt.reattach') }] : []) },
      { id: 'color', label: t('nt.m.label'), items: COLORS.map(function (c) { return { id: c, label: NX.meanLabel(c), checked: c === a.color }; }) },
      { radio: false, items: [{ id: 'delete', label: t('nt.delete') }] }];
    ui.menu(anchor, groups, function (id, g) {
      if (g === 'color') doMeaning(a, id);
      else if (id === 'edit') startEdit(card); else if (id === 'copy') doCopy(a); else if (id === 'delete') doDelete(card);
      else if (id === 'qcard') { if (BS.nx.openQuoteCard) BS.nx.openQuoteCard(a); } else if (id === 'reattach') NX.reattachDialog(a);
    }, { label: t('nt.more'), returnTo: card });
  }
  function onListClick(e) {
    var tg = e.target, card = cardOf(tg), gh = tg.closest && tg.closest('.nx-gh-toggle');
    if (gh) { var key = gh.getAttribute('data-key'); S.collapsed[key] = !S.collapsed[key]; S.focus = key; renderList(true); var n = R.list.querySelector('.nx-gh-toggle[data-key="' + key + '"]'); if (n) setRove(n, true); return; }
    if (!card) return;
    var doBtn = tg.closest('[data-do]'), ck = tg.closest('.nx-check'), tag = tg.closest('.nx-tag');
    if (ck || ((e.ctrlKey || e.metaKey) && !doBtn && !tg.closest('a'))) { e.preventDefault(); toggleSel(card.getAttribute('data-id'), e.shiftKey); setRove(card, false); return; }
    if (tag) { S.tag = tag.getAttribute('data-tag'); update(true); return; }
    if (doBtn) {
      var d = doBtn.getAttribute('data-do'), a = noteOf(card);
      if (d === 'copy') doCopy(a); else if (d === 'edit') startEdit(card); else if (d === 'more') openCardMenu(card, doBtn); else if (d === 'reattach') NX.reattachDialog(a);
      return;
    }
    if (!tg.closest('a, button, textarea, input, select')) setRove(card, false);
  }
  function onListKey(e) {
    var tg = e.target; if (/^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName)) return;
    var node = tg.closest && (tg.closest('.nx-card') || tg.closest('.nx-gh-toggle')); if (!node) return;
    var isCard = node.classList.contains('nx-card'), card = isCard ? node : null;
    if (isCard && tg !== node && !(e.key === 'ArrowDown' || e.key === 'ArrowUp')) { if (e.key === 'Delete') { e.preventDefault(); doDelete(card); } return; }   // native Enter/Space work on inner buttons
    flushFill(); var list = roves(), i = list.indexOf(node), d = 0;
    switch (e.key) {
      case 'ArrowDown': d = 1; break; case 'ArrowUp': d = -1; break; case 'Home': d = -i; break; case 'End': d = list.length - 1 - i; break;
      case 'PageDown': d = 5; break; case 'PageUp': d = -5; break;
      case 'ArrowRight': if (!isCard && node.getAttribute('aria-expanded') === 'false') { e.preventDefault(); node.click(); } return;
      case 'ArrowLeft': if (!isCard && node.getAttribute('aria-expanded') === 'true') { e.preventDefault(); node.click(); } return;
      case 'Enter': if (isCard) { e.preventDefault(); var j = card.querySelector('.nx-a-jump'); if (j) j.click(); } return;
      case ' ': if (isCard && (S.selMode || selIds().length)) { e.preventDefault(); toggleSel(card.getAttribute('data-id'), e.shiftKey); } else if (!isCard) { e.preventDefault(); node.click(); } return;
      case 'Delete': if (isCard) { e.preventDefault(); doDelete(card); } return;
      case 'e': case 'E': if (isCard && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); startEdit(card); } return;
      case 'c': case 'C': if (isCard && (e.ctrlKey || e.metaKey) && !String(window.getSelection())) { e.preventDefault(); doCopy(noteOf(card)); } return;
      case 'a': case 'A': if ((e.ctrlKey || e.metaKey) && isCard) { e.preventDefault(); if (!S.selMode) setSelMode(true); selectAllShown(); } return;
      default: return;
    }
    e.preventDefault(); var n = list[Math.max(0, Math.min(list.length - 1, i + d))]; if (n && n !== node) setRove(n, true);
  }
  function onDocKey(e) {
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test((doc.activeElement || {}).tagName || '');
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing && !doc.querySelector('dialog[open]')) { e.preventDefault(); R.input.focus(); R.input.select(); }
    else if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && !typing && NX.undoLast()) e.preventDefault();
    else if (e.key === 'Escape' && !typing && !doc.querySelector('dialog[open]') && !doc.querySelector('.ns-pop') && (selIds().length || S.selMode)) { e.preventDefault(); setSelMode(false); }
  }

  /* ---------------------------------------------------------------- side column: quote of the day, daily review, notebook summary */
  function reviewPool() { var q = BS.data.quoteOfDay(); return items().filter(function (a) { return (a.quote || a.note) && !(q && a.id === q.id); }); }
  function dailyThree() {
    var pool = reviewPool(); if (!pool.length) return [];
    var r = BS.rng(BS.hash(BS.data.today)), idx = {}, out = [];
    while (out.length < Math.min(3, pool.length)) { var i = Math.floor(r() * pool.length); if (!idx[i]) { idx[i] = 1; out.push(pool[i].id); } }
    return out;
  }
  var review = { ids: [], i: 0, rand: null };
  function reviewNote() { return ST.get(review.rand || review.ids[review.i]); }
  function qodCard() {
    var h = BS.data.quoteOfDay(), a = h && ST.get(h.id), card = el('section.nx-aside-card.ns-frame', { 'aria-label': t('nt.qod.h') });
    if (!a || a.deleted_at) { card.append(el('p.nx-card-h', NX.lab(t('nt.qod.h')), el('span.ns-pv', { title: t('ui.pv.tip') }, t('ui.pv'))), el('p.nx-muted', t('nt.qod.none'))); return card; }
    card.append(el('p.nx-card-h', NX.lab(t('nt.qod.h')), el('span.ns-pv', { title: t('ui.pv.tip') }, t('ui.pv'))), el('blockquote.nx-qod', { lang: NX.langOf(a.quote) }, a.quote),
      el('div.nx-qod-f', el('span.nx-mean', NX.tile(a.color), el('span.nx-mean-t', NX.meanLabel(a.color))), el('a.nx-qod-src', { href: NX.readerUrl(a) }, t('nt.src.short', { book: bookTitle(a), page: String(a.page) }))));
    return card;
  }
  function reviewCard() {
    var card = el('section.nx-aside-card.ns-frame.nx-review', { 'aria-label': t('nt.rev.h') }), a = reviewNote();
    var head = el('div.nx-card-hrow', el('p.nx-card-h', NX.lab(t('nt.rev.h'))), el('span.nx-prev', { title: t('nt.pre.tip') }, t('nt.pre')));
    var live = el('div.nx-rev-body', { 'aria-live': 'polite' });
    function fill() {
      var n = reviewNote(); live.textContent = '';
      if (!n) { live.appendChild(el('p.nx-muted', t('nt.rev.none'))); return; }
      var b = NX.book(n.book);
      if (n.quote) live.appendChild(el('blockquote.nx-qod', { lang: NX.langOf(n.quote) }, n.quote)); if (n.note) live.appendChild(el('p.nx-rev-note', { lang: NX.langOf(n.note) }, n.note));
      live.append(
        el('a.nx-qod-src', { href: NX.readerUrl(n) }, t('nt.src.short', { book: b ? b.title : '', page: String(n.page) })));
      pos.textContent = review.rand ? t('nt.rev.random') : t('nt.rev.of', { i: review.i + 1, n: review.ids.length });
      prev.disabled = next.disabled = !!review.rand;
    }
    var pos = el('span.nx-rev-pos'), prev = el('button.nx-act', { type: 'button', 'aria-label': t('nt.rev.prev'), onclick: function () { review.i = (review.i + review.ids.length - 1) % review.ids.length; fill(); } }, BS.icon('arrow-left'));
    var next = el('button.nx-act', { type: 'button', 'aria-label': t('nt.rev.next'), onclick: function () { review.i = (review.i + 1) % review.ids.length; fill(); } }, BS.icon('arrow-right'));
    var rnd = el('button.ns-btn.ns-btn-plate.nx-random', { type: 'button', onclick: function () {
      var pool = reviewPool(); if (!pool.length) return; var r, tries = 0; do { r = pool[Math.floor(Math.random() * pool.length)]; } while (r.id === review.rand && pool.length > 1 && tries++ < 5);
      review.rand = r.id; fill();
    } }, NX.icon('shuffle'), t('nt.rev.random.btn'));
    var back = el('button.nx-link', { type: 'button', onclick: function () { review.rand = null; fill(); } }, t('nt.rev.back'));
    card.append(head, live, el('div.nx-rev-ctl', prev, pos, next, rnd));
    fill(); live.addEventListener('click', function () { });
    return card;
  }
  function summaryCard() {
    var all = items(), booksN = {}, tags = {}, att = 0;
    all.forEach(function (a) { booksN[a.book] = 1; if (a.anchor !== 'ok') att++; a.tags.forEach(function (x) { tags[x] = (tags[x] || 0) + 1; }); });
    var top = Object.keys(tags).sort(function (x, y) { return tags[y] - tags[x] || BS.cmpTr(x, y); }).slice(0, 6);
    var card = el('section.nx-aside-card.ns-frame.nx-sum', { 'aria-label': t('nt.sum.h') }, el('p.nx-card-h', NX.lab(t('nt.sum.h'))),
      el('p.nx-sum-n', t('nt.count', { count: all.length }) + ' · ' + t('nx.books', { count: Object.keys(booksN).length })));
    card.appendChild(el('button.ns-chip.nx-attn', { type: 'button', 'aria-pressed': S.attn ? 'true' : 'false', disabled: att ? null : '', onclick: function () { S.attn = !S.attn; update(true); } }, NX.icon('warn'), t('nt.sum.attn', { count: att })));
    if (top.length) card.appendChild(el('div.nx-sum-tags', { role: 'group', 'aria-label': t('nt.f.tag') }, top.map(function (x) { return el('button.ns-chip', { type: 'button', 'aria-pressed': S.tag === x ? 'true' : 'false', onclick: function () { S.tag = S.tag === x ? '' : x; update(true); } }, '#' + x); })));
    return card;
  }
  function buildAside() {
    var wrap = el('div.nx-aside'); review.ids = dailyThree(); review.i = 0; review.rand = null;
    R.qod = qodCard(); R.rev = reviewCard(); R.sum = summaryCard(); wrap.append(R.qod, R.rev, R.sum); return wrap;
  }
  function openTodayPopover(anchor) {
    review.ids = review.ids.length ? review.ids : dailyThree();
    ui.popover({ anchor: anchor, content: el('div.nx-today-pop', qodCard(), reviewCard()), label: t('nt.today.btn'), role: 'dialog', placement: 'bottom-end' });
  }
  function place() {
    var full = BS.layout === 'full' && S.state !== 'empty';
    R.nt.setAttribute('data-place', full ? 'aside' : 'home'); R.nt.setAttribute('data-style', BS.isSmithy() ? 'smithy' : 'minimal');
    if (full) R.ctx.setAside(buildAside()); else R.ctx.setAside(null);
  }
  function refreshAside() { if (R.sum && R.sum.isConnected) { var n = summaryCard(); R.sum.replaceWith(n); R.sum = n; } }

  /* ---------------------------------------------------------------- update loop */
  function refreshFacets() {
    var f = facetCounts();
    Array.prototype.forEach.call(R.means.querySelectorAll('.nx-mchip'), function (b) { var c = b.getAttribute('data-c'); b.setAttribute('aria-pressed', S.mean.indexOf(MEAN[c]) >= 0 ? 'true' : 'false'); b.querySelector('.nx-mchip-n').textContent = BS.fmt.num(f[c]); });
    refreshAside();
  }
  var annTimer = 0;
  function update(fromUser, keep) {
    shown = S.state === 'empty' ? [] : derive();
    var total = items().length, n = shown.length, txt = n === total ? t('nt.count', { count: total }) : t('nt.count.of', { shown: BS.fmt.num(n), total: BS.fmt.num(total) });
    R.count.textContent = txt; R.sub.textContent = txt;
    Array.prototype.forEach.call(R.views.children, function (b, i) { b.setAttribute('aria-pressed', S.grp === GRPS[i] ? 'true' : 'false'); });
    Array.prototype.forEach.call(R.types.children, function (b, i) { b.setAttribute('aria-pressed', S.type === TYPES[i] ? 'true' : 'false'); });
    var fc = filterCount(); R.fbtn.firstChild.nodeValue = fc ? t('nt.filters.n', { n: fc }) : t('nt.filters'); R.fbtn.setAttribute('aria-pressed', fc ? 'true' : 'false');
    R.sbtn.firstChild.nodeValue = t('nt.sort.by', { name: t('nt.sort.' + S.sort) });
    S.focus = S.focus && (S.focus.indexOf(':') > 0 || shown.some(function (a) { return a.id === S.focus; })) ? S.focus : null;
    renderList(!!keep); refreshFacets(); refreshSel();
    R.nt.setAttribute('data-count', String(n));
    if (fromUser) { urlState(); clearTimeout(annTimer); annTimer = setTimeout(function () { BS.announce(t('nt.live.count', { shown: BS.fmt.num(n), total: BS.fmt.num(total) })); }, 400); }
  }

  /* ---------------------------------------------------------------- setup */
  function build() {
    var c = R.ctx; c.topbar.textContent = ''; c.body.textContent = ''; c.sidebar.textContent = '';
    R.nt = c.body; R.nt.classList.add('nt'); R.nt.setAttribute('data-sel-mode', S.selMode ? '1' : '0');
    c.topbar.classList.add('nx-top'); c.topbar.append.apply(c.topbar, buildTopbar());
    R.toolbar = buildToolbar(); buildSelbar();
    R.list = el('div.nx-list', { id: 'nx-list', role: 'list', 'aria-label': t('nt.title') });
    R.scroll = el('div.nx-scroll.ns-scroll', R.list);
    R.caseEl = el('section.nx-case.ns-frame', { 'aria-label': t('nt.title') }, R.scroll);
    c.body.append(R.toolbar, R.selbar, R.caseEl);
    R.list.addEventListener('click', onListClick); R.list.addEventListener('keydown', onListKey);
    R.list.addEventListener('focusin', function (e) { var n = e.target.closest && (e.target.closest('.nx-card') || e.target.closest('.nx-gh-toggle')); if (n && n !== R.curRove && !n.hasAttribute('data-editing')) { R.curRove = n; setRove(n, false); } });
    place(); update(false); observeLayout();
  }
  var ro = null;
  function observeLayout() { if (ro) { ro.disconnect(); ro = null; } }

  function onChange(e) {
    var ch = e.detail.changed || [];
    if (!R.ctx || !R.ctx.body.isConnected) return;
    if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0 || ch.indexOf('layout') >= 0) {
      var k = R.scroll ? R.scroll.scrollTop : 0; R.ctx.body.classList.remove('nt'); R.ctx.topbar.classList.remove('nx-top');
      NX.hideUndo(); build(); if (R.scroll) R.scroll.scrollTop = k; if (ch.indexOf('lang') >= 0) BS.announce(t('nt.title'));
    }
  }

  BS.register('notes', {
    css: ['views/misc.css', 'views/notes.css'], chrome: 'full',
    render: function (ctx) {
      R = { ctx: ctx }; initState(ctx); build();
      BS.nxDebug = { update: function () { update(true); }, setQuery: function (v) { S.q = v; R.input.value = v; update(true); }, count: function () { return shown.length; }, flush: function () { flushFill(); }, rendered: function () { return R.list.querySelectorAll('.nx-card').length; },
        state: function () { return JSON.parse(JSON.stringify({ type: S.type, grp: S.grp, sort: S.sort, mean: S.mean, bk: S.bk, tag: S.tag, notes: S.notes, attn: S.attn })); }, shown: function () { return shown.map(function (a) { return a.id; }); } };   // measurement/test hook only
      doc.addEventListener('keydown', onDocKey); doc.addEventListener('bs:change', onChange);
      cleanups.push(function () { doc.removeEventListener('keydown', onDocKey); doc.removeEventListener('bs:change', onChange); });
    },
    destroy: function () {
      delete BS.nxDebug; cleanups.forEach(function (fn) { fn(); }); cleanups = []; clearTimeout(fillTimer); clearTimeout(qTimer); clearTimeout(annTimer); fillToken++; NX.hideUndo();
      if (R.ctx) { R.ctx.body.classList.remove('nt'); R.ctx.body.removeAttribute('data-place'); R.ctx.body.removeAttribute('data-sel-mode'); R.ctx.topbar.classList.remove('nx-top'); }
      R = {}; S = null;
    }
  });
})();
