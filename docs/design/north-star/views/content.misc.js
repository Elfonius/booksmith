/* views/content.misc.js — BS.data.misc: sample data for Collections, Statistics (12 months of synthetic session data), Settings and First launch.
   The data is deterministic (seeded random; today = BS.data.today). There is NO user-visible TEXT here: only keys (i18n.misc.js) and ids.
   No personal paths: folder paths are examples (like D:\Library). No real library files. */
(function () {
  'use strict';
  var BS = window.BS, DAY = 864e5;
  var TODAY = BS.data.today;
  function iso(ms) { return new Date(ms).toISOString().slice(0, 10); }
  function addDays(isoDate, n) { return iso(new Date(isoDate + 'T12:00:00Z').getTime() + n * DAY); }
  function weekday(isoDate) { return (new Date(isoDate + 'T12:00:00Z').getUTCDay() + 6) % 7; }   // 0 = Monday ... 6 = Sunday

  /* ------------------------------------------------------------ collections (manual collection, smart shelf, reading list, Up next) */
  var collections = [
    { id: 'queue', type: 'queue', nameKey: 'col.s.queue', icon: 'arrow-right', color: 'ember', books: BS.data.queue.slice(), system: true },
    { id: 'sea', type: 'manual', nameKey: 'col.s.sea', icon: 'anchor', color: 'blue', books: ['b02', 'b24', 'b21'] },
    { id: 'tr', type: 'manual', nameKey: 'col.s.tr', icon: 'reading', color: 'yellow', books: ['b03', 'b06', 'b05', 'b30', 'b32'] },
    { id: 'study', type: 'manual', nameKey: 'col.s.study', icon: 'cap', color: 'green', books: ['b25', 'b26', 'b27', 'b28', 'b29'] },
    { id: 'tower', type: 'list', nameKey: 'col.s.tower', icon: 'tower', color: 'purple', books: ['b16', 'b18', 'b20', 'b19'] },
    { id: 'dark', type: 'list', nameKey: 'col.s.dark', icon: 'moon', color: 'pink', books: ['b12', 'b11', 'b09'] },
    { id: 'unfinished', type: 'smart', nameKey: 'col.s.unfinished', icon: 'spark', color: 'ember', system: true, rules: { match: 'all', rows: [{ f: 'status', op: 'is', v: 'reading' }] } },
    { id: 'month', type: 'smart', nameKey: 'col.s.month', icon: 'plus', color: 'green', system: true, rules: { match: 'all', rows: [{ f: 'added', op: 'within', v: 30 }] } },
    { id: 'notes', type: 'smart', nameKey: 'col.s.notes', icon: 'notes', color: 'yellow', system: true, rules: { match: 'all', rows: [{ f: 'notes', op: 'is', v: 'yes' }] } },
  ];

  /* ------------------------------------------------------------ synthetic reading sessions (12 months, 365 days) */
  var r = BS.rng(20261028 + 7);
  var KINDS = ['book', 'manga', 'comic', 'article'], KIND_W = [0.62, 0.14, 0.10, 0.14];
  var SPEED = { book: 38, manga: 150, comic: 115, article: 22 };           // pages/hour (average)
  var BASE_P = [0.48, 0.42, 0.46, 0.4, 0.36, 0.62, 0.7];                     // reading probability by weekday (Mon...Sun)
  function pickKind() { var x = r(), s = 0; for (var i = 0; i < KINDS.length; i++) { s += KIND_W[i]; if (x < s) return KINDS[i]; } return 'book'; }
  var days = [], sessions = [], first = addDays(TODAY, -364);
  for (var i = 0; i < 365; i++) {
    var date = addDays(first, i), wd = weekday(date), m = +date.slice(5, 7), md = +date.slice(8, 10);
    var season = (m === 7 || m === 8) ? 1.35 : (m === 12 && md > 18) || (m === 1 && md < 8) ? 0.25 : (m === 3 && md > 10 && md < 24) ? 0.15 : (m === 11 ? 1.1 : 1);   // busy summer holiday, quiet year end and a week-long gap
    var burst = (i > 150 && i < 163) ? 1.5 : 1;                               // a calm "deep into a book" week
    var p = Math.min(0.95, BASE_P[wd] * season * burst), mins = 0, pages = 0, n = 0, byKind = {};
    if (r() < p) {
      n = r() < 0.72 ? 1 : r() < 0.8 ? 2 : 3;
      for (var s = 0; s < n; s++) {
        var kind = pickKind(), len = Math.round(8 + Math.pow(r(), 1.6) * 62 + (wd > 4 ? 12 : 0));
        var pg = Math.max(1, Math.round(len / 60 * SPEED[kind] * (0.8 + r() * 0.4)));
        sessions.push({ date: date, min: len, pages: pg, kind: kind }); mins += len; pages += pg; byKind[kind] = (byKind[kind] || 0) + len;
      }
    }
    days.push({ date: date, wd: wd, min: mins, pages: pages, sessions: n, byKind: byKind });
  }

  /* ------------------------------------------------------------ settings sample data */
  var folders = [
    { id: 'f1', path: 'D:\\Library\\Novels', books: 21, scanned: -2, status: 'ok' },
    { id: 'f2', path: 'D:\\Library\\Papers', books: 7, scanned: -2, status: 'ok' },
    { id: 'f3', path: 'E:\\Comics', books: 5, scanned: -41, status: 'missing' },
  ];
  var licenses = ['pdfjs', 'react', 'tauri', 'rust', 'sqlite', 'inter', 'serif', 'pixel'];
  var shortcuts = [
    ['reader', ['left', 'right'], 'prev'], ['reader', ['space'], 'space'], ['reader', ['ctrl', 'f'], 'find'], ['reader', ['ctrl', 'n'], 'note'],
    ['reader', ['1', '2', '3', '4', '5'], 'color'], ['reader', ['n'], 'quickNote'], ['reader', ['alt', 'left'], 'back'], ['reader', ['esc'], 'esc'],
    ['library', ['/'], 'search'], ['library', ['home', 'end'], 'ends'], ['library', ['alt', 'left', 'right'], 'queue'], ['app', ['?'], 'help'],
  ];

  BS.data.misc = {
    today: TODAY, iso: iso, addDays: addDays, weekday: weekday,
    collections: collections, days: days, sessions: sessions, firstDay: first,
    folders: folders, licenses: licenses, shortcuts: shortcuts,
    dataPaths: { app: '%APPDATA%\\BookSmith', local: '%LOCALAPPDATA%\\BookSmith' },
    scanFiles: 25, scanBroken: 1, scanBadFile: 'Broken_issue_04.cbz',
  };
})();
