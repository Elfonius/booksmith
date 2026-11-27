/* views/notes-quotecard.js — Quote card (shown here as a preview of a later-phase feature): generates a PNG card from a highlight (canvas; downloadable).
   Smithy: an integer-pixel frame using the book's cover palette (data: BS.notesData.PALETTES); the frame is written into a buffer at 200x120 art pixels and enlarged by a whole multiple (x6).
   Minimal: a plain card (surface, thin line, accent strip). The text is vector; it does not overflow (shrinks until it fits, and if it still does not fit it is cut with "..."). Colors: in Minimal from --bs-* tokens (probe),
   in Smithy from the palette (pattern fill: ImageData -> createPattern; no string colors). Contrast is computed; if it is < 4.5 the text color is lightened/darkened.
   The cover image is not drawn on the canvas: an image from file:// taints the canvas and the PNG cannot be exported. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, NX = BS.nx, ND = BS.notesData;
  var AW = 200, AH = 120, SC = 6;           // art-pixel grid and whole-multiple scale: 1200x720

  /* ---- color helpers ---- */
  function lum(c) { var f = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function mix(a, b, k) { return [Math.round(a[0] + (b[0] - a[0]) * k), Math.round(a[1] + (b[1] - a[1]) * k), Math.round(a[2] + (b[2] - a[2]) * k)]; }
  var WHITE = [255, 255, 255], BLACK = [0, 0, 0];
  function parse(s) { var m = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(s); return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0]; }
  /* token -> [r,g,b] and string (browser computed value) */
  function tokenColor(name) { var p = el('span', { style: { color: 'var(' + name + ')', position: 'absolute', left: '0', top: '0' } }); doc.body.appendChild(p); var cs = getComputedStyle(p).color; p.remove(); return { css: cs, rgb: parse(cs) }; }
  function tokenStr(name) { return getComputedStyle(doc.documentElement).getPropertyValue(name).trim(); }
  /* Solid color without writing a color string: 1x1 ImageData -> pattern */
  function solid(ctx, c) { var cv = el('canvas'); cv.width = 1; cv.height = 1; var x = cv.getContext('2d'), d = x.createImageData(1, 1); d.data[0] = c[0]; d.data[1] = c[1]; d.data[2] = c[2]; d.data[3] = 255; x.putImageData(d, 0, 0); return ctx.createPattern(cv, 'repeat'); }
  function ensureContrast(fg, bg, min) { var c = fg, toward = lum(bg) < 0.4 ? WHITE : BLACK, k = 0; while (ratio(c, bg) < min && k < 20) { k++; c = mix(fg, toward, k / 20); } return c; }

  /* ---- pixel frame: buffer (art px) ---- */
  function frameBuffer(pal) {
    var buf = el('canvas'); buf.width = AW; buf.height = AH; var x = buf.getContext('2d'), img = x.createImageData(AW, AH), d = img.data;
    var outline = mix(pal.dark, BLACK, 0.35), main = mix(pal.main, pal.dark, 0.25), lo = mix(main, pal.dark, 0.45), hi = mix(main, pal.light, 0.45), stud = mix(pal.accent, pal.light, 0.25);
    var plate = mix(pal.dark, pal.main, 0.12), plateEdge = mix(pal.dark, pal.main, 0.3);
    function set(px, py, c) { if (px < 0 || py < 0 || px >= AW || py >= AH) return; var i = (py * AW + px) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; }
    var B = 7;                                                         // frame thickness (art pixels)
    for (var py = 0; py < AH; py++) for (var px = 0; px < AW; px++) {
      var e = Math.min(px, py, AW - 1 - px, AH - 1 - py), c;
      if (e === 0) c = outline;
      else if (e < B - 1) c = (px < AW / 2 && py < AH / 2 ? (e === 1 ? hi : main) : (px >= AW / 2 && py >= AH / 2 ? (e === 1 ? main : lo) : main));
      else if (e === B - 1) c = outline;
      else if (e === B) c = plateEdge;
      else c = plate;
      set(px, py, c);
    }
    for (px = B + 1; px < AW - B - 1; px++) { if ((px & 1) === 0) { set(px, B + 3, plateEdge); set(px, AH - B - 4, plateEdge); } }   // inner dashed line (stitching)
    [[2, 2], [AW - 6, 2], [2, AH - 6], [AW - 6, AH - 6]].forEach(function (p) {                                                     // corner rivets 4x4
      for (var yy = 0; yy < 4; yy++) for (var xx = 0; xx < 4; xx++) set(p[0] + xx, p[1] + yy, (xx === 0 || yy === 0) ? stud : (xx === 3 || yy === 3 ? outline : stud));
      set(p[0] + 1, p[1] + 1, pal.light);
    });
    x.putImageData(img, 0, 0); return { buf: buf, plate: plate };
  }

  /* ---- text fitting ---- */
  function wrap(ctx, text, maxW) {
    var words = text.split(/\s+/), lines = [], cur = '';
    words.forEach(function (w) { var test = cur ? cur + ' ' + w : w; if (ctx.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; } else cur = test; });
    if (cur) lines.push(cur); return lines;
  }
  function fitText(ctx, text, fontFn, maxW, maxH, sizes, lh) {
    for (var i = 0; i < sizes.length; i++) { ctx.font = fontFn(sizes[i]); var lines = wrap(ctx, text, maxW); if (lines.length * sizes[i] * lh <= maxH) return { size: sizes[i], lines: lines }; }
    var s = sizes[sizes.length - 1]; ctx.font = fontFn(s); var all = wrap(ctx, text, maxW), fit = Math.max(1, Math.floor(maxH / (s * lh))), out = all.slice(0, fit);
    var last = out[out.length - 1]; while (last.length > 1 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
    out[out.length - 1] = last.replace(/\s+$/, '') + '…'; return { size: s, lines: out };
  }

  /* ---- drawing ---- */
  function draw(canvas, a, opt) {
    var ctx = canvas.getContext('2d'), W = AW * SC, H = AH * SC, b = NX.book(a.book), smithy = BS.isSmithy();
    canvas.width = W; canvas.height = H; ctx.clearRect(0, 0, W, H);
    var reading = tokenStr('--bs-font-reading'), ui_ = tokenStr('--bs-font-ui'), display = tokenStr('--bs-font-display'), body = a.quote || a.note, label = NX.meanLabel(a.color);
    var ink = tokenColor('--bs-hl-ink').rgb, solidC = tokenColor('--bs-hl-' + a.color + '-solid').rgb, textRgb, subRgb, bg;
    var fontR = function (s) { return 'italic ' + s + 'px ' + reading; }, fontU = function (s, w) { return (w || '') + ' ' + s + 'px ' + ui_; };
    var pad, top, boxW, boxH, accentRgb;
    if (smithy) {
      var pal = ND.paletteOf(b), fb = frameBuffer(pal); bg = fb.plate;
      ctx.imageSmoothingEnabled = false; ctx.drawImage(fb.buf, 0, 0, W, H);
      textRgb = ensureContrast(mix(pal.light, WHITE, 0.55), bg, 7); subRgb = ensureContrast(mix(pal.light, bg, 0.2), bg, 4.5); accentRgb = solidC;
      pad = 18 * SC; top = 20 * SC; boxW = W - 2 * pad; boxH = H - 2 * top - (opt.source ? 24 * SC : 6 * SC);
    } else {
      var sf = tokenColor('--bs-color-surface-raised'), tx = tokenColor('--bs-color-text'), t2 = tokenColor('--bs-color-text-secondary'), bd = tokenColor('--bs-color-border-strong'), rad = parseFloat(tokenStr('--bs-radius-lg')) * SC / 2 || 36;
      bg = sf.rgb; textRgb = tx.rgb; subRgb = t2.rgb; accentRgb = solidC;
      ctx.fillStyle = sf.css; ctx.strokeStyle = bd.css; ctx.lineWidth = 3 * SC / 2;
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(6, 6, W - 12, H - 12, rad); ctx.fill(); ctx.stroke(); } else { ctx.fillRect(6, 6, W - 12, H - 12); ctx.strokeRect(6, 6, W - 12, H - 12); }
      pad = 22 * SC; top = 20 * SC; boxW = W - 2 * pad - 6 * SC; boxH = H - 2 * top - (opt.source ? 22 * SC : 6 * SC);
    }
    var tc = smithy ? solid(ctx, textRgb) : tokenColor('--bs-color-text').css, sc = smithy ? solid(ctx, subRgb) : tokenColor('--bs-color-text-secondary').css, x0 = pad + (smithy ? 0 : 6 * SC);
    /* meaning badge: solid color + label (color alone carries no meaning) */
    ctx.font = fontU(5.2 * SC, '600'); var lw = ctx.measureText(label).width, bh = 9.5 * SC, by = top - 9 * SC + (smithy ? 2 * SC : 0);
    if (opt.meaning) {
      ctx.fillStyle = solid(ctx, solidC); ctx.fillRect(x0, by - 1.5 * SC, lw + 10 * SC, bh); ctx.fillStyle = solid(ctx, ink); ctx.textBaseline = 'middle'; ctx.fillText(label, x0 + 5 * SC, by - 1.5 * SC + bh / 2 + 1);
    }
    /* quote */
    ctx.textBaseline = 'alphabetic';
    var qTop = top + (opt.meaning ? 6 * SC : 0), avail = boxH - (opt.meaning ? 6 * SC : 0);
    var fit = fitText(ctx, '“' + body + '”', fontR, boxW, avail, [12 * SC, 10.5 * SC, 9.5 * SC, 8.5 * SC, 7.5 * SC, 6.5 * SC, 5.8 * SC, 5.2 * SC], 1.32);
    ctx.font = fontR(fit.size); ctx.fillStyle = tc; var y = qTop + fit.size;
    fit.lines.forEach(function (ln) { ctx.fillText(ln, x0, y); y += fit.size * 1.32; });
    if (!smithy) { ctx.fillStyle = solid(ctx, accentRgb); ctx.fillRect(pad - 2 * SC, top - 4 * SC, 2.5 * SC, H - 2 * top + 8 * SC); }
    /* source (optional: book title and author) */
    if (opt.source) {
      var src = b.author + ' — ' + b.title + (a.page ? ', ' + t('nt.page', { page: String(a.page) }) : '');
      ctx.fillStyle = sc; ctx.font = fontU(5.8 * SC, '500'); var s = src; while (s.length > 4 && ctx.measureText(s).width > boxW) s = s.slice(0, -2) + '…';
      ctx.fillText(s, x0, H - top - 1 * SC);
    }
    return { size: fit.size, lines: fit.lines.length, textRgb: textRgb, bgRgb: smithy ? null : bg, ratio: smithy ? ratio(textRgb, mix(ND.paletteOf(b).dark, ND.paletteOf(b).main, 0.12)) : ratio(textRgb, bg) };
  }

  NX.openQuoteCard = function (a) {
    var opt = { source: true, meaning: true }, canvas = el('canvas.nx-qc-cv', { role: 'img', 'aria-label': t('qc.alt') }), info = el('p.nx-qc-i'), live = el('div.nx-summary', { role: 'status', 'aria-live': 'polite' });
    function render() {
      var fs = 20, f = 'italic ' + fs + 'px ' + tokenStr('--bs-font-reading');
      var go = function () { var r = draw(canvas, a, opt); info.textContent = t('qc.info', { w: AW * SC, h: AH * SC, ratio: r.ratio.toFixed(1) }); canvas.setAttribute('data-ratio', r.ratio.toFixed(2)); canvas.setAttribute('data-size', String(Math.round(r.size))); };
      if (doc.fonts && doc.fonts.load) Promise.all([doc.fonts.load(f), doc.fonts.load('600 ' + fs + 'px ' + tokenStr('--bs-font-ui'))]).then(go, go); else go();
    }
    function toggle(key, label) {
      var cb = el('input', { type: 'checkbox', checked: opt[key] ? '' : null }); cb.addEventListener('change', function () { opt[key] = cb.checked; render(); });
      return el('label.nx-check2', cb, el('span', label));
    }
    function download() {
      canvas.toBlob(function (blob) {
        if (!blob) { live.textContent = t('qc.err'); return; }
        var url = URL.createObjectURL(blob), name = 'booksmith-quote-' + a.id + '.png', link = el('a', { href: url, download: name, hidden: '' });
        doc.body.appendChild(link); link.click(); link.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
        live.textContent = t('qc.done', { name: name, size: BS.fmt.num(Math.round(blob.size / 1024)) });
      }, 'image/png');
    }
    var body = el('div.nx-qc', el('p.nx-lead', t('qc.lead')), el('div.nx-qc-pre', canvas), info,
      el('div.nx-qc-opts', toggle('source', t('qc.opt.source')), toggle('meaning', t('qc.opt.meaning'))), live,
      el('div.nx-exp-a', el('p.nx-nonet2', NX.icon('check'), el('span', t('nx.nonet'))), el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: download }, NX.icon('download'), t('qc.download'))));
    var d = ui.dialog({ title: t('qc.title'), body: body, actions: [{ label: t('ui.close') }] });
    d.classList.add('nx-dialog'); render(); return d;
  };
  BS.nx.drawQuoteCard = draw;     // test hook (tools/test-notes.mjs)
})();
