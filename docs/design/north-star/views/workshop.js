/* views/workshop.js — Workshop (world layer). The "Workshop" tab of the Room screen. Product counterpart: src/screens/Workshop.tsx, workshop/plan.ts.
   The winter-night blacksmith house fits the window width at a WHOLE-multiple scale (snow, hearth flicker, sound button) with a wooden signboard beside/below it:
   the day's greeting, the Apprentice corner, the returning quote, the "Forged" shelf. In the Minimal theme there is NO pixel scene: the same content as a calm card page (sound bar on the page, "Forged" = mini-cover grid).
   the title ladder (Apprentice..Master) and item unlocks were REMOVED; the user is always "Usta" (TR form of address; no form of address in EN). No streak/goal/notification.
   Preview parameters: ?wk=off (life off: only scene + sound) · ?greeting=welcome|morning|afternoon|evening|night
   · ?state=loading|error · ?apprentice=on|off (Apprentice on/off; otherwise the Settings > AI switch). The rule logic is in Rust in the product (crates/booksmith-core/src/workshop.rs); this file only draws with sample data. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, doc = document;
  var SCENE_W = 384, SCENE_H = 256, BOARD_MIN = 320;   /* product: plan.ts BOARD_MIN_WIDTH (CSS px) */
  var GREETS = ['welcome', 'morning', 'afternoon', 'evening', 'night'];
  var S = null, cleanups = [];

  function pickParam(name, list, dflt) { var v = BS.params().get(name); return list.indexOf(v) >= 0 ? v : dflt; }
  function enabled() { return BS.params().get('wk') !== 'off' && BS.prefs.get('workshop'); }
  BS.workshopOn = enabled;

  /* Plan (product: plan.ts planScene): the scene is at a whole-multiple device-pixel scale, not cropped horizontally. */
  function plan(w, h, withBoard) {
    var dpr = window.devicePixelRatio || 1, byH = Math.max(1, Math.floor(h * dpr / SCENE_H));
    var sideK = Math.floor(Math.max(w - BOARD_MIN - 24, 0) * dpr / SCENE_W);
    if (withBoard && sideK >= 1) return { mode: 'side', unit: Math.min(sideK, byH) / dpr };
    return { mode: 'stack', unit: Math.min(Math.max(1, Math.floor(w * dpr / SCENE_W)), byH) / dpr };
  }

  function greetingText() { return t('wk.greet.' + S.greeting); }

  function hello() {
    return el('header.wk-hello.ns-plate', el('h2.wk-greet', greetingText()));
  }
  /* Apprentice corner (product: Workshop.tsx ApprenticeCorner): if on, it reads seated on a stool; if off, it sleeps beside the anvil. A decorative mascot + real text. */
  function apprenticeOn() { var p = BS.params().get('apprentice'); return p === 'on' ? true : p === 'off' ? false : !!(BS.ai && BS.ai.cfg && BS.ai.cfg.use); }
  function apprentice() {
    var on = apprenticeOn();
    return el('section.wk-apprentice.ns-plate', { 'aria-labelledby': 'wk-apprentice-h' },
      el('div.ns-mascot-card', { 'data-wk-apprentice': on ? 'on' : 'off' }, BS.mascot(on ? 'reading' : 'sleeping', 'full'),
        el('div.ns-mascot-card-text', el('h3.ns-mascot-card-h', { id: 'wk-apprentice-h' }, t('wk.apprentice.h')), el('p.ns-mascot-card-p', t(on ? 'wk.apprentice.on' : 'wk.apprentice.off')),
          el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { BS.go('settings', { tab: 'ai' }); } }, t('wk.apprentice.settings')))));
  }
  function quote() {
    var q = S.quote;
    if (!q) return null;
    var src = [t('wk.quote.source', { title: q.title }), q.author].filter(Boolean).join(' · ');
    return el('section.wk-quote.ns-plate', { 'aria-labelledby': 'wk-quote-h' }, el('h3.wk-lead', { id: 'wk-quote-h' }, t('wk.quote.' + q.span)),
      el('blockquote.wk-q', el('p', q.text)),
      q.note ? el('p.wk-note', el('span.wk-note-l', t('wk.quote.note')), el('span.wk-note-t', q.note)) : null,
      el('p.wk-src', src),
      el('button.ns-btn.ns-btn-plate.wk-go', { type: 'button', 'aria-label': t('wk.quote.go.aria', { title: q.title }) }, t('wk.quote.go')));
  }
  function forged() {
    if (!S.forged.length) return null;
    return el('section.wk-forged', { 'aria-labelledby': 'wk-forged-h' }, el('h3.wk-h', { id: 'wk-forged-h' }, t('wk.forged.h')), el('p.wk-hd', t('wk.forged.sub')),
      el('ul.wk-books', S.forged.map(function (b) {
        return el('li.wk-book', el('a.wk-book-link', { href: BS.url('reader', { book: b.id }), title: b.title, 'aria-label': t('wk.forged.open', { title: b.title }) },
          el('span.wk-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(b) } }, BS.isSmithy() ? el('span.wk-stamp') : null),
          el('span.wk-book-t', b.title), b.author ? el('span.wk-book-a', b.author) : null));
      })));
  }

  function build(ctx) {
    ctx.topbar.textContent = ''; ctx.body.textContent = '';
    /* Heading slab shared `.mi-head-t` (product: shell/PageHead.tsx). */
    ctx.topbar.append(el('div.wk-top', el('div.mi-head-t', el('h1.mi-title', { id: 'wk-title' }, t('wk.title')), el('p.mi-sub', t('wk.sub')))));
    var on = enabled(), state = BS.params().get('state');
    var board = el('div.wk-board', { role: 'region', 'aria-label': t('wk.board') });
    if (state === 'loading') board.append(el('div.wk-skeleton', { 'aria-busy': 'true' }, el('p.ns-sr', { role: 'status' }, t('wk.loading')), el('span.ns-skel.wk-skel-hello', { 'aria-hidden': 'true' }), el('span.ns-skel.wk-skel-quote', { 'aria-hidden': 'true' })));
    else if (state === 'error') board.append(el('div.wk-error', { role: 'alert' }, el('h2.wk-greet', t('wk.error.title')), el('p.wk-hd', t('wk.error.body')), el('button.ns-btn', { type: 'button' }, t('wk.retry'))));
    else if (on) {
      board.append(hello(), apprentice(), quote(), forged());
    }
    var scroll = el('div.wk-case.ns-frame.ns-scroll'), layout = el('div.wk-layout'), stage = null;
    if (BS.isSmithy()) {
      stage = el('div.wk-stage');
      stage.appendChild(BS.ambient.stage(true, false, true));
      layout.appendChild(stage);
    }
    if (state !== 'loading' && state !== 'error' && !on) { /* life off: only scene and sound; no signboard */ } else layout.appendChild(board);
    if (!BS.isSmithy()) layout.appendChild(el('div.wk-sound', BS.ambient.bar()));
    scroll.appendChild(layout);
    ctx.body.appendChild(el('section.wk', { 'data-style': BS.isSmithy() ? 'smithy' : 'minimal', 'aria-labelledby': 'wk-title' }, scroll));
    S.scroll = scroll; S.layout = layout; S.stage = stage; S.board = board; S.on = on && state !== 'loading' && state !== 'error';
    S.stageHost = stage ? stage.querySelector('.ws') : null;
    fit();
  }

  function fit() {
    if (!S || !S.scroll) return;
    var cs = getComputedStyle(S.scroll), pad = function (v) { return parseFloat(v) || 0; };
    var w = S.scroll.clientWidth - pad(cs.paddingLeft) - pad(cs.paddingRight), h = S.scroll.clientHeight - pad(cs.paddingTop) - pad(cs.paddingBottom);
    var p = plan(w, h, S.on);
    S.layout.setAttribute('data-mode', BS.isSmithy() ? p.mode : 'page');
    S.layout.style.setProperty('--bs-wk-scene-w', (SCENE_W * p.unit) + 'px');
    S.layout.style.setProperty('--bs-wk-glint', '2800ms');
    if (S.stageHost) S.stageHost.style.setProperty('--bs-ws-u', p.unit + 'px');
  }

  BS.register('workshop', {
    css: ['views/library.css', 'views/misc.css', 'views/workshop.css'], chrome: 'full',
    render: function (ctx) {
      var cutoff = new Date(new Date(BS.data.today).getTime() - 7 * 86400000).toISOString().slice(0, 10);
      var hl = BS.data.highlights.filter(function (h) { return h.quote && h.date <= cutoff; });
      var h = hl.length ? hl[BS.hash(BS.data.today) % hl.length] : null, book = h ? BS.data.books.filter(function (b) { return b.id === h.book; })[0] : null;
      var age = h ? Math.round((new Date(BS.data.today) - new Date(h.date)) / 86400000) : 0;
      S = {
        greeting: pickParam('greeting', GREETS, 'welcome'),
        quote: h && book ? { title: book.title, author: book.author, text: h.quote, note: h.note, span: age < 21 ? 'week' : age < 60 ? 'month' : age < 365 ? 'months' : 'year' } : null,
        forged: BS.data.books.filter(function (b) { return b.progress >= 1; }).slice(0, 12),
      };
      build(ctx);
      function onChange(e) { var ch = e.detail.changed; if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0) BS.misc.rerender(ctx.body, function () { build(ctx); }); else if (ch.indexOf('layout') >= 0) fit(); }
      doc.addEventListener('bs:change', onChange); cleanups.push(function () { doc.removeEventListener('bs:change', onChange); });
      window.addEventListener('resize', fit); cleanups.push(function () { window.removeEventListener('resize', fit); });
      if (typeof ResizeObserver === 'function') { var ro = new ResizeObserver(fit); ro.observe(S.scroll); cleanups.push(function () { ro.disconnect(); }); }
    },
    destroy: function () { cleanups.forEach(function (f) { f(); }); cleanups = []; S = null; },
  });

  /* Plaque of the day at the top of the library (product: src/screens/workshop/DailyPlaque.tsx). ?today=0 hides it; when dismissed it returns in this session (sample). */
  BS.workshopToday = function (navigate) {
    if (!enabled() || BS.params().get('today') === '0') return null;
    var box = el('aside.wk-today.ns-plate', { 'aria-label': t('wk.title') }, BS.themedIcon('workshop'),
      el('p.wk-today-t', t('wk.today.welcome')),
      el('button.ns-btn.ns-btn-plate.wk-today-go', { type: 'button', onclick: function () { navigate(); } }, t('wk.today.go')),
      el('button.wk-today-x', { type: 'button', 'aria-label': t('wk.today.close'), title: t('wk.today.close'), onclick: function () { box.remove(); } }, BS.icon('x')));
    return box;
  };
})();
