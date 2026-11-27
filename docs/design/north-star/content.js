/* content.js — BS.data: sample library (33 books), highlights, chapter list, "Up next" queue and a 300-book stress generator.
   Data is language independent (book title/author/quote are in the book's own language; they are not translated when the UI language changes).
   Texts are original or public-domain work titles/short quotes; details in SOURCES.md. Other views
   add their own content pieces as BS.data.<field> in views/content.<name>.js (they do not write to this file). */
(function () {
  'use strict';
  var BS = window.BS;
  var TODAY = '2026-10-28';                       // "today" is fixed in the prototype: screenshots are deterministic
  var DAY = 864e5;
  function iso(daysAgo) { return daysAgo == null ? null : new Date(new Date(TODAY).getTime() - daysAgo * DAY).toISOString().slice(0, 10); }

  /* Cover pool: art-v2/covers (24 in use + 8 spare + 16 leather-bound smithy covers smithy-1..16; all textless). Title/author are not on the cover but on the plate/HTML text. */
  var COVER_POOL = [];
  ['classicA-1', 'classicA-2', 'classicA-3', 'classicA-4', 'classicA-5', 'classicA-6', 'classicA-7', 'classicA-8',
    'classicB-1', 'classicB-2', 'classicB-3', 'classicB-4', 'classicB-5', 'classicB-6', 'classicB-7',
    'graphic-1', 'graphic-2', 'graphic-3', 'graphic-4', 'graphic-5', 'scenic-1', 'scenic-2', 'scenic-3', 'scenic-4'].forEach(function (n) { COVER_POOL.push(n); });
  ['classicB-8', 'graphic-6', 'graphic-7', 'graphic-8', 'scenic-5', 'scenic-6', 'scenic-7', 'scenic-8'].forEach(function (n) { COVER_POOL.push('spare/' + n); });
  for (var sm = 1; sm <= 16; sm += 1) COVER_POOL.push('smithy-' + sm);
  var COVER_DIR = '../identity/art-v2/covers/';
  /* Seeded selection: when there is no real cover, one is picked deterministically from the identity (book id instead of content_hash) */
  function coverFor(seed) { return COVER_POOL[BS.hash(seed) % COVER_POOL.length]; }
  function coverUrl(book) { return 'url(' + COVER_DIR + book.cover + '.png)'; }

  /* [id, title, author, kind, format, pages, progress, last opened (days ago), added (days ago), total min, shelf state, cover?, options] */
  var RAW = [
    ['b01', 'Sefiller', 'Victor Hugo', 'book', 'epub', 514, 0.42, 0, 120, 745, 'reading', 'classicA-1'],
    ['b00', 'Işığın Zanaatı', 'Mira Aksoy', 'book', 'epub', 310, 0.14, 1, 14, 150, 'reading', 'scenic-3'],
    ['b02', 'Moby Dick', 'Herman Melville', 'book', 'epub', 635, 0.12, 6, 90, 190, 'reading', 'classicA-2'],
    ['b03', 'Çalıkuşu', 'Reşat Nuri Güntekin', 'book', 'epub', 420, 1, 40, 200, 610, 'finished', 'classicA-3'],
    ['b04', 'Don Kişot', 'Cervantes', 'book', 'epub', 880, 0.67, 2, 160, 1320, 'reading', 'classicA-4'],
    ['b05', 'Saatleri Ayarlama Enstitüsü', 'Ahmet Hamdi Tanpınar', 'book', 'epub', 360, 0, null, 3, 0, 'toread', 'classicA-5'],
    ['b06', 'Kürk Mantolu Madonna', 'Sabahattin Ali', 'book', 'epub', 160, 0.9, 1, 45, 240, 'reading', 'classicA-6'],
    ['b07', 'Suç ve Ceza', 'Dostoyevski', 'book', 'epub', 720, 0, null, 30, 0, 'queued', 'classicA-7'],
    ['b08', 'Madame Bovary', 'Gustave Flaubert', 'book', 'epub', 400, 0.5, 15, 75, 260, 'dropped', 'classicA-8'],
    ['b09', 'Dönüşüm', 'Franz Kafka', 'book', 'epub', 96, 1, 70, 150, 130, 'finished', 'classicB-1'],
    ['b10', 'İlyada', 'Homeros', 'book', 'epub', 620, 0.33, 11, 95, 330, 'reading', 'classicB-2'],
    ['b11', 'Dracula', 'Bram Stoker', 'book', 'epub', 430, 0, null, 8, 0, 'queued', 'classicB-3'],
    ['b12', 'Frankenstein', 'Mary Shelley', 'book', 'epub', 280, 0.6, 4, 60, 215, 'reading', 'classicB-4'],
    ['b13', 'Anna Karenina', 'L. Tolstoy', 'book', 'epub', 864, 0.02, 200, 210, 25, 'toread', 'classicB-5', { missing: true }],
    ['b14', 'Monte Kristo Kontu', 'Alexandre Dumas', 'book', 'epub', 1250, 0.8, 20, 180, 1500, 'reading', 'classicB-6'],
    ['b15', "Alice's Adventures in Wonderland", 'Lewis Carroll', 'book', 'epub', 200, 0, null, 10, 0, 'queued', 'classicB-7'],
    ['b16', 'Mühürlü Şehir', 'Aoi Takeda', 'manga', 'cbz', 192, 0.3, 5, 35, 95, 'reading', 'graphic-1'],
    ['b17', 'Gece Postacısı', 'M. Lenoir', 'comic', 'cbr', 96, 0.55, 9, 50, 70, 'reading', 'graphic-4'],
    ['b18', 'Altıncı Kule', 'Ren Ishikawa', 'manga', 'cbz', 210, 0.08, 33, 64, 22, 'toread', 'graphic-2'],
    ['b19', 'Kızıl Haritacı', 'S. Dumas', 'comic', 'cbr', 64, 0, null, 6, 0, 'queued', 'graphic-5'],
    ['b20', 'Yıldız Tamircisi', 'K. Mori', 'manga', 'cbz', 180, 0.21, 17, 55, 48, 'reading', 'graphic-3'],
    ['b21', 'Sessiz Liman', 'Ayla Torun', 'book', 'epub', 310, 0.74, 3, 40, 410, 'reading', 'scenic-1'],
    ['b22', 'Beyaz Diş', 'Jack London', 'book', 'epub', 300, 0, null, 12, 0, 'toread', 'scenic-2'],
    ['b23', 'Walden', 'H. D. Thoreau', 'book', 'pdf', 352, 0.16, 25, 85, 120, 'reading', 'scenic-3'],
    ['b24', 'Robinson Crusoe', 'Daniel Defoe', 'book', 'epub', 420, 0, null, 21, 0, 'toread', 'scenic-4'],
    ['b25', 'Warm Light and Reading Comfort', 'N. Aydın', 'article', 'pdf', 14, 0.5, 8, 9, 18, 'reading', 'spare/scenic-5'],
    ['b26', 'Color Ramps in Pixel Art', 'I. Marlowe', 'article', 'pdf', 22, 1, 30, 100, 55, 'finished', 'spare/graphic-6'],
    ['b27', 'Local-First Software Notes', 'K. Brandt', 'article', 'pdf', 18, 0, null, 2, 0, 'toread', 'spare/scenic-6'],
    ['b28', 'İ ve I Sorunu', 'E. Yılmaz', 'article', 'pdf', 9, 0.3, 12, 20, 14, 'reading', 'spare/scenic-7'],
    ['b29', 'Data Structures: Course Notes', 'M. Demir', 'book', 'pdf', 240, 0.05, 50, 120, 40, 'dropped', 'spare/classicB-8'],
    ['b30', 'Primo Türk Çocuğu', 'Ömer Seyfettin', 'book', 'epub', 48, 0, null, 4, 0, 'queued', 'spare/graphic-7'],
    ['b31', 'Işık Avcıları', 'Çağla Şahin', 'comic', 'cbz', 88, 0.1, 3, 25, 35, 'reading', 'spare/graphic-8'],
    ['b32', 'İstanbul’da Bir Gece', 'Selim Aksu', 'book', 'epub', 232, 0.35, 13, 66, 150, 'reading', 'spare/scenic-8'],
  ];

  function mk(r) {
    var o = r[12] || {};
    return { id: r[0], title: r[1], author: r[2], kind: r[3], format: r[4], pages: r[5], progress: r[6],
      lastOpened: iso(r[7]), added: iso(r[8]), minutes: r[9], shelf: r[10], cover: r[11] || coverFor(r[0]),
      missing: !!o.missing, page: Math.round(r[5] * r[6]) };
  }
  var books = RAW.map(mk);

  /* "Up next" queue: a manually ordered list. Book id order = queue order. */
  var queue = ['b11', 'b07', 'b19', 'b30', 'b15'];

  /* Highlights (in the book's own language). kind: 'text' | 'region' (region note). Color meaning: yellow=important, green=idea, blue=definition, pink=question, purple=quote.
     Short public-domain quotes (Melville, Carroll, Thoreau, Shelley) and original texts; page/chapter numbers are examples. */
  var highlights = [
    { id: 'h01', book: 'b02', color: 'yellow', kind: 'text', quote: 'Call me Ishmael.', note: '', chapter: 'Loomings', page: 1, date: iso(6) },
    { id: 'h02', book: 'b02', color: 'purple', kind: 'text', quote: 'It is not down on any map; true places never are.', note: 'Use as the epigraph for the travel notes.', chapter: 'Biographical', page: 61, date: iso(6) },
    { id: 'h03', book: 'b15', color: 'green', kind: 'text', quote: 'Curiouser and curiouser!', note: '', chapter: 'The Pool of Tears', page: 12, date: iso(40) },
    { id: 'h04', book: 'b23', color: 'yellow', kind: 'text', quote: 'The mass of men lead lives of quiet desperation.', note: 'Reread after finishing the chapter.', chapter: 'Economy', page: 8, date: iso(25) },
    { id: 'h05', book: 'b23', color: 'blue', kind: 'text', quote: 'I went to the woods because I wished to live deliberately.', note: '', chapter: 'Where I Lived', page: 72, date: iso(25) },
    { id: 'h06', book: 'b12', color: 'pink', kind: 'text', quote: 'Nothing is so painful to the human mind as a great and sudden change.', note: 'Is this about Victor or about the creature?', chapter: 'Volume I', page: 112, date: iso(4) },
    { id: 'h07', book: 'b25', color: 'green', kind: 'text', quote: 'Warmer light lowers the contrast the eye has to fight at night, which is why amber text reads easier than white on black.', note: 'Check against the Lantern reading theme.', chapter: 'Section 2', page: 5, date: iso(8) },
    { id: 'h08', book: 'b26', color: 'purple', kind: 'text', quote: 'A ramp is a promise: every step must be a believable neighbour of the next.', note: '', chapter: 'Ramps', page: 6, date: iso(30) },
    { id: 'h09', book: 'b26', color: 'pink', kind: 'text', quote: 'Can a single hue shift carry both light and shadow?', note: 'Try on the lantern sprite.', chapter: 'Hue shifting', page: 11, date: iso(30) },
    { id: 'h10', book: 'b27', color: 'yellow', kind: 'text', quote: 'Data lives with its owner; the network is a visitor, never the host.', note: '', chapter: 'Principles', page: 3, date: iso(2) },
    { id: 'h11', book: 'b28', color: 'blue', kind: 'text', quote: 'Büyük harfe çevirme dile bağlıdır: Türkçede i’nin büyüğü İ, ı’nın büyüğü I’dır.', note: 'Bu yüzden arama için ayrı bir katlama işlevi gerekiyor.', chapter: 'Giriş', page: 2, date: iso(12) },
    { id: 'h12', book: 'b29', color: 'blue', kind: 'text', quote: 'An amortized O(1) append does not mean every append is O(1).', note: '', chapter: 'Dynamic arrays', page: 17, date: iso(50) },
    { id: 'h13', book: 'b01', color: 'yellow', kind: 'text', quote: '', note: 'Javert’s doubt starts here, right after the confrontation in Book IV.', chapter: 'Book IV', page: 198, date: iso(0) },
    { id: 'h14', book: 'b16', color: 'pink', kind: 'region', quote: '', note: 'The tower shows up in the background of this panel for the first time.', chapter: 'Chapter 3', page: 41, date: iso(5) },
    { id: 'h15', book: 'b00', color: 'green', kind: 'text', quote: 'A lamp does not make the room larger; it makes the room readable.', note: '', chapter: 'Chapter 2', page: 62, date: iso(1) },
  ];

  /* Chapter list (a sample for the reader; the book's language is Turkish) */
  var chapters = [['Kapıdaki Yabancı', 45], ['Kömürün Kokusu', 62], ['Körüğün Sesi', 84], ['Çırağın İlk Günü', 105], ['Soğuk Demir', 128], ['Mühür', 150], ['Gece Vardiyası', 176], ['Sessiz Raf', 198], ['Işığı Taşımak', 221], ['Son Sayfa', 245]]
    .map(function (c, i) { return { n: i + 1, title: c[0], page: c[1] }; });

  /* Quote of the day: from the user's own highlights, deterministic per day */
  function quoteOfDay() {
    var pool = highlights.filter(function (h) { return h.quote; });
    var day = Math.floor(new Date(TODAY).getTime() / DAY);
    return pool[day % pool.length];
  }

  /* 300-book stress data: the first 31 samples + the generated remainder; identity, cover, date, progress are seeded (deterministic). */
  var W = {
    adj: ['Kırmızı', 'Sessiz', 'Gizli', 'Uzak', 'Eski', 'Son', 'İlk', 'Işıklı', 'Şafak', 'Ağır', 'Çıplak', 'Yabancı', 'Ölçülü', 'Hafif', 'Silent', 'Hidden', 'Last', 'Distant', 'Golden', 'Paper'],
    noun: ['Kule', 'Liman', 'Harita', 'Orman', 'Şehir', 'Yolcu', 'Ada', 'Nehir', 'Gece', 'Ocak', 'Ağaç', 'Üzüm', 'Işık', 'Çarşı', 'Garden', 'Harbour', 'Letters', 'Orchard', 'Compass', 'Kitchen'],
    first: ['Ayşe', 'Ömer', 'İlker', 'Şule', 'Çağla', 'Ğ. Deniz', 'Ece', 'Ulaş', 'John', 'Mary', 'Anna', 'Peter', 'Hiro', 'Aoi', 'Sofia', 'Lars'],
    last: ['Yıldız', 'Şahin', 'Çelik', 'Öztürk', 'Işık', 'Güneş', 'Arslan', 'Doğan', 'Smith', 'Keller', 'Tanaka', 'Moreau', 'Olsen', 'Rossi'],
  };
  function makeStress(n) {
    var out = books.slice(), r = BS.rng(20261028), kinds = ['book', 'book', 'book', 'manga', 'comic', 'article'];
    for (var i = out.length; i < n; i++) {
      var id = 's' + (1000 + i), kind = kinds[Math.floor(r() * kinds.length)];
      var fmt = kind === 'manga' || kind === 'comic' ? (r() < 0.6 ? 'cbz' : 'cbr') : kind === 'article' ? 'pdf' : (r() < 0.8 ? 'epub' : 'pdf');
      var p = r(), prog = p < 0.5 ? 0 : p < 0.62 ? 1 : Math.round(r() * 95) / 100;
      var opened = prog > 0 ? Math.floor(r() * 400) : null, pages = kind === 'article' ? 6 + Math.floor(r() * 30) : 60 + Math.floor(r() * 700);
      var shelf = prog >= 1 ? 'finished' : prog > 0 ? (opened > 120 ? 'dropped' : 'reading') : (r() < 0.2 ? 'queued' : 'toread');
      out.push({ id: id, title: W.adj[Math.floor(r() * W.adj.length)] + ' ' + W.noun[Math.floor(r() * W.noun.length)] + (r() < 0.25 ? ' ' + (1 + Math.floor(r() * 4)) : ''),
        author: W.first[Math.floor(r() * W.first.length)] + ' ' + W.last[Math.floor(r() * W.last.length)], kind: kind, format: fmt, pages: pages, progress: prog,
        lastOpened: opened == null ? null : iso(opened), added: iso(Math.floor(r() * 700)), minutes: prog ? Math.round(prog * pages * 1.4) : 0, shelf: shelf, cover: coverFor(id), missing: r() < 0.01, page: Math.round(pages * prog) });
    }
    return out;
  }

  BS.data = { today: TODAY, books: books, queue: queue, highlights: highlights, chapters: chapters, coverPool: COVER_POOL, coverUrl: coverUrl, coverFor: coverFor, quoteOfDay: quoteOfDay, makeStress: makeStress,
    book: function (id) { for (var i = 0; i < books.length; i++) if (books[i].id === id) return books[i]; return null; },
    highlightsOf: function (id) { return highlights.filter(function (h) { return h.book === id; }); } };
})();
