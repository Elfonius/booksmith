/* views/manifest.js — view files to load (order matters: dictionary -> content -> view).
   Rule: only files that EXIST are listed. A new view author adds their own line (reader, notes, misc). */
window.BS = window.BS || {};
BS.files = [
  'views/i18n.library.js', 'views/i18n.return.js', 'views/i18n.series.js', 'views/content.series.js', 'views/i18n.typo.js',
  'views/i18n.ambient.js', 'views/ambient.js',
  'views/library.js',
  'views/mascot.js',
  'views/i18n.workshop.js', 'views/i18n.hub.js', 'views/workshop.js',
  'views/i18n.reader.js', 'views/i18n.reader.content.js', 'views/reader.js', 'views/reader-reflow.js', 'views/reader-fixed.js', 'views/reader-panels.js', 'views/reader-extras.js', 'views/reader-return.js',
  'views/i18n.ai.js', 'views/content.ai.js', 'views/ai.js',
  'views/i18n.notes.js', 'views/i18n.notes.content.js', 'views/notes-export.js', 'views/notes.js', 'views/notes-export-ui.js', 'views/notes-quotecard.js', 'views/notes-more.js',
  'views/i18n.portable.js', 'views/i18n.misc.js', 'views/i18n.misc-stats.js', 'views/i18n.misc-settings.js', 'views/i18n.misc-onb.js', 'views/content.misc.js', 'views/content.legal.js', 'views/misc.js', 'views/portable.js', 'views/misc-stats.js', 'views/misc-settings.js', 'views/misc-onboarding.js', 'views/content.notebook.js', 'views/notebook-hub.js',
  'views/i18n.palette.js', 'views/palette.js',
  'views/i18n.themeeditor.js', 'views/content.themeeditor.js', 'views/themeeditor.js',
];
