/* app.js — North Star shell: state (theme/language/reading theme), URL, view registry, routing, layout tiers, shared UI
   (popover, menu, dialog, tip, toast, Personalize panel). Classic script. Dependencies: util.js, i18n.js, content.js, ../identity/px.js.
   View contract: BS.register('library', { css:[…], chrome:'full'|'bare', render(ctx){…}, destroy(){…} }). Details: ARCHITECTURE.md. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, doc = document, root = doc.documentElement;

  var THEMES = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'];
  var RTS = ['paper', 'sepia', 'dark', 'eink', 'lantern'];
  var RT_CHOICES = RTS.concat(['auto']);
  /* Default reading theme: follows the app theme (Smithy night → Lantern, day → Sepia; Minimal dark → Dark, light → Paper) */
  var RT_AUTO = { 'smithy-night': 'lantern', 'minimal-dark': 'dark', 'smithy-day': 'sepia', 'minimal-light': 'paper' };
  var VIEWS = ['library', 'workshop', 'reader', 'notes', 'notebook', 'collections', 'bookmarks', 'stats', 'settings', 'onboarding', 'themes'];
  /* Information architecture: the side menu is Library · Room · Notebook (+ bottom button Settings); Collections is the "Shelves" picker inside the library. Contextual "Back to reading" (only when a book has been opened).
     Room and Notebook are tabbed screens; each tab has its own address (the old addresses ?view=workshop|stats|notes|bookmarks|notebook stay the same) and marks the main item active in the menu. */
  var NAV_VIEW = { library: 'library', room: 'workshop', notebook: 'notes', reading: 'reader' };
  var NAV_ICON = { room: 'workshop' };
  var HUBS = {
    room: { label: 'room.tabs.label', tabs: [['workshop', 'nav.workshop'], ['stats', 'nav.stats']] },
    notebook: { label: 'notebook.hub.label', tabs: [['notes', 'notebook.hub.notes'], ['bookmarks', 'nav.bookmarks'], ['notebook', 'notebook.hub.pages']] },
  };
  function hubKeyOf(view) { return Object.keys(HUBS).filter(function (k) { return HUBS[k].tabs.some(function (tb) { return tb[0] === view; }); })[0] || null; }
  function navKeyOf(view) { return hubKeyOf(view) || (view === 'reader' ? 'reading' : (NAV_VIEW[view] === view ? view : null)); }
  function navKeys() { var keys = ['library', 'room', 'notebook']; if (ls('lastBook')) keys.push('reading'); return keys; }
  BS.THEMES = THEMES; BS.READING_THEMES = RTS;

  /* ---------------------------------------------------------------- state + URL */
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem('bs.' + k); localStorage.setItem('bs.' + k, v); } catch (e) { /* the page still works if localStorage is disabled */ } return null; }
  BS.ls = ls;
  var q = new URLSearchParams(location.search);
  /* Old address: Highlights and Notes are a single screen (Notes and highlights); view=highlights → view=notes&type=hl (the address changes in place). */
  BS.legacyHref = function (href) { return String(href).replace(/([?&])view=highlights(?=&|$)/, '$1view=notes&type=hl'); };
  if (q.get('view') === 'highlights') { try { history.replaceState(null, '', BS.legacyHref(location.search)); } catch (e) { /* file:// restrictions */ } q = new URLSearchParams(location.search); if (q.get('view') === 'highlights') { q.set('view', 'notes'); q.set('type', 'hl'); } }
  function pick(v, list) { return list.indexOf(v) >= 0 ? v : null; }
  var dark = false; try { dark = matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { /* ignore */ }
  BS.theme = pick(q.get('theme'), THEMES) || pick(ls('theme'), THEMES) || (dark ? 'smithy-night' : 'smithy-day');
  BS.lang = pick(q.get('lang'), BS.i18n.langs) || pick(ls('lang'), BS.i18n.langs) || 'en';   // default is English (the browser language is not used)
  /* Reading theme resolution (single source): URL rt → the user's explicit choice (localStorage) → 'auto' = follow the app theme.
     BS.rtChoice is the choice itself ('auto' or an RTS value); BS.readingTheme is the resolved value. */
  BS.rtFor = function (theme) { return RT_AUTO[theme] || 'paper'; };
  BS.rtChoice = pick(q.get('rt'), RT_CHOICES) || pick(ls('rt'), RT_CHOICES) || 'auto';
  BS.readingTheme = BS.rtChoice === 'auto' ? BS.rtFor(BS.theme) : BS.rtChoice;
  /* First launch: no view parameter and not previously completed/skipped (no bs.onboarded) → welcome. An explicit view always wins. */
  BS.view = pick(q.get('view'), VIEWS) || (!q.has('view') && !ls('onboarded') ? 'onboarding' : 'library');
  BS.isSmithy = function () { return BS.theme.indexOf('smithy') === 0; };

  function applyAttrs() { root.setAttribute('data-theme', BS.theme); root.setAttribute('data-reading-theme', BS.readingTheme); root.lang = BS.lang; root.setAttribute('data-style', BS.isSmithy() ? 'smithy' : 'minimal'); }
  applyAttrs();

  /* Persistent URL parameters: shell (theme/lang/rt) + view-specific ones (view, book, …) */
  BS.params = function () { return new URLSearchParams(location.search); };
  BS.url = function (view, extra) {
    var p = new URLSearchParams(); p.set('view', view);
    Object.keys(extra || {}).forEach(function (k) { if (extra[k] != null && extra[k] !== '') p.set(k, extra[k]); });
    p.set('theme', BS.theme); p.set('lang', BS.lang); if (BS.rtChoice !== 'auto') p.set('rt', BS.rtChoice);
    return '?' + p.toString();
  };
  /* A view writes its own state to the URL (no re-binding): BS.setParams({mode:'grid', q:''}) — an empty/null value deletes. */
  BS.setParams = function (obj) {
    var p = BS.params(); Object.keys(obj).forEach(function (k) { if (obj[k] == null || obj[k] === '') p.delete(k); else p.set(k, obj[k]); });
    try { history.replaceState(null, '', '?' + p.toString()); } catch (e) { /* file:// restrictions: if the URL is not updated, the state still stays in memory */ }
  };

  var listeners = [];
  function emit(changed) { doc.dispatchEvent(new CustomEvent('bs:change', { detail: { changed: changed, theme: BS.theme, lang: BS.lang, readingTheme: BS.readingTheme } })); }
  /* Custom theme hook (theme editor, views/themeeditor.js): only validated --bs-* values, only on the root element (inline).
     The base theme comes from data-theme; when the app theme changes, custom overrides are cleared. */
  var customNames = [];
  function clearCustom() { customNames.forEach(function (n) { root.style.removeProperty(n); }); customNames = []; }
  BS.applyCustomTheme = function (vars) {
    clearCustom();
    if (!vars) return;
    Object.keys(vars).forEach(function (n) {
      var v = vars[n];
      if (n === '--bs-px' || !/^--bs-[a-z0-9-]+$/.test(n) || typeof v !== 'string' || v.length > 200 || /[;{}<>\\]|url\(|expression\(|@import|javascript:|\/\*/i.test(v)) return;
      root.style.setProperty(n, v); customNames.push(n);
    });
  };
  BS.clearCustomTheme = clearCustom;
  /* Book scope (reader): the open book's reading theme (BS.bookRt) takes precedence over the global choice; the app theme and global choice do not change. */
  BS.bookScope = null; BS.bookRt = null;
  function recomputeRt() { BS.readingTheme = BS.bookRt || (BS.rtChoice === 'auto' ? BS.rtFor(BS.theme) : BS.rtChoice); }
  BS.setBookScope = function (id, rt) {
    var before = BS.readingTheme;
    BS.bookScope = id || null;
    BS.bookRt = id && rt && rt !== 'auto' && RTS.indexOf(rt) >= 0 ? rt : null;
    recomputeRt(); applyAttrs();
    if (BS.readingTheme !== before) emit(['readingTheme']);
  };

  BS.set = function (o) {
    var changed = [], rtBefore = BS.readingTheme, choiceBefore = BS.rtChoice;
    if (o.theme && THEMES.indexOf(o.theme) >= 0 && o.theme !== BS.theme) { BS.theme = o.theme; changed.push('theme'); ls('theme', BS.theme); clearCustom(); }
    if (o.lang && BS.i18n.langs.indexOf(o.lang) >= 0 && o.lang !== BS.lang) { BS.lang = o.lang; changed.push('lang'); ls('lang', BS.lang); }
    /* Reading theme: when in book scope and per-book memory is on, that book's choice (persistent, the global choice does not change); otherwise the global choice (persistent). 'auto' re-enables following. */
    if (o.readingTheme && (o.readingTheme === 'auto' || RTS.indexOf(o.readingTheme) >= 0)) {
      if (BS.bookScope && BS.bookRememberOn && BS.bookRememberOn()) {
        var bk = o.readingTheme === 'auto' ? null : o.readingTheme;
        if (bk !== BS.bookRt) { BS.bookRt = bk; if (BS.onBookRt) BS.onBookRt(BS.bookScope, bk); }
      } else if (o.readingTheme !== BS.rtChoice) { BS.rtChoice = o.readingTheme; ls('rt', BS.rtChoice); }
    }
    recomputeRt();   // when the theme changes, the following choice changes too
    if (BS.readingTheme !== rtBefore || BS.rtChoice !== choiceBefore) changed.push('readingTheme');
    if (!changed.length) return;
    applyAttrs(); BS.setParams({ theme: BS.theme, lang: BS.lang, rt: BS.rtChoice === 'auto' ? null : BS.rtChoice });
    emit(changed);
  };

  /* ---------------------------------------------------------------- art pixel + layout tiers */
  var px = 2;
  function fit() {
    if (window.BookSmithPx) window.BookSmithPx.apply();
    px = parseFloat(getComputedStyle(root).getPropertyValue('--bs-px')) || 2;
    var W = window.innerWidth, H = window.innerHeight, aw = W / px, ah = H / px;
    var layout = aw >= 700 ? 'full' : aw >= 580 ? 'mid' : 'compact', height = ah >= 400 ? 'tall' : ah >= 330 ? 'mid' : 'short';
    var changed = root.getAttribute('data-layout') !== layout || root.getAttribute('data-height') !== height;
    root.setAttribute('data-layout', layout); root.setAttribute('data-height', height);
    /* Scrollbar: Chromium rounds the width to whole CSS pixels; pick the multiple of 6 art pixels closest to it that is a whole number of CSS pixels */
    var best = 6, bd = 9; for (var k = 4; k <= 8; k++) { var w = k * px, d = Math.abs(w - Math.round(w)) + Math.abs(k - 6) * 0.01; if (d < bd) { bd = d; best = k; } }
    root.style.setProperty('--ns-scrollbar-w', best * px + 'px');
    var app = doc.getElementById('ns-app');
    if (app) { app.style.width = Math.floor(W / px) * px + 'px'; app.style.height = Math.floor(H / px) * px + 'px'; }   // the grid snaps to the art pixel
    BS.layout = layout; BS.heightTier = height; BS.px = px; BS.artWidth = aw; BS.artHeight = ah;
    if (shell.side) fitDecor();
    if (changed) emit(['layout']);
  }
  BS.fit = fit;

  /* ---------------------------------------------------------------- lamp rail */
  /* "List first, ornament after": the lamp is visible only if the MEASURED height fits. The item
     count is not part of the decision; the sidebar and the list's real content are measured (product twin:
     src/shell/layout.ts decorFits/useDecorFit). */
  function decorHeight() {
    var layout = root.getAttribute('data-layout'), height = root.getAttribute('data-height');
    if (layout === 'compact' || height === 'short') return 0;
    return (height === 'tall' ? 64 : 50) * px;
  }
  /* If the rail does not fit: a single lantern (14x30 + 30x30 round glow); none in a short window. Product twin: layout.ts lampArtHeight. */
  function lampHeight() {
    return root.getAttribute('data-height') === 'short' ? 0 : 32 * px;
  }
  function decorGaps(side, list) {
    var gaps = 0;
    Array.prototype.forEach.call(side.children, function (child) {
      if (child === list || child === shell.decor) return;
      var cs = getComputedStyle(child);
      if (cs.position === 'absolute' || cs.position === 'fixed') return;   // relative (sign) takes up space in the flow
      var r = child.getBoundingClientRect();
      if (r.height <= 0) return;
      gaps += r.height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
    });
    var ls = getComputedStyle(list);
    gaps += (parseFloat(ls.marginTop) || 0) + (parseFloat(ls.marginBottom) || 0);
    gaps += parseFloat(getComputedStyle(shell.decor).marginBottom) || 0;
    return gaps;
  }
  /* ---------------------------------------------------------------- overflowing menu */
  /* When the list overflows the scrollbar is visible (app.css `[data-nav-overflow="on"]`) and
     an item outside the scroll area (its CENTER not visible) is marked. Product twin:
     src/shell/Sidebar.tsx measureNavOverflow — the criterion is the center; even if the bottom corner samples
     stay behind sep/pers, the item remains visible. */
  function fitNav() {
    var side = shell.side, list = shell.navlist;
    if (!side || !list) return;
    var overflowing = list.scrollHeight > list.clientHeight + 1;
    side.setAttribute('data-nav-overflow', overflowing ? 'on' : 'off');
    /* The edge fades softly in the scrollable direction (product: Sidebar.tsx fadeEdges). */
    var above = list.scrollTop > 1, below = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
    list.setAttribute('data-fade', !overflowing ? 'none' : above && below ? 'both' : above ? 'top' : below ? 'bottom' : 'none');
    var r = list.getBoundingClientRect();
    Array.prototype.forEach.call(list.children, function (child) {
      if (!child || child.tagName !== 'LI') return;
      var a = child.querySelector(':scope > a');
      if (!a) return;
      var b = a.getBoundingClientRect();
      var center = b.top + b.height / 2;
      var clipped = overflowing && (center < r.top || center > r.bottom);
      if (clipped) child.setAttribute('data-clipped', 'true');
      else child.removeAttribute('data-clipped');
    });
  }
  BS.fitNav = fitNav;

  function fitDecor() {
    var side = shell.side, list = shell.navlist;
    if (!side || !list) return;
    var decorH = decorHeight();
    /* clientHeight includes vertical padding: the decision is made against the CONTENT box
       (product twin: src/shell/layout.ts decorFits paddingH). Smithy 7+7, Minimal 6+4 art px. */
    var ss = getComputedStyle(side);
    var padH = (parseFloat(ss.paddingTop) || 0) + (parseFloat(ss.paddingBottom) || 0);
    var contentH = side.clientHeight - padH;
    /* The ornament fades first, then the sign (product twin: layout.ts signFits/signArtHeight, shell.css [data-sign="off"]). */
    var sign = side.querySelector('.ns-sign'), signBox = 0, gaps = decorGaps(side, list);
    if (sign && getComputedStyle(sign).display !== 'none') {
      var sgs = getComputedStyle(sign);
      signBox = sign.getBoundingClientRect().height + (parseFloat(sgs.marginTop) || 0) + (parseFloat(sgs.marginBottom) || 0);
    }
    gaps -= signBox;
    var lay = root.getAttribute('data-layout'), hgt = root.getAttribute('data-height');
    var signH = root.getAttribute('data-style') === 'smithy' ? (lay === 'compact' || hgt === 'short' ? 46 : 68) * px : 0;
    var signOn = !(signH > 0) || list.scrollHeight + signH + gaps <= contentH;
    side.setAttribute('data-sign', signOn ? 'on' : 'off');
    var used = list.scrollHeight + gaps + (signOn ? signBox : 0);
    var state = contentH > 0 && decorH > 0 && used + decorH <= contentH ? 'on'
      : contentH > 0 && lampHeight() > 0 && used + lampHeight() <= contentH ? 'lamp' : 'off';
    side.setAttribute('data-decor', state);
    fitNav();
  }
  BS.fitDecor = fitDecor;

  /* ---------------------------------------------------------------- icons */
  BS.icon = function (name, cls) {
    var s = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = doc.createElementNS('http://www.w3.org/2000/svg', 'use');
    s.setAttribute('class', 'ns-svg ' + (cls || '')); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    u.setAttribute('href', '#i-' + name); s.appendChild(u); return s;
  };
  /* Theme icon: a PNG sprite in Smithy (CSS --bs-art-icon-<name>), a line SVG in Minimal. Fallback: SVG only. */
  BS.themedIcon = function (name, svgName) { var s = el('span.ns-ic', { 'data-ic': name, 'aria-hidden': 'true' }); s.appendChild(BS.icon(svgName || name)); return s; };

  /* ---------------------------------------------------------------- view registry */
  var registry = {}, current = null, ctx = null, cssLoaded = {};
  BS.register = function (name, def) { def.name = name; registry[name] = def; };
  BS.views = registry;

  function loadCss(urls) {
    return Promise.all((urls || []).map(function (u) {
      if (cssLoaded[u]) return cssLoaded[u];
      return (cssLoaded[u] = new Promise(function (res) { var l = el('link', { rel: 'stylesheet', href: u }); l.onload = l.onerror = function () { res(); }; doc.head.appendChild(l); }));
    }));
  }

  /* ---------------------------------------------------------------- shell */
  var shell = {};
  function buildShell() {
    var app = doc.getElementById('ns-app');
    shell.app = app;
    shell.side = el('nav.ns-side.ns-frame.ns-stitch', { 'aria-label': '' });
    shell.sign = el('div.ns-sign', { role: 'img' }, BS.icon('spark', 'ns-spark'), el('span.ns-word', { 'aria-hidden': 'true' }, BS.t('brand.name')));
    shell.navlist = el('ul.ns-navlist');
    shell.sideSlot = el('div.ns-sideslot');          // views can add content to the sidebar (e.g. library: shelves)
    shell.decor = el('div.ns-decor', { 'aria-hidden': 'true' });
    shell.sep = el('div.ns-sep', { 'aria-hidden': 'true' });
    shell.pers = el('button.ns-nav.ns-pers', { type: 'button', 'aria-haspopup': 'dialog', 'data-nav': 'customize' });
    shell.side.append(shell.sign, shell.navlist, shell.sideSlot, shell.decor, shell.sep, shell.pers);
    shell.main = el('div.ns-main', { id: 'ns-main', tabindex: '-1' });
    shell.topbar = el('header.ns-topbar');
    shell.hub = el('div.ns-hub');                   // Room/Notebook tab strip (belongs to the shell; does not disappear when views are redrawn)
    shell.body = el('div.ns-body');
    shell.main.append(shell.topbar, shell.hub, shell.body);
    shell.aside = el('aside.ns-aside');
    shell.layer = el('div.ns-layer', { id: 'ns-layer' });
    shell.live = el('div.ns-live', { 'aria-live': 'polite', 'aria-atomic': 'true' });
    shell.skip = el('a.ns-skip', { href: '#ns-main' });
    shell.skip.addEventListener('click', function (e) { e.preventDefault(); shell.main.focus(); });
    app.append(shell.skip, shell.side, shell.main, shell.aside, shell.layer, shell.live);
    shell.pers.addEventListener('click', function () { openPersonalize(); });
    renderShellText();
    fitDecor();
    if (typeof ResizeObserver === 'function') {
      var decorRo = new ResizeObserver(function () { fitDecor(); });
      decorRo.observe(shell.side); decorRo.observe(shell.navlist);
    }
    shell.navlist.addEventListener('scroll', fitNav, { passive: true });
  }

  function navItem(key) {
    var viewKey = NAV_VIEW[key], label = BS.t('nav.' + key), active = navKeyOf(BS.view) === key;
    var a = el('a.ns-nav', { href: BS.url(viewKey, key === 'reading' && ls('lastBook') ? { book: ls('lastBook') } : null), 'aria-label': label, 'data-nav': key, 'aria-current': active ? 'page' : null },
      BS.themedIcon(NAV_ICON[key] || key), el('span.ns-lb', label), el('span.ns-tip', { 'aria-hidden': 'true' }, label));
    return el('li', a);
  }
  /* Menu items: the four permanent ones + (when a book has been opened) "Back to reading". If the set did not change, the list is not redrawn (focus is kept). */
  function syncNavItems() {
    var want = navKeys().join(','), have = Array.prototype.map.call(shell.navlist.querySelectorAll('a'), function (a) { return a.getAttribute('data-nav'); }).join(',');
    if (want === have) return;
    shell.navlist.textContent = '';
    navKeys().forEach(function (k) { shell.navlist.appendChild(navItem(k)); });
    fitNav();
  }
  /* Room/Notebook tabs: links with their own view (role=tab); Left/Right/Home/End move focus and the tab. */
  function renderHub(force) {
    var key = hubKeyOf(BS.view);
    if (!key) { shell.hub.textContent = ''; shell.hub.removeAttribute('data-hub'); root.setAttribute('data-hub', 'off'); return; }
    root.setAttribute('data-hub', key);
    if (!force && shell.hub.getAttribute('data-hub') === key) {   // same tab group: only the selected tab changes (focus is kept)
      Array.prototype.forEach.call(shell.hub.querySelectorAll('[role=tab]'), function (a) { var on = a.getAttribute('data-tab') === BS.view; a.setAttribute('aria-selected', on ? 'true' : 'false'); a.setAttribute('tabindex', on ? '0' : '-1'); });
      return;
    }
    shell.hub.textContent = ''; shell.hub.setAttribute('data-hub', key);
    var hub = HUBS[key], list = el('div.ns-hub-tabs', { role: 'tablist', 'aria-label': BS.t(hub.label) });
    hub.tabs.forEach(function (tb) {
      var on = tb[0] === BS.view;
      list.appendChild(el('a.ns-hub-tab', { role: 'tab', href: BS.url(tb[0]), id: 'ns-hub-tab-' + tb[0], 'data-tab': tb[0], 'aria-selected': on ? 'true' : 'false', 'aria-controls': 'ns-main', tabindex: on ? '0' : '-1' },
        el('span', BS.t(tb[1]))));
    });
    list.addEventListener('keydown', function (e) {
      var tabs = Array.prototype.slice.call(list.querySelectorAll('[role=tab]')), at = tabs.indexOf(doc.activeElement), to = -1;
      if (at < 0) return;
      if (e.key === 'ArrowRight') to = (at + 1) % tabs.length; else if (e.key === 'ArrowLeft') to = (at - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') to = 0; else if (e.key === 'End') to = tabs.length - 1;
      if (to < 0) return;
      e.preventDefault(); BS.go(hub.tabs[to][0]);
      var next = shell.hub.querySelector('[data-tab="' + hub.tabs[to][0] + '"]'); if (next) next.focus();
    });
    shell.hub.appendChild(list);
  }
  function renderShellText() {
    shell.side.setAttribute('aria-label', BS.t('nav.label'));
    shell.sign.setAttribute('aria-label', BS.t('brand.name'));
    shell.skip.textContent = BS.t('shell.skip');
    shell.navlist.textContent = '';
    navKeys().forEach(function (k) { shell.navlist.appendChild(navItem(k)); });
    renderHub(true);
    var label = BS.t('nav.customize');
    shell.pers.textContent = '';
    shell.pers.setAttribute('aria-label', label);
    shell.pers.append(BS.themedIcon('settings'), el('span.ns-lb', label), el('span.ns-tip', { 'aria-hidden': 'true' }, label));
    shell.main.setAttribute('aria-label', BS.t('shell.content'));
    fitNav();
  }
  function markNav() {
    syncNavItems(); renderHub();
    Array.prototype.forEach.call(shell.navlist.querySelectorAll('a'), function (a) {
      var key = a.getAttribute('data-nav'), active = navKeyOf(BS.view) === key;
      if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    // the Personalize button matches the full Settings page (view=settings); not marked while the panel is open
    if (BS.view === 'settings') shell.pers.setAttribute('aria-current', 'page'); else shell.pers.removeAttribute('aria-current');
  }

  /* ---------------------------------------------------------------- routing */
  function newCtx() {
    return { root: shell.main, topbar: shell.topbar, body: shell.body, aside: shell.aside, sidebar: shell.sideSlot, params: BS.params(), view: BS.view,
      t: BS.t, shell: shell, setAside: function (node) { shell.aside.textContent = ''; if (node) shell.aside.appendChild(node); root.setAttribute('data-aside', node ? 'on' : 'off'); },
      announce: BS.announce };
  }
  BS.announce = function (text) { shell.live.textContent = ''; setTimeout(function () { shell.live.textContent = text; }, 30); };

  function teardown() {
    if (current && current.destroy) { try { current.destroy(); } catch (e) { console.error(e); } }
    current = null;
    if (BS.bookScope) BS.setBookScope(null);   // book scope ends together with the view
    shell.topbar.textContent = ''; shell.body.textContent = ''; shell.aside.textContent = ''; shell.sideSlot.textContent = '';
    root.setAttribute('data-aside', 'off'); BS.closeAllPopovers();
  }

  var mountToken = 0;
  function mount() {
    var token = ++mountToken, def = registry[BS.view];
    teardown(); markNav();
    root.setAttribute('data-view', BS.view);
    var chrome = (def && def.chrome) || 'full'; root.setAttribute('data-chrome', chrome);
    return loadCss(def ? def.css : []).then(function () {
      if (token !== mountToken) return;
      var t0 = performance.now(); ctx = newCtx(); current = def || { render: placeholder };
      (def ? def.render : placeholder)(ctx);
      void shell.main.offsetHeight; BS.perf = { mountMs: performance.now() - t0 };   // measurement: view setup + first layout
      root.setAttribute('data-ready', '1');
      doc.title = BS.t('brand.name') + ' — ' + BS.t(NAV_VIEW.library === BS.view ? 'nav.library' : (BS.view === 'reader' ? 'nav.reading' : 'nav.' + (BS.view === 'settings' ? 'customize' : BS.view)));
      if (BS.view === 'reader' && ctx.params.get('book')) ls('lastBook', ctx.params.get('book'));   // the last opened book for the contextual "Back to reading" item
    });
  }
  BS.mount = mount;
  BS.go = function (view, extra) {
    BS.view = view; var href = BS.url(view, extra);
    try { history.pushState(null, '', href); } catch (e) { location.href = href; return; }
    mount();
  };

  /* Placeholder skeleton: when the view is not registered. A prototype development note (i18n'd), not product text. */
  function placeholder(c) {
    var name = BS.t(BS.view === 'reader' ? 'nav.reading' : (BS.view === 'settings' || BS.view === 'onboarding' ? 'nav.customize' : 'nav.' + BS.view));
    c.topbar.appendChild(el('h1.ns-todo-title', name));
    c.body.appendChild(el('section.ns-todo.ns-panel', { 'aria-label': name },
      el('div.ns-skel.ns-todo-art', { 'aria-hidden': 'true' }),
      el('h2', BS.t('shell.todo.title')), el('p', BS.t('shell.todo.body', { view: BS.view })),
      el('a.ns-btn', { href: BS.url('library') }, BS.t('shell.todo.back'))));
  }

  doc.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="?"]');
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
    var href = BS.legacyHref(a.getAttribute('href')), p = new URLSearchParams(href), v = p.get('view') || 'library';
    e.preventDefault(); BS.view = pick(v, VIEWS) || 'library';
    try { history.pushState(null, '', href); } catch (err) { location.href = href; return; }
    mount();
  });
  window.addEventListener('popstate', function () { var p = BS.params(); BS.view = pick(p.get('view'), VIEWS) || 'library'; mount(); });

  /* ---------------------------------------------------------------- shared UI: popover, menu, dialog, tip, toast */
  var ui = BS.ui = {}, popovers = [], openSeq = 0;   // openSeq: incremented on every popover/dialog open (for the focus decision after menu onPick)
  function focusable(n) { return Array.prototype.slice.call(n.querySelectorAll('button:not([disabled]),[href],input:not([disabled]),[tabindex]:not([tabindex="-1"])')).filter(function (x) { return x.offsetParent !== null || x === doc.activeElement; }); }
  BS.closeAllPopovers = function () { popovers.slice().forEach(function (p) { p.close(true); }); };

  /* ui.popover({anchor, content, placement, label, role, onClose}) → {el, close()}. Esc and an outside click close it; focus returns. */
  ui.popover = function (o) {
    BS.closeAllPopovers();
    ui.hideTip();
    var box = el('div.ns-pop.ns-panel' + (o.cls ? '.' + o.cls : ''), { role: o.role || 'dialog', 'aria-label': o.label || '' }, o.content);
    shell.layer.appendChild(box);
    var prev = doc.activeElement, api = { el: box };
    openSeq++;
    function place() {
      var r = o.anchor.getBoundingClientRect(), b = box.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight, gap = px * 2, x, y;
      if (o.point) { x = o.point.x; y = o.point.y; if (x + b.width > W - gap) x = o.point.x - b.width; if (y + b.height > H - gap) y = o.point.y - b.height; x = Math.min(Math.max(gap, x), Math.max(gap, W - gap - b.width)); y = Math.min(Math.max(gap, y), Math.max(gap, H - gap - b.height)); box.style.left = x + 'px'; box.style.top = y + 'px'; return; }
      if (o.placement === 'right') { x = r.right + gap; y = r.top; } else { x = r.left; y = r.bottom + gap; if (o.placement === 'bottom-end') x = r.right - b.width; }
      if (x + b.width > W - gap) x = Math.max(gap, W - gap - b.width);
      if (y + b.height > H - gap) { y = o.placement === 'right' ? Math.max(gap, H - gap - b.height) : Math.max(gap, r.top - gap - b.height); }
      box.style.left = Math.max(gap, x) + 'px'; box.style.top = Math.max(gap, y) + 'px';
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); api.close(); }
      else if (e.key === 'Tab' && o.role !== 'menu') {
        var f = focusable(box); if (!f.length) return;
        if (e.shiftKey && doc.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && doc.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      } else if (e.key === 'Tab') { api.close(); }
    }
    function onDown(e) { if (!box.contains(e.target) && !o.anchor.contains(e.target)) api.close(true); }
    api.close = function (silent) {
      var i = popovers.indexOf(api); if (i < 0) return; popovers.splice(i, 1);
      box.removeEventListener('keydown', onKey); doc.removeEventListener('mousedown', onDown, true); window.removeEventListener('resize', place);
      box.remove(); o.anchor.setAttribute('aria-expanded', 'false');
      if (o.onClose) o.onClose();
      if (!silent && prev && prev.focus) prev.focus();
    };
    api.place = place;
    popovers.push(api); o.anchor.setAttribute('aria-expanded', 'true');
    box.addEventListener('keydown', onKey); doc.addEventListener('mousedown', onDown, true); window.addEventListener('resize', place);
    place();
    var f = focusable(box); (o.focus || f[0] || box).focus && (o.focus || f[0] || box).focus();
    return api;
  };

  /* ui.menu(anchor, groups, onPick): groups = [{label?, items:[{id, label, checked?, hint?}]}]; arrow keys, Enter/Space select */
  /* Action group (`radio:false`) carries no check box and gets a 12x12 icon slot from its id; a stitch divider above the destructive row; the Smithy group heading is UPPERCASE (toLocaleUpperCase(lang)). opts.point: open at the pointer (right click). */
  var MENU_ICON = { open: 'open', shelf: 'shelf', q: 'queue', unq: 'queue', reveal: 'folder', relink: 'folder', remove: 'bin', 'delete': 'bin', forget: 'bin' };
  var MENU_DESTRUCTIVE = { remove: 1, 'delete': 1, forget: 1 };
  ui.menu = function (anchor, groups, onPick, opts) {
    var list = el('div.ns-menu.ns-stitch', { role: 'menu' }), items = [], smithy = BS.isSmithy();
    var anyIcon = groups.some(function (g) { return g.radio === false && g.items.some(function (it) { return !!(it.icon || MENU_ICON[it.id]); }); });
    groups.forEach(function (g, gi) {
      var action = g.radio === false;
      if (gi > 0) list.appendChild(el('div.ns-menu-sep', { role: 'separator' }));
      if (g.label) list.appendChild(el('div.ns-menu-h', { role: 'presentation' }, smithy ? g.label.toLocaleUpperCase(BS.lang) : g.label));
      g.items.forEach(function (it, ii) {
        var icon = action ? (it.icon || MENU_ICON[it.id]) : null, marked = !action || it.checked !== undefined;
        if (action && ii > 0 && MENU_DESTRUCTIVE[it.id]) list.appendChild(el('div.ns-menu-sep', { role: 'separator' }));
        var b = el('button.ns-menu-i', { type: 'button', role: action ? 'menuitem' : 'menuitemradio', 'aria-checked': action && it.checked === undefined ? null : (it.checked ? 'true' : 'false'), tabindex: '-1', 'data-id': it.id },
          marked ? el('span.ns-menu-mark', { 'aria-hidden': 'true' }) : (anyIcon ? el('span.ns-menu-ic', { 'aria-hidden': 'true', 'data-icon': icon || null }) : null), el('span.ns-menu-l', it.label), it.hint ? el('span.ns-menu-hint', it.hint) : null);
        b.addEventListener('click', function () {
          var gid = g.id, seq; api.close(true); seq = openSeq; onPick(it.id, gid);
          if (openSeq !== seq) return;   // onPick opened a new popover or dialog: focus stays on it
          var rt = (opts && opts.returnTo) || anchor; if (rt.focus && !doc.querySelector('dialog[open]')) rt.focus();
        });
        items.push(b); list.appendChild(b);
      });
    });
    var api = ui.popover({ anchor: anchor, content: list, role: 'menu', label: (opts && opts.label) || '', focus: null, cls: 'ns-menu-pop', point: opts && opts.point });
    var start = items.filter(function (b) { return b.getAttribute('aria-checked') === 'true'; })[0] || items[0]; if (start) { start.tabIndex = 0; start.focus(); }
    list.addEventListener('keydown', function (e) {
      var i = items.indexOf(doc.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); } else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
    });
    return api;
  };

  /* ui.dialog({title, body, actions:[{label, primary, onClick, keepOpen}], keepOpen}) — native <dialog>: focus trap + Esc are built in.
     An action button closes the dialog by default; keepOpen (at action or dialog level) keeps it open, and the caller closes it with d.close(). onClick receives (d). */
  ui.dialog = function (o) {
    ui.hideTip(); BS.closeAllPopovers();
    var d = el('dialog.ns-dialog.ns-panel', { 'aria-label': o.title }), prev = doc.activeElement;
    var acts = (o.actions || []).map(function (a) {
      return el('button.ns-btn' + (a.primary ? '.ns-btn-primary' : '.ns-btn-plate'), { type: 'button', onclick: function () { if (!(a.keepOpen || o.keepOpen)) d.close(); if (a.onClick) a.onClick(d); } }, a.label);
    });
    openSeq++;
    d.append(el('div.ns-dlg-in.ns-stitch', el('h2.ns-dialog-h', o.title), el('div.ns-dialog-b', o.body), el('div.ns-dialog-a', acts)));
    shell.layer.appendChild(d);
    d.addEventListener('close', function () { d.remove(); if (prev && prev.focus) prev.focus(); });
    d.showModal(); return d;
  };

  /* Tip: a single shared element; mouse/focus. ui.tip(anchor, textOrNode). */
  var tipEl = null, tipTimer = 0;
  ui.showTip = function (anchor, content, placement) {
    clearTimeout(tipTimer); ui.hideTip();
    tipEl = el('div.ns-tooltip', { role: 'tooltip' }, content); shell.layer.appendChild(tipEl);
    var r = anchor.getBoundingClientRect(), b = tipEl.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight, g = px * 3, x, y;
    if (placement === 'right') { x = r.right + g; y = r.top; } else { x = r.left + r.width / 2 - b.width / 2; y = r.bottom + g; }
    if (y + b.height > H - g) y = Math.max(g, r.top - g - b.height);
    x = Math.min(Math.max(g, x), W - g - b.width); y = Math.min(Math.max(g, y), H - g - b.height);
    tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  };
  ui.hideTip = function () { clearTimeout(tipTimer); if (tipEl) { tipEl.remove(); tipEl = null; } };
  ui.tipLater = function (anchor, makeContent, placement) { clearTimeout(tipTimer); tipTimer = setTimeout(function () { ui.showTip(anchor, makeContent(), placement); }, 450); };

  /* Toast: also written to the aria-live region. opts.action = {label, onClick}: an action button (e.g. "Undo"); a toast with an action stays for 8 s. */
  ui.toast = function (text, opts) {
    var act = opts && opts.action, timer = 0;
    var t = el('div.ns-toast.ns-plate', { role: 'status' }, el('span.ns-toast-t', text));
    if (act) {
      t.classList.add('ns-toast-a');
      t.appendChild(el('button.ns-btn.ns-toast-act.' + (BS.isSmithy() ? 'ns-btn-primary' : 'ns-btn-quiet'), { 'data-bs-toast-action': '',  type: 'button', onclick: function () { clearTimeout(timer); t.remove(); if (act.onClick) act.onClick(); } }, act.label));
    }
    shell.layer.appendChild(t);
    BS.announce(text); timer = setTimeout(function () { t.remove(); }, act ? 8000 : 3200);
    return t;
  };

  /* Personalize panel: theme (4) · language (2) · reading theme (5). The choice applies instantly; localStorage only "remembers". */
  function openPersonalize() {
    loadCss(['views/misc-settings.css']);   // theme thumbnails (.mi-th*) and reading swatches (.mi-rt-sw) are in the Settings CSS
    var panel = el('div.ns-pers-panel.ns-stitch', { 'data-bs-look-panel': '' });
    var SCENE = { 'smithy-night': 'empty-library-night-1x', 'smithy-day': 'empty-library-day-1x' };
    function thumb(th) {
      var n = el('span.mi-th', { 'data-th': th, 'aria-hidden': 'true' });
      if (SCENE[th]) n.appendChild(el('span.mi-th-scene', { style: { backgroundImage: 'url(../identity/art-v2/scenes/' + SCENE[th] + '.png)' } }));
      else n.appendChild(el('span.mi-th-mock', el('i.s'), el('i.l1'), el('i.l2'), el('i.l3'), el('i.a')));
      return n;
    }
    function up(s) { return BS.isSmithy() ? s.toLocaleUpperCase(BS.lang) : s; }
    /* kind: themes (2x2 thumbnail) · chips (language plaques) · swatches (reading samples, unnamed) */
    function group(title, hint, name, kind, opts, current, set, cur) {
      var g = el('div.ns-pgroup', { role: 'radiogroup', 'aria-label': title }), id = 'pg-' + name;
      g.append(el('h3.ns-ph', { id: id }, el('span', up(title)), cur ? el('span.ns-pers-cur', cur) : null));
      var row = el('div.ns-popts.ns-pers-' + kind);
      opts.forEach(function (o) {
        var pre = kind === 'themes' ? thumb(o.v) : kind === 'swatches' ? el('span.mi-rt-sw', { 'data-reading-theme': o.sw, 'aria-hidden': 'true' }, el('span.mi-rt-aa', BS.t('set.rt.sample'))) : null;
        var b = el('button.ns-opt.ns-pers-o.ns-pers-o-' + kind, { type: 'button', role: 'radio', 'aria-checked': o.v === current ? 'true' : 'false', 'data-v': o.v, lang: o.lang || null, 'aria-label': kind === 'swatches' ? o.label : null, title: kind === 'swatches' ? o.label : null }, pre, kind === 'swatches' ? null : el('span.ns-pers-n', o.label));
        b.addEventListener('click', function () { set(o.v); });
        b.addEventListener('keydown', function (e) {
          var all = Array.prototype.slice.call(row.querySelectorAll('.ns-opt')), i = all.indexOf(b), d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
          if (d) { e.preventDefault(); var n = all[(i + d + all.length) % all.length]; n.focus(); n.click(); }
        });
        row.appendChild(b);
      });
      g.append(row); if (hint) g.append(el('p.ns-pn', hint)); return g;
    }
    function build() {
      panel.textContent = '';
      var head = el('div.ns-ph-row', el('h2.ns-ptitle', up(BS.t('pers.title'))), el('button.ns-btn.ns-pers-x.' + (BS.isSmithy() ? 'ns-btn-plate' : 'ns-btn-quiet'), { type: 'button', 'aria-label': BS.t('pers.close'), onclick: function () { api.close(); } }, BS.icon('x')));
      var sys = (navigator.language || '').toLowerCase().indexOf('tr') === 0 && BS.lang !== 'tr' ? el('div.ns-pnote', el('span', BS.t('pers.sysLang')), el('button.ns-btn', { type: 'button', onclick: function () { BS.set({ lang: 'tr' }); } }, BS.t('pers.sysLang.go'))) : null;
      panel.append(head,
        group(BS.t('pers.theme'), '', 'theme', 'themes', THEMES.map(function (v) { return { v: v, label: BS.t('theme.' + v) }; }), BS.theme, function (v) { BS.set({ theme: v }); }),
        group(BS.t('pers.language'), '', 'lang', 'chips', BS.i18n.langs.map(function (v) { return { v: v, label: BS.i18n.names[v], lang: v }; }), BS.lang, function (v) { BS.set({ lang: v }); }),
        sys,
        group(BS.t('pers.reading'), BS.t('pers.reading.hint'), 'rt', 'swatches', RT_CHOICES.map(function (v) { return { v: v, sw: v === 'auto' ? BS.rtFor(BS.theme) : v, label: v === 'auto' ? BS.t('rd.look.auto', { theme: BS.t('rt.' + BS.rtFor(BS.theme)) }) : BS.t('rt.' + v) }; }), BS.rtChoice, function (v) { BS.set({ readingTheme: v }); }),
        el('div.ns-pfoot', el('a.ns-btn.ns-pers-all.' + (BS.isSmithy() ? 'ns-btn-plate' : 'ns-btn-quiet'), { href: BS.url('settings'), 'data-k': 'all-settings' }, BS.t('pers.all'))));
      /* Full Settings link: close the panel, go to the settings view (focus stays in the view) */
      panel.querySelector('.ns-pfoot a').addEventListener('click', function (e) { e.preventDefault(); api.close(true); BS.go('settings'); });
    }
    build();
    var api = ui.popover({ anchor: shell.pers, content: panel, placement: 'right', label: BS.t('pers.title'), cls: 'ns-pers-pop' });
    function refresh() { var a = doc.activeElement, v = a && a.getAttribute && a.getAttribute('data-v'), inside = panel.contains(a); build(); if (inside && v) { var n = panel.querySelector('[data-v="' + v + '"]'); if (n) n.focus(); } api.place(); }
    doc.addEventListener('bs:change', refresh);
    var oc = api.close; api.close = function (s) { doc.removeEventListener('bs:change', refresh); oc(s); };
  }
  BS.openPersonalize = openPersonalize;

  /* ---------------------------------------------------------------- reaction: language/theme/layout change */
  doc.addEventListener('bs:change', function (e) {
    var c = e.detail.changed || [];
    if (c.indexOf('lang') >= 0) { renderShellText(); markNav(); }
  });
  /* When the language changes only shell text is updated; views listen to bs:change themselves (ARCHITECTURE.md). */

  /* ---------------------------------------------------------------- startup */
  BS.boot = function () {
    if (window.BookSmithPx) window.BookSmithPx.watch();
    buildShell();
    fit();
    window.addEventListener('resize', fit);
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(function () { fit(); });
    mount();
  };
})();
