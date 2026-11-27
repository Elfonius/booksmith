/* views/reader-reflow.js — REFLOW engine (EPUB style). Paged mode: CSS columns + translateX (the foliate/Readium method); scroll mode: normal flow.
   Position = {u: unit (paragraph) index, o: character offset}. When font setting/margin/window changes, the "anchor" position is kept: the same paragraph stays on screen. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, RD = BS.rd, doc = document, clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };

  RD.engines.reflow = { create: function (S) {
    var M = S.M, E = {}, view, clip, cols, ro, units = [], unitPage = [], page = 1, pages = 1, stride = 1, gap = 0, anchor = { u: 0, o: 0 }, wheelLock = 0, laying = false, here = null, mounted = false;
    function paged() { return S.ST.mode === 'paged'; }

    function rangeAt(u, o) { var e = units[u]; return e ? RD.rangeFor(e, o || 0, o || 0) : null; }
    function firstRect(r, e) { var rs = r ? r.getClientRects() : null; return rs && rs.length ? rs[0] : e.getBoundingClientRect(); }

    function layout() {
      var cr, k;
      if (paged()) {
        var w = Math.floor(clip.clientWidth), h = Math.floor(clip.clientHeight);
        if (w < 40 || h < 40) return false;
        cols.style.width = w + 'px'; cols.style.height = h + 'px'; cols.style.columnWidth = w + 'px';
        gap = parseFloat(getComputedStyle(cols).columnGap) || 0; stride = w + gap;
        pages = Math.max(1, Math.round((cols.scrollWidth + gap) / stride));
      } else {
        cols.style.width = ''; cols.style.height = ''; cols.style.columnWidth = ''; cols.style.transform = '';
        pages = Math.max(1, Math.ceil(clip.scrollHeight / Math.max(1, clip.clientHeight)));
      }
      cr = cols.getBoundingClientRect(); var clr = clip.getBoundingClientRect();
      for (k = 0; k < units.length; k++) {
        var rr = units[k].getClientRects()[0] || units[k].getBoundingClientRect();
        unitPage[k] = paged() ? clamp(Math.floor((rr.left - cr.left + 2) / stride) + 1, 1, pages) : clamp(Math.floor((rr.top - clr.top + clip.scrollTop) / Math.max(1, clip.clientHeight)) + 1, 1, pages);
      }
      return true;
    }

    /* Start position of the visible page in paged mode: found with geometry (binary search); no mouse/hit testing, so it always gives the same result */
    function firstOffsetOnPage(u, pg) {
      var lo = 0, hi = M.units[u].text.length;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (E.pageOfUnit(u, mid) >= pg) hi = mid; else lo = mid + 1; }
      return lo;
    }
    function pageTopPos() {
      var k, k0 = -1, k1 = -1;
      for (k = 0; k < units.length; k++) { if (unitPage[k] < page) k0 = k; else if (unitPage[k] === page) { k1 = k; break; } else break; }
      if (k0 >= 0 && M.units[k0].kind !== 'h' && E.pageOfUnit(k0, Math.max(0, M.units[k0].text.length - 1)) >= page) return { u: k0, o: firstOffsetOnPage(k0, page) };
      if (k1 >= 0) return { u: k1, o: 0 };
      return null;
    }
    function curPos() {
      if (paged()) { var tp = pageTopPos(); if (tp) return tp; }
      var r = clip.getBoundingClientRect(), x = paged() ? r.left + 3 : r.left + r.width / 2, y = r.top + 4, cr = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null, node, ue, k;
      if (cr) { node = cr.startContainer; ue = (node.nodeType === 1 ? node : node.parentElement); ue = ue && ue.closest ? ue.closest('[data-u]') : null; if (ue && cols.contains(ue)) return { u: +ue.getAttribute('data-u'), o: RD.textOffset(ue, cr.startContainer, cr.startOffset) }; }
      for (k = 0; k < units.length; k++) if (units[k].getBoundingClientRect().bottom > r.top + 2 && units[k].getBoundingClientRect().right > r.left) return { u: k, o: 0 };
      return { u: 0, o: 0 };
    }
    function afterMove(silent) {
      anchor = curPos();
      if (here && !silent) { var hp = here._pos; if (!hp || E.pageOfUnit(hp.u, hp.o) !== E.state().page) E.clearHere(); }
      RD.update();
    }
    function setPage(pg, animate) {
      pg = clamp(pg, 1, pages); var from = (page - 1) * stride, to = (pg - 1) * stride; page = pg;
      cols.style.transform = 'translateX(' + (-to) + 'px)';
      if (animate && !RD.reduced() && from !== to) cols.animate([{ transform: 'translateX(' + (-from) + 'px)' }, { transform: 'translateX(' + (-to) + 'px)' }], { duration: RD.cssMs('--bs-motion-base'), easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    }

    E.mount = function (v) {
      view = v; clip = el('div.rd-clip.ns-scroll'); cols = el('div.rd-cols');
      M.units.forEach(function (u) {
        var tag = u.kind === 'h' ? 'h2' : u.kind === 'q' ? 'blockquote' : 'p', e = el(tag + '.rd-u.rd-k-' + u.kind, { 'data-u': u.i });
        RD.paintUnit(e, u.i); units.push(e); cols.appendChild(e);
      });
      clip.appendChild(cols); view.appendChild(clip);
      layout(); mounted = true;
      var raf = 0;
      ro = new ResizeObserver(function () { cancelAnimationFrame(raf); raf = requestAnimationFrame(function () { E.relayout(); }); }); ro.observe(clip);
      if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(function () { if (mounted) E.relayout(); });
      view.addEventListener('wheel', function (e) {
        if (!paged() || e.ctrlKey) return; e.preventDefault();
        var now = Date.now(); if (now - wheelLock < 320 || Math.abs(e.deltaY) < 4) return; wheelLock = now; if (e.deltaY > 0) E.next(); else E.prev();
      }, { passive: false });
      clip.addEventListener('scroll', function () { if (!paged()) { var cl = clip; page = clamp(Math.round(cl.scrollTop / Math.max(1, cl.scrollHeight - cl.clientHeight) * (pages - 1)) + 1, 1, pages); afterMove(); } });
      view.addEventListener('click', function (e) {
        var a = e.target.closest && e.target.closest('a.rd-link'), sel = window.getSelection();
        if (a) { e.preventDefault(); RD.goChapter(+a.getAttribute('data-ch')); return; }
        if (e.target.closest && e.target.closest('mark[data-hl]')) return;
        if (!paged() || (sel && !sel.isCollapsed)) return;
        var r = view.getBoundingClientRect(), f = (e.clientX - r.left) / r.width;
        if (f < 0.25) E.prev(); else if (f > 0.75) E.next();
      });
    };
    E.destroy = function () { mounted = false; if (ro) ro.disconnect(); };

    E.relayout = function () {
      if (!mounted || laying) return; laying = true; var a = anchor;
      try { if (layout()) { E.goTo(a, { instant: true, silent: true }); RD.updateTicks(); RD.updateSparks(); } } finally { laying = false; }
      RD.update();
    };
    E.afterLayout = function () { RD.updateTicks(); };
    E.repainted = function () { layout(); };
    E.state = function () { return { page: page, pages: pages, pos: anchor }; };
    E.pos = function () { return curPos(); };

    E.goTo = function (pos, o) {
      o = o || {}; if (!pos || pos.u == null) return; var u = clamp(pos.u | 0, 0, units.length - 1), off = pos.o || 0;
      if (paged()) { setPage(E.pageOfUnit(u, off), !o.instant && !o.silent); }
      else { var r = rangeAt(u, off), rc = firstRect(r, units[u]), cr = clip.getBoundingClientRect(); clip.scrollTop += rc.top - cr.top - (o.center ? clip.clientHeight * 0.3 : 8); page = clamp(Math.round(clip.scrollTop / Math.max(1, clip.scrollHeight - clip.clientHeight) * (pages - 1)) + 1, 1, pages); }
      afterMove(o.silent);
    };
    E.goPage = function (n, o) {
      n = clamp(n, 1, pages);
      if (paged()) { setPage(n, !(o && o.instant)); afterMove(); }
      else { clip.scrollTop = (n - 1) / Math.max(1, pages - 1) * (clip.scrollHeight - clip.clientHeight); }
    };
    E.next = function () { if (paged()) { if (page < pages) { setPage(page + 1, true); afterMove(); RD.pageTurned && RD.pageTurned(1); } } else clip.scrollBy({ top: clip.clientHeight * 0.9, behavior: RD.reduced() ? 'auto' : 'smooth' }); };
    E.prev = function () { if (paged()) { if (page > 1) { setPage(page - 1, true); afterMove(); } } else clip.scrollBy({ top: -clip.clientHeight * 0.9, behavior: RD.reduced() ? 'auto' : 'smooth' }); };

    E.pageOfUnit = function (u, o) {
      if (!units[u]) return 1; if (!o) return unitPage[u] || 1;
      var rc = firstRect(rangeAt(u, o), units[u]), cr = cols.getBoundingClientRect(), clr = clip.getBoundingClientRect();
      return paged() ? clamp(Math.floor((rc.left - cr.left + 2) / stride) + 1, 1, pages) : clamp(Math.floor((rc.top - clr.top + clip.scrollTop) / Math.max(1, clip.clientHeight)) + 1, 1, pages);
    };
    E.pageOfPos = function (pos) { return pos && pos.u != null ? E.pageOfUnit(pos.u, pos.o || 0) : 1; };
    E.posOfAnchor = function (sg) { return { u: sg.u, o: sg.a }; };
    E.posOfRatio = function (r) {
      var target = r * M.words, k; for (k = M.units.length - 1; k > 0; k--) if (M.units[k].cw <= target) break;
      var un = M.units[k], f = un.wc ? clamp((target - un.cw) / un.wc, 0, 1) : 0; return { u: k, o: Math.floor(un.text.length * f) };
    };
    E.parsePos = function (s) { var m = /^(\d+)(?:\.(\d+))?$/.exec(s); return m ? { u: clamp(+m[1], 0, units.length - 1), o: +(m[2] || 0) } : null; };
    E.snippet = function (pos) { var un = M.units[pos.u]; return un ? un.text.slice(pos.o || 0, (pos.o || 0) + 60) : ''; };
    E.chapterStarts = function () { return M.chapters.map(function (c) { return { title: c.title, page: unitPage[c.u] || 1 }; }); };
    E.thumb = function (pg) {
      var k, best = 0; for (k = 0; k < units.length; k++) if ((unitPage[k] || 1) <= pg) best = k;
      var un = M.units[best], ch = M.chapters[un.ch]; return { text: un.text.slice(0, 72), chapter: ch ? ch.title : '' };
    };

    E.hereMark = function (pos) {
      E.clearHere(); var r = rangeAt(pos.u, pos.o || 0); if (!r) return;
      var rc = firstRect(r, units[pos.u]), cr = view.getBoundingClientRect();
      here = el('i.rd-here', { 'aria-hidden': 'true', style: { top: (rc.top - cr.top) + 'px', height: rc.height + 'px' } }); here._pos = pos; view.appendChild(here);
      here._t = setTimeout(E.clearHere, 7000);
    };
    E.clearHere = function () { if (here) { clearTimeout(here._t); here.remove(); here = null; } };
    E.flash = function (h) {
      Array.prototype.forEach.call(view.querySelectorAll('mark[data-hl="' + h.id + '"]'), function (m) { m.setAttribute('data-flash', '1'); setTimeout(function () { m.removeAttribute('data-flash'); }, 2200); });
    };
    E.unitEl = function (u) { return units[u]; };
    E.showFind = function (hits, cur) {
      if (!window.CSS || !CSS.highlights) return; var all = [], one = [];
      hits.forEach(function (h, i) { var r = RD.rangeFor(units[h.u], h.a, h.b); if (r) { all.push(r); if (i === cur) one.push(r); } });
      CSS.highlights.set('rd-find', new Highlight(...all)); CSS.highlights.set('rd-find-cur', new Highlight(...one));
    };
    E.clearFind = function () { if (window.CSS && CSS.highlights) { CSS.highlights.delete('rd-find'); CSS.highlights.delete('rd-find-cur'); } };
    return E;
  } };
})();
