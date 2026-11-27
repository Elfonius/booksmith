/* views/palette.js — Command palette (Ctrl+K) and the BS.commands registration API. Classic script; loaded via the manifest after app.js.
   Registration: BS.commands.register({ id, group, title, args?, kw?, kwText?, keys?, hint?, when?, run, hidden?, listOnEmpty? })
     group    : one of BS.commands.groups (go, library, reading, notes, appearance, language, ai, settings, help)
     title    : i18n key or () -> key. args: () -> {param} object (BS.t parameters)
     kw       : key; kwText: () -> plain text (e.g. book author, highlights). Both are searched in two languages (pal.k.* and title)
     keys     : key tokens ['ctrl','k'], ['alt','left'], ['/'] ... only for hints and the "Keyboard shortcuts" list.
                The real key binding stays in the view's own code; the palette does not call it, it only runs the same action.
     hint     : () -> key or null (e.g. 'pal.current')
     when     : () -> bool. If false the command is absent from the list and does not run (e.g. reader commands in the library).
     hidden   : not shown in the list (shown in the shortcut list). listOnEmpty:false -> shown only while there is a search query.
   BS.commands.source(fn): dynamic commands (books) — fn() -> array of commands.
   Palette: native <dialog> (showModal): focus trap, Esc closes and returns focus to the previous element. ARIA combobox + listbox
   (aria-activedescendant, aria-selected, aria-live result count). Search: BS.fold; matching letters are highlighted in the title. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document;
  var GROUPS = ['go', 'library', 'reading', 'notes', 'appearance', 'language', 'ai', 'settings', 'help'];
  var RECENT_KEY = 'pal.recent', RECENT_MAX = 5;
  var SYM = { left: '←', right: '→', up: '↑', down: '↓' };
  var NAMED = ['ctrl', 'alt', 'shift', 'space', 'home', 'end', 'pgup', 'esc', 'enter'];

  /* palette.css is linked only once (independent of the view files; the palette is used in every view) */
  if (!doc.querySelector('link[data-pl-css]')) doc.head.appendChild(el('link', { rel: 'stylesheet', href: 'views/palette.css', 'data-pl-css': '' }));

  /* ---------------------------------------------------------------- registration API */
  var cmds = {}, order = [], sources = [];
  function res(v) { return typeof v === 'function' ? v() : v; }
  function usable(c) { try { return !c.when || !!c.when(); } catch (e) { return false; } }
  function recentIds() { try { var v = JSON.parse(BS.ls(RECENT_KEY) || '[]'); return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string'; }) : []; } catch (e) { return []; } }
  function remember(id) { BS.ls(RECENT_KEY, JSON.stringify([id].concat(recentIds().filter(function (x) { return x !== id; })).slice(0, RECENT_MAX))); }

  BS.commands = {
    groups: GROUPS,
    register: function (c) {
      if (!c || !c.id || typeof c.run !== 'function') throw new Error('commands.register: id and run are required');
      if (!cmds[c.id]) order.push(c.id);
      cmds[c.id] = c; return c;
    },
    unregister: function (id) { delete cmds[id]; order = order.filter(function (x) { return x !== id; }); },
    source: function (fn) { sources.push(fn); },
    all: function () {
      var out = order.map(function (id) { return cmds[id]; });
      sources.forEach(function (fn) { try { (fn() || []).forEach(function (c) { out.push(c); }); } catch (e) { console.error(e); } });
      return out;
    },
    available: function () { return BS.commands.all().filter(function (c) { return !c.hidden && usable(c); }); },
    run: function (id) {
      var c = BS.commands.all().filter(function (x) { return x.id === id; })[0];
      if (!c || !usable(c)) return false;
      remember(id); c.run(); return true;
    },
  };

  /* ---------------------------------------------------------------- shared helpers */
  function rd() { var R = BS.rd; return R && R.S && R.S.ready ? R.S : null; }
  function readyWhen() { return !!rd(); }
  function ctxGroup() { return BS.view === 'reader' ? 'reading' : BS.view === 'library' ? 'library' : null; }
  /* View transition. Within the same view no new history entry is added (only the URL is updated and the view is redrawn). */
  function go(view, extra) {
    if (BS.view === view) { BS.setParams(extra || {}); return BS.mount(); }
    BS.view = view;
    var href = BS.url(view, extra);
    try { history.pushState(null, '', href); } catch (e) { location.href = href; return Promise.resolve(); }
    return BS.mount();
  }
  function titleOf(c) { return t(res(c.title), c.args ? c.args() : undefined); }
  function hintOf(c) { var k = c.hint ? res(c.hint) : null; return k ? t(k) : ''; }
  /* Search text: the title and keywords are collected in BOTH languages (EN and TR dictionaries); "isik" finds both TR and EN. */
  function kwOf(c) {
    var d = BS.i18n.dicts, parts = [];
    function both(k) { if (k) [d.en[k], d.tr[k]].forEach(function (x) { if (x) parts.push(x); }); }
    both(res(c.title)); both(res(c.kw));
    if (c.kwText) parts.push(String(res(c.kwText)));
    return BS.fold(parts.join(' '));
  }
  /* Letter-mapped folding: each character of the folded text remembers which code unit of the original text it came from (for highlighting). */
  function foldMap(s) {
    var f = '', map = [], i = 0;
    for (var ch of s) {
      var g = /\s/.test(ch) ? ' ' : BS.fold(ch);
      for (var k = 0; k < g.length; k++) { f += g.charAt(k); map.push(i); }
      i += ch.length;
    }
    return { f: f, map: map };
  }
  function subseq(hay, tok) {
    var pos = [], j = 0;
    for (var i = 0; i < hay.length && j < tok.length; i++) if (hay.charAt(i) === tok.charAt(j)) { pos.push(i); j++; }
    return j === tok.length ? pos : null;
  }
  /* One word: substring in the title (highest) > substring in a keyword > fuzzy in the title (letter order, at least 3 letters, within a narrow span).
     -1: no match. If fuzzy matching is loose everything matches everything; that is why the span is bounded. */
  function matchOne(tok, T, K, hits) {
    var i = T.f.indexOf(tok);
    if (i >= 0) { for (var k = 0; k < tok.length; k++) hits[T.map[i + k]] = true; return 100 - Math.min(i, 60); }
    if (K.indexOf(tok) >= 0) return 40;
    if (tok.length >= 4) {
      var p = subseq(T.f, tok);
      if (p && p[p.length - 1] - p[0] <= tok.length + 1) { p.forEach(function (x) { hits[T.map[x]] = true; }); return 20 - (p[p.length - 1] - p[0] - tok.length + 1); }
    }
    return -1;
  }
  function keyLabel(k) { if (SYM[k]) return SYM[k]; if (NAMED.indexOf(k) >= 0) return t('pal.key.' + k); return k.toLocaleUpperCase(BS.lang); }
  function keyNodes(keys) {
    var out = [];
    keys.forEach(function (k, i) { if (i) out.push(el('span.pl-plus', { 'aria-hidden': 'true' }, '+')); out.push(el('kbd.pl-kbd', keyLabel(k))); });
    return out;
  }
  function highlight(s, hits) {
    var out = [], run = '', on = false;
    for (var i = 0; i < s.length; i++) {
      var m = !!hits[i];
      if (m !== on) { if (run) out.push(on ? el('mark.pl-mark', run) : run); run = ''; on = m; }
      run += s.charAt(i);
    }
    if (run) out.push(on ? el('mark.pl-mark', run) : run);
    return out;
  }

  /* ---------------------------------------------------------------- dynamic source: books ("Open: <book>") */
  BS.commands.source(function () {
    return BS.data.books.map(function (b) {
      return {
        id: 'book.' + b.id, group: 'library', title: 'pal.c.book', listOnEmpty: false,
        args: function () { return { title: b.title }; },
        kwText: function () { return [b.author, b.format, BS.data.highlightsOf(b.id).map(function (h) { return h.quote + ' ' + (h.note || ''); }).join(' ')].join(' '); },
        run: function () { BS.ls('lastBook', b.id); go('reader', { book: b.id }); },
      };
    });
  });

  /* ---------------------------------------------------------------- command inventory */
  function reg(c) { return BS.commands.register(c); }

  /* Add book: from every screen; the file picker is a prototype notice (product: the Library "Add book" flow). */
  reg({ id: 'act.add-book', group: 'library', title: 'pal.c.add', kw: 'pal.k.add', run: function () { ui.toast(t('onb.proto.picker')); } });
  reg({ id: 'act.add-folder', group: 'library', title: 'pal.c.add.folder', kw: 'pal.k.add.folder', run: function () { BS.portable.folderDialog(); } });

  /* Go: all views */
  [['library', 'pal.c.go.library', 'pal.k.library'], ['workshop', 'pal.c.go.workshop', 'pal.k.workshop'], ['collections', 'pal.c.go.collections', 'pal.k.collections'], ['notes', 'pal.c.go.notes', 'pal.k.notes'],
   ['bookmarks', 'pal.c.go.bookmarks', 'pal.k.bookmarks'], ['stats', 'pal.c.go.stats', 'pal.k.stats'],
   ['settings', 'pal.c.go.settings', 'pal.k.settings'], ['onboarding', 'pal.c.go.onboarding', 'pal.k.onboarding']].forEach(function (g) {
    reg({ id: 'go.' + g[0], group: 'go', title: g[1], kw: g[2], run: function () { if (g[0] === 'collections') go('library', { collection: 'first' }); else go(g[0]); } });   // Collections are "Shelves" in the library (product: Library · Shelves)
  });
  reg({ id: 'go.highlights', group: 'go', title: 'pal.c.go.highlights', kw: 'pal.k.highlights', run: function () { go('notes', { type: 'hl' }); } });
  reg({ id: 'go.reading', group: 'go', title: 'pal.c.go.reading', kw: 'pal.k.reading', run: function () { go('reader', { book: BS.ls('lastBook') || 'b01' }); } });

  /* Library: sorting, view, density, diorama, search. Preference keys are the library's own keys (lib.*). */
  ['recent', 'title', 'author', 'added', 'progress'].forEach(function (s) {
    reg({ id: 'lib.sort.' + s, group: 'library', title: 'pal.c.lib.sort', kw: 'pal.k.sort',
      args: function () { return { name: t('lib.sort.' + s) }; },
      hint: function () { return (BS.ls('lib.sort') || 'recent') === s ? 'pal.current' : null; },
      run: function () { BS.ls('lib.sort', s); go('library', { sort: s }); } });
  });
  ['shelf', 'grid', 'list'].forEach(function (m) {
    reg({ id: 'lib.mode.' + m, group: 'library', title: 'pal.c.lib.mode', kw: 'pal.k.view',
      when: function () { return m !== 'shelf' || BS.isSmithy(); },
      args: function () { return { name: t('lib.view.' + m) }; },
      hint: function () { return (BS.ls('lib.mode') || (BS.isSmithy() ? 'shelf' : 'grid')) === m ? 'pal.current' : null; },
      run: function () { BS.ls('lib.mode', m); go('library', { mode: m }); } });
  });
  ['comfortable', 'compact'].forEach(function (d) {
    reg({ id: 'lib.density.' + d, group: 'library', title: 'pal.c.lib.density', kw: 'pal.k.density',
      args: function () { return { name: t('lib.density.' + d) }; },
      hint: function () { return (BS.ls('lib.density') || 'comfortable') === d ? 'pal.current' : null; },
      run: function () { BS.ls('lib.density', d); go('library', { density: d }); } });
  });
  reg({ id: 'lib.scene.hide', group: 'library', title: 'lib.scene.hide', kw: 'pal.k.diorama', when: function () { return BS.isSmithy() && BS.params().get('scene') !== 'off'; },
    run: function () { go('library', { scene: 'off' }); } });
  reg({ id: 'lib.scene.show', group: 'library', title: 'lib.scene.show', kw: 'pal.k.diorama', when: function () { return BS.isSmithy() && BS.params().get('scene') === 'off'; },
    run: function () { go('library', { scene: null }); } });
  reg({ id: 'lib.search', group: 'library', title: 'pal.c.lib.search', kw: 'pal.k.search', keys: ['/'],
    run: function () {
      function focusSearch() { var i = doc.querySelector('.ns-topbar input[type=search]'); if (i) { i.focus(); i.select(); } }
      if (BS.view === 'library') focusSearch(); else go('library').then(focusSearch);
    } });

  /* Appearance: 4 app themes, 6 reading themes (including auto), language */
  BS.THEMES.forEach(function (th) {
    reg({ id: 'theme.' + th, group: 'appearance', title: 'pal.c.theme', kw: 'pal.k.theme',
      args: function () { return { name: t('theme.' + th) }; },
      hint: function () { return BS.theme === th ? 'pal.current' : null; },
      run: function () { BS.set({ theme: th }); } });
  });
  BS.READING_THEMES.concat(['auto']).forEach(function (rt) {
    reg({ id: 'rt.' + rt, group: 'appearance', title: 'pal.c.rt', kw: 'pal.k.rt',
      args: function () { return { name: t(rt === 'auto' ? 'rt.auto' : 'rt.' + rt) }; },
      hint: function () { return BS.rtChoice === rt ? 'pal.current' : null; },
      run: function () { BS.set({ readingTheme: rt }); } });
  });
  BS.i18n.langs.forEach(function (l) {
    reg({ id: 'lang.' + l, group: 'language', title: 'pal.c.lang', kw: 'pal.k.lang',
      args: function () { return { name: BS.i18n.names[l] }; },
      hint: function () { return BS.lang === l ? 'pal.current' : null; },
      run: function () { BS.set({ lang: l }); } });
  });

  /* Reader (only while the reader is open; calls the reader's own functions) */
  function stepNext(S) { return S.M.rtl ? 'prev' : 'next'; }
  reg({ id: 'read.next', group: 'reading', title: 'pal.c.read.next', kw: 'pal.k.next', keys: ['right'], when: readyWhen,
    run: function () { var S = rd(); S.eng[stepNext(S)](); } });
  reg({ id: 'read.prev', group: 'reading', title: 'pal.c.read.prev', kw: 'pal.k.prev', keys: ['left'], when: readyWhen,
    run: function () { var S = rd(); S.eng[stepNext(S) === 'next' ? 'prev' : 'next'](); } });
  reg({ id: 'read.first', group: 'reading', title: 'pal.c.read.first', kw: 'pal.k.first', keys: ['home'], when: readyWhen, run: function () { BS.rd.jumpPage(1); } });
  reg({ id: 'read.last', group: 'reading', title: 'pal.c.read.last', kw: 'pal.k.last', keys: ['end'], when: readyWhen,
    run: function () { BS.rd.jumpPage(rd().eng.state().pages); } });
  reg({ id: 'read.back', group: 'reading', title: 'pal.c.read.back', kw: 'pal.k.history', keys: ['alt', 'left'], when: readyWhen, run: function () { BS.rd.histBack(); } });
  reg({ id: 'read.fwd', group: 'reading', title: 'pal.c.read.fwd', kw: 'pal.k.history', keys: ['alt', 'right'], when: readyWhen, run: function () { BS.rd.histFwd(); } });
  reg({ id: 'read.bm', group: 'reading', title: function () { return rd() && rd().bmHere ? 'pal.c.read.bm.remove' : 'pal.c.read.bm.add'; }, kw: 'pal.k.bm', keys: ['b'],
    when: readyWhen, run: function () { BS.rd.toggleBookmark(); } });
  reg({ id: 'read.note', group: 'reading', title: 'pal.c.read.note', kw: 'pal.k.note', keys: ['ctrl', 'n'], when: readyWhen, run: function () { BS.rd.noteHere(); } });
  reg({ id: 'read.quote', group: 'reading', title: 'pal.c.read.quote', kw: 'pal.k.quote', when: readyWhen,
    run: function () {
      var S = rd(), sel = window.getSelection ? window.getSelection() : null, a = sel && sel.anchorNode;
      var node = a && (a.nodeType === 1 ? a : a.parentNode);
      var text = sel ? String(sel).trim() : '';
      if (!S || !text || !node || !S.view.contains(node)) { ui.toast(t('pal.noSel')); return; }
      BS.rd.copyText(t('rd.quote.fmt', { quote: text, author: S.book.author, book: S.book.title, page: S.eng.state().page }));
    } });
  reg({ id: 'read.rt', group: 'reading', title: 'pal.c.read.rt.next', kw: 'pal.k.rt', when: readyWhen, run: function () { BS.rd.cycleReadingTheme(); } });
  [['toc', 'pal.k.toc'], ['search', 'pal.k.search'], ['notes', 'pal.k.panel'], ['look', 'pal.k.font']].forEach(function (p) {
    reg({ id: 'read.panel.' + p[0], group: 'reading', title: 'pal.c.read.panel.' + p[0], kw: p[1], keys: p[0] === 'search' ? ['ctrl', 'f'] : undefined,
      when: readyWhen, run: function () { BS.rd.openPanel(p[0]); } });
  });
  reg({ id: 'read.panel.close', group: 'reading', title: 'pal.c.read.panel.close', kw: 'pal.k.panel', when: function () { return !!(rd() && rd().panel); }, run: function () { BS.rd.closePanel(true); } });
  reg({ id: 'read.focus', group: 'reading', title: function () { return rd() && rd().root.getAttribute('data-full') === '1' ? 'pal.c.read.focus.off' : 'pal.c.read.focus.on'; },
    kw: 'pal.k.focus', when: readyWhen, run: function () { BS.rd.toggleFull(); } });
  reg({ id: 'read.font.up', group: 'reading', title: 'pal.c.read.font.up', kw: 'pal.k.font', when: function () { var S = rd(); return !!S && BS.rd.STEPS.indexOf(S.ST.step) < BS.rd.STEPS.length - 1; },
    run: function () { var S = rd(), i = BS.rd.STEPS.indexOf(S.ST.step); BS.rd.setSetting('step', BS.rd.STEPS[i + 1]); } });
  reg({ id: 'read.font.down', group: 'reading', title: 'pal.c.read.font.down', kw: 'pal.k.font', when: function () { var S = rd(); return !!S && BS.rd.STEPS.indexOf(S.ST.step) > 0; },
    run: function () { var S = rd(), i = BS.rd.STEPS.indexOf(S.ST.step); BS.rd.setSetting('step', BS.rd.STEPS[i - 1]); } });
  reg({ id: 'read.zoom.in', group: 'reading', title: 'pal.c.read.zoom.in', kw: 'pal.k.zoom', keys: ['+'], when: function () { return !!(rd() && rd().M.kind !== 'reflow'); }, run: function () { BS.rd.zoomStep(1); } });
  reg({ id: 'read.zoom.out', group: 'reading', title: 'pal.c.read.zoom.out', kw: 'pal.k.zoom', keys: ['-'], when: function () { return !!(rd() && rd().M.kind !== 'reflow'); }, run: function () { BS.rd.zoomStep(-1); } });
  reg({ id: 'read.amb.on', group: 'reading', title: 'pal.c.read.amb.on', kw: 'pal.k.amb',
    when: function () { return !!rd() && BS.rd.audioState().kind === 'off'; },
    args: function () { var k = rd() ? rd().ST.ambPref || 'hearth' : 'hearth'; return { name: t('rd.amb.' + k) }; },
    run: function () { var S = rd(); BS.rd.audio.start(S.ST.ambPref || 'hearth'); } });
  reg({ id: 'read.amb.off', group: 'reading', title: 'pal.c.read.amb.off', kw: 'pal.k.amb',
    when: function () { return !!rd() && BS.rd.audioState().kind !== 'off'; }, run: function () { BS.rd.audio.stop(true); } });
  reg({ id: 'read.session.start', group: 'reading', title: 'pal.c.read.session.start', kw: 'pal.k.session',
    when: function () { return !!rd() && !rd().sess; }, run: function () { BS.rd.startSession(25, rd().ST.ambPref || 'hearth'); } });
  reg({ id: 'read.session.end', group: 'reading', title: 'pal.c.read.session.end', kw: 'pal.k.session',
    when: function () { return !!rd() && !!rd().sess; }, run: function () { BS.rd.endSession(true); } });
  reg({ id: 'ai.open', group: 'ai', title: 'pal.c.ai.open', kw: 'pal.k.ai', when: readyWhen, run: function () { BS.rd.openPanel('ai'); } });

  /* Notes: export (uses the real button and format tab in the Notes view), grouping, attention */
  function exportNotes(f) {
    go('notes').then(function () {
      var b = doc.querySelector('.nx-export'); if (b) b.click();
      var tab = doc.getElementById('nx-tab-' + f); if (tab) tab.click();
    });
  }
  [['markdown', 'pal.c.export.md'], ['json', 'pal.c.export.json'], ['csv', 'pal.c.export.csv']].forEach(function (f) {
    reg({ id: 'notes.export.' + f[0], group: 'notes', title: f[1], kw: 'pal.k.export', run: function () { exportNotes(f[0]); } });
  });
  [['all', 'nt.view.all'], ['book', 'nt.view.book'], ['meaning', 'nt.view.meaning']].forEach(function (g) {
    reg({ id: 'notes.grp.' + g[0], group: 'notes', title: 'pal.c.notes.grp', kw: 'pal.k.notes',
      args: function () { return { name: t(g[1]) }; },
      run: function () { BS.ls('nt.grp', g[0]); go('notes', { grp: g[0] }); } });
  });
  reg({ id: 'notes.attn', group: 'notes', title: 'pal.c.notes.attn', kw: 'pal.k.attn', run: function () { go('notes', { attn: '1' }); } });

  /* Settings: 8 tabs */
  ['appearance', 'language', 'reading', 'library', 'data', 'ai', 'a11y', 'about'].forEach(function (tab) {
    reg({ id: 'set.' + tab, group: 'settings', title: 'pal.c.set.tab', kw: 'pal.k.settings',
      args: function () { return { name: t('set.tab.' + tab) }; },
      run: function () { go('settings', { tab: tab }); } });
  });

  /* Help: keyboard shortcuts (generated from the command registry) and the palette itself (hidden; only in the shortcut list) */
  function openShortcuts() {
    var box = el('div.pl-kbox.ns-scroll');
    GROUPS.forEach(function (g) {
      var rows = BS.commands.all().filter(function (c) { return c.group === g && c.keys && c.keys.length; });
      if (!rows.length) return;
      var dl = el('dl.pl-dl');
      rows.forEach(function (c) { dl.append(el('dt', titleOf(c)), el('dd', keyNodes(c.keys))); });
      box.append(el('section.pl-ks', el('h3.pl-kh', t('pal.g.' + g)), dl));
    });
    box.append(el('p.pl-kn', t('pal.keys.note')));
    /* Own layout: heading · scrolling list · fixed close button (the sticky footer of ui.dialog would cover the list) */
    var prev = doc.activeElement, main = doc.getElementById('ns-main');
    var closeBtn = el('button.ns-btn.ns-btn-primary.pl-kclose', { type: 'button', onclick: function () { d.close(); } }, t('ui.close'));
    var d = el('dialog.pl-dialog.pl-kdlg.ns-panel', { 'aria-label': t('pal.c.help.keys') },
      el('div.pl-kwrap', el('h2.pl-ktitle', t('pal.c.help.keys')), box, el('div.pl-kfoot', closeBtn)));
    (doc.getElementById('ns-app') || doc.body).appendChild(d);
    d.addEventListener('keydown', function (e) {        // the keys of an open window do not reach the view underneath; Tab stays on the single button
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); d.close(); } else if (e.key === 'Tab') e.preventDefault();
    });
    d.addEventListener('close', function () {
      d.remove();
      if (prev && prev.isConnected && prev.focus) prev.focus(); else if (main) main.focus();
    });
    d.showModal(); closeBtn.focus();
  }
  reg({ id: 'help.keys', group: 'help', title: 'pal.c.help.keys', kw: 'pal.k.help', run: function () { openShortcuts(); } });
  reg({ id: 'help.palette', group: 'help', title: 'pal.c.help.palette', kw: 'pal.k.palette', keys: ['ctrl', 'k'], hidden: true, run: function () { openPalette(); } });

  /* ---------------------------------------------------------------- search and sections */
  function recentOf(avail) {
    return recentIds().map(function (id) { return avail.filter(function (c) { return c.id === id; })[0]; }).filter(Boolean);
  }
  function emptySections(avail) {
    var rec = recentOf(avail), rid = rec.map(function (c) { return c.id; }), cg = ctxGroup();
    var rest = avail.filter(function (c) { return c.listOnEmpty !== false && rid.indexOf(c.id) < 0; });
    var order = cg ? [cg].concat(GROUPS.filter(function (g) { return g !== cg; })) : GROUPS;
    var out = [];
    if (rec.length) out.push({ label: t('pal.recent'), items: rec.map(function (c) { return { cmd: c, hits: {} }; }) });
    order.forEach(function (g) {
      var items = rest.filter(function (c) { return c.group === g; }).map(function (c) { return { cmd: c, hits: {} }; });
      if (items.length) out.push({ label: t('pal.g.' + g), items: items });
    });
    return out;
  }
  function searchSections(tokens, avail) {
    var cg = ctxGroup(), hitsList = [];
    avail.forEach(function (c, n) {
      var T = foldMap(titleOf(c)), K = kwOf(c), hits = {}, s = 0;
      for (var k = 0; k < tokens.length; k++) { var v = matchOne(tokens[k], T, K, hits); if (v < 0) return; s += v; }
      if (cg && c.group === cg) s += 6;
      hitsList.push({ cmd: c, hits: hits, score: s, n: n });
    });
    hitsList.sort(function (a, b) { return b.score - a.score || a.n - b.n; });
    return [{ label: null, items: hitsList, showGroup: true }];
  }

  /* ---------------------------------------------------------------- palette dialog */
  var P = null, optSeq = 0;
  function idxOfEl(o) { for (var i = 0; i < P.items.length; i++) if (P.items[i].el === o) return i; return -1; }
  function setIdx(i) {
    if (!P) return;
    P.idx = i;
    P.items.forEach(function (x, j) { x.el.setAttribute('aria-selected', j === i ? 'true' : 'false'); });
    var cur = P.items[i];
    if (cur) { P.input.setAttribute('aria-activedescendant', cur.el.id); if (cur.el.scrollIntoView) cur.el.scrollIntoView({ block: 'nearest' }); }
    else P.input.removeAttribute('aria-activedescendant');
  }
  function optionEl(it, showGroup) {
    var c = it.cmd, o = el('div.pl-opt', { role: 'option', id: 'pl-o-' + (++optSeq), 'aria-selected': 'false', 'data-id': c.id });
    o.append(el('span.pl-l', highlight(titleOf(c), it.hits || {})));
    var h = hintOf(c); if (h) o.append(el('span.pl-h', h));
    if (showGroup) o.append(el('span.pl-g', t('pal.g.' + c.group)));
    if (c.keys && c.keys.length) o.append(el('span.pl-keys', keyNodes(c.keys)));
    o.addEventListener('mousemove', function () { var i = idxOfEl(o); if (i >= 0 && i !== P.idx) setIdx(i); });
    o.addEventListener('click', function () { runAt(idxOfEl(o)); });
    return o;
  }
  function renderList() {
    var raw = P.input.value, q = BS.fold(raw).trim(), tokens = q ? q.split(' ').filter(Boolean) : [];
    var secs = tokens.length ? searchSections(tokens, BS.commands.available()) : emptySections(BS.commands.available());
    var total = secs.reduce(function (n, s) { return n + s.items.length; }, 0);
    P.list.textContent = ''; P.items = [];
    if (!total) {
      P.list.hidden = true; P.empty.hidden = false; P.empty.textContent = '';
      P.input.setAttribute('aria-expanded', 'false'); P.input.removeAttribute('aria-activedescendant');
      P.empty.append(el('p.pl-eh', t('pal.empty.h', { q: raw.trim() })), el('p.pl-ep', t('pal.empty.p')),
        el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { P.input.value = ''; P.idx = 0; renderList(); P.input.focus(); } }, t('pal.empty.clear')));
      P.status.textContent = t('pal.none');
      return;
    }
    P.list.hidden = false; P.empty.hidden = true; P.input.setAttribute('aria-expanded', 'true');
    secs.forEach(function (s) {
      var host = P.list;
      if (s.label) {
        var gid = 'pl-gh-' + (++optSeq), grp = el('div.pl-group', { role: 'group', 'aria-labelledby': gid });
        grp.append(el('p.pl-gh', { id: gid, role: 'presentation' }, s.label));
        P.list.appendChild(grp); host = grp;
      }
      s.items.forEach(function (it) { var o = optionEl(it, s.showGroup); host.appendChild(o); P.items.push({ el: o, cmd: it.cmd }); });
    });
    P.idx = Math.max(0, Math.min(P.idx, P.items.length - 1));
    setIdx(P.idx);
    P.status.textContent = t('pal.count', { count: P.items.length });
  }
  function cycleFocus(back) {
    var f = Array.prototype.filter.call(P.dlg.querySelectorAll('input,button'), function (x) { return !x.closest('[hidden]'); });
    if (!f.length) return;
    var i = f.indexOf(doc.activeElement), n = f.length;
    f[back ? (i <= 0 ? n - 1 : i - 1) : (i < 0 || i >= n - 1 ? 0 : i + 1)].focus();
  }
  function onKey(e) {
    e.stopPropagation();                       // keys do not reach the view underneath (reader Esc, arrow keys, library shortcuts)
    if (e.isComposing || !P) return;
    var n = P.items.length;
    switch (e.key) {
      case 'Escape': e.preventDefault(); closePalette(false); break;
      case 'ArrowDown': e.preventDefault(); if (n) setIdx((P.idx + 1) % n); break;
      case 'ArrowUp': e.preventDefault(); if (n) setIdx((P.idx - 1 + n) % n); break;
      case 'PageDown': e.preventDefault(); if (n) setIdx(Math.min(n - 1, P.idx + 5)); break;
      case 'PageUp': e.preventDefault(); if (n) setIdx(Math.max(0, P.idx - 5)); break;
      case 'Enter': e.preventDefault(); runAt(P.idx); break;
      case 'Tab': e.preventDefault(); cycleFocus(e.shiftKey); break;
      default: break;
    }
  }
  function openPalette() {
    if (P) { closePalette(false); return; }
    if (doc.querySelector('dialog[open]')) return;     // does not open on top of another window if one is open
    BS.closeAllPopovers(); ui.hideTip();
    var prev = doc.activeElement;
    var input = el('input', { type: 'text', role: 'combobox', id: 'pl-input', 'aria-autocomplete': 'list', 'aria-expanded': 'true', 'aria-controls': 'pl-list',
      'aria-label': t('pal.input'), placeholder: t('pal.placeholder'), autocomplete: 'off', spellcheck: 'false' });
    var status = el('p.pl-status', { role: 'status', 'aria-live': 'polite' });
    var list = el('div.pl-list.ns-scroll', { role: 'listbox', id: 'pl-list', 'aria-label': t('pal.label') });
    var empty = el('div.pl-empty', { hidden: '' });
    var dlg = el('dialog.pl-dialog.ns-panel', { 'aria-label': t('pal.label') },
      el('div.pl-box', el('div.pl-search.ns-search', BS.themedIcon('search'), input), status, list, empty, el('p.pl-foot', t('pal.hint'))));
    (doc.getElementById('ns-app') || doc.body).appendChild(dlg);
    P = { dlg: dlg, input: input, status: status, list: list, empty: empty, prev: prev, items: [], idx: 0 };
    input.addEventListener('input', function () { P.idx = 0; renderList(); });
    dlg.addEventListener('keydown', onKey);
    dlg.addEventListener('click', function (e) { if (e.target === dlg) closePalette(false); });   // click on the backdrop
    dlg.showModal();
    renderList();
    input.focus();
  }
  /* silent: no focus restore (the command manages its own focus) */
  function closePalette(silent) {
    var p = P; if (!p) return; P = null;
    try { p.dlg.close(); } catch (e) { /* ignore */ }
    p.dlg.remove();
    if (silent) return;
    if (p.prev && p.prev.isConnected && p.prev.focus) p.prev.focus();
    else { var m = doc.getElementById('ns-main'); if (m) m.focus(); }
  }
  function runAt(i) {
    var it = P && P.items[i]; if (!it) return;
    var prev = P.prev, cmd = it.cmd;
    closePalette(true);
    remember(cmd.id);
    try { cmd.run(); } catch (err) { console.error(err); }
    /* If the command did not place focus: the previous element (if still attached) or the main area */
    setTimeout(function () {
      var a = doc.activeElement;
      if (!a || a === doc.body) {
        if (prev && prev.isConnected && prev.focus) prev.focus();
        else { var m = doc.getElementById('ns-main'); if (m) m.focus(); }
      }
    }, 0);
  }

  /* Ctrl+K / Cmd+K: opens; while the palette is open the same key closes it. In the capture phase: the view underneath does not see the key. */
  doc.addEventListener('keydown', function (e) {
    if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault(); e.stopPropagation();
      if (P) closePalette(false); else openPalette();
    }
  }, true);

  BS.palette = { open: openPalette, close: function () { closePalette(false); }, isOpen: function () { return !!P; }, shortcuts: openShortcuts };
})();
