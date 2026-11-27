/* views/reader-fixed.js — FIXED-PAGE engine (PDF style) and the comic page view.
   Pages are vector (DOM + CSS zoom) placeholder pages: on written pages the text layer is selectable (real text), a scanned page has no text
   and has the region-note path; for a comic a page-by-page panel sample. Position = {pg: page, f: fraction within the page}. Only visible pages are filled.

   PAGE LAYOUT (fixed page only; comics stay in their own page-by-page mode):
   - single     : one page, centered; zoom/fit; page turn +-1.
   - double     : two pages side by side; the cover (page 1) alone, then 2-3, 4-5...; if the zoom needed for two pages
                  falls below MIN_SPREAD_ZOOM it drops to a single page (automatically when the window narrows).
   - continuous : pages in a vertical flow with a fixed gap; scroll position drives progress; no virtualization.
   RTL: when M.rtl is on, double page is laid out right to left (row-reverse); page-turn keys flip with M.rtl in reader.js.
   A layout change keeps the position: the visible page (cur) is the same page in every mode. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, RD = BS.rd, doc = document, clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  var BASE_W = 36, BASE_H = 46.5;   // page design size (em; 1 em = --bs-font-size-reading)
  var MIN_SPREAD_ZOOM = 0.6;        // minimum zoom for double page; below it falls back to a single page
  function normMode(v) { return v === 'single' || v === 'double' || v === 'continuous' ? v : v === true ? 'double' : 'single'; }
  RD.MODES = ['single', 'double', 'continuous'];
  RD.normPageMode = normMode;

  /* PDF edge trim: DISPLAY only. The page stays full size (.rd-fp-in), .rd-fp becomes a window and the page inside it
     shifts the opposite way; region/highlight positions (% of the full page) are unaffected by trimming. Fit uses the trimmed box. Stored per book (bs.rd.crop.<id>). */
  var CROP_MAX = 0.4, CROP_PAD = 0.012, EDGES = ['t', 'r', 'b', 'l'];
  function cropClamp(m) { var o = {}; EDGES.forEach(function (k) { var v = +m[k]; o[k] = isFinite(v) ? clamp(v, 0, CROP_MAX) : 0; }); return o; }
  function cropMedian(list) { var o = {}; EDGES.forEach(function (k) { var a = list.map(function (m) { return m[k]; }).sort(function (x, y) { return x - y; }), h = a.length >> 1; o[k] = a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2; }); return cropClamp(o); }
  RD.cropClamp = cropClamp; RD.cropMedian = cropMedian;

  RD.engines.fixed = { create: function (S) {
    var M = S.M, E = {}, view, scroller, holder, ro, io, shells = {}, z = 1, fitZ = 1, effCols = 1, pageW = 1, pageH = 1, gap = 0, pad = 0, padX = 0, padY = 0, cur = 1, N = M.book.pages, comic = M.kind === 'comic', pageUnits = {}, laying = false, drawing = null, mode = comic ? 'single' : normMode(S.ST.spread), lastPage = 1, lastF = 0, lastMode = null;
    M.units.forEach(function (u) { (pageUnits[u.page] = pageUnits[u.page] || []).push(u.i); });
    var crop = { mode: 'off', m: { t: 0, r: 0, b: 0, l: 0 } };
    (function loadCrop() {
      if (comic) return;
      try { var o = JSON.parse(BS.ls('rd.crop.' + M.book.id) || 'null'); if (o && (o.mode === 'auto' || o.mode === 'manual' || o.mode === 'off')) crop = { mode: o.mode, m: cropClamp(o.m || {}) }; } catch (e) { /* corrupt record: no trim */ }
    })();
    function cropOn() { return !comic && crop.mode !== 'off' && (crop.m.t + crop.m.r + crop.m.b + crop.m.l) >= 0.002; }
    function cropKeep() { return cropOn() ? { w: 1 - crop.m.l - crop.m.r, h: 1 - crop.m.t - crop.m.b } : { w: 1, h: 1 }; }
    function emPx() { return parseFloat(getComputedStyle(root()).getPropertyValue('--bs-font-size-reading')) || 18; }
    function root() { return doc.documentElement; }
    /* the fixed-page canvas carries the resolved reading theme. In the product
       the same result is applied to the PDF canvas with a two-tone SVG filter; in the prototype
       the page is painted with the same tokens (views/reader.css `.rd-fp[data-page-theme]`). */
    function pageTheme() { return root().getAttribute('data-reading-theme') || 'paper'; }
    function syncPageTheme() { Object.keys(shells).forEach(function (n) { if (shells[n]) shells[n].setAttribute('data-page-theme', pageTheme()); }); }
    function onThemeChange(e) { var ch = (e.detail && e.detail.changed) || []; if (ch.indexOf('readingTheme') >= 0 || ch.indexOf('theme') >= 0) syncPageTheme(); }
    function pageMode() { return comic ? 'single' : normMode(S.ST.spread); }
    function paged() { return !comic && pageMode() !== 'continuous'; }

    /* ---- page contents ---- */
    function barsFor(n, scan) {
      var r = BS.rng(n * 7919 + 13), box = el('div.rd-bars' + (scan ? '.rd-scan' : '')), i, lines = 36, para = 0;
      if (n === 1 || scan === 2) box.appendChild(el('i.rd-bar-h', { style: { '--w': 46 + Math.floor(r() * 20) } }));
      for (i = 0; i < lines; i++) {
        var endPara = r() < 0.14; box.appendChild(el('i' + (endPara ? '.rd-bar-e' : ''), { style: { '--w': endPara ? 30 + Math.floor(r() * 40) : 88 + Math.floor(r() * 12) } }));
        if (endPara) box.appendChild(el('b'));
      }
      return box;
    }
    function textPage(n) {
      var box = el('div.rd-ptext', { lang: M.lang });
      box.appendChild(el('div.rd-prun', { 'aria-hidden': 'true' }, M.book.title));
      (pageUnits[n] || []).forEach(function (ui) { var u = M.units[ui], e = el((u.kind === 'h' ? 'h3' : 'p') + '.rd-u.rd-k-' + u.kind, { 'data-u': ui }); RD.paintUnit(e, ui); box.appendChild(e); });
      box.appendChild(el('div.rd-pnum', { 'aria-hidden': 'true' }, String(n)));
      return box;
    }
    function comicPage(n) {
      var r = BS.rng(n * 104729 + 7), lay = n % 4, panels = [4, 5, 3, 6][lay], box = el('div.rd-comicp', { 'data-lay': lay }), i;
      for (i = 0; i < panels; i++) box.appendChild(el('div.rd-cpanel', { style: { '--h': 30 + Math.floor(r() * 40), '--cx': 15 + Math.floor(r() * 70), '--s': 8 + Math.floor(r() * 10) } }, el('i.rd-cm-sun'), el('i.rd-cm-fig'), el('i.rd-cm-gr')));
      return box;
    }
    function fill(n) {
      var sh = shells[n]; if (!sh || sh._f) return sh; sh._f = true; var inn = sh.firstChild;
      if (comic) inn.appendChild(comicPage(n));
      else if (pageUnits[n]) { inn.appendChild(textPage(n)); inn.setAttribute('data-kind', 'text'); }
      else if (M.scan) { inn.appendChild(barsFor(n, 1)); inn.setAttribute('data-kind', 'scan'); }
      else { inn.appendChild(barsFor(n, 0)); inn.setAttribute('data-kind', 'bars'); }
      paintRegions(n);
      return sh;
    }
    function paintRegions(n) {
      var sh = shells[n]; if (!sh || !sh._f) return; Array.prototype.forEach.call(sh.querySelectorAll('.rd-region'), function (x) { x.remove(); });
      S.hls.forEach(function (h) {
        var a = RD.anchorOf(h); if (!a || !a.region || a.region.page !== n) return; var g = a.region;
        sh.firstChild.appendChild(el('div.rd-region', { 'data-hl': h.id, 'data-c': h.color, 'data-note': h.note ? '1' : null, role: 'button', tabindex: '0', 'aria-label': t_region(h), style: { '--x': (g.x * 100).toFixed(2), '--y': (g.y * 100).toFixed(2), '--w': (g.w * 100).toFixed(2), '--h': (g.h * 100).toFixed(2) } }));
      });
    }
    function t_region(h) { return BS.t('rd.region.label', { color: BS.t('rd.hl.' + RD.HLK[h.color]), page: RD.anchorOf(h).region.page }); }

    /* ---- layout ---- */
    /* Double-page span: the cover alone; then the even-numbered page on the left, the odd-numbered on the right (LTR). In RTL the visual order is reversed (CSS). */
    function spreadRange() {
      if (!paged() || effCols === 1) return [cur, cur];
      if (cur <= 1) return [1, 1];
      var s = cur % 2 === 1 ? cur - 1 : cur;
      if (s < 2) s = 2;
      return [s, Math.min(N, s + 1)];
    }
    function metrics() {
      var sc = scroller, em = emPx(), cs;
      var kp = cropKeep(); pageW = BASE_W * em * kp.w; pageH = BASE_H * em * kp.h;   // fit uses the trimmed box
      cs = getComputedStyle(holder);
      gap = parseFloat(cs.getPropertyValue('--rd-fpgap')) || 24; pad = gap;
      mode = pageMode();
      var availW = sc.clientWidth - 2 * pad, availH = sc.clientHeight - 2 * pad;
      effCols = mode === 'double' && !comic ? 2 : 1;
      if (effCols === 2 && availW / (2 * pageW) < MIN_SPREAD_ZOOM) effCols = 1;   // the spread does not fit: fall back to a single page
      /* "Fit page" reference — the percent label is relative to it (100% =
         fit). Computed independently of the mode; the width measurement comes from here. */
      fitZ = Math.min(availW / (effCols * pageW), availH / pageH);
      if (S.ST.fit === 'width' && !comic) z = availW / (effCols * pageW);
      else if (S.ST.fit === 'page' || comic) z = fitZ;
      else z = S.ST.zoom;
      if (S.ST.fit !== 'custom') z = Math.min(z, 1.5);   // fit does not enlarge the page excessively
      z = clamp(z, 0.05, 12); if (S.ST.fit !== 'custom') S.ST.zoom = z;   // the free range is applied by the caller (25%-800% x fit); here only a safety limit
      holder.style.setProperty('--fz', z.toFixed(4));
      if (paged()) {
        var cw = effCols * pageW * z + (effCols - 1) * gap, ch = pageH * z;   // the gap does not enter the page zoom (container measure)
        padX = Math.max(pad, Math.floor((sc.clientWidth - cw) / 2)); padY = Math.max(pad, Math.floor((sc.clientHeight - ch) / 2));
        holder.style.padding = padY + 'px ' + padX + 'px';
      } else { holder.style.padding = ''; padX = pad; padY = pad; }
      applyChrome();
    }
    function applyCropChrome() {
      if (cropOn()) {
        holder.setAttribute('data-crop', '1');
        EDGES.forEach(function (k) { holder.style.setProperty('--c' + k, crop.m[k].toFixed(4)); });
      } else { holder.removeAttribute('data-crop'); EDGES.forEach(function (k) { holder.style.removeProperty('--c' + k); }); }
    }
    function applyChrome() {
      applyCropChrome();
      holder.setAttribute('data-cols', String(effCols));
      if (paged()) holder.setAttribute('data-paged', '1'); else holder.removeAttribute('data-paged');
      if (paged() && mode === 'double' && effCols === 2 && M.rtl) holder.setAttribute('data-rtl', '1'); else holder.removeAttribute('data-rtl');
      S.root.setAttribute('data-pagemode', mode);
      S.root.setAttribute('data-spread', String(effCols));
    }
    function clearPad() { holder.style.padding = ''; holder.removeAttribute('data-rtl'); }
    function showAll() { for (var n = 1; n <= N; n++) if (shells[n]) shells[n].hidden = false; }
    /* Visibility is always derived from the range (the previous visible list is not trusted): a book opened directly in continuous mode also hides correctly when it returns to a single page. */
    function renderPaged(f) {
      var r = spreadRange(), n;
      for (n = 1; n <= N; n++) if (shells[n]) shells[n].hidden = !(n >= r[0] && n <= r[1]);
      ensureNear(cur);
      applyChrome();
      scroller.scrollTop = padY + (f || 0) * pageH * z;
      scroller.scrollLeft = M.rtl && effCols === 2 && holder.scrollWidth > scroller.clientWidth ? holder.scrollWidth : 0;
    }
    function rowH() { return pageH * z + gap; }
    function pageTop(n) { return pad + (n - 1) * rowH(); }
    /* last*: the visible page before the layout change. RD.setPageMode may change the setting before the engine does; the position is still kept. */
    function state() {
      if (comic) { lastPage = cur; lastF = 0; lastMode = 'single'; return { page: cur, pages: N, pos: { pg: cur, f: 0 }, range: [cur, cur], cols: 1, mode: 'single' }; }
      if (paged()) {
        var h = pageH * z, f = scroller.clientHeight >= holder.scrollHeight - 1 ? 0 : clamp((scroller.scrollTop - padY) / Math.max(1, h), 0, 1);
        lastPage = cur; lastF = f; lastMode = mode;
        return { page: cur, pages: N, pos: { pg: cur, f: +f.toFixed(3) }, range: spreadRange(), cols: effCols, mode: mode };
      }
      var st = scroller.scrollTop, row = Math.floor((st + scroller.clientHeight * 0.3 - pad) / rowH()), pg = clamp(row + 1, 1, N), f2 = clamp((st - pageTop(pg)) / (pageH * z), 0, 1);
      lastPage = pg; lastF = f2; lastMode = 'continuous';
      return { page: pg, pages: N, pos: { pg: pg, f: +f2.toFixed(3) }, range: [pg, pg], cols: 1, mode: 'continuous' };
    }
    function ensureNear(n) { var i; for (i = n - 1; i <= n + 2; i++) if (i >= 1 && i <= N) fill(i); }
    function onScroll() { if (comic) return; ensureNear(state().page); scanBar(); RD.update(); }
    function scanBar() { var pg = state().page, sc = M.scan || (shells[pg] && shells[pg].firstChild.getAttribute('data-kind') === 'scan'); S.scanBar.hidden = !(sc && !comic) ; S.sheet.setAttribute('data-scan', sc ? '1' : '0'); }

    E.mount = function (v) {
      view = v; scroller = el('div.rd-fscroll.ns-scroll', { tabindex: '-1' }); holder = el('div.rd-fpages'); scroller.appendChild(holder); view.appendChild(scroller);
      metrics();
      var n;
      if (comic) { shells[cur] = mkShell(cur); holder.appendChild(shells[cur]); fill(cur); }
      else {
        for (n = 1; n <= N; n++) { shells[n] = mkShell(n); holder.appendChild(shells[n]); }
        io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) fill(+e.target.getAttribute('data-page')); }); }, { root: scroller, rootMargin: '100% 0%' });
        for (n = 1; n <= N; n++) io.observe(shells[n]);
        if (paged()) renderPaged(0); else fill(1);
      }
      scroller.addEventListener('scroll', function () { cancelAnimationFrame(E._raf); E._raf = requestAnimationFrame(onScroll); });
      syncPageTheme();
      doc.addEventListener('bs:change', onThemeChange);
      ro = new ResizeObserver(function () { cancelAnimationFrame(E._r2); E._r2 = requestAnimationFrame(function () { E.relayout(); }); }); ro.observe(scroller);
      if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(function () { E.relayout(); });
      view.addEventListener('click', function (e) {
        var rg = e.target.closest && e.target.closest('.rd-region'); if (rg) { RD.openHlEditor(rg.getAttribute('data-hl'), rg); return; }
        if (comic && !S.regionMode) { var r = view.getBoundingClientRect(), f = (e.clientX - r.left) / r.width, left = f < 0.4, right = f > 0.6; if (left) (M.rtl ? E.next : E.prev)(); else if (right) (M.rtl ? E.prev : E.next)(); }
      });
      view.addEventListener('pointerdown', onDraw);
      view.setAttribute('data-fixed', comic ? 'comic' : M.scan ? 'scan' : 'pdf');
    };
    function mkShell(n) { var sh = el('div.rd-fp', { 'data-page': n, 'data-page-theme': pageTheme(), role: 'group', 'aria-label': BS.t('rd.page.label', { page: n }) }, el('div.rd-fp-in')); return sh; }
    E.destroy = function () { if (ro) ro.disconnect(); if (io) io.disconnect(); doc.removeEventListener('bs:change', onThemeChange); };

    E.relayout = function () {
      if (laying || !scroller) return; laying = true; var p = state();
      try {
        metrics();
        if (comic) { /* comic: single page, fit */ }
        else if (paged()) { cur = clamp(p.pos.pg, 1, N); renderPaged(p.pos.f); }
        else { showAll(); ensureNear(p.page); void scroller.scrollHeight; scroller.scrollTop = pageTop(p.page) + (p.pos.f || 0) * pageH * z; }
      } finally { laying = false; }
      RD.update();
    };
    /* Page layout change: keep the position (the same page stays visible), no animation (including reduced motion) */
    E.setPageMode = function (fromPos) {
      var changed = lastMode != null && lastMode !== pageMode();
      var p = fromPos || (changed ? { pg: lastPage, f: lastF } : state().pos);
      var pg = clamp(p.pg != null ? p.pg : 1, 1, N), f = p.f || 0;
      metrics();
      if (comic) return;
      if (paged()) { cur = pg; renderPaged(f); }
      else { clearPad(); showAll(); ensureNear(pg); void scroller.scrollHeight; scroller.scrollTop = pageTop(pg) + f * pageH * z; }
      scanBar(); RD.update(); RD.updateTicks && RD.updateTicks();
    };
    E.setZoom = function (m, val) { var p = state(); S.ST.fit = m; if (val) S.ST.zoom = val; RD.saveSettings(); metrics(); if (paged()) renderPaged(p.pos.f); else scroller.scrollTop = pageTop(p.page) + (p.pos.f || 0) * pageH * z; RD.update(); if (RD.panelRefresh) RD.panelRefresh('look'); };
    E.zoomNow = function () { return z; };
    /* Edge trim: reading, adjusting and automatic measurement. The position (page, fraction within the page) is kept on re-layout. */
    E.cropState = function () { return { mode: crop.mode, m: cropClamp(crop.m), on: cropOn(), supported: !comic }; };
    E.setCrop = function (mode, m, o) {
      if (comic) return;
      var p = state(); crop = { mode: mode, m: cropClamp(m || crop.m) };
      BS.ls('rd.crop.' + M.book.id, JSON.stringify(crop));
      metrics(); if (paged()) renderPaged(p.pos.f); else { scroller.scrollTop = pageTop(p.page) + (p.pos.f || 0) * pageH * z; }
      RD.update(); if (!(o && o.quiet) && RD.panelRefresh) RD.panelRefresh('look');   // the panel is not redrawn while dragging (slider focus is kept)
    };
    /* Auto: content bounds from the first pages (off-screen copy pages; single-page boxes are measured), median per edge. */
    E.measureCrop = function () {
      var n, found = [], pages = []; for (n = 1; n <= Math.min(N, 6); n++) pages.push(n);
      pages.forEach(function (pg) {
        var sh = el('div.rd-fp', { 'aria-hidden': 'true', style: { position: 'absolute', left: '-200vw', top: '0', visibility: 'hidden', pointerEvents: 'none', zoom: '1' } }, el('div.rd-fp-in'));
        var inn = sh.firstChild; view.appendChild(sh);
        if (pageUnits[pg]) { inn.appendChild(textPage(pg)); } else { inn.appendChild(barsFor(pg, M.scan ? 1 : 0)); }
        var r0 = inn.getBoundingClientRect(), x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
        Array.prototype.forEach.call(inn.querySelectorAll('.rd-prun,.rd-pnum,.rd-u,.rd-bars i,.rd-bars b'), function (c) {
          var r = c.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return;
          x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top); x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom);
        });
        sh.remove();
        if (x1 > x0 && y1 > y0 && r0.width > 0 && r0.height > 0) found.push({ l: Math.max(0, (x0 - r0.left) / r0.width - CROP_PAD), t: Math.max(0, (y0 - r0.top) / r0.height - CROP_PAD), r: Math.max(0, (r0.right - x1) / r0.width - CROP_PAD), b: Math.max(0, (r0.bottom - y1) / r0.height - CROP_PAD) });
      });
      return found.length ? cropMedian(found) : null;
    };
    /* The percent label and the "fit width" measure are relative to the fit reference. */
    E.fitZoom = function () { return fitZ; };
    E.zoomPercent = function () { return Math.max(1, Math.round((z / Math.max(1e-6, fitZ)) * 100)); };
    E.afterLayout = function () { scanBar(); RD.updateTicks(); };
    E.repainted = function () { Object.keys(shells).forEach(function (n) { paintRegions(+n); }); };
    E.state = state; E.pos = function () { return state().pos; };
    /* Reading progress: in continuous scroll the fraction within the page also counts (the bar flows with scrolling); in paged mode the page ratio */
    E.progress = function () {
      var st = state();
      if (st.mode === 'continuous') return clamp(((st.page - 1) + (st.pos.f || 0)) / Math.max(1, N - 1), 0, 1);   // same scale as paged
      return st.pages > 1 ? (st.page - 1) / (st.pages - 1) : 0;
    };

    function showComic(n) {
      cur = clamp(n, 1, N); holder.textContent = ''; shells[cur] = mkShell(cur); holder.appendChild(shells[cur]); fill(cur); scroller.scrollTop = 0; scroller.scrollLeft = 0; RD.update();
    }
    E.goPage = function (n, o) {
      n = clamp(n, 1, N);
      if (comic) { showComic(n); return; }
      if (paged()) { cur = n; ensureNear(n); renderPaged((o && o.f) || 0); RD.update(); return; }
      ensureNear(n); var top = pageTop(n); scroller.scrollTo({ top: top, behavior: (o && o.instant) || RD.reduced() ? 'auto' : 'smooth' });
      if (o && o.instant) { scroller.scrollTop = top; RD.update(); }
    };
    E.goTo = function (pos, o) {
      if (!pos || pos.pg == null) return; var n = clamp(pos.pg, 1, N);
      if (comic) { showComic(n); return; }
      if (paged()) { cur = n; ensureNear(n); renderPaged(pos.f || 0); RD.update(); return; }
      ensureNear(n); scroller.scrollTop = pageTop(n) + (pos.f || 0) * pageH * z; RD.update();
    };
    E.next = function () {
      if (comic) { if (cur < N) showComic(cur + 1); return; }
      if (paged()) { var r = spreadRange(); if (r[1] < N) { cur = r[1] + 1; ensureNear(cur); renderPaged(0); RD.update(); } return; }
      E.goPage(state().page + 1, {});
    };
    E.prev = function () {
      if (comic) { if (cur > 1) showComic(cur - 1); return; }
      if (paged()) { var r = spreadRange(); if (r[0] > 1) { cur = r[0] - 1; ensureNear(cur); renderPaged(0); RD.update(); } return; }
      E.goPage(state().page - 1, {});
    };
    E.pageOfUnit = function (u) { return M.units[u] ? M.units[u].page : 1; };
    E.pageOfPos = function (pos) { return pos && pos.pg ? pos.pg : 1; };
    E.posOfAnchor = function (sg) { return { pg: M.units[sg.u].page, f: 0 }; };
    E.posOfRatio = function (r) { return { pg: clamp(Math.round(r * (N - 1)) + 1, 1, N), f: 0 }; };
    E.parsePos = function (s) { var n = parseInt(s, 10); return n ? { pg: clamp(n, 1, N), f: 0 } : null; };
    E.snippet = function (pos) { var us = pageUnits[pos.pg]; return us ? M.units[us[us.length > 1 ? 1 : 0]].text.slice(0, 60) : ''; };
    E.chapterStarts = function () { return M.chapters.map(function (c) { return { title: c.title, page: c.page }; }); };
    E.thumb = function (pg) { var ci = -1, i, us = pageUnits[pg]; for (i = 0; i < M.chapters.length; i++) if (M.chapters[i].page <= pg) ci = i; return { text: us && !comic ? M.units[us[us.length > 1 ? 1 : 0]].text.slice(0, 72) : null, chapter: ci >= 0 ? M.chapters[ci].title : '' }; };
    E.flash = function (h) {
      var a = RD.anchorOf(h), target;
      if (a && a.region) { ensureNear(a.region.page); target = shells[a.region.page] && shells[a.region.page].querySelector('.rd-region[data-hl="' + h.id + '"]'); if (target) { target.setAttribute('data-flash', '1'); setTimeout(function () { target.removeAttribute('data-flash'); }, 2200); } }
      else { var ms = view.querySelectorAll('mark[data-hl="' + h.id + '"]'); Array.prototype.forEach.call(ms, function (m) { m.setAttribute('data-flash', '1'); setTimeout(function () { m.removeAttribute('data-flash'); }, 2200); }); target = ms[0]; }
      if (target && !comic) { var sr = scroller.getBoundingClientRect(), tr = target.getBoundingClientRect(); scroller.scrollTop += tr.top - sr.top - sr.height * 0.35; RD.update(); }
    };
    E.unitEl = function (u) { return view.querySelector('[data-u="' + u + '"]'); };
    E.showFind = function (hits, curI) {
      if (!window.CSS || !CSS.highlights) return; var all = [], one = [];
      hits.forEach(function (h, i) { ensureNear(M.units[h.u].page); var e = E.unitEl(h.u), r = e ? RD.rangeFor(e, h.a, h.b) : null; if (r) { all.push(r); if (i === curI) one.push(r); } });
      CSS.highlights.set('rd-find', new Highlight(...all)); CSS.highlights.set('rd-find-cur', new Highlight(...one));
    };
    E.clearFind = function () { if (window.CSS && CSS.highlights) { CSS.highlights.delete('rd-find'); CSS.highlights.delete('rd-find-cur'); } };

    /* ---- region drawing (scanned page and comic panel) ---- */
    function onDraw(e) {
      if (!S.regionMode || e.button !== 0) return; var sh = e.target.closest && e.target.closest('.rd-fp'); if (!sh) return; e.preventDefault();
      if (E.regionKbd) E.regionKbd(false);
      var inn = sh.firstChild, r = inn.getBoundingClientRect(), n = +sh.getAttribute('data-page'), x0 = clamp((e.clientX - r.left) / r.width, 0, 1), y0 = clamp((e.clientY - r.top) / r.height, 0, 1);
      var box = el('div.rd-region.rd-draft', { style: { '--x': x0 * 100, '--y': y0 * 100, '--w': 0, '--h': 0 } }); inn.appendChild(box); drawing = true; S.dragging = true;
      function mv(ev) { var x1 = clamp((ev.clientX - r.left) / r.width, 0, 1), y1 = clamp((ev.clientY - r.top) / r.height, 0, 1); box.style.setProperty('--x', Math.min(x0, x1) * 100); box.style.setProperty('--y', Math.min(y0, y1) * 100); box.style.setProperty('--w', Math.abs(x1 - x0) * 100); box.style.setProperty('--h', Math.abs(y1 - y0) * 100); box._g = { page: n, x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }; }
      function up() { doc.removeEventListener('pointermove', mv); doc.removeEventListener('pointerup', up); drawing = false; S.dragging = false; var g = box._g; box.remove(); if (g && g.w > 0.02 && g.h > 0.02) RD.createRegion(g); }
      doc.addEventListener('pointermove', mv); doc.addEventListener('pointerup', up);
    }
    E.regionRect = function (id) { var m = view.querySelector('.rd-region[data-hl="' + id + '"]'); return m; };

    /* ---- region: keyboard path (WCAG 2.1.1). R -> a 25% frame in the middle of the page; arrows move it, Shift+arrows resize, Enter confirms, Esc cancels.
       The frame is kept normalized to the page (0-1); it does not leave the page, the minimum size is 4%. ---- */
    var kbd = null, KSTEP = 0.02, KMIN = 0.04;
    function kbdPaint() {
      var g = kbd.g; kbd.box.style.setProperty('--x', (g.x * 100).toFixed(2)); kbd.box.style.setProperty('--y', (g.y * 100).toFixed(2));
      kbd.box.style.setProperty('--w', (g.w * 100).toFixed(2)); kbd.box.style.setProperty('--h', (g.h * 100).toFixed(2));
    }
    E.regionKbdActive = function () { return !!kbd; };
    E.regionKbd = function (on) {
      if (kbd) { kbd.box.remove(); kbd = null; }
      if (!on) return false;
      var n = state().page, sh = fill(n); if (!sh) return false;
      var box = el('div.rd-region.rd-draft.rd-kbd', { role: 'group', 'aria-label': BS.t('rd.region.kbd.label', { page: n }) });
      sh.firstChild.appendChild(box); kbd = { n: n, g: { x: 0.375, y: 0.375, w: 0.25, h: 0.25 }, box: box }; kbdPaint(); return true;
    };
    E.regionKbdMove = function (key, resize) {
      if (!kbd) return; var g = kbd.g, dx = key === 'ArrowRight' ? KSTEP : key === 'ArrowLeft' ? -KSTEP : 0, dy = key === 'ArrowDown' ? KSTEP : key === 'ArrowUp' ? -KSTEP : 0;
      if (resize) { g.w = clamp(g.w + dx, KMIN, 1 - g.x); g.h = clamp(g.h + dy, KMIN, 1 - g.y); }
      else { g.x = clamp(g.x + dx, 0, 1 - g.w); g.y = clamp(g.y + dy, 0, 1 - g.h); }
      kbdPaint(); BS.announce(BS.t('rd.region.kbd.pos', { x: Math.round(g.x * 100), y: Math.round(g.y * 100), w: Math.round(g.w * 100), h: Math.round(g.h * 100) }));
    };
    E.regionKbdCommit = function () {
      if (!kbd) return false; var g = kbd.g, n = kbd.n; E.regionKbd(false); RD.createRegion({ page: n, x: g.x, y: g.y, w: g.w, h: g.h }); return true;
    };
    return E;
  } };
})();
