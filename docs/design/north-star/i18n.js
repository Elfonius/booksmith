/* i18n.js — key-dictionary core + shell dictionary. Default and fallback language: English.
   Each view adds its own dictionary: BS.i18n.add('en', {...}); BS.i18n.add('tr', {...}) in views/i18n.<name>.js.
   Key name: <field>.<item> (e.g. lib.sort.title). Plural: key.one / key.other + t(key, {count}) (Intl.PluralRules).
   Embedding text is forbidden: all UI text is in the dictionary; tools/check-i18n.mjs checks that the tr/en key sets are equal. */
(function () {
  'use strict';
  var BS = window.BS;
  var dicts = { en: {}, tr: {} };
  var missing = {};

  BS.i18n = {
    langs: ['en', 'tr'],
    default: 'en',
    names: { en: 'English', tr: 'Türkçe' },           // language names in their own language (language picker)
    dicts: dicts,
    missing: missing,
    add: function (lang, dict) { if (!dicts[lang]) dicts[lang] = {}; Object.keys(dict).forEach(function (k) { dicts[lang][k] = dict[k]; }); },
  };

  function lookup(lang, key) { return dicts[lang] && Object.prototype.hasOwnProperty.call(dicts[lang], key) ? dicts[lang][key] : undefined; }

  BS.t = function (key, params) {
    var lang = BS.lang || 'en', k = key;
    if (params && params.count != null) { var cat = new Intl.PluralRules(lang).select(params.count); if (lookup(lang, key + '.' + cat) !== undefined || lookup('en', key + '.' + cat) !== undefined) k = key + '.' + cat; }
    var s = lookup(lang, k);
    if (s === undefined) { s = lookup('en', k); if (lang !== 'en') missing[lang + ':' + k] = 1; }
    if (s === undefined) { missing['en:' + k] = 1; return key; }
    if (params) s = s.replace(/\{(\w+)\}/g, function (m, p) { return params[p] != null ? (typeof params[p] === 'number' ? BS.fmt.num(params[p]) : params[p]) : m; });
    return s;
  };

  /* ---- Shell dictionary ---- */
  BS.i18n.add('en', {
    'brand.name': 'BookSmith',
    'nav.label': 'Main menu',
    'nav.library': 'Library', 'nav.reading': 'Reading', 'nav.collections': 'Shelves', 'nav.notes': 'Notes',
    'nav.bookmarks': 'Bookmarks', 'nav.stats': 'Statistics', 'nav.customize': 'Customize',
    'shell.skip': 'Skip to content',
    'shell.content': 'Content',
    'pers.title': 'Customize', 'pers.close': 'Close',
    'pers.theme': 'Theme', 'pers.language': 'Language', 'pers.reading': 'Reading theme', 'pers.all': 'All settings',
    'pers.theme.hint': 'Smithy is the pixel workshop; Minimal is plain and quiet.',
    'pers.reading.hint': 'Applies to the book page. By default it follows the app theme.',
    'pers.sysLang': 'Your system language is Turkish. You can switch the interface to Türkçe.',
    'pers.sysLang.go': 'Switch to Türkçe',
    'theme.smithy-day': 'Smithy · Day', 'theme.smithy-night': 'Smithy · Night', 'theme.minimal-light': 'Minimal · Light', 'theme.minimal-dark': 'Minimal · Dark',
    'rt.paper': 'Paper', 'rt.sepia': 'Sepia', 'rt.dark': 'Dark', 'rt.eink': 'E-ink', 'rt.lantern': 'Lantern', 'rt.auto': 'Match app theme (default)',
    'rd.look.auto': 'Auto · {theme}',
    'shell.todo.title': 'This screen is built in the next stage',
    'shell.todo.body': 'Prototype note, not product copy: the {view} view is registered by its own file under views/. The shell, theme, language and navigation around it already work.',
    'shell.todo.back': 'Back to Library',
    'ui.close': 'Close', 'ui.cancel': 'Cancel', 'ui.dialog': 'Dialog', 'toast.undo': 'Undo',
    'ui.pv': '1A-2 preview', 'ui.pv.tip': 'This feature arrives in slice 1A-2. It is shown here as a design preview.',
  });
  BS.i18n.add('tr', {
    'brand.name': 'BookSmith',
    'nav.label': 'Ana menü',
    'nav.library': 'Kütüphane', 'nav.reading': 'Okuma', 'nav.collections': 'Raflar', 'nav.notes': 'Notlar',
    'nav.bookmarks': 'Yer imleri', 'nav.stats': 'İstatistik', 'nav.customize': 'Kişiselleştir',
    'shell.skip': 'İçeriğe geç',
    'shell.content': 'İçerik',
    'pers.title': 'Kişiselleştir', 'pers.close': 'Kapat',
    'pers.theme': 'Tema', 'pers.language': 'Dil', 'pers.reading': 'Okuma teması', 'pers.all': 'Tüm ayarlar',
    'pers.theme.hint': 'Demirhane pixel atölyedir; Sade düz ve sessizdir.',
    'pers.reading.hint': 'Kitap sayfasına uygulanır. Varsayılan olarak uygulama temasını izler.',
    'pers.sysLang': 'Sistem diliniz Türkçe. Arayüzü Türkçe’ye geçirebilirsiniz.',
    'pers.sysLang.go': 'Türkçe’ye geç',
    'theme.smithy-day': 'Demirhane · Gündüz', 'theme.smithy-night': 'Demirhane · Gece', 'theme.minimal-light': 'Sade · Açık', 'theme.minimal-dark': 'Sade · Koyu',
    'rt.paper': 'Kağıt', 'rt.sepia': 'Sepya', 'rt.dark': 'Koyu', 'rt.eink': 'E-mürekkep', 'rt.lantern': 'Fener', 'rt.auto': 'Uygulama temasını izle (varsayılan)',
    'rd.look.auto': 'Otomatik · {theme}',
    'shell.todo.title': 'Bu ekran sonraki aşamada yapılıyor',
    'shell.todo.body': 'Prototip notu, ürün metni değil: {view} görünümü views/ altındaki kendi dosyasıyla kaydedilir. Çevresindeki kabuk, tema, dil ve gezinme şimdiden çalışıyor.',
    'shell.todo.back': 'Kütüphaneye dön',
    'ui.close': 'Kapat', 'ui.cancel': 'Vazgeç', 'ui.dialog': 'Pencere', 'toast.undo': 'Geri al',
    'ui.pv': '1A-2 önizleme', 'ui.pv.tip': 'Bu özellik 1A-2 diliminde gelir. Burada tasarım önizlemesi olarak gösterilir.',
  });
})();
