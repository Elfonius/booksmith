/* views/i18n.return.js — dictionary for Return ("You were here"): library card, reader receipt, "Leave a note for later". Prefix: resume.*.
   Rule: dates are neutral ("today", "yesterday", "12 November"); NO duration-judging/pressure wording such as "you haven't read for X days". en = fallback; tr = real translation. */
(function () {
  'use strict';
  BS.i18n.add('en', {
    'resume.when': 'Last read {when}',
    'resume.today': 'today',
    'resume.yesterday': 'yesterday',
    'resume.next': 'Note you left for next time',
    'resume.noteAt': 'Your last note · p. {page}',
    'resume.slip.h': 'You left off here',
    'resume.slip.close': 'Dismiss',
    'resume.leave': 'Leave a note for next time',
    'resume.leave.title': 'Note for next time',
    'resume.leave.label': 'One line for when you come back',
    'resume.leave.ph': 'Where were you going with this?',
    'resume.leave.hint': 'Optional. It waits on your library card until you replace or clear it.',
    'resume.leave.save': 'Save',
    'resume.leave.clear': 'Clear note',
    'resume.leave.cancel': 'Cancel',
    'resume.leave.saved': 'Note left for next time',
    'resume.leave.cleared': 'Note cleared',
    'resume.leave.failed': 'The note could not be saved. Try again.',
    'resume.leave.kw': 'note next time remind later leave',
  });
  BS.i18n.add('tr', {
    'resume.when': 'Son okuma: {when}',
    'resume.today': 'bugün',
    'resume.yesterday': 'dün',
    'resume.next': 'Sonraya bıraktığın not',
    'resume.noteAt': 'Son notun · s. {page}',
    'resume.slip.h': 'Burada kalmıştın',
    'resume.slip.close': 'Kapat',
    'resume.leave': 'Sonraya not bırak',
    'resume.leave.title': 'Sonraya not',
    'resume.leave.label': 'Döndüğünde seni karşılayacak tek satır',
    'resume.leave.ph': 'Buradan nereye gidiyordun?',
    'resume.leave.hint': 'İsteğe bağlı. Sen değiştirene ya da silene kadar kütüphane kartında bekler.',
    'resume.leave.save': 'Kaydet',
    'resume.leave.clear': 'Notu sil',
    'resume.leave.cancel': 'Vazgeç',
    'resume.leave.saved': 'Sonraya not bırakıldı',
    'resume.leave.cleared': 'Not silindi',
    'resume.leave.failed': 'Not kaydedilemedi. Tekrar dene.',
    'resume.leave.kw': 'sonraya not hatırlat sonra bırak',
  });
})();
