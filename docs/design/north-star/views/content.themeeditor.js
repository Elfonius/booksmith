/* views/content.themeeditor.js — sample texts for the theme editor's live preview (prototype content; not product text).
   The reader sample uses original sentences (no public-domain or copyrighted quotes). Same structure for every language: read (two paragraphs), hl (highlighted sentence). */
(function () {
  'use strict';
  BS.data = BS.data || {};
  BS.data.themeeditor = {
    read: {
      en: [
        'A forge does not make a tool in one blow. The smith heats the iron, folds it back on itself, and listens for the note it gives off as it cools.',
        'Pick colors you can read for an hour. The page is the point; everything around it should step back and wait.',
      ],
      tr: [
        'Demirhane bir aleti tek vuruşta yapmaz. Demirci demiri ısıtır, üzerine katlar ve soğurken verdiği sesi dinler.',
        'Bir saat boyunca rahat okuyabileceğiniz renkleri seçin. Asıl olan sayfa; çevresindeki her şey geri çekilip beklemeli.',
      ],
    },
    hl: {
      en: { a: 'The smith marks the strong part with ', b: 'an important note', c: ' and keeps going.' },
      tr: { a: 'Demirci güçlü kısmı ', b: 'önemli bir notla', c: ' işaretler ve devam eder.' },
    },
  };
})();
