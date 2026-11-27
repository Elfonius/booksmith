(function () {
  var BS = window.BS;
  var el = document.createElement('p');
  el.textContent = 'Kitap ekle';
  el.setAttribute('data-x', 'Kapat');
  var s = 'Yeni kitap';
  var t = BS.t('bad.missing.js');
  var u = BS.t(keyName);
  var v = BS.t('bad.' + s);
  var hex = '#ff0000';
  var px = '12px solid';
  var rgb = 'rgb(0 0 0)';
  var h = '<span>Okuma</span>';
  var cmp = (s === 'Escape');
  var lower = s.toLowerCase();
  var txt = new Date().toLocaleDateString('tr-TR');
  // BS.t('yorumdaki.anahtar') and 'Comment text' are out of scope
  void t; void u; void v; void hex; void px; void rgb; void h; void cmp; void lower; void txt; void el;
})();
