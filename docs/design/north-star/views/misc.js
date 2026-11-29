/* views/misc.js — shared parts (BS.misc) + the Collections view.
   BS.misc: extra icons (added to the sprite), controls (switch, option group, select, slider, note), theme/language cards, persistent preferences (BS.prefs).
   Collections: manual collection, smart shelf (rule editor), reading list, "Up next" queue; drag-and-drop + keyboard/menu equivalent. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, root = doc.documentElement;
  var M = BS.misc = {};

  /* ---------------------------------------------------------------- preferences (only "remember": localStorage; a status is returned so that failure can be made visible) */
  var DEFAULTS = {
    accel: true, quiet: true, anim: true, workshop: true, hwaccel: true, hereMarker: true, sfx: false, ambience: 'off', volume: 30, focusMin: 25, readMode: 'scroll', readWheel: 'scroll', pageAnim: 'soft', edgeTurn: true,
    readFont: 'serif', readSize: 100, dups: 'skip', coverGen: true, coverExt: true, relink: true, autoUpdate: false, motion: 'system', contrast: false, uiScale: 100, ring: 'standard',
  };
  var failSave = false;   // ?state=error : a "settings save failed" sample
  BS.prefs = {
    defaults: DEFAULTS,
    get: function (k) { var v = BS.ls('set.' + k); if (v == null) return DEFAULTS[k]; var d = DEFAULTS[k]; return typeof d === 'boolean' ? v === '1' : typeof d === 'number' ? (parseFloat(v) || d) : v; },
    set: function (k, v) {
      if (failSave) { M.saveFailed = true; doc.dispatchEvent(new CustomEvent('bs:prefs', { detail: { key: k, ok: false } })); return false; }
      BS.ls('set.' + k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v)); M.saveFailed = false;
      doc.dispatchEvent(new CustomEvent('bs:prefs', { detail: { key: k, ok: true } })); applyA11y(); return true;
    },
  };
  M.setFail = function (on) { failSave = !!on; };

  /* Accessibility preferences are applied while the page opens (before the view is built): motion, contrast, text scale, focus ring thickness. Tokens and numbers only. */
  var RING = { smithy: { thick: [1, 5], xthick: [2, 8] }, minimal: { thick: [2, 6], xthick: [3, 9] } };
  function applyA11y() {
    var p = BS.prefs, sc = p.get('uiScale') / 100, ring = p.get('ring'), st = BS.isSmithy() ? 'smithy' : 'minimal';
    root.setAttribute('data-motion', p.get('motion')); root.setAttribute('data-animations', p.get('anim') ? 'on' : 'off');
    if (p.get('contrast')) root.setAttribute('data-contrast', 'high'); else root.removeAttribute('data-contrast');
    ['ui', 'ui-small', 'ui-large', 'title'].forEach(function (n) {
      var base = { ui: 14, 'ui-small': 12, 'ui-large': 16, title: 22 }[n];
      if (sc === 1) root.style.removeProperty('--bs-font-size-' + n); else root.style.setProperty('--bs-font-size-' + n, Math.round(base * sc * 10) / 10 + 'px');
    });
    if (RING[st][ring]) root.style.setProperty('--bs-focus-ring', '0 0 0 calc(var(--bs-border-width) * ' + RING[st][ring][0] + ') var(--bs-color-focus-inner), 0 0 0 calc(var(--bs-border-width) * ' + RING[st][ring][1] + ') var(--bs-color-focus)');
    else root.style.removeProperty('--bs-focus-ring');
  }
  applyA11y();
  doc.addEventListener('bs:change', function (e) { if (e.detail.changed.indexOf('theme') >= 0) applyA11y(); });

  /* ---------------------------------------------------------------- extra icons: added to the shell's SVG sprite (without touching index.html); used in Minimal and for small marks */
  var PATHS = {
    folder: 'M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.2h8a1.5 1.5 0 0 1 1.5 1.5v8.3A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z',
    grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
    trash: 'M5 7h14M9 7V4.5h6V7M7 7l1 12.5h8L17 7M10 11v5M14 11v5',
    clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
    sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4',
    moon: 'M19 14.5A7.5 7.5 0 0 1 9.5 5 7.5 7.5 0 1 0 19 14.5z',
    globe: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.5 2.5 2.5 14.5 0 17M12 3.5c-2.5 2.5-2.5 14.5 0 17',
    shield: 'M12 3.5l7 2.5v5.5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z',
    lock: 'M6.5 11h11v8.5h-11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
    download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 19.5h14',
    upload: 'M12 15V4M7.5 8L12 3.5 16.5 8M5 19.5h14',
    refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4',
    keyboard: 'M5 6.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 16V8A1.5 1.5 0 0 1 5 6.5zM7 10h.01M10 10h.01M13 10h.01M16 10h.01M8 14h8',
    eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z',
    textsize: 'M4 18l5-12 5 12M5.8 14h6.4M15 18l3-7 3 7M16 16h4',
    contrast: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 3.5v17',
    motion: 'M4 12h6M4 8h4M4 16h4M13 7l7 5-7 5z',
    info: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11v5M12 8h.01',
    drive: 'M3.5 14.5l3-8h11l3 8v4h-17zM3.5 14.5h17M7 17h.01',
    anchor: 'M12 5a1.8 1.8 0 1 0 0 3.6A1.8 1.8 0 0 0 12 5zM12 8.6V20M7.5 12h9M5 14.5c0 3.5 3 5.5 7 5.5s7-2 7-5.5M5 14.5l-1.2 1.6M19 14.5l1.2 1.6',
    compass: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM15.5 8.5l-2 5-5 2 2-5z',
    leaf: 'M5 19C5 10 10 5 19.5 4.5 19 14 14 19 5 19zM5 19l7-7',
    star: 'M12 3.8l2.4 5 5.4.7-4 3.7 1 5.4-4.8-2.7-4.8 2.7 1-5.4-4-3.7 5.4-.7z',
    heart: 'M12 19.5S4.5 15 4.5 9.5A4 4 0 0 1 12 7.5a4 4 0 0 1 7.5 2c0 5.5-7.5 10-7.5 10z',
    flame: 'M12 3.5c1 3.5 5 5 5 9.5a5 5 0 0 1-10 0c0-2 1-3.2 2-4.2 0 1.5.8 2.2 1.5 2.2 0-3-.5-5 1.5-7.5z',
    cap: 'M2.5 9.5L12 5l9.5 4.5L12 14zM6.5 11.5v4.5c0 1.5 2.5 2.7 5.5 2.7s5.5-1.2 5.5-2.7v-4.5M21.5 9.5v5',
    tower: 'M8 20.5V8.5h8v12M7 8.5V5.5h2V7h2V5.5h2V7h2V5.5h2v3M11 20.5v-4h2v4M11 12h2',
    list: 'M8.5 6.5H20M8.5 12H20M8.5 17.5H20M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01',
    arrowup: 'M12 19V5M6 11l6-6 6 6',
    arrowdown: 'M12 5v14M6 13l6 6 6-6',
    volume: 'M4.5 9.5h3.5l4.5-3.5v12L8 14.5H4.5zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11',
    help: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM9.7 9.6a2.4 2.4 0 1 1 3.4 2.2c-.7.4-1.1.9-1.1 1.7M12 16.6h.01',
    grid: 'M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z',
    palette: 'M12 3.5a8.5 8.5 0 1 0 0 17c1.5 0 2-1 1.5-2-.6-1.2.2-2.5 1.6-2.5H17a3.5 3.5 0 0 0 3.5-3.5C20.5 7 16.8 3.5 12 3.5zM8 11h.01M11 8h.01M15 8.5h.01',
    book: 'M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5c-3.5-.5-6.5 0-8.5 1.5zM12 6.5v13',
  };
  M.ICONS = Object.keys(PATHS);
  (function install() {
    var sp = doc.querySelector('svg.ns-sprite'); if (!sp) return;
    var ns = 'http://www.w3.org/2000/svg';
    Object.keys(PATHS).forEach(function (k) {
      if (doc.getElementById('i-m-' + k)) return;
      var s = doc.createElementNS(ns, 'symbol'), p = doc.createElementNS(ns, 'path');
      s.setAttribute('id', 'i-m-' + k); s.setAttribute('viewBox', '0 0 24 24'); p.setAttribute('d', PATHS[k]); s.appendChild(p); sp.appendChild(s);
    });
  })();
  M.icon = function (name, cls) {
    var s = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = doc.createElementNS('http://www.w3.org/2000/svg', 'use');
    s.setAttribute('class', 'ns-svg ' + (cls || '')); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    u.setAttribute('href', '#' + (PATHS[name] ? 'i-m-' : 'i-') + name); s.appendChild(u); return s;
  };

  /* ---------------------------------------------------------------- small helpers */
  M.smithy = function () { return BS.isSmithy(); };
  M.lab = function (s) { return BS.isSmithy() ? s.toLocaleUpperCase(BS.lang) : s; };            // Smithy labels are upper case (correct dotted/dotless I; no CSS text-transform)
  M.num = function (n, o) { return new Intl.NumberFormat(BS.lang, o).format(n); };
  M.date = function (iso, o) { return new Intl.DateTimeFormat(BS.lang, Object.assign({ dateStyle: 'medium', timeZone: 'utc' }, o || {})).format(new Date(iso + 'T12:00:00Z')); };
  M.dur = function (min) { return BS.fmt.duration(min); };   // single source: util.js BS.fmt.duration (short units: 2 hr 5 min / 2 sa 5 dk)
  M.key = function (k) { return t('set.key.' + k); };
  M.uid = (function () { var n = 0; return function (p) { return (p || 'mi') + '-' + (++n); }; })();

  /* Rebuild the DOM: scroll position and focus (data-fk) are kept — views use this when the language/theme changes */
  M.rerender = function (host, build) {
    var a = doc.activeElement, fk = a && a.getAttribute && a.getAttribute('data-fk'), inside = host.contains(a);
    var tops = Array.prototype.map.call(host.querySelectorAll('.ns-scroll'), function (n) { return n.scrollTop; });
    build();
    Array.prototype.forEach.call(host.querySelectorAll('.ns-scroll'), function (n, i) { if (tops[i]) n.scrollTop = tops[i]; });
    if (inside && fk) { var n = host.querySelector('[data-fk="' + fk + '"]'); if (n) n.focus(); }
  };

  /* ---------------------------------------------------------------- controls */
  /* Switch: role=switch; Space/Enter are native button behavior */
  M.toggle = function (checked, onChange, o) {
    o = o || {};
    var b = el('button.mi-tg', { type: 'button', role: 'switch', 'aria-checked': checked ? 'true' : 'false', 'aria-labelledby': o.labelledby || null, 'aria-describedby': o.describedby || null, 'aria-label': o.label || null, 'data-fk': o.fk || null, disabled: o.disabled ? '' : null },
      el('span.mi-tg-track', { 'aria-hidden': 'true' }, el('span.mi-tg-thumb')), el('span.mi-tg-state', { 'aria-hidden': 'true' }, checked ? t('set.on') : t('set.off')));
    b.addEventListener('click', function () { var v = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', v ? 'true' : 'false'); b.lastChild.textContent = v ? t('set.on') : t('set.off'); onChange(v); });
    return b;
  };
  /* Option group (radiogroup): arrow keys navigate and select; a single tabindex */
  M.seg = function (options, value, onChange, o) {
    o = o || {};
    var g = el('div.mi-seg', { role: 'radiogroup', 'aria-label': o.label || null, 'aria-labelledby': o.labelledby || null, 'data-fk': null });
    options.forEach(function (op) {
      var on = op.v === value;
      var b = el('button.mi-opt', { type: 'button', role: 'radio', 'aria-checked': on ? 'true' : 'false', tabindex: on ? '0' : '-1', 'data-v': op.v, 'data-fk': (o.fk || 'seg') + '-' + op.v, lang: op.lang || null, disabled: op.disabled ? '' : null }, op.icon ? M.icon(op.icon) : null, el('span', op.label));
      b.addEventListener('click', function () { choose(b); });
      g.appendChild(b);
    });
    function choose(b) {
      Array.prototype.forEach.call(g.children, function (x) { var on = x === b; x.setAttribute('aria-checked', on ? 'true' : 'false'); x.tabIndex = on ? 0 : -1; });
      onChange(b.getAttribute('data-v'));
    }
    g.addEventListener('keydown', function (e) {
      var all = Array.prototype.filter.call(g.children, function (x) { return !x.disabled; }), i = all.indexOf(doc.activeElement), d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d || i < 0) return; e.preventDefault(); var n = all[(i + d + all.length) % all.length]; n.focus(); choose(n);
    });
    return g;
  };
  /* Select: native <select> (accessible, keyboard-ready) + line arrow */
  M.select = function (options, value, onChange, o) {
    o = o || {};
    var s = el('select.mi-select', { 'aria-label': o.label || null, 'aria-labelledby': o.labelledby || null, 'data-fk': o.fk || null },
      options.map(function (op) { return el('option', { value: op.v, selected: op.v === value ? '' : null }, op.label); }));
    s.addEventListener('change', function () { onChange(s.value); });
    return el('span.mi-selwrap', s, M.icon('chevron-down'));
  };
  M.range = function (min, max, step, value, onInput, o) {
    o = o || {};
    var inp = el('input.mi-range', { type: 'range', min: min, max: max, step: step, value: value, 'aria-label': o.label || null, 'aria-labelledby': o.labelledby || null, 'aria-valuetext': o.fmt ? o.fmt(value) : null, 'data-fk': o.fk || null, disabled: o.disabled ? '' : null });
    var out = el('output.mi-range-out', { 'aria-hidden': 'true' }, o.fmt ? o.fmt(value) : String(value));
    function paint() { inp.style.setProperty('--p', String((inp.value - min) / (max - min) * 100)); }
    inp.addEventListener('input', function () { var v = parseFloat(inp.value); out.textContent = o.fmt ? o.fmt(v) : String(v); if (o.fmt) inp.setAttribute('aria-valuetext', o.fmt(v)); paint(); onInput(v, false); });
    inp.addEventListener('change', function () { onInput(parseFloat(inp.value), true); });
    paint();
    return el('span.mi-rangewrap', inp, out);
  };
  /* Note: color + icon + text together (color alone carries no meaning) */
  M.note = function (kind, content, actions, o) {
    o = o || {};
    var ic = { info: 'info', warn: 'warn', danger: 'warn', ok: 'check' }[kind];
    return el('div.mi-note', { 'data-kind': kind, role: o.role || (kind === 'danger' ? 'alert' : 'status') }, el('span.mi-note-ic', M.icon(ic)), el('div.mi-note-b', content), actions && actions.length ? el('div.mi-note-a', actions) : null);
  };
  /* Progress bar: groove + warming ingot in Smithy, flat in Minimal; pct 0..1; indeterminate skeleton */
  M.bar = function (pct, o) {
    o = o || {};
    var b = el('span.mi-bar', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': o.busy ? null : String(Math.round(pct * 100)), 'aria-label': o.label || null, 'aria-valuetext': o.text || null, 'data-busy': o.busy ? '1' : null, style: { '--w': String(Math.round(126 * Math.min(1, pct))), '--f': String(Math.min(1, pct)) } }, el('i'));
    return b;
  };
  M.row = function (label, desc, control, o) {
    o = o || {};
    var id = M.uid('lb'), did = desc ? M.uid('ds') : null;
    var r = el('div.mi-row', { 'data-wide': o.wide ? '1' : null }, el('div.mi-row-t', el('span.mi-row-l', { id: id }, label), desc ? el('span.mi-row-d', { id: did }, desc) : null), el('div.mi-row-c', typeof control === 'function' ? control(id, did) : control));
    return r;
  };

  /* ---------------------------------------------------------------- theme and language cards (shared by Settings + First launch) */
  var SCENE = { 'smithy-night': 'empty-library-night-1x', 'smithy-day': 'empty-library-day-1x' };
  var TH = ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark'];
  function thumb(th) {
    var n = el('span.mi-th', { 'data-th': th, 'aria-hidden': 'true' });
    if (SCENE[th]) n.appendChild(el('span.mi-th-scene', { style: { backgroundImage: 'url(../identity/art-v2/scenes/' + SCENE[th] + '.png)' } }));   // art-v2 scene: window + shelf (inline like a cover, relative to the document)
    else n.appendChild(el('span.mi-th-mock', el('i.s'), el('i.l1'), el('i.l2'), el('i.l3'), el('i.a')));       // Minimal: plain mockup (sidebar + rows + a single accent)
    return n;
  }
  M.themeCards = function (o) {
    o = o || {};
    var g = el('div.mi-themes' + (o.small ? '.small' : ''), { role: 'radiogroup', 'aria-label': t('set.app.theme') });
    TH.forEach(function (th) {
      var on = BS.theme === th;
      var b = el('button.mi-theme', { type: 'button', role: 'radio', 'aria-checked': on ? 'true' : 'false', tabindex: on ? '0' : '-1', 'data-v': th, 'data-fk': 'theme-' + th },
        thumb(th), el('span.mi-theme-t', el('span.mi-theme-n', t('theme.' + th)), o.small ? null : el('span.mi-theme-d', t('set.theme.' + th + '.d'))),
        on ? el('span.mi-theme-chk', { 'aria-hidden': 'true' }, BS.icon('check')) : null);
      b.addEventListener('click', function () { BS.set({ theme: th }); });
      g.appendChild(b);
    });
    g.addEventListener('keydown', function (e) {
      var all = Array.prototype.slice.call(g.children), i = all.indexOf(doc.activeElement), d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d || i < 0) return; e.preventDefault(); var n = all[(i + d + all.length) % all.length]; n.focus(); n.click();
    });
    return g;
  };
  M.langCards = function (o) {
    o = o || {};
    var g = el('div.mi-langs', { role: 'radiogroup', 'aria-label': t('set.lang.h') });
    BS.i18n.langs.forEach(function (l) {
      var on = BS.lang === l;
      var b = el('button.mi-lang', { type: 'button', role: 'radio', 'aria-checked': on ? 'true' : 'false', tabindex: on ? '0' : '-1', 'data-v': l, lang: l, 'data-fk': 'lang-' + l },
        el('span.mi-lang-n', BS.i18n.names[l]), el('span.mi-lang-d', t('set.lang.' + l + '.d')), on ? el('span.mi-theme-chk', { 'aria-hidden': 'true' }, BS.icon('check')) : null);
      b.addEventListener('click', function () { BS.set({ lang: l }); });
      g.appendChild(b);
    });
    g.addEventListener('keydown', function (e) {
      var all = Array.prototype.slice.call(g.children), i = all.indexOf(doc.activeElement), d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d || i < 0) return; e.preventDefault(); var n = all[(i + d + all.length) % all.length]; n.focus(); n.click();
    });
    return g;
  };
  /* Reading theme: each card shows ITS OWN reading theme (data-reading-theme can also be applied to an element) -> live preview */
  M.readingCards = function () {
    var g = el('div.mi-rts', { role: 'radiogroup', 'aria-label': t('set.rt.h') });
    /* First card: follow the app theme (default). Its preview is the reading theme currently being followed; whether it is selected comes from BS.rtChoice */
    ['auto'].concat(BS.READING_THEMES).forEach(function (rt) {
      var on = BS.rtChoice === rt, sw = rt === 'auto' ? BS.rtFor(BS.theme) : rt;
      var b = el('button.mi-rt', { type: 'button', role: 'radio', 'aria-checked': on ? 'true' : 'false', tabindex: on ? '0' : '-1', 'data-v': rt, 'data-fk': 'rt-' + rt },
        el('span.mi-rt-sw', { 'data-reading-theme': sw, 'aria-hidden': 'true' }, el('span.mi-rt-aa', t('set.rt.sample')), el('span.mi-rt-lines', el('i'), el('i'))), el('span.mi-rt-n', t(rt === 'auto' ? 'rt.auto' : 'rt.' + rt)), on ? el('span.mi-theme-chk', { 'aria-hidden': 'true' }, BS.icon('check')) : null);
      b.addEventListener('click', function () { BS.set({ readingTheme: rt }); });
      g.appendChild(b);
    });
    g.addEventListener('keydown', function (e) {
      var all = Array.prototype.slice.call(g.children), i = all.indexOf(doc.activeElement), d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d || i < 0) return; e.preventDefault(); var n = all[(i + d + all.length) % all.length]; n.focus(); n.click();
    });
    return g;
  };

  /* Page title (top bar): a pixel title on a slab in Smithy, a large title in Minimal */
  M.title = function (text, sub, extra) {
    return el('div.mi-head', el('div.mi-head-t', el('h1.mi-title', text), sub ? el('p.mi-sub', sub) : null), extra || null);
  };
  M.skeleton = function (rows) {
    var box = el('div.mi-skel', { 'aria-busy': 'true' }, el('p.ns-sr', { role: 'status' }, t('mi.loading')));
    for (var i = 0; i < (rows || 4); i++) box.appendChild(el('span.ns-skel.mi-skel-l', { 'aria-hidden': 'true', style: { '--w': String(90 - (i % 3) * 18) } }));
    return box;
  };

  /* ================================================================ COLLECTIONS */
  var DATA = BS.data.misc, books = BS.data.books;
  var COLORS = ['yellow', 'green', 'blue', 'pink', 'purple', 'ember'], CICONS = ['book', 'anchor', 'compass', 'leaf', 'star', 'heart', 'flame', 'cap', 'tower', 'moon'];
  var FIELDS = {
    status: { ops: ['is', 'isnot'], vals: ['new', 'reading', 'finished'] },
    added: { ops: ['within'], num: true, def: 30 },
    notes: { ops: ['is'], vals: ['yes', 'no'] },
    kind: { ops: ['is', 'isnot'], vals: ['book', 'manga', 'comic', 'article'] },
    format: { ops: ['is', 'isnot'], vals: ['pdf', 'epub', 'cbz', 'cbr'] },
    pages: { ops: ['gt', 'lt'], num: true, def: 300 },
  };
  var FKEYS = ['status', 'added', 'notes', 'kind', 'format', 'pages'];
  var C = null, CS = null;   // collection data (deep copy) and view state
  var cleanups = [], dragging = null, hold = null;

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function bookOf(id) { return BS.data.book(id); }
  function colOf(id) { for (var i = 0; i < C.length; i++) if (C[i].id === id) return C[i]; return null; }
  function colName(c) { return c.name || t(c.nameKey); }
  function statusOf(b) { return b.progress >= 1 ? 'finished' : b.progress > 0 ? 'reading' : 'new'; }
  function daysAgo(iso) { return Math.round((new Date(DATA.today) - new Date(iso)) / 864e5); }
  function matchRow(b, r) {
    var f = r.f, op = r.op, v = r.v;
    if (f === 'status') return (statusOf(b) === v) === (op === 'is');
    if (f === 'added') return daysAgo(b.added) <= v;
    if (f === 'notes') return (BS.data.highlightsOf(b.id).length > 0) === (v === 'yes');
    if (f === 'kind') return (b.kind === v) === (op === 'is');
    if (f === 'format') return (b.format === v) === (op === 'is');
    if (f === 'pages') return op === 'gt' ? b.pages > v : b.pages < v;
    return false;
  }
  function evalRules(rules) {
    return books.filter(function (b) {
      var hits = rules.rows.map(function (r) { return matchRow(b, r); });
      if (!rules.rows.length) return false;
      return rules.match === 'any' ? hits.some(Boolean) : hits.every(Boolean);
    });
  }
  function booksOf(c) {
    if (c.type === 'smart') return evalRules(c.rules).sort(function (a, b) { return BS.cmpTr(a.title, b.title); });
    return c.books.map(bookOf).filter(Boolean);
  }
  function inQueue(id) { return colOf('queue').books.indexOf(id) >= 0; }
  function sayAdded(book, c) { var m = t('col.live.added', { title: book.title, name: colName(c) }); ui.toast(m); }

  function addTo(c, id) {
    if (c.type === 'smart') return false;
    if (c.books.indexOf(id) >= 0) { ui.toast(t('col.live.already', { title: bookOf(id).title, name: colName(c) })); return false; }
    c.books.push(id); sayAdded(bookOf(id), c); return true;
  }
  function removeFrom(c, id) { var i = c.books.indexOf(id); if (i >= 0) { c.books.splice(i, 1); BS.announce(t('col.live.removed', { title: bookOf(id).title, name: colName(c) })); } }
  function move(arr, id, dir) { var i = arr.indexOf(id), j = i + dir; if (i < 0 || j < 0 || j >= arr.length) return false; arr.splice(i, 1); arr.splice(j, 0, id); return true; }

  /* ------------------------------------------------ view state */
  function initState(c) {
    var p = c.params, state = p.get('state');
    C = clone(DATA.collections);
    if (state === 'none') C = [];
    if (state === 'empty') { C.forEach(function (x) { if (x.id === 'sea') x.books = []; }); }
    var sel = p.get('c');
    CS = { sel: colOf(sel) ? sel : (state === 'empty' ? 'sea' : (C.length ? C[0].id : null)), mode: ['shelf', 'grid', 'list'].indexOf(p.get('mode')) >= 0 ? p.get('mode') : (BS.ls('col.mode') || (BS.isSmithy() ? 'shelf' : 'grid')), state: state || 'ready', cols: 4, ro: null };
  }
  function mode() { return CS.mode === 'shelf' && !BS.isSmithy() ? 'grid' : CS.mode; }
  function urlState() { BS.setParams({ c: CS.sel, mode: CS.mode }); }

  /* ------------------------------------------------ DOM: book item (library component language) */
  function lab(s) { return M.lab(s); }
  function barEl(b) { var w = Math.round(38 * Math.min(1, b.progress)), fin = b.progress >= 1; return el('span.bk-bar' + (fin ? '.fin' : ''), { 'aria-hidden': 'true', style: { '--w': String(fin ? 28 : Math.max(3, w)) } }, el('i')); }
  function bookEl(b, c) {
    var started = b.progress > 0, fin = b.progress >= 1, m = mode();
    var item = el('div.bk', { role: 'listitem', draggable: 'true', 'data-id': b.id, 'data-kind': b.kind, 'data-state': fin ? 'finished' : started ? 'reading' : 'new' });
    var cover = el('span.bk-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(b) } }, el('span.bk-kind', { 'data-kind': b.kind }, el('span.bk-kind-t', t('lib.kind1.' + b.kind))));
    var meta = m === 'grid' ? el('span.bk-meta', el('span.bk-last', b.lastOpened ? t('lib.book.lastRead', { when: BS.fmt.rel(b.lastOpened) }) : t('lib.book.never'))) : null;
    var prog = started && m !== 'list' ? el('span.bk-prog', barEl(b), fin ? el('span.bk-seal', { title: t('lib.book.seal') }, BS.icon('check'), el('span.bk-seal-t', t('lib.book.finished'))) : el('span.bk-pct', BS.fmt.pct(b.progress))) : null;
    var plate = el('span.bk-plate.ns-plate', el('span.bk-title', b.title), el('span.bk-author', b.author), meta, prog);
    var wide = m !== 'list' ? null : el('span.bk-wide', el('span.bk-c-fmt', b.format.toUpperCase()), el('span.bk-c-type', t('lib.kind1.' + b.kind)),
      el('span.bk-c-prog', started ? [el('span.bk-bar.big', { 'aria-hidden': 'true', style: { '--w': String(fin ? 62 : Math.max(3, Math.round(62 * b.progress))) } }, el('i')), el('span.bk-pct', BS.fmt.pct(b.progress))] : el('span.bk-pct.faint', t('lib.book.new'))),
      el('span.bk-c-last', b.lastOpened ? BS.fmt.rel(b.lastOpened) : '—'), el('span.bk-c-time', b.minutes ? BS.fmt.duration(b.minutes) : '—'));
    var a = el('a.bk-link', { href: BS.url('reader', { book: b.id }), tabindex: '-1', 'aria-label': t('lib.book.aria', { title: b.title, author: b.author, kind: t('lib.kind1.' + b.kind), format: b.format.toUpperCase() }) }, cover, plate, wide);
    item.appendChild(a);
    item.appendChild(el('button.bk-more', { type: 'button', tabindex: '-1', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': t('lib.menu.more', { title: b.title }), onclick: function (e) { e.stopPropagation(); bookMenu(b, c, e.currentTarget); } }, BS.icon('more')));
    item.addEventListener('dragstart', function (e) { dragging = { id: b.id, from: c.id }; try { e.dataTransfer.setData('text/plain', b.id); e.dataTransfer.effectAllowed = 'copyMove'; } catch (err) { /* ignore if there is no DataTransfer */ } doc.documentElement.setAttribute('data-dragging', '1'); });
    item.addEventListener('dragend', function () { dragging = null; doc.documentElement.removeAttribute('data-dragging'); clearDrop(); });
    return item;
  }
  function clearDrop() { Array.prototype.forEach.call(doc.querySelectorAll('.is-drop'), function (n) { n.classList.remove('is-drop'); }); }

  /* Book menu: open · remove from this collection · Up next · add to collection (keyboard/menu equivalent of drag-and-drop) */
  function bookMenu(b, c, anchor) {
    var q = inQueue(b.id), groups = [{ id: 'act', radio: false, items: [{ id: 'open', label: t('col.menu.open') }].concat(c.type === 'manual' || c.type === 'list' || c.type === 'queue' ? [{ id: 'remove', label: t('col.menu.remove') }] : []).concat(c.id !== 'queue' ? [{ id: 'queue', label: q ? t('col.menu.unqueue') : t('col.menu.queue') }] : []) }];
    var targets = C.filter(function (x) { return x.type !== 'smart' && x.id !== c.id && x.id !== 'queue'; });
    if (targets.length) groups.push({ id: 'add', label: t('col.menu.addto'), radio: false, items: targets.map(function (x) { return { id: x.id, label: colName(x), hint: x.books.indexOf(b.id) >= 0 ? t('col.menu.in') : '' }; }) });
    anchor.closest('.bk, .mi-oi') && anchor.closest('.bk, .mi-oi').setAttribute('data-menu', '1');
    var api = ui.menu(anchor, groups, function (id, g) {
      if (g === 'add') { addTo(colOf(id), b.id); renderRail(); return; }
      if (id === 'open') BS.go('reader', { book: b.id });
      else if (id === 'remove') { removeFrom(c, b.id); update(); }
      else if (id === 'queue') { if (q) removeFrom(colOf('queue'), b.id); else addTo(colOf('queue'), b.id); update(); }
    }, { label: t('lib.menu.more', { title: b.title }) });
    var oc = api.close; api.close = function (s) { var h = anchor.closest('.bk, .mi-oi'); if (h) h.removeAttribute('data-menu'); oc(s); };
  }

  /* ------------------------------------------------ left list (rail) */
  function iconFor(c) { return c.icon; }
  function railItem(c) {
    var sel = c.id === CS.sel, n = booksOf(c).length;
    var b = el('button.mi-ri', { type: 'button', 'data-id': c.id, 'data-type': c.type, 'data-color': c.color, 'aria-current': sel ? 'true' : null, 'data-fk': 'rail-' + c.id, 'aria-label': colName(c) + ', ' + t('col.count', { count: n }) },
      el('span.mi-ri-ic', { 'aria-hidden': 'true' }, M.icon(iconFor(c))), el('span.mi-ri-n', colName(c)), el('span.mi-ri-c', { 'aria-hidden': 'true' }, M.num(n)));
    b.addEventListener('click', function () { select(c.id); });
    b.addEventListener('keydown', function (e) {
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && c.type !== 'queue' && !c.system) { e.preventDefault(); moveCol(c.id, e.key === 'ArrowUp' ? -1 : 1, true); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); var all = Array.prototype.slice.call(CS.rail.querySelectorAll('.mi-ri')), i = all.indexOf(b), n2 = all[i + (e.key === 'ArrowDown' ? 1 : -1)]; if (n2) n2.focus(); }
      else if (e.key === 'F2' && !c.system) { e.preventDefault(); select(c.id); startRename(); }
      else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); railMenu(c, b); }
    });
    if (c.type !== 'smart') {    // drop target
      b.addEventListener('dragover', function (e) { if (!dragging) return; e.preventDefault(); try { e.dataTransfer.dropEffect = 'copy'; } catch (err) { /* ignore */ } b.classList.add('is-drop'); });
      b.addEventListener('dragleave', function () { b.classList.remove('is-drop'); });
      b.addEventListener('drop', function (e) { e.preventDefault(); b.classList.remove('is-drop'); if (!dragging) return; var id = dragging.id; dragging = null; if (addTo(c, id)) { renderRail(); update(); } });
    }
    var li = el('li', b);
    if (!c.system) { var mb = el('button.mi-ri-more', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': t('col.menu.for', { name: colName(c) }), onclick: function (e) { railMenu(c, e.currentTarget); } }, BS.icon('more')); li.appendChild(mb); }
    return li;
  }
  function railMenu(c, anchor) {
    var idx = C.filter(function (x) { return !x.system; }), i = idx.indexOf(c);
    ui.menu(anchor, [{ id: 'a', radio: false, items: [{ id: 'rename', label: t('col.menu.rename') }, { id: 'style', label: t('col.menu.style') }].concat(i > 0 ? [{ id: 'up', label: t('col.menu.up') }] : []).concat(i < idx.length - 1 ? [{ id: 'down', label: t('col.menu.down') }] : []).concat([{ id: 'del', label: t('col.menu.delete') }]) }], function (id) {
      if (id === 'rename') { select(c.id); startRename(); } else if (id === 'style') { select(c.id); openStyle(); }
      else if (id === 'up') moveCol(c.id, -1); else if (id === 'down') moveCol(c.id, 1); else if (id === 'del') confirmDelete(c);
    }, { label: t('col.menu.for', { name: colName(c) }) });
  }
  function moveCol(id, dir, keepFocus) {
    var c = colOf(id), pool = C.filter(function (x) { return !x.system && x.type === c.type; }), i = pool.indexOf(c), j = i + dir; if (j < 0 || j >= pool.length) return;
    var a = C.indexOf(c), b = C.indexOf(pool[j]); C.splice(a, 1); C.splice(b, 0, c); renderRail();
    if (keepFocus) { var n = CS.rail.querySelector('[data-id="' + id + '"]'); if (n) n.focus(); }
    BS.announce(t('col.live.moved', { name: colName(c), n: C.filter(function (x) { return !x.system; }).indexOf(c) + 1 }));
  }
  function renderRail() {
    var rail = CS.rail; rail.textContent = '';
    var groups = [['queue', t('col.g.queue'), function (c) { return c.type === 'queue'; }], ['manual', t('col.g.manual'), function (c) { return c.type === 'manual'; }], ['list', t('col.g.list'), function (c) { return c.type === 'list'; }], ['smart', t('col.g.smart'), function (c) { return c.type === 'smart'; }]];
    /* Harmony: with a single group the group heading repeats the page title; with no separate group it is hidden (product: Collections.tsx). */
    var shown = groups.filter(function (g) { return C.some(g[2]) || g[0] === 'manual'; }), single = shown.length === 1;
    groups.forEach(function (g) {
      var items = C.filter(g[2]); if (!items.length && g[0] !== 'manual') return;
      var ul = el('ul.mi-rail-l', single ? { 'aria-label': t('col.rail') } : { 'aria-labelledby': 'mi-g-' + g[0] }, items.map(railItem));
      if (single) rail.append(ul);
      else rail.append(el('h2.mi-rail-h', { id: 'mi-g-' + g[0] }, lab(g[1])), ul);
    });
    if (!C.length) rail.appendChild(el('p.mi-rail-none', t('col.none.rail')));
    rail.appendChild(el('button.mi-rail-new', { type: 'button', onclick: newDialog }, M.icon('plus'), el('span', t('col.new'))));
  }
  function select(id) { CS.sel = id; urlState(); renderRail(); update(); var n = CS.rail.querySelector('[data-id="' + id + '"]'); if (n && doc.activeElement && CS.rail.contains(doc.activeElement)) n.focus(); }

  /* ------------------------------------------------ detail pane */
  function swatch(color) { return el('span.mi-sw', { 'data-color': color, 'aria-hidden': 'true' }); }
  function startRename() {
    var c = colOf(CS.sel); if (!c || c.system) return;
    var h = CS.detail.querySelector('.mi-d-name'); if (!h) return;
    var inp = el('input.mi-d-edit', { type: 'text', value: colName(c), 'aria-label': t('col.rename.label'), maxlength: '40', 'data-fk': 'rename' });
    h.replaceWith(inp); inp.focus(); inp.select();
    var done = false;
    function commit(save) { if (done) return; done = true; var v = inp.value.trim(); if (save && v && v !== colName(c)) { c.name = v; BS.announce(t('col.live.renamed', { name: v })); } renderRail(); update(); var n = CS.detail.querySelector('.mi-d-rename'); if (n) n.focus(); }
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); commit(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commit(false); } });
    inp.addEventListener('blur', function () { commit(true); });
  }
  function openStyle() {
    var c = colOf(CS.sel), anchor = CS.detail.querySelector('.mi-d-style'); if (!c || !anchor) return;
    var box = el('div.mi-style', el('h3.mi-style-h', t('col.style.color')), el('div.mi-style-g', { role: 'radiogroup', 'aria-label': t('col.style.color') }), el('h3.mi-style-h', t('col.style.icon')), el('div.mi-style-g.icons', { role: 'radiogroup', 'aria-label': t('col.style.icon') }));
    var cg = box.children[1], ig = box.children[3];
    function build() {
      cg.textContent = ''; ig.textContent = '';
      COLORS.forEach(function (k) { var b = el('button.mi-pick', { type: 'button', role: 'radio', 'aria-checked': c.color === k ? 'true' : 'false', 'aria-label': t('col.color.' + k), title: t('col.color.' + k), 'data-fk': 'pc-' + k }, swatch(k)); b.addEventListener('click', function () { c.color = k; build(); renderRail(); updateHead(); (cg.querySelector('[data-fk="pc-' + k + '"]') || cg).focus(); }); cg.appendChild(b); });
      CICONS.forEach(function (k) { var b = el('button.mi-pick', { type: 'button', role: 'radio', 'aria-checked': c.icon === k ? 'true' : 'false', 'aria-label': t('col.icon.' + k), title: t('col.icon.' + k), 'data-fk': 'pi-' + k }, M.icon(k)); b.addEventListener('click', function () { c.icon = k; build(); renderRail(); updateHead(); (ig.querySelector('[data-fk="pi-' + k + '"]') || ig).focus(); }); ig.appendChild(b); });
    }
    build();
    ui.popover({ anchor: anchor, content: box, placement: 'bottom', label: t('col.menu.style') });
  }
  function confirmDelete(c) {
    ui.dialog({ title: t('col.del.h', { name: colName(c) }), body: [el('p', t('col.del.p'))], actions: [{ label: t('ui.cancel') }, { label: t('col.menu.delete'), primary: true, onClick: function () { var i = C.indexOf(c); C.splice(i, 1); BS.announce(t('col.live.deleted', { name: colName(c) })); if (CS.sel === c.id) CS.sel = C.length ? C[0].id : null; urlState(); renderRail(); update(); } }] });
  }

  /* ------------------------------------------------ new collection + add book + rule editor (dialogs) */
  function newDialog() {
    var kind = 'manual', color = 'blue', name = '';
    var inp = el('input.mi-input', { type: 'text', maxlength: '40', placeholder: t('col.new.ph'), 'aria-label': t('col.new.name'), 'data-fk': 'newname' });
    inp.addEventListener('input', function () { name = inp.value; });
    var seg = M.seg([{ v: 'manual', label: t('col.type.manual') }, { v: 'list', label: t('col.type.list') }, { v: 'smart', label: t('col.type.smart') }], kind, function (v) { kind = v; hint.textContent = t('col.type.' + v + '.d'); }, { label: t('col.new.kind') });
    var hint = el('p.mi-hint', t('col.type.manual.d'));
    var cg = el('div.mi-style-g', { role: 'radiogroup', 'aria-label': t('col.style.color') });
    function paint() { cg.textContent = ''; COLORS.forEach(function (k) { var b = el('button.mi-pick', { type: 'button', role: 'radio', 'aria-checked': color === k ? 'true' : 'false', 'aria-label': t('col.color.' + k), title: t('col.color.' + k) }, swatch(k)); b.addEventListener('click', function () { color = k; paint(); }); cg.appendChild(b); }); }
    paint();
    var body = el('div.mi-form', el('label.mi-lbl', t('col.new.name'), inp), el('div.mi-lbl', el('span', t('col.new.kind')), seg, hint), el('div.mi-lbl', el('span', t('col.style.color')), cg));
    var d = ui.dialog({ title: t('col.new'), body: body, actions: [{ label: t('ui.cancel') }, { label: t('col.new.create'), primary: true, onClick: function () {
      var id = 'u' + (C.length + 1) + kind, c = { id: id, type: kind, name: name.trim() || t('col.new.default'), icon: kind === 'smart' ? 'spark' : kind === 'list' ? 'list' : 'book', color: color, books: [] };
      if (kind === 'smart') c.rules = { match: 'all', rows: [{ f: 'status', op: 'is', v: 'reading' }] };
      C.push(c); select(c.id); BS.announce(t('col.live.created', { name: colName(c) }));
    } }] });
    inp.focus();
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); d.querySelector('.ns-btn-primary').click(); } });
  }
  function addBooksDialog() {
    var c = colOf(CS.sel), picked = {}, q = '';
    var search = el('input.mi-input', { type: 'search', placeholder: t('col.add.ph'), 'aria-label': t('col.add.search'), autocomplete: 'off', 'data-fk': 'addq' });
    var list = el('ul.mi-addlist.ns-scroll'), count = el('p.mi-hint', { role: 'status' });
    function draw() {
      var tokens = BS.fold(q).split(' ').filter(Boolean), n = 0; list.textContent = '';
      books.forEach(function (b) {
        if (c.books.indexOf(b.id) >= 0) return;
        var f = BS.fold(b.title + ' ' + b.author); if (tokens.some(function (x) { return f.indexOf(x) < 0; })) return;
        n++; var id = 'ab-' + b.id, cb = el('input', { type: 'checkbox', id: id, checked: picked[b.id] ? '' : null });
        cb.addEventListener('change', function () { picked[b.id] = cb.checked; sync(); });
        list.appendChild(el('li', el('label.mi-addrow', { for: id }, cb, el('span.mi-addrow-cv', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(b) } }), el('span.mi-addrow-t', el('b', b.title), el('span', b.author)))));
      });
      if (!n) list.appendChild(el('li.mi-addnone', t('col.add.none')));
    }
    function sync() { var k = Object.keys(picked).filter(function (x) { return picked[x]; }).length; count.textContent = t('col.add.n', { count: k }); }
    search.addEventListener('input', function () { q = search.value; draw(); });
    draw(); sync();
    ui.dialog({ title: t('col.add.h', { name: colName(c) }), body: el('div.mi-form', search, list, count), actions: [{ label: t('ui.cancel') }, { label: t('col.add.go'), primary: true, onClick: function () {
      var ids = Object.keys(picked).filter(function (x) { return picked[x]; }); ids.forEach(function (id) { c.books.push(id); });
      if (ids.length) BS.announce(t('col.live.addedn', { count: ids.length, name: colName(c) })); renderRail(); update();
    } }] });
    search.focus();
  }
  function rulesDialog() {
    var c = colOf(CS.sel), work = clone(c.rules);
    var body = el('div.mi-form'), count = el('p.mi-count', { 'aria-live': 'polite', role: 'status' }), rowsBox = el('div.mi-rules-rows');
    function valControl(r, i) {
      var F = FIELDS[r.f];
      if (F.num) { var inp = el('input.mi-input.num', { type: 'number', min: '1', max: '5000', value: r.v, 'aria-label': t('col.rule.value'), 'data-fk': 'rv-' + i }); inp.addEventListener('input', function () { r.v = Math.max(1, parseInt(inp.value, 10) || 1); live(); }); return el('span.mi-numwrap', inp, el('span', t(r.f === 'added' ? 'col.rule.days' : 'col.rule.pagesu'))); }
      return M.select(F.vals.map(function (v) { return { v: v, label: t('col.val.' + r.f + '.' + v) }; }), r.v, function (v) { r.v = v; live(); }, { label: t('col.rule.value'), fk: 'rv-' + i });
    }
    function drawRows() {
      rowsBox.textContent = '';
      work.rows.forEach(function (r, i) {
        var F = FIELDS[r.f];
        var rm = el('button.mi-iconbtn', { type: 'button', 'aria-label': t('col.rule.remove'), disabled: work.rows.length < 2 ? '' : null, onclick: function () { work.rows.splice(i, 1); drawRows(); live(); } }, M.icon('x'));
        rowsBox.appendChild(el('div.mi-rule', { role: 'group', 'aria-label': t('col.rule.n', { n: i + 1 }) },
          M.select(FKEYS.map(function (f) { return { v: f, label: t('col.field.' + f) }; }), r.f, function (v) { r.f = v; r.op = FIELDS[v].ops[0]; r.v = FIELDS[v].num ? FIELDS[v].def : FIELDS[v].vals[0]; drawRows(); live(); }, { label: t('col.rule.field'), fk: 'rf-' + i }),
          F.ops.length > 1 ? M.select(F.ops.map(function (o) { return { v: o, label: t('col.op.' + o) }; }), r.op, function (v) { r.op = v; live(); }, { label: t('col.rule.op'), fk: 'ro-' + i }) : el('span.mi-op1', t('col.op.' + F.ops[0])),
          valControl(r, i), rm));
      });
    }
    function live() { var n = evalRules(work).length; count.textContent = t('col.rule.count', { count: n }); }
    var match = M.seg([{ v: 'all', label: t('col.match.all') }, { v: 'any', label: t('col.match.any') }], work.match, function (v) { work.match = v; live(); }, { label: t('col.rule.match') });
    var add = el('button.ns-btn.ns-btn-plate.mi-addrule', { type: 'button', onclick: function () { work.rows.push({ f: 'kind', op: 'is', v: 'book' }); drawRows(); live(); var s = rowsBox.querySelector('.mi-rule:last-child select'); if (s) s.focus(); } }, BS.icon('plus'), t('col.rule.add'));
    body.append(el('div.mi-match', el('span', t('col.rule.match')), match), rowsBox, add, count);
    drawRows(); live();
    ui.dialog({ title: t('col.rules.h', { name: colName(c) }), body: body, actions: [{ label: t('ui.cancel') }, { label: t('col.rules.save'), primary: true, onClick: function () { c.rules = work; BS.announce(t('col.live.rules', { name: colName(c), count: evalRules(work).length })); renderRail(); update(); } }] });
  }
  function ruleText(r) {
    var F = FIELDS[r.f], op = t('col.op.' + r.op);
    if (F.num) return t('col.field.' + r.f) + ' ' + op + ' ' + M.num(r.v) + ' ' + t(r.f === 'added' ? 'col.rule.days' : 'col.rule.pagesu');
    return t('col.field.' + r.f) + ' ' + op + ' ' + t('col.val.' + r.f + '.' + r.v);
  }

  /* ------------------------------------------------ detail: heading + content */
  function updateHead() {
    var c = colOf(CS.sel); if (!c) return; var head = CS.detail.querySelector('.mi-d-head'); if (!head) return;
    var n = booksOf(c).length; var nb = head.querySelector('.mi-d-badge'); if (nb) nb.replaceWith(badge(c));
    var cnt = head.querySelector('.mi-d-meta'); if (cnt) cnt.textContent = metaText(c, n);
  }
  function badge(c) { return el('span.mi-d-badge', { 'data-color': c.color, 'aria-hidden': 'true' }, M.icon(iconFor(c))); }
  function metaText(c, n) { return [t('col.type.' + c.type + '.s'), t('col.count', { count: n })].join(' · '); }
  function buildHead(c) {
    var n = booksOf(c).length;
    var name = el('h2.mi-d-name', { tabindex: '-1' }, colName(c));
    var acts = [];
    if (!c.system) acts.push(el('button.ns-btn.ns-btn-plate.mi-d-rename', { type: 'button', onclick: startRename }, M.icon('edit'), el('span', t('col.menu.rename'))), el('button.ns-btn.ns-btn-plate.mi-d-style', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: openStyle }, M.icon('palette'), el('span', t('col.menu.style'))));
    if (c.type === 'manual' || c.type === 'list' || c.type === 'queue') acts.push(el('button.ns-btn.ns-btn-primary.mi-d-add', { type: 'button', onclick: addBooksDialog }, BS.themedIcon('plus', 'plus'), el('span', t('col.add'))));
    if (c.type === 'smart') acts.push(el('button.ns-btn.ns-btn-primary.mi-d-rules', { type: 'button', onclick: rulesDialog }, M.icon('edit'), el('span', t('col.rules.edit'))));
    if (c.type === 'list') acts.push(el('button.ns-btn.ns-btn-plate.mi-d-queue', { type: 'button', onclick: function () { sendToQueue(c); } }, M.icon('arrow-right'), el('span', t('col.list.queue'))));
    acts.forEach(function (a) { a.setAttribute('aria-label', a.textContent); });   // in the narrow layout the text is hidden: the accessible name remains
    return el('header.mi-d-head', badge(c), el('div.mi-d-t', name, el('p.mi-d-meta', metaText(c, n))), el('div.mi-d-a', acts));
  }
  function sendToQueue(c) {
    var q = colOf('queue'), added = 0; c.books.forEach(function (id) { var b = bookOf(id); if (b && b.progress < 1 && q.books.indexOf(id) < 0) { q.books.push(id); added++; } });
    ui.toast(added ? t('col.live.queued', { count: added }) : t('col.live.queued.none')); renderRail(); update();
  }
  function description(c) {
    if (c.type === 'smart') return el('div.mi-rules-bar', el('span.mi-rules-l', t('col.rules.l')), el('ul.mi-rules-chips', { 'aria-label': t('col.rules.l') }, c.rules.rows.map(function (r, i) { return el('li.mi-chip', (i ? (c.rules.match === 'any' ? t('col.match.or') : t('col.match.and')) + ' ' : '') + ruleText(r)); })), c.system ? null : null);
    if (c.type === 'queue') return el('p.mi-d-note', t('col.queue.note'));
    if (c.type === 'list') return el('p.mi-d-note', t('col.list.note'));
    return null;
  }

  /* ordered list (Up next + reading list): number per row, handle, cover, title; drag or buttons / Alt+Up/Down */
  function orderedEl(c, list) {
    var ol = el('ol.mi-ol.ns-scroll', { 'aria-label': colName(c) });
    list.forEach(function (b, i) {
      var q = inQueue(b.id) && c.id !== 'queue';
      var btn = function (name, dir, ic) { return el('button.mi-iconbtn', { type: 'button', 'aria-label': t(name, { title: b.title }), disabled: (dir < 0 && i === 0) || (dir > 0 && i === list.length - 1) ? '' : null, 'data-fk': name + b.id, onclick: function () { move(c.books, b.id, dir); update(); var f = CS.detail.querySelector('[data-fk="' + name + b.id + '"]'); if (f && !f.disabled) f.focus(); else { var l = CS.detail.querySelector('.mi-oi[data-id="' + b.id + '"] .mi-ol-link'); if (l) l.focus(); } BS.announce(t('col.live.order', { title: b.title, n: c.books.indexOf(b.id) + 1 })); } }, M.icon(ic)); };
      var li = el('li.mi-oi', { 'data-id': b.id, draggable: 'true' },
        el('span.mi-oi-g', { 'aria-hidden': 'true' }, M.icon('grip')), el('span.mi-oi-n', { 'aria-hidden': 'true' }, String(i + 1)),
        el('a.mi-ol-link', { href: BS.url('reader', { book: b.id }), 'aria-label': t('col.ol.aria', { n: i + 1, title: b.title, author: b.author }), onkeydown: function (e) { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); var d = e.key === 'ArrowUp' ? -1 : 1; if (move(c.books, b.id, d)) { update(); var l = CS.detail.querySelector('.mi-oi[data-id="' + b.id + '"] .mi-ol-link'); if (l) l.focus(); BS.announce(t('col.live.order', { title: b.title, n: c.books.indexOf(b.id) + 1 })); } } } },
          el('span.mi-oi-cv', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(b) } }), el('span.mi-oi-tx', el('span.mi-oi-t', b.title), el('span.mi-oi-a', b.author + ' · ' + t('lib.kind1.' + b.kind)))),
        el('span.mi-oi-st', b.progress >= 1 ? el('span.mi-tag', t('lib.book.finished')) : b.progress > 0 ? el('span.mi-tag.on', BS.fmt.pct(b.progress)) : null, q ? el('span.mi-tag', t('col.tag.queued')) : null),
        el('span.mi-oi-b', btn('col.up', -1, 'arrowup'), btn('col.down', 1, 'arrowdown'), el('button.mi-iconbtn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': t('lib.menu.more', { title: b.title }), onclick: function (e) { bookMenu(b, c, e.currentTarget); } }, BS.icon('more'))));
      li.addEventListener('dragstart', function (e) { dragging = { id: b.id, from: c.id, order: true }; try { e.dataTransfer.setData('text/plain', b.id); e.dataTransfer.effectAllowed = 'move'; } catch (err) { /* ignore */ } li.classList.add('is-dragging'); doc.documentElement.setAttribute('data-dragging', '1'); });
      li.addEventListener('dragend', function () { dragging = null; li.classList.remove('is-dragging'); doc.documentElement.removeAttribute('data-dragging'); clearDrop(); });
      li.addEventListener('dragover', function (e) { if (!dragging || !dragging.order || dragging.from !== c.id || dragging.id === b.id) return; e.preventDefault(); var r = li.getBoundingClientRect(); clearDrop(); li.classList.add('is-drop', e.clientY < r.top + r.height / 2 ? 'before' : 'after'); });
      li.addEventListener('drop', function (e) {
        if (!dragging || !dragging.order || dragging.from !== c.id) return; e.preventDefault(); var r = li.getBoundingClientRect(), after = e.clientY >= r.top + r.height / 2, id = dragging.id; dragging = null;
        var arr = c.books, from = arr.indexOf(id); arr.splice(from, 1); var to = arr.indexOf(b.id) + (after ? 1 : 0); arr.splice(to, 0, id); update(); BS.announce(t('col.live.order', { title: bookOf(id).title, n: arr.indexOf(id) + 1 }));
      });
      ol.appendChild(li);
    });
    return ol;
  }

  /* shelf/grid/list (library markup + library CSS) */
  function shelfEl(c, list) {
    var m = mode(), lib = el('div.lib.mi-lib', { 'data-mode': m, 'data-density': 'comfortable' });
    var rows = el('div.lib-rows', { role: 'list', 'aria-label': colName(c) }), scroll = el('div.lib-scroll.ns-scroll', rows);
    if (m === 'shelf') scroll.classList.add('lib-board');
    CS.scroll = scroll; CS.rows = rows;
    if (m === 'list') rows.appendChild(el('div.lib-listhead', { 'aria-hidden': 'true' }, el('span'), el('span', t('lib.col.title')), el('span.c-fmt', t('lib.col.format')), el('span.c-type', t('lib.col.type')), el('span.c-prog', t('lib.col.progress')), el('span.c-last', t('lib.col.last')), el('span.c-time', t('lib.col.time'))));
    var caseEl = el('section.lib-case.mi-case.ns-frame', { 'aria-label': colName(c) }, scroll);
    if (m === 'shelf') ['l', 'r'].forEach(function (s) { scroll.append(el('span.lib-glow.' + s, { 'aria-hidden': 'true' }), el('span.lib-lamp.' + s, { 'aria-hidden': 'true' })); });
    lib.appendChild(caseEl);
    function fillRows() {
      Array.prototype.slice.call(rows.children).forEach(function (n) { if (!n.classList.contains('lib-listhead')) n.remove(); });
      if (m === 'shelf') {
        var avail = scroll.clientWidth / BS.px - 48, n = Math.max(1, Math.floor(avail / 59))   /* 48 = .lib-rows side gutter 2 x 24 (matches library.js GUT); 28 clipped the last column */, gap = Math.max(0, Math.floor((avail - n * 58) / (n + 1)));
        rows.style.setProperty('--n', n); rows.style.setProperty('--gap', gap); CS.cols = n;
        var count = Math.max(Math.ceil(list.length / n), Math.ceil((scroll.clientHeight / BS.px) / 112));   // an empty shelf row is drawn too: the shelf is not full, make it look ready
        for (var r = 0; r < count; r++) { var row = el('div.lib-row', { role: 'presentation' }); list.slice(r * n, (r + 1) * n).forEach(function (b) { row.appendChild(bookEl(b, c)); }); rows.appendChild(row); }
      } else list.forEach(function (b) { rows.appendChild(bookEl(b, c)); });
      var first = rows.querySelector('.bk-link'); if (first) first.tabIndex = 0;
    }
    lib.refill = fillRows;
    return lib;
  }

  function emptyEl(c) {
    var smart = c.type === 'smart';
    var acts = smart ? [el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: rulesDialog }, t('col.rules.edit'))] : [el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: addBooksDialog }, BS.themedIcon('plus', 'plus'), el('span', t('col.add'))), el('a.ns-btn.ns-btn-plate', { href: BS.url('library') }, t('col.empty.lib'))];
    return el('div.mi-empty.ns-panel', { role: 'status' }, el('div.mi-empty-card.ns-frame', el('span.mi-empty-art', { 'aria-hidden': 'true' }, M.icon(smart ? 'spark' : 'shelf')), el('h3', smart ? t('col.empty.smart.h') : c.type === 'queue' ? t('col.empty.queue.h') : t('col.empty.h')), el('p', smart ? t('col.empty.smart.p') : c.type === 'queue' ? t('col.empty.queue.p') : t('col.empty.p')), el('div.mi-empty-a', acts)));
  }

  function update() {
    var c = colOf(CS.sel), d = CS.detail; d.textContent = '';
    if (CS.ro) { CS.ro.disconnect(); CS.ro = null; }
    if (!c) { d.appendChild(el('div.mi-empty.ns-panel.big', { role: 'status' }, el('div.mi-empty-card.ns-frame', el('span.mi-empty-art.ns-empty-host', { 'aria-hidden': 'true' }, el('img.ns-empty-sprite', { src: '../identity/art-v2/common/empty/empty-collections.png', alt: '' }), el('span.ns-empty-icon', M.icon('shelf'))), el('h3', t('col.none.h')), el('p', t('col.none.p')), el('div.mi-empty-a', el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: newDialog }, t('col.new')))))); updateTop(); return; }
    var list = booksOf(c), desc = description(c);
    d.appendChild(buildHead(c)); if (desc) d.appendChild(desc);
    var body = el('div.mi-d-body');
    if (CS.state === 'loading') body.appendChild(M.skeleton(5));
    else if (!list.length) body.appendChild(emptyEl(c));
    else if (c.type === 'queue' || c.type === 'list') body.appendChild(el('div.mi-ol-wrap.ns-panel', orderedEl(c, list)));
    else { var lib = shelfEl(c, list); body.appendChild(lib); requestAnimationFrame(function () { lib.refill(); }); if (window.ResizeObserver && mode() === 'shelf') { var last = 0; CS.ro = new ResizeObserver(function () { var w = CS.scroll.clientWidth; if (Math.abs(w - last) > 4) { last = w; lib.refill(); } }); CS.ro.observe(CS.scroll); } }
    d.appendChild(body); updateTop();
    var live = el('div.ns-sr', { 'aria-live': 'polite' }); // count announcement
    BS.announce(t('col.live.sel', { name: colName(c), count: list.length }));
    CS.body = body; (void live);
  }
  function updateTop() {
    var c = colOf(CS.sel), tb = CS.topSeg; if (!tb) return;
    var show = c && (c.type === 'manual' || c.type === 'smart');
    tb.hidden = !show;
    Array.prototype.forEach.call(tb.children, function (b) { var on = b.getAttribute('data-v') === mode(); b.setAttribute('aria-checked', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
  }

  function build(ctx) {
    ctx.topbar.textContent = ''; ctx.body.textContent = '';
    ctx.topbar.classList.add('mi-top');
    var total = C.length;
    var modes = (BS.isSmithy() ? ['shelf', 'grid', 'list'] : ['grid', 'list']).map(function (m) { return { v: m, label: t('lib.view.' + m) }; });
    CS.topSeg = M.seg(modes, mode(), function (v) { CS.mode = v; BS.ls('col.mode', v); urlState(); update(); }, { label: t('lib.view.label'), fk: 'mode' });
    CS.topSeg.classList.add('mi-modes');
    ctx.topbar.append(M.title(t('col.title'), t('col.sub', { count: total })), CS.topSeg,
      el('button.ns-btn.ns-btn-primary.mi-new', { type: 'button', onclick: newDialog }, BS.themedIcon('plus', 'plus'), el('span', t('col.new'))));
    CS.rail = el('nav.mi-rail.ns-scroll', { 'aria-label': t('col.rail') });
    var railbox = el('div.mi-railbox.ns-panel', CS.rail);
    CS.detail = el('section.mi-detail', { 'aria-label': t('col.detail') });
    ctx.body.appendChild(el('div.mi-col', railbox, CS.detail));
    renderRail(); update();
  }

  /* ------------------------------------------------ drag-and-drop scope + registration */
  BS.register('collections', {
    css: ['views/library.css', 'views/misc.css'], chrome: 'full',
    render: function (ctx) {
      initState(ctx); CS.ctx = ctx; if (/^(1|true)$/.test(ctx.params.get('fail') || '')) M.setFail(true);
      ctx.body.classList.add('mi'); build(ctx);
      function onChange(e) { var ch = e.detail.changed; if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0 || ch.indexOf('layout') >= 0) { if (ch.indexOf('theme') >= 0 && !ctx.params.get('mode') && !BS.ls('col.mode')) CS.mode = BS.isSmithy() ? 'shelf' : 'grid'; M.rerender(ctx.body, function () { build(ctx); }); } }
      doc.addEventListener('bs:change', onChange); cleanups.push(function () { doc.removeEventListener('bs:change', onChange); });
      /* arrow keys: roving tabindex on the book shelves (same behavior as the library, abbreviated) */
      function onKey(e) {
        var a = e.target.closest && e.target.closest('.bk-link'); if (!a || !CS.rows) return;
        var ls = Array.prototype.slice.call(CS.rows.querySelectorAll('.bk-link')), i = ls.indexOf(a), cols = mode() === 'list' ? 1 : (mode() === 'shelf' ? CS.cols : Math.max(1, Math.round(CS.rows.clientWidth / (a.parentNode.offsetWidth + 1)) || 1)), n = null;
        if (e.key === 'ArrowRight') n = ls[i + 1]; else if (e.key === 'ArrowLeft') n = ls[i - 1]; else if (e.key === 'ArrowDown') n = ls[Math.min(ls.length - 1, i + cols)]; else if (e.key === 'ArrowUp') n = ls[Math.max(0, i - cols)]; else if (e.key === 'Home') n = ls[0]; else if (e.key === 'End') n = ls[ls.length - 1];
        else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); var bk = a.parentNode; bookMenu(bookOf(bk.getAttribute('data-id')), colOf(CS.sel), bk.querySelector('.bk-more')); return; }
        if (n) { e.preventDefault(); ls.forEach(function (x) { x.tabIndex = -1; }); n.tabIndex = 0; n.focus(); n.scrollIntoView({ block: 'nearest' }); }
      }
      doc.addEventListener('keydown', onKey); cleanups.push(function () { doc.removeEventListener('keydown', onKey); });
      BS.miscDebug = BS.miscDebug || {}; BS.miscDebug.col = { state: function () { return { sel: CS.sel, cols: C.map(function (c) { return { id: c.id, n: booksOf(c).length, name: colName(c) }; }) }; } };
    },
    destroy: function () {
      cleanups.forEach(function (f) { f(); }); cleanups = []; if (CS && CS.ro) CS.ro.disconnect();
      if (CS && CS.ctx) { CS.ctx.body.classList.remove('mi'); CS.ctx.topbar.classList.remove('mi-top'); }
      ui.hideTip(); doc.documentElement.removeAttribute('data-dragging'); if (BS.miscDebug) delete BS.miscDebug.col; CS = null; C = null; M.setFail(false);
    },
  });
})();
