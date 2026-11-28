/* views/ambient.js — winter-night scene + ambient sound. Product counterparts: src/shell/WinterScene.tsx, AmbientSound.tsx,
   src/audio/appAmbience.ts. SILENT by default; sound starts only on a user gesture; the setting lives in localStorage (product: settings table);
   if it was on in the previous session it resumes on the first click ("ready"); not shown and not played in the Minimal theme. Snow: canvas 2D, art-pixel resolution,
   12 frames/s; stops while the tab is hidden / with reduced motion / with animations off. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, doc = document;
  var KEY = { on: 'bs.ambience.enabled', vol: 'bs.ambience.volume', hearth: 'bs.ambience.hearth', piano: 'bs.ambience.piano' };
  var ASIDE_ART_W = 196, SCENE_W = 384, SCENE_H = 256, FPS = 12;
  var WIN = { x: 304, y: 62, w: 69, h: 77 };
  var PANES = [[0, 8, 27, 34], [34, 5, 68, 34], [0, 43, 27, 72], [34, 43, 68, 72]];

  /* Keys that do not count as a user activation (product: appAmbience.ts MODIFIER_KEYS). */
  var NO_ACTIVATION = { Shift: 1, Control: 1, Alt: 1, Meta: 1, AltGraph: 1, CapsLock: 1, Escape: 1 };

  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } return null; }

  /* ---------------------------------------------------------------- state */
  var storedVol = parseFloat(ls(KEY.vol));
  var A = {
    wanted: ls(KEY.on) === '1', vol: isNaN(storedVol) ? 0.25 : Math.min(1, Math.max(0, storedVol)),
    hearth: ls(KEY.hearth) !== '0', piano: ls(KEY.piano) !== '0',
    armed: false, ctx: null, master: null, nodes: [], status: 'off', listening: false
  };
  A.armed = A.wanted;
  function active() { return true; }   /* sound is available in every theme (in Minimal from the Workshop screen and Settings); the sidebar slab only in Smithy */
  function status() { if (!active()) return 'off'; if (A.armed) return 'ready'; return A.status; }
  function kind() { if (A.hearth && A.piano) return 'winter-piano'; if (A.hearth) return 'winter'; if (A.piano) return 'piano'; return null; }
  function hasStem() { return A.hearth || A.piano; }

  /* ---------------------------------------------------------------- sound: muffled wind (brown noise + slowly swept band-pass) */
  function brown(ctx, seconds) {
    var n = Math.round(ctx.sampleRate * seconds), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0), last = 0;
    for (var i = 0; i < n; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 6; }
    return b;
  }
  function startSound() {
    if (!hasStem()) { stopSound(); return; }
    var C = window.AudioContext || window.webkitAudioContext;
    if (!C) { A.status = 'off'; return; }
    if (!A.ctx) { A.ctx = new C({ latencyHint: 'playback' }); A.master = A.ctx.createGain(); A.master.connect(A.ctx.destination); }
    A.master.gain.value = A.vol * 0.5;
    A.status = 'starting'; render();
    var res = A.ctx.resume();
    var src = A.ctx.createBufferSource(); src.buffer = brown(A.ctx, 12); src.loop = true;
    var band = A.ctx.createBiquadFilter(); band.type = 'bandpass'; band.frequency.value = 320; band.Q.value = 0.55;
    var lfo = A.ctx.createOscillator(); lfo.frequency.value = 0.07;
    var depth = A.ctx.createGain(); depth.gain.value = 140; lfo.connect(depth); depth.connect(band.frequency);
    var fade = A.ctx.createGain(); fade.gain.setValueAtTime(0, A.ctx.currentTime); fade.gain.linearRampToValueAtTime(1, A.ctx.currentTime + 0.6);
    src.connect(band); band.connect(fade); fade.connect(A.master); src.start(); lfo.start();
    A.nodes = [src, lfo, fade];
    Promise.resolve(res).then(function () { A.status = A.ctx.state === 'running' ? 'on' : 'paused'; render(); }, function () { A.status = 'off'; render(); });
  }
  function stopSound() {
    A.nodes.forEach(function (n) { try { if (n.stop) n.stop(); n.disconnect(); } catch (e) { /* already stopped */ } });
    A.nodes = []; A.status = 'off';
  }
  function gesture(e) {
    if (!A.armed || !active()) return;
    if (e.target && e.target.closest && e.target.closest('[data-bs-ambient-control]')) return;
    if (e.type === 'keydown' && NO_ACTIVATION[e.key]) return;
    A.armed = false; unlisten(); startSound();
  }
  function listen() { if (A.listening) return; A.listening = true; doc.addEventListener('pointerdown', gesture, true); doc.addEventListener('keydown', gesture, true); }
  function unlisten() { A.listening = false; doc.removeEventListener('pointerdown', gesture, true); doc.removeEventListener('keydown', gesture, true); }
  function toggle() {
    if (!active()) return;
    if (A.armed) { A.armed = false; unlisten(); startSound(); return; }
    if (A.status === 'paused') { if (A.ctx) A.ctx.resume().then(function () { A.status = 'on'; render(); }); return; }
    if (A.status === 'on' || A.status === 'starting') { A.wanted = false; ls(KEY.on, '0'); stopSound(); } else if (hasStem()) { A.wanted = true; ls(KEY.on, '1'); startSound(); }
    render();
  }
  function setStem(which, on) {
    A[which] = on;
    ls(KEY[which], on ? '1' : '0');
    if (!hasStem()) { A.wanted = false; ls(KEY.on, '0'); stopSound(); }
    else if (A.status === 'on' || A.status === 'starting') { stopSound(); startSound(); }
    render();
  }
  function setVol(v) { A.vol = Math.min(1, Math.max(0, v)); ls(KEY.vol, String(A.vol)); if (A.master) A.master.gain.value = A.vol * 0.5; }
  function sync() {
    if (!active()) { A.armed = false; unlisten(); if (A.status !== 'off') stopSound(); } else if (A.wanted && A.status === 'off' && !A.armed) { A.armed = true; listen(); }
    render();
  }
  if (A.armed) listen();

  /* ---------------------------------------------------------------- scene unit: source pixel = whole device pixel */
  function unit() {
    var dpr = window.devicePixelRatio || 1, device = Math.max(1, Math.round(2 * dpr)), k = Math.max(1, Math.floor(ASIDE_ART_W * device / SCENE_W));
    return (k / dpr) + 'px';
  }

  /* ---------------------------------------------------------------- snow */
  function snow(canvas) {
    var ctx = canvas.getContext('2d'), flakes = [], time = 0, timer = null, seed = 7;
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    function spawn(scatter) { var near = rnd() < 0.3; return { x: rnd() * WIN.w, y: scatter ? rnd() * WIN.h : -2 - rnd() * 6, vy: near ? 13 + rnd() * 6 : 7 + rnd() * 4, sway: 0.6 + rnd() * 1.4, ph: rnd() * 6.283, size: near ? 2 : 1 }; }
    for (var i = 0; i < 52; i++) flakes.push(spawn(true));
    function inPane(x, y) { for (var p = 0; p < PANES.length; p++) { var q = PANES[p]; if (x >= q[0] && x <= q[2] && y >= q[1] && y <= q[3]) return true; } return false; }
    function draw() {
      ctx.clearRect(0, 0, WIN.w, WIN.h); ctx.fillStyle = getComputedStyle(canvas).color;
      flakes.forEach(function (f) {
        var x = Math.floor((((f.x + Math.sin(time * 1.3 + f.ph) * f.sway) % WIN.w) + WIN.w) % WIN.w), y = Math.floor(f.y);
        ctx.globalAlpha = f.size === 2 ? 1 : 0.62;
        for (var dy = 0; dy < f.size; dy++) for (var dx = 0; dx < f.size; dx++) if (inPane(x + dx, y + dy)) ctx.fillRect(x + dx, y + dy, 1, 1);
      });
      ctx.globalAlpha = 1;
    }
    var last = performance.now();
    function tick() { var now = performance.now(), dt = Math.min(0.25, (now - last) / 1000); last = now; time += dt; flakes.forEach(function (f, i) { f.y += f.vy * dt; if (f.y > WIN.h + 2) flakes[i] = spawn(false); }); draw(); }
    var reduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    function run() {
      var go = doc.documentElement.getAttribute('data-animations') !== 'off' && !(reduce && reduce.matches) && !doc.hidden && canvas.isConnected;
      if (go && !timer) { last = performance.now(); timer = setInterval(tick, Math.round(1000 / FPS)); } else if (!go && timer) { clearInterval(timer); timer = null; draw(); }
    }
    draw(); run();
    doc.addEventListener('visibilitychange', run);
    var watch = new MutationObserver(run); watch.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-animations'] });
    if (reduce && reduce.addEventListener) reduce.addEventListener('change', run);
  }

  /* ---------------------------------------------------------------- UI parts */
  function statusText() {
    var s = status();
    if (s !== 'on') return t('ambient.status.' + s);
    var k = kind();
    return t('ambient.status.on', { kind: t('ambient.kind.' + (k || 'winter')) });
  }
  function isOn() { var s = status(); return s === 'on' || s === 'starting' || s === 'paused'; }
  function playLabel() { var s = status(); return isOn() ? t('ambient.pause') : s === 'ready' ? t('ambient.resume') : t('ambient.play'); }
  function glyphLabel() { return isOn() ? t('ambient.glyph.pause') : t('ambient.glyph.play'); }
  var bars = [];
  function render() {
    bars = bars.filter(function (b) { return b.isConnected; });
    bars.forEach(paintBar);
  }
  function paintBar(b) {
    var on = isOn(), s = status();
    b.setAttribute('data-status', s);
    b.setAttribute('data-hearth', A.hearth ? 'on' : 'off');
    b.setAttribute('data-piano', A.piano ? 'on' : 'off');
    var play = b.querySelector('.ws-play');
    play.setAttribute('aria-checked', on ? 'true' : 'false');
    play.querySelector('.ws-glyph').textContent = glyphLabel();
    play.querySelector('.ws-play-t').textContent = playLabel();
    var st = b.querySelector('.ws-status'); st.textContent = statusText(); st.setAttribute('data-status', s);
    b.querySelectorAll('.ws-stem').forEach(function (node) {
      var key = node.getAttribute('data-stem');
      node.setAttribute('aria-checked', A[key] ? 'true' : 'false');
    });
  }
  function bar() {
    var play = el('button.ns-btn.ws-play', { type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-label': t('ambient.switch'), 'data-bs-ambient-control': '' },
      el('span.ws-glyph', { 'aria-hidden': 'true' }), el('span.ws-play-t'));
    play.addEventListener('click', toggle);
    var pct = el('span.ws-pct');
    var range = el('input.ws-range', { type: 'range', min: '0', max: '1', step: '0.05', value: String(A.vol), 'aria-label': t('ambient.volume'), 'data-bs-ambient-control': '' });
    function showPct() { pct.textContent = t('ambient.percent', { percent: Math.round(A.vol * 100) }); }
    range.addEventListener('input', function () { setVol(parseFloat(range.value)); showPct(); }); showPct();
    function stem(which, label) {
      var node = el('button.ns-btn.ws-stem', { type: 'button', role: 'switch', 'aria-checked': 'true', 'aria-label': label, 'data-stem': which, 'data-bs-ambient-control': '' },
        el('span.ws-dot', { 'aria-hidden': 'true' }), el('span', label));
      node.addEventListener('click', function () { setStem(which, !A[which]); });
      return node;
    }
    var stems = el('div.ws-stems', { role: 'group', 'aria-label': t('ambient.stems') },
      stem('hearth', t('ambient.stem.hearth')), stem('piano', t('ambient.stem.piano')));
    var b = el('div.ws-sound.ns-frame', { 'data-bs-ambient-bar': '' },
      el('div.ws-sound-row', play, el('span.ws-status', { role: 'status', 'aria-live': 'polite' })),
      stems, el('div.ws-slider', range, pct), el('p.ws-note', t('ambient.note')));
    bars.push(b); paintBar(b); return b;
  }
  /* `sound` is true only on the Room > Workshop scene: there is no sound bar on the library scene. */
  function stage(empty, hidden, sound, framed) {
    var canvas = el('canvas.ws-snow', { width: String(WIN.w), height: String(WIN.h), 'aria-hidden': 'true' });
    var section = el('section.lib-diorama.ns-frame', { 'aria-label': empty ? t('lib.empty.scene') : null, role: empty ? 'img' : null, 'aria-hidden': empty ? null : 'true', 'data-empty': empty ? '1' : null },
      el('div.lib-diorama-clip', el('span.lib-scene', { 'data-scene': empty ? 'empty' : 'library', 'data-art-scene': empty ? 'empty' : 'library', 'data-art-size': SCENE_W + 'x' + SCENE_H, 'data-art-focus': '0.2,0.5' },
        el('span.ws-fire', { 'aria-hidden': 'true' }, el('span.ws-strip')), el('span.ws-lantern', { 'aria-hidden': 'true' }, el('span.ws-strip')),
        el('span.ws-cat', { 'aria-hidden': 'true' }, el('span.ws-strip')), el('span.ws-steam', { 'aria-hidden': 'true' }, el('span.ws-strip')), canvas)));
    /* framed: Library right column wraps the scene in a 9-slice frame (Workshop is already inside a framed case). */
    var picture = framed ? el('div.ws-frame.ns-frame', section) : section;
    var wrap = el('div.ws', { hidden: hidden ? '' : null, 'data-framed': framed ? '1' : null }, picture, sound ? bar() : null);
    wrap.style.setProperty('--bs-ws-u', unit());
    wrap.style.setProperty('--bs-ws-fire-cycle', '840ms'); wrap.style.setProperty('--bs-ws-lantern-cycle', '1500ms');
    wrap.style.setProperty('--bs-ws-cat-cycle', '4600ms'); wrap.style.setProperty('--bs-ws-steam-cycle', '1600ms');
    snow(canvas);
    return wrap;
  }

  BS.ambient = { stage: stage, bar: bar, sync: sync, toggle: toggle, isOn: isOn };

  /* Sound control lives in one place: the Workshop tab and the reader "..." menu; the sidebar "Sound" slab is gone. If it was on in the previous session it resumes on the first interaction. */
  var boot = BS.boot;
  BS.boot = function () { boot(); sync(); };

  window.addEventListener('resize', function () { render(); if (BS.fitDecor) BS.fitDecor(); });
  doc.addEventListener('bs:change', function (e) {
    var c = (e.detail && e.detail.changed) || [];
    if (c.indexOf('theme') >= 0 || c.indexOf('lang') >= 0) { sync(); if (BS.fitDecor) BS.fitDecor(); }
  });
})();
