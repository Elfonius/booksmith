/* views/reader-extras.js — Reader: relaxing features (a working demonstration in the prototype).
   (a) Ambience: SYNTHESIS with Web Audio (no downloads): brown noise + random crackle pulses (hearth), band-pass pink noise (rain),
       a low room tone + a sparse tick (quiet workshop). OFF by default; starts only when the user clicks; volume slider.
   (b) Focus session: pick a duration (15/25/45 min or open-ended) -> ambience + focus mode (line ruler: the surroundings dim); when the time is up nothing is cut off, a calm summary.
   (c) Gentle warming in the Lantern theme (a very slight warm tone over time; can be turned off in settings).  Reading speed is learned from the session (minute estimate). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, RD = BS.rd, doc = document, clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  function S() { return RD.S; }

  /* ---------------------------------------------------------------- sound synthesis */
  var AC = null, A = { kind: 'off', master: null, srcs: [], timers: [], lfo: null };
  RD.audio = A;
  function acx() { var C = window.AudioContext || window.webkitAudioContext; if (!C) return null; if (!AC) { AC = new C(); AC.addEventListener('statechange', function () { syncBtn(); }); } if (AC.state === 'suspended') AC.resume(); return AC; }
  function noiseBuffer(ac, type) {
    var len = ac.sampleRate * 3, buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0), i, last = 0, b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (i = 0; i < len; i++) {
      var w = Math.random() * 2 - 1;
      if (type === 'brown') { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
      else if (type === 'pink') { b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898; d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926; }
      else d[i] = w;
    }
    return buf;
  }
  function loopSrc(ac, type, dest, filters) {
    var src = ac.createBufferSource(), node = src; src.buffer = noiseBuffer(ac, type); src.loop = true;
    filters.forEach(function (f) { node.connect(f); node = f; }); node.connect(dest); src.start(); A.srcs.push(src); return src;
  }
  function filt(ac, type, freq, q) { var f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; if (q) f.Q.value = q; return f; }
  function crackle(ac, dest, big) {
    var len = Math.floor(ac.sampleRate * (big ? 0.03 : 0.012)), buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0), i;
    for (i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    var s = ac.createBufferSource(), g = ac.createGain(), f = filt(ac, 'bandpass', 1400 + Math.random() * 3200, 1.1);
    s.buffer = buf; g.gain.value = (big ? 0.5 : 0.12) + Math.random() * (big ? 0.3 : 0.25); s.connect(f); f.connect(g); g.connect(dest); s.start();
  }
  function schedule(fn, min, max) { var id = setTimeout(function () { A.timers = A.timers.filter(function (x) { return x !== id; }); if (A.kind !== 'off') fn(); }, min + Math.random() * (max - min)); A.timers.push(id); }
  A.start = function (kind) {
    A.stop(true); var ac = acx(); if (!ac || kind === 'off') { A.kind = 'off'; return false; }
    A.kind = kind; var vol = S() ? S().ST.ambVol : 0.35, m = ac.createGain(); m.gain.value = 0; m.connect(ac.destination); A.master = m;
    m.gain.setTargetAtTime(vol, ac.currentTime, 0.6);
    if (kind === 'hearth') {
      var g = ac.createGain(); g.gain.value = 0.9; g.connect(m); loopSrc(ac, 'brown', g, [filt(ac, 'lowpass', 420)]);
      (function tick() { crackle(ac, m, Math.random() < 0.12); schedule(tick, 40, 420); })();
    } else if (kind === 'rain') {
      var g1 = ac.createGain(); g1.gain.value = 0.55; g1.connect(m); loopSrc(ac, 'pink', g1, [filt(ac, 'highpass', 500), filt(ac, 'lowpass', 6500)]);
      var g2 = ac.createGain(); g2.gain.value = 0.22; g2.connect(m); loopSrc(ac, 'white', g2, [filt(ac, 'bandpass', 2800, 0.7)]);
      var lfo = ac.createOscillator(), lg = ac.createGain(); lfo.frequency.value = 0.11; lg.gain.value = 0.12; lfo.connect(lg); lg.connect(g1.gain); lfo.start(); A.lfo = lfo;
    } else {
      var g3 = ac.createGain(); g3.gain.value = 0.7; g3.connect(m); loopSrc(ac, 'brown', g3, [filt(ac, 'lowpass', 170)]);
      (function tk() { var o = ac.createOscillator(), og = ac.createGain(); o.type = 'sine'; o.frequency.value = 700 + Math.random() * 500; og.gain.value = 0; o.connect(og); og.connect(m); og.gain.setValueAtTime(0, ac.currentTime); og.gain.linearRampToValueAtTime(0.05, ac.currentTime + 0.01); og.gain.exponentialRampToValueAtTime(0.0008, ac.currentTime + 0.35); o.start(); o.stop(ac.currentTime + 0.4); schedule(tk, 6000, 16000); })();
    }
    syncBtn(); return true;
  };
  A.stop = function (quiet) {
    A.timers.forEach(clearTimeout); A.timers = [];
    if (AC && A.master) { var m = A.master, srcs = A.srcs, lfo = A.lfo; try { m.gain.setTargetAtTime(0, AC.currentTime, 0.1); } catch (e) { /* node off */ } setTimeout(function () { srcs.forEach(function (s) { try { s.stop(); } catch (e) { /* stopped */ } }); try { if (lfo) lfo.stop(); m.disconnect(); } catch (e) { /* off */ } }, 400); }
    A.master = null; A.srcs = []; A.lfo = null; A.kind = 'off'; if (!quiet) syncBtn();
  };
  A.setVol = function (v) { var s = S(); if (s) { s.ST.ambVol = v; RD.saveSettings(); } if (AC && A.master) A.master.gain.setTargetAtTime(v, AC.currentTime, 0.1); };
  /* Chip visible in a suspended context (same name as the product contract).
     The context can suspend itself (autoplay policy, sleep):
     `acx()` listens for the state change, and the chip is visible only in that state. */
  function ensureChip() {
    var s = S();
    if (!s || !s.stage) return null;
    if (!s.ambChip) {
      s.ambChip = el('button.rd-amb-chip', { type: 'button', 'data-bs-amb-chip': '', 'aria-live': 'polite', hidden: true }, t('rd.amb.suspended'));
      s.ambChip.addEventListener('click', function () {
        var ac = AC;
        if (ac && ac.state === 'suspended') { ac.resume(); syncBtn(); }
      });
      s.stage.appendChild(s.ambChip);
    }
    return s.ambChip;
  }
  /* Ambient sound and Focus session are in the "More" menu: while on, a small ember dot (data-has) appears on the button. */
  function syncMore() {
    var s = S(); if (!s || !s.btn || !s.btn.more) return;
    if (A.kind !== 'off' || s.sess) s.btn.more.setAttribute('data-has', '1'); else s.btn.more.removeAttribute('data-has');
  }
  function syncBtn() {
    var s = S(); if (!s || !s.btn) return;
    syncMore();
    var chip = ensureChip();
    if (chip) chip.hidden = !(A.kind !== 'off' && AC && AC.state === 'suspended');
  }
  RD.audioState = function () { return { kind: A.kind, ctx: AC ? AC.state : 'none', sources: A.srcs.length, vol: S() ? S().ST.ambVol : null }; };

  RD.ambPopover = function (btn) {
    var s = S(), box = el('div.rd-amb'), list = el('div.rd-opts', { role: 'radiogroup', 'aria-label': t('rd.amb') });
    function build() {
      list.textContent = '';
      ['off', 'hearth', 'rain', 'workshop'].forEach(function (k) {
        var b = el('button.ns-opt', { type: 'button', role: 'radio', 'aria-checked': String(A.kind === k), 'data-k': k }, el('span.ns-opt-mark', { 'aria-hidden': 'true' }), el('span', t('rd.amb.' + k)));
        b.addEventListener('click', function () { if (k === 'off') A.stop(); else { s.ST.ambPref = k; RD.saveSettings(); A.start(k); BS.announce(t('rd.amb.on', { name: t('rd.amb.' + k) })); } build(); var n = list.querySelector('[data-k="' + k + '"]'); if (n) n.focus(); });
        list.appendChild(b);
      });
    }
    build();
    var vol = el('input.rd-range', { type: 'range', min: '0', max: '1', step: '0.05', value: String(s.ST.ambVol), 'aria-label': t('rd.amb.vol') }); vol.addEventListener('input', function () { A.setVol(+vol.value); });
    box.append(el('h3.rd-ph', t('rd.amb')), list, el('div.rd-field', el('h3.rd-ph', t('rd.amb.vol')), vol), el('p.rd-hint', t('rd.amb.note')));
    ui.popover({ anchor: btn, content: box, placement: 'bottom-end', label: t('rd.amb') });
  };

  /* ---------------------------------------------------------------- focus session */
  function fmtClock(ms) { var s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60); return m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }
  RD.focusPopover = function (btn) {
    var s = S(), box = el('div.rd-focus'), dur = s.focusDur || 25, amb = s.ST.ambPref || 'hearth', useAmb = s.focusAmb != null ? s.focusAmb : true;
    if (s.sess) {
      box.append(el('h3.rd-ph', t('rd.focus.active')), el('p.rd-hint', s.sess.endAt ? t('rd.focus.left', { time: fmtClock(s.sess.endAt - Date.now()) }) : t('rd.focus.notimer')),
        el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: function () { RD.endSession(true); } }, t('rd.focus.end')));
    } else {
      var drow = el('div.rd-seg', { role: 'radiogroup', 'aria-label': t('rd.focus.dur') });
      [15, 25, 45, 0].forEach(function (m) {
        var b = el('button.ns-chip', { type: 'button', role: 'radio', 'aria-checked': String(dur === m), 'aria-pressed': null, 'data-k': 'd' + m }, m ? t('rd.focus.min', { min: m }) : t('rd.focus.none'));
        b.addEventListener('click', function () { s.focusDur = m; dur = m; Array.prototype.forEach.call(drow.children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); }); }); drow.appendChild(b);
      });
      var ambSel = el('div.rd-opts', { role: 'radiogroup', 'aria-label': t('rd.focus.amb') });
      ['off', 'hearth', 'rain', 'workshop'].forEach(function (k) {
        var cur = useAmb ? amb : 'off', b = el('button.ns-opt', { type: 'button', role: 'radio', 'aria-checked': String(cur === k), 'data-k': 'a' + k }, el('span.ns-opt-mark', { 'aria-hidden': 'true' }), el('span', t('rd.amb.' + k)));
        b.addEventListener('click', function () { if (k === 'off') useAmb = false; else { useAmb = true; amb = k; } s.focusAmb = useAmb; Array.prototype.forEach.call(ambSel.children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); }); }); ambSel.appendChild(b);
      });
      box.append(el('h3.rd-ph', t('rd.focus')), el('p.rd-hint', t('rd.focus.hint')), el('h3.rd-ph', t('rd.focus.dur')), drow, el('h3.rd-ph', t('rd.focus.amb')), ambSel,
        el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: function () { var pop = doc.querySelector('.ns-pop'); BS.closeAllPopovers(); RD.startSession(dur, useAmb ? amb : 'off'); } }, t('rd.focus.start')));
    }
    ui.popover({ anchor: btn, content: box, placement: 'bottom-end', label: t('rd.focus') });
  };
  function ensureRuler() {
    var s = S(); if (s.ruler) return;
    s.veilT = el('div.rd-veil.rd-veil-t', { 'aria-hidden': 'true' }); s.veilB = el('div.rd-veil.rd-veil-b', { 'aria-hidden': 'true' }); s.ruler = el('div.rd-ruler', { 'aria-hidden': 'true' });
    s.sheet.append(s.veilT, s.veilB, s.ruler);
    s.rulerMoveH = function (e) { if (s.focusOn) placeRuler(e.clientY); }; s.view.addEventListener('pointermove', s.rulerMoveH);
  }
  function placeRuler(y) {
    var s = S(); if (!s || !s.ruler) return; var sr = s.sheet.getBoundingClientRect(), vr = s.view.getBoundingClientRect(), x = vr.left + vr.width / 2, cr = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null, top, bot;
    if (cr && cr.startContainer.nodeType === 3 && s.view.contains(cr.startContainer)) {
      var r = doc.createRange(), n = cr.startContainer, o = Math.min(cr.startOffset, Math.max(0, n.nodeValue.length - 1)); r.setStart(n, o); r.setEnd(n, Math.min(n.nodeValue.length, o + 1)); var rc = r.getClientRects()[0];
      if (rc) { var lh = parseFloat(getComputedStyle(n.parentElement).lineHeight) || rc.height * 1.3, mid = rc.top + rc.height / 2; top = mid - lh / 2; bot = mid + lh / 2; }
    }
    if (top == null) { top = y - 14; bot = y + 14; }
    s.rulerY = (top + bot) / 2; s.rulerH = bot - top;
    s.ruler.style.top = (top - sr.top) + 'px'; s.ruler.style.height = (bot - top) + 'px'; s.veilT.style.height = Math.max(0, top - sr.top) + 'px'; s.veilB.style.top = (bot - sr.top) + 'px';
  }
  RD.rulerRefresh = function () { var s = S(); if (s && s.focusOn && s.rulerY != null) placeRuler(s.rulerY); };
  RD.rulerMove = function (dir) {
    var s = S(); if (!s.focusOn) return; var vr = s.view.getBoundingClientRect(), y = s.rulerY + dir * (s.rulerH || 28);
    if (y > vr.bottom - 12) { s.eng.next(); setTimeout(function () { placeRuler(vr.top + 24); }, 220); return; }
    if (y < vr.top + 6) { s.eng.prev(); setTimeout(function () { placeRuler(vr.bottom - 30); }, 220); return; }
    placeRuler(y);
  };
  function setFocusMode(on) {
    var s = S(); s.focusOn = on; s.root.setAttribute('data-focus', on ? '1' : '0'); syncMore();
    if (on) { ensureRuler(); RD.closePanel(); s.root.setAttribute('data-quiet', '1'); var vr = s.view.getBoundingClientRect(); setTimeout(function () { placeRuler(vr.top + vr.height * 0.3); }, 30); }
    else if (s.ruler) { s.view.removeEventListener('pointermove', s.rulerMoveH); s.ruler.remove(); s.veilT.remove(); s.veilB.remove(); s.ruler = s.veilT = s.veilB = null; }
  }
  RD.startSession = function (min, ambKind) {
    var s = S(); RD.hideSummary();
    s.sess = { start: Date.now(), endAt: min ? Date.now() + min * 60000 : null, min: min, pages: {}, notes: 0, startPage: s.eng.state().page }; s.sess.pages[s.sess.startPage] = 1;
    setFocusMode(true); if (ambKind && ambKind !== 'off') A.start(ambKind);
    s.focusClock.hidden = false; clearInterval(s.clockT); s.clockT = setInterval(RD.clockTick, 1000); RD.clockTick();
    BS.announce(t('rd.focus.started', { min: min || 0 }));
  };
  RD.clockTick = function () {
    var s = S(); if (!s || !s.sess) return; var left = s.sess.endAt ? s.sess.endAt - Date.now() : null;
    s.focusClock.textContent = left == null ? fmtClock(Date.now() - s.sess.start) : fmtClock(left);
    if (left != null && left <= 0 && !s.sess.done) { s.sess.done = true; RD.endSession(false); }
  };
  RD.endSession = function (manual) {
    var s = S(); if (!s || !s.sess) return; var se = s.sess, mins = Math.max(1, Math.round((Date.now() - se.start) / 60000)), pg = Object.keys(se.pages).length;
    clearInterval(s.clockT); s.focusClock.hidden = true; s.sess = null; syncMore();
    if (manual) setFocusMode(false);
    showSummary({ pages: pg, notes: se.notes, min: se.min && !manual ? se.min : mins }, !manual);
  };
  function sumLine(o) { return t('rd.sum.line', { pages: t('rd.sum.pages', { count: o.pages }), notes: t('rd.sum.notes', { count: o.notes }), min: t('rd.sum.min', { count: o.min }) }); }
  function showSummary(o, keepFocus) {
    var s = S(); RD.hideSummary();
    s.summary = el('div.rd-summary.ns-panel', { role: 'status' }, el('h3.rd-sum-h', t('rd.sum.title')),
      el('p.rd-sum-l', sumLine(o)),
      el('div.rd-sum-a', keepFocus ? el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { RD.hideSummary(); s.view.focus({ preventScroll: true }); } }, t('rd.sum.keep')) : null,
        el('button.ns-btn.ns-btn-primary', { type: 'button', onclick: function () { RD.hideSummary(); if (s.focusOn) setFocusMode(false); s.view.focus({ preventScroll: true }); } }, t('rd.sum.done'))));
    s.stage.appendChild(s.summary); RD.wake('edge'); BS.announce(sumLine(o));
  }
  RD.hideSummary = function () { var s = S(); if (s && s.summary) { s.summary.remove(); s.summary = null; } };
  RD.sessionNote = function () { var s = S(); if (s && s.sess) s.sess.notes++; };
  var lastPg = 0, lastT = 0;
  RD.sessionTick = function (st) {
    var s = S(); if (s.sess) s.sess.pages[st.page] = 1;
    var now = Date.now();
    if (lastPg && st.page === lastPg + 1 && lastT) {
      var sec = (now - lastT) / 1000; if (sec >= 4 && sec <= 240) { var wpp = s.M.kind === 'reflow' ? s.M.words / Math.max(1, st.pages) : 280, sample = clamp(wpp / (sec / 60), 80, 600); s.wpm = Math.round(s.wpm * 0.7 + sample * 0.3); RD.jset('rd.wpm', s.wpm); }
    }
    if (st.page !== lastPg) { lastPg = st.page; lastT = now; }
    if (s.focusOn) RD.rulerRefresh();
  };

  /* ---------------------------------------------------------------- Lantern gentle warming: a very slight warm tone over the session duration (<= 7%) */
  function warmTick() { var s = S(); if (!s) return; var mins = (Date.now() - s.t0) / 60000, v = s.warmForce ? 1 : clamp(0.25 + mins / 30, 0, 1); s.root.style.setProperty('--rd-warm', v.toFixed(3)); }
  RD.extrasInit = function () { var s = S(); s.t0 = Date.now(); warmTick(); s.warmT = setInterval(warmTick, 20000); syncBtn(); };
  RD.extrasStop = function () { var s = S(); A.stop(true); if (s) { clearInterval(s.clockT); clearInterval(s.warmT); } };
  var baseWire = RD.wire; RD.wire = function () { baseWire && baseWire(); RD.extrasInit(); };
})();
