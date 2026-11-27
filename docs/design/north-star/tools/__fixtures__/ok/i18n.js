/* Core fixture: BS.i18n.add and BS.t. Imitates the contract of the real core. */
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
    add: function (lang, d) { flat(d, '', dicts[lang]); }
  };
  BS.lang = 'en';
  BS.t = function (key) {
    var v = dicts[BS.lang][key];
    return v === undefined ? key : v;
  };
  BS.i18n.add('en', {
    ok: { title: 'Library', body: 'Books in one place', button: 'Add book' }
  });
  BS.i18n.add('tr', {
    ok: { title: 'Kütüphane', body: 'Kitaplar tek yerde', button: 'Kitap ekle' }
  });
})();
