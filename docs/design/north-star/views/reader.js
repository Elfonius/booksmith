/* views/reader.js — Reader core: model (units, sections), highlight store + anchor, view setup, toolbar, progress bar,
   quiet reading, navigation history, bookmark, keyboard. The engines (reader-reflow.js, reader-fixed.js), panels (reader-panels.js) and relaxing
   features (reader-extras.js) attach to the BS.rd namespace. Registration: BS.register('reader', ...). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, root = doc.documentElement;
  var RD = BS.rd = BS.rd || {};
  RD.engines = {};
  RD.COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'];
  RD.HLK = { yellow: 'important', green: 'idea', blue: 'definition', pink: 'question', purple: 'quote' };
  RD.S = null;
  var NS = 'http://www.w3.org/2000/svg';
  var reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------------------------------------------------------------- small helpers */
  RD.reduced = function () { return reduceMq.matches; };
  RD.cssMs = function (name) { var v = getComputedStyle(root).getPropertyValue(name).trim(); return parseFloat(v) || 160; };
  var clamp = RD.clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  function jget(k, d) { try { var v = BS.ls(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function jset(k, v) { try { BS.ls(k, JSON.stringify(v)); } catch (e) { /* persistence only for "remember" */ } }
  RD.jget = jget; RD.jset = jset;
  function on(target, type, fn, opt) { target.addEventListener(type, fn, opt); RD.S.off.push([target, type, fn, opt]); }
  RD.on = on;
  function plainWords(s) { var m = s.match(/\S+/g); return m ? m.length : 0; }

  /* ---------------------------------------------------------------- icons: 12x12 pixel grid (single color, currentColor) */
  var PIX = {
    toc: ['............', '.##.#######.', '.##.#######.', '............', '.##.#######.', '.##.#######.', '............', '.##.#######.', '.##.#######.', '............', '.##.#####...', '.##.#####...'],
    flame: ['.....#......', '....##......', '....###.....', '...####..#..', '...#####.##.', '..#######.#.', '..########..', '..########..', '..########..', '...######...', '....####....', '............'],
    timer: ['.##########.', '.#........#.', '..#......#..', '...#.##.#...', '....####....', '.....##.....', '.....##.....', '....#..#....', '...#.##.#...', '..#.####.#..', '.#.######.#.', '.##########.'],
    important: ['............', '.....##.....', '.....##.....', '.....##.....', '.....##.....', '.....##.....', '.....##.....', '............', '.....##.....', '.....##.....', '............', '............'],
    idea: ['............', '....####....', '..##....##..', '..#......#..', '..#......#..', '..##....##..', '...#....#...', '....####....', '....#..#....', '....####....', '.....##.....', '............'],
    definition: ['............', '.##########.', '.#........#.', '.#.######.#.', '.#........#.', '.#.######.#.', '.#........#.', '.#.####...#.', '.#........#.', '.##########.', '............', '............'],
    question: ['...######...', '..##....##..', '..##....##..', '........##..', '.......##...', '.....###....', '.....##.....', '.....##.....', '............', '.....##.....', '.....##.....', '............'],
    quote: ['............', '.###..###...', '#####.#####.', '#####.#####.', '#####.#####.', '.###..###...', '..##...##...', '.##...##....', '............', '............', '............', '............'],
    note: ['..........##', '.........###', '........###.', '.......###..', '......###...', '.....###....', '....###.....', '...###......', '..###.......', '.###........', '.##.........', '............'],
    copy: ['.######.....', '.#....#.....', '.#.#######..', '.#.#.....#..', '.#.#.....#..', '.#.#.....#..', '.###.....#..', '...#.....#..', '...#.....#..', '...#######..', '............', '............'],
    trash: ['....####....', '.##########.', '............', '..########..', '..#.#..#.#..', '..#.#..#.#..', '..#.#..#.#..', '..#.#..#.#..', '..########..', '............', '............', '............'],
    check: ['............', '..........##', '.........##.', '........##..', '#......##...', '##....##....', '.##..##.....', '..####......', '...##.......', '............', '............', '............'],
    x: ['#..........#', '##........##', '.##......##.', '..##....##..', '...##..##...', '....####....', '....####....', '...##..##...', '..##....##..', '.##......##.', '##........##', '............'],
    chevl: ['.......##...', '......##....', '.....##.....', '....##......', '...##.......', '....##......', '.....##.....', '......##....', '.......##...', '............', '............', '............'],
    chevr: ['...##.......', '....##......', '.....##.....', '......##....', '.......##...', '......##....', '.....##.....', '....##......', '...##.......', '............', '............', '............'],
    plus: ['............', '.....##.....', '.....##.....', '.....##.....', '.....##.....', '.##########.', '.##########.', '.....##.....', '.....##.....', '.....##.....', '.....##.....', '............'],
    minus: ['............', '............', '............', '............', '............', '.##########.', '.##########.', '............', '............', '............', '............', '............'],
    search: ['....####....', '..##....##..', '.#........#.', '.#........#.', '.#........#.', '..##....##..', '....####.#..', '.........##.', '..........##', '...........#', '............', '............'],
    aa: ['............', '............', '..##........', '.#..#.......', '.#..#..###..', '.####.....#.', '.#..#..####.', '.#..#.#...#.', '.#..#..####.', '............', '............', '............'],
    panel: ['............', '.##########.', '.#....#...#.', '.#....#.#.#.', '.#....#...#.', '.#....#.#.#.', '.#....#...#.', '.#....#.#.#.', '.#....#...#.', '.#....#...#.', '.##########.', '............'],
    marker: ['........##..', '.......###..', '......###...', '.....###....', '....###.....', '...###......', '..###.......', '..##........', '............', '.##########.', '.##########.', '............'],
    chevd: ['............', '............', '............', '............', '..##....##..', '...##..##...', '....####....', '.....##.....', '............', '............', '............', '............'],
    thumbs: ['............', '.####..####.', '.#..#..#..#.', '.#..#..#..#.', '.####..####.', '............', '.####..####.', '.#..#..#..#.', '.#..#..#..#.', '.####..####.', '............', '............'],
    notes: ['............', '.##########.', '.#........#.', '.#.######.#.', '.#........#.', '.#.####...#.', '.#........#.', '.##########.', '...##.......', '...#........', '............', '............'],
    more: ['............', '............', '............', '............', '............', '##...##...##', '##...##...##', '............', '............', '............', '............', '............'],
    mark: ['..########..', '..########..', '..########..', '..########..', '..########..', '..########..', '..########..', '..########..', '..##.##.###.', '..#..#...##.', '..#.....#.#.', '..#.......#.'],
    markline: ['..########..', '..#......#..', '..#......#..', '..#......#..', '..#......#..', '..#......#..', '..#......#..', '..#......#..', '..#..##..#..', '..#.#..#.#..', '..##....##..', '............'],
    region: ['............', '.##########.', '.#........#.', '.#........#.', '.#........#.', '.#........#.', '.#........#.', '.#........#.', '.##########.', '............', '............', '............'],
    arrowl: ['............', '.....#......', '....##......', '...###......', '..####......', '############', '..####......', '...###......', '....##......', '.....#......', '............', '............'],
    arrowr: ['............', '.......#....', '......##....', '.....###....', '....####....', '############', '....####....', '.....###....', '......##....', '.......#....', '............', '............'],
    zoomin: ['...#####....', '.##.....##..', '##.......##.', '#.........#.', '#....#....#.', '#..#####..#.', '#....#....#.', '#....#....#.', '##.......##.', '.##.....##..', '...#####..##', '..........##'],
    zoomout: ['...#####....', '.##.....##..', '##.......##.', '#.........#.', '#.........#.', '#..#####..#.', '#.........#.', '#.........#.', '##.......##.', '.##.....##..', '...#####..##', '..........##'],
    sound: ['............', '.......#....', '......##....', '###..###.#..', '###.####.#.#', '###.####.#.#', '###.####.#.#', '###.####.#.#', '###..###.#..', '......##....', '.......#....', '............'],
    pagenote: ['############', '#..........#', '#..#####...#', '#..........#', '#.######...#', '#..........#', '#....###...#', '#..........#', '#........##.', '#........##.', '############', '............'],
    fullscreen: ['............', '.####..####.', '.#........#.', '.#........#.', '.#........#.', '............', '............', '.#........#.', '.#........#.', '.#........#.', '.####..####.', '............'],
    spark: ['.....##.....', '.....##.....', '....####....', '.##########.', '############', '.##########.', '....####....', '....####....', '.....##.....', '............', '............', '............'],
    moon: ['....####....', '..###.......', '.###........', '.###........', '###.........', '###.........', '###.........', '.###........', '.####.....#.', '..#########.', '....#####...', '............'],
    page1: ['............', '..########..', '..#......#..', '..#......#..', '..#......#..', '..#......#..', '..#......#..', '..#......#..', '..########..', '............', '............', '............'],
    page2: ['............', '.####..####.', '.#..#..#..#.', '.#..#..#..#.', '.#..#..#..#.', '.#..#..#..#.', '.#..#..#..#.', '.#..#..#..#.', '.####..####.', '............', '............', '............'],
    pages: ['.##########.', '.#........#.', '.##########.', '............', '.##########.', '.#........#.', '.##########.', '............', '.##########.', '.#........#.', '.##########.', '............'],
  };
  /* Line forms for Minimal: [path, filled?] */
  var LINEX = { spark: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z'], toc: ['M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01'],flame: ['M12 3c.5 3.5 5.5 5.5 5.5 10.5a5.5 5.5 0 0 1-11 0c0-2 .8-3.3 2-4.5.2 1.6 1 2.6 2 3 .3-3-.5-6 1.5-9z'],
    timer: ['M7 4h10M7 20h10M8 4c0 4 4 5 4 8s-4 4-4 8M16 4c0 4-4 5-4 8s4 4 4 8'], markline: ['M7 4h10v16.5l-5-4-5 4z'], mark: ['M7 4h10v16.5l-5-4-5 4z', 1],
    plus: ['M12 5v14M5 12h14'], minus: ['M5 12h14'], region: ['M5 5h14v14H5z'], more: ['M5.05 12h.01M12 12h.01M18.95 12h.01'], arrowl: ['M20 12H4M11 6l-6 6 6 6'], arrowr: ['M4 12h16M13 6l6 6-6 6'], x: ['M4 4l16 16M20 4L4 20'],
    zoomin: ['M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l4.5 4.5M7.5 10.5h6M10.5 7.5v6'], zoomout: ['M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l4.5 4.5M7.5 10.5h6'],
    sound: ['M4 9.5h3l4.5-4v13l-4.5-4H4zM15 8.5a5 5 0 0 1 0 7M17.5 6a8.5 8.5 0 0 1 0 12'], pagenote: ['M6 4h8.5L18.5 8v12H6zM14.5 4v4h4M9 12.5h6M9 16h4'],
    chevl: ['M15 6l-6 6 6 6'], chevr: ['M9 6l6 6-6 6'], search: ['M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM16 16l4.5 4.5'], note: ['M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z'], aa: ['M4 19l5-14 5 14M6 14h6M15 19l3-8 3 8M16 16.5h4'],
    page1: ['M6 3h12v18H6z'], page2: ['M4 3h7v18H4zM13 3h7v18h-7z'], pages: ['M5 3h14v5H5zM5 10h14v4H5zM5 16h14v5H5z'],
    panel: ['M4 5h16v14H4zM14 5v14M16.5 9h1.5M16.5 12.5h1.5M16.5 16h1.5'], marker: ['M14 3.5l5.5 5.5-8 8H6v-5.5zM4 21h16'], chevd: ['M6 9l6 6 6-6'],
    thumbs: ['M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z'], notes: ['M4 5h16v11H11l-5 4v-4H4z'], fullscreen: ['M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'] };
  PIX.quill = PIX.notes; LINEX.quill = LINEX.notes;   /* Notes tab feather icon; the Minimal line is the same as `notes` (UNCHANGED) */
  /* Names that correspond to the 16x16 multi-color sprite in the Smithy bar/panel context (tokens in reader-art.css; CSS chooses the context) */
  var SPRITE = { arrowl: 'arrowl', arrowr: 'arrowr', chevl: 'arrowl', chevr: 'arrowr', x: 'x', chevd: 'chevd', panel: 'panel', aa: 'aa', markline: 'markline', mark: 'markline', thumbs: 'thumbs', toc: 'toc', pagenote: 'pagenote', quill: 'quill', marker: 'marker', spark: 'spark', more: 'more', sound: 'sound', timer: 'timer', zoomin: 'zoomin', zoomout: 'zoomout', search: 'search', fullscreen: 'fullscreen' };
  var pixCache = {};
  RD.ico = function (name, extra) {
    var d = pixCache[name];
    if (d == null) { d = ''; (PIX[name] || []).forEach(function (r, y) { for (var x = 0; x < r.length; x++) if (r.charAt(x) === '#') d += 'M' + x + ' ' + y + 'h1v1h-1z'; }); pixCache[name] = d; }
    var s = doc.createElementNS(NS, 'svg'), p = doc.createElementNS(NS, 'path');
    s.setAttribute('viewBox', '0 0 12 12'); s.setAttribute('shape-rendering', 'crispEdges'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false'); s.setAttribute('class', 'rd-pix');
    p.setAttribute('d', d); s.appendChild(p);
    var span = el('span.rd-ic' + (extra ? '.' + extra : ''), { 'aria-hidden': 'true', 'data-ic': name }, s);
    if (SPRITE[name]) span.setAttribute('data-sprite', SPRITE[name]);
    if (LINEX[name]) {   // Minimal: the line (Lucide-like) form of the same icon
      var l = doc.createElementNS(NS, 'svg'), lp = doc.createElementNS(NS, 'path');
      l.setAttribute('viewBox', '0 0 24 24'); l.setAttribute('aria-hidden', 'true'); l.setAttribute('focusable', 'false'); l.setAttribute('class', 'rd-line' + (LINEX[name][1] ? ' rd-fillable' : '')); lp.setAttribute('d', LINEX[name][0]); l.appendChild(lp); span.appendChild(l); span.setAttribute('data-lined', '1');
    }
    return span;
  };
  /* ---------------------------------------------------------------- settings (persistent: only "remember") */
  /* Page layout: single / double / continuous. The old boolean record (true=double) is still read; the new value is a string */
  function normMode(v) { return v === 'single' || v === 'double' || v === 'continuous' ? v : v === true ? 'double' : 'single'; }
  RD.normPageMode = normMode;
  RD.pageMode = function () { var S = RD.S; return S ? normMode(S.ST.spread) : 'single'; };
  var DEF = { step: 0, lh: 1.6, margin: 'm', measure: 'm', preset: 'balanced', align: 'left', hyph: true, font: 'book', mode: 'paged', strip: true, keys: true, warm: true, fit: 'width', zoom: 1, spread: 'continuous', quiet: false, rtl: false, ambPref: 'hearth', ambVol: 0.35 };
  RD.loadSettings = function (over) { var s = jget('rd.set', {}), o = {}; Object.keys(DEF).forEach(function (k) { o[k] = s[k] != null ? s[k] : DEF[k]; }); if (over) Object.keys(over).forEach(function (k) { if (Object.prototype.hasOwnProperty.call(DEF, k)) o[k] = over[k]; }); o.spread = normMode(o.spread); o.rtl = !!o.rtl; return o; };
  /* Layout remembered per book (size, page mode, edge, page layout): only for this book; the global default (rd.set) is not affected (theme editor, per-book theme) */
  var PER_BOOK = { step: 1, mode: 1, margin: 1, spread: 1 };
  RD.saveSettings = function () {
    var S = RD.S, g = jget('rd.set', {});
    if (BS.bookScope && BS.bookTheme && BS.bookTheme.remember()) {
      Object.keys(DEF).forEach(function (k) { if (!PER_BOOK[k]) g[k] = S.ST[k]; });   // global fields stay global; book-specific fields are not written to the global
      jset('rd.set', g);
      BS.bookTheme.patch(S.book.id, { step: S.ST.step, mode: S.ST.mode, margin: S.ST.margin, spread: S.ST.spread });
    } else jset('rd.set', S.ST);
  };
  /* Drops the book's own reading settings: returns to the app default (in place; the reading position is kept) */
  RD.resetBookDefaults = function () {
    var S = RD.S; if (!S) return;
    if (BS.bookTheme) BS.bookTheme.reset(S.book.id);
    var g = RD.loadSettings(); Object.keys(g).forEach(function (k) { S.ST[k] = g[k]; });
    BS.setBookScope(S.book.id, null);
    RD.applySettings(true); if (RD.panelRefresh) RD.panelRefresh('look');
  };

  /* ---------------------------------------------------------------- page layout (fixed page only): single / double / continuous
     Persistence is per book (bookTheme `spread`); shortcuts depend on the single-key setting (WCAG 2.2 SC 2.1.4). */
  RD.setPageMode = function (m, o) {
    o = o || {}; m = normMode(m); var S = RD.S;
    if (!S || !S.M || S.M.kind !== 'fixed') return false;
    if (S.ST.spread === m && !o.force) return false;
    var pos = S.eng && S.eng.pos ? S.eng.pos() : null;   // the position is taken before the setting changes
    S.ST.spread = m; RD.saveSettings();
    if (S.eng && S.eng.setPageMode) S.eng.setPageMode(pos);
    if (RD.panelRefresh) RD.panelRefresh('look');
    if (!o.silent) BS.announce(t('rd.layout.changed', { name: t('rd.layout.' + m) }));
    return true;
  };
  RD.cyclePageMode = function () {
    var order = ['single', 'double', 'continuous'], i = order.indexOf(RD.pageMode());
    RD.setPageMode(order[(i + 1) % order.length]);
  };
  var STEPS = [-3, -2, -1, 0, 1, 2, 3, 4, 5];
  RD.STEPS = STEPS;
  RD.MARGINS = { s: 8, m: 14, l: 22 };
  /* column width (measure) narrow/medium/wide = ~55/66/80 characters (token: --bs-size-reading-measure[-narrow|-wide]) and three presets.
     the font default is `book` (the book's own font; if the book has none, the app reading font). Product counterpart: src/readers/typography.ts (PRESETS). When a single field changes the preset becomes "Custom"; if it matches a preset again its name returns. */
  RD.LH = [1.4, 1.6, 1.8];
  RD.PRESETS = {
    comfortable: { lh: 1.8, measure: 's', font: 'book', margin: 'l' },
    balanced: { lh: 1.6, measure: 'm', font: 'book', margin: 'm' },
    compact: { lh: 1.4, measure: 'l', font: 'book', margin: 's' },
  };
  RD.presetOf = function (st) {
    var names = Object.keys(RD.PRESETS), i, p;
    for (i = 0; i < names.length; i++) { p = RD.PRESETS[names[i]]; if (p.lh === st.lh && p.measure === st.measure && p.font === st.font && p.margin === st.margin) return names[i]; }
    return 'custom';
  };
  RD.applyPreset = function (name) {
    var p = RD.PRESETS[name], S = RD.S; if (!p || !S) return;
    S.ST.lh = p.lh; S.ST.measure = p.measure; S.ST.font = p.font; S.ST.margin = p.margin; S.ST.preset = name;
    RD.saveSettings(); RD.applySettings(true); if (RD.panelRefresh) RD.panelRefresh('look');
    BS.announce(t('typo.preset') + ': ' + t('typo.preset.' + name));
  };

  /* ---------------------------------------------------------------- highlight store: BS.data.highlights is shared; persistence = the upper layer */
  function loadOverlay() {
    if (RD.overlayLoaded) return; RD.overlayLoaded = true;
    var o = jget('rd.hl', { added: [], edits: {}, deleted: [] }), list = BS.data.highlights;
    (o.added || []).forEach(function (h) { if (!list.some(function (x) { return x.id === h.id; })) list.push(h); });
    Object.keys(o.edits || {}).forEach(function (id) { var h = list.filter(function (x) { return x.id === id; })[0]; if (h) Object.keys(o.edits[id]).forEach(function (k) { h[k] = o.edits[id][k]; }); });
    (o.deleted || []).forEach(function (id) { var i = list.findIndex(function (x) { return x.id === id; }); if (i >= 0) list.splice(i, 1); });
  }
  RD.persistHl = function () {
    var o = jget('rd.hl', { added: [], edits: {}, deleted: [] }), list = BS.data.highlights;
    o.added = list.filter(function (h) { return h.user && !h._demo; }).map(function (h) { var c = {}; Object.keys(h).forEach(function (k) { if (k.charAt(0) !== '_') c[k] = h[k]; }); return c; });
    list.forEach(function (h) { if (!h.user) { o.edits = o.edits || {}; o.edits[h.id] = { color: h.color, note: h.note }; } });
    jset('rd.hl', o);
  };
  RD.hlsOf = function (bookId) { return BS.data.highlights.filter(function (h) { return h.book === bookId; }); };

  /* ---------------------------------------------------------------- model */
  function parseMarkup(raw) {
    var links = [], plain = '', last = 0, m, re = /\{\{c:(\d+)\|([^}]*)\}\}/g;
    while ((m = re.exec(raw))) { plain += raw.slice(last, m.index); links.push({ a: plain.length, b: plain.length + m[2].length, ch: +m[1] }); plain += m[2]; last = re.lastIndex; }
    plain += raw.slice(last);
    return { text: plain, links: links };
  }
  function makeFallback(book) {
    var D = BS.readerData, lang = D.trBooks.indexOf(book.id) >= 0 ? 'tr' : 'en', F = D.fallback[lang];
    var quotes = RD.hlsOf(book.id).filter(function (h) { return h.quote && h.kind !== 'region'; }).map(function (h) { return ['q', h.quote]; });
    var chapters = F.chapters.map(function (title, i) { return { title: title, paras: [] }; });
    F.paras.forEach(function (p, i) { chapters[i % 3].paras.push(p); });
    quotes.forEach(function (q, i) { chapters[Math.min(2, Math.floor(i * 3 / Math.max(1, quotes.length)))].paras.push(q); });
    chapters.forEach(function (c) { c.paras.push(F.note); });
    return { lang: lang, chapters: chapters };
  }
  RD.buildModel = function (book) {
    var D = BS.readerData, M = { book: book, units: [], chapters: [], words: 0, sig: book.id, uh: {}, kind: book.format === 'epub' ? 'reflow' : book.format === 'pdf' ? 'fixed' : 'comic', pages: book.pages, scan: false, rtl: false, regions: {} };
    function add(kind, raw, extra) {
      var p = parseMarkup(raw), u = { i: M.units.length, kind: kind, text: p.text, links: p.links, wc: plainWords(p.text), cw: M.words };
      Object.keys(extra || {}).forEach(function (k) { u[k] = extra[k]; });
      M.words += u.wc; M.units.push(u); return u;
    }
    if (M.kind === 'reflow') {
      var R = D.reflow[book.id] || makeFallback(book); M.lang = R.lang;
      R.chapters.forEach(function (c, ci) {
        var h = add('h', c.title, { ch: ci }); M.chapters.push({ title: c.title, u: h.i, ch: ci });
        c.paras.forEach(function (p) { if (typeof p === 'string') add('p', p, { ch: ci }); else add(p[0], p[1], { ch: ci }); });
      });
      M.chapters.forEach(function (c, i) { var nx = M.chapters[i + 1]; c.end = nx ? nx.u : M.units.length; });
    } else if (M.kind === 'fixed') {
      var F = D.fixed[book.id] || { lang: 'en', pages: {} }; M.lang = F.lang; M.scan = !!F.scan || BS.params().get('scan') === '1'; M.regions = F.regions || {};
      Object.keys(F.pages).map(Number).sort(function (a, b) { return a - b; }).forEach(function (n) { F.pages[n].forEach(function (b) { add(b[0] === 'h' ? 'h' : 'p', b[1], { page: n }); }); });
      (F.outline || []).forEach(function (o) { M.chapters.push({ title: o[0], page: o[1] }); });
      M.chapters.forEach(function (c, i) { var nx = M.chapters[i + 1]; c.endPage = nx ? nx.page : book.pages + 1; });
    } else {
      M.lang = BS.lang; M.rtl = book.kind === 'manga'; M.regions = D.comicRegions || {};
    }
    return M;
  };

  /* Anchor: sample highlights are found by searching for their quote text (if absent, orphaned: stays visible in the Notes panel); a user highlight carries its own `seg`. */
  function findQuote(M, q) {
    var i, u, k;
    for (i = 0; i < M.units.length; i++) { u = M.units[i]; k = u.text.indexOf(q); if (k >= 0) return { segs: [{ u: i, a: k, b: k + q.length }] }; }
    var fq = BS.fold(q).replace(/[.,;:!?\s]+$/, '');   // a sample quote may be cut at the end of a sentence: trailing punctuation is ignored
    for (i = 0; i < M.units.length; i++) { u = M.units[i]; var fm = RD.foldMap(u.text), j = fm.s.indexOf(fq); if (j >= 0) return { segs: [{ u: i, a: fm.map[j], b: fm.map[j + fq.length - 1] + 1 }] }; }
    return null;
  }
  RD.foldMap = function (text) {
    var s = '', map = [], prevSpace = false, i, ch, f, k;
    for (i = 0; i < text.length; i++) {
      ch = text.charAt(i);
      if (/\s/.test(ch)) { if (!prevSpace) { s += ' '; map.push(i); prevSpace = true; } continue; }
      prevSpace = false; f = BS.fold(ch);
      for (k = 0; k < f.length; k++) { s += f.charAt(k); map.push(i); }
    }
    return { s: s, map: map };
  };
  RD.anchorOf = function (h) {
    var M = RD.S.M, a = null, r;
    if (h._anc && h._anc.sig === M.sig) return h._anc.a;
    if (h.seg && h.book === M.book.id) a = { segs: h.seg };
    else if (h.kind === 'region' || (M.regions && M.regions[h.id])) { r = h.rect ? { page: h.page, x: h.rect[0], y: h.rect[1], w: h.rect[2], h: h.rect[3] } : M.regions[h.id]; a = r ? { region: r } : null; }
    else if (h.quote && M.units.length) a = findQuote(M, h.quote);
    else if (M.units.length) {
      var ps = M.units.filter(function (u) { return u.kind === 'p'; }), pu = ps[clamp(Math.floor((h.page / Math.max(1, M.book.pages)) * ps.length), 0, ps.length - 1)];
      a = pu ? { segs: [{ u: pu.i, a: 0, b: 0 }], point: true } : null;
    }
    h._anc = { sig: M.sig, a: a };
    return a;
  };
  RD.indexHl = function () {
    var S = RD.S, M = S.M; M.uh = {}; S.hls = RD.hlsOf(M.book.id);
    S.hls.forEach(function (h) {
      var a = RD.anchorOf(h); if (!a || !a.segs) return;
      a.segs.forEach(function (sg, i) { (M.uh[sg.u] = M.uh[sg.u] || []).push({ h: h, a: sg.a, b: sg.b, last: i === a.segs.length - 1 }); });
    });
  };

  /* Unit content: plain text + link + highlight marks. The sum of the text nodes is ALWAYS unit.text (no anchor drift);
     the note dot is drawn with ::after (no text contribution). */
  RD.paintUnit = function (elx, u) {
    var M = RD.S.M, unit = M.units[u], text = unit.text, hl = M.uh[u] || [], links = unit.links || [], cuts = [0, text.length], i, pts = [];
    hl.forEach(function (s) { if (s.a === s.b) pts.push(s); else cuts.push(s.a, s.b); });
    links.forEach(function (l) { cuts.push(l.a, l.b); });
    cuts = cuts.filter(function (c, k, arr) { return c >= 0 && c <= text.length && arr.indexOf(c) === k; }).sort(function (x, y) { return x - y; });
    elx.textContent = '';
    pts.forEach(function (s) { elx.appendChild(el('mark.rd-hl.rd-pt', { 'data-hl': s.h.id, 'data-c': s.h.color, 'data-note': s.h.note ? '1' : null, 'data-end': '1', 'aria-label': t('rd.pt.label') })); });
    for (i = 0; i < cuts.length - 1; i++) {
      var a = cuts[i], b = cuts[i + 1], node = doc.createTextNode(text.slice(a, b)), j, cover = null;
      for (j = 0; j < links.length; j++) if (links[j].a <= a && links[j].b >= b) { node = el('a.rd-link', { href: '#', 'data-ch': links[j].ch }, node); break; }
      for (j = 0; j < hl.length; j++) if (hl[j].a !== hl[j].b && hl[j].a <= a && hl[j].b >= b) cover = hl[j];
      if (cover) node = el('mark.rd-hl', { 'data-hl': cover.h.id, 'data-c': cover.h.color, 'data-note': cover.h.note ? '1' : null, 'data-end': cover.last && b === cover.b ? '1' : null }, node);
      elx.appendChild(node);
    }
  };
  RD.textOffset = function (unitEl, node, off) { var r = doc.createRange(); r.selectNodeContents(unitEl); try { r.setEnd(node, off); } catch (e) { return 0; } return r.toString().length; };
  RD.rangeFor = function (unitEl, a, b) {
    var w = doc.createTreeWalker(unitEl, NodeFilter.SHOW_TEXT), n, acc = 0, r = doc.createRange(), gotS = false;
    for (n = w.nextNode(); n; n = w.nextNode()) {
      var len = n.nodeValue.length;
      if (!gotS && a <= acc + len) { r.setStart(n, a - acc); gotS = true; }
      if (gotS && b <= acc + len) { r.setEnd(n, b - acc); return r; }
      acc += len;
    }
    return gotS ? r : null;
  };
  RD.chapterIndexAt = function (pos) {
    var M = RD.S.M, i, best = -1;
    if (!pos) return -1;
    if (M.kind === 'reflow') return M.units[pos.u] ? M.units[pos.u].ch : 0;
    for (i = 0; i < M.chapters.length; i++) if (M.chapters[i].page <= (pos.pg || 1)) best = i;
    return best;
  };
  RD.repaintUnits = function (list) { var S = RD.S; RD.indexHl(); (list || Object.keys(S.M.uh).concat(S.paintedUnits || [])).forEach(function (u) { var e = S.view.querySelector('[data-u="' + u + '"]'); if (e) RD.paintUnit(e, +u); }); S.eng.repainted && S.eng.repainted(); };
  RD.repaintAll = function () { var S = RD.S; RD.indexHl(); Array.prototype.forEach.call(S.view.querySelectorAll('[data-u]'), function (e) { RD.paintUnit(e, +e.getAttribute('data-u')); }); S.eng.repainted && S.eng.repainted(); if (RD.panelRefresh) RD.panelRefresh('notes'); RD.updateSparks(); };

  /* ---------------------------------------------------------------- view setup */
  function bookFromParams(p) {
    var id = p.get('book'), hid = p.get('hl'), h;
    if (!id && hid) { h = BS.data.highlights.filter(function (x) { return x.id === hid; })[0]; if (h) id = h.book; }
    var b = BS.data.book(id || '') || BS.data.book(BS.ls('lastBook') || '') || BS.data.book('b00');
    return b && !b.missing ? b : BS.data.book('b00');
  }

  /* Toolbar button: icon + visible label (in the wide layout; in a narrow container CSS hides the label, the name stays in aria-label and the tooltip).
     opts: toggle (aria-pressed), popup (aria-haspopup), tip (tooltip key), nolabel. */
  function tbtn(act, icon, labelKey, opts) {
    opts = opts || {};
    var b = el('button.rd-tb', { type: 'button', 'data-act': act, 'aria-label': t(labelKey), 'aria-pressed': opts.toggle ? 'false' : null, 'aria-haspopup': opts.popup || null, 'aria-expanded': opts.popup ? 'false' : null }, icon, opts.nolabel ? null : el('span.rd-tb-l', t(labelKey)));
    var tipKey = opts.tip || labelKey;
    b.addEventListener('mouseenter', function () { ui.tipLater(b, function () { return el('span', t(tipKey)); }, 'below'); });
    b.addEventListener('mouseleave', function () { ui.hideTip(); });
    b.addEventListener('blur', function () { ui.hideTip(); });
    b.addEventListener('click', function () { ui.hideTip(); opts.onClick(b); });
    return b;
  }

  /* Toolbar: left = Back + title; middle = page box + a SINGLE percent control; right = Search · Highlight · Note | Panel · View | Full screen · More.
     All icons come from the same 12x12 currentColor family (the 16x16 multi-color family replaces it later); no two buttons share an icon. Ambient sound, Focus session, Shortcuts and region note are in "More". */
  function buildBar() {
    var S = RD.S, M = S.M, book = M.book, bar = el('header.rd-bar.ns-plate', { role: 'toolbar', 'aria-label': t('rd.bar.label') });
    var back = el('a.rd-tb.rd-back', { href: BS.url('library'), 'aria-label': t('rd.back.label') }, RD.ico('arrowl'), el('span.rd-tb-l', t('rd.back')));
    var title = el('div.rd-title', { lang: M.lang }, el('span.rd-t1', book.title), el('span.rd-t2', book.author));
    var pg = el('form.rd-pg', { role: 'search', 'aria-label': t('rd.page.go') });
    S.pgIn = el('input.rd-pgin', { type: 'number', min: '1', max: String(M.pages), 'aria-label': t('rd.page.input'), inputmode: 'numeric' });
    S.pgOf = el('span.rd-pgof', { 'aria-hidden': 'true' });
    pg.append(S.pgIn, S.pgOf);
    pg.addEventListener('submit', function (e) { e.preventDefault(); var n = parseInt(S.pgIn.value, 10); if (n >= 1) { RD.jumpPage(clamp(n, 1, S.eng.state().pages)); S.view.focus({ preventScroll: true }); } });
    var L = el('div.rd-grp.rd-g-l', back, el('span.rd-sep.rd-sep-t', { 'aria-hidden': 'true' }), title), C = el('div.rd-grp.rd-g-c', pg), Rg = el('div.rd-grp.rd-g-r');
    S.center = C; S.pgForm = pg;
    S.btn = {};
    function add(act, node) { S.btn[act] = node; Rg.appendChild(node); }
    function sep() { Rg.appendChild(el('span.rd-sep', { 'aria-hidden': 'true' })); }
    /* Single percent control (fixed page/comic only): no -/+ buttons; zoom is via Ctrl+wheel, +/-, Ctrl+0/9 and this menu. */
    if (M.kind !== 'reflow') {
      S.btn.zval = el('button.rd-tb.rd-zoom', { type: 'button', 'data-act': 'zval', 'aria-label': t('rd.zoom'), 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, el('span.rd-zv', t('rd.zoom.val', { pct: 100 })), RD.ico('chevd'));
      S.btn.zval.addEventListener('mouseenter', function () { ui.tipLater(S.btn.zval, function () { return el('span', t('rd.zoom.tip')); }, 'below'); });
      S.btn.zval.addEventListener('mouseleave', function () { ui.hideTip(); }); S.btn.zval.addEventListener('blur', function () { ui.hideTip(); });
      S.btn.zval.addEventListener('click', function () { ui.hideTip(); RD.zoomMenu(S.btn.zval); });
      S.zoomBtn = S.btn.zval; C.appendChild(S.btn.zval);
    }
    /* Highlight without a selection is an inline hint; Note without a selection is a page note. */
    var hintWrap = el('span.rd-hintwrap');
    S.btn.highlight = tbtn('highlight', RD.ico('marker'), 'rd.highlight', { onClick: function () { RD.highlightAction(); }, tip: 'rd.highlight.tip' });
    S.hlHint = el('span.rd-hint', { id: 'rd-hint-highlight', 'data-bs-hint': '', role: 'status', 'aria-live': 'polite', hidden: true }, t('rd.highlight.hint'));
    hintWrap.append(S.btn.highlight, S.hlHint);
    add('search', tbtn('search', RD.ico('search'), 'rd.search', { onClick: function () { RD.openPanel('search'); }, tip: 'rd.search.tip' }));
    Rg.appendChild(hintWrap);
    S.btn.note = tbtn('note', RD.ico('pagenote'), 'rd.note', { popup: 'dialog', onClick: function (b) { RD.noteAction(b); }, tip: 'rd.note.tip' });
    Rg.appendChild(S.btn.note);
    sep();
    add('panel', tbtn('panel', RD.ico('panel'), 'rd.panel', { toggle: true, onClick: function () { RD.togglePanel(); }, tip: 'rd.panel.tip' }));
    add('look', tbtn('look', RD.ico('aa'), 'rd.look', { toggle: true, popup: 'dialog', onClick: function (b) { RD.openLook(b); }, tip: 'rd.look.tip' }));
    sep();
    S.focusClock = el('span.rd-clock', { hidden: true, 'aria-hidden': 'true' }); Rg.appendChild(S.focusClock);
    add('full', tbtn('full', RD.ico('fullscreen'), 'rd.full', { toggle: true, onClick: function () { RD.toggleFull(); }, tip: 'rd.full.tip' }));
    add('more', tbtn('more', RD.ico('more'), 'rd.more', { popup: 'menu', nolabel: true, onClick: function (b) { RD.moreMenu(b); } }));
    bar.append(L, C, Rg);
    return bar;
  }

  /* ---------------------------------------------------------------- inline search
     The search bar opens in the MIDDLE slot of the toolbar: it does not cover the page and does not
     shift the layout. The magnifier closes it on a second click; on close focus returns to the magnifier.
     The result logic is in reader-panels.js (RD.searchFor / RD.searchStepHit). */
  RD.openSearch = function (q) {
    var S = RD.S; if (!S) return;
    if (S.searchOpen) return;
    S.searchOpen = true;
    if (S.btn.search) S.btn.search.setAttribute('aria-pressed', 'true');
    if (!S.searchForm) {
      S.searchInput = el('input.rd-sinput', { type: 'search', 'data-bs-search-input': '', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'rd-sres-list', 'aria-label': t('rd.search.label'), placeholder: t('rd.search.ph'), autocomplete: 'off', spellcheck: 'false' });
      /* Result list: a scrollable dropdown list under the search bar (reader-panels.js). */
      S.searchResults = el('div.rd-sres.ns-panel', { hidden: true, 'data-bs-search-results': '' });
      S.searchResults.addEventListener('mousedown', function (e) { e.preventDefault(); });
      S.searchCount = el('span.rd-scount', { 'data-bs-search-count': '', 'aria-live': 'polite', 'aria-atomic': 'true' });
      var prev = el('button.rd-tb', { type: 'button', 'data-bs-search-prev': '', 'aria-label': t('rd.search.prev') }, RD.ico('chevl'));
      var next = el('button.rd-tb', { type: 'button', 'data-bs-search-next': '', 'aria-label': t('rd.search.next') }, RD.ico('chevr'));
      var close = el('button.rd-tb', { type: 'button', 'data-bs-search-close': '', 'aria-label': t('rd.panel.close') }, RD.ico('x'));
      prev.addEventListener('click', function () { RD.searchStepHit(-1); });
      next.addEventListener('click', function () { RD.searchStepHit(1); });
      close.addEventListener('click', function () { RD.closeSearch(true); });
      var timer = 0;
      S.searchInput.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(function () { if (RD.searchFor) RD.searchFor(S.searchInput.value, { silent: true }); }, 120); });
      S.searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); if (RD.searchListOpen && RD.searchListOpen()) RD.searchListClose(); else RD.closeSearch(true); return; }
        if (RD.searchListKey && RD.searchListKey(e)) { e.preventDefault(); e.stopPropagation(); }
      });
      S.searchInput.addEventListener('blur', function (e) { if (!S.searchForm.contains(e.relatedTarget) && RD.searchListClose) RD.searchListClose(); });
      S.searchForm = el('form.rd-search', { role: 'search', 'data-bs-search-bar': '', 'aria-label': t('rd.search.label') }, el('span.rd-sfield', S.searchInput, S.searchCount), prev, next, close, S.searchResults);
      S.searchForm.addEventListener('submit', function (e) { e.preventDefault(); RD.searchStepHit(1); });
    }
    S.center.textContent = '';
    S.center.appendChild(S.searchForm);
    if (typeof q === 'string') { S.searchInput.value = q; if (RD.searchFor) RD.searchFor(q); }
    RD.updateSearchBar();
    setTimeout(function () { S.searchInput.focus(); S.searchInput.select(); }, 0);
  };
  RD.closeSearch = function (restore) {
    var S = RD.S; if (!S || !S.searchOpen) return;
    S.searchOpen = false;
    if (RD.searchListClose) RD.searchListClose();
    if (S.btn.search) S.btn.search.setAttribute('aria-pressed', 'false');
    S.center.textContent = '';
    S.center.appendChild(S.pgForm); if (S.zoomBtn) S.center.appendChild(S.zoomBtn);
    if (RD.clearFindUi) RD.clearFindUi();
    if (restore && S.btn.search) S.btn.search.focus();
    RD.updateSearchBar();
  };
  RD.updateSearchBar = function () {
    var S = RD.S; if (!S || !S.searchCount || !RD.searchState) return;
    var st = RD.searchState();
    S.searchCount.textContent = !st.q ? '' : t('rd.search.count', { count: st.hits });
  };
  RD.highlightAction = function () {
    var S = RD.S, sel = window.getSelection();
    if (!sel || sel.isCollapsed || !S.selShown) { RD.showHighlightHint(); return; }
    RD.addHl(RD.COLORS[0]);
  };
  RD.showHighlightHint = function () {
    var S = RD.S; if (!S || !S.hlHint) return;
    S.hlHint.hidden = false;
    S.btn.highlight.setAttribute('aria-describedby', 'rd-hint-highlight');
    clearTimeout(S.hintTimer);
    S.hintTimer = setTimeout(function () { S.hlHint.hidden = true; S.btn.highlight.removeAttribute('aria-describedby'); }, 3000);
  };
  RD.noteAction = function () {
    var S = RD.S, sel = window.getSelection();
    if (!sel || sel.isCollapsed || !S.selShown) { RD.openPageNote(S.btn.note); return; }
    RD.noteHere();
  };

  function buildFoot() {
    var S = RD.S, f = el('footer.rd-foot');
    S.hBack = el('button.rd-hbtn', { type: 'button', 'aria-label': t('rd.hist.back'), disabled: true }, RD.ico('arrowl'));
    S.hFwd = el('button.rd-hbtn', { type: 'button', 'aria-label': t('rd.hist.fwd'), disabled: true }, RD.ico('arrowr'));
    S.hBack.addEventListener('click', function () { RD.histBack(); }); S.hFwd.addEventListener('click', function () { RD.histFwd(); });
    S.fChap = el('span.rd-fchap', { lang: S.M.lang }); S.fPage = el('span.rd-fpage'); S.fLeft = el('span.rd-fleft');
    var info = el('div.rd-info', el('span.rd-hist', S.hBack, S.hFwd), el('span.ns-pv', { title: t('ui.pv.tip') }, t('ui.pv')), S.fChap, el('span.rd-fsp'), S.fLeft, S.fPage);
    S.fill = el('div.rd-fill'); S.ticks = el('div.rd-ticks', { 'aria-hidden': 'true' }); S.sparks = el('div.rd-sparks', { 'aria-hidden': 'true' }); S.knob = el('div.rd-knob', { 'aria-hidden': 'true' });
    S.track = el('div.rd-track', { role: 'slider', tabindex: '0', 'aria-label': t('rd.slider.label'), 'aria-orientation': 'horizontal', 'aria-valuemin': '1', 'aria-valuemax': '1', 'aria-valuenow': '1' }, el('div.rd-trough'), S.fill, S.ticks, S.sparks, S.knob);
    S.prev = el('div.rd-preview', { hidden: true, 'aria-hidden': 'true' });
    f.append(info, S.track, S.prev);
    wireSlider();
    return f;
  }

  function wireSlider() {
    var S = RD.S, drag = false, startPos = null;
    function ratioAt(e) { var r = S.track.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); }
    function pageFor(ratio) { var n = S.eng.state().pages; return clamp(Math.round(ratio * (n - 1)) + 1, 1, n); }
    function showPreview(e) {
      var r = S.track.getBoundingClientRect(), ratio = ratioAt(e), pgn = pageFor(ratio), th = S.eng.thumb ? S.eng.thumb(pgn) : null;
      if (!th) return; S.prev.hidden = false; S.prev.textContent = '';
      S.prev.append(el('div.rd-pv-pg', { lang: S.M.lang }, th.text ? el('span', th.text) : el('i.rd-pv-bars')), el('div.rd-pv-t', el('b', th.chapter || t('rd.pv.nochap')), el('span', t('rd.page.of', { page: pgn, pages: S.eng.state().pages }))));
      var pr = S.prev.getBoundingClientRect(), fr = S.foot.getBoundingClientRect();
      S.prev.style.left = clamp(e.clientX - fr.left - pr.width / 2, 0, fr.width - pr.width) + 'px';
    }
    S.track.addEventListener('pointerenter', showPreview); S.track.addEventListener('pointermove', function (e) { if (!drag) showPreview(e); });
    S.track.addEventListener('pointerleave', function () { if (!drag) S.prev.hidden = true; });
    /* Same as the product `ProgressTrack` behavior — while dragging only the
       preview changes (the page does not), a single jump on release; `pointercancel`
       releases the capture and does not change the page. */
    S.track.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return; drag = true; startPos = S.eng.pos(); S.track.setPointerCapture(e.pointerId); S.track.focus(); RD.beginJump = startPos; showPreview(e);
    });
    S.track.addEventListener('pointermove', function (e) { if (drag) showPreview(e); });
    function releaseCapture(e) { try { S.track.releasePointerCapture(e.pointerId); } catch (x) { /* no capture */ } }
    S.track.addEventListener('pointerup', function (e) {
      if (!drag) return; drag = false; S.prev.hidden = true; releaseCapture(e);
      S.eng.goPage(pageFor(ratioAt(e)), { instant: true }); RD.pushHist(startPos);
    });
    S.track.addEventListener('pointercancel', function (e) {
      if (!drag) return; drag = false; S.prev.hidden = true; releaseCapture(e);
    });
    /* Keyboard product contract: ArrowLeft/Right +-1, PageUp/Down +-10,
       Home/End to the ends. */
    S.track.addEventListener('keydown', function (e) {
      var st = S.eng.state(), n = st.pages, p = st.page, k = e.key, to = null;
      if (k === 'ArrowRight') to = p + 1; else if (k === 'ArrowLeft') to = p - 1;
      else if (k === 'PageUp') to = p - 10; else if (k === 'PageDown') to = p + 10;
      else if (k === 'Home') to = 1; else if (k === 'End') to = n; else return;
      e.preventDefault(); e.stopPropagation(); var from = S.eng.pos(); S.eng.goPage(clamp(to, 1, n), { instant: true }); if (Math.abs(to - p) > 1) RD.pushHist(from);
    });
  }

  /* Ticks (sections) and sparks (highlights with notes): on the progress bar */
  RD.updateTicks = function () {
    var S = RD.S, n = S.eng.state().pages; S.ticks.textContent = '';
    (S.eng.chapterStarts ? S.eng.chapterStarts() : []).forEach(function (c) { if (c.page > 1) S.ticks.appendChild(el('i', { style: { '--x': ((c.page - 1) / Math.max(1, n - 1) * 100).toFixed(2) } })); });
  };
  RD.updateSparks = function () {
    var S = RD.S; if (!S || !S.sparks) return; S.sparks.textContent = ''; var n = S.eng.state().pages;
    S.hls.forEach(function (h) { if (!h.note) return; var pg = RD.pageOfHl(h); if (pg) S.sparks.appendChild(el('i', { style: { '--x': ((pg - 1) / Math.max(1, n - 1) * 100).toFixed(2) } })); });
  };
  RD.pageOfHl = function (h) { var S = RD.S, a = RD.anchorOf(h); if (!a) return null; if (a.region) return a.region.page; return S.eng.pageOfUnit ? S.eng.pageOfUnit(a.segs[0].u, a.segs[0].a) : null; };

  /* ---------------------------------------------------------------- update loop (the engine calls it on every movement) */
  var saveTimer = 0, liveTimer = 0;
  RD.update = function () {
    var S = RD.S; if (!S || !S.eng || !S.ready) return;
    var st = S.eng.state(), pos = st.pos, ch = RD.chapterIndexAt(pos), M = S.M, chap = M.chapters[ch];
    var rg = st.range && st.range[1] > st.range[0] ? st.range : null;   // visible range in double page (2-3)
    S.pos = pos; S.cur = st;
    if (doc.activeElement !== S.pgIn) S.pgIn.value = String(st.page);
    S.pgIn.max = String(st.pages); S.pgOf.textContent = t('rd.page.total', { pages: st.pages });
    S.fChap.textContent = chap ? chap.title : ''; S.fPage.textContent = rg ? t('rd.page.range', { from: rg[0], to: rg[1], pages: st.pages }) : t('rd.page.of', { page: st.page, pages: st.pages });
    var left = RD.minutesLeft(); S.fLeft.textContent = left == null ? '' : left < 1 ? t('rd.left.lt1') : t('rd.left', { min: Math.round(left) });
    S.track.setAttribute('aria-valuemax', String(st.pages)); S.track.setAttribute('aria-valuenow', String(st.page));
    S.track.setAttribute('aria-valuetext', rg ? t('rd.slider.range', { from: rg[0], to: rg[1], pages: st.pages, chapter: chap ? chap.title : '—' }) : t('rd.slider.text', { page: st.page, pages: st.pages, chapter: chap ? chap.title : '—' }));
    var ratio = S.eng.progress ? S.eng.progress() : st.pages > 1 ? (st.page - 1) / (st.pages - 1) : 0;   // in continuous scroll the fraction within the page also flows
    S.foot.style.setProperty('--p', (ratio * 100).toFixed(2));
    RD.updateBm();
    RD.placeRibbon();
    RD.updateZoomLabel();
    RD.updatePageNoteMarker();
    S.hBack.disabled = !S.hist.back.length; S.hFwd.disabled = !S.hist.fwd.length;
    clearTimeout(saveTimer); saveTimer = setTimeout(RD.savePos, 250);
    clearTimeout(liveTimer); liveTimer = setTimeout(function () { S.live.textContent = (rg ? t('rd.live.range', { from: rg[0], to: rg[1], pages: st.pages, chapter: chap ? chap.title : '' }) : t('rd.live.page', { page: st.page, pages: st.pages, chapter: chap ? chap.title : '' })).replace(/\s+$/, ''); }, 450);
    if (RD.sessionTick) RD.sessionTick(st);
    if (RD.panelOnMove) RD.panelOnMove(ch);
  };
  /* In the paper-backed stage (flowing text) the ribbon sits at the stage corner (CSS). On a fixed page and in a comic the stage is a STAGE:
     the ribbon is attached to the top-right corner of the visible page box (the combined box of both pages in a double page); the edge margins are the same (10 from the right, -1 art pixel from the top).
     Product counterpart: `ribbonAnchor.ts`. */
  RD.placeRibbon = function () {
    var S = RD.S; if (!S || !S.ribbon) return;
    var rb = S.ribbon.style;
    if (S.M.kind === 'reflow') { rb.removeProperty('top'); rb.removeProperty('right'); return; }
    var sh = S.sheet.getBoundingClientRect(), px = parseFloat(getComputedStyle(root).getPropertyValue('--bs-px')) || 2, top = Infinity, right = -Infinity;
    S.view.querySelectorAll('.rd-fp').forEach(function (n) {
      var r = n.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0) || r.bottom <= sh.top || r.top >= sh.bottom || r.right <= sh.left || r.left >= sh.right) return;
      top = Math.min(top, Math.max(r.top, sh.top)); right = Math.max(right, Math.min(r.right, sh.right));
    });
    if (!isFinite(top) || !isFinite(right)) { rb.removeProperty('top'); rb.removeProperty('right'); return; }
    rb.top = (top - sh.top - px) + 'px'; rb.right = (sh.right - right + 10 * px) + 'px';
  };
  RD.savePos = function () {
    var S = RD.S; if (!S || !S.pos || !S.ready) return; var b = S.M.book, st = S.cur;
    BS.ls('rd.pos.' + b.id, JSON.stringify(S.pos)); BS.ls('lastBook', b.id);
    var ratio = S.eng && S.eng.progress ? S.eng.progress() : st.pages > 1 ? (st.page - 1) / (st.pages - 1) : 0; b.progress = Math.max(0, Math.min(1, ratio)); b.lastOpened = BS.data.today; b.page = Math.round(b.pages * b.progress);
  };
  RD.minutesLeft = function () {
    var S = RD.S, M = S.M, wpm = S.wpm || 230, pos = S.pos;
    if (!pos) return null;
    if (M.kind === 'reflow') {
      var u = M.units[pos.u], ch = M.chapters[u ? u.ch : 0]; if (!ch) return null;
      var endW = ch.end < M.units.length ? M.units[ch.end].cw : M.words, w = u ? u.cw + (u.text.length ? (pos.o / u.text.length) * u.wc : 0) : 0;
      return Math.max(0, (endW - w)) / wpm;
    }
    if (M.kind === 'fixed' && M.chapters.length) { var ci = RD.chapterIndexAt(pos); if (ci < 0) return null; return (M.chapters[ci].endPage - (pos.pg || 1) - (pos.f || 0)) * 280 / wpm; }
    return null;
  };

  /* ---------------------------------------------------------------- navigation (history: jumps are recorded, page turns are not) */
  RD.posEq = function (a, b) { if (!a || !b) return false; return a.u != null ? a.u === b.u && Math.abs((a.o || 0) - (b.o || 0)) < 40 : a.pg === b.pg; };
  RD.pushHist = function (from) {
    var S = RD.S; if (!from) return; var cur = S.eng.pos();
    if (RD.posEq(from, cur) || RD.posEq(from, S.hist.back[S.hist.back.length - 1])) return;
    S.hist.back.push(from); S.hist.fwd = []; if (S.hist.back.length > 50) S.hist.back.shift(); RD.update();
  };
  RD.jump = function (pos, opt) { var S = RD.S, from = S.eng.pos(); S.eng.goTo(pos, opt || {}); RD.pushHist(from); };
  RD.jumpPage = function (n) { var S = RD.S, from = S.eng.pos(); S.eng.goPage(n, { instant: true }); RD.pushHist(from); };
  RD.histBack = function () {
    var S = RD.S; if (!S.hist.back.length) return; var cur = S.eng.pos(), to = S.hist.back.pop(); S.hist.fwd.push(cur); S.eng.goTo(to, { instant: true }); RD.update(); BS.announce(t('rd.hist.went.back', { page: S.eng.state().page }));
  };
  RD.histFwd = function () {
    var S = RD.S; if (!S.hist.fwd.length) return; var cur = S.eng.pos(), to = S.hist.fwd.pop(); S.hist.back.push(cur); S.eng.goTo(to, { instant: true }); RD.update(); BS.announce(t('rd.hist.went.fwd', { page: S.eng.state().page }));
  };
  RD.goChapter = function (i) {
    var S = RD.S, c = S.M.chapters[i]; if (!c) return;
    RD.jump(S.M.kind === 'reflow' ? { u: c.u, o: 0 } : { pg: c.page, f: 0 }, {});
  };
  RD.goHl = function (h, opt) {
    var S = RD.S, a = RD.anchorOf(h); opt = opt || {};
    if (!a) { ui.toast(t('rd.hl.orphan')); return false; }
    var pos = a.region ? { pg: a.region.page, f: Math.max(0, a.region.y - 0.05) } : S.eng.posOfAnchor(a.segs[0]);
    if (opt.push === false) S.eng.goTo(pos, { instant: true, center: true }); else RD.jump(pos, { instant: true, center: true });
    if (opt.flash !== false) S.eng.flash(h);
    return true;
  };

  /* ---------------------------------------------------------------- page note marker
     A small marker sits in the top margin of a page that has a note; when the
     page changes it updates to that page's note. In the prototype notes are kept
     in memory only (demo); persistence is the product's job. */
  RD.updatePageNoteMarker = function () {
    var S = RD.S; if (!S || !S.pagemark || !S.eng) return;
    var page = S.eng.state().page;
    var notes = (S.pageNotes || []).filter(function (n) { return n.page === page; });
    S.pagemark.hidden = notes.length === 0;
  };

  /* ---------------------------------------------------------------- bookmarks */
  RD.updateBm = function () {
    var S = RD.S, st = S.cur; if (!st) return; var here = false;
    S.bm.forEach(function (b) { if (S.eng.pageOfPos(b.pos) === st.page) here = true; });
    S.bmHere = here; S.btn.bm.setAttribute('aria-pressed', here ? 'true' : 'false');
    S.btn.bm.setAttribute('aria-label', t(here ? 'rd.bm.remove' : 'rd.bm.add'));
    S.sheet.setAttribute('data-bm', here ? '1' : '0');
  };
  RD.toggleBookmark = function () {
    var S = RD.S, st = S.eng.state(), found = S.bm.filter(function (b) { return S.eng.pageOfPos(b.pos) === st.page; });
    if (found.length) { S.bm = S.bm.filter(function (b) { return found.indexOf(b) < 0; }); BS.announce(t('rd.bm.removed', { page: st.page })); }
    else { var ch = RD.chapterIndexAt(st.pos), c = S.M.chapters[ch]; S.bm.push({ id: 'bm' + Date.now(), pos: st.pos, page: st.page, chapter: c ? c.title : '', label: S.eng.snippet ? S.eng.snippet(st.pos) : '' }); BS.announce(t('rd.bm.added', { page: st.page })); if (!RD.reduced()) { S.sheet.setAttribute('data-bmfall', '1'); setTimeout(function () { S.sheet.removeAttribute('data-bmfall'); }, 600); } }
    jset('rd.bm.' + S.M.book.id, S.bm); RD.updateBm(); if (RD.panelRefresh) { RD.panelRefresh('bm'); RD.panelRefresh('thumbs'); }
  };

  /* ---------------------------------------------------------------- reading theme: quick button */
  /* "More": always Ambient sound, Focus session, Shortcuts (+ Region note on a fixed page); in a narrow layout the controls that drop off the bar also come here. */
  RD.moreMenu = function (btn) {
    var S = RD.S, over = [], rest = [], A = RD.audioState ? RD.audioState() : { kind: 'off' };
    function hidden(a) { var b = S.btn[a]; return !!b && b.offsetParent === null; }
    [['search', 'rd.search', 'rd.k.search.v'], ['highlight', 'rd.highlight', null], ['note', 'rd.note', 'rd.k.note.v'], ['full', 'rd.full', null]].forEach(function (x) { if (hidden(x[0])) over.push({ id: x[0], label: t(x[1]), hint: x[2] ? t(x[2]) : undefined }); });
    if (S.M.kind !== 'reflow') rest.push({ id: 'region', label: t('rd.region'), hint: S.ST.keys ? t('rd.k.region.key') : undefined });
    rest.push({ id: 'next', label: t('resume.leave') });
    rest.push({ id: 'amb', label: t('rd.amb'), hint: A.kind !== 'off' ? t('rd.state.on') : undefined }, { id: 'focus', label: t('rd.focus'), hint: S.sess ? t('rd.state.on') : undefined });
    var groups = []; if (over.length) groups.push({ radio: false, items: over }); groups.push({ radio: false, items: rest }, { radio: false, items: [{ id: 'help', label: t('rd.help'), hint: t('rd.k.help.v') }] });
    var mp = ui.menu(btn, groups, function (id) {
      setTimeout(function () {
        if (id === 'search') RD.openSearch(); else if (id === 'highlight') RD.highlightAction(); else if (id === 'note') RD.noteAction(S.btn.more); else if (id === 'full') RD.toggleFull();
        else if (id === 'region') RD.regionKey(); else if (id === 'next') RD.leaveNote(btn); else if (id === 'amb') RD.ambPopover(btn); else if (id === 'focus') RD.focusPopover(btn); else RD.helpDialog();
      }, 0);
    }, { label: t('rd.more'), returnTo: btn });
    mp.el.classList.add('rd-menu-plain');   // action menu: no checkbox mark (radio marks only in the percent list)
  };
  RD.cycleReadingTheme = function () {
    var list = BS.READING_THEMES, i = list.indexOf(BS.readingTheme), nx = list[(i + 1) % list.length];
    BS.set({ readingTheme: nx }); BS.announce(t('rd.rt.changed', { name: t('rt.' + nx) }));
  };

  /* ---------------------------------------------------------------- zoom
     The percent label is relative to "fit page" (100% = fit). Ctrl+wheel
     (a pinch also produces ctrlKey) zooms at the cursor and keeps the
     fractional in-page position; the plain wheel scrolls. Ctrl+0 fits the page,
     Ctrl+9 fits the width. Clicking the label opens the preset list. */
  RD.zoomPercent = function () {
    var S = RD.S; return S && S.eng && S.eng.zoomPercent ? S.eng.zoomPercent() : 100;
  };
  RD.updateZoomLabel = function () {
    var S = RD.S; if (!S || !S.btn || !S.btn.zval) return;
    var label = t('rd.zoom.val', { pct: RD.zoomPercent() }), zv = S.btn.zval.querySelector('.rd-zv');
    if (zv) zv.textContent = label;
    S.btn.zval.setAttribute('aria-label', t('rd.zoom') + ' · ' + label);
  };
  RD.zoomSetPercent = function (pct) {
    var S = RD.S; if (!S || !S.eng || !S.eng.setZoom) return;
    var fit = S.eng.fitZoom ? S.eng.fitZoom() : 1;
    S.eng.setZoom('custom', clamp((fit * pct) / 100, fit * 0.25, fit * 8));   /* 25%-800% (fit = 100%) */
    RD.updateZoomLabel();
  };
  /* Percent menu: Fit (Width / Page) + percent steps. The active one is marked; a single control, no -/+ buttons. */
  RD.zoomMenu = function (btn) {
    var S = RD.S; if (!S || !S.eng || !S.eng.setZoom) return;
    var pct = RD.zoomPercent(), fit = S.ST.fit, steps = [50, 67, 80, 100, 125, 150, 200, 300, 400];
    var fits = [{ id: 'width', label: t('rd.fit.width'), checked: fit === 'width', hint: t('rd.k.fitw.v') }, { id: 'page', label: t('rd.fit.page'), checked: fit === 'page', hint: t('rd.k.fitp.v') }];
    var pcts = steps.map(function (p) { return { id: 'z' + p, label: t('rd.zoom.val', { pct: p }), checked: fit === 'custom' && pct === p }; });
    ui.menu(btn, [{ id: 'fit', label: t('rd.zoom.fit'), items: fits }, { id: 'pct', label: t('rd.zoom.pct'), items: pcts }], function (id) {
      if (id === 'page' || id === 'width') { S.eng.setZoom(id); RD.updateZoomLabel(); }
      else RD.zoomSetPercent(parseInt(id.slice(1), 10));
    }, { label: t('rd.zoom'), returnTo: btn });
  };
  RD.zoomWheel = function (e) {
    var S = RD.S; if (!S || !S.ready || !S.eng || !S.eng.setZoom) return;
    if (S.M.kind === 'reflow' || !e.ctrlKey) return;
    var target = e.target;
    if (target && target.closest && target.closest('.rd-panel, .ns-pop, .rd-edit, .rd-search, .rd-note')) return;
    e.preventDefault();
    var z0 = S.eng.zoomNow ? S.eng.zoomNow() : 1;
    var fz = S.eng.fitZoom ? S.eng.fitZoom() : 1;
    var z1 = clamp(z0 * Math.exp(-e.deltaY * 0.0015), fz * 0.25, fz * 8);   /* infinite desk; 25%-800% */
    if (Math.abs(z1 - z0) < 1e-6) return;
    var page = target && target.closest && target.closest('.rd-fp-in');
    if (!page) { var ps = S.view.querySelectorAll('.rd-fp:not([hidden]) .rd-fp-in'); page = ps[ps.length - 1] || null; }
    var fx = 0.5, fy = 0.5;
    if (page) {
      var r0 = page.getBoundingClientRect();
      if (r0.width > 0 && r0.height > 0) { fx = clamp((e.clientX - r0.left) / r0.width, 0, 1); fy = clamp((e.clientY - r0.top) / r0.height, 0, 1); }
    }
    S.eng.setZoom('custom', z1);
    // Position kept: the same fraction stays under the cursor (+-1 px target).
    if (page) {
      var r1 = page.getBoundingClientRect(), sc = S.view.querySelector('.rd-fscroll');
      if (sc) { sc.scrollTop += (r1.top + fy * r1.height) - e.clientY; sc.scrollLeft += (r1.left + fx * r1.width) - e.clientX; }
    }
    RD.updateZoomLabel();
  };

  /* ---------------------------------------------------------------- quiet reading + full screen */
  /* Product setting is 2.5 s; it comes back on every >= 4 px pointer
     move, keyboard, focus inside the bar and touch. Does not retract when the setting is off. */
  RD.IDLE = 2500;
  var lastPointer = null;   /* last pointer point that woke it (cumulative >= 4 px threshold) */
  /* Quiet reading: OFF by default. Enabled from View; automatic in full screen and in a focus session. */
  RD.quietOn = function () { var S = RD.S; return !!S && (!!S.ST.quiet || S.root.getAttribute('data-full') === '1' || !!S.focusOn); };
  RD.wake = function () {
    var S = RD.S; if (!S || !S.root) return;
    S.root.removeAttribute('data-quiet');
    S.root.removeAttribute('data-hidecursor');
    clearTimeout(S.idleT);
    if (!RD.quietOn()) return;
    S.idleT = setTimeout(RD.goQuiet, RD.IDLE);
  };
  RD.goQuiet = function () {
    var S = RD.S; if (!S || !S.root) return;
    if (!RD.quietOn()) return;
    var busy = S.panel || S.lookPop || ui.hasPopover && ui.hasPopover() || doc.querySelector('.ns-pop') || doc.querySelector('.rd-search') || doc.querySelector('.rd-pagenote') || S.selShown || S.root.querySelector('.rd-bar :focus-visible') || S.dragging;
    if (busy) { S.idleT = setTimeout(RD.goQuiet, RD.IDLE); return; }
    S.root.setAttribute('data-quiet', '1'); S.root.setAttribute('data-hidecursor', '1');
  };
  RD.toggleFull = function (force) {
    var S = RD.S, v = force != null ? force : S.root.getAttribute('data-full') !== '1';
    S.root.setAttribute('data-full', v ? '1' : '0'); S.btn.full.setAttribute('aria-pressed', v ? 'true' : 'false');
    try { if (v && doc.documentElement.requestFullscreen && !doc.fullscreenElement) doc.documentElement.requestFullscreen().catch(function () { /* no permission: the page is still full surface */ }); else if (!v && doc.fullscreenElement) doc.exitFullscreen(); } catch (e) { /* ignore */ }
    if (v) { RD.closePanel(); S.root.setAttribute('data-quiet', '1'); S.root.setAttribute('data-hidecursor', '1'); } else RD.wake();
    BS.announce(t(v ? 'rd.full.on' : 'rd.full.off'));
    setTimeout(function () { S.eng.relayout && S.eng.relayout(); }, 30);
  };

  /* ---------------------------------------------------------------- misc: text settings -> CSS variables, repagination */
  RD.applySettings = function (relayout) {
    var S = RD.S, ST = S.ST, r = S.root, base = parseFloat(getComputedStyle(root).getPropertyValue('--bs-font-size-reading')) || 18;
    if (S.M.kind === 'reflow') r.style.setProperty('--bs-font-size-reading', (base + ST.step * 2) + 'px');
    r.style.setProperty('--rd-lh', String(ST.lh)); r.style.setProperty('--rd-padx', String(RD.MARGINS[ST.margin] || 14));
    r.setAttribute('data-measure', ST.measure || 'm');
    r.setAttribute('data-align', ST.align); r.setAttribute('data-hyph', ST.hyph ? '1' : '0'); r.setAttribute('data-font', ST.font);
    r.setAttribute('data-mode', ST.mode); r.setAttribute('data-strip', ST.strip ? '1' : '0'); r.setAttribute('data-warm', ST.warm ? '1' : '0');
    if (S.M.kind === 'fixed') S.M.rtl = !!ST.rtl;   // in a comic M.rtl comes from the book kind; on a fixed page from the setting (same key)
    if (relayout !== false && S.eng) {
      if (S.M.kind === 'fixed' && S.eng.setPageMode) S.eng.setPageMode();   // layout/scale/RTL: the page layout is rebuilt, the position is kept
      else if (S.eng.relayout) S.eng.relayout();
    }
  };
  RD.setSetting = function (k, v, relayout) {
    var S = RD.S;
    if (k === 'spread') { RD.setPageMode(v); return; }   // the old call form (boolean) also passes through here
    if (k === 'rtl') relayout = true;
    if (k === 'quiet') relayout = false;
    S.ST[k] = v;
    if (k === 'lh' || k === 'margin' || k === 'font' || k === 'measure') S.ST.preset = RD.presetOf(S.ST);   // the preset name derives from the layout
    RD.saveSettings(); RD.applySettings(relayout); if (k === 'quiet') RD.wake(); if (RD.panelRefresh) RD.panelRefresh('look');
  };

  /* ---------------------------------------------------------------- keyboard */
  function isField(n) { return n && n.closest && n.closest('input,textarea,select,[contenteditable="true"]'); }
  function onKey(e) {
    var S = RD.S; if (!S || !S.ready) return;
    var k = e.key, tgt = e.target, inView = S.view.contains(tgt) || tgt === doc.body;
    if (k === 'Escape') { if (doc.querySelector('.ns-pop')) return; if (S.panel) { e.preventDefault(); RD.closePanel(true); return; } if (S.selShown) { RD.hideSel(); return; } if (S.root.getAttribute('data-full') === '1') { RD.toggleFull(false); return; } if (S.regionMode) { RD.toggleRegion(false); return; } RD.wake('key'); return; }
    if (k === 'Tab' || k === 'Alt') { RD.wake('key'); }
    if (e.altKey && (k === 'ArrowLeft' || k === 'ArrowRight')) { e.preventDefault(); if (k === 'ArrowLeft') RD.histBack(); else RD.histFwd(); return; }
    /* F11 is a function key (outside the scope of WCAG 2.1.4): toggles full screen everywhere. */
    if (k === 'F11' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { e.preventDefault(); RD.toggleFull(); return; }
    /* T: Contents/panel. Works while focus is inside the panel too (no requirement to be inside the book); in a text input the letter is typed (WCAG 2.1.4: single-key toggle). */
    if (S.ST.keys && (k === 't' || k === 'T') && !e.ctrlKey && !e.metaKey && !e.altKey && !isField(tgt) && !doc.querySelector('dialog[open]')) { e.preventDefault(); RD.togglePanel(); return; }
    if ((e.ctrlKey || e.metaKey) && (k === 'f' || k === 'F')) { e.preventDefault(); RD.openSearch(); return; }
    if ((e.ctrlKey || e.metaKey) && (k === 'n' || k === 'N')) { e.preventDefault(); RD.noteHere(); return; }
    /* Ctrl + +/- zooms by steps ('+' also arrives on layouts that need Shift). */
    if ((e.ctrlKey || e.metaKey) && !e.altKey && S.M.kind !== 'reflow' && (k === '+' || k === '=' || k === '-')) { e.preventDefault(); RD.zoomStep(k === '-' ? -1 : 1); return; }
    /* Ctrl+0 fits the page, Ctrl+9 fits the width (in both settings). */
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && S.M.kind !== 'reflow') {
      if (k === '0') { e.preventDefault(); if (S.eng.setZoom) { S.eng.setZoom('page'); RD.updateZoomLabel(); } return; }
      if (k === '9') { e.preventDefault(); if (S.eng.setZoom) { S.eng.setZoom('width'); RD.updateZoomLabel(); } return; }
    }
    /* While the region keyboard frame is open the arrows move the frame (Shift: resize), Enter confirms; it shadows page turning. */
    if (S.regionMode && S.eng.regionKbdActive && S.eng.regionKbdActive() && !isField(tgt) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); S.eng.regionKbdMove(k, e.shiftKey); return; }
      if (k === 'Enter') { e.preventDefault(); S.eng.regionKbdCommit(); return; }
    }
    if (isField(tgt) || !inView && !(tgt.closest && tgt.closest('.rd-view'))) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    /* Page layout shortcuts (fixed page only): D toggles double, Shift+D continuous, S single.
       Single-key shortcuts do not work while that setting is off (WCAG 2.2 SC 2.1.4); the command palette path stays open. */
    if (S.M.kind === 'fixed' && S.ST.keys && (k === 'd' || k === 'D' || k === 's' || k === 'S')) {
      e.preventDefault();
      if (k === 's' || k === 'S') RD.setPageMode('single');
      else if (e.shiftKey) RD.setPageMode('continuous');
      else RD.setPageMode(RD.pageMode() === 'double' ? 'single' : 'double');
      return;
    }
    var sel = RD.selSegs && S.selShown;
    if (e.shiftKey && (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'ArrowDown' || k === 'ArrowUp') && S.M.kind !== 'comic' && !S.M.scan) { e.preventDefault(); RD.extendSel(k); return; }
    if (e.shiftKey && k === ' ') { e.preventDefault(); S.eng.prev(); return; }
    if (k === 'ArrowRight' || k === 'PageDown' || k === ' ' || k === 'ArrowDown') { if (k === 'ArrowDown' && S.M.kind === 'fixed' && S.M.kind !== 'comic') return; e.preventDefault(); if (S.focusOn && (k === 'ArrowDown')) { RD.rulerMove(1); return; } (k === 'ArrowRight' && S.M.rtl) ? S.eng.prev() : S.eng.next(); return; }
    if (k === 'ArrowLeft' || k === 'PageUp' || k === 'ArrowUp') { if (k === 'ArrowUp' && S.M.kind === 'fixed') return; e.preventDefault(); if (S.focusOn && k === 'ArrowUp') { RD.rulerMove(-1); return; } (k === 'ArrowLeft' && S.M.rtl) ? S.eng.next() : S.eng.prev(); return; }
    if (k === 'Home') { e.preventDefault(); RD.jumpPage(1); return; }
    if (k === 'End') { e.preventDefault(); RD.jumpPage(S.eng.state().pages); return; }
    /* Single-character shortcuts (?, +, -, T, B, N, 1-5): do not work while "Single-key shortcuts" is off (WCAG 2.1.4). */
    if (S.ST.keys && k === '?') { e.preventDefault(); RD.helpDialog(); return; }
    if (S.ST.keys && (k === '+' || k === '=') && S.M.kind !== 'reflow') { e.preventDefault(); RD.zoomStep(1); return; }
    if (S.ST.keys && k === '-' && S.M.kind !== 'reflow') { e.preventDefault(); RD.zoomStep(-1); return; }
    if (S.ST.keys && !e.shiftKey) {
      if (k >= '1' && k <= '5' && sel) { e.preventDefault(); RD.addHl(RD.COLORS[+k - 1]); return; }
      if ((k === 'n' || k === 'N') && sel) { e.preventDefault(); RD.noteHere(); return; }
      if (k === 'b' || k === 'B') { e.preventDefault(); RD.toggleBookmark(); return; }
      if ((k === 'r' || k === 'R') && S.M.kind !== 'reflow') { e.preventDefault(); RD.regionKey(); return; }
    }
  }

  /* ---------------------------------------------------------------- book card that cannot be opened
     Prototype sample only: `?view=reader&book=<id>&err=<code>`. Product counterpart `ReaderError.tsx`.
     The toolbar has only Back + title (a non-working button is not shown); the card is error-specific:
     for permanent errors (encrypted, multi-part, corrupt) there is NO "try again", for a missing file a relink path,
     for transient errors a reopen hint. The technical code is collapsed under "Technical detail". */
  var ERR = { 'encrypted-archive': ['permanent', 'rd.err.encrypted-archive'], 'missing-file': ['missing', 'rd.err.missing-file'], 'io-error': ['transient', 'rd.err.io-error'] };
  function renderError(c, book, code) {
    var info = ERR[code] || ERR['io-error'], kind = info[0];
    var back = el('a.rd-tb.rd-back', { href: BS.url('library'), 'aria-label': t('rd.back.label') }, RD.ico('arrowl'), el('span.rd-tb-l', t('rd.back')));
    var bar = el('header.rd-bar.ns-plate', { role: 'toolbar', 'aria-label': t('rd.bar.label') },
      el('div.rd-grp.rd-g-l', back, el('span.rd-sep.rd-sep-t', { 'aria-hidden': 'true' }), el('div.rd-title', el('span.rd-t1', book.title), el('span.rd-t2', book.author))));
    var hint = kind === 'permanent' ? null : el('p.rd-state-b', t(kind === 'missing' ? 'rd.err.hint.missing' : 'rd.err.hint.retry'));
    var card = el('div.rd-state', { role: 'alert', 'data-kind': kind },
      el('h1.rd-state-t', t('rd.err.title')), el('p.rd-state-b', t(info[1])), hint,
      el('div.rd-state-act', el('a.ns-btn.ns-btn-primary', { href: BS.url('library') }, t('rd.err.back'))),
      el('details.rd-state-det', el('summary', t('rd.err.details')), el('p.rd-state-c', t('rd.err.code', { code: code }))));
    var r = el('div.rd', { 'data-chrome': '1', 'data-panel': 'none', 'data-full': '0', 'data-failed': '1', lang: BS.lang },
      el('div.rd-strip', { 'aria-hidden': 'true' }),
      el('div.rd-stage', bar, el('div.rd-sheet', el('div.rd-view.rd-view-err', card))));
    c.body.appendChild(r);
    var focusBtn = card.querySelector('a.ns-btn'); if (focusBtn) focusBtn.focus({ preventScroll: true });
  }

  /* ---------------------------------------------------------------- render / destroy */
  BS.register('reader', {
    css: ['views/reader.css', 'views/ai.css'],
    chrome: 'bare',
    render: function (c) {
      loadOverlay();
      var p = c.params, book = bookFromParams(p);
      if (p.get('err')) { RD.S = null; renderError(c, book, p.get('err')); return; }   // book card that cannot be opened (prototype sample only)
      var M = RD.buildModel(book);
      var bmem = BS.bookTheme && BS.bookTheme.remember() ? BS.bookTheme.get(book.id) : null;   // layout and reading theme remembered per book (if on)
      var S = RD.S = { M: M, book: book, off: [], hist: { back: [], fwd: [] }, ready: false, panel: null, ST: RD.loadSettings(bmem), bm: jget('rd.bm.' + book.id, []), wpm: jget('rd.wpm', 230), ctx: c, hls: [], paintedUnits: [] };
      if (M.kind === 'fixed') M.rtl = !!S.ST.rtl;   // fixed-page direction from the setting; in a comic from the book kind (manga)
      var qHl = p.get('hl'), qPos = p.get('pos'), qMode = p.get('mode'), qLayout = p.get('layout');
      if (qMode === 'scroll' || qMode === 'paged') S.ST.mode = qMode;
      if (qLayout === 'single' || qLayout === 'double' || qLayout === 'continuous') S.ST.spread = qLayout;   // view-local only (not persistent); screenshot/test parameter
      BS.setBookScope(BS.bookTheme && BS.bookTheme.remember() ? book.id : null, bmem && bmem.rt);   // reading theme: book scope (if remembering is on)
      if (p.get('warm') === '1') S.warmForce = true;
      var r = S.root = el('div.rd', { 'data-engine': M.kind, 'data-chrome': '1', 'data-panel': 'none', 'data-full': '0', lang: BS.lang });
      S.strip = el('div.rd-strip', { 'aria-hidden': 'true' });
      S.stage = el('div.rd-stage');
      S.bar = buildBar();
      /* Command palette: page layout commands (fixed page only). Titles exist in both dictionaries; keys are only a hint. */
      if (M.kind === 'fixed' && BS.commands) {
        [['single', ['s']], ['double', ['d']], ['continuous', ['shift', 'd']]].forEach(function (cm) {
          BS.commands.register({ id: 'read.layout.' + cm[0], group: 'reading', title: 'rd.layout.' + cm[0], keys: cm[1],
            when: function () { var X = RD.S; return !!(X && X.ready && X.M.kind === 'fixed'); },
            run: function () { RD.setPageMode(cm[0]); } });
        });
      }
      S.sheet = el('div.rd-sheet', { 'data-bm': '0' });
      S.view = el('div.rd-view', { tabindex: '0', role: 'document', lang: M.lang, 'aria-label': t('rd.text.label', { title: book.title }), 'data-lang': M.lang });
      S.pagemark = el('button.rd-pagemark', { type: 'button', 'data-bs-page-note-marker': '', hidden: true, 'aria-label': t('rd.pagenote.open'), 'aria-haspopup': 'dialog' }, RD.ico('pagenote'));
      S.pagemark.addEventListener('click', function () { RD.openPageNote(S.pagemark); });
      S.pageNotes = [];
      S.scanBar = el('div.rd-scanbar', { hidden: true, role: 'note' }, RD.ico('region'), el('span', t('rd.scan.info')), el('button.ns-btn.ns-btn-plate.rd-scanbtn', { type: 'button', onclick: function () { RD.toggleRegion(); } }, t('rd.region')));
      /* Bookmark: a ribbon button at the top-right corner of the page (B key, the same record as Panel > Bookmarks). */
      S.btn.bm = S.ribbon = el('button.rd-bmtab', { type: 'button', 'data-act': 'bm', 'aria-pressed': 'false', 'aria-label': t('rd.bm.add') }, el('i.rd-ribbon-i', { 'aria-hidden': 'true' }));
      S.btn.bm.addEventListener('mouseenter', function () { ui.tipLater(S.btn.bm, function () { return el('span', t('rd.bm.tip')); }, 'below'); });
      S.btn.bm.addEventListener('mouseleave', function () { ui.hideTip(); }); S.btn.bm.addEventListener('blur', function () { ui.hideTip(); });
      S.btn.bm.addEventListener('click', function () { ui.hideTip(); RD.toggleBookmark(); });
      S.sheet.append(S.scanBar, S.ribbon, S.view);
      S.sheet.appendChild(S.pagemark);
      S.foot = buildFoot();
      S.live = el('div.rd-live', { 'aria-live': 'polite', 'aria-atomic': 'true' });
      S.selBar = null;
      S.stage.append(S.bar, S.sheet, S.foot, S.live);
      S.panelHost = el('aside.rd-panelhost', { hidden: true });
      r.append(S.strip, S.stage, S.panelHost);
      c.body.appendChild(r);
      RD.applySettings(false);
      var eng = RD.engines[M.kind === 'reflow' ? 'reflow' : 'fixed'];
      S.eng = eng.create(S); eng.mount && 0;
      RD.indexHl();
      S.eng.mount(S.view);
      S.ready = true;
      // start position: URL ?pos -> saved position -> book progress
      var saved = jget('rd.pos.' + book.id, null), start = null, resumed = false;
      if (qPos && S.eng.parsePos) start = S.eng.parsePos(qPos);
      else if (saved) { start = saved; resumed = true; }
      else if (book.progress > 0 && book.progress < 1 && S.eng.posOfRatio) { start = S.eng.posOfRatio(book.progress); resumed = true; }
      if (start) S.eng.goTo(start, { instant: true, silent: true });
      S.eng.afterLayout && S.eng.afterLayout();
      RD.updateTicks(); RD.updateSparks(); RD.update();
      if (qHl) { var hh = BS.data.highlights.filter(function (x) { return x.id === qHl; })[0]; if (hh && hh.book === book.id) { setTimeout(function () { RD.goHl(hh, { push: false }); }, 60); } }
      else if (resumed && S.eng.hereMark && start && start.u != null && (start.u > 0 || start.o > 10)) setTimeout(function () { S.eng.hereMark(start); }, 80);
      if (qHl) BS.setParams({ hl: null });
      // events
      on(doc, 'keydown', onKey);
      on(r, 'pointermove', function (e) {
        var rect = S.stage.getBoundingClientRect();
        var moved = lastPointer === null ? Infinity : Math.hypot(e.clientX - lastPointer.x, e.clientY - lastPointer.y);
        if (moved >= 4) { lastPointer = { x: e.clientX, y: e.clientY }; RD.wake(); }
        if (e.clientY > rect.bottom - 40) S.root.setAttribute('data-foot', '1'); else S.root.removeAttribute('data-foot');
      });
      on(S.view, 'scroll', function () { RD.placeRibbon(); }, true);
      on(window, 'resize', function () { RD.placeRibbon(); });
      on(S.bar, 'focusin', function () { RD.wake(); });
      on(doc, 'touchstart', function () { RD.wake(); }, { passive: true });
      on(r, 'pointerdown', function () { RD.wake(); });
      on(r, 'wheel', function () { RD.wake('wheel'); }, { passive: true });
      /* Ctrl+wheel zooms (reader only; the plain wheel scrolls).
         `passive:false` — preventDefault is called only on an event with ctrlKey. */
      on(S.view, 'wheel', function (e) { RD.zoomWheel(e); }, { passive: false });
      on(doc, 'bs:change', function (e) { var ch = e.detail.changed || []; if (ch.indexOf('lang') >= 0) { RD.savePos(); BS.mount(); } });
      on(doc, 'fullscreenchange', function () { if (!doc.fullscreenElement && S.root.getAttribute('data-full') === '1') RD.toggleFull(false); });
      RD.wire && RD.wire();
      RD.returnInit && RD.returnInit();
      RD.wake('start');
      S.view.focus({ preventScroll: true });
      if (resumed && !qHl && start && ((start.u != null && (start.u > 0 || start.o > 10)) || (start.pg || 1) > 1)) { RD.returnSlip ? RD.returnSlip(true) : ui.toast(t('rd.resumed')); }
      /* Query parameters (prototype only; the view's screenshots are tied to them).
         All of them are VIEW-LOCAL: they do not write to localStorage (a screenshot parameter does not change
         persistent state; running again in the same context gives the same result).
         rt=<reading theme> overrides the book scope only in the view (BS.setBookScope writes no persistence);
         sel=1 samples the selection bar (optional selu/sela/selb unit/start/end);
         note=1 opens the page note box (RD.demoNote: the record is NOT PERSISTENT, marked _demo);
         panel=<name> is validated (RD.PANELS). */
      var qRt = p.get('rt'), qPanel = p.get('panel');
      if (qRt && BS.READING_THEMES && BS.READING_THEMES.indexOf(qRt) >= 0 && BS.setBookScope) {
        BS.setBookScope(BS.bookScope || book.id, qRt);
      }
      if (p.get('sel') === '1' && RD.demoSel) setTimeout(function () { RD.demoSel(p.get('selu'), p.get('sela'), p.get('selb')); }, 80);
      if (p.get('note') === '1' && RD.demoNote) setTimeout(function () { RD.demoNote(); }, p.get('sel') === '1' ? 240 : 120);
      if (qPanel && RD.PANELS && RD.PANELS.indexOf(qPanel) >= 0) RD.openPanel(qPanel, { silent: true });
      if (p.get('q') && RD.searchFor) RD.searchFor(p.get('q'));
    },
    destroy: function () {
      var S = RD.S; if (!S) return;
      RD.savePos(); clearTimeout(S.idleT); clearTimeout(saveTimer); clearTimeout(liveTimer);
      if (RD.extrasStop) RD.extrasStop();
      S.off.forEach(function (o) { o[0].removeEventListener(o[1], o[2], o[3]); });
      if (S.eng && S.eng.destroy) S.eng.destroy();
      if (doc.fullscreenElement) { try { doc.exitFullscreen(); } catch (e) { /* ignore */ } }
      try { if (window.CSS && CSS.highlights) { CSS.highlights.delete('rd-find'); CSS.highlights.delete('rd-find-cur'); CSS.highlights.delete('rd-arrive'); } } catch (e) { /* no support */ }
      if (BS.closeAllPopovers) BS.closeAllPopovers(); ui.hideTip(); RD.S = null;
    },
  });
})();
