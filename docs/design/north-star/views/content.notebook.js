/* views/content.notebook.js — extra sample marks for the Notebook pages preview (prototype content; not product text).
   Three original Turkish sentences share common words (light, shadow, lamp) so that the "Similar marks" strip can
   show a match in other books. Dates/pages are examples. Product counterpart: crates/booksmith-store/src/echo.rs. */
(function () {
  'use strict';
  BS.data = BS.data || {};
  var D = BS.data, TODAY = new Date(D.today || '2026-10-28').getTime(), DAY = 864e5;
  function iso(daysAgo) { return new Date(TODAY - daysAgo * DAY).toISOString().slice(0, 10); }
  var extra = [
    { id: 'e01', book: 'b00', color: 'green', kind: 'text', quote: 'Işık azaldıkça gölge uzar; okuyan lambayı yaklaştırır.', note: 'Gece okuması için not.', chapter: 'Chapter 3', page: 70, date: iso(1) },
    { id: 'e02', book: 'b04', color: 'yellow', kind: 'text', quote: 'Gölge uzadıkça ışık kıymetlenir; lamba odanın tek sözü olur.', note: '', chapter: 'Birinci Kitap', page: 88, date: iso(3) },
    { id: 'e03', book: 'b06', color: 'blue', kind: 'text', quote: 'Gece geç saatte lamba ışığı odanın gölgelerini yumuşatıyordu.', note: '', chapter: 'Bölüm 2', page: 31, date: iso(2) },
  ];
  D.notebookExtra = extra;   // read only by the Notebook preview (the Notes counts do not change)
  /* Sample reading minutes for the journal (day offset -> book -> minutes); the real product reads this from reading_sessions. */
  D.notebookDays = [
    { ago: 0, entries: [['b01', 38, 198], ['b00', 12, 62]] },
    { ago: 1, entries: [['b00', 24, 70]] },
    { ago: 2, entries: [['b06', 31, 31]] },
    { ago: 3, entries: [['b04', 45, 88]] },
    { ago: 6, entries: [['b02', 19, 61]] },
  ];
})();
