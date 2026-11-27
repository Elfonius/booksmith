/* Deliberately violating dictionary fixture. */
(function () {
  'use strict';
  var BS = window.BS;
  var dicts = { tr: {}, en: {} };
  function flat(obj, prefix, out) {
    Object.keys(obj).forEach(function (k) {
      var p = prefix ? prefix + '.' + k : k;
      if (typeof obj[k] === 'object') flat(obj[k], p, out);
      else out[p] = obj[k];
    });
    return out;
  }
  BS.i18n = {
    langs: ['tr', 'en'],
    add: function (lang, d) { flat(d, '', dicts[lang] || (dicts[lang] = {})); }
  };
  BS.lang = 'en';
  BS.t = function (key) { var v = dicts[BS.lang][key]; return v === undefined ? key : v; };
  BS.i18n.add('en', {
    bad: { label: 'Label', only_en: 'Only in English', empty: '   ', param: 'Hello {name}', dup: 'Dup EN' }
  });
  BS.i18n.add('tr', {
    bad: { label: 'Etiket', only_tr: 'Yalnız Türkçe', empty: '', param: 'Merhaba {ad}', dup: 'Yinelenen' }
  });
  BS.i18n.add('en', { bad: { dup: 'Dup EN again' } });
  BS.i18n.add('de', { bad: { x: 'Hallo' } });
  BS.i18n.add('tr', { bad: { isik: 'Arama: isik ile ara' } });
})();
