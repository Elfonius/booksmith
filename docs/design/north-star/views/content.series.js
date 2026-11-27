/* views/content.series.js — sample comic series (added to the library only with ?sr=1; the default 33 books do not change).
   Product: series inference and grouping live in Rust (`booksmith_core::series`: volume from file name/title, natural order, at least two members, "next volume").
   The prototype carries that decision in the data: each volume comes with a `ser: { k: key, n: name, v: volume }` field; the grouping rule is here for display only. */
(function () {
  'use strict';
  var BS = window.BS, DAY = 864e5;
  function iso(daysAgo) { return daysAgo == null ? null : new Date(new Date(BS.data.today).getTime() - daysAgo * DAY).toISOString().slice(0, 10); }
  /* [id, series key, series name, volume, progress, last opened (days ago), cover, author, pages] */
  var RAW = [
    ['s1-1', 'fener-bekcisi', 'Fener Bekçisi', 1, 1, 21, 'graphic-1', 'M. Lenoir', 96],
    ['s1-2', 'fener-bekcisi', 'Fener Bekçisi', 2, 1, 9, 'graphic-2', 'M. Lenoir', 96],
    ['s1-3', 'fener-bekcisi', 'Fener Bekçisi', 3, 1, 0, 'graphic-3', 'M. Lenoir', 104],
    ['s1-4', 'fener-bekcisi', 'Fener Bekçisi', 4, 0, null, 'graphic-4', 'M. Lenoir', 100],
    ['s1-5', 'fener-bekcisi', 'Fener Bekçisi', 5, 0, null, 'graphic-5', 'M. Lenoir', 96],
    ['s1-6', 'fener-bekcisi', 'Fener Bekçisi', 6, 0, null, 'spare/graphic-6', 'M. Lenoir', 112],
    ['s2-1', 'gokyuzu-defteri', 'Gökyüzü Defteri', 1, 1, 30, 'spare/graphic-7', 'A. Kaya', 180],
    ['s2-2', 'gokyuzu-defteri', 'Gökyüzü Defteri', 2, 0.4, 3, 'spare/graphic-8', 'A. Kaya', 176],
    ['s2-3', 'gokyuzu-defteri', 'Gökyüzü Defteri', 3, 0, null, 'graphic-1', 'A. Kaya', 184],
  ];
  BS.data.seriesDemo = function () {
    return RAW.map(function (r) {
      var fin = r[4] >= 1;
      return { id: r[0], title: r[2] + ' Cilt ' + r[3], author: r[7], kind: 'comic', format: 'cbz', pages: r[8], progress: r[4],
        lastOpened: iso(r[5]), added: iso(40 - r[3]), minutes: Math.round(r[4] * r[8] * 0.7), shelf: fin ? 'finished' : r[4] > 0 ? 'reading' : 'toread', cover: r[6],
        missing: false, page: Math.round(r[8] * r[4]), ser: { k: r[1], n: r[2], v: r[3] } };
    });
  };
})();
