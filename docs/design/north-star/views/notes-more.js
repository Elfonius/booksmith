/* views/notes-more.js — Bookmarks (?view=bookmarks). (Highlights are no longer a separate screen: they are the "Highlights" kind of the Notes and highlights screen, ?view=notes&type=hl.)
   Bookmarks: grouped by book, small page preview (generated), jump to source, color/tag, delete + undo, empty state.
   Data and delete/undo are shared with Notes through BS.notesStore. Shared parts: BS.nx (views/notes.js). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, ND = BS.notesData, ST = BS.notesStore, NX = BS.nx, COLORS = ND.COLORS, MEAN = ND.MEANING;
  function pick(v, list, d) { return list.indexOf(v) >= 0 ? v : d; }
  function meanKeys() { return COLORS.map(function (c) { return MEAN[c]; }); }

  /* ================================================================ BOOKMARKS */
  var B = null, BR = {}, bClean = [];
  /* Generated page preview: deterministic lines from the book + page number (in the real app a page thumbnail) */
  function pageThumb(m, book) {
    var NS = 'http://www.w3.org/2000/svg', r = BS.rng(BS.hash(m.book + ':' + m.page)), svg = doc.createElementNS(NS, 'svg'), W = 30, Hh = 40, y = 6, comic = book.format === 'cbz' || book.format === 'cbr';
    function rect(x, yy, w, h, cls) { var n = doc.createElementNS(NS, 'rect'); n.setAttribute('x', x); n.setAttribute('y', yy); n.setAttribute('width', w); n.setAttribute('height', h); n.setAttribute('class', cls); svg.appendChild(n); }
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + Hh); svg.setAttribute('class', 'bm-thumb-svg'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false'); svg.setAttribute('shape-rendering', 'crispEdges');
    rect(0, 0, W, Hh, 'pg');
    if (comic) { rect(3, 3, 11, 15, 'pn'); rect(16, 3, 11, 9, 'pn'); rect(16, 14, 11, 9, 'pn'); rect(3, 20, 24, 17, 'pn'); }
    else {
      rect(4, y, 12 + Math.floor(r() * 8), 2, 'hd'); y += 6;
      while (y < Hh - 5) { if (r() < 0.12) { y += 2; continue; } rect(4, y, 22 - (r() < 0.25 ? Math.floor(r() * 10) : 0), 1, 'ln'); y += 3; }
    }
    if (m.color) rect(23, 0, 5, 9, 'rb c-' + m.color);
    return svg;
  }
  function bItems() { return B.state === 'empty' ? [] : ST.bookmarks(); }
  function bDerive() {
    var tokens = BS.fold(B.q).split(' ').filter(Boolean), by = {};
    bItems().forEach(function (m) {
      var b = NX.book(m.book); if (!b) return;
      var f = BS.fold([m.label, m.chapter, b.title, b.author, m.tags.join(' ')].join(' ')); for (var i = 0; i < tokens.length; i++) if (f.indexOf(tokens[i]) < 0) return;
      if (B.color !== 'all' && (B.color === 'none' ? m.color : m.color !== B.color)) return;
      (by[m.book] = by[m.book] || []).push(m);
    });
    return Object.keys(by).map(function (id) { return { key: 'b:' + id, book: NX.book(id), list: by[id].sort(function (x, y) { return x.page - y.page; }) }; }).sort(function (x, y) { return BS.cmpTr(x.book.title, y.book.title); });
  }
  function bUrl() { BS.setParams({ q: B.q || null, color: B.color === 'all' ? null : B.color }); }
  function bRow(m) {
    var b = NX.book(m.book), title = m.label || t('bm.untitled', { page: String(m.page) });
    var row = el('div.bm-row', { role: 'listitem', 'data-id': m.id, 'data-c': m.color || 'none', tabindex: '-1', 'aria-label': title + '. ' + b.title + ', ' + (m.chapter ? m.chapter + ', ' : '') + t('nt.page', { page: String(m.page) }) + (m.color ? '. ' + NX.meanLabel(m.color) : '') });
    var tags = m.tags.length ? el('span.bm-tags', m.tags.map(function (x) { return el('span.nx-tag.bm-tag', '#' + x); })) : null;
    var colorBtn = el('button.nx-act', { type: 'button', tabindex: '-1', 'data-do': 'color', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': t('bm.color'), title: t('bm.color') }, m.color ? NX.tile(m.color) : el('span.bm-nocolor', { 'aria-hidden': 'true' }));
    row.append(el('span.bm-thumb', pageThumb(m, b)),
      el('div.bm-main', el('p.bm-t', title), el('p.bm-w', t('bm.where', { chapter: m.chapter || '—', page: String(m.page) })),
        el('div.bm-m', m.color ? el('span.nx-mean', NX.tile(m.color), el('span.nx-mean-t', NX.meanLabel(m.color))) : null, tags, el('span.nx-date', BS.fmt.date(m.date)))),
      el('div.nx-actions.bm-actions', el('a.nx-act.bm-jump', { href: BS.url('reader', { book: m.book, page: m.page }), tabindex: '-1', 'aria-label': t('bm.jump'), title: t('bm.jump') }, NX.icon('jump')), colorBtn,
        el('button.nx-act', { type: 'button', tabindex: '-1', 'data-do': 'delete', 'aria-label': t('bm.delete'), title: t('bm.delete') }, NX.icon('trash'))));
    return row;
  }
  function bRoves() { return Array.prototype.slice.call(BR.list.querySelectorAll('.bm-row:not(.bm-skel), .bm-gh-toggle')); }
  function bFocus(n) { bRoves().forEach(function (x) { x.tabIndex = -1; Array.prototype.forEach.call(x.querySelectorAll('.nx-act'), function (b) { b.tabIndex = -1; }); }); n.tabIndex = 0; Array.prototype.forEach.call(n.querySelectorAll('.nx-act'), function (b) { b.tabIndex = 0; }); n.focus(); n.scrollIntoView({ block: 'nearest' }); }
  function bRender() {
    var box = BR.list, groups = bDerive(), n = 0; box.textContent = ''; box.removeAttribute('aria-busy');
    groups.forEach(function (g) { n += g.list.length; });
    BR.count.textContent = t('bm.count', { count: n }); BR.sub.textContent = BR.count.textContent;
    if (B.state === 'loading') { box.setAttribute('aria-busy', 'true'); box.appendChild(el('p.ns-sr', { role: 'status' }, t('nt.loading'))); for (var i = 0; i < 6; i++) box.appendChild(el('div.bm-row.bm-skel', { 'aria-hidden': 'true' }, el('span.bm-thumb.ns-skel'), el('div.bm-main', el('span.nx-sk.l1.ns-skel'), el('span.nx-sk.l2.ns-skel')))); return; }
    if (!n) {
      var none = bItems().length > 0;
      box.appendChild(el('div.nx-invite.ns-frame', { role: 'status' }, el('span.nx-invite-art', { 'aria-hidden': 'true' }, NX.icon(none ? 'search' : 'ribbon')), el('h2', none ? t('bm.none.h') : t('bm.empty.h')), el('p', none ? t('bm.none.p') : t('bm.empty.p')),
        el('div.nx-invite-row', none ? el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { B.q = ''; B.color = 'all'; BR.input.value = ''; bUpdate(true); } }, t('nt.none.reset')) : el('a.ns-btn.ns-btn-primary', { href: BS.url('library') }, t('nt.empty.go')))));
      return;
    }
    groups.forEach(function (g) {
      var collapsed = !!B.collapsed[g.key];
      var tg = el('button.bm-gh-toggle', { type: 'button', tabindex: '-1', 'data-key': g.key, 'aria-expanded': collapsed ? 'false' : 'true', 'aria-label': t('nt.group.aria', { name: g.book.title, count: g.list.length }) },
        el('span.nx-chev', { 'aria-hidden': 'true' }, BS.icon('chevron-down')), el('span.nx-gh-cover', { 'aria-hidden': 'true', style: { backgroundImage: BS.data.coverUrl(g.book) } }), el('span.nx-gh-t', g.book.title), el('span.nx-gh-a', g.book.author), el('span.nx-gh-n', t('bm.n', { count: g.list.length })));
      var sec = el('section.bm-group', { 'aria-label': g.book.title }, el('div.nx-gh', tg));
      if (!collapsed) { var rows = el('div.bm-rows'); g.list.forEach(function (m) { rows.appendChild(bRow(m)); }); sec.appendChild(rows); }
      box.appendChild(sec);
    });
    var f = bRoves()[0]; if (f) f.tabIndex = 0;
  }
  function bUpdate(user) {
    BR.colors.querySelectorAll('.ns-chip').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-v') === B.color ? 'true' : 'false'); });
    bRender(); if (user) { bUrl(); BS.announce(t('bm.live', { count: BR.count.textContent })); }
  }
  function bDelete(node, next) {
    var id = node.getAttribute('data-id'), nid = next && next.getAttribute('data-id'), nkey = next && next.getAttribute('data-key'); ST.removeBookmark(id);
    NX.undoToast(BR.ctx, t('bm.deleted'), function () { ST.restoreBookmark(id); bUpdate(false); var n = BR.list.querySelector('.bm-row[data-id="' + id + '"]'); if (n) bFocus(n); BS.announce(t('bm.restored')); });
    bUpdate(false); var tg = nid ? BR.list.querySelector('.bm-row[data-id="' + nid + '"]') : (nkey ? BR.list.querySelector('.bm-gh-toggle[data-key="' + nkey + '"]') : null); if (tg) bFocus(tg);
  }
  function bColorMenu(row, anchor) {
    var m = ST.bookmark(row.getAttribute('data-id'));
    ui.menu(anchor, [{ id: 'c', label: t('bm.color'), items: [{ id: 'none', label: t('bm.color.none'), checked: !m.color }].concat(COLORS.map(function (c) { return { id: c, label: NX.meanLabel(c), checked: m.color === c }; })) }], function (id) {
      ST.updateBookmark(m.id, { color: id === 'none' ? null : id }); var n = bRow(ST.bookmark(m.id)); row.replaceWith(n); bFocus(n);
    }, { label: t('bm.color'), returnTo: row });
  }
  function bBuild() {
    var c = BR.ctx; c.topbar.textContent = ''; c.body.textContent = ''; c.sidebar.textContent = ''; c.body.classList.add('bm'); c.topbar.classList.add('nx-top');
    var title = el('div.mi-head-t', el('h1.mi-title', t('bm.title')), BR.sub = el('p.mi-sub'));  /* shared page heading slab */
    BR.input = el('input', { type: 'search', placeholder: t('bm.search.ph'), 'aria-label': t('bm.search.label'), autocomplete: 'off', spellcheck: 'false', value: B.q });
    var clear = el('button.ns-clear', { type: 'button', 'aria-label': t('nt.search.clear'), hidden: B.q ? null : '', onclick: function () { BR.input.value = ''; clear.hidden = true; B.q = ''; bUpdate(true); BR.input.focus(); } }, BS.icon('x'));
    BR.input.addEventListener('input', function () { clear.hidden = !BR.input.value; B.q = BR.input.value; clearTimeout(BR.qt); BR.qt = setTimeout(function () { bUpdate(true); }, 60); });
    BR.input.addEventListener('keydown', function (e) { if (e.key === 'Escape' && BR.input.value) { e.preventDefault(); e.stopPropagation(); clear.click(); } else if (e.key === 'ArrowDown') { var f = bRoves()[0]; if (f) { e.preventDefault(); bFocus(f); } } });
    c.topbar.append(title, el('label.ns-search', { role: 'search' }, BS.themedIcon('search'), BR.input, el('span.ns-kbd', { 'aria-hidden': 'true' }, '/'), clear));
    BR.count = el('p.nx-count', { 'aria-hidden': 'true' });
    BR.colors = el('div.nx-means', { role: 'group', 'aria-label': t('bm.color') }, el('span.nx-means-h', { 'aria-hidden': 'true' }, t('bm.color')),
      [['all', t('bm.color.all'), null], ['none', t('bm.color.none'), null]].concat(COLORS.map(function (col) { return [col, NX.meanLabel(col), col]; })).map(function (o) {
        return el('button.ns-chip.nx-mchip', { type: 'button', 'data-v': o[0], 'data-c': o[2], 'aria-pressed': 'false', onclick: function () { B.color = B.color === o[0] ? 'all' : o[0]; bUpdate(true); } }, o[2] ? NX.tile(o[2]) : null, el('span.nx-mchip-t', o[1]));
      }));
    BR.list = el('div.bm-list.bm-groups', { id: 'bm-list', role: 'list', 'aria-label': t('bm.title') });
    BR.scroll = el('div.nx-scroll.ns-scroll', BR.list); BR.caseEl = el('section.nx-case.ns-frame', { 'aria-label': t('bm.title') }, BR.scroll);
    c.body.append(el('div.nx-toolbar', el('div.nx-row', BR.colors, el('div.nx-tools', BR.count))), BR.caseEl);
    BR.list.addEventListener('click', function (e) {
      var g = e.target.closest && e.target.closest('.bm-gh-toggle');
      if (g) { var k = g.getAttribute('data-key'); B.collapsed[k] = !B.collapsed[k]; var top = BR.scroll.scrollTop; bRender(); BR.scroll.scrollTop = top; var n = BR.list.querySelector('.bm-gh-toggle[data-key="' + k + '"]'); if (n) bFocus(n); return; }
      var d = e.target.closest && e.target.closest('[data-do]'), row = e.target.closest && e.target.closest('.bm-row'); if (!d || !row) return;
      if (d.getAttribute('data-do') === 'delete') bDelete(row, bRoves()[bRoves().indexOf(row) + 1] || bRoves()[bRoves().indexOf(row) - 1]); else bColorMenu(row, d);
    });
    BR.list.addEventListener('keydown', function (e) {
      var node = e.target.closest && e.target.closest('.bm-row, .bm-gh-toggle'); if (!node || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return; var list = bRoves(), i = list.indexOf(node), d = 0, isRow = node.classList.contains('bm-row');
      if (isRow && e.target !== node && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') { if (e.key === 'Delete') { e.preventDefault(); bDelete(node, list[i + 1] || list[i - 1]); } return; }
      switch (e.key) {
        case 'ArrowDown': d = 1; break; case 'ArrowUp': d = -1; break; case 'Home': d = -i; break; case 'End': d = list.length - 1 - i; break;
        case 'ArrowRight': if (!isRow && node.getAttribute('aria-expanded') === 'false') { e.preventDefault(); node.click(); } return;
        case 'ArrowLeft': if (!isRow && node.getAttribute('aria-expanded') === 'true') { e.preventDefault(); node.click(); } return;
        case 'Enter': if (isRow) { e.preventDefault(); node.querySelector('.bm-jump').click(); } return;
        case 'Delete': if (isRow) { e.preventDefault(); bDelete(node, list[i + 1] || list[i - 1]); } return;
        default: return;
      }
      e.preventDefault(); var n = list[Math.max(0, Math.min(list.length - 1, i + d))]; if (n && n !== node) bFocus(n);
    });
    BR.list.addEventListener('focusin', function (e) { var n = e.target.closest && e.target.closest('.bm-row'); if (n && n !== BR.cur) { BR.cur = n; Array.prototype.forEach.call(n.querySelectorAll('.nx-act'), function (b) { b.tabIndex = 0; }); } });
    bUpdate(false);
  }
  function bKey(e) {
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test((doc.activeElement || {}).tagName || '');
    if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !doc.querySelector('dialog[open]')) { e.preventDefault(); BR.input.focus(); BR.input.select(); }
    else if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && !typing && NX.undoLast()) e.preventDefault();
  }
  function bChange(e) { var ch = e.detail.changed || []; if (!BR.ctx || !BR.ctx.body.isConnected) return; if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0 || ch.indexOf('layout') >= 0) { BR.ctx.body.classList.remove('bm'); BR.ctx.topbar.classList.remove('nx-top'); NX.hideUndo(); bBuild(); } }
  BS.register('bookmarks', {
    css: ['views/misc.css', 'views/notes.css'], chrome: 'full',
    render: function (ctx) {
      var p = ctx.params; ST.init(Math.min(2000, parseInt(p.get('stress'), 10) || 0));
      B = { q: p.get('q') || '', color: pick(p.get('color'), ['all', 'none'].concat(COLORS), 'all'), state: pick(p.get('state'), ['ready', 'loading', 'empty'], 'ready'), collapsed: {} };
      BR = { ctx: ctx }; bBuild(); ctx.setAside(null);
      BS.bmDebug = { count: function () { return BR.list.querySelectorAll('.bm-row').length; } };
      doc.addEventListener('keydown', bKey); doc.addEventListener('bs:change', bChange); bClean.push(function () { doc.removeEventListener('keydown', bKey); doc.removeEventListener('bs:change', bChange); });
    },
    destroy: function () { delete BS.bmDebug; bClean.forEach(function (f) { f(); }); bClean = []; NX.hideUndo(); if (BR.ctx) { BR.ctx.body.classList.remove('bm'); BR.ctx.topbar.classList.remove('nx-top'); } BR = {}; B = null; }
  });
})();
