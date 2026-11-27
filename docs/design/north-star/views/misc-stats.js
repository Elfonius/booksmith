/* views/misc-stats.js — Statistics (UI label "Statistics"; Smithy name: ember map). A heat map where the days of the year are like embers + weekly duration.
   NO STREAK COUNTER, no guilt-inducing wording: an unread day is just a dim ember. Reading DNA is a later phase: not shown here.
   Accessibility: the heat map is role=grid (arrow keys, date + duration in aria-label), tooltip on hover/focus, a "show as table" button + screen-reader tables; color alone carries no meaning. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, M = BS.misc, D = BS.data.misc;
  var NS = 'http://www.w3.org/2000/svg';
  var S = null, R = {}, cleanups = [];
  var EMBER_CYCLE = '3200ms';   /* glow of levels 3-4: very slow, two frames (product: Stats.tsx EMBER_CYCLE_MS) */
  var KINDS = ['book', 'manga', 'comic', 'article'];

  function lvl(min) { return min <= 0 ? 0 : min < 15 ? 1 : min < 30 ? 2 : min < 60 ? 3 : 4; }
  function hm(min) { return M.dur(min); }

  /* ------------------------------------------------ data derivation */
  function derive() {
    var days = S.state === 'empty' ? D.days.map(function (d) { return { date: d.date, wd: d.wd, min: 0, pages: 0, sessions: 0, byKind: {} }; }) : D.days;
    var ss = S.state === 'empty' ? [] : D.sessions;
    var total = 0, pages = 0, byKind = {};
    ss.forEach(function (s) { total += s.min; pages += s.pages; byKind[s.kind] = (byKind[s.kind] || 0) + s.min; });
    var top = KINDS.slice().sort(function (a, b) { return (byKind[b] || 0) - (byKind[a] || 0); })[0];
    var finished = BS.data.books.filter(function (b) { return b.progress >= 1; }).length;
    /* heat map columns: weeks starting on Monday */
    var lead = D.weekday(D.firstDay), cols = Math.ceil((days.length + lead) / 7), weeks = [];
    for (var w = 0; w < cols; w++) { var wk = []; for (var r = 0; r < 7; r++) { var i = w * 7 + r - lead; wk.push(i >= 0 && i < days.length ? days[i] : null); } weeks.push(wk); }
    /* last 12 weeks */
    var wd0 = D.weekday(D.today), w12 = [];
    for (var k = 11; k >= 0; k--) {
      var start = D.addDays(D.today, -wd0 - 7 * k), sum = 0;
      for (var j = 0; j < 7; j++) { var ds = D.addDays(start, j), d = days.filter(function (x) { return x.date === ds; })[0]; if (d) sum += d.min; }
      w12.push({ start: start, min: sum, cur: k === 0 });
    }
    /* monthly table */
    var months = {}; days.forEach(function (d) { var m = d.date.slice(0, 7); var o = months[m] || (months[m] = { key: m, days: 0, min: 0, best: null }); if (d.min > 0) { o.days++; o.min += d.min; if (!o.best || d.min > o.best.min) o.best = d; } });
    return { days: days, total: total, pages: pages, n: ss.length, byKind: byKind, top: top, finished: finished, weeks: weeks, w12: w12, months: Object.keys(months).sort().map(function (k2) { return months[k2]; }) };
  }

  /* ------------------------------------------------ parts */
  /* Value = number (pixel type in Smithy, ember color) + unit (small UI type). With no number (kind name, "—") the whole thing is in number style. The text does not change: "2 hr 5 min". */
  function valNodes(str) {
    str = String(str); var out = [], hasNum = false;
    str.split(/(\d[\d.,]*)/).forEach(function (part, i) { if (!part) return; if (i % 2) { hasNum = true; out.push(el('span.st-num', part)); } else out.push(el('span.st-unit', part)); });
    return hasNum ? out : [el('span.st-num', str)];
  }
  function tile(icon, label, value, cap) {
    return el('div.st-tile.ns-plate', el('p.st-tile-l', M.lab(label)), el('p.st-tile-v', valNodes(value)), el('p.st-tile-c', cap));
  }
  function cardHead(title, extra) { return el('div.st-card-h', el('h2.st-h', M.lab(title)), extra || null); }

  function legend() {
    var names = [t('stats.lv.0'), t('stats.lv.1'), t('stats.lv.2'), t('stats.lv.3'), t('stats.lv.4')];
    var box = el('div.st-legend', { 'aria-label': t('stats.legend') , role: 'group' }, el('span.st-lg-e', t('stats.less')));
    for (var i = 0; i < 5; i++) box.appendChild(el('span.st-lg-i', el('i.hm-c', { 'data-l': i, 'aria-hidden': 'true' }), el('span', names[i])));
    box.appendChild(el('span.st-lg-e', t('stats.more')));
    return box;
  }

  function heatmap(Dd) {
    var weeks = Dd.weeks, host = el('div.hm', { 'data-style': M.smithy() ? 's' : 'm', 'data-e': '6', style: { '--hm-cycle': EMBER_CYCLE } });
    var months = el('div.hm-months', { 'aria-hidden': 'true' }), wdn = el('div.hm-wd', { 'aria-hidden': 'true' }), grid = el('div.hm-weeks', { role: 'grid', 'aria-label': t('stats.heat.label'), 'aria-describedby': 'st-heat-d' });
    var mf = new Intl.DateTimeFormat(BS.lang, { month: 'short', timeZone: 'utc' }), wf = new Intl.DateTimeFormat(BS.lang, { weekday: 'short', timeZone: 'utc' });
    [0, 2, 4].forEach(function (r) { wdn.appendChild(el('span', { style: { '--r': r } }, wf.format(new Date('2026-10-26T12:00:00Z').getTime() + r * 864e5))); });
    var lastMonth = '', cur = null, lastWi = -9;
    weeks.forEach(function (wk, wi) {
      var col = el('div.hm-week', { role: 'row', 'aria-label': t('stats.heat.week', { date: M.date((wk.filter(Boolean)[0] || {}).date || D.today) }) });
      wk.forEach(function (d, ri) {
        if (!d) { col.appendChild(el('span.hm-c.hm-void', { 'aria-hidden': 'true', role: 'presentation' })); return; }
        var label = d.min > 0 ? t('stats.cell', { date: M.date(d.date, { dateStyle: 'full' }), time: hm(d.min) }) : t('stats.cell.none', { date: M.date(d.date, { dateStyle: 'full' }) });
        var c = el('div.hm-c', { role: 'gridcell', tabindex: '-1', 'data-l': lvl(d.min), 'data-date': d.date, 'aria-label': label, 'data-w': wi, 'data-r': ri, 'data-fk': 'hm-' + d.date });
        c.addEventListener('mouseenter', function () { ui.tipLater(c, function () { return tipContent(d); }); });
        c.addEventListener('mouseleave', ui.hideTip); c.addEventListener('focus', function () { ui.showTip(c, tipContent(d)); }); c.addEventListener('blur', ui.hideTip);
        col.appendChild(c); cur = d.date === D.today ? c : cur;
        var m = d.date.slice(0, 7); if (m !== lastMonth && ri < 4 && wi - lastWi >= 3) { lastMonth = m; lastWi = wi; months.appendChild(el('span', { style: { '--i': wi } }, mf.format(new Date(d.date + 'T12:00:00Z')))); }
      });
      grid.appendChild(col);
    });
    (cur || grid.querySelector('.hm-c[data-l]')).tabIndex = 0;
    grid.addEventListener('keydown', function (e) {
      var c = e.target.closest && e.target.closest('.hm-c[data-w]'); if (!c) return;
      var w = +c.getAttribute('data-w'), r = +c.getAttribute('data-r'), dw = 0, dr = 0;
      if (e.key === 'ArrowRight') dw = 1; else if (e.key === 'ArrowLeft') dw = -1; else if (e.key === 'ArrowDown') dr = 1; else if (e.key === 'ArrowUp') dr = -1; else if (e.key === 'Home') { dw = -w; } else if (e.key === 'End') { dw = weeks.length; } else return;
      e.preventDefault(); var n = null, tw = w + dw, tr = r + dr;
      if (e.key === 'End' || e.key === 'Home') { for (var x = Math.max(0, Math.min(weeks.length - 1, tw)); x >= 0 && x < weeks.length && !n; x += (e.key === 'End' ? -1 : 1)) n = grid.querySelector('.hm-c[data-w="' + x + '"][data-r="' + r + '"]'); }
      else n = grid.querySelector('.hm-c[data-w="' + tw + '"][data-r="' + tr + '"]');
      if (n) { Array.prototype.forEach.call(grid.querySelectorAll('.hm-c[tabindex="0"]'), function (x2) { x2.tabIndex = -1; }); n.tabIndex = 0; n.focus(); }
    });
    host.append(months, wdn, grid);
    R.hm = host; return host;
  }
  function tipContent(d) { return d.min > 0 ? el('div', el('b', M.date(d.date, { dateStyle: 'medium' })), hm(d.min) + ' · ' + t('stats.cell.sess', { count: d.sessions })) : el('div', el('b', M.date(d.date, { dateStyle: 'medium' })), t('stats.cell.quiet')); }
  /* Smithy: the ember sprite is only 4, 6 or 8 art pixels (the largest that fits; gap 1, or 2 if there is room). Minimal: continuous 4-11. */
  function heatFit(avail, W, smithy) {
    var c, g = 1;
    if (smithy) {
      c = [8, 6, 4].filter(function (n) { return W * n + (W - 1) <= avail; })[0] || 4;
      if (W * c + (W - 1) * 2 <= avail) g = 2;
    } else {
      c = Math.floor((avail - (W - 1) * g) / W); c = Math.max(4, Math.min(11, c)); if (c >= 7) g = 2;
      c = Math.max(4, Math.min(11, Math.floor((avail - (W - 1) * g) / W)));
    }
    return { c: c, g: g };
  }
  function fitHeat() {
    var h = R.hm; if (!h || !h.parentNode) return;
    var smithy = M.smithy(), avail = h.parentNode.clientWidth / BS.px - 16 - (smithy ? 8 : 0), W = h.querySelectorAll('.hm-week').length, f = heatFit(avail, W, smithy);
    h.style.setProperty('--c', f.c); h.style.setProperty('--g', f.g); h.setAttribute('data-e', String(f.c));
  }

  /* weekly duration chart: SVG, 1 unit = 1 CSS pixel (measured; the text size does not scale) */
  function weeklyChart(Dd, host) {
    host.textContent = '';
    var W = Math.max(240, Math.floor(host.clientWidth || 480)), px = BS.px, Hh = Math.round(62 * px), padL = Math.round(18 * px), padB = Math.round(14 * px), padT = Math.round(10 * px);
    var data = Dd.w12, max = Math.max.apply(null, data.map(function (x) { return x.min; }).concat([60])), top = Math.ceil(max / 60) * 60;
    var plotW = W - padL - 2, plotH = Hh - padB - padT, bw = Math.floor(plotW / data.length), gap = Math.max(Math.round(px), Math.floor(bw * 0.28)), bar = bw - gap;
    var svg = document.createElementNS(NS, 'svg'); svg.setAttribute('class', 'st-chart'); svg.setAttribute('width', W); svg.setAttribute('height', Hh); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + Hh); svg.setAttribute('role', 'img'); svg.setAttribute('aria-labelledby', 'st-w-t st-w-d');
    function mk(n, a, text) { var e = document.createElementNS(NS, n); Object.keys(a || {}).forEach(function (k) { e.setAttribute(k, a[k]); }); if (text != null) e.textContent = text; return e; }
    var maxW = data.reduce(function (a, b) { return b.min > a.min ? b : a; }, data[0]), cur = data[data.length - 1];
    svg.appendChild(mk('title', { id: 'st-w-t' }, t('stats.weeks.h')));
    svg.appendChild(mk('desc', { id: 'st-w-d' }, t('stats.weeks.desc', { max: hm(maxW.min), date: M.date(maxW.start), cur: hm(cur.min) })));
    [0, 0.5, 1].forEach(function (f) { var y = padT + Math.round(plotH * (1 - f)); svg.appendChild(mk('line', { x1: padL, x2: W, y1: y, y2: y, class: f === 0 ? 'ax' : 'gl' })); svg.appendChild(mk('text', { x: padL - 4, y: y + 4, 'text-anchor': 'end', class: 'yl' }, f === 0 ? '0' : M.num(Math.round(top * f / 60 * 10) / 10) + ' ' + t('stats.hu'))); });
    data.forEach(function (d, i) {
      var h = Math.round(plotH * d.min / top), x = padL + i * bw + Math.floor(gap / 2), y = padT + plotH - h;
      var g = mk('g', { class: 'st-bg' + (d.cur ? ' cur' : '') });
      g.appendChild(mk('title', {}, t('stats.week.tip', { date: M.date(d.start), time: hm(d.min) })));
      g.appendChild(mk('rect', { x: x, y: y, width: bar, height: Math.max(h, d.min > 0 ? Math.round(px) : 0), class: 'st-bar' }));
      if (i % 2 === (data.length - 1) % 2 || bw > 36) svg.appendChild(mk('text', { x: x + bar / 2, y: Hh - 3, 'text-anchor': 'middle', class: 'xl' }, d.cur ? t('stats.week.this') : new Intl.DateTimeFormat(BS.lang, { month: 'short', day: 'numeric', timeZone: 'utc' }).format(new Date(d.start + 'T12:00:00Z'))));
      svg.appendChild(g);
    });
    host.appendChild(svg);
  }

  function typeBars(Dd) {
    var tot = Dd.total || 1, rows = KINDS.slice().sort(function (a, b) { return (Dd.byKind[b] || 0) - (Dd.byKind[a] || 0); });
    var ul = el('ul.st-types', { 'aria-label': t('stats.types.h') });
    rows.forEach(function (k) { var m = Dd.byKind[k] || 0, p = m / tot; ul.appendChild(el('li.st-type', el('span.st-type-n', t('lib.kind.' + k)), el('span.st-type-b', { 'aria-hidden': 'true' }, el('i', { style: { '--f': String(p) } })), el('span.st-type-v', hm(m) + ' · ' + BS.fmt.pct(p)))); });
    return ul;
  }

  /* tables (screen reader or "show as table") */
  function monthTable(Dd) {
    var mf = new Intl.DateTimeFormat(BS.lang, { month: 'long', year: 'numeric', timeZone: 'utc' });
    var tb = el('table.st-table', el('caption', t('stats.tbl.month.cap')), el('thead', el('tr', ['stats.tbl.month', 'stats.tbl.days', 'stats.tbl.total', 'stats.tbl.avg', 'stats.tbl.best'].map(function (k) { return el('th', { scope: 'col' }, t(k)); }))));
    var body = el('tbody');
    Dd.months.forEach(function (m) { body.appendChild(el('tr', el('th', { scope: 'row' }, mf.format(new Date(m.key + '-15T12:00:00Z'))), el('td', M.num(m.days)), el('td', m.min ? hm(m.min) : '—'), el('td', m.days ? hm(m.min / m.days) : '—'), el('td', m.best ? M.date(m.best.date) + ' · ' + hm(m.best.min) : '—'))); });
    tb.appendChild(body); return tb;
  }
  function weekTable(Dd) {
    var tb = el('table.st-table', el('caption', t('stats.tbl.week.cap')), el('thead', el('tr', el('th', { scope: 'col' }, t('stats.tbl.weekof')), el('th', { scope: 'col' }, t('stats.tbl.total')))));
    var body = el('tbody'); Dd.w12.forEach(function (w) { body.appendChild(el('tr', el('th', { scope: 'row' }, M.date(w.start) + (w.cur ? ' · ' + t('stats.week.this') : '')), el('td', hm(w.min)))); });
    tb.appendChild(body); return tb;
  }

  /* ------------------------------------------------ setup */
  function build(ctx) {
    ctx.topbar.textContent = ''; ctx.body.textContent = ''; ctx.topbar.classList.add('mi-top');
    var tg = el('button.ns-chip.st-tgl', { type: 'button', 'aria-pressed': S.table ? 'true' : 'false', onclick: function () { S.table = !S.table; BS.setParams({ table: S.table ? '1' : null }); M.rerender(ctx.body, function () { build(ctx); }); BS.announce(S.table ? t('stats.tbl.on') : t('stats.tbl.off')); } }, t('stats.tbl.toggle'));
    ctx.topbar.append(M.title(t('stats.title'), t('stats.sub')), tg);
    var Dd = derive(), empty = Dd.total === 0, scroll = el('div.st-scroll.ns-scroll', { tabindex: '-1' });
    if (S.state === 'loading') {
      scroll.appendChild(el('div.st-skel', { 'aria-busy': 'true' }, el('p.ns-sr', { role: 'status' }, t('mi.loading')), el('div.st-tiles', [1, 2, 3, 4].map(function () { return el('span.ns-skel.st-skel-t', { 'aria-hidden': 'true' }); })), el('span.ns-skel.st-skel-h', { 'aria-hidden': 'true' }), el('span.ns-skel.st-skel-w', { 'aria-hidden': 'true' })));
    } else {
      if (!empty) {
        scroll.appendChild(el('section.st-tiles', { 'aria-label': t('stats.tiles') },
          tile('clock', t('stats.t.time'), hm(Dd.total), t('stats.t.time.c')),
          tile('check', t('stats.t.fin'), M.num(Dd.finished), t('stats.t.fin.c')),
          tile('book', t('stats.t.top'), t('lib.kind.' + Dd.top), t('stats.t.top.c', { pct: BS.fmt.pct((Dd.byKind[Dd.top] || 0) / Dd.total) }))));
      } else {
        scroll.appendChild(el('div.st-empty.ns-plate', { role: 'status' }, el('span.mi-empty-art.ns-empty-host', { 'aria-hidden': 'true' }, el('img.ns-empty-sprite', { src: '../identity/art-v2/common/empty/empty-stats.png', alt: '' }), el('span.ns-empty-icon', M.icon('stats'))), el('div.st-empty-t', el('h2', t('stats.empty.h')), el('p', t('stats.empty.p'))), el('a.ns-btn.ns-btn-primary', { href: BS.url('library') }, t('stats.empty.cta'))));
      }
      /* heat map card */
      var heatHost = el('div.st-heat-host');
      /* When nothing has been read, 365 empty cells are not drawn: a faint single row, gentle text (product: Stats.tsx). */
      if (empty) { scroll.appendChild(el('p.st-heat-quiet', t('stats.heat.quiet'))); }
      var heatCard = el('section.st-card', { 'aria-labelledby': 'st-h-heat' }, el('div.st-card-h', el('h2.st-h', { id: 'st-h-heat' }, M.lab(t('stats.heat.h'))), legend()));
      if (S.table) heatCard.appendChild(monthTable(Dd));
      else { heatHost.appendChild(heatmap(Dd)); heatCard.appendChild(heatHost); heatCard.appendChild(el('p.st-note', { id: 'st-heat-d' }, t('stats.heat.d'))); }
      if (!S.table) heatCard.appendChild(el('div.ns-sr', monthTable(Dd)));
      if (!empty) scroll.appendChild(heatCard);
      if (!empty) {
        var wHost = el('div.st-w-host'), wCard = el('section.st-card.st-weeks', { 'aria-labelledby': 'st-h-w' }, el('div.st-card-h', el('h2.st-h', { id: 'st-h-w' }, M.lab(t('stats.weeks.h')))));
        if (S.table) wCard.appendChild(weekTable(Dd)); else { wCard.appendChild(wHost); wCard.appendChild(el('div.ns-sr', weekTable(Dd))); }
        var tCard = el('section.st-card.st-typec', { 'aria-labelledby': 'st-h-t' }, el('div.st-card-h', el('h2.st-h', { id: 'st-h-t' }, M.lab(t('stats.types.h')))), typeBars(Dd));
        scroll.appendChild(el('div.st-pair', wCard, tCard)); R.wHost = S.table ? null : wHost; R.Dd = Dd;
      }
      scroll.appendChild(el('p.st-foot', t('stats.foot')));
    }
    var box = M.smithy() ? el('div.st-case.ns-frame', scroll) : scroll;
    ctx.body.appendChild(box); R.scroll = scroll;
    requestAnimationFrame(function () { fitHeat(); if (R.wHost && R.Dd) weeklyChart(R.Dd, R.wHost); });
  }

  BS.register('stats', {
    css: ['views/misc.css', 'views/misc-stats.css'], chrome: 'full',
    render: function (ctx) {
      var p = ctx.params; S = { state: ['ready', 'empty', 'loading'].indexOf(p.get('state')) >= 0 ? p.get('state') : 'ready', table: p.get('table') === '1', ctx: ctx };
      R = {}; ctx.body.classList.add('mi'); build(ctx);
      function onChange(e) { var ch = e.detail.changed; if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0) M.rerender(ctx.body, function () { build(ctx); }); else if (ch.indexOf('layout') >= 0) { fitHeat(); if (R.wHost && R.Dd) weeklyChart(R.Dd, R.wHost); } }
      doc.addEventListener('bs:change', onChange); cleanups.push(function () { doc.removeEventListener('bs:change', onChange); });
      function onVis() { if (R.hm) R.hm.setAttribute('data-paused', doc.hidden ? 'true' : 'false'); }
      doc.addEventListener('visibilitychange', onVis); cleanups.push(function () { doc.removeEventListener('visibilitychange', onVis); });
      function onResize() { fitHeat(); if (R.wHost && R.Dd) weeklyChart(R.Dd, R.wHost); }
      window.addEventListener('resize', onResize); cleanups.push(function () { window.removeEventListener('resize', onResize); });
      BS.miscDebug = BS.miscDebug || {}; BS.miscDebug.stats = { days: function () { return D.days.length; }, cells: function () { return R.hm ? R.hm.querySelectorAll('.hm-c[data-date]').length : 0; } };
    },
    destroy: function () { cleanups.forEach(function (f) { f(); }); cleanups = []; ui.hideTip(); if (S && S.ctx) { S.ctx.body.classList.remove('mi'); S.ctx.topbar.classList.remove('mi-top'); } if (BS.miscDebug) delete BS.miscDebug.stats; S = null; R = {}; },
  });
})();
