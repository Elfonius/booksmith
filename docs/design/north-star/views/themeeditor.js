/* views/themeeditor.js — Theme editor (?view=themes), theme pack (import/export) and per-book reading theme.
   The pure core (validateThemePack, contrast, fixColor, overrideVars, exportPack, bookTheme.patch) does not touch the DOM: tools/test-themeeditor.mjs
   loads this file with node:vm and tests it through BS.themePack. The DOM part is built only in the browser.
   Untrusted input (docs/design/system.md): size limit, schema, depth, allowed key list, value format,
   rejection of style code (injection), font allow list, protection against __proto__ / constructor pollution.
   Theme values are only --bs-* color, font, size and numbers; CSS text is never concatenated: every value is written one by one with style.setProperty. */
(function () {
  'use strict';
  var G = typeof window !== 'undefined' ? window : globalThis;
  var BS = G.BS = G.BS || {};
  var HAS_DOM = typeof document !== 'undefined';
  var TP = BS.themePack = {};

  /* ---------------------------------------------------------------- constants: allow lists */
  var LIMIT = 65536;                     // theme pack upper limit: 64 KB (bytes)
  var MAX_DEPTH = 4;                     // object nesting limit (pack -> tokens -> value)
  var SCHEMA = 'booksmith.theme';
  var FORBIDDEN = ['__proto__', 'constructor', 'prototype'];
  var TOP_KEYS = ['schema', 'version', 'themeVersion', 'id', 'name', 'author', 'base', 'tokens', 'fonts', 'type', 'space', 'radius', 'border', 'icons', 'motion', 'sounds'];
  var BASES = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'];
  var SMITHY = { 'smithy-day': true, 'smithy-night': true };
  /* Color tokens (only these are read from a pack). The groups are the editor's Colors tab. */
  var GROUPS = [
    { id: 'surface', items: ['--bs-color-bg', '--bs-color-surface', '--bs-color-surface-raised', '--bs-color-surface-inset', '--bs-color-surface-inverse'] },
    { id: 'text', items: ['--bs-color-text', '--bs-color-text-secondary', '--bs-color-text-faint', '--bs-color-text-inverse'] },
    { id: 'accent', items: ['--bs-color-accent', '--bs-color-accent-text', '--bs-color-on-accent', '--bs-color-focus'] },
    { id: 'status', items: ['--bs-color-danger', '--bs-color-warning', '--bs-color-success', '--bs-color-info'] },
    { id: 'hl', items: ['--bs-hl-yellow-solid', '--bs-hl-green-solid', '--bs-hl-blue-solid', '--bs-hl-pink-solid', '--bs-hl-purple-solid', '--bs-hl-ink'] },
  ];
  var COLORS = [];
  GROUPS.forEach(function (g) { g.items.forEach(function (n) { COLORS.push(n); }); });
  var HL_SOLIDS = ['--bs-hl-yellow-solid', '--bs-hl-green-solid', '--bs-hl-blue-solid', '--bs-hl-pink-solid', '--bs-hl-purple-solid'];
  /* Contrast rules: fg -> [{on: [ground tokens], min}]. min 4.5 = text, 3 = UI (WCAG 1.4.3 / 1.4.11). */
  var RULES = {
    '--bs-color-text': [{ on: ['--bs-color-surface', '--bs-color-bg', '--bs-color-surface-raised', '--bs-color-surface-inset'], min: 4.5 }],
    '--bs-color-text-secondary': [{ on: ['--bs-color-surface', '--bs-color-surface-inset', '--bs-color-surface-raised'], min: 4.5 }],
    '--bs-color-text-faint': [{ on: ['--bs-color-surface', '--bs-color-surface-inset'], min: 4.5 }],
    '--bs-color-text-inverse': [{ on: ['--bs-color-surface-inverse'], min: 4.5 }],
    '--bs-color-accent': [{ on: ['--bs-color-surface'], min: 3 }],
    '--bs-color-accent-text': [{ on: ['--bs-color-surface', '--bs-color-bg'], min: 4.5 }],
    '--bs-color-on-accent': [{ on: ['--bs-color-accent'], min: 4.5 }],
    '--bs-color-focus': [{ on: ['--bs-color-surface', '--bs-color-bg'], min: 3 }],
    '--bs-color-danger': [{ on: ['--bs-color-surface'], min: 4.5 }],
    '--bs-color-warning': [{ on: ['--bs-color-surface'], min: 4.5 }],
    '--bs-color-success': [{ on: ['--bs-color-surface'], min: 4.5 }],
    '--bs-color-info': [{ on: ['--bs-color-surface'], min: 4.5 }],
    '--bs-hl-ink': [{ on: HL_SOLIDS, min: 4.5 }],
  };
  HL_SOLIDS.forEach(function (n) { RULES[n] = [{ on: ['--bs-color-surface'], min: 3 }]; });
  /* Font slots: a licensed allow list for each slot (inter, source serif 4, tiny5 = Inter, Source Serif 4, Tiny5). Pixel does not enter body text.
     Identifiers are lower case: CSS family names are ASCII case-insensitive; this form is written to the pack too. */
  var FONT_SLOTS = { ui: ['inter', 'source serif 4'], reading: ['source serif 4', 'inter'], display: ['tiny5', 'inter'] };
  var FONT_STACK = {
    'inter': '"inter", "segoe ui", system-ui, sans-serif',
    'source serif 4': '"source serif 4", georgia, serif',
    'tiny5': '"booksmith pixel", "inter", system-ui, sans-serif',
  };
  /* ASCII-only lower-casing (no dotted/dotless I trap: the allow list is ASCII; other letters do not match). */
  function fontId(v) { return v.replace(/[A-Z]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 32); }); }
  var RADIUS = { none: [0, 0, 0], soft: [4, 6, 10], round: [8, 12, 16] };
  var SPACE = [['--bs-space-1', 2], ['--bs-space-2', 4], ['--bs-space-3', 6], ['--bs-space-4', 8], ['--bs-space-6', 12], ['--bs-space-8', 16], ['--bs-space-12', 24], ['--bs-space-16', 32]];
  var MOTION = [['--bs-motion-fast', 120], ['--bs-motion-base', 160], ['--bs-motion-slow', 200]];
  var RADIUS_NAMES = ['--bs-radius-sm', '--bs-radius-md', '--bs-radius-lg'];
  /* Harmful patterns: style code, escape sequences, comments, function calls. Checked in every string value. */
  var HOSTILE_RE = /url\s*\(|expression\s*\(|@import|javascript\s*:|[;{}<>\\]|\/\*|\*\/|var\s*\(|image(-set)?\s*\(|src\s*\(|attr\s*\(|behavior|-moz-binding/i;
  /* Control and bidirectional text characters (for the name and author fields). */
  var BIDI_RE = /[\u0000-\u001F\u007F-\u009F؜​-‏‪-‮⁦-⁩﻿]/;

  function own(o, k) { return o != null && Object.prototype.hasOwnProperty.call(o, k); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype; }
  function hostile(v) { return typeof v === 'string' && HOSTILE_RE.test(v); }
  function byteLen(s) { return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : s.length * 4; }
  function round3(x) { return Math.round(x * 1000) / 1000; }
  function isSmithy(base) { return !!SMITHY[base]; }

  /* Base theme defaults (for Reset and missing fields). A field not in the pack is filled from here. */
  function defaults(base) {
    var sm = isSmithy(base);
    return { base: base, name: '', author: '', themeVersion: '1.0.0', tokens: {},
      fonts: { ui: 'inter', reading: 'source serif 4', display: sm ? 'tiny5' : 'inter' },
      type: { ui: 14, reading: 18 }, space: 1, radius: sm ? 'none' : 'soft', border: 1, icons: sm ? 'pixel' : 'line', motion: 1, sounds: false };
  }
  TP.defaults = defaults;

  /* #RGB and #RRGGBB accepted; the result is upper-case #RRGGBB. Alpha (#RRGGBBAA) is rejected: the theme ground stays opaque. */
  function normColor(v) {
    if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toUpperCase();
    if (/^#[0-9a-fA-F]{3}$/.test(v)) return ('#' + v.charAt(1) + v.charAt(1) + v.charAt(2) + v.charAt(2) + v.charAt(3) + v.charAt(3)).toUpperCase();
    return null;
  }
  TP.normColor = normColor;

  /* ---------------------------------------------------------------- validator (the single pure entry point) */
  /* validateThemePack(input): input is text (JSON) or a parsed object. Returns:
     { ok, theme|null, errors: [{code, path}], ignored: [{path, reason}], filled: [tokenNames] }
     If ok=false then theme is null: no value from an invalid pack is applied. Ignored entries are warnings, they do not reject the pack. */
  function validateThemePack(input) {
    var errors = [], ignored = [], filled = [], raw, s;
    function err(code, path) { errors.push({ code: code, path: path || '' }); }
    function ign(path, reason) { ignored.push({ path: path, reason: reason }); }
    function result(theme) { return { ok: errors.length === 0, theme: errors.length === 0 ? theme : null, errors: errors, ignored: ignored, filled: filled }; }
    function depth(v, d) {
      if (d > MAX_DEPTH || v === null || typeof v !== 'object') return d;
      var m = d;
      Object.keys(v).forEach(function (k) { var x = depth(v[k], d + 1); if (x > m) m = x; });
      return m;
    }
    if (typeof input === 'string') {
      if (byteLen(input) > LIMIT) { err('size'); return result(null); }
      try { raw = JSON.parse(input); } catch (e) { err('parse'); return result(null); }
    } else {
      try { s = JSON.stringify(input); } catch (e) { s = undefined; }
      if (typeof s !== 'string') { err('shape'); return result(null); }
      if (byteLen(s) > LIMIT) { err('size'); return result(null); }
      raw = input;
    }
    if (!isObj(raw)) { err('shape'); return result(null); }
    if (depth(raw, 1) > MAX_DEPTH) { err('depth'); return result(null); }

    Object.keys(raw).forEach(function (k) {
      if (FORBIDDEN.indexOf(k) >= 0) ign(k, 'forbidden-key');
      else if (TOP_KEYS.indexOf(k) < 0) ign(k, 'unknown-key');
    });
    if (raw.schema !== SCHEMA) err('schema', 'schema');
    if (raw.version !== 1) err('version', 'version');

    /* name and author: plain text; control/direction characters and a length limit */
    var name = '';
    if (typeof raw.name !== 'string') err('name', 'name');
    else {
      name = raw.name.trim();
      if (!name) err('name', 'name');
      else if (BIDI_RE.test(name)) err('chars', 'name');
      else if (Array.from(name).length > 60) err('length', 'name');
    }
    var author = '';
    if (raw.author !== undefined) {
      if (typeof raw.author !== 'string') err('type', 'author');
      else if (BIDI_RE.test(raw.author)) err('chars', 'author');
      else if (Array.from(raw.author).length > 80) err('length', 'author');
      else author = raw.author.trim();
    }
    var themeVersion = '1.0.0';
    if (raw.themeVersion !== undefined) {
      if (typeof raw.themeVersion === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(raw.themeVersion)) themeVersion = raw.themeVersion;
      else ign('themeVersion', 'format');
    }
    var id = null;
    if (raw.id !== undefined) {
      if (typeof raw.id === 'string' && /^[a-z0-9-]{1,40}$/.test(raw.id)) id = raw.id; else ign('id', 'format');
    }

    /* base theme: if not in the allow list, Smithy Day (default) */
    var base = 'smithy-day';
    if (raw.base !== undefined) {
      if (typeof raw.base !== 'string') err('type', 'base');
      else if (hostile(raw.base)) err('hostile', 'base');
      else if (BASES.indexOf(raw.base) >= 0) base = raw.base;
      else ign('base', 'unknown-base');
    }
    var d = defaults(base);

    /* color tokens: only names in COLORS; value #RGB or #RRGGBB; an injection pattern = the pack is rejected */
    var tokens = {};
    if (raw.tokens !== undefined) {
      if (!isObj(raw.tokens)) err('type', 'tokens');
      else Object.keys(raw.tokens).forEach(function (k) {
        var v = raw.tokens[k], p = 'tokens.' + k;
        if (FORBIDDEN.indexOf(k) >= 0) return ign(p, 'forbidden-key');
        if (hostile(v)) return err('hostile', p);
        if (COLORS.indexOf(k) < 0) return ign(p, 'unknown-token');
        if (typeof v !== 'string') return err('type', p);
        if (v.length > 200) return err('length', p);
        var c = normColor(v);
        if (!c) return err('value', p);
        tokens[k] = c;
      });
    }
    COLORS.forEach(function (n) { if (!own(tokens, n)) filled.push(n); });

    /* fonts: allow list; pixel only for heading/label; no pixel in Minimal */
    var fonts = { ui: d.fonts.ui, reading: d.fonts.reading, display: d.fonts.display };
    if (raw.fonts !== undefined) {
      if (!isObj(raw.fonts)) err('type', 'fonts');
      else Object.keys(raw.fonts).forEach(function (slot) {
        var v = raw.fonts[slot], p = 'fonts.' + slot;
        if (FORBIDDEN.indexOf(slot) >= 0) return ign(p, 'forbidden-key');
        if (!own(FONT_SLOTS, slot)) return ign(p, 'unknown-key');
        if (typeof v !== 'string') return err('type', p);
        if (hostile(v)) return err('hostile', p);
        var fv = fontId(v);
        if (fv === 'tiny5' && slot !== 'display') return ign(p, 'pixel-not-for-body');
        if (FONT_SLOTS[slot].indexOf(fv) < 0) return ign(p, 'font-not-licensed');
        if (fv === 'tiny5' && !isSmithy(base)) return ign(p, 'pixel-not-in-minimal');
        fonts[slot] = fv;
      });
    }

    /* sizes: a number; clamped to the allowed range */
    var type = { ui: d.type.ui, reading: d.type.reading };
    if (raw.type !== undefined) {
      if (!isObj(raw.type)) err('type', 'type');
      else Object.keys(raw.type).forEach(function (k) {
        var v = raw.type[k], p = 'type.' + k, range = k === 'ui' ? [12, 18] : k === 'reading' ? [14, 24] : null;
        if (FORBIDDEN.indexOf(k) >= 0) return ign(p, 'forbidden-key');
        if (!range) return ign(p, 'unknown-key');
        if (typeof v !== 'number' || !isFinite(v)) return err('type', p);
        var c = Math.min(range[1], Math.max(range[0], Math.round(v)));
        if (c !== v) ign(p, 'clamped');
        type[k] = c;
      });
    }

    /* spacing, corner, frame, icon, motion, sound: fixed sets */
    var space = d.space;
    if (raw.space !== undefined) {
      if (typeof raw.space !== 'number' || !isFinite(raw.space)) err('type', 'space');
      else if ((isSmithy(base) ? [1, 2] : [0.75, 1, 1.25, 1.5]).indexOf(raw.space) >= 0) space = raw.space;
      else ign('space', 'not-allowed-for-base');
    }
    var radius = d.radius;
    if (raw.radius !== undefined) {
      if (typeof raw.radius !== 'string') err('type', 'radius');
      else if (hostile(raw.radius)) err('hostile', 'radius');
      else if (!own(RADIUS, raw.radius)) ign('radius', 'unknown-value');
      else if (isSmithy(base) && raw.radius !== 'none') ign('radius', 'pixel-corners');
      else radius = raw.radius;
    }
    var border = d.border;
    if (raw.border !== undefined) {
      if (typeof raw.border !== 'number' || !isFinite(raw.border)) err('type', 'border');
      else if (raw.border === 1 || raw.border === 2) border = raw.border;
      else ign('border', 'unknown-value');
    }
    var icons = d.icons;
    if (raw.icons !== undefined) {
      if (typeof raw.icons !== 'string') err('type', 'icons');
      else if (hostile(raw.icons)) err('hostile', 'icons');
      else if (raw.icons === 'pixel' || raw.icons === 'line') icons = raw.icons;
      else ign('icons', 'unknown-value');
    }
    var motion = d.motion;
    if (raw.motion !== undefined) {
      if (typeof raw.motion !== 'number' || !isFinite(raw.motion)) err('type', 'motion');
      else {
        var mv = Math.min(1.5, Math.max(0.5, raw.motion));
        if (mv !== raw.motion) ign('motion', 'clamped');
        motion = Math.round(mv * 100) / 100;
      }
    }
    var sounds = d.sounds;
    if (raw.sounds !== undefined) {
      if (typeof raw.sounds !== 'boolean') err('type', 'sounds'); else sounds = raw.sounds;
    }
    if (errors.length) return result(null);
    return result({ id: id, name: name, author: author, themeVersion: themeVersion, base: base, tokens: tokens, fonts: fonts, type: type,
      space: space, radius: radius, border: border, icons: icons, motion: motion, sounds: sounds });
  }
  TP.validateThemePack = validateThemePack;
  TP.LIMIT = LIMIT;

  /* ---------------------------------------------------------------- export and the --bs-* values to apply */
  /* exportPack(theme): a theme pack object with a schema version. Only overrides (tokens) are written; what is missing comes from the base theme. */
  function exportPack(th) {
    var tokens = {};
    COLORS.forEach(function (n) { if (own(th.tokens, n)) tokens[n] = th.tokens[n]; });
    return { schema: SCHEMA, version: 1, themeVersion: th.themeVersion || '1.0.0', name: th.name, author: th.author || '', base: th.base,
      tokens: tokens, fonts: { ui: th.fonts.ui, reading: th.fonts.reading, display: th.fonts.display }, type: { ui: th.type.ui, reading: th.type.reading },
      space: th.space, radius: th.radius, border: th.border, icons: th.icons, motion: th.motion, sounds: th.sounds };
  }
  TP.exportPack = exportPack;

  /* Non-color theme values (--bs-*). No fixed literals: values are produced from the theme fields. */
  function layoutVars(th) {
    var v = {}, sm = isSmithy(th.base);
    v['--bs-font-ui'] = FONT_STACK[th.fonts.ui];
    v['--bs-font-reading'] = FONT_STACK[th.fonts.reading];
    v['--bs-font-display'] = FONT_STACK[th.fonts.display];
    v['--bs-font-size-ui'] = th.type.ui + 'px';
    v['--bs-font-size-reading'] = th.type.reading + 'px';
    SPACE.forEach(function (p) { v[p[0]] = 'calc(var(--bs-px) * ' + round3(p[1] * th.space) + ')'; });
    var rr = RADIUS[th.radius] || RADIUS.none;
    RADIUS_NAMES.forEach(function (n, i) { v[n] = rr[i] ? rr[i] + 'px' : '0'; });
    v['--bs-border-width'] = sm ? 'calc(var(--bs-px) * ' + th.border + ')' : th.border + 'px';
    MOTION.forEach(function (p) { v[p[0]] = Math.round(p[1] * th.motion) + 'ms'; });
    return v;
  }
  /* overrideVars(theme): the values to write to the root element app-wide (the base theme comes with data-theme). */
  function overrideVars(th) {
    var v = layoutVars(th);
    COLORS.forEach(function (n) { if (own(th.tokens, n)) v[n] = th.tokens[n]; });
    return v;
  }
  TP.overrideVars = overrideVars;
  TP.layoutVars = layoutVars;

  /* ---------------------------------------------------------------- WCAG contrast and the nearest passing color */
  function hexRgb(h) { return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16); }); }
  function lum(h) {
    var ch = hexRgb(h).map(function (c) { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  TP.contrast = contrast;
  TP.RULES = RULES;
  TP.COLORS = COLORS;
  TP.GROUPS = GROUPS;
  TP.SMITHY = SMITHY;
  TP.FONT_SLOTS = FONT_SLOTS;
  TP.FONT_STACK = FONT_STACK;

  function passes(name, hex, colors) {
    return (RULES[name] || []).every(function (r) { return r.on.every(function (bg) { return contrast(hex, colors[bg]) >= r.min; }); });
  }
  function rgbToHsl(hex) {
    var c = hexRgb(hex).map(function (v) { return v / 255; }), mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]), h = 0, s = 0, l = (mx + mn) / 2;
    if (mx !== mn) {
      var dd = mx - mn;
      s = l > 0.5 ? dd / (2 - mx - mn) : dd / (mx + mn);
      if (mx === c[0]) h = (c[1] - c[2]) / dd + (c[1] < c[2] ? 6 : 0);
      else if (mx === c[1]) h = (c[2] - c[0]) / dd + 2;
      else h = (c[0] - c[1]) / dd + 4;
      h /= 6;
    }
    return [h, s, l];
  }
  function hslToHex(h, s, l) {
    function f(p, q, t) { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; }
    var r, g, b;
    if (s === 0) { r = g = b = l; }
    else { var q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; r = f(p, q, h + 1 / 3); g = f(p, q, h); b = f(p, q, h - 1 / 3); }
    return '#' + [r, g, b].map(function (v) { var n = Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16); return n.length < 2 ? '0' + n : n; }).join('').toUpperCase();
  }
  /* fixColor(name, colors): the nearest value that passes all of the color's rules (hue and saturation kept, only lightness changes). Otherwise null. */
  TP.fixColor = function (name, colors) {
    var hex = colors[name];
    if (!hex || passes(name, hex, colors)) return hex || null;
    var hsl = rgbToHsl(hex), best = null;
    [-1, 1].forEach(function (dir) {
      for (var step = 1; step <= 100; step++) {
        var cand = hslToHex(hsl[0], hsl[1], Math.min(1, Math.max(0, hsl[2] + dir * step / 100)));
        if (passes(name, cand, colors)) { if (!best || step < best.step) best = { hex: cand, step: step }; break; }
      }
    });
    return best ? best.hex : null;
  };
  /* checkTokens(colors): for every color with rules, the worst pair: {ratio, min, on, pass} */
  TP.checkTokens = function (colors) {
    var res = {};
    COLORS.forEach(function (n) {
      var worst = null;
      (RULES[n] || []).forEach(function (r) {
        r.on.forEach(function (bg) {
          var c = contrast(colors[n], colors[bg]);
          if (!worst || c - r.min < worst.ratio - worst.min) worst = { ratio: c, min: r.min, on: bg };
        });
      });
      if (worst) res[n] = { ratio: worst.ratio, min: worst.min, on: worst.on, pass: worst.ratio >= worst.min };
    });
    return res;
  };

  /* ---------------------------------------------------------------- per-book reading theme: pure data operations (storage BS.ls) */
  var BOOK_RT = ['paper', 'sepia', 'dark', 'eink', 'lantern'];
  var bookTheme = {
    /* On by default: it is off only if '0' is explicitly written */
    remember: function () { return BS.ls('set.rememberBook') !== '0'; },
    setRemember: function (v) { BS.ls('set.rememberBook', v ? '1' : '0'); },
    /* get(id): only allowed fields and values; a corrupt record is null */
    get: function (id) {
      var raw = BS.ls('book.' + id), o, out = {};
      if (!raw) return null;
      try { o = JSON.parse(raw); } catch (e) { return null; }
      if (!isObj(o)) return null;
      if (typeof o.rt === 'string' && BOOK_RT.indexOf(o.rt) >= 0) out.rt = o.rt;
      if (typeof o.step === 'number' && o.step === Math.round(o.step) && o.step >= -3 && o.step <= 5) out.step = o.step;
      if (o.mode === 'paged' || o.mode === 'scroll') out.mode = o.mode;
      if (o.margin === 's' || o.margin === 'm' || o.margin === 'l') out.margin = o.margin;
      if (o.spread === 'single' || o.spread === 'double' || o.spread === 'continuous') out.spread = o.spread;   // page layout (fixed page)
      return Object.keys(out).length ? out : null;
    },
    /* patch(id, {field: value | null}): a null field deletes it; if no field remains the record is deleted */
    patch: function (id, obj) {
      var cur = bookTheme.get(id) || {}, keep = {};
      Object.keys(obj).forEach(function (k) { if (obj[k] == null) delete cur[k]; else cur[k] = obj[k]; });
      ['rt', 'step', 'mode', 'margin', 'spread'].forEach(function (k) { if (cur[k] != null) keep[k] = cur[k]; });
      BS.ls('book.' + id, Object.keys(keep).length ? JSON.stringify(keep) : '');
    },
    reset: function (id) { BS.ls('book.' + id, ''); },
  };
  TP.bookTheme = bookTheme;
  BS.bookTheme = bookTheme;
  BS.bookRememberOn = function () { return bookTheme.remember(); };
  BS.onBookRt = function (id, rt) { bookTheme.patch(id, { rt: rt || null }); };

  if (!HAS_DOM) return;   // node loading (tests): the DOM part below is built only in the browser

  /* ================================================================ DOM: editor, live preview, import/export, persistence */
  var doc = document, root = doc.documentElement, E = BS.el;
  var ART = ['--bs-art-badge', '--bs-art-badge-s', '--bs-art-board', '--bs-art-btn', '--bs-art-btn-hover', '--bs-art-chrome', '--bs-art-cshadow', '--bs-art-fmt-article', '--bs-art-fmt-book', '--bs-art-fmt-comic', '--bs-art-fmt-manga', '--bs-art-fmt-pdf', '--bs-art-frame', '--bs-art-frame-c', '--bs-art-glow-l', '--bs-art-glow-r', '--bs-art-gutter-l', '--bs-art-gutter-r', '--bs-art-icon-back', '--bs-art-icon-bookmarks', '--bs-art-icon-collections', '--bs-art-icon-fullscreen', '--bs-art-icon-highlights', '--bs-art-icon-library', '--bs-art-icon-moon', '--bs-art-icon-notes', '--bs-art-icon-reading', '--bs-art-icon-search', '--bs-art-icon-settings', '--bs-art-icon-stats', '--bs-art-label', '--bs-art-label-hover', '--bs-art-lantern', '--bs-art-leather', '--bs-art-parch', '--bs-art-plaque-n-active', '--bs-art-plaque-n-hover', '--bs-art-plaque-w-active', '--bs-art-plaque-w-hover', '--bs-art-plus', '--bs-art-rail', '--bs-art-rail-s', '--bs-art-ramp-126', '--bs-art-ramp-28', '--bs-art-ramp-38', '--bs-art-ramp-62', '--bs-art-scene-diorama', '--bs-art-scene-empty', '--bs-art-scene-reader-strip', '--bs-art-sign-n', '--bs-art-sign-w', '--bs-art-stitch', '--bs-art-stitch-c', '--bs-art-trough-128', '--bs-art-trough-30', '--bs-art-trough-40', '--bs-art-trough-64', '--bs-art-wall'];
  var READER = ['--bs-reader-bg', '--bs-reader-text', '--bs-reader-muted', '--bs-reader-link', '--bs-reader-selection', '--bs-reader-rule'];
  var LAYOUT = ['--bs-font-ui', '--bs-font-reading', '--bs-font-display', '--bs-font-size-ui', '--bs-font-size-reading', '--bs-border-width', '--bs-radius-sm', '--bs-radius-md', '--bs-radius-lg', '--bs-motion-fast', '--bs-motion-base', '--bs-motion-slow'].concat(SPACE.map(function (p) { return p[0]; }));
  var ALLNAMES = COLORS.concat(LAYOUT, READER, ART);
  var TABS = ['colors', 'type', 'shape', 'icons', 'motion', 'sounds'];
  var TAB_ICON = { colors: 'palette', type: 'textsize', shape: 'grid', icons: 'star', motion: 'motion', sounds: 'volume' };
  var PREVIEW_BOOKS = ['b07', 'b11', 'b19', 'b15'];

  /* Read the base theme values: the root element is temporarily switched to the base theme, the values are read, everything is restored (synchronous; no painting). */
  var baseCache = {};
  function readBase(base) {
    if (baseCache[base]) return baseCache[base];
    var saved = { t: root.getAttribute('data-theme'), r: root.getAttribute('data-reading-theme'), s: root.getAttribute('style') }, out = {};
    root.removeAttribute('style');
    root.setAttribute('data-theme', base);
    root.setAttribute('data-reading-theme', BS.rtFor(base));
    var cs = getComputedStyle(root);
    ALLNAMES.forEach(function (n) { out[n] = cs.getPropertyValue(n).trim(); });
    root.setAttribute('data-theme', saved.t);
    if (saved.r == null) root.removeAttribute('data-reading-theme'); else root.setAttribute('data-reading-theme', saved.r);
    if (saved.s == null) root.removeAttribute('style'); else root.setAttribute('style', saved.s);
    return (baseCache[base] = out);
  }
  function effColors(th) {
    var b = readBase(th.base), o = {};
    COLORS.forEach(function (n) { o[n] = own(th.tokens, n) ? th.tokens[n] : b[n]; });
    return o;
  }
  function previewVars(th) { return Object.assign({}, readBase(th.base), overrideVars(th)); }

  /* ---------------------------------------------------------------- built-in themes and the user list */
  var seq = 0;
  function newId() { seq++; return 'u-' + Date.now().toString(36) + '-' + seq.toString(36); }
  function isBuiltin(id) { return BASES.indexOf(id) >= 0; }
  function builtinTheme(id) { return Object.assign(defaults(id), { id: id }); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function packOf(th) { var p = { id: th.id }, e = exportPack(th); Object.keys(e).forEach(function (k) { p[k] = e[k]; }); return p; }
  function loadList() {
    var raw = BS.ls('themes'), arr, out = [], seen = {};
    try { arr = JSON.parse(raw || '[]'); } catch (e) { arr = []; }
    if (!Array.isArray(arr)) return out;
    arr.slice(0, 40).forEach(function (p) {
      var r = validateThemePack(p);
      if (!r.ok || !r.theme) return;
      if (!r.theme.id) r.theme.id = newId();
      if (seen[r.theme.id] || isBuiltin(r.theme.id)) return;
      seen[r.theme.id] = true; out.push(r.theme);
    });
    return out;
  }

  /* Active custom theme: only validated overrides go on the root element. The base theme changes with data-theme (silent: the event listener ignores it). */
  var applying = false;
  var S = null;
  function setThemeQuiet(base) {
    applying = true;
    try { if (BS.theme !== base) BS.set({ theme: base }); } finally { applying = false; }
  }
  function applyId(th) {
    setThemeQuiet(th.base);
    BS.applyCustomTheme(overrideVars(th));
    BS.ls('theme-active', th.id);
  }
  function restoreActive() {
    var id = BS.ls('theme-active'); if (!id) return;
    var th = loadList().filter(function (x) { return x.id === id; })[0];
    if (th) applyId(th); else BS.ls('theme-active', '');
  }
  /* If the app theme changes elsewhere (the Personalize panel) the custom theme is no longer valid */
  doc.addEventListener('bs:change', function (e) {
    var ch = (e.detail && e.detail.changed) || [];
    if (applying || ch.indexOf('theme') < 0) return;
    if (BS.ls('theme-active')) BS.ls('theme-active', '');
    if (S) S.applied = null;
  });
  restoreActive();

  /* ---------------------------------------------------------------- editor state and helpers */
  function t(k, p) { return BS.t(k, p); }
  function tk(name) { return t('te.tok.' + name.replace('--bs-', '')); }
  function nameOf(th) { return isBuiltin(th.id) ? t('theme.' + th.id) : th.name; }
  function fmtNum(n) { return new Intl.NumberFormat(BS.lang, { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(n); }
  function announce(text) { if (BS.announce) BS.announce(text); }
  function getTheme(id) {
    if (isBuiltin(id)) return builtinTheme(id);
    if (!S.drafts[id]) S.drafts[id] = clone(S.saved[id]);
    return S.drafts[id];
  }
  function cur() { return getTheme(S.sel); }
  function previewTheme() { return S.pending || cur(); }
  function dirty(id) {
    if (isBuiltin(id) || !S.saved[id] || !S.drafts[id]) return false;
    return JSON.stringify(packOf(S.drafts[id])) !== JSON.stringify(packOf(S.saved[id]));
  }
  function persist() { BS.ls('themes', JSON.stringify(S.list.map(function (id) { return packOf(S.saved[id]); }))); }
  function ctl(label, node) { return E('div.te-ctl', E('span.te-ctl-l', label), node); }
  function note(text, kind) { return E('p.te-note', { 'data-kind': kind || 'info' }, text); }

  /* ---------------------------------------------------------------- live preview (in its own area; the root element does not change) */
  function buildPreview() {
    var sample = BS.data.themeeditor, lang = BS.lang === 'tr' ? 'tr' : 'en';
    var books = PREVIEW_BOOKS.map(function (id) { return BS.data.book(id); }).filter(Boolean);
    S.prev = E('div.te-prev', { role: 'group', 'aria-label': t('te.prev.h'), lang: BS.lang },
      E('div.te-prev-lib',
        E('div.te-prev-top', E('span.te-prev-title', t('te.prev.lib')), E('span.te-chip', { 'aria-hidden': 'true' }, t('te.prev.search'))),
        E('div.te-prev-books', books.map(function (b) {
          return E('div.te-pb', E('span.te-pb-cover', { style: { backgroundImage: BS.data.coverUrl(b) }, 'aria-hidden': 'true' }), E('span.te-pb-t', b.title));
        })),
        E('div.te-prev-act', E('span.ns-btn.ns-btn-primary.te-pbtn', t('te.prev.cont')), E('span.ns-btn.te-pbtn', t('te.prev.details')))),
      E('div.te-prev-rd', E('p.te-prev-rt', t('te.prev.reader')),
        E('p.te-prev-p', { lang: lang }, sample.read[lang][0]),
        E('p.te-prev-p', { lang: lang }, sample.read[lang][1]),
        E('p.te-prev-p', { lang: lang }, sample.hl[lang].a, E('mark.te-hl.te-hl-yellow', sample.hl[lang].b), sample.hl[lang].c)),
      E('div.te-prev-chips', ['yellow', 'green', 'blue', 'pink', 'purple'].map(function (c) {
        return E('span.te-hl-chip.te-hl-' + c, E('span.te-hl-dot', { 'aria-hidden': 'true' }), t('te.hl.' + c));
      })),
      E('div.te-prev-st', ['danger', 'warning', 'success', 'info'].map(function (s) { return E('span.te-st.te-st-' + s, t('te.st.' + s)); })));
    S.prevVars = {};
    return S.prev;
  }
  function paintPreview() {
    if (!S || !S.prev) return;
    var vars = previewVars(previewTheme()), prev = S.prevVars;
    Object.keys(vars).forEach(function (n) { if (prev[n] !== vars[n]) { S.prev.style.setProperty(n, vars[n]); prev[n] = vars[n]; } });
    if (S.skel) { S.skel.remove(); S.skel = null; }
  }

  /* ---------------------------------------------------------------- colors: rows, contrast indicator, fix */
  function colorRow(name, eff, ro) {
    var key = name.replace('--bs-', '');
    var sw = E('input.te-sw', { type: 'color', value: eff[name].toLowerCase(), 'aria-label': tk(name), 'data-fk': 'sw-' + key, disabled: ro ? true : null,
      oninput: function (e) { patchColor(name, e.target.value); } });
    var hex = E('input.te-hex', { type: 'text', value: eff[name], maxlength: 7, spellcheck: 'false', 'aria-label': tk(name) + ' · ' + t('te.hex.l'), 'data-fk': 'hx-' + key, disabled: ro ? true : null,
      onchange: function (e) {
        var c = normColor(e.target.value.trim());
        if (!c) { e.target.setAttribute('aria-invalid', 'true'); announce(t('te.hex.bad')); return; }
        e.target.removeAttribute('aria-invalid'); patchColor(name, c);
      } });
    var cr = E('span.te-cr', { 'data-token': name }, '');
    var fix = E('button.ns-btn.ns-btn-plate.te-fix', { type: 'button', 'data-fk': 'fx-' + key, hidden: true, disabled: ro ? true : null,
      onclick: function () { fixToken(name); } }, t('te.cr.fix'));
    return E('div.te-row', { 'data-token': name }, E('span.te-row-l', tk(name)), E('span.te-row-c', sw, hex), cr, fix);
  }
  function paintRow(row, ro, eff, checks) {
    var name = row.getAttribute('data-token'), c = checks[name], cr = row.querySelector('.te-cr'), fix = row.querySelector('.te-fix');
    var sw = row.querySelector('.te-sw'), hx = row.querySelector('.te-hex');
    if (sw && sw.value !== eff[name].toLowerCase()) sw.value = eff[name].toLowerCase();
    if (hx && doc.activeElement !== hx && hx.value !== eff[name]) hx.value = eff[name];
    if (!c) { cr.setAttribute('data-state', 'none'); cr.textContent = t('te.cr.none'); fix.hidden = true; return; }
    cr.setAttribute('data-state', c.pass ? 'pass' : 'fail');
    cr.textContent = t(c.pass ? 'te.cr.pass' : 'te.cr.fail', { ratio: fmtNum(c.ratio), min: fmtNum(c.min), on: tk(c.on) });
    fix.hidden = !!c.pass || ro;
  }
  /* Indicators are updated on every change (the summary stays correct even when the colors tab is not open) */
  function updateRows() {
    if (!S) return;
    var th = cur(), ro = isBuiltin(th.id), eff = effColors(th), checks = TP.checkTokens(eff);
    if (S.rows) S.rows.forEach(function (row) { paintRow(row, ro, eff, checks); });
    var fails = Object.keys(checks).filter(function (k) { return !checks[k].pass; }).length;
    S.sum.textContent = fails ? t('te.sum.bad', { count: fails }) : t('te.sum.ok');
    S.sum.setAttribute('data-state', fails ? 'fail' : 'pass');
    if (fails !== S.lastFails) { announce(S.sum.textContent); S.lastFails = fails; }
  }
  function patchColor(name, hex) {
    if (isBuiltin(S.sel)) return;
    var th = cur(), c = normColor(hex), base = (readBase(th.base)[name] || '').toUpperCase();
    if (!c) return;
    if (c === base) delete th.tokens[name]; else th.tokens[name] = c;
    onEdit();
  }
  function fixToken(name) {
    if (isBuiltin(S.sel)) return;
    var th = cur(), fixed = TP.fixColor(name, effColors(th));
    if (!fixed) { announce(t('te.cr.nofix')); return; }
    var base = (readBase(th.base)[name] || '').toUpperCase();
    if (fixed === base) delete th.tokens[name]; else th.tokens[name] = fixed;
    onEdit();
    announce(t('te.cr.fixed', { name: tk(name), ratio: '', hex: fixed }));
    var r = S.rows && S.rows.filter(function (x) { return x.getAttribute('data-token') === name; })[0];
    if (r && r.querySelector('.te-hex')) r.querySelector('.te-hex').value = fixed;
  }

  /* ---------------------------------------------------------------- tabs and controls */
  function fontOpts(slot, th) {
    var sm = isSmithy(th.base);
    return FONT_SLOTS[slot].map(function (f) {
      var label = f === 'inter' ? t('te.font.inter') : f === 'source serif 4' ? t('te.font.serif') : t('te.font.pixel');
      return { v: f, label: label, disabled: f === 'tiny5' && !sm };
    });
  }
  function typePanel(th, ro) {
    var fs = E('fieldset.te-fs', { disabled: ro ? true : null });
    var font = function (slot, label) {
      return ctl(label, BS.misc.seg(fontOpts(slot, th), th.fonts[slot], function (v) { patch(function (d) { d.fonts[slot] = v; }); }, { label: label, fk: 'f-' + slot }));
    };
    var size = function (key, label, min, max) {
      return BS.misc.row(label, null, function (id) {
        return BS.misc.range(min, max, 1, th.type[key], function (v) { patch(function (d) { d.type[key] = v; }, true); },
          { labelledby: id, fmt: function (v) { return t('te.size.px', { n: v }); }, fk: 'z-' + key });
      });
    };
    fs.append(font('ui', t('te.type.font.ui')), font('reading', t('te.type.font.reading')), font('display', t('te.type.font.display')),
      size('ui', t('te.type.size.ui'), 12, 18), size('reading', t('te.type.size.reading'), 14, 24), note(t('te.type.note')));
    return fs;
  }
  function shapePanel(th, ro) {
    var sm = isSmithy(th.base), fs = E('fieldset.te-fs', { disabled: ro ? true : null });
    var spaces = sm ? [1, 2] : [0.75, 1, 1.25, 1.5];
    var spaceSeg = BS.misc.seg(spaces.map(function (v) { return { v: String(v), label: t('te.space.x', { n: fmtNum(v) }) }; }), String(th.space),
      function (v) { patch(function (d) { d.space = +v; }); }, { label: t('te.space.lbl'), fk: 'sp' });
    var radSeg = BS.misc.seg([{ v: 'none', label: t('te.radius.none') }, { v: 'soft', label: t('te.radius.soft'), disabled: sm }, { v: 'round', label: t('te.radius.round'), disabled: sm }], th.radius,
      function (v) { patch(function (d) { d.radius = v; }); }, { label: t('te.radius.lbl'), fk: 'rd' });
    var bdLabel = function (n) { return sm ? t('te.border.art', { n: n }) : t('te.border.px', { n: n }); };
    var bdSeg = BS.misc.seg([{ v: '1', label: bdLabel(1) }, { v: '2', label: bdLabel(2) }], String(th.border),
      function (v) { patch(function (d) { d.border = +v; }); }, { label: t('te.border.lbl'), fk: 'bd' });
    fs.append(ctl(t('te.space.lbl'), spaceSeg), ctl(t('te.radius.lbl'), radSeg), ctl(t('te.border.lbl'), bdSeg), note(sm ? t('te.radius.note') : t('te.space.note')));
    return fs;
  }
  function iconsPanel(th, ro) {
    var fs = E('fieldset.te-fs', { disabled: ro ? true : null });
    var seg = BS.misc.seg([{ v: 'pixel', label: t('te.icons.pixel') }, { v: 'line', label: t('te.icons.line') }], th.icons,
      function (v) { patch(function (d) { d.icons = v; }); }, { label: t('te.icons.lbl'), fk: 'ic' });
    var names = ['library', 'reading', 'notes', 'stats', 'settings'];
    var sample = E('div.te-icons', names.map(function (n) { return th.icons === 'pixel' ? BS.themedIcon(n) : BS.icon(n); }));
    fs.append(ctl(t('te.icons.lbl'), seg), sample, note(t('te.icons.note')));
    return fs;
  }
  function motionPanel(th, ro) {
    var fs = E('fieldset.te-fs', { disabled: ro ? true : null });
    var r = BS.misc.row(t('te.motion.lbl'), null, function (id) {
      return BS.misc.range(50, 150, 5, Math.round(th.motion * 100), function (v) { patch(function (d) { d.motion = v / 100; }, true); },
        { labelledby: id, fmt: function (v) { return t('te.motion.x', { n: fmtNum(v / 100) }); }, fk: 'mo' });
    });
    fs.append(r, note(t('te.motion.rm'), 'warn'));
    return fs;
  }
  function soundsPanel(th, ro) {
    var fs = E('fieldset.te-fs', { disabled: ro ? true : null });
    fs.append(BS.misc.row(t('te.sound.lbl'), t('te.sound.d'), function (id, did) {
      return BS.misc.toggle(th.sounds, function (v) { patch(function (d) { d.sounds = v; }); }, { labelledby: id, describedby: did, fk: 'snd' });
    }));
    return fs;
  }
  function colorsPanel(th, ro) {
    var eff = effColors(th), rows = [], wrap = E('div.te-colors');
    GROUPS.forEach(function (g) {
      var list = g.items.map(function (n) { var r = colorRow(n, eff, ro); rows.push(r); return r; });
      wrap.appendChild(E('section.te-grp', { 'aria-labelledby': 'te-g-' + g.id },
        E('h3.te-h', { id: 'te-g-' + g.id }, t('te.grp.' + g.id)), E('p.te-hint', t('te.grp.' + g.id + '.d')), list));
    });
    S.rows = rows;
    return wrap;
  }
  function panelFor(tab, th) {
    var ro = isBuiltin(th.id);
    if (tab === 'colors') return colorsPanel(th, ro);
    if (tab === 'type') return typePanel(th, ro);
    if (tab === 'shape') return shapePanel(th, ro);
    if (tab === 'icons') return iconsPanel(th, ro);
    if (tab === 'motion') return motionPanel(th, ro);
    return soundsPanel(th, ro);
  }

  /* ---------------------------------------------------------------- change flow and actions */
  function patch(fn, live) {
    if (isBuiltin(S.sel)) return;
    fn(cur());
    onEdit(live);
  }
  function onEdit() { paintPreview(); updateRows(); updateActions(); }
  function updateActions() {
    if (!S || !S.btn.save) return;
    var ro = isBuiltin(S.sel), d = dirty(S.sel), on = S.applied === S.sel;
    S.btn.save.disabled = ro || !d;
    S.btn.revert.disabled = ro || !d;
    S.btn.use.setAttribute('aria-pressed', on ? 'true' : 'false');
    S.btn.use.textContent = t(on ? 'te.unuse' : 'te.use');
    ['del', 'ren', 'reset'].forEach(function (k) { S.btn[k].disabled = ro; });
    S.status.textContent = ro ? t('te.ro.short') : (d ? t('te.unsaved') : t('te.clean'));
  }
  function swatchFor(th) {
    var e = effColors(th);
    var mk = function (c) { return E('span.te-sq', { style: { backgroundColor: c }, 'aria-hidden': 'true' }); };
    return E('span.te-swatch', { 'aria-hidden': 'true' }, mk(e['--bs-color-surface']), mk(e['--bs-color-accent']), mk(e['--bs-color-text']));
  }
  function renderList() {
    var box = S.ui.items; box.textContent = '';
    var item = function (th, kind) {
      return E('button.te-item', { type: 'button', 'aria-pressed': th.id === S.sel ? 'true' : 'false', 'data-fk': 'item-' + th.id, onclick: function () { select(th.id); } },
        swatchFor(th), E('span.te-item-n', nameOf(th)), E('span.te-item-m', t(S.applied === th.id ? 'te.applied' : kind)));
    };
    box.appendChild(E('h3.te-h', t('te.list.builtin')));
    box.appendChild(E('div.te-items', BASES.map(function (id) { return item(builtinTheme(id), 'te.kind.builtin'); })));
    box.appendChild(E('h3.te-h', t('te.list.mine')));
    if (!S.list.length) box.appendChild(E('p.te-hint', t('te.list.empty')));
    else box.appendChild(E('div.te-items', S.list.map(function (id) { return item(S.saved[id], 'te.kind.mine'); })));
  }
  function select(id) {
    S.pending = null; S.imp = null;
    S.sel = id; BS.setParams({ tid: id });
    rebuildAll();
    var b = S.ui.items.querySelector('[data-fk="item-' + id + '"]'); if (b) b.focus();
  }
  function rebuildAll() {
    renderList(); renderTabs(); renderPanel(); renderImport(); paintPreview(); updateRows(); updateActions();
    if (S.ui.base) S.ui.base.textContent = t('te.prev.base', { name: t('theme.' + cur().base) });
  }
  function renderTabs() {
    var tabs = S.ui.tabs; tabs.textContent = '';
    TABS.forEach(function (id) {
      var b = E('button.se-tab', { type: 'button', role: 'tab', id: 'te-tab-' + id, 'data-tab': id, 'aria-selected': id === S.tab ? 'true' : 'false', 'aria-controls': 'te-panel', tabindex: id === S.tab ? '0' : '-1', 'data-fk': 'tab-' + id },
        BS.misc.icon(TAB_ICON[id]), E('span', t('te.tab.' + id)));
      b.addEventListener('click', function () { setTab(id, true); });
      b.addEventListener('keydown', function (e) {
        var i = TABS.indexOf(id), n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
        if (n < 0) return;
        e.preventDefault(); n = (n + TABS.length) % TABS.length; setTab(TABS[n], true);
      });
      tabs.appendChild(b);
    });
  }
  function setTab(id, focus) {
    S.tab = id;
    Array.prototype.forEach.call(S.ui.tabs.children, function (b) { var on = b.getAttribute('data-tab') === id; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
    renderPanel();
    if (focus) { var b = S.ui.tabs.querySelector('[data-tab="' + id + '"]'); if (b) b.focus(); }
  }
  function renderPanel() {
    var p = S.ui.panel, th = cur();
    p.textContent = '';
    S.rows = null;
    p.setAttribute('aria-labelledby', 'te-tab-' + S.tab);
    if (isBuiltin(th.id)) p.appendChild(note(t('te.ro'), 'warn'));
    p.appendChild(panelFor(S.tab, th));
    if (S.tab === 'colors') updateRows();
  }
  function duplicate(id) {
    var src = isBuiltin(id) ? builtinTheme(id) : clone(getTheme(id));
    var th = clone(src);
    th.id = newId(); th.name = t('te.copy', { name: nameOf(src) });
    S.saved[th.id] = th; S.list.push(th.id); persist();
    S.sel = th.id; BS.setParams({ tid: th.id });
    rebuildAll(); announce(t('te.dupDone'));
  }
  function resetTheme() {
    if (isBuiltin(S.sel)) return;
    var th = cur(), d = defaults(th.base);
    th.tokens = {}; th.fonts = d.fonts; th.type = d.type; th.space = d.space; th.radius = d.radius; th.border = d.border; th.icons = d.icons; th.motion = d.motion; th.sounds = d.sounds;
    rebuildAll(); announce(t('te.resetDone', { name: nameOf(th) }));
  }
  function saveTheme() {
    if (isBuiltin(S.sel) || !dirty(S.sel)) return;
    var th = clone(cur()); th.id = S.sel;
    S.saved[S.sel] = th; delete S.drafts[S.sel];
    persist();
    if (S.applied === S.sel) applyId(th);
    rebuildAll(); announce(t('te.saved'));
  }
  function revertTheme() {
    if (isBuiltin(S.sel)) return;
    delete S.drafts[S.sel]; rebuildAll(); announce(t('te.reverted'));
  }
  function renameTheme() {
    if (isBuiltin(S.sel)) return;
    var input = E('input.te-name', { id: 'te-rn', type: 'text', maxlength: 60, value: S.saved[S.sel].name, 'data-fk': 'rn-in' });
    var msg = E('p.te-note', { 'data-kind': 'warn', role: 'status' });
    BS.ui.dialog({ title: t('te.renameTitle'), body: [E('label.te-lbl', { for: 'te-rn' }, t('te.nameLabel')), input, msg],
      actions: [{ label: t('ui.cancel') }, { label: t('te.rename'), primary: true, keepOpen: true, onClick: function (d) {
        var v = input.value.trim(), r = validateThemePack(JSON.stringify(Object.assign(exportPack(S.saved[S.sel]), { name: v })));
        if (!r.ok) { msg.textContent = t('te.nameBad'); return; }
        S.saved[S.sel].name = v; if (S.drafts[S.sel]) S.drafts[S.sel].name = v;
        persist(); d.close(); rebuildAll(); announce(t('te.renamed', { name: v }));
      } }] });
  }
  function deleteTheme() {
    if (isBuiltin(S.sel)) return;
    var id = S.sel, th = S.saved[id], idx = S.list.indexOf(id);
    S.list.splice(idx, 1); delete S.saved[id]; delete S.drafts[id];
    if (S.applied === id) { BS.applyCustomTheme(null); BS.ls('theme-active', ''); S.applied = null; }
    persist(); S.sel = BS.theme; BS.setParams({ tid: null });
    rebuildAll();
    BS.ui.toast(t('te.deleted', { name: nameOf(th) }), { action: { label: t('te.undo'), onClick: function () {
      S.saved[id] = th; S.list.splice(Math.min(idx, S.list.length), 0, id); persist();
      S.sel = id; BS.setParams({ tid: id }); rebuildAll(); announce(t('te.restored', { name: nameOf(th) }));
    } } });
  }
  function toggleUse() {
    if (S.applied === S.sel) {
      BS.applyCustomTheme(null); BS.ls('theme-active', ''); S.applied = null;
      rebuildAll(); announce(t('te.unused')); return;
    }
    if (isBuiltin(S.sel)) { setThemeQuiet(S.sel); BS.applyCustomTheme(null); BS.ls('theme-active', ''); S.applied = S.sel; rebuildAll(); announce(t('te.used')); return; }
    if (dirty(S.sel)) saveTheme();
    applyId(S.saved[S.sel]); S.applied = S.sel;
    rebuildAll(); announce(t('te.used'));
  }

  /* ---------------------------------------------------------------- export and import (untrusted input) */
  function slugOf(name) { return (BS.fold ? BS.fold(name) : name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'theme'; }
  function exportTheme() {
    var th = cur(), json = JSON.stringify(exportPack(th), null, 2);
    var url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    var a = E('a', { href: url, download: 'booksmith-theme-' + slugOf(nameOf(th)) + '.json', hidden: true });
    doc.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    announce(t('te.exported', { name: nameOf(th) }));
  }
  function importFile(file) {
    if (!file) return;
    if (file.size > LIMIT) { S.pending = null; S.imp = { errors: [{ code: 'size', path: '' }], ignored: [] }; renderImport(); paintPreview(); return; }
    file.text().then(function (txt) {
      var r = validateThemePack(txt);
      if (!r.ok) { S.pending = null; S.imp = { errors: r.errors, ignored: r.ignored }; announce(t('te.err.h')); }
      else {
        r.theme.id = newId();
        S.pending = r.theme;
        S.imp = { errors: [], ignored: r.ignored, filled: r.filled.length, colors: Object.keys(r.theme.tokens).length };
        announce(t('te.imp.ok'));
      }
      renderImport(); paintPreview();
    }, function () { S.pending = null; S.imp = { errors: [{ code: 'parse', path: '' }], ignored: [] }; renderImport(); });
  }
  function acceptPending() {
    var th = S.pending; if (!th) return;
    S.saved[th.id] = th; S.list.push(th.id); persist();
    S.pending = null; S.imp = null; S.sel = th.id; BS.setParams({ tid: th.id });
    rebuildAll(); announce(t('te.imp.added', { name: th.name }));
  }
  function discardPending() { S.pending = null; S.imp = null; renderImport(); paintPreview(); announce(t('te.imp.discarded')); }
  function renderImport() {
    var box = S.ui.imp; box.textContent = '';
    if (!S.imp) { box.hidden = true; return; }
    box.hidden = false;
    var im = S.imp;
    if (im.errors.length) {
      box.appendChild(E('div.te-err', { role: 'alert' }, E('b', t('te.err.h')), E('span', t('te.err.p')),
        E('ul.te-ul', im.errors.map(function (e) { return E('li', t('te.err.' + e.code)); })),
        E('button.ns-btn.ns-btn-plate', { type: 'button', 'data-fk': 'imp-x', onclick: discardPending }, t('te.imp.discard'))));
      return;
    }
    var th = S.pending;
    box.appendChild(E('div.te-imp', { role: 'region', 'aria-label': t('te.imp.h') },
      E('h3.te-h', t('te.imp.h')), E('p.te-note', { 'data-kind': 'ok' }, t('te.imp.ok')),
      E('dl.te-kv', E('dt', t('te.imp.name')), E('dd', th.name), E('dt', t('te.imp.base')), E('dd', t('theme.' + th.base)),
        E('dt', t('te.imp.colors')), E('dd', t('te.imp.colors.n', { count: im.colors })),
        E('dt', t('te.imp.filled')), E('dd', t('te.imp.filled.n', { count: im.filled }))),
      E('h4.te-h', t('te.imp.ignored')),
      im.ignored.length ? E('ul.te-ul', im.ignored.map(function (x) { return E('li', E('code', x.path || '-'), ' · ', t('te.ign.' + x.reason)); })) : E('p.te-hint', t('te.imp.none')),
      E('div.te-act', E('button.ns-btn.ns-btn-primary', { type: 'button', 'data-fk': 'imp-add', onclick: acceptPending }, t('te.imp.add')),
        E('button.ns-btn.ns-btn-plate', { type: 'button', 'data-fk': 'imp-x', onclick: discardPending }, t('te.imp.discard')))));
  }

  /* ---------------------------------------------------------------- view: skeleton and registration */
  function buildLayout(ctx) {
    var ui = S.ui = {}, E2 = E;
    ctx.topbar.textContent = ''; ctx.body.textContent = '';
    ctx.topbar.classList.add('mi-top');
    ctx.topbar.appendChild(BS.misc.title(t('te.title'), t('te.sub')));
    S.btn = {};
    ui.items = E2('div.te-list-items');
    var listNav = E2('nav.te-list.ns-panel', { 'aria-label': t('te.list.h') },
      E2('h2.te-h2', t('te.list.h')), ui.items,
      E2('div.te-list-act',
        E2('button.ns-btn.ns-btn-plate', { type: 'button', 'data-fk': 'dup', onclick: function () { duplicate(S.sel); } }, t('te.dup')),
        (S.btn.ren = E2('button.ns-btn.ns-btn-plate', { type: 'button', 'data-fk': 'ren', onclick: renameTheme }, t('te.rename'))),
        (S.btn.del = E2('button.ns-btn.ns-btn-plate', { type: 'button', 'data-fk': 'del', onclick: deleteTheme }, t('te.delete'))),
        (S.btn.reset = E2('button.ns-btn.ns-btn-plate', { type: 'button', 'data-fk': 'rst', onclick: resetTheme }, t('te.reset'))),
        E2('button.ns-btn.ns-btn-plate', { type: 'button', 'data-fk': 'exp', onclick: exportTheme }, t('te.export')),
        E2('label.ns-btn.ns-btn-plate.te-file', { 'data-fk': 'imp' }, t('te.import'),
          E2('input.te-fileinput', { type: 'file', accept: '.json,application/json', 'aria-label': t('te.import'),
            onchange: function (e) { importFile(e.target.files && e.target.files[0]); e.target.value = ''; } }))));
    S.ui.items = ui.items;
    ui.tabs = E2('div.te-tabs', { role: 'tablist', 'aria-label': t('te.tabs.h') });
    ui.imp = E2('div.te-impbox', { hidden: true });
    ui.panel = E2('div.te-panel.ns-scroll', { role: 'tabpanel', id: 'te-panel', tabindex: '-1' });
    ui.base = E2('span.te-prev-base', t('te.prev.base', { name: '' }));
    S.sum = E2('p.te-sum', { role: 'status', 'aria-live': 'polite', 'data-state': 'pass' });
    S.status = E2('span.te-status', { 'aria-live': 'polite' });
    S.btn.save = E2('button.ns-btn.ns-btn-primary', { type: 'button', 'data-fk': 'save', onclick: saveTheme }, t('te.save'));
    S.btn.revert = E2('button.ns-btn.ns-btn-plate', { type: 'button', 'data-fk': 'revert', onclick: revertTheme }, t('te.revert'));
    S.btn.use = E2('button.ns-btn.ns-btn-plate', { type: 'button', 'aria-pressed': 'false', 'data-fk': 'use', onclick: toggleUse }, t('te.use'));
    S.skel = E2('div.ns-skel.te-skel', { 'aria-hidden': 'true' });
    var edit = E2('section.te-edit.ns-panel', { 'aria-label': t('te.edit.h') }, ui.imp, ui.tabs, ui.panel);
    var prevBox = E2('section.te-prevbox.ns-panel', { 'aria-label': t('te.prev.h') },
      E2('div.te-prev-hd', E2('h2.te-h2', t('te.prev.h')), ui.base), S.skel, buildPreview(), S.sum);
    var foot = E2('div.te-foot', S.status, S.btn.revert, S.btn.save, S.btn.use);
    ctx.body.classList.add('te-body');
    ctx.body.appendChild(E2('div.te-root', E2('div.te-grid', listNav, edit, prevBox), foot));
    renderTabs();
  }

  BS.register('themes', {
    css: ['views/misc.css', 'views/misc-settings.css', 'views/themeeditor.css'], chrome: 'full',
    render: function (ctx) {
      var list = loadList(), q = ctx.params.get('tid'), active = BS.ls('theme-active');
      S = { ctx: ctx, list: list.map(function (x) { return x.id; }), saved: {}, drafts: {}, tab: 'colors', applied: null, pending: null, imp: null, rows: null, ui: {}, btn: {}, lastFails: -1 };
      list.forEach(function (x) { S.saved[x.id] = x; });
      S.applied = active && S.saved[active] ? active : null;
      S.sel = isBuiltin(q) || (q && S.saved[q]) ? q : (S.applied || BS.theme);
      buildLayout(ctx);
      S.ui.imp.hidden = true;
      rebuildAll();
      requestAnimationFrame(function () { if (S) paintPreview(); });
      var onChange = function (e) {
        var ch = (e.detail && e.detail.changed) || [];
        if (!S) return;
        if (ch.indexOf('lang') >= 0) {
          var sel = S.sel, tab = S.tab, pending = S.pending, imp = S.imp;
          S.ui = {}; S.btn = {}; S.skel = null; S.prev = null; S.rows = null;
          buildLayout(ctx); S.sel = sel; S.tab = tab; S.pending = pending; S.imp = imp; S.lastFails = -1;
          rebuildAll();
        } else if (ch.indexOf('theme') >= 0 || ch.indexOf('readingTheme') >= 0) {
          updateActions();
        }
      };
      doc.addEventListener('bs:change', onChange);
      S.cleanup = function () { doc.removeEventListener('bs:change', onChange); };
      BS.themeDebug = {
        state: function () { return { sel: S.sel, tab: S.tab, dirty: dirty(S.sel), applied: S.applied, list: S.list.slice(), draft: clone(cur()), pending: !!S.pending, summary: S.sum.textContent }; },
        select: select, setTab: setTab, effective: function () { return effColors(cur()); },
      };
    },
    destroy: function () {
      if (S && S.cleanup) S.cleanup();
      S = null; BS.themeDebug = null;
    },
  });

  /* ---------------------------------------------------------------- per-book reading theme: the reader panel's node */
  BS.bookTheme.panelNode = function (id, onReset) {
    var has = !!bookTheme.get(id), rem = bookTheme.remember(), book = BS.data.book(id);
    var btn = E('button.ns-btn.ns-btn-plate', { type: 'button', 'data-k': 'book-default', disabled: (!has || !rem) ? true : null,
      onclick: function () { bookTheme.reset(id); if (onReset) onReset(); announce(t('te.book.menu.done', { title: book ? book.title : '' })); } }, t('te.book.menu'));
    return E('div.rd-field', { 'data-k': 'book-theme' },
      E('h3.rd-ph', t('te.book.h')),
      E('p.rd-val', t(!rem ? 'te.book.none' : has ? 'te.book.on' : 'te.book.off')),
      btn);
  };
})();
