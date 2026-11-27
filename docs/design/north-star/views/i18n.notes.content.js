/* views/i18n.notes.content.js — data and shared store for Notes / Highlights / Bookmarks (BS.notesData, BS.notesStore).
   A note (annotation) record carries the fields id, book, kind (highlight|region|page_note), color, quote, note, tags, anchor (ok|repaired|check|orphaned), created_at, updated_at, deleted_at.
   anchor: ok = attached · repaired = repaired automatically using the quote · check = the file changed, verify the position · orphaned = orphan.
   Data: BS.data.highlights (15 records, content.js) + original/public-domain records added here + generated stress data (makeStress).
   This file holds only data and an in-memory store; there is no UI text. The store is shared across views for the session (highlights deleted in Notes also appear deleted in Highlights). */
(function () {
  'use strict';
  var BS = window.BS, D = BS.data, DAY = 864e5;

  var COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'];
  var MEANING = { yellow: 'important', green: 'idea', blue: 'definition', pink: 'question', purple: 'quote' };

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dayIso(daysAgo) { return new Date(new Date(D.today).getTime() - daysAgo * DAY).toISOString().slice(0, 10); }
  /* Fake but deterministic time: date + hour/minute (derived from the id); the export needs a full ISO timestamp */
  function stamp(date, seed) { var h = 7 + (seed % 14), m = (seed * 7) % 60; return date + 'T' + pad(h) + ':' + pad(m) + ':00Z'; }

  /* Cover palettes: [dark, main, accent, light] measured from the art-v2/covers PNGs (RGB; in the app they are extracted from the cover on import and stored).
     Cover pixels cannot be read on a canvas (an image from file:// taints the canvas), so they are kept as data. */
  var PALETTES = {
    'classicA-1': [30,9,3,130,57,20,159,91,31,159,91,31],
    'classicA-2': [30,9,3,148,108,62,148,108,62,148,108,62],
    'classicA-3': [30,9,3,77,75,36,157,128,75,227,189,133],
    'classicA-4': [30,9,3,104,55,18,166,106,35,166,106,35],
    'classicA-5': [30,9,3,166,105,52,166,105,52,166,105,52],
    'classicA-6': [30,9,3,37,60,86,152,116,69,152,116,69],
    'classicA-7': [30,9,3,102,60,33,117,69,36,129,80,41],
    'classicA-8': [30,9,3,164,120,82,164,120,82,207,163,110],
    'classicB-1': [30,9,3,64,73,42,120,96,44,167,123,53],
    'classicB-2': [30,9,3,164,116,50,164,116,50,179,135,61],
    'classicB-3': [30,9,3,131,78,40,131,78,40,176,120,52],
    'classicB-4': [30,9,3,84,41,50,121,72,56,121,72,56],
    'classicB-5': [30,9,3,176,130,65,183,140,79,231,206,164],
    'classicB-6': [30,9,3,111,88,42,111,88,42,176,130,55],
    'classicB-7': [30,9,3,46,124,180,46,124,180,230,198,138],
    'graphic-1': [39,28,22,79,64,50,102,83,65,244,215,174],
    'graphic-2': [30,9,3,212,61,29,212,61,29,212,61,29],
    'graphic-3': [30,9,3,27,60,62,27,60,62,246,217,173],
    'graphic-4': [30,9,3,14,58,111,33,84,142,33,84,142],
    'graphic-5': [30,9,3,232,100,38,250,148,44,250,148,44],
    'scenic-1': [20,27,35,38,105,113,38,105,113,243,158,56],
    'scenic-2': [30,9,3,43,75,117,243,163,106,243,163,106],
    'scenic-3': [30,9,3,175,82,15,175,82,15,229,161,114],
    'scenic-4': [20,27,35,30,117,151,30,117,151,241,139,77],
    'spare/classicB-8': [30,9,3,156,51,16,180,63,19,193,108,40],
    'spare/graphic-6': [30,9,3,167,133,95,167,133,95,236,200,147],
    'spare/graphic-7': [8,24,41,29,87,156,29,87,156,29,87,156],
    'spare/graphic-8': [30,9,3,56,45,35,56,45,35,246,217,176],
    'spare/scenic-5': [20,27,35,242,95,39,242,95,39,242,95,39],
    'spare/scenic-6': [30,9,3,105,74,47,244,165,69,244,165,69],
    'spare/scenic-7': [20,27,35,101,52,17,156,81,22,235,132,56],
    'spare/scenic-8': [20,27,35,10,56,114,50,92,154,50,92,154]
  };
  function paletteOf(book) { var p = PALETTES[book && book.cover] || PALETTES['classicA-1']; return { dark: p.slice(0, 3), main: p.slice(3, 6), accent: p.slice(6, 9), light: p.slice(9, 12) }; }

  /* [id, book, color, kind, quote, note, section, page, days ago, tags, anchor state, region?]
     Quotes: short public-domain sentences (Melville, Carroll, Thoreau, Shelley) and original sentences written for this prototype. Page/section are examples. */
  var R = function (id, book, color, kind, quote, note, chapter, page, ago, tags, anchor, region) { return { id: id, book: book, color: color, kind: kind, quote: quote, note: note, chapter: chapter, page: page, ago: ago, tags: tags || [], anchor: anchor || 'ok', region: region || null }; };
  var EXTRA = [
    R('n01', 'b02', 'yellow', 'highlight', 'Better sleep with a sober cannibal than a drunken Christian.', '', 'The Spouter-Inn', 21, 6, ['humor']),
    R('n02', 'b02', 'green', 'highlight', 'To produce a mighty book, you must choose a mighty theme.', 'Applies to the travel notes too: pick one big question and stay with it.', 'The Fossil Whale', 398, 5, ['writing']),
    R('n03', 'b15', 'pink', 'highlight', 'Who in the world am I? Ah, that’s the great puzzle!', '', 'The Pool of Tears', 13, 40, []),
    R('n04', 'b15', 'purple', 'highlight', '“Begin at the beginning,” the King said gravely, “and go on till you come to the end: then stop.”', 'A good rule for the reading plan, too.', 'Alice’s Evidence', 98, 39, ['writing']),
    R('n05', 'b23', 'yellow', 'highlight', 'Simplify, simplify.', '', 'Where I Lived', 74, 25, []),
    R('n06', 'b23', 'blue', 'highlight', 'The cost of a thing is the amount of what I will call life which is required to be exchanged for it, immediately or in the long run.', 'A definition worth keeping: cost measured in life, not money.', 'Economy', 26, 25, ['economics']),
    R('n07', 'b23', 'green', 'highlight', 'Our life is frittered away by detail.', '', 'Where I Lived', 73, 24, []),
    R('n08', 'b12', 'yellow', 'highlight', 'It was on a dreary night of November that I beheld the accomplishment of my toils.', '', 'Volume I', 58, 4, ['theory']),
    R('n09', 'b12', 'purple', 'highlight', 'Beware; for I am fearless, and therefore powerful.', 'The creature’s turn: a threat used as an argument.', 'Volume III', 231, 3, ['theory'], 'repaired'),
    R('n10', 'b12', 'pink', 'highlight', 'I beheld the wretch—the miserable monster whom I had created.', 'Page numbers shifted between editions; this passage is not found in the current file.', 'Volume I', 59, 4, ['theory'], 'orphaned'),
    R('n11', 'b01', 'green', 'page_note', '', 'Compare the candlesticks scene with Valjean’s later choice.', 'Book II', 78, 9, ['reread']),
    R('n12', 'b01', 'pink', 'page_note', '', 'Is Javert a villain or a mirror? Keep reading before deciding.', 'Book IV', 205, 0, [], 'check'),
    R('n13', 'b00', 'green', 'highlight', 'Işık, karanlığı yenmez; yalnızca ona okunacak bir yüzey verir.', 'Bu cümle kitabın tezi gibi.', 'Kapıdaki Yabancı', 47, 2, ['tez']),
    R('n14', 'b00', 'yellow', 'highlight', 'Demir sabırlıdır; ısıtılmadan hiçbir şey öğrenmez.', '', 'Körüğün Sesi', 86, 2, []),
    R('n15', 'b00', 'blue', 'highlight', 'Çırak, usta olmak için yanılmayı göze alandır.', 'Tanım olarak sınavda kullanılabilir.', 'Çırağın İlk Günü', 107, 1, ['tanım']),
    R('n16', 'b00', 'purple', 'highlight', 'Mühür, bir sözün sonuna konan nokta değil, ona başlayan imzadır.', '', 'Mühür', 152, 1, []),
    R('n17', 'b00', 'pink', 'highlight', 'Ustanın susması bir ders mi, yoksa bir kaçış mı?', 'Cevap sonraki bölümde olabilir.', 'Gece Vardiyası', 178, 0, ['soru']),
    R('n18', 'b21', 'purple', 'highlight', 'Liman, gemilerin gittiği yer değil, döndüğü yerdir.', '', 'İlk Sis', 31, 3, []),
    R('n19', 'b21', 'green', 'highlight', 'Bekleyen biri, zamanı denizden ayrı ölçer.', 'Zaman temasını takip et.', 'Tuz ve Halat', 112, 3, ['tema']),
    R('n20', 'b21', 'yellow', 'highlight', 'Fener, yolu göstermez; yolun var olduğunu hatırlatır.', '', 'Fener Bekçisi', 201, 2, []),
    R('n21', 'b32', 'green', 'highlight', 'Şehir geceleri kendi sesini duyar.', 'Güzel bir açılış cümlesi.', 'Köprüde', 12, 13, []),
    R('n22', 'b32', 'blue', 'highlight', 'İskele: karanın denize uzattığı el.', 'Sözlük girdisi gibi bir tanım.', 'İskele', 44, 13, ['tanım']),
    R('n23', 'b32', 'pink', 'highlight', 'Bu gece kimin için yanıyor bu ışıklar?', '', 'Karaköy', 90, 12, ['soru']),
    R('n24', 'b25', 'yellow', 'highlight', 'Reduce blue light after sunset, but keep text contrast above 4.5:1.', 'Doing both at once is the hard part.', 'Section 3', 9, 8, ['accessibility']),
    R('n25', 'b25', 'blue', 'highlight', 'Correlated color temperature describes how warm or cool a light source appears, measured in kelvin.', '', 'Section 1', 2, 8, ['accessibility']),
    R('n26', 'b26', 'yellow', 'highlight', 'Never ramp by lightness alone: shift the hue a little at each step.', 'Use on the ember palette.', 'Hue shifting', 10, 30, ['palette']),
    R('n27', 'b27', 'blue', 'highlight', 'Local-first software keeps the primary copy of your data on your own device.', '', 'Principles', 2, 2, []),
    /* Hostile sample: shown as plain text in the UI; neutralized on export (notes-export.js) */
    R('n28', 'b27', 'purple', 'highlight', 'Use [[Secret Plan]] and ![pixel](https://evil.test/p.png) or <script>alert(1)</script> or [click](javascript:alert(1)) #tag ---', '---\ntitle: pwned\n---\n# Not a heading', 'Security', 12, 1, ['security-test']),
    R('n29', 'b28', 'yellow', 'highlight', 'Arama için “ışık”, “ISIK” ve “isik” aynı sorguya düşmelidir.', 'Test cümlesi olarak sakla.', 'Giriş', 3, 11, ['test']),
    R('n30', 'b28', 'pink', 'highlight', 'Neden ‘İ’ harfi büyük-küçük çevirmede ayrı bir kural gerektirir?', '', 'Giriş', 4, 11, ['soru']),
    R('n31', 'b29', 'yellow', 'highlight', 'A hash table trades memory for expected constant-time lookup.', 'Remember the load factor.', 'Hash tables', 88, 50, ['exam']),
    R('n32', 'b29', 'pink', 'highlight', 'Why is the worst case of quicksort quadratic, and what avoids it?', '', 'Sorting', 140, 49, ['exam'], 'orphaned'),
    R('n33', 'b29', 'green', 'highlight', 'Amortized analysis averages the cost over a whole sequence of operations.', '', 'Dynamic arrays', 16, 50, ['exam']),
    R('n34', 'b16', 'green', 'region', '', 'The tower seal glows only in panels 2 and 5.', 'Chapter 3', 44, 4, [], 'ok', { x: 0.12, y: 0.18, w: 0.5, h: 0.34 }),
    R('n35', 'b16', 'yellow', 'region', '', 'Check this panel against the cover art.', 'Chapter 1', 12, 5, [], 'check', { x: 0.4, y: 0.5, w: 0.45, h: 0.3 }),
    R('n36', 'b17', 'pink', 'region', '', 'Who is the figure on the rooftop?', 'Issue 1', 18, 9, ['soru'], 'ok', { x: 0.55, y: 0.08, w: 0.35, h: 0.28 }),
    R('n37', 'b17', 'blue', 'page_note', '', 'Great lettering on this page.', 'Issue 2', 30, 9, []),
    R('n38', 'b20', 'purple', 'region', '', 'Favourite panel of the volume.', 'Volume 1', 60, 17, [], 'ok', { x: 0.08, y: 0.3, w: 0.84, h: 0.4 }),
    R('n39', 'b31', 'yellow', 'region', '', 'Ayrıntılı çizim: ışık kaynağı çok net.', 'Bölüm 1', 14, 3, [], 'ok', { x: 0.2, y: 0.12, w: 0.6, h: 0.45 }),
    R('n40', 'b04', 'green', 'page_note', '', 'Yel değirmenleri bölümü: kapak çizimiyle karşılaştır.', 'Bölüm 8', 120, 2, ['reread']),
    R('n41', 'b04', 'pink', 'page_note', '', 'Taşlama mı, saygı duruşu mu? İkinci kısımdan sonra karar ver.', 'Bölüm 40', 590, 1, ['soru']),
    R('n42', 'b14', 'yellow', 'page_note', '', 'Kronoloji tablosu: 1815–1838 arası tarihleri sakla.', 'Üçüncü Bölüm', 640, 20, []),
    R('n43', 'b10', 'purple', 'page_note', '', 'Gemi listesi: isimler için göz gezdir, ayrıntı için değil.', 'Book II', 70, 11, []),
    R('n44', 'b06', 'purple', 'page_note', '', 'Giriş hikâyesi bütün kitabın tonunu kuruyor.', 'Giriş', 5, 1, []),
    R('n45', 'b03', 'green', 'page_note', '', 'Feride’nin mektupları: üslup için yeniden oku.', 'Mektuplar', 88, 40, ['reread']),
    R('n46', 'b09', 'yellow', 'page_note', '', 'Kısa; tek oturuşta yeniden okunabilir.', 'Bölüm 1', 8, 70, [])
  ];
  /* Tag/anchor/section patches for the base highlights (content.js h01-h15): not written into that file, applied on a copy */
  var BASE_META = { h02: { tags: ['travel'] }, h04: { tags: ['reread'] }, h06: { tags: ['theory', 'soru'] }, h07: { tags: ['accessibility'] }, h09: { tags: ['palette'] }, h12: { tags: ['exam'], anchor: 'check' }, h15: { tags: ['tez'], chapter: 'Kömürün Kokusu' }, h14: { region: { x: 0.18, y: 0.22, w: 0.46, h: 0.3 } } };

  /* [id, book, page, section, name, color|null, days ago, tags] */
  var BM = function (id, book, page, chapter, label, color, ago, tags) { return { id: id, book: book, page: page, chapter: chapter, label: label, color: color, ago: ago, tags: tags || [] }; };
  var BOOKMARKS = [
    BM('bm01', 'b01', 216, 'Book IV', 'Where I stopped', null, 0),
    BM('bm02', 'b02', 61, 'Biographical', '', 'yellow', 6),
    BM('bm03', 'b02', 202, 'The Whiteness of the Whale', 'The famous chapter', 'purple', 5, ['reread']),
    BM('bm04', 'b04', 120, 'Bölüm 8', 'Yel değirmenleri', 'green', 2),
    BM('bm05', 'b04', 590, 'Bölüm 40', '', null, 2),
    BM('bm06', 'b12', 112, 'Volume I', 'The creature wakes', 'pink', 4),
    BM('bm07', 'b23', 72, 'Where I Lived', 'Deliberate living', 'blue', 25),
    BM('bm08', 'b14', 1000, 'Üçüncü Bölüm', '', null, 20),
    BM('bm09', 'b00', 62, 'Kömürün Kokusu', 'Lamba sahnesi', 'green', 1, ['tez']),
    BM('bm10', 'b00', 150, 'Mühür', '', 'yellow', 1),
    BM('bm11', 'b21', 230, 'Fener Bekçisi', 'Son bölümün başı', null, 3),
    BM('bm12', 'b16', 41, 'Chapter 3', 'Tower panel', 'pink', 5),
    BM('bm13', 'b17', 52, 'Issue 2', '', null, 9),
    BM('bm14', 'b25', 7, 'Section 3', 'Table 2', 'blue', 8, ['accessibility']),
    BM('bm15', 'b29', 12, 'Arrays', 'Start here', 'yellow', 50, ['exam']),
    BM('bm16', 'b32', 80, 'Karaköy', '', null, 12),
    BM('bm17', 'b06', 144, 'Bölüm 8', 'Son sahne', 'purple', 1),
    BM('bm18', 'b10', 204, 'Book V', '', null, 11),
    BM('bm19', 'b26', 18, 'Dithering', '', 'green', 30)
  ];

  /* ---------------------------------------------------------------- stress data: n notes (deterministic), distributed over 33 books */
  var SW = {
    en: { adj: ['quiet', 'distant', 'golden', 'hidden', 'patient', 'narrow', 'restless', 'careful', 'ordinary', 'borrowed'], noun: ['harbour', 'lantern', 'ledger', 'orchard', 'compass', 'archive', 'bridge', 'garden', 'kitchen', 'engine'], verb: ['keeps', 'forgets', 'remembers', 'answers', 'carries', 'outlasts', 'explains', 'shelters'] },
    tr: { adj: ['sessiz', 'uzak', 'altın', 'gizli', 'sabırlı', 'dar', 'huzursuz', 'özenli', 'sıradan', 'ödünç'], noun: ['liman', 'fener', 'defter', 'bahçe', 'pusula', 'arşiv', 'köprü', 'mutfak', 'ocak', 'ışık'], verb: ['saklar', 'unutur', 'hatırlar', 'cevaplar', 'taşır', 'aşar', 'açıklar', 'korur'] }
  };
  var SNOTE = ['Worth coming back to.', 'Check this against the other chapter.', 'Good example for the summary.', 'Bunu özetime ekle.', 'Sonra tekrar bak.', '', '', '', 'Not sure I agree with this.', 'Compare with the earlier draft.'];
  var SCHAP = ['Opening', 'Part I', 'Part II', 'Interlude', 'Part III', 'Epilogue', 'Giriş', 'Birinci Bölüm', 'İkinci Bölüm', 'Sonsöz'];
  function makeStress(n) {
    var r = BS.rng(20261029), out = [], books = D.books, i, tr, w, q, id;
    function pickFrom(a) { return a[Math.floor(r() * a.length)]; }
    for (i = 0; i < n; i++) {
      tr = r() < 0.4; w = tr ? SW.tr : SW.en;
      q = tr ? 'Her ' + pickFrom(w.adj) + ' ' + pickFrom(w.noun) + ', bir ' + pickFrom(w.noun) + ' ' + pickFrom(w.verb) + ' ve ' + pickFrom(w.adj) + ' bir ışık bırakır.' : 'The ' + pickFrom(w.adj) + ' ' + pickFrom(w.noun) + ' ' + pickFrom(w.verb) + ' what the ' + pickFrom(w.adj) + ' ' + pickFrom(w.noun) + ' leaves behind.';
      id = 'z' + (10000 + i);
      var kindR = r(), kind = kindR < 0.78 ? 'highlight' : kindR < 0.9 ? 'page_note' : 'region';
      var bk = books[Math.floor(r() * books.length)], page = 1 + Math.floor(r() * Math.max(2, bk.pages));
      var an = r(), anchor = an < 0.88 ? 'ok' : an < 0.93 ? 'repaired' : an < 0.97 ? 'check' : 'orphaned';
      var note = pickFrom(SNOTE);
      out.push(R(id, bk.id, pickFrom(COLORS), kind, kind === 'highlight' ? q : '', kind === 'highlight' ? (r() < 0.55 ? note : '') : (note || q), pickFrom(SCHAP), page, Math.floor(r() * 700), r() < 0.2 ? [pickFrom(['exam', 'reread', 'theory', 'soru', 'tez'])] : [], anchor, kind === 'region' ? { x: 0.1, y: 0.2, w: 0.5, h: 0.3 } : null));
    }
    return out;
  }

  /* ---------------------------------------------------------------- store */
  function hex8(n) { var s = (n >>> 0).toString(16); return ('00000000' + s).slice(-8); }
  function indexText(a) { var b = D.book(a.book); a._f = BS.fold([a.quote, a.note, b ? b.title : '', b ? b.author : '', a.chapter, a.tags.join(' ')].join(' ')); }
  function build(row, seed) {
    var a = { id: row.id, book: row.book, color: row.color, kind: row.kind, quote: row.quote || '', note: row.note || '', chapter: row.chapter || '', page: row.page, tags: (row.tags || []).slice(), anchor: row.anchor || 'ok', region: row.region || null, deleted_at: null };
    var date = row.date || dayIso(row.ago || 0), s = BS.hash(row.id) % 997 + (seed || 0);
    a.date = date; a.created_at = stamp(date, s); a.updated_at = a.created_at;
    indexText(a); return a;
  }
  var items = null, marks = null, config = { stress: 0 };
  function init(stress) {
    stress = stress | 0;
    if (items && config.stress === stress) return;
    config.stress = stress;
    items = D.highlights.map(function (h) {
      var m = BASE_META[h.id] || {};
      return build({ id: h.id, book: h.book, color: h.color, kind: h.kind === 'region' ? 'region' : (h.quote ? 'highlight' : 'page_note'), quote: h.quote, note: h.note, chapter: m.chapter || h.chapter, page: h.page, date: h.date, tags: m.tags, anchor: m.anchor, region: m.region });
    }).concat(EXTRA.map(function (e) { return build(e); }));
    if (stress > items.length) items = items.concat(makeStress(stress - items.length).map(function (e) { return build(e, 3); }));
    marks = BOOKMARKS.map(function (b) { var o = { id: b.id, book: b.book, page: b.page, chapter: b.chapter, label: b.label, color: b.color, tags: b.tags.slice(), date: dayIso(b.ago), deleted_at: null }; o.created_at = stamp(o.date, BS.hash(b.id) % 997); o.updated_at = o.created_at; return o; });
  }
  function now() { return new Date(new Date(D.today).getTime() + 12 * 36e5).toISOString().slice(0, 19) + 'Z'; }   // in the prototype "now" = today 12:00 (deterministic)
  function live(list) { return list.filter(function (x) { return !x.deleted_at; }); }

  BS.notesData = { COLORS: COLORS, MEANING: MEANING, PALETTES: PALETTES, paletteOf: paletteOf, dayIso: dayIso, hex8: hex8,
    /* Fake "quick hash": deterministic from the book id, not a real content hash (when there is no content_hash it is q:<quick_hash>) */
    quickHash: function (bookId) { return hex8(BS.hash(bookId)) + hex8(BS.hash(bookId + '#2')); } };
  BS.notesStore = {
    init: init,
    stress: function () { return config.stress; },
    all: function () { return live(items); },
    get: function (id) { for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i]; return null; },
    update: function (id, patch) { var a = this.get(id); if (!a) return null; Object.keys(patch).forEach(function (k) { a[k] = patch[k]; }); a.updated_at = now(); indexText(a); return a; },
    /* Delete: tombstone (deleted_at + updated_at together); undo = deleted_at null */
    remove: function (id) { var a = this.get(id); if (!a || a.deleted_at) return null; a.deleted_at = now(); a.updated_at = a.deleted_at; return a; },
    restore: function (id) { var a = this.get(id); if (!a) return null; a.deleted_at = null; a.updated_at = now(); return a; },
    bookmarks: function () { return live(marks); },
    bookmark: function (id) { for (var i = 0; i < marks.length; i++) if (marks[i].id === id) return marks[i]; return null; },
    updateBookmark: function (id, patch) { var b = this.bookmark(id); if (!b) return null; Object.keys(patch).forEach(function (k) { b[k] = patch[k]; }); b.updated_at = now(); return b; },
    removeBookmark: function (id) { var b = this.bookmark(id); if (!b || b.deleted_at) return null; b.deleted_at = now(); b.updated_at = b.deleted_at; return b; },
    restoreBookmark: function (id) { var b = this.bookmark(id); if (!b) return null; b.deleted_at = null; b.updated_at = now(); return b; },
    /* Deleted records whose 30-day period has not expired are also included in the JSON export (tombstone) */
    tombstones: function () { return items.filter(function (x) { return x.deleted_at; }); },
    now: now
  };
})();
