/* App fixture. BS.t('yorum.anahtar') and Turkish text in a comment are not checked. */
(function () {
  'use strict';
  var BS = window.BS;
  var title = document.querySelector('[data-i18n="ok.title"]');
  if (title) title.textContent = BS.t('ok.title');
  var button = document.querySelector('[data-i18n="ok.button"]');
  if (button) button.textContent = BS.t('ok.button');
  var label = BS.t('ok.count', { count: 3 });
  var cls = 'shell frame';
  var fmt = new Intl.NumberFormat(BS.lang).format(3);
  document.documentElement.setAttribute('data-ready', 'yes');
  void label;
  void cls;
  void fmt;
})();
