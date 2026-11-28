/* views/library.js — Library. Registration: BS.register('library', ...). State is kept in the URL (mode, sort, density, kind, fmt, shelf, q, scene, state, stress, collection, series, sr).
   Features: shelf/grid/list, Turkish-folded search, sorting, density, kind chips + format/shelf filter, "Continue reading",
   quote of the day, "Up next" queue, reading time/last read on the book card, context menu, missing-file card, empty state, skeleton, keyboard (roving tabindex). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document;

  var SORTS = ['recent', 'title', 'author', 'added', 'progress'];
  var KINDS = ['all', 'book', 'manga', 'comic', 'article'];
  var FMTS = ['all', 'pdf', 'epub', 'cbz', 'cbr'];
  var SHELVES = ['all', 'reading', 'queued', 'toread', 'finished', 'dropped'];
  var MODES = ['shelf', 'grid', 'list'];
  var HL_KEY = { yellow: 'important', green: 'idea', blue: 'definition', pink: 'question', purple: 'quote' };

  var S = null;          // view state
  var R = {};            // DOM references
  var books = [], queue = [], shown = [], cleanups = [];
  /* Shelf scale: keeps the library at laptop density (~512 art px wide) across window sizes while preserving whole device pixels.
     n = round(shelf width [device px] / 512), clamped between d = round(2*dpr) and the max that still shows >= 1.5 rows.
     Product: libraryData.ts `shelfDevicePx`. */
  var SHELF_TARGET_W = 512, SHELF_MIN_ROWS = 1.5;
  function shelfDevicePx(w, h, dpr) {
    var d = Math.max(1, Math.round(2 * dpr));
    return Math.max(d, Math.min(Math.round(w * dpr / SHELF_TARGET_W), Math.floor(h * dpr / (112 * SHELF_MIN_ROWS))));
  }
  var CELL = 58, GUT = 24;   // shelf cell and edge-prop gutter (art pixels; matches library.css `.lib-rows` 24px gutter and Library.tsx)

  function pick(v, list, d) { return list.indexOf(v) >= 0 ? v : d; }
  function style() { return BS.isSmithy() ? 'smithy' : 'minimal'; }
  function mode() { return S.mode === 'shelf' && style() !== 'smithy' ? 'grid' : S.mode; }   // shelf only in Smithy

  /* ---------------------------------------------------------------- state + data */
  function initState(c) {
    var p = c.params, st = style();
    S = {
      mode: pick(p.get('mode') || BS.ls('lib.mode'), MODES, st === 'smithy' ? 'shelf' : 'grid'),
      sort: pick(p.get('sort') || BS.ls('lib.sort'), SORTS, 'recent'),
      density: pick(p.get('density') || BS.ls('lib.density'), ['comfortable', 'compact'], 'comfortable'),
      kind: pick(p.get('kind'), KINDS, 'all'), fmt: pick(p.get('fmt'), FMTS, 'all'), shelf: pick(p.get('shelf'), SHELVES, 'all'),
      q: p.get('q') || '', scene: p.get('scene') !== 'off', drawerOpen: p.get('drawer') ? p.get('drawer') === 'open' : BS.ls('lib.drawer') === 'open', state: pick(p.get('state'), ['ready', 'loading', 'empty'], 'ready'),
      stress: Math.min(2000, parseInt(p.get('stress'), 10) || 0),
      coll: p.get('collection') || null, series: p.get('series') || null, demoSeries: p.get('sr') === '1',
      sel: BS.ls('lastBook') || 'b01', focus: null, cols: 6,
    };
    var all = S.stress > BS.data.books.length ? BS.data.makeStress(S.stress) : BS.data.books.slice();
    if (S.demoSeries && BS.data.seriesDemo) all = all.concat(BS.data.seriesDemo());   // sample series (the default 33 books do not change)
    books = S.state === 'empty' ? [] : all;
    initShelves(p);
    queue = BS.data.queue.filter(function (id) { return books.some(function (b) { return b.id === id; }); });
    books.forEach(function (b) { if (!b._f) { var h = BS.data.highlightsOf(b.id).map(function (x) { return x.quote + ' ' + x.note; }).join(' '); b._f = BS.fold(b.title + ' ' + b.author + ' ' + b.format + ' ' + b.kind + ' ' + h); } });
  }
  function persist() { BS.ls('lib.mode', S.mode); BS.ls('lib.sort', S.sort); BS.ls('lib.density', S.density); }
  function urlState() { BS.setParams({ mode: S.mode, sort: S.sort === 'recent' ? null : S.sort, density: S.density === 'comfortable' ? null : S.density, kind: S.kind === 'all' ? null : S.kind, fmt: S.fmt === 'all' ? null : S.fmt, shelf: S.shelf === 'all' ? null : S.shelf, q: S.q || null, scene: S.scene ? null : 'off', collection: S.coll, series: S.series }); }
  function bookById(id) { for (var i = 0; i < books.length; i++) if (books[i].id === id) return books[i]; return null; }

  function derive() {
    var tokens = BS.fold(S.q).split(' ').filter(Boolean);
    var list = books.filter(function (b) {
      if (S.kind !== 'all' && b.kind !== S.kind) return false;
      if (S.fmt !== 'all' && b.format !== S.fmt) return false;
      if (S.shelf !== 'all' && b.shelf !== S.shelf) return false;
      if (S.coll) { var sc = shOf(S.coll); if (!sc || sc.books.indexOf(b.id) < 0) return false; }
      if (S.series && !(b.ser && b.ser.k === S.series)) return false;
      for (var i = 0; i < tokens.length; i++) if (b._f.indexOf(tokens[i]) < 0) return false;
      return true;
    });
    var by = {
      recent: function (a, b) { return (b.lastOpened || '').localeCompare(a.lastOpened || '') || BS.cmpTr(a.title, b.title); },
      title: function (a, b) { return BS.cmpTr(a.title, b.title); },
      author: function (a, b) { return BS.cmpTr(a.author, b.author) || BS.cmpTr(a.title, b.title); },
      added: function (a, b) { return b.added.localeCompare(a.added) || BS.cmpTr(a.title, b.title); },
      progress: function (a, b) { return (b.progress - a.progress) || BS.cmpTr(a.title, b.title); },
    }[S.sort];
    return list.sort(S.series ? function (a, b) { return a.ser.v - b.ser.v; } : by);   // volume order while a series is open (product: Rust natural order)
  }
  function activeFilters() { return (S.fmt !== 'all' ? 1 : 0) + (S.shelf !== 'all' ? 1 : 0); }

  /* ---------------------------------------------------------------- book item (the three view modes use the same DOM; CSS changes the layout) */
  function lab(s) { return BS.isSmithy() ? s.toLocaleUpperCase(BS.lang) : s; }   // correct dotted/dotless I: upper-casing on the app side (no CSS text-transform)
  function pctText(p) { return BS.fmt.pct(p); }
  function barEl(b, big) {
    var w = Math.round((big ? 62 : 38) * Math.min(1, b.progress)), fin = b.progress >= 1;
    return el('span.bk-bar' + (fin ? '.fin' : '') + (big ? '.big' : ''), { 'aria-hidden': 'true', style: { '--w': String(fin ? (big ? 62 : 28) : Math.max(3, w)) } }, el('i'));
  }
  function bookLabel(b) {
    var s = t('lib.book.aria', { title: b.title, author: b.author, kind: t('lib.kind1.' + b.kind), format: b.format.toUpperCase() });
    if (b.missing) return s + ', ' + t('lib.missing.badge');
    if (b.progress >= 1) return s + ', ' + t('lib.book.finished');
    return b.progress > 0 ? s + ', ' + t('lib.book.read', { pct: pctText(b.progress) }) : s;
  }
  function lastText(b) { return b.lastOpened ? t('lib.book.lastRead', { when: BS.fmt.rel(b.lastOpened) }) : t('lib.book.never'); }
  function timeText(b) { return b.minutes ? t('lib.book.time', { time: BS.fmt.duration(b.minutes) }) : ''; }

  function bookEl(b) {
    var started = b.progress > 0, fin = b.progress >= 1, inQ = queue.indexOf(b.id) >= 0;
    var item = el('div.bk' + (mode() === 'list' ? '.ns-plate' : ''), { role: 'listitem', 'data-id': b.id, 'data-kind': b.kind, 'data-missing': b.missing ? '1' : null, 'data-state': fin ? 'finished' : started ? 'reading' : 'new', 'data-selected': b.id === S.sel ? '1' : null, 'data-queued': inQ ? '1' : null });
    var cover = el('span.bk-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(b) } },
      el('span.bk-kind', { 'data-kind': b.kind }, el('span.bk-kind-t', t('lib.kind1.' + b.kind))),
      S.series && b.ser ? el('span.bk-vol', { title: t('series.vol', { n: BS.fmt.num(b.ser.v) }) }, BS.fmt.num(b.ser.v)) : null,   // volume number while a series is open
      fin && !b.missing && BS.workshopOn && BS.workshopOn() ? el('span.bk-stamp', { 'aria-hidden': 'true' }) : null,   // Workshop seal (absent with ?wk=off or when disabled in Settings)
      b.missing ? el('span.bk-warn', BS.icon('warn')) : null);
    var m = mode();   // no unnecessary elements: shelf only plaque, grid + meta, list + columns
    var meta = m === 'grid' ? el('span.bk-meta', el('span.bk-last', lastText(b)), timeText(b) ? el('span.bk-time', timeText(b)) : null) : null;
    var prog = started && m !== 'list' ? el('span.bk-prog', barEl(b, false), fin ? el('span.bk-seal', { title: t('lib.book.seal') }, BS.icon('check'), el('span.bk-seal-t', t('lib.book.finished'))) : el('span.bk-pct', pctText(b.progress))) : null;
    var plate = el('span.bk-plate.ns-plate', el('span.bk-title', b.title), el('span.bk-author', b.author), meta, prog,
      b.missing ? el('span.bk-miss', t('lib.missing.badge')) : null);
    var wide = m !== 'list' ? null : el('span.bk-wide',                                      // list mode only: columns
      el('span.bk-c-fmt', b.format.toUpperCase()), el('span.bk-c-type', t('lib.kind1.' + b.kind)),
      el('span.bk-c-prog', started ? [barEl(b, true), el('span.bk-pct', pctText(b.progress))] : el('span.bk-pct.faint', t('lib.book.new'))),
      el('span.bk-c-last', b.lastOpened ? BS.fmt.rel(b.lastOpened) : '—'), el('span.bk-c-time', b.minutes ? BS.fmt.duration(b.minutes) : '—'));
    var a = el('a.bk-link', { href: BS.url('reader', { book: b.id }), tabindex: '-1', 'aria-label': bookLabel(b) }, cover, plate, wide);
    item.appendChild(a);
    item.appendChild(el('button.bk-more', { type: 'button', tabindex: '-1', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': t('lib.menu.more', { title: b.title }) }, BS.icon('more')));
    if (b.missing) item.appendChild(el('button.bk-relink', { type: 'button', tabindex: '-1' }, t('lib.relink')));
    return item;
  }

  /* ---------------------------------------------------------------- list/shelf layout */
  /* Shelf grid: column count and gap are whole art pixels (FIT logic; in the real app ResizeObserver + virtualization sets the column count) */
  /* Shelf/grid scale (list is always 1). Returns whether it changed. Measured from the borderless outer box so scrollbar width does not jitter scale. */
  function applyScale() {
    var sc = R.scroll; if (!sc) return false;
    var m = mode(), r = sc.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, d = Math.max(1, Math.round(2 * dpr));
    var n = (m !== 'shelf' || !BS.isSmithy()) ? d : shelfDevicePx(r.width, r.height, dpr), px = n / dpr;
    var changed = px !== S.upx; S.upx = px;
    if (n === d) { sc.removeAttribute('data-scale'); sc.style.removeProperty('--bs-px'); } else { sc.setAttribute('data-scale', String(n)); sc.style.setProperty('--bs-px', px + 'px'); }
    return changed;
  }
  function unit() { return S.upx || BS.px; }
  function computeCols() {
    var sc = R.scroll; if (!sc || mode() !== 'shelf') return false;
    applyScale();
    var avail = sc.clientWidth / unit() - 2 * GUT, eff = CELL + (S.density === 'comfortable' ? 1 : 0);
    var n = Math.max(1, Math.floor(avail / eff)), gap = Math.max(0, Math.floor((avail - n * CELL) / (n + 1)));
    R.rows.style.setProperty('--n', n); R.rows.style.setProperty('--gap', gap);
    var changed = n !== S.cols; S.cols = n; return changed;
  }

  function renderBooks() {
    var m = mode(), box = R.rows; box.textContent = '';
    R.lib.setAttribute('data-mode', m); R.lib.setAttribute('data-density', S.density);
    R.scroll.classList.toggle('lib-board', m === 'shelf'); applyScale();
    box.classList.remove('lib-empty');
    if (S.state === 'loading') return renderSkeleton();
    var list = entries();
    if (!shown.length) return renderEmpty();
    if (m === 'list') box.appendChild(el('div.lib-listhead.ns-plate', { 'aria-hidden': 'true' }, el('span'), el('span', t('lib.col.title')), el('span.c-fmt', t('lib.col.format')), el('span.c-type', t('lib.col.type')), el('span.c-prog', t('lib.col.progress')), el('span.c-last', t('lib.col.last')), el('span.c-time', t('lib.col.time'))));
    // Windowing (first stage): first screen + 2 rows immediately, the rest piece by piece in idle time. On the shelf the unit is a row, elsewhere a book.
    var count = m === 'shelf' ? Math.ceil(list.length / S.cols) : list.length;
    var make = m === 'shelf' ? function (r) { var row = el('div.lib-row', { role: 'presentation' }); list.slice(r * S.cols, (r + 1) * S.cols).forEach(function (b) { row.appendChild(entryEl(b)); }); return row; } : function (i) { return entryEl(list[i]); };
    var first = m === 'shelf' ? Math.ceil(R.scroll.clientHeight / (112 * unit())) + 2 : m === 'list' ? 24 : 30, chunk = m === 'shelf' ? 8 : 40;
    fill(box, count, make, first, chunk);
    var items = links(), cur = null;
    items.forEach(function (a) { if (a.parentNode.getAttribute('data-id') === (S.focus || S.sel)) cur = a; });
    (cur || items[0]).tabIndex = 0;
  }
  var fillToken = 0, fillTimer = 0, fillState = null;
  function fill(box, count, make, first, chunk) {
    var token = ++fillToken, i = 0; clearTimeout(fillTimer);
    function step(n) { var frag = doc.createDocumentFragment(); for (var c = 0; c < n && i < count; c++, i++) frag.appendChild(make(i)); box.appendChild(frag); }
    step(first);
    fillState = { done: i >= count, t0: performance.now() };
    var st = fillState;
    function more() { if (token !== fillToken) return; if (i >= count) { st.done = true; st.ms = performance.now() - st.t0; return; } step(chunk); fillTimer = setTimeout(more, 0); }
    if (i < count) fillTimer = setTimeout(more, 0); else st.ms = 0;
    flushFill = function () { if (token === fillToken && i < count) { step(count - i); st.done = true; st.ms = performance.now() - st.t0; } };
  }
  var flushFill = function () {};

  function renderSkeleton() {
    var m = mode(), box = R.rows; box.setAttribute('aria-busy', 'true');
    box.appendChild(el('p.ns-sr', { role: 'status' }, t('lib.loading')));
    var n = m === 'list' ? 8 : m === 'shelf' ? Math.max(1, S.cols) * 3 : 14;
    var frag = doc.createDocumentFragment();
    function sk() { return el('div.bk.bk-skel', { 'aria-hidden': 'true' }, el('span.bk-cover.ns-skel'), el('span.bk-plate.ns-plate', el('span.bk-sk-l.ns-skel'), el('span.bk-sk-l.short.ns-skel'))); }
    if (m === 'shelf') { for (var r = 0; r < 3; r++) { var row = el('div.lib-row', { role: 'presentation' }); for (var i = 0; i < S.cols; i++) row.appendChild(sk()); frag.appendChild(row); } }
    else for (var j = 0; j < n; j++) frag.appendChild(sk());
    box.appendChild(frag);
  }

  function renderEmpty() {
    var box = R.rows, none = books.length > 0, lib = !none, sc = S.coll ? shOf(S.coll) : null, emptyShelf = none && sc && !sc.books.length && !S.q && !S.series;
    box.classList.add('lib-empty'); box.removeAttribute('aria-busy');
    var h = lib ? t('lib.empty.h') : (emptyShelf ? t('col.empty.h') : (S.q ? t('lib.none.h', { q: S.q }) : t('lib.none.hFilters')));
    var acts = lib
      ? [el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: pickerNote }, BS.themedIcon('plus', 'plus'), t('lib.add')), el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { BS.portable.folderDialog(); } }, t('lib.empty.folder'))]
      : emptyShelf ? [el('button.ns-btn.ns-btn-primary', { type: 'button', 'aria-haspopup': 'menu', onclick: function (ev) { addBooksMenu(ev.currentTarget, sc); } }, BS.icon('plus'), el('span', t('col.add')))]
      : [S.q ? el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { setQuery(''); R.input.focus(); } }, t('lib.none.clear')) : null,
        activeFilters() || S.kind !== 'all' ? el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: resetFilters }, t('lib.none.reset')) : null];
    // Empty library: NO strip (a full diorama is at the edge); cat + a single invitation + dashed "drop" area + primary plaque.
    // No results: lantern sprite (no art window needed).
    var card = el('div.lib-invite.ns-frame' + (lib ? '.lib-invite-empty' : ''), { role: 'status' },
      lib ? null : el('span.lib-invite-art', { 'aria-hidden': 'true', 'data-art': 'lantern', 'data-art-size': '14x30' }, BS.icon('search')),
      lib ? el('span.ns-anim.ns-anim-cat', { 'aria-hidden': 'true', style: { backgroundImage: 'url(../identity/art-v2/common/anim/anim-cat.png)', '--ns-anim-cycle': '2400ms' } }) : null, el('h2', h), el('p', lib ? t(BS.isSmithy() ? 'lib.empty.p' : 'lib.empty.p.minimal') : (emptyShelf ? t('col.empty.p') : t('lib.none.p'))),
      lib ? el('div.lib-drop', { 'data-testid': 'lib-drop' }, el('span.lib-drop-ic', { 'data-px': 'import', 'aria-hidden': 'true' }, BS.icon('shelf')), el('span', t('lib.drop.here')), el('span.lib-drop-fmt', t('lib.empty.formats'))) : null,
      el('div.lib-invite-row', acts));
    box.appendChild(card);
    var avail = R.scroll.clientWidth / BS.px; card.style.marginLeft = Math.max(0, Math.floor((avail - 250) / 2)) * BS.px + 'px';
  }

  /* ---------------------------------------------------------------- info cards: continue, quote of the day, up next */
  function resumeBook() { var o = books.filter(function (b) { return b.lastOpened && b.progress < 1 && !b.missing; }).sort(function (a, b) { return b.lastOpened.localeCompare(a.lastOpened); }); return o[0] || null; }
  /* Return: a single card = the sentence you left off at (<=160, local only) + the last note or a note left for later + neutral date. In a comic/scanned
     page there is no sentence: only the "Page N / M" line (meta) remains. Product: src/screens/library/ResumeCard.tsx. ?next=1 samples the note for later, ?snip=0 the no-sentence form. */
  var RESUME_DEMO = { b01: { snip: 'Javert o gece ilk kez bakışlarını kaçırdı.', next: 'Mektubun sonunu yarın yeniden oku.' } };
  BS.data.resumeDemo = RESUME_DEMO;
  function dayDiff(iso) { return Math.round((new Date(BS.data.today) - new Date(iso)) / 864e5); }
  function whenLabel(iso) {
    var d = dayDiff(iso);
    if (d <= 0) return t('resume.today');
    if (d === 1) return t('resume.yesterday');
    var then = new Date(iso), same = then.getFullYear() === new Date(BS.data.today).getFullYear();
    return new Intl.DateTimeFormat(BS.lang, same ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' }).format(then);
  }
  function buildResume() {
    var b = resumeBook(), nv = S.demoSeries ? nextVolume() : null;
    if (nv && (!b || nv.done.lastOpened >= b.lastOpened)) return buildNextCard(nv);   // "Next volume" after a finished volume (a variant of the Return card)
    var card = el('section.lib-card.lib-resume.ns-frame', { 'aria-label': t('lib.resume.h') });
    if (!b) { card.appendChild(el('p.lib-card-h', lab(t('lib.resume.h')))); card.appendChild(el('p.lib-muted', t('lib.resume.none'))); return card; }
    var hls = BS.data.highlightsOf(b.id).filter(function (h) { return h.note; }).sort(function (x, y) { return y.date.localeCompare(x.date); }), last = hls[0];
    var demo = RESUME_DEMO[b.id] || {}, p = new URLSearchParams(location.search);
    var snip = p.get('snip') === '0' ? null : demo.snip || null, next = p.get('next') === '1' ? demo.next || null : null;
    var note = next ? { cls: 'next', label: t('resume.next'), text: next } : last ? { cls: 'last', label: last.page ? t('resume.noteAt', { page: last.page }) : t('lib.resume.note'), text: last.note } : null;
    card.append(
      el('span.lr-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(b) } }),
      el('div.lr-body',
        el('p.lib-card-h', lab(t('lib.resume.h'))),
        el('h2.lr-title', b.title), el('p.lr-author', b.author),
        el('div.lr-prog', el('span.bk-bar.big.lr-bar', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(b.progress * 100)), 'aria-label': t('lib.book.read', { pct: pctText(b.progress) }), style: { '--w': String(Math.max(3, Math.round(62 * b.progress))) } }, el('i'))),
        el('p.lr-meta', t('lib.resume.page', { page: BS.fmt.num(b.page), pages: BS.fmt.num(b.pages), pct: pctText(b.progress) })),
        el('a.ns-btn.ns-btn-primary.lr-go', { href: BS.url('reader', { book: b.id }) }, t('lib.resume.go'))),
      el('div.lr-ret',
        snip ? el('blockquote.lr-snip', { lang: /[çğıöşüÇĞİÖŞÜ]/.test(snip) ? 'tr' : 'en' }, '“' + snip + '”') : null,
        note ? el('div.lr-note', { 'data-note': note.cls }, el('p.lib-card-h', lab(note.label)), el('p.lr-note-t', '“' + note.text + '”')) : null,
        el('p.lr-when', t('resume.when', { when: whenLabel(b.lastOpened) }))));
    return card;
  }
  /* "Also reading": up to 3 in-progress books (0 < progress < 1, file present) other than the main resume book.
     Clicking a row opens the book where you left off. Omitted entirely when empty. Product: libraryData.ts `alsoReading`. */
  var ALSO_MAX = 3;
  function alsoList() {
    var main = resumeBook();
    return books.filter(function (b) { return b.lastOpened && b.progress > 0 && b.progress < 1 && !b.missing && (!main || b.id !== main.id); })
      .sort(function (a, b) { return b.lastOpened.localeCompare(a.lastOpened); }).slice(0, ALSO_MAX);
  }
  function buildAlso() {
    var list = alsoList(); if (!list.length) return null;
    var ul = el('ul.la-list');
    list.forEach(function (b) {
      var meta = t('lib.resume.page', { page: BS.fmt.num(b.page), pages: BS.fmt.num(b.pages), pct: pctText(b.progress) });
      ul.appendChild(el('li.la-i',
        el('a.la-link', { href: BS.url('reader', { book: b.id }), 'aria-label': t('lib.also.open', { title: b.title, pct: pctText(b.progress) }) },
          el('span.la-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(b) } }),
          el('span.la-body', el('span.la-title', b.title),
            el('span.bk-bar.la-bar', { 'aria-hidden': 'true', style: { '--w': String(Math.max(3, Math.round(38 * b.progress))) } }, el('i')),
            el('span.la-meta', meta)))));
    });
    return el('section.lib-card.lib-also.ns-frame', { 'aria-label': t('lib.also.h') }, el('h2.lib-card-h', lab(t('lib.also.h'))), ul);
  }
  /* Drawer (Smithy, all window sizes): scene + "Also reading" + quote open from a right-edge tab and overlay the shelf without reflow.
     Closed by default. Panel is a complementary aside (non-modal, no focus trap). Esc closes and returns focus to the tab. */
  function setDrawer(open, toTab) {
    S.drawerOpen = open; BS.ls('lib.drawer', open ? 'open' : 'closed'); ui.hideTip();
    var d = R.drawer; if (!d) return;
    var tab = d.querySelector('.lib-drawer-tab'), panel = d.querySelector('.lib-drawer-panel'), label = t(open ? 'lib.drawer.close' : 'lib.drawer.open');
    if (open) d.setAttribute('data-open', '1'); else d.removeAttribute('data-open');
    tab.setAttribute('aria-expanded', open ? 'true' : 'false'); tab.setAttribute('aria-label', label); tab.setAttribute('data-tip', label);
    tab.replaceChildren(BS.icon(open ? 'arrow-right' : 'arrow-left'), el('span.lib-drawer-lbl', t('lib.drawer.tab')));
    if (open) panel.removeAttribute('inert'); else panel.setAttribute('inert', '');
    if (open) { var c = panel.querySelector('.lib-drawer-close'); if (c) c.focus(); } else if (toTab) tab.focus();
  }
  function tipOf(btn) { ui.tipLater(btn, function () { return el('div', btn.getAttribute('data-tip')); }); }
  function buildDrawer() {
    /* Empty library + full layout: keep the scene pinned on the right (no tab/close). Otherwise toggled by the tab. */
    var pinned = !books.length && BS.layout === 'full';
    if (pinned) R.lib.setAttribute('data-pinned', '1'); else R.lib.removeAttribute('data-pinned');
    var tab = el('button.ns-btn.ns-btn-plate.lib-drawer-tab', { type: 'button', 'aria-controls': 'lib-drawer-panel',
      onmouseenter: function () { tipOf(tab); }, onfocus: function () { tipOf(tab); }, onmouseleave: function () { ui.hideTip(); }, onblur: function () { ui.hideTip(); },
      onclick: function () { setDrawer(!S.drawerOpen, true); } });
    var close = el('button.ns-btn.ns-btn-plate.lib-drawer-close', { type: 'button', 'aria-label': t('lib.drawer.close'), onclick: function () { setDrawer(false, true); } }, BS.icon('x'));
    var panel = el('aside.lib-drawer-panel.ns-scroll', { id: 'lib-drawer-panel', 'aria-label': t('lib.drawer.h') }, pinned ? null : el('div.lib-drawer-bar', close));
    panel.appendChild(buildDiorama());
    if (books.length) { var also = buildAlso(); if (also) panel.append(also); panel.append(R.infoQuote); }   // "Continue reading" stays as a band in the main view
    var d = el('div.lib-drawer', { onkeydown: function (e) { if (e.key === 'Escape' && S.drawerOpen && !pinned) { e.preventDefault(); e.stopPropagation(); setDrawer(false, true); } } }, pinned ? null : tab, panel);
    R.drawer = d;
    if (pinned) d.setAttribute('data-open', '1'); else setDrawer(S.drawerOpen, false);
    requestAnimationFrame(placeDrawer);
    return d;
  }
  /* Drawer starts below the toolbar so filter/sort/display controls are never covered. */
  function placeDrawer() {
    var d = R.drawer, tb = R.toolbar; if (!d || !tb || !tb.isConnected) return;
    d.style.setProperty('--lib-drawer-top', Math.ceil(tb.getBoundingClientRect().bottom + 4 * BS.px) + 'px');
  }
  function buildQuote() {
    var h = BS.data.quoteOfDay(), card = el('section.lib-card.lib-quote.ns-frame', { 'aria-label': t('lib.quote.h') });
    if (!h) return card;
    var b = BS.data.book(h.book);
    card.append(el('p.lib-card-h', lab(t('lib.quote.h')), el('span.ns-pv', { title: t('ui.pv.tip') }, t('ui.pv'))),
      el('blockquote.lq-text', { lang: /[çğıöşüÇĞİÖŞÜ]/.test(h.quote) ? 'tr' : 'en' }, h.quote),
      el('div.lq-foot', el('span.lq-hl', { 'data-c': h.color }, el('i', { 'aria-hidden': 'true' }), t('lib.hl.' + h.color)),
        el('a.lq-src', { href: BS.url('reader', { book: h.book, hl: h.id }), title: t('lib.quote.open') }, t('lib.quote.src', { book: b ? b.title : '', page: h.page }))));
    return card;
  }
  function buildQueue() {
    var box = el('section.lib-queue', { 'aria-label': t('lib.queue.h') }, el('h2.lib-card-h', lab(t('lib.queue.h'))));
    if (!queue.length) { box.appendChild(el('p.lib-muted.lq-empty', t('lib.queue.empty'))); return box; }
    var ol = el('ol.lq-list.ns-scroll');
    queue.forEach(function (id, i) {
      var b = bookById(id); if (!b) return;
      var mv = el('span.lq-mv',
        el('button', { type: 'button', 'aria-label': t('lib.queue.earlier', { title: b.title }), disabled: i === 0 ? '' : null, onclick: function () { queueMove(id, -1); } }, BS.icon('arrow-left')),
        el('button', { type: 'button', 'aria-label': t('lib.queue.later', { title: b.title }), disabled: i === queue.length - 1 ? '' : null, onclick: function () { queueMove(id, 1); } }, BS.icon('arrow-right')));
      var li = el('li.lq-i', { 'data-id': id },
        el('a.lq-link', { href: BS.url('reader', { book: id }), onkeydown: function (e) { if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); queueMove(id, e.key === 'ArrowLeft' ? -1 : 1, true); } } },
          el('span.lq-n', String(i + 1)), el('span.lq-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(b) } }), el('span.lq-t', b.title)), mv);
      ol.appendChild(li);
    });
    box.appendChild(ol); return box;
  }
  function queueMove(id, dir, keepLink) {
    var i = queue.indexOf(id), j = i + dir; if (i < 0 || j < 0 || j >= queue.length) return;
    queue.splice(i, 1); queue.splice(j, 0, id);
    var b = bookById(id); rebuildQueue();
    var li = R.queue.querySelector('.lq-i[data-id="' + id + '"]'); if (li) { var f = keepLink ? li.querySelector('.lq-link') : li.querySelectorAll('.lq-mv button')[dir < 0 ? 0 : 1]; if (f && f.disabled) f = li.querySelector('.lq-link'); if (f) f.focus(); }
    BS.announce(t('lib.queue.moved', { title: b.title, n: j + 1 }));
  }
  function rebuildQueue() { var n = buildQueue(); R.queue.replaceWith(n); R.queue = n; }

  /* ---------------------------------------------------------------- layout: where the info cards sit */
  function place() {
    var smithy = style() === 'smithy';
    R.lib.setAttribute('data-place', smithy ? 'drawer' : 'home'); R.lib.setAttribute('data-style', style());
    // queue + cards: in Minimal inside the scroll area (scrolls in a short window), in Smithy above the shelf
    var host = smithy ? R.body : R.scroll, before = smithy ? R.caseEl : R.rows;
    host.insertBefore(R.home, before); host.insertBefore(R.queue, before);
    R.home.textContent = '';
    if (R.drawer) { R.drawer.remove(); R.drawer = null; }
    R.home.append(R.infoResume);   // "Continue reading" is a compact one-line strip in the main view across themes
    if (smithy) R.body.appendChild(buildDrawer());   // drawer: scene + "Also reading" (right-edge tab)
    R.queue.hidden = !books.length;
    band();
  }
  /* Info band policy: AT MOST ONE info band at a time in the main column. Priority: hint > "Continue reading"
     (band in every theme) > plaque of the day. No band in an empty library. Product: Library.tsx `resumeBand`/`plaqueBand`. */
  function band() {
    var has = books.length > 0;
    var resumeBand = has && !R.hint;
    R.home.hidden = !resumeBand;
    if (R.hint) { if (!R.hint.isConnected) R.body.insertBefore(R.hint, R.toolbar); }
    if (R.today) {
      var showToday = has && !R.hint && !resumeBand;
      if (showToday && !R.today.isConnected) R.body.insertBefore(R.today, R.toolbar);
      else if (!showToday && R.today.isConnected) R.today.remove();
    }
  }
  /* Art markers: `data-art-size` is the scene's art-pixel size (source file 1:1), `data-art-focus`
     is the normalized position of the main focus (hearth/anvil). Since the scene is fully visible there is NO window (data-art-window). */
  function buildDiorama() {
    var empty = !books.length, on = S.scene || empty;
    return BS.ambient.stage(empty, !on, false, true);   // winter-night scene + snow/hearth/lantern motion (views/ambient.js); no sound bar, only in Room > Workshop
  }

  /* ---------------------------------------------------------------- toolbar */
  function chip(label, pressed, onclick, extra) { var b = el('button.ns-chip' + (extra || ''), { type: 'button', 'aria-pressed': pressed ? 'true' : 'false', onclick: onclick }, label); return b; }
  function renderChips() {
    if (!R.chips) return;
    R.chips.textContent = '';
    KINDS.forEach(function (k) {
      R.chips.appendChild(chip(t('lib.kind.' + k), !S.coll && S.kind === k, function () { S.kind = k; S.coll = null; S.series = null; update(true); }));
    });
    R.chips.appendChild(el('span.lib-chips-sep', { 'aria-hidden': 'true' }));
    SH.forEach(function (c) {
      var name = shName(c);
      var b = el('button.ns-chip.lib-shelf-chip', { type: 'button', 'aria-pressed': S.coll === c.id ? 'true' : 'false', title: name, 'aria-label': name, onclick: function () { S.coll = c.id; S.kind = 'all'; S.series = null; update(true); } }, el('span.lib-shelf-chip-t', name));
      R.chips.appendChild(b);
    });
    R.chips.appendChild(el('button.ns-chip.lib-shelf-add', { type: 'button', onclick: newShelfDialog }, BS.icon('plus'), el('span', t('shelf.chip.new'))));
  }
  function buildToolbar() {
    var kinds = el('div.lib-chips', { role: 'group', 'aria-label': t('lib.kinds.label') });
    R.chips = kinds;
    var fcount = activeFilters();
    var fbtn = el('button.ns-chip.lib-menu-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-pressed': fcount ? 'true' : 'false', onclick: function () { openFilters(fbtn); } }, fcount ? t('lib.filters.n', { n: fcount }) : t('lib.filters'), BS.icon('chevron-down'));
    var sbtn = el('button.ns-chip.lib-menu-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: function () { openSort(sbtn); } }, t('lib.sort.by', { name: t('lib.sort.' + S.sort) }), BS.icon('chevron-down'));
    var views = R.views;
    var dbtn = el('button.ns-chip.lib-menu-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: function () { openDisplay(dbtn); } }, t('lib.display'), BS.icon('chevron-down'));
    var shc = S.coll ? shOf(S.coll) : null;
    var shbtn = el('button.ns-chip.lib-shelves-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-pressed': shc ? 'true' : 'false', onclick: function () { openShelves(shbtn); } }, el('span.lib-shelves-btn-t', t('shelf.btn')), BS.icon('chevron-down'));
    R.fbtn = fbtn; R.sbtn = sbtn; R.shbtn = shbtn;
    R.count = el('p.lib-count', { 'aria-hidden': 'true' });
    renderChips();
    return el('div.lib-toolbar', kinds, el('div.lib-tools', R.count, shbtn, fbtn, sbtn, style() === 'smithy' ? null : views, dbtn));
  }
  function updateScene() { var d = R.drawer && R.drawer.querySelector('.ws'); if (d) d.hidden = !S.scene && books.length > 0; }
  /* View menu: density (comfortable/compact) + show/hide scene (only in Smithy when the drawer is present) */
  function openDisplay(anchor) {
    var groups = [{ id: 'density', label: t('lib.density.label'), items: ['comfortable', 'compact'].map(function (d) { return { id: d, label: t('lib.density.' + d), checked: S.density === d }; }) }];
    if (R.lib.getAttribute('data-place') === 'drawer' && books.length) groups.push({ id: 'scene', label: t('lib.scene.label'), items: [{ id: 'show', label: t('lib.scene.show'), checked: S.scene }, { id: 'hide', label: t('lib.scene.hide'), checked: !S.scene }] });
    ui.menu(anchor, groups, function (id, g) { if (g === 'density') { S.density = id; persist(); update(true); } else { S.scene = id === 'show'; urlState(); updateScene(); } }, { label: t('lib.display') });
  }
  function openFilters(anchor) {
    ui.menu(anchor, [
      { id: 'fmt', label: t('lib.fmt.h'), items: FMTS.map(function (f) { return { id: f, label: f === 'all' ? t('lib.fmt.all') : t('lib.fmt.' + f), checked: S.fmt === f }; }) },
      { id: 'shelf', label: t('lib.shelf.h'), items: SHELVES.map(function (f) { return { id: f, label: t('lib.shelf.' + f), checked: S.shelf === f }; }) },
    ], function (id, g) { if (g === 'fmt') S.fmt = id; else S.shelf = id; update(true); }, { label: t('lib.filters') });
  }
  function openSort(anchor) {
    ui.menu(anchor, [{ id: 'sort', items: SORTS.map(function (s) { return { id: s, label: t('lib.sort.' + s), checked: S.sort === s }; }) }], function (id) { S.sort = id; persist(); update(true); }, { label: t('lib.sort.label') });
  }
  function resetFilters() { S.kind = 'all'; S.fmt = 'all'; S.shelf = 'all'; update(true); }

  /* ---------------------------------------------------------------- search */
  var qTimer = 0;
  function setQuery(v) { S.q = v; R.input.value = v; R.clear.hidden = !v; update(true); }
  function buildTopbar() {
    var title = el('div.lib-titleblock', el('h1.lib-title', t('lib.title')), R.sub = el('p.lib-sub'));
    R.input = el('input', { type: 'search', placeholder: t('lib.search.placeholder'), 'aria-label': t('lib.search.label'), autocomplete: 'off', spellcheck: 'false', value: S.q, 'aria-controls': 'lib-list' });
    R.clear = el('button.ns-clear', { type: 'button', 'aria-label': t('lib.search.clear'), hidden: S.q ? null : '', onclick: function () { setQuery(''); R.input.focus(); } }, BS.icon('x'));
    R.input.addEventListener('input', function () { R.clear.hidden = !R.input.value; S.q = R.input.value; clearTimeout(qTimer); qTimer = setTimeout(function () { update(true); }, 60); });
    R.input.addEventListener('keydown', function (e) { if (e.key === 'Escape' && R.input.value) { e.preventDefault(); e.stopPropagation(); setQuery(''); } else if (e.key === 'ArrowDown') { var a = links()[0]; if (a) { e.preventDefault(); focusLink(a); } } });
    var search = el('label.ns-search', { role: 'search' }, BS.themedIcon('search'), R.input, el('span.ns-kbd', { 'aria-hidden': 'true' }, '/'), R.clear);
    var add = el('button.ns-btn.ns-btn-primary.lib-add', { type: 'button', 'aria-haspopup': 'menu', onclick: function () { addMenu(add); } }, BS.themedIcon('plus', 'plus'), el('span', t('lib.add')));
    R.views = el('div.ns-seg.lib-views', { role: 'group', 'aria-label': t('lib.view.label') }, (style() === 'smithy' ? MODES : ['grid', 'list']).map(function (m) { return chip(t('lib.view.' + m), mode() === m, function () { S.mode = m; persist(); update(true); }); }));
    return style() === 'smithy' ? [title, search, R.views, add] : [title, search, add];
  }
  function pickerNote() { ui.toast(t('lib.proto.picker')); }
  /* Add book menu (Add file / Add folder). */
  function addMenu(anchor) {
    ui.menu(anchor, [{ radio: false, items: [{ id: 'file', label: t('lib.add.file'), icon: 'open' }, { id: 'folder', label: t('lib.add.folder'), icon: 'folder' }] }], function (id) { if (id === 'folder') BS.portable.folderDialog(); else pickerNote(); }, { label: t('lib.add.menu'), returnTo: anchor });
  }
  /* First-book hint strip: three sentences, NO counter/progress/streak; it does not appear again after "Got it" or after the first book is opened (product: `library.hint.done` setting). */
  function buildHint() {
    var box = el('aside.lib-hint.ns-plate', { 'aria-label': t('lib.hint.text') }, BS.themedIcon('reading'),
      el('p.lib-hint-t', t('lib.hint.text')),
      el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { BS.ls('lib.hintDone', '1'); box.remove(); R.hint = null; band(); } }, t('lib.hint.close')));
    return box;
  }
  /* Drag-and-drop overlay: while dragging, a dashed frame over the library showcase + "Drop to add to your library" (aria-hidden; the keyboard path "Add book" already exists). */
  function buildDropVeil(force) {
    if (R.veil) R.veil.remove();
    R.veil = el('div.lib-dropveil', { 'aria-hidden': 'true', hidden: force ? null : '' }, el('div.lib-dropveil-in', BS.icon('shelf'), el('span', t('lib.drop.veil'))));
    doc.body.appendChild(R.veil);
    if (R.dragBound) return; R.dragBound = true;
    // The drop is at window level (product: Tauri OS event); the overlay is fixed to the window, the listeners are on the document.
    var depth = 0;
    function on(type, fn) { doc.addEventListener(type, fn); cleanups.push(function () { doc.removeEventListener(type, fn); }); }
    on('dragenter', function (e) { e.preventDefault(); depth += 1; R.veil.hidden = false; });
    on('dragover', function (e) { e.preventDefault(); });
    on('dragleave', function () { depth = Math.max(0, depth - 1); if (!depth && !force) R.veil.hidden = true; });
    on('drop', function (e) { e.preventDefault(); depth = 0; if (!force) R.veil.hidden = true; pickerNote(); });
    cleanups.push(function () { if (R.veil) R.veil.remove(); });
  }

  /* ---------------------------------------------------------------- Minimal sidebar: shelves */
  function buildShelves() {
    var box = el('div.lib-shelves', { role: 'group', 'aria-label': t('lib.shelves.h') }, el('p.lib-shelves-h', t('lib.shelves.h')));
    ['reading', 'queued', 'toread', 'finished', 'dropped'].forEach(function (s) {
      var n = books.filter(function (b) { return b.shelf === s; }).length;
      box.appendChild(el('button.lib-shelf', { type: 'button', 'aria-pressed': S.shelf === s ? 'true' : 'false', onclick: function () { S.shelf = S.shelf === s ? 'all' : s; update(true); } }, el('span.lib-shelf-n', t('lib.shelf.' + s)), el('span.lib-shelf-c', BS.fmt.num(n))));
    });
    return box;
  }

  /* ---------------------------------------------------------------- update loop */
  function update(fromUser) {
    shown = S.state === 'empty' ? [] : derive();
    var total = books.length, countText = shown.length === total ? t('lib.count', { count: total }) : t('lib.count.of', { shown: BS.fmt.num(shown.length), total: BS.fmt.num(total) });
    R.count.textContent = countText; R.sub.textContent = countText;
    renderStrip();
    renderChips();
    var shc = S.coll ? shOf(S.coll) : null; R.shbtn.setAttribute('aria-pressed', shc ? 'true' : 'false');
    var shLabel = R.shbtn.querySelector('.lib-shelves-btn-t'); if (shLabel) shLabel.textContent = t('shelf.btn');
    var f = activeFilters(); R.fbtn.firstChild.nodeValue = f ? t('lib.filters.n', { n: f }) : t('lib.filters'); R.fbtn.setAttribute('aria-pressed', f ? 'true' : 'false');
    R.sbtn.firstChild.nodeValue = t('lib.sort.by', { name: t('lib.sort.' + S.sort) });
    Array.prototype.forEach.call(R.views.children, function (b, i) { b.setAttribute('aria-pressed', mode() === (style() === 'smithy' ? MODES : ['grid', 'list'])[i] ? 'true' : 'false'); });
    if (R.shelves) Array.prototype.forEach.call(R.shelves.querySelectorAll('.lib-shelf'), function (b, i) { b.setAttribute('aria-pressed', S.shelf === ['reading', 'queued', 'toread', 'finished', 'dropped'][i] ? 'true' : 'false'); });
    S.focus = S.focus && shown.some(function (b) { return b.id === S.focus; }) ? S.focus : null;
    if (mode() === 'shelf') computeCols(); renderBooks();
    R.lib.setAttribute('data-count', String(shown.length));
    if (fromUser) { urlState(); announceCount(); }
  }
  var annTimer = 0;
  function announceCount() { clearTimeout(annTimer); annTimer = setTimeout(function () { BS.announce(t('lib.live.count', { shown: BS.fmt.num(shown.length), total: BS.fmt.num(books.length) })); }, 400); }

  /* ---------------------------------------------------------------- keyboard: roving tabindex, arrow keys, Enter, `/` */
  function links() { return Array.prototype.slice.call(R.rows.querySelectorAll('.bk-link')); }
  function focusLink(a) { links().forEach(function (x) { x.tabIndex = -1; }); a.tabIndex = 0; a.focus(); S.focus = a.parentNode.getAttribute('data-id'); a.scrollIntoView({ block: 'nearest' }); }
  function columns() { if (mode() === 'shelf') return S.cols; if (mode() === 'list') return 1; var ls = links(); if (!ls.length) return 1; var top = ls[0].parentNode.offsetTop, n = 0; for (var i = 0; i < ls.length && ls[i].parentNode.offsetTop === top; i++) n++; return Math.max(1, n); }
  function onRowsKey(e) {
    var a = e.target.closest && e.target.closest('.bk-link'), bk = e.target.closest && e.target.closest('.bk');
    if (!bk) return;
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); openBookMenu(bookById(bk.getAttribute('data-id')), bk.querySelector('.bk-more')); return; }
    if (!a) return;
    flushFill(); var ls = links(), i = ls.indexOf(a), cols = columns(), d = 0;
    switch (e.key) {
      case 'ArrowRight': d = mode() === 'list' ? 0 : 1; break; case 'ArrowLeft': d = mode() === 'list' ? 0 : -1; break;
      case 'ArrowDown': d = cols; break; case 'ArrowUp': d = -cols; break;
      case 'Home': d = -i; break; case 'End': d = ls.length - 1 - i; break;
      case 'PageDown': d = cols * 3; break; case 'PageUp': d = -cols * 3; break; default: return;
    }
    e.preventDefault(); var n = Math.max(0, Math.min(ls.length - 1, i + d)); if (n !== i) focusLink(ls[n]);
  }
  function onDocKey(e) {
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test((doc.activeElement || {}).tagName || '') && !doc.querySelector('dialog[open]')) { e.preventDefault(); R.input.focus(); R.input.select(); }
  }

  /* ---------------------------------------------------------------- context menu, missing file, hint */
  function openBookMenu(b, anchor, point) {
    if (!b || !anchor) return;
    var inQ = queue.indexOf(b.id) >= 0, items = [{ id: 'open', label: t('lib.menu.open') }, { id: inQ ? 'unq' : 'q', label: inQ ? t('lib.menu.queueRemove') : t('lib.menu.queueAdd') }];
    items.splice(1, 0, { id: 'details', label: t('bookedit.menu') });
    items.splice(2, 0, { id: 'series', label: t('series.menu') });
    if (S.coll) items.splice(3, 0, { id: 'unshelf', label: t('col.menu.remove') });   // title/author/series change only in BookSmith; the file does not change
    if (b.missing) items.push({ id: 'relink', label: t('lib.menu.relink') }); else items.push({ id: 'reveal', label: t('lib.menu.reveal') });
    if (BS.bookTheme && BS.bookTheme.remember()) items.push({ id: 'bookdef', label: t('te.book.menu') });   // per-book theme: return to the app default
    items.push({ id: 'remove', label: t('lib.menu.remove') });
    var bk0 = anchor.closest('.bk'); bk0.setAttribute('data-menu', '1');
    var m = ui.menu(anchor, [{ radio: false, items: items }], function (id) {
      if (id === 'open') BS.go('reader', { book: b.id });
      else if (id === 'details') detailsDialog(b);
      else if (id === 'series') seriesDialog(b);
      else if (id === 'unshelf') { var sc = shOf(S.coll); sc.books.splice(sc.books.indexOf(b.id), 1); update(true); ui.toast(t('col.live.removed', { title: b.title, name: shName(sc) })); }
      else if (id === 'q') { queue.push(b.id); rebuildQueue(); markQueued(); ui.toast(t('lib.queue.added', { title: b.title })); }
      else if (id === 'unq') { queue.splice(queue.indexOf(b.id), 1); rebuildQueue(); markQueued(); ui.toast(t('lib.queue.removed', { title: b.title })); }
      else if (id === 'reveal') pickerNote();
      else if (id === 'relink') missingDialog(b);
      else if (id === 'bookdef') { if (BS.bookTheme) BS.bookTheme.reset(b.id); ui.toast(t('te.book.menu.done', { title: b.title })); }
      else if (id === 'remove') removeBookWithUndo(b);
    }, { label: t('lib.menu.label'), returnTo: bk0.querySelector('.bk-link'), point: point });
    var oc = m.close; m.close = function (s) { var bk = anchor.closest('.bk'); if (bk) bk.removeAttribute('data-menu'); oc(s); };
  }
  /* "Edit details". An empty title disables Save; saving changes only this list (product: Rust book_details_set).
     "Revert to file info" appears only on an edited book. Product counterpart: BookDetailsDialog.tsx. */
  function detailsDialog(b) {
    var orig = b._orig, fTitle = el('input.mi-input', { type: 'text', name: 'title', value: b.title, maxlength: '300', 'aria-label': t('bookedit.f.title') }),
      fAuthor = el('input.mi-input', { type: 'text', name: 'author', value: b.author || '', maxlength: '200', 'aria-label': t('bookedit.f.author') }),
      fSeries = el('input.mi-input', { type: 'text', name: 'series', value: b.series || '', maxlength: '200', 'aria-label': t('bookedit.f.series') }),
      err = el('p.lib-bd-err', { role: 'alert', hidden: '' }, t('bookedit.title.empty')), d, save;
    function sync() { var blank = !fTitle.value.trim(); err.hidden = !blank; fTitle.setAttribute('aria-invalid', blank ? 'true' : 'false'); if (save) { save.disabled = blank || (fTitle.value.trim() === b.title && fAuthor.value.trim() === (b.author || '') && fSeries.value.trim() === (b.series || '')); } }
    function label(k, input) { return el('label.lib-bd-f', t(k), input); }
    var acts = [{ label: t('ui.cancel') }];
    if (orig) acts.push({ label: t('bookedit.reset'), onClick: function () { b.title = orig.title; b.author = orig.author; b.series = orig.series; delete b._orig; update(true); ui.toast(t('bookedit.restored', { title: b.title })); } });
    acts.push({ label: t('bookedit.save'), primary: true, keepOpen: true, onClick: function (dlg) {
      if (!fTitle.value.trim()) { sync(); return; }
      if (!b._orig) b._orig = { title: b.title, author: b.author, series: b.series };
      b.title = fTitle.value.trim(); b.author = fAuthor.value.trim() || null; b.series = fSeries.value.trim() || null;
      dlg.close(); update(true); ui.toast(t('bookedit.saved', { title: b.title }));
    } });
    d = ui.dialog({ title: t('bookedit.title'), keepOpen: false, body: el('form.lib-bd-form', { onsubmit: function (e) { e.preventDefault(); } }, label('bookedit.f.title', fTitle), err, label('bookedit.f.author', fAuthor), label('bookedit.f.series', fSeries), el('p.lib-bd-hint', t('bookedit.hint')), orig ? el('p.lib-bd-hint', t('bookedit.original', { title: orig.title })) : null), actions: acts });
    save = Array.prototype.filter.call(d.querySelectorAll('button'), function (x) { return x.textContent === t('bookedit.save'); })[0];
    [fTitle, fAuthor, fSeries].forEach(function (x) { x.addEventListener('input', sync); });
    sync(); fTitle.focus(); fTitle.select();
  }
  function markQueued() { Array.prototype.forEach.call(R.rows.querySelectorAll('.bk'), function (n) { if (queue.indexOf(n.getAttribute('data-id')) >= 0) n.setAttribute('data-queued', '1'); else n.removeAttribute('data-queued'); }); }
  function missingDialog(b) {
    ui.dialog({ title: t('lib.missing.title'), body: [el('div.ns-warnrow', BS.icon('warn'), el('p', b.title + ' — ' + b.author)), el('p', t('lib.missing.body')), el('p', t('lib.missing.note')), BS.portable.relinkBlock()],
      actions: [{ label: t('lib.missing.close') }, { label: t('lib.missing.remove'), onClick: function () { removeBookWithUndo(b); } }] });
  }
  /* Removal has NO confirmation dialog -- it is undoable. The card menu and the
     missing-file dialog are wired to the same flow: the book drops off the list, a toast
     carries [Undo], focus moves to the next card (the previous one if it was the last).
     Product counterpart: Library.tsx removeFromLibrary/restoreToLibrary. */
  function removeBookWithUndo(b) {
    var index = books.indexOf(b), wasLast = BS.ls('lastBook') === b.id;
    var shownIds = shown.map(function (x) { return x.id; }), at = shownIds.indexOf(b.id);
    var nextId = at < 0 ? null : shownIds[at + 1] || shownIds[at - 1] || null;
    books = books.filter(function (x) { return x !== b; });
    queue = queue.filter(function (x) { return x !== b.id; });
    if (wasLast) { try { localStorage.removeItem('bs.lastBook'); } catch (e) { /* storage unavailable */ } S.sel = nextId; }
    S.focus = nextId;
    rebuildQueue(); update(true);
    var target = nextId && R.rows.querySelector('.bk[data-id="' + nextId + '"] .bk-link');
    if (target) focusLink(target); else if (R.input) R.input.focus();
    ui.toast(t('lib.removed', { title: b.title }), { action: { label: t('toast.undo'), onClick: function () {
      books.splice(index < 0 ? books.length : Math.min(index, books.length), 0, b);
      rebuildQueue();
      S.focus = b.id; update(true);
      var back = R.rows.querySelector('.bk[data-id="' + b.id + '"] .bk-link');
      if (back) focusLink(back);
    } } });
  }
  function tipContent(b) {
    var parts = [b.author + ' · ' + t('lib.kind1.' + b.kind) + ' · ' + b.format.toUpperCase() + ' · ' + t('lib.book.pages', { count: b.pages })];
    if (b.missing) parts.push(t('lib.missing.badge')); else { parts.push(lastText(b)); if (b.minutes) parts.push(timeText(b)); parts.push(t('lib.book.added', { when: BS.fmt.date(b.added) })); }
    return el('div', el('b', b.title), parts.map(function (p) { return el('div', p); }));
  }
  function onRowsOver(e) {
    var bk = e.target.closest && e.target.closest('.bk'); if (!bk || bk === R.tipFor) return;
    R.tipFor = bk; if (mode() !== 'shelf' || S.state === 'loading') return;
    var b = bookById(bk.getAttribute('data-id')); if (b) ui.tipLater(bk, function () { return tipContent(b); });
  }
  function onRowsOut(e) { var bk = e.target.closest && e.target.closest('.bk'); if (bk && !bk.contains(e.relatedTarget)) { R.tipFor = null; ui.hideTip(); } }
  function onRowsClick(e) {
    var bk = e.target.closest && e.target.closest('.bk'); if (!bk) return;
    if (bk.getAttribute('data-stack') && e.target.closest('.bk-link')) { e.preventDefault(); e.stopPropagation(); openSeries(bk.getAttribute('data-id').slice(6)); return; }
    var b = bookById(bk.getAttribute('data-id'));
    if (e.target.closest('.bk-more')) { e.preventDefault(); openBookMenu(b, bk.querySelector('.bk-more')); }
    else if (e.target.closest('.bk-relink')) { e.preventDefault(); missingDialog(b); }
    else if (e.target.closest('.bk-link') && b) { if (b.missing) { e.preventDefault(); e.stopPropagation(); missingDialog(b); } else BS.ls('lastBook', b.id); }
  }

  /* ---------------------------------------------------------------- Shelves (collections) + comic series
     Shelves: a picker (menu) inside the library + a strip when selected (name, count, Rename / Delete / Add book). Product: src/screens/library/ShelfBar.tsx,
     the dialogs of Collections.tsx are reused. The full manager screen (smart shelf, list, queue; `?view=collections`) stays in the prototype as a later-phase screen;
     the product address redirects to the library. Series: the stack is a single card (2-3 covers offset on top of each other with CSS), opening it shows volumes in order, and when a volume is finished "Next volume". */
  var SH = [], shCounter = 0;
  function initShelves(p) {
    SH = p.get('shelves') === 'none' ? [] : ((BS.data.misc && BS.data.misc.collections) || []).filter(function (c) { return c.type === 'manual'; }).map(function (c) { return { id: c.id, nameKey: c.nameKey, icon: c.icon, color: c.color, books: c.books.slice() }; });
    if (S.coll === 'first') S.coll = SH.length ? SH[0].id : null;
    if (S.coll && !shOf(S.coll)) S.coll = null;
  }
  function shName(c) { return c.name || t(c.nameKey); }
  function shOf(id) { for (var i = 0; i < SH.length; i++) if (SH[i].id === id) return SH[i]; return null; }
  function seriesGroups() {
    var by = {};
    books.forEach(function (b) { if (b.ser) (by[b.ser.k] = by[b.ser.k] || { key: b.ser.k, name: b.ser.n, members: [] }).members.push(b); });
    return Object.keys(by).map(function (k) { by[k].members.sort(function (a, b) { return a.ser.v - b.ser.v; }); return by[k]; }).filter(function (g) { return g.members.length >= 2; });
  }
  function groupOf(key) { var all = seriesGroups(); for (var i = 0; i < all.length; i++) if (all[i].key === key) return all[i]; return null; }
  function groupRead(g) { return g.members.filter(function (b) { return b.progress >= 1; }).length; }
  /* Next volume (product: Rust group_series): cursor = the most recently opened volume that has progress; if it is finished, the first unfinished volume after it. */
  function nextVolume() {
    var best = null;
    seriesGroups().forEach(function (g) {
      var cur = null; g.members.forEach(function (b) { if (b.progress > 0 && b.lastOpened && (!cur || b.lastOpened >= cur.lastOpened)) cur = b; });
      if (!cur || cur.progress < 1) return;
      var next = null; g.members.forEach(function (b) { if (!next && b.ser.v > cur.ser.v && b.progress < 1) next = b; });
      if (next && (!best || cur.lastOpened > best.done.lastOpened)) best = { group: g, done: cur, next: next };
    });
    return best;
  }
  function entries() {
    if (S.series) return shown;
    var counts = {}, seen = {}, out = [];
    shown.forEach(function (b) { if (b.ser) counts[b.ser.k] = (counts[b.ser.k] || 0) + 1; });
    shown.forEach(function (b) {
      if (b.ser && counts[b.ser.k] >= 2 && groupOf(b.ser.k)) {
        if (seen[b.ser.k]) return; seen[b.ser.k] = 1;
        var g = groupOf(b.ser.k); out.push({ stack: true, key: g.key, name: g.name, group: g, members: shown.filter(function (x) { return x.ser && x.ser.k === g.key; }) });
      } else out.push(b);
    });
    return out;
  }
  function entryEl(e) { return e.stack ? stackEl(e) : bookEl(e); }
  function stackEl(e) {
    var g = e.group, read = groupRead(g), total = g.members.length, m = mode(), top = e.members.slice(0, 3);
    var item = el('div.bk', { role: 'listitem', 'data-id': 'stack:' + e.key, 'data-stack': '1', 'data-kind': top[0].kind, 'data-state': read >= total ? 'finished' : read > 0 ? 'reading' : 'new' });
    var cover = el('span.bk-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(top[0]) } },
      top[2] ? el('span.bk-under.u2', { style: { backgroundImage: BS.data.coverUrl(top[2]) } }) : null,
      top[1] ? el('span.bk-under.u1', { style: { backgroundImage: BS.data.coverUrl(top[1]) } }) : null,
      el('span.bk-count', BS.fmt.num(e.members.length)));
    var ratio = read / total, w = Math.round((m === 'list' ? 62 : 38) * ratio);
    var bar = read > 0 ? el('span.bk-bar' + (ratio >= 1 ? '.fin' : '') + (m === 'list' ? '.big' : ''), { 'aria-hidden': 'true', style: { '--w': String(ratio >= 1 ? (m === 'list' ? 62 : 28) : Math.max(3, w)) } }, el('i')) : null;
    var frac = BS.fmt.num(read) + '/' + BS.fmt.num(total);
    var meta = m === 'grid' ? el('span.bk-meta', el('span.bk-last', t('series.stack.read', { read: BS.fmt.num(read), total: BS.fmt.num(total) }))) : null;
    var plate = el('span.bk-plate.ns-plate', el('span.bk-title', e.name), el('span.bk-author', t('series.stack.meta', { count: e.members.length })), meta, bar && m !== 'list' ? el('span.bk-prog', bar, el('span.bk-pct', frac)) : null);
    var last = e.members.reduce(function (a, b) { return b.lastOpened && (!a || b.lastOpened > a) ? b.lastOpened : a; }, null), mins = e.members.reduce(function (a, b) { return a + (b.minutes || 0); }, 0);
    var wide = m !== 'list' ? null : el('span.bk-wide', el('span.bk-c-fmt', top[0].format.toUpperCase()), el('span.bk-c-type', t('lib.kind1.' + top[0].kind)),
      el('span.bk-c-prog', read > 0 ? [bar, el('span.bk-pct', frac)] : el('span.bk-pct.faint', t('lib.book.new'))), el('span.bk-c-last', last ? BS.fmt.rel(last) : '—'), el('span.bk-c-time', mins ? BS.fmt.duration(mins) : '—'));
    var a = el('a.bk-link', { href: BS.url('library', { series: e.key }), tabindex: '-1', 'aria-label': t('series.stack.aria', { name: e.name, count: e.members.length, read: read }) + ', ' + t('series.stack.open') }, cover, plate, wide);
    item.appendChild(a); return item;
  }
  function openSeries(key) { S.series = key; update(true); var f = links()[0]; if (f && R.scroll) { R.scroll.scrollTop = 0; focusLink(f); } }
  function closeSeries() { var key = S.series; S.series = null; update(true); var a = R.rows.querySelector('.bk[data-id="stack:' + key + '"] .bk-link'); if (a) focusLink(a); }
  function backBtn(fn) { return el('button.ns-btn.ns-btn-plate.lib-strip-back', { type: 'button', onclick: fn }, BS.icon('arrow-left'), el('span', t(S.series ? 'series.strip.back' : 'shelf.menu.all'))); }
  function renderStrip() {
    var box = R.strip; if (!box) return; box.textContent = ''; box.hidden = true;
    if (S.series) {
      var g = groupOf(S.series);
      if (!g) { S.series = null; } else {
        box.hidden = false; box.setAttribute('aria-label', t('series.strip.label', { name: g.name }));
        box.append(backBtn(closeSeries), el('div.lib-strip-t', el('h2.lib-strip-name', g.name), el('p.lib-strip-sub', t('series.strip.sub', { read: BS.fmt.num(groupRead(g)), total: BS.fmt.num(g.members.length) }))),
          el('div.lib-strip-a', el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { renameSeriesDialog(g); } }, t('series.strip.rename'))));
        return;
      }
    }
    if (S.coll) {
      var c = shOf(S.coll); if (!c) { S.coll = null; return; }
      box.hidden = false; box.setAttribute('aria-label', t('shelf.strip.label', { name: shName(c) }));
      box.append(backBtn(function () { S.coll = null; update(true); }), el('div.lib-strip-t', el('h2.lib-strip-name', shName(c)), el('p.lib-strip-sub', t('col.count', { count: c.books.length }))),
        el('div.lib-strip-a',
          el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { renameShelfDialog(c); } }, t('col.menu.rename')),
          el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { deleteShelf(c); } }, t('col.menu.delete')),
          el('button.ns-btn.ns-btn-primary', { type: 'button', 'aria-haspopup': 'menu', onclick: function (ev) { addBooksMenu(ev.currentTarget, c); } }, BS.icon('plus'), el('span', t('col.add')))));
    }
  }
  function openShelves(anchor) {
    var groups = [{ id: 'sh', items: [{ id: 'all', label: t('shelf.menu.all'), checked: !S.coll }].concat(SH.map(function (c) { return { id: c.id, label: shName(c), hint: BS.fmt.num(c.books.length), checked: S.coll === c.id }; })) },
      { id: 'new', radio: false, items: [{ id: 'new', label: t('shelf.menu.new'), icon: 'shelf' }] }];
    ui.menu(anchor, groups, function (id, g) { if (g === 'new') newShelfDialog(); else { S.coll = id === 'all' ? null : id; if (S.coll) S.kind = 'all'; S.series = null; update(true); } }, { label: t('shelf.menu.label'), returnTo: anchor });
  }
  function nameDialog(title, label, value, saveLabel, onSave) {
    var inp = el('input.mi-input', { type: 'text', value: value, maxlength: '80', 'aria-label': label }), err = el('p.lib-bd-err', { role: 'alert', hidden: '' }, t('col.error.empty')), d;
    function go() { var v = inp.value.trim(); if (!v) { err.hidden = false; inp.setAttribute('aria-invalid', 'true'); inp.focus(); return; } d.close(); onSave(v); }
    d = ui.dialog({ title: title, body: el('form.lib-bd-form', { onsubmit: function (e) { e.preventDefault(); go(); } }, el('label.lib-bd-f', label, inp), err), actions: [{ label: t('ui.cancel') }, { label: saveLabel, primary: true, keepOpen: true, onClick: go }] });
    inp.focus(); inp.select();
  }
  function newShelfDialog() {
    nameDialog(t('col.new'), t('col.new.name'), '', t('col.new.create'), function (v) { shCounter += 1; var c = { id: 'u' + shCounter, name: v, icon: 'shelf', color: 'blue', books: [] }; SH.push(c); S.coll = c.id; S.kind = 'all'; S.series = null; update(true); ui.toast(t('col.live.created', { name: v })); });
  }
  function renameShelfDialog(c) { nameDialog(t('col.menu.rename'), t('col.rename.label'), shName(c), t('col.menu.rename'), function (v) { c.name = v; update(true); ui.toast(t('col.live.renamed', { name: v })); }); }
  function deleteShelf(c) {
    var at = SH.indexOf(c); SH.splice(at, 1); S.coll = null; update(true);
    ui.toast(t('col.live.deleted', { name: shName(c) }), { action: { label: t('toast.undo'), onClick: function () { SH.splice(at, 0, c); S.coll = c.id; update(true); } } });
  }
  function addBooksMenu(anchor, c) {
    var items = books.filter(function (b) { return c.books.indexOf(b.id) < 0; }).slice(0, 14).map(function (b) { return { id: b.id, label: b.title }; });
    if (!items.length) { ui.toast(t('col.add.none')); return; }
    ui.menu(anchor, [{ id: 'add', radio: false, label: t('col.add.h', { name: shName(c) }), items: items }], function (id) { var b = bookById(id); c.books.push(id); update(true); ui.toast(t('col.live.added', { title: b.title, name: shName(c) })); }, { label: t('col.add.h', { name: shName(c) }) });
  }
  /* Series dialogs (product: SeriesDialog.tsx; they change only BookSmith's grouping, the file does not change). */
  function serKey(n) { return BS.fold(n).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
  function seriesDialog(b) {
    if (!b._ser0) b._ser0 = { v: b.ser || null };
    var cur = b.ser, fName = el('input.mi-input', { type: 'text', value: cur ? cur.n : '', maxlength: '200', 'aria-label': t('series.dlg.name') }),
      fVol = el('input.mi-input', { type: 'text', inputmode: 'decimal', value: cur ? String(cur.v) : '', maxlength: '8', 'aria-label': t('series.dlg.vol') }), err = el('p.lib-bd-err', { role: 'alert', hidden: '' }, ''), d;
    function bad(msg, f) { err.textContent = msg; err.hidden = false; f.setAttribute('aria-invalid', 'true'); f.focus(); }
    var acts = [{ label: t('ui.cancel') }];
    if (cur) acts.push({ label: t('series.dlg.remove'), onClick: function () { b.ser = null; update(true); ui.toast(t('series.live.removed', { title: b.title })); } });
    if (b._ser0.v !== cur) acts.push({ label: t('series.dlg.auto'), onClick: function () { b.ser = b._ser0.v; update(true); ui.toast(t('series.live.auto', { title: b.title })); } });
    acts.push({ label: t('series.dlg.save'), primary: true, keepOpen: true, onClick: function () {
      var n = fName.value.trim(), vs = fVol.value.trim();
      if (!n) return bad(t('series.err.name'), fName);
      if (vs && !/^\d+(\.\d+)?$/.test(vs)) return bad(t('series.err.vol'), fVol);
      b.ser = { k: serKey(n), n: n, v: vs ? Number(vs) : (cur ? cur.v : 1) }; d.close(); update(true); ui.toast(t('series.live.joined', { title: b.title, name: n }));
    } });
    d = ui.dialog({ title: t('series.dlg.title'), body: el('form.lib-bd-form', { onsubmit: function (e) { e.preventDefault(); } }, el('label.lib-bd-f', t('series.dlg.name'), fName), el('label.lib-bd-f', t('series.dlg.vol'), fVol), err, el('p.lib-bd-hint', t('series.dlg.hint'))), actions: acts });
    fName.focus(); fName.select();
  }
  function renameSeriesDialog(g) {
    nameDialog(t('series.rename.title'), t('series.rename.label'), g.name, t('series.rename.save'), function (v) {
      var key = serKey(v); g.members.forEach(function (b) { b.ser = { k: key, n: v, v: b.ser.v }; }); S.series = key; update(true); ui.toast(t('series.live.renamed', { name: v }));
    });
  }
  /* "Next volume" card (a variant of the Return card): no pressure, no counter; only the finished volume and the open button. */
  function buildNextCard(nv) {
    var n = nv.next, card = el('section.lib-card.lib-resume.lib-nextvol.ns-frame', { 'aria-label': t('series.next.h') });
    card.append(el('span.lr-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(n) } }),
      el('div.lr-body', el('p.lib-card-h', lab(t('series.next.h'))), el('h2.lr-title', n.title), el('p.lr-author', n.author),
        el('p.lr-meta', t('series.next.finished', { done: t('series.vol', { n: BS.fmt.num(nv.done.ser.v) }) }) + ' · ' + t('series.stack.read', { read: BS.fmt.num(groupRead(nv.group)), total: BS.fmt.num(nv.group.members.length) })),
        el('a.ns-btn.ns-btn-primary.lr-go', { href: BS.url('reader', { book: n.id }) }, t('series.next.go'))));
    return card;
  }

  /* ---------------------------------------------------------------- view registration */
  function build() {
    var c = R.ctx;
    c.topbar.textContent = ''; c.body.textContent = ''; c.sidebar.textContent = '';
    R.lib = c.body; R.body = c.body; R.lib.classList.add('lib'); R.lib.setAttribute('data-state', S.state);
    c.topbar.classList.add('lib-top'); c.topbar.append.apply(c.topbar, buildTopbar());
    R.toolbar = buildToolbar();
    R.queue = buildQueue(); R.home = el('div.lib-home'); R.infoResume = buildResume(); R.infoQuote = buildQuote();
    R.strip = el('div.lib-strip.ns-plate', { role: 'region', hidden: '' });
    R.rows = el('div.lib-rows', { id: 'lib-list', role: 'list', 'aria-label': t('lib.title') });
    R.scroll = el('div.lib-scroll.ns-scroll', R.rows);
    ['l', 'r'].forEach(function (s) { R.scroll.append(el('span.lib-glow.' + s, { 'aria-hidden': 'true' }), el('span.lib-lamp.' + s, { 'aria-hidden': 'true' })); });
    R.caseEl = el('section.lib-case.ns-frame', { 'aria-label': t('lib.title') }, R.scroll);
    R.today = BS.workshopToday ? BS.workshopToday(function () { BS.go('workshop'); }) : null;   // plaque of the day (views/workshop.js; ?today=0 hides it)
    // First-book hint strip (one-time, dismissible; shown with ?hint=1): priority hint > Continue reading > plaque of the day (band()).
    R.hint = books.length && c.params.get('hint') === '1' && !BS.ls('lib.hintDone') ? buildHint() : null;
    // No strip in an empty library (neither hint nor plaque); band() places it.
    c.body.append.apply(c.body, [R.toolbar, R.strip, R.caseEl].filter(Boolean));
    buildDropVeil(c.params.get('drag') === '1');
    R.shelves = buildShelves(); c.sidebar.appendChild(R.shelves);
    R.rows.addEventListener('keydown', onRowsKey); R.rows.addEventListener('click', onRowsClick, true);
    R.rows.addEventListener('mouseover', onRowsOver); R.rows.addEventListener('mouseout', onRowsOut);
    R.rows.addEventListener('focusin', function (e) { var bk = e.target.closest && e.target.closest('.bk'); if (bk && e.target.classList.contains('bk-link')) { S.focus = bk.getAttribute('data-id'); onRowsOver(e); } });
    R.rows.addEventListener('focusout', onRowsOut);
    R.rows.addEventListener('contextmenu', function (e) { var bk = e.target.closest && e.target.closest('.bk'); if (bk) { e.preventDefault(); openBookMenu(bookById(bk.getAttribute('data-id')), bk.querySelector('.bk-more'), { x: e.clientX, y: e.clientY }); } });
    place(); update(false); observe();
  }

  var ro = null;
  function observe() {
    if (ro) ro.disconnect(); if (!window.ResizeObserver) return;
    var raf = 0, last = R.scroll.clientWidth;
    ro = new ResizeObserver(function () { cancelAnimationFrame(raf); raf = requestAnimationFrame(function () { if (!R.scroll) return; placeDrawer(); var w = R.scroll.clientWidth, kc = applyScale(); if (w === last && !kc) return; last = w; if (kc) { computeCols(); renderBooks(); } else if (!shown.length && S.state !== 'loading') renderBooks(); else if (mode() === 'shelf' && computeCols()) renderBooks(); }); });
    ro.observe(R.scroll);
    // Initial column math may run before layout settles (sidebar/drawer gutter narrows width): reconcile once settled.
    requestAnimationFrame(function () { if (R.scroll && mode() === 'shelf' && computeCols()) renderBooks(); });
  }

  function onChange(e) {
    var ch = e.detail.changed || [];
    if (!R.ctx || !R.ctx.body.isConnected) return;
    if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0 || ch.indexOf('layout') >= 0) {
      var k = R.scroll ? R.scroll.scrollTop : 0;
      R.ctx.body.classList.remove('lib'); R.ctx.topbar.classList.remove('lib-top');
      if (ch.indexOf('theme') >= 0 && !(new URLSearchParams(location.search)).get('mode') && !BS.ls('lib.mode')) S.mode = style() === 'smithy' ? 'shelf' : 'grid';
      build(); if (R.scroll) R.scroll.scrollTop = k;
      if (ch.indexOf('lang') >= 0) BS.announce(t('lib.title'));
    }
  }

  BS.register('library', {
    css: ['views/library.css', 'views/workshop.css'], chrome: 'full',
    render: function (ctx) {
      R = { ctx: ctx }; initState(ctx); build();
      /* Matrix views: menu state is built ONLY from the query parameter (menu=filters|sort|view|card).
         The `state` parameter is already read in initState (ready|loading|empty). Product behavior does not change. */
      var menuParam = ctx.params.get('menu');
      if (menuParam === 'filters') openFilters(R.fbtn);
      else if (menuParam === 'sort') openSort(R.sbtn);
      else if (menuParam === 'view') openDisplay(R.toolbar.querySelectorAll('.lib-menu-btn')[2]);
      else if (menuParam === 'shelves') openShelves(R.shbtn);
      else if (menuParam === 'card') { var firstBk = R.rows.querySelector('.bk'); if (firstBk) openBookMenu(bookById(firstBk.getAttribute('data-id')), firstBk.querySelector('.bk-more')); }
      BS.libDebug = { update: function () { update(true); }, setQuery: function (v) { S.q = v; R.input.value = v; update(true); }, setMode: function (m) { S.mode = m; update(true); }, setSort: function (s) { S.sort = s; update(true); }, count: function () { return shown.length; }, flush: function () { flushFill(); }, fillState: function () { return fillState; }, rendered: function () { return R.rows.querySelectorAll('.bk').length; }, scroller: function () { return R.scroll; } };   // measurement/test hook only (tools/measure.mjs)
      doc.addEventListener('keydown', onDocKey); doc.addEventListener('bs:change', onChange);
      cleanups.push(function () { doc.removeEventListener('keydown', onDocKey); doc.removeEventListener('bs:change', onChange); });
    },
    destroy: function () {
      delete BS.libDebug;
      cleanups.forEach(function (fn) { fn(); }); cleanups = []; if (ro) { ro.disconnect(); ro = null; } ui.hideTip();
      if (R.ctx) { R.ctx.body.classList.remove('lib'); R.ctx.body.removeAttribute('data-mode'); R.ctx.topbar.classList.remove('lib-top'); }
      R = {}; S = null;
    },
  });
})();
