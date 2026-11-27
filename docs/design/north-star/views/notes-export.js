/* views/notes-export.js — Export formats: Markdown (Obsidian/Logseq compatible), JSON (canonical) and Readwise-compatible CSV.
   Pure functions: no DOM, no network; also loaded in Node (tools/test-notes.mjs). UI texts come via `opts.t` (BS.t); if absent the key is written.
   SECURITY (Markdown safety): the user's quote/note/title text is neutralized before it enters Markdown:
   raw HTML is escaped; link/embed/wikilink syntax, autolinks and dangerous schemes become plain text; line-start constructs (heading, list, ---, ===) are escaped;
   invisible and direction-changing Unicode characters (bidi, zero-width, tag characters) are removed. The ONLY link the app produces is the booksmith:// back link.
   CSV: against formula injection, a ' is prefixed to every cell that starts with = + - @. */
(function (root) {
  'use strict';
  var BS = root.BS || (root.BS = {});
  var APP_VERSION = '0.1.0';

  /* A format identifier (Readwise column names), not a word shown in headings/menus: capitalized from the lower-case list */
  var CSV_COLUMNS = 'highlight title author note location date'.split(' ').map(function (s) { return s.charAt(0).toUpperCase() + s.slice(1); });

  /* ---------------------------------------------------------------- neutralization */
  var INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}]/gu;
  function normalizeNewlines(s) { return String(s == null ? '' : s).replace(/\r\n?|\u2028|\u2029|\u0085/g, '\n'); }
  /* "Clean" text before escaping: only invisible characters dropped, line endings \n */
  function sanitize(s) { return normalizeNewlines(s).replace(INVISIBLE, ''); }

  /* Which dangerous patterns are present? (for the summary and the sample) */
  function detect(raw) {
    var s = normalizeNewlines(raw), k = [];
    if (INVISIBLE.test(s)) k.push('invisible'); INVISIBLE.lastIndex = 0;
    if (/[<>]/.test(s)) k.push('html');
    if (/\[\[/.test(s)) k.push('wikilink');
    if (/!\[/.test(s)) k.push('embed');
    if (/\]\s*\(|\[[^\]\n]*\]\s*\[/.test(s)) k.push('link');
    if (/\b[a-z][a-z0-9+.\-]*:\/\//i.test(s) || /\b(?:javascript|vbscript|data|file)\s*:/i.test(s) || /\bwww\./i.test(s) || /\S@\S/.test(s)) k.push('url');
    if (/(^|[\s(])#\S/m.test(s)) k.push('tag');
    if (/^\s{0,3}(?:#{1,6}(?:\s|$)|[-+*](?:\s|$)|\d{1,9}[.)]\s|-{3,}|={3,}|_{3,}|\*{3,}|~{3,}|`{3,}|\||=)/m.test(s)) k.push('structure');
    if (/%%|\{\{|\}\}|\(\(|\)\)|::|\$\$|==|~~/.test(s)) k.push('syntax');
    return k;
  }

  /* Inline + line-start escaping. The output appears as written (plain text) in Markdown/Obsidian/Logseq parsers.
     Order matters: first the user's backslashes are doubled, then come the escapes we add. */
  function escapeMd(raw) {
    var BSL = '\\', s = sanitize(raw);
    function pre(m) { return BSL + m; }                                                            // puts a backslash before the match
    function pair(m) { return BSL + m.charAt(0) + BSL + m.charAt(1); }                             // escapes a two-character marker at both characters
    s = s.replace(/\\/g, BSL + BSL);                                                               // 1. the user's backslash
    s = s.replace(/&(?=#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');           // 2. raw HTML and entities
    s = s.replace(/(\b[a-z][a-z0-9+.\-]*):(?=\/\/)/gi, function (m, a) { return a + BSL + ':'; });   // 3. scheme:// (https, file, booksmith...) does not become an autolink
    s = s.replace(/\b(javascript|vbscript|data|file)(\s*):/gi, function (m, a, sp) { return a + sp + BSL + ':'; });
    s = s.replace(/\bwww\./gi, function () { return 'www' + BSL + '.'; });
    s = s.replace(/(\S)@(?=\S)/g, function (m, a) { return a + BSL + '@'; });                       // e-mail autolink
    s = s.replace(/[`*_\[\]|]/g, pre);                                                             // 4. inline markers; [ ] kills links, embeds (![) and wikilinks ([[)
    s = s.replace(/\{\{|\}\}|\(\(|\)\)/g, pair);                                                   // Logseq/Obsidian embed and block reference
    s = s.replace(/~~|==|%%|\$\$/g, pair);                                                         // strikethrough, highlighting, comment, math
    s = s.replace(/::/g, ':' + BSL + ':');                                                         // Logseq property syntax
    s = s.replace(/(^|[\s(])#/gm, function (m, a) { return a + BSL + '#'; });                       // Obsidian tag and heading
    s = s.replace(/^(\s{0,3})([-+*])(?=\s|$)/gm, function (m, a, b) { return a + BSL + b; });       // 5. line start: list, setext line
    s = s.replace(/^(\s{0,3})(\d{1,9})([.)])(?=\s)/gm, function (m, a, n, d) { return a + n + BSL + d; });
    s = s.replace(/^(\s{0,3})([-_]{3,})/gm, function (m, a, b) { return a + BSL + b; });
    s = s.replace(/^(\s{0,3})=/gm, function (m, a) { return a + BSL + '='; });
    return s;
  }
  /* Neutralize: {text, kinds} */
  function neutralize(raw) { return { text: escapeMd(raw), kinds: detect(raw) }; }
  /* Reverse operation (for tests/display only): turns escaped text back into the visible plain text */
  function unescapeMd(s) {
    return String(s).replace(/\\\n/g, '\n').replace(/\\([!-\/:-@\[-`{-~])/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  /* Turns multi-line text into a Markdown paragraph: a single line break = hard line break (CommonMark: trailing backslash), a blank line = paragraph */
  function paragraphs(raw) {
    var lines = escapeMd(raw).split('\n'), out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i], next = lines[i + 1];
      out.push(line !== '' && next !== undefined && next !== '' ? line + '\\' : line);
    }
    return out.join('\n');
  }
  var DQ = String.fromCharCode(34);                                       // double quote (YAML, CSV)
  /* YAML double-quoted scalar (front matter): \ " and control characters are escaped; single line */
  function yamlStr(s) { return DQ + sanitize(s).replace(/\\/g, '\\\\').split(DQ).join(String.fromCharCode(92) + DQ).replace(/\n/g, '\\n').replace(/\t/g, '\\t') + DQ; }
  function safeTag(tag) { return String(tag).normalize().replace(/[^\p{L}\p{N}_\-]/gu, '').slice(0, 40); }

  /* ---------------------------------------------------------------- helpers */
  var hex = function (n) { return ('00000000' + (n >>> 0).toString(16)).slice(-8); };
  function contentHash(book) { var s = ''; for (var i = 0; i < 8; i++) s += hex(BS.hash(book.id + '|' + i)); return s; }    // FAKE: really BLAKE3
  function locatorOf(a, book) {
    var fmt = book.format, base;
    if (fmt === 'pdf') base = { v: 1, type: 'pdf', page: a.page, page_label: String(a.page), page_size: { w: 612, h: 792 }, rotation: 0 };
    else if (fmt === 'epub') {
      var ch = 2 * (1 + (BS.hash(a.chapter || 'x') % 40)), pr = Math.round(Math.min(1, a.page / Math.max(1, book.pages)) * 1000) / 1000;
      base = { v: 1, type: 'epub', cfi: 'epubcfi(/6/' + ch + '!/4/2/' + (2 * (1 + a.page % 9)) + '/1:' + (BS.hash(a.id) % 80) + ')', href: 'OEBPS/ch' + (ch < 20 ? '0' : '') + ch + '.xhtml', progression: pr };
    } else base = { v: 1, type: 'comic', page: a.page, page_size: { w: 1600, h: 2400 }, page_entry: ('000' + a.page).slice(-3) + '.jpg' };
    if (a.kind === 'region' && a.region) { base.region = { x: a.region.x, y: a.region.y, w: a.region.w, h: a.region.h }; base.quote = null; }
    else if (fmt === 'comic' || fmt === 'cbz' || fmt === 'cbr') base.quote = null;
    else { base.quote = a.quote || null; if (fmt === 'pdf') base.segments = [{ page: a.page, rects: [{ x: 0.12, y: 0.34, w: 0.4, h: 0.021 }] }]; base.prefix = ''; base.suffix = ''; }
    if (fmt === 'cbz' || fmt === 'cbr') base.type = 'comic';
    return base;
  }
  function bookExport(book) {
    return { id: book.id, content_hash: contentHash(book), file_name: slug(book.title, 60) + '.' + book.format, file_size: 120000 + (BS.hash(book.id) % 9000000), format: book.format, title: book.title, author: book.author, series: null, volume: null };
  }
  function slug(s, max) { return String(s).normalize().replace(/[\u0000-\u001F<>:\u0022\/\\|?*]/g, '').replace(/\s+/g, ' ').trim().slice(0, max || 80) || 'untitled'; }
  function date10(iso) { return String(iso).slice(0, 10); }
  function groupByBook(items, lookup) {
    var map = {}, order = [];
    items.forEach(function (a) { if (!map[a.book]) { map[a.book] = []; order.push(a.book); } map[a.book].push(a); });
    return order.map(function (id) { return { book: lookup(id), list: map[id] }; }).filter(function (g) { return g.book; })
      .sort(function (x, y) { return (BS.cmpTr || function (a, b) { return a < b ? -1 : 1; })(x.book.title, y.book.title); });
  }
  function byPosition(a, b) { return a.page - b.page || a.created_at.localeCompare(b.created_at); }
  var tt = function (opts) { return (opts && opts.t) || function (k) { return k; }; };

  /* ---------------------------------------------------------------- Markdown */
  /* Full percent-encoding for a link target. encodeURIComponent does not escape ( ) ! * ' characters; in CommonMark an unbalanced
     ')' in the target closes the link early. encUrl output keeps only [A-Za-z0-9._~-] and %XX (delimiters are added by the caller). */
  var PCT = { '!': '%21', '\'': '%27', '(': '%28', ')': '%29', '*': '%2A' };
  function encUrl(s) { return encodeURIComponent(s).replace(/[!'()*]/g, function (c) { return PCT[c]; }); }
  function mdForBook(g, opts) {
    var t = tt(opts), b = g.book, h = contentHash(b), out = [], items = g.list.slice().sort(byPosition), chap = {}, order = [];
    items.forEach(function (a) { var key = a.chapter || ('p' + a.page); if (!chap[key]) { chap[key] = { title: a.chapter || t('nx.md.page', { n: String(a.page) }), min: a.page, list: [] }; order.push(key); } chap[key].list.push(a); });
    order.sort(function (x, y) { return chap[x].min - chap[y].min; });
    out.push('---', 'title: ' + yamlStr(b.title), 'author: ' + yamlStr(b.author), 'format: ' + yamlStr(b.format), 'exported_at: ' + yamlStr(opts.exportedAt),
      'tags: [booksmith]', '---', '', '# ' + escapeMd(b.title), '', '*' + escapeMd(b.author) + '*', '');
    var escaped = [];
    order.forEach(function (key) {
      out.push('## ' + escapeMd(chap[key].title).replace(/\n/g, ' '), '');
      chap[key].list.forEach(function (a) {
        var info = [];
        if (a.kind === 'region') out.push('> [' + t('nx.md.region', { n: String(a.page) }) + ']', '');
        else if (a.quote) { out.push(escapeMd(a.quote).split('\n').map(function (l) { return l ? '> ' + l : '>'; }).join('\n'), ''); }
        if (a.note) out.push(paragraphs(a.note), '');
        var tags = a.tags.map(safeTag).filter(Boolean);
        info.push(t('nx.m.' + opts.meaning(a.color)), t('nx.md.page', { n: String(a.page) }), date10(a.created_at));
        if (a.anchor === 'orphaned') info.push(t('nx.md.orphaned'));
        var link = 'booksmith://open?book=' + encUrl('q:' + h.slice(0, 16)) + '&loc=' + encUrl(JSON.stringify(locatorOf(a, b)));
        out.push('*' + info.map(escapeMd).join(' · ') + '* · [' + escapeMd(t('nx.md.open')) + '](' + link + ')' + (tags.length ? '  \n' + t('nx.md.tags') + ' ' + tags.map(function (x) { return '#' + x; }).join(' ') : ''), '');
        var n = neutralizedKinds(a); if (n.length) escaped.push({ id: a.id, kinds: n });
      });
    });
    return { name: slug(b.title, 80) + '.md', text: out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '') + '\n', escaped: escaped, book: b.id, notes: items.length };
  }
  function neutralizedKinds(a) { var k = detect(a.quote).concat(detect(a.note)); return k.filter(function (x, i) { return k.indexOf(x) === i; }); }

  /* ---------------------------------------------------------------- JSON (canonical) */
  function jsonFor(items, lookup, opts) {
    var groups = groupByBook(items, lookup), books = groups.map(function (g) { return bookExport(g.book); }), byId = {};
    books.forEach(function (b) { byId[b.id] = b; });
    var progress = groups.map(function (g) {
      var b = g.book, loc = locatorOf({ id: b.id, kind: 'highlight', page: b.page || 1, chapter: '', quote: '' }, b); delete loc.quote; delete loc.segments; delete loc.prefix; delete loc.suffix;
      return { book_id: b.id, locator: loc, anchored_hash: byId[b.id].content_hash, percent: b.progress, page_label: String(b.page || 1), updated_at: (b.lastOpened || opts.exportedAt.slice(0, 10)) + 'T09:00:00Z' };
    });
    var anns = [];
    groups.forEach(function (g) {
      g.list.slice().sort(byPosition).forEach(function (a) {
        anns.push({ id: a.id, book_id: g.book.id, kind: a.kind === 'highlight' ? 'highlight' : a.kind, locator: locatorOf(a, g.book),
          anchored_hash: a.anchor === 'check' ? contentHash({ id: g.book.id + '#old' }) : byId[g.book.id].content_hash, quote: a.quote || null, note: a.note || null, color: a.color, style: 'marker',
          tags: a.tags.slice(), anchor_state: a.anchor === 'check' ? 'ok' : a.anchor, created_at: a.created_at, updated_at: a.updated_at, deleted_at: a.deleted_at || null });
      });
    });
    var doc = { schema: 'booksmith.export', version: 1, exported_at: opts.exportedAt, app_version: APP_VERSION, books: books, progress: progress, annotations: anns,
      shelves: [], book_shelves: [], book_preferences: [], series_progress: [], reading_sessions: [], settings: [] };
    return { name: 'booksmith-notes-' + opts.exportedAt.slice(0, 10) + '.json', text: JSON.stringify(doc, null, 2) + '\n', doc: doc, notes: anns.length, books: books.length };
  }

  /* ---------------------------------------------------------------- Readwise-compatible CSV */
  function csvCell(v) {
    var s = String(v == null ? '' : v).replace(/\r\n?|\n/g, '\n');
    if (/^[=+\-@\t\r]/.test(s)) s = String.fromCharCode(39) + s;                              // formula injection (OWASP CSV injection)
    return /[,\n\u0022]/.test(s) ? DQ + s.split(DQ).join(DQ + DQ) + DQ : s;
  }
  function csvFor(items, lookup, opts) {
    var t = tt(opts), rows = [CSV_COLUMNS.map(csvCell).join(',')], groups = groupByBook(items, lookup), n = 0;
    groups.forEach(function (g) {
      g.list.slice().sort(byPosition).forEach(function (a) {
        var hl = a.quote || ('[' + t(a.kind === 'region' ? 'nx.md.region' : 'nx.md.pagenote', { n: String(a.page) }) + ']');
        rows.push([hl, g.book.title, g.book.author, a.note, a.page, a.created_at.replace('T', ' ').replace(/Z$/, '').slice(0, 19)].map(csvCell).join(',')); n++;
      });
    });
    return { name: 'booksmith-highlights-' + opts.exportedAt.slice(0, 10) + '.csv', text: rows.join('\r\n') + '\r\n', notes: n, books: groups.length };
  }

  /* ---------------------------------------------------------------- ZIP (storage only; for multi-book Markdown) */
  var CRC = null;
  function crc32(bytes) {
    if (!CRC) { CRC = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; } }
    var crc = 0xFFFFFFFF; for (var i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 255] ^ (crc >>> 8); return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStore(files, isoDate) {
    var enc = new TextEncoder(), parts = [], central = [], offset = 0, d = new Date(isoDate), dosT = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), dosD = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
    files.forEach(function (f) {
      var name = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data);
      var lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true); lh.setUint16(10, dosT, true); lh.setUint16(12, dosD, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      var ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, dosT, true); ch.setUint16(14, dosD, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    });
    var cdSize = central.reduce(function (s, p) { return s + p.length; }, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [new Uint8Array(end.buffer)]), { type: 'application/zip' });
  }
  function uniqueNames(files) { var seen = {}; files.forEach(function (f) { var base = f.name.replace(/\.md$/, ''), n = base, i = 2; while (seen[n.toLowerCase()]) n = base + ' (' + (i++) + ')'; seen[n.toLowerCase()] = 1; f.name = n + '.md'; }); return files; }

  /* ---------------------------------------------------------------- entry point */
  /* build(fmt, items, lookup, opts) -> { files:[{name,text}], name, text (first file or single file), mime, notes, books, escaped:[{id,kinds}], zip:boolean }
     opts: { exportedAt, t, meaning(color) } */
  function build(fmt, items, lookup, opts) {
    opts = opts || {}; opts.exportedAt = opts.exportedAt || (BS.data && BS.data.today ? BS.data.today + 'T12:00:00Z' : '2026-10-28T12:00:00Z'); opts.meaning = opts.meaning || function (c) { return (BS.notesData && BS.notesData.MEANING[c]) || c; };
    if (fmt === 'json') { var j = jsonFor(items, lookup, opts); return { files: [{ name: j.name, text: j.text }], name: j.name, mime: 'application/json', notes: j.notes, books: j.books, escaped: [], zip: false, doc: j.doc }; }
    if (fmt === 'csv') { var c = csvFor(items, lookup, opts); return { files: [{ name: c.name, text: c.text }], name: c.name, mime: 'text/csv', notes: c.notes, books: c.books, escaped: [], zip: false, bom: true }; }
    var groups = groupByBook(items, lookup), files = uniqueNames(groups.map(function (g) { return mdForBook(g, opts); })), esc = [];
    files.forEach(function (f) { esc = esc.concat(f.escaped); });
    var zip = files.length > 1;
    return { files: files, name: zip ? 'booksmith-notes-' + opts.exportedAt.slice(0, 10) + '.zip' : (files[0] ? files[0].name : 'notes.md'), mime: zip ? 'application/zip' : 'text/markdown', notes: files.reduce(function (s, f) { return s + f.notes; }, 0), books: files.length, escaped: esc, zip: zip };
  }
  /* Blob to download (browser): Markdown single file, multiple books -> ZIP; UTF-8 BOM for CSV (Turkish letters in Excel) */
  function toBlob(res, opts) {
    if (res.zip) return zipStore(res.files, opts && opts.exportedAt || '2026-10-28T12:00:00Z');
    var text = res.files[0] ? res.files[0].text : '';
    return new Blob([res.bom ? '\uFEFF' + text : text], { type: res.mime + ';charset=utf-8' });
  }

  BS.notesExport = { FORMATS: ['markdown', 'json', 'csv'], build: build, toBlob: toBlob, neutralize: neutralize, escape: escapeMd, unescape: unescapeMd, sanitize: sanitize, detect: detect, locatorOf: locatorOf, contentHash: contentHash, zipStore: zipStore, crc32: crc32, csvCell: csvCell, safeTag: safeTag, CSV_COLUMNS: CSV_COLUMNS, APP_VERSION: APP_VERSION };
  if (typeof module === 'object' && module.exports) module.exports = BS.notesExport;
})(typeof self !== 'undefined' ? self : this);
