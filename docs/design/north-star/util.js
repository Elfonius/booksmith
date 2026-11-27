/* util.js — BS namespace, Turkish folding, sort key, formatters, small DOM helpers.
   Classic script (works under file://). Can also be loaded in Node: tools/test-fold.mjs. */
(function (root) {
  'use strict';
  var BS = root.BS || (root.BS = {});

  /* fold(s): the single source of truth for search: NFC -> I-dotted/I/dotless-i -> i -> lower case -> NFD + strip marks -> collapse whitespace.
     toLocaleLowerCase('tr') is not enough: it is language-dependent and does not reduce s-cedilla/c-cedilla/g-breve/o-umlaut/u-umlaut to the base letter. */
  function fold(s) {
    s = String(s == null ? '' : s).normalize('NFC');
    s = s.replace(/[İIı]/g, 'i');     // I-dotted (U+0130), I, dotless-i (U+0131)
    s = s.toLowerCase();
    s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
    return s.replace(/\s+/g, ' ').trim();
  }

  /* sortKey(s): Turkish alphabet order. It is SEPARATE from fold: the letters c-cedilla, g-breve, dotless-i, o-umlaut, s-cedilla, u-umlaut keep their own weight. */
  var TR_ALPHA = 'abcçdefgğhıijklmnoöpqrsştuüvwxyz';
  var TR_WEIGHT = {};
  for (var i = 0; i < TR_ALPHA.length; i++) TR_WEIGHT[TR_ALPHA.charAt(i)] = String.fromCharCode(0x100 + i);
  function trLower(s) { return s.replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase(); }
  function sortKey(s) {
    s = trLower(String(s == null ? '' : s).normalize('NFC'));
    var out = '';
    for (var k = 0; k < s.length; k++) {
      var ch = s.charAt(k);
      if (TR_WEIGHT[ch]) { out += TR_WEIGHT[ch]; continue; }
      var base = ch.normalize('NFD').replace(/[̀-ͯ]/g, ''); // accent that is not Turkish -> base letter (a-circumflex -> a, e-acute -> e)
      out += TR_WEIGHT[base] || base;
    }
    return out;
  }
  function cmpTr(a, b) {
    var ka = sortKey(a), kb = sortKey(b);
    if (ka !== kb) return ka < kb ? -1 : 1;
    var la = trLower(String(a)), lb = trLower(String(b));         // on a tie, the original text (lower case first)
    if (la !== lb) return la < lb ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  /* Deterministic pseudo-randomness (cover choice, stress data of 300 books) */
  function hash(str) { var h = 2166136261; str = String(str); for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  BS.fold = fold; BS.sortKey = sortKey; BS.cmpTr = cmpTr; BS.hash = hash; BS.rng = rng;

  if (typeof document === 'undefined') { if (typeof module === 'object') module.exports = BS; return; }

  /* ---- DOM helper: el('div.cls#id', {attr}, child...) — text is always textContent/TextNode (no HTML injection) ---- */
  var selCache = {};
  function parseSel(sel) {
    var c = selCache[sel]; if (c) return c;
    var m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(sel || 'div'), cls = [], id = '';
    (m[2].match(/[.#][\w-]+/g) || []).forEach(function (t) { if (t.charAt(0) === '.') cls.push(t.slice(1)); else id = t.slice(1); });
    return (selCache[sel] = { tag: m[1] || 'div', cls: cls.join(' '), id: id });
  }
  function el(sel, attrs) {
    var p = parseSel(sel), n = document.createElement(p.tag);
    if (p.cls) n.className = p.cls; if (p.id) n.id = p.id;
    var kids = Array.prototype.slice.call(arguments, 1);
    if (attrs && typeof attrs === 'object' && !(attrs instanceof Node) && !Array.isArray(attrs)) {
      kids.shift();
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k]; if (v == null || v === false) return;
        if (k === 'style' && typeof v === 'object') Object.keys(v).forEach(function (p) { if (p.indexOf('--') === 0) n.style.setProperty(p, v[p]); else n.style[p] = v[p]; });
        else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
        else if (k === 'text') n.textContent = v;
        else n.setAttribute(k, v === true ? '' : v);
      });
    }
    (function add(list) { list.forEach(function (c) { if (c == null || c === false) return; if (Array.isArray(c)) add(c); else n.appendChild(c instanceof Node ? c : document.createTextNode(String(c))); }); })(kids);
    return n;
  }
  BS.el = el;

  /* ---- Intl formatters (language from BS.lang; dates/numbers always via Intl) ---- */
  function lang() { return BS.lang || 'en'; }
  BS.fmt = {
    num: function (n) { return new Intl.NumberFormat(lang()).format(n); },
    pct: function (p) { return new Intl.NumberFormat(lang(), { style: 'percent', maximumFractionDigits: 0 }).format(p); },
    date: function (iso) { return new Intl.DateTimeFormat(lang(), { dateStyle: 'medium' }).format(new Date(iso)); },
    /* Reading time, SINGLE source: short unit (narrow becomes ambiguous in TR, like "146s 34d"). EN "146 hr 34 min", TR "146 sa 34 dk". */
    duration: function (min) {
      var h = Math.floor(min / 60), m = Math.round(min % 60), L = lang();
      var f = function (v, unit) { return new Intl.NumberFormat(L, { style: 'unit', unit: unit, unitDisplay: 'short' }).format(v); };
      return h ? (m ? f(h, 'hour') + ' ' + f(m, 'minute') : f(h, 'hour')) : f(m, 'minute');
    },
    rel: function (iso) { // "today" = BS.data.today (fixed in the prototype: deterministic screenshots)
      var today = new Date((BS.data && BS.data.today) || Date.now()), d = Math.round((new Date(iso) - today) / 864e5), r = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' });
      if (d > -7) return r.format(d, 'day');
      if (d > -60) return r.format(Math.round(d / 7), 'week');
      if (d > -540) return r.format(Math.round(d / 30), 'month');
      return r.format(Math.round(d / 365), 'year');
    },
  };
})(typeof self !== 'undefined' ? self : this);
