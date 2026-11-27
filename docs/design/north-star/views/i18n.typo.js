/* views/i18n.typo.js — reading-surface typography (typo.*) and edit book details (bookedit.*). en = default/fallback; tr = real translation.
   Product counterpart: src/i18n/{en,tr}.ts same keys. In the prototype persistence is localStorage; product: Rust settings + book_details_*. */
(function () {
  'use strict';
  BS.i18n.add('en', {
    'typo.title': 'Text layout',
    'typo.hint': 'Changes apply at once and keep your place.',
    'typo.unsupported': 'These settings apply to text, Markdown and EPUB books. PDF and comic pages keep their fixed layout.',
    'typo.preset': 'Preset', 'typo.preset.comfortable': 'Relaxed', 'typo.preset.balanced': 'Balanced', 'typo.preset.compact': 'Compact', 'typo.preset.custom': 'Custom',
    'typo.lines': 'Line spacing', 'typo.lines.tight': 'Tight', 'typo.lines.normal': 'Normal', 'typo.lines.relaxed': 'Airy',
    'typo.measure': 'Column width', 'typo.measure.narrow': 'Narrow, 55', 'typo.measure.medium': 'Medium, 66', 'typo.measure.wide': 'Wide, 80',
    'typo.font.book.d': 'Uses the typeface the book carries (EPUB, DOCX). Text and Markdown files have none, so the reading typeface is used.',
    'typo.font.book.fixed': 'PDF and comic pages always show the typefaces and art they were made with.',
    'typo.preview': 'Preview', 'typo.sample.h': 'A quiet page',
    'typo.sample.p': 'A good page lets the eye rest. Lines of the right length, with room to breathe, carry you further than you meant to read.',
    'settings.reading.typo.d': 'How the text of TXT, Markdown and EPUB books is set. Applies to every book and keeps your place.',
    'bookedit.menu': 'Edit details', 'bookedit.title': 'Edit details',
    'bookedit.f.title': 'Title', 'bookedit.f.author': 'Author', 'bookedit.f.series': 'Series',
    'bookedit.hint': 'Changes stay inside BookSmith. The book file is never modified.',
    'bookedit.title.empty': 'The title can’t be empty.',
    'bookedit.original': 'From the file: {title}',
    'bookedit.save': 'Save', 'bookedit.reset': 'Back to file info',
    'bookedit.saved': 'Saved “{title}”.', 'bookedit.restored': 'Restored the file info for “{title}”.',
  });
  BS.i18n.add('tr', {
    'typo.title': 'Metin düzeni',
    'typo.hint': 'Değişiklikler hemen uygulanır ve yerini korur.',
    'typo.unsupported': 'Bu ayarlar metin, Markdown ve EPUB kitapları için geçerlidir. PDF ve çizgiroman sayfaları sabit düzenini korur.',
    'typo.preset': 'Hazır ayar', 'typo.preset.comfortable': 'Rahat', 'typo.preset.balanced': 'Dengeli', 'typo.preset.compact': 'Sıkı', 'typo.preset.custom': 'Özel',
    'typo.lines': 'Satır aralığı', 'typo.lines.tight': 'Sık', 'typo.lines.normal': 'Normal', 'typo.lines.relaxed': 'Ferah',
    'typo.measure': 'Sütun genişliği', 'typo.measure.narrow': 'Dar, 55', 'typo.measure.medium': 'Orta, 66', 'typo.measure.wide': 'Geniş, 80',
    'typo.font.book.d': 'Kitabın kendi taşıdığı yazı tipini kullanır (EPUB, DOCX). Metin ve Markdown dosyalarının yazı tipi yoktur; okuma yazı tipi kullanılır.',
    'typo.font.book.fixed': 'PDF ve çizgiroman sayfaları her zaman yapıldıkları yazı tipini ve çizimi gösterir.',
    'typo.preview': 'Önizleme', 'typo.sample.h': 'Sakin bir sayfa',
    'typo.sample.p': 'İyi bir sayfa gözü dinlendirir. Doğru uzunlukta, nefes alan satırlar seni okumak istediğinden daha uzağa taşır.',
    'settings.reading.typo.d': 'TXT, Markdown ve EPUB kitaplarının metninin nasıl dizildiği. Her kitap için geçerlidir ve yerini korur.',
    'bookedit.menu': 'Ayrıntıları düzenle', 'bookedit.title': 'Ayrıntıları düzenle',
    'bookedit.f.title': 'Başlık', 'bookedit.f.author': 'Yazar', 'bookedit.f.series': 'Seri',
    'bookedit.hint': 'Değişiklikler BookSmith içinde kalır. Kitap dosyasına hiç dokunulmaz.',
    'bookedit.title.empty': 'Başlık boş olamaz.',
    'bookedit.original': 'Dosyadaki: {title}',
    'bookedit.save': 'Kaydet', 'bookedit.reset': 'Dosyadaki bilgiye dön',
    'bookedit.saved': '“{title}” kaydedildi.', 'bookedit.restored': '“{title}” için dosyadaki bilgi geri geldi.',
  });
})();
