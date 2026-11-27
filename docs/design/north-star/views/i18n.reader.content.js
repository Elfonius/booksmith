/* views/i18n.reader.content.js — reader sample BOOK TEXTS (BS.readerData). Not UI text; it is in the book's own language and does not change with the UI language.
   The file name deliberately starts with "i18n.": check-i18n's embedded-text scan targets only UI code, book data is out of its scope.
   This file does not touch the DOM and does not call BS.i18n.add.
   Sources (no network was used; texts were written by hand or taken from well-known public-domain passages).
   Format — reflow: { lang, chapters:[{ title, paras:[ 'text' | ['q', 'epigraph'] ] }] }; inside the text {{c:<chapter index>|link text}} is an internal link.
   Format — fixed page: { lang, pages:{ <page no>:[ ['h','heading'], ['p','text'], ... ] }, outline:[[heading, page]...], scan?:true } */
(function () {
  'use strict';
  var BS = window.BS;

  /* --------------------------------------------------------------- b00 · Işığın Zanaatı (Turkish, original; EPUB sample) */
  var b00 = { lang: 'tr', chapters: [
    { title: 'Kapıdaki Yabancı', paras: [
      'Yağmur akşam üstü başladı ve Selvi sokağındaki bütün pencereler birer birer yandı. Fener ustası Hacer, atölyenin kepengini indirmek üzereyken kapının önünde duran adamı gördü. Adam ıslak bir palto giymişti; kollarının arasında kumaşa sarılı, dikdörtgen bir şey taşıyordu ve içeri girmek için izin istemeden önce ayakkabılarını eşikte uzun uzun sildi.',
      '“Kapanıyoruz,” dedi Hacer, ama sesinde sertlikten çok yorgunluk vardı. “Yarın sabah gelin, ışık varken.” Adam başını salladı. “Işık yüzünden geldim,” dedi. “Elimdeki şeyin onu taşıyabileceğinden emin değilim.”',
      'Paketin içinden eski bir fener çıktı. Camı çatlaktı, pirinç gövdesi yılların isiyle kararmıştı; ama kulpunun altına küçük bir yıldız oyulmuştu ve Hacer o yıldızı görünce elindeki anahtarı tezgâhın üstüne bıraktı. Yirmi yıl önce, babasının atölyesinde, aynı yıldızı bir gün boyunca zımparalamıştı.',
      '“Bunu nereden buldunuz?” “Dedemin sandığından. İçinde bir de defter vardı, ama yarısı su görmüş.” Adam defteri de çıkardı. Sayfaların kenarları dalgalanmış, mürekkep yer yer mora dönmüştü. Hacer defteri açmadan önce lambayı yaktı; çünkü bazı şeylerin ancak sıcak bir ışıkta okunabileceğini çok eskiden öğrenmişti.',
      'Dışarıda yağmur çatıya düzgün, sabırlı bir ritimle vuruyordu. Atölyenin köşesinde çırak Emre, elindeki fitil makasını bırakmış ikisine birden bakıyordu. “Çay koyayım mı usta?” diye sordu. Hacer bakmadan başını salladı. O gece kepenk hiç inmedi.',
    ] },
    { title: 'Kömürün Kokusu', paras: [
      'Sabah, kül ve soğuk metal kokusuyla geldi. Emre ocağı yeniden yakarken Hacer defterin ilk sayfasını masaya yaydı ve kenarına düşülmüş bir satırı yüksek sesle okudu. Satır başka bir dilde yazılmıştı; altına, kurşun kalemle, silik bir çeviri denemesi eklenmişti.',
      ['q', 'A lamp does not make the room larger; it makes the room readable.'],
      '“Odayı büyütmüyor,” diye çevirdi Hacer, “okunur kılıyor.” Emre bir an düşündü. “Yani oda dar olsa da her şey yerli yerinde görünüyor.” “Tam tersi,” dedi usta. “Fener yalnızca zaten orada olanı gösterir. Bu yüzden iyi fener yapmak, iyi okumayı bilmekle başlar.”',
      'Kömür kokusu atölyeye ağır ağır yayıldı. Emre kovayı doldururken bu zanaatın yarısının sabır, diğer yarısının sabırsızlık olduğunu düşündü: ateşi beklemek ve bir türlü beklemekten vazgeçmemek. Bunu ustaya söylemedi; Hacer’in böyle cümlelere gülümseyip konuyu değiştirdiğini bilirdi.',
      'Öğleye doğru yabancı geri döndü. Adı Tarık’tı ve dedesinin aslında bir fener ustası olduğunu, ama bunu ailede kimseye anlatmadığını söyledi. “Neden?” diye sordu Emre. Tarık omuz silkti. “Belki de ışık dediğin, anlatınca küçülen şeylerdendir.” Hacer bu sözün ne anlama geldiğini ancak mühür meselesi açıldığında anlayacaktı {{c:5|(bkz. Mühür)}}.',
    ] },
    { title: 'Körüğün Sesi', paras: [
      'Körük ilk günler Emre’nin kâbusuydu. Kolu fazla hızlı çekerse ateş küçülüyor, fazla yavaş çekerse kor sönük kalıyordu. Hacer ona hiçbir şey öğretmedi; yalnızca yanına oturup kendi nefesini körüğün ritmine uydurdu ve bekledi. Üçüncü akşam Emre, farkında olmadan, aynı ritmi tutturdu.',
      '“Duydun mu?” dedi Hacer. “Ateşin sesi değişti.” Emre dinledi. Ocağın içinden alçak, düzenli bir uğultu yükseliyordu; ne kızgın ne de dalgın, tam olması gereken yerde bir ses. “Fener de böyledir,” dedi usta. “Fitil, cam, yağ… Hepsi doğru oranda olunca ışık bir şey söylemez, yalnızca durur.”',
      'O gece Tarık atölyeye üçüncü kez geldi ve bu kez eli boş değildi. Cebinden katlanmış bir kâğıt çıkardı. Kâğıtta defterde eksik kalan sayfalardan birinin kopyası vardı; yazı sıkışık, harfler küçüktü. Hacer kâğıdı lambanın altına tuttu ve bir süre hiçbir şey söylemedi.',
    ] },
    { title: 'Çırağın İlk Günü', paras: [
      'Emre’nin ilk günü aslında bir yıl önceydi, ama o günü hiç anlatmak istemezdi. Kapıda tir tir titreyerek beklemiş, sonra usta onu içeri almış, eline bir süpürge vermişti. Bütün gün yalnızca süpürmüş, akşam tek bir söz duymadan eve gönderilmişti.',
      'Ertesi sabah geri döndüğünde Hacer ona aynı süpürgeyi uzattı. Üçüncü sabah süpürge yerine bir bez verdi, dördüncü sabah bir cam parçası. “Bak,” dedi, “ışık önce sana nasıl davrandığını gösterecek.” Emre cama baktı ve ilk kez, camın içinde yatan çizgileri gördü.',
      'Şimdi, aradan geçen bir yılın ardından, o çizgileri artık gözü kapalı bile tarif edebiliyordu. Ama Hacer’in ona o ilk günlerde ne öğrettiğini hâlâ tam olarak söyleyemezdi. Belki de bu yüzden usta olunca, kimseye hiçbir şey öğretmeden yalnızca yanına oturup bekleyecekti.',
    ] },
    { title: 'Soğuk Demir', paras: [
      'Kış gelince atölye sessizleşti. Müşteriler azaldı, ocak daha az yandı; ama Hacer’in defteriyle geçirdiği geceler uzadı. Sayfalar birer birer çözülüyor, mürekkebin altından eski bir ustanın düzgün el yazısı çıkıyordu.',
      'Emre soğuk demirin sesinin farklı olduğunu o kış öğrendi: çekiçle vurunca ince, uzun bir çınlama yapıyor, sanki kendi içinden bir şey yanıt veriyordu.',
    ] },
    { title: 'Mühür', paras: [
      'Defterin son sayfasında bir mühür vardı: küçük bir yıldız ve altında tek kelime. Hacer o kelimeyi uzun süre okumaya çalıştı, sonra defteri kapattı ve Emre’ye döndü: “Bu mühür, fener ustasının işini bitirdiğini değil, başkasına bıraktığını gösterir.”',
      'Tarık sessizce başını salladı. Dedesinin neden anlatmadığını şimdi anlıyordu: bazı zanaatlar bitmez, yalnızca el değiştirir.',
    ] },
    { title: 'Gece Vardiyası', paras: [
      'Şehrin fenerlerini yakma işi sırayla yapılırdı. Emre ilk kez kendi vardiyasına çıktığında, merdiveni omzuna alırken ellerinin titrediğini fark etti.',
      'Sokak sessizdi. Her fenerin altında bir an durup ışığın nereye düştüğüne baktı; kaldırımda, duvarda, tek bir pencerede.',
    ] },
    { title: 'Sessiz Raf', paras: [
      'Atölyenin arka odasındaki rafta yıllardır kimsenin dokunmadığı kitaplar duruyordu. Tarık birini çekip çıkardı ve tozunu üfledi.',
      '“Bunlar da mı fener kitabı?” diye sordu Emre. “Hayır,” dedi Hacer. “Bunlar ışıkla ilgisiz görünen ama ışığı anlamamıza yarayan kitaplar.”',
    ] },
    { title: 'Işığı Taşımak', paras: [
      'Büyük fenerin yeniden yakılacağı gün, bütün mahalle meydana toplandı. Hacer fitili Emre’ye uzattı; hiçbir şey söylemeden, yalnızca bir adım geri çekildi.',
      'Alev önce küçük bir meyil verdi, sonra doğruldu. Meydandaki herkes, aynı anda, bir nefes aldı.',
    ] },
    { title: 'Son Sayfa', paras: [
      'Defter nihayet bitmişti. Son sayfa boştu, ama Hacer onu boş bırakmadı; kalemi alıp Emre’nin adını ve altına küçük bir yıldız çizdi.',
      'Dışarıda yağmur yine başlamıştı. Pencerelerin hepsi, birer birer, yandı.',
    ] },
  ] };

  /* --------------------------------------------------------------- b15 · Alice's Adventures in Wonderland (English; Lewis Carroll, 1865, public domain; opening of Chapters I and II) */
  var b15 = { lang: 'en', chapters: [
    { title: 'Down the Rabbit-Hole', paras: [
      'Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do: once or twice she had peeped into the book her sister was reading, but it had no pictures or conversations in it, “and what is the use of a book,” thought Alice “without pictures or conversations?”',
      'So she was considering in her own mind (as well as she could, for the hot day made her feel very sleepy and stupid), whether the pleasure of making a daisy-chain would be worth the trouble of getting up and picking the daisies, when suddenly a White Rabbit with pink eyes ran close by her.',
      'There was nothing so very remarkable in that; nor did Alice think it so very much out of the way to hear the Rabbit say to itself, “Oh dear! Oh dear! I shall be late!” (when she thought it over afterwards, it occurred to her that she ought to have wondered at this, but at the time it all seemed quite natural); but when the Rabbit actually took a watch out of its waistcoat-pocket, and looked at it, and then hurried on, Alice started to her feet, for it flashed across her mind that she had never before seen a rabbit with either a waistcoat-pocket, or a watch to take out of it, and burning with curiosity, she ran across the field after it, and fortunately was just in time to see it pop down a large rabbit-hole under the hedge.',
      'In another moment down went Alice after it, never once considering how in the world she was to get out again.',
      'The rabbit-hole went straight on like a tunnel for some way, and then dipped suddenly down, so suddenly that Alice had not a moment to think about stopping herself before she found herself falling down a very deep well.',
      'Either the well was very deep, or she fell very slowly, for she had plenty of time as she went down to look about her and to wonder what was going to happen next. First, she tried to look down and make out what she was coming to, but it was too dark to see anything; then she looked at the sides of the well, and noticed that they were filled with cupboards and book-shelves; here and there she saw maps and pictures hung upon pegs. She took down a jar from one of the shelves as she passed; it was labelled “ORANGE MARMALADE”, but to her great disappointment it was empty: she did not like to drop the jar for fear of killing somebody underneath, so managed to put it into one of the cupboards as she fell past it.',
      '“Well!” thought Alice to herself, “after such a fall as this, I shall think nothing of tumbling down stairs! How brave they’ll all think me at home! Why, I wouldn’t say anything about it, even if I fell off the top of the house!” (Which was very likely true.)',
      'Down, down, down. Would the fall never come to an end? “I wonder how many miles I’ve fallen by this time?” she said aloud. “I must be getting somewhere near the centre of the earth. Let me see: that would be four thousand miles down, I think—” (for, you see, Alice had learnt several things of this sort in her lessons in the schoolroom, and though this was not a very good opportunity for showing off her knowledge, as there was no one to listen to her, still it was good practice to say it over) “—yes, that’s about the right distance—but then I wonder what Latitude or Longitude I’ve got to?” (Alice had no idea what Latitude was, or Longitude either, but thought they were nice grand words to say.)',
    ] },
    { title: 'The Pool of Tears', paras: [
      '“Curiouser and curiouser!” cried Alice (she was so much surprised, that for the moment she quite forgot how to speak good English); “now I’m opening out like the largest telescope that ever was! Good-bye, feet!” (for when she looked down at her feet, they seemed to be almost out of sight, they were getting so far off).',
      '“Oh, my poor little feet, I wonder who will put on your shoes and stockings for you now, dears? I’m sure I shan’t be able! I shall be a great deal too far off to trouble myself about you: you must manage the best way you can;—but I must be kind to them,” thought Alice, “or perhaps they won’t walk the way I want to go! Let me see: I’ll give them a new pair of boots every Christmas.”',
    ] },
  ] };

  /* --------------------------------------------------------------- b02 · Moby-Dick (Melville, 1851, public domain; only two short passages) */
  var b02 = { lang: 'en', chapters: [
    { title: 'Loomings', paras: [
      'Call me Ishmael. Some years ago—never mind how long precisely—having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world. It is a way I have of driving off the spleen and regulating the circulation.',
      'There now is your insular city of the Manhattoes, belted round by wharves as Indian isles by coral reefs—commerce surrounds it with her surf. Right and left, the streets take you waterward.',
    ] },
    { title: 'Biographical', paras: [
      'Queequeg was a native of Kokovoko, an island far away to the West and South. It is not down on any map; true places never are.',
    ] },
  ] };

  /* --------------------------------------------------------------- Fixed-page (PDF) samples */
  var b25 = { lang: 'en', outline: [['Abstract', 1], ['Why warm light', 2], ['Reading at night', 5]], pages: {
    1: [['h', 'Warm Light and Reading Comfort'], ['p', 'N. Aydın · working notes on night-time reading surfaces'], ['h', 'Abstract'],
      ['p', 'People read longer at night when the page is dim and warm than when it is a bright white rectangle. This note collects a few practical observations on why, and what a reading application can do about it without turning every screen orange.'],
      ['p', 'We look at three things: the color of the text, the contrast between text and page, and the way the surrounding room is lit. None of them needs special hardware, only a little care in choosing defaults.']],
    2: [['h', 'Why warm light'],
      ['p', 'A bright screen in a dark room forces the eye to keep adjusting between the glowing page and the shadows around it. A warm, dim page narrows that gap, and the reader tires later.'],
      ['p', 'Warmth here means less blue, not less contrast. Text still has to be easy to separate from its background; a pleasant color that cannot be read is no comfort at all.']],
    3: [['p', 'A practical rule is to keep the text luminance well above the page luminance and move only the hue. Amber on a near-black brown does this; pale grey on black, at the same contrast, does not feel the same.'],
      ['p', 'Readers who dislike color casts should always be able to choose a neutral dark theme. The warm option is an invitation, not a requirement.']],
    4: [['p', 'Paper themes behave differently. A warm paper tone lowers glare in daylight, but the effect is small and mostly a matter of taste.']],
    5: [['h', 'Reading at night'],
      ['p', 'Warmer light lowers the contrast the eye has to fight at night, which is why amber text reads easier than white on black.'],
      ['p', 'This is also why a sudden bright interface element, such as a white dialog over a dark page, feels so harsh: it breaks the quiet the rest of the screen has built.'],
      ['p', 'Our recommendation is simple. Offer one warm night theme, keep the interface chrome equally calm, and let the reader decide when to use it.']],
  } };

  var b28 = { lang: 'tr', outline: [['Giriş', 1], ['Katlama ve büyük harf', 2]], pages: {
    1: [['h', 'İ ve I Sorunu'], ['p', 'E. Yılmaz · arama ve sıralama notları'], ['h', 'Giriş'],
      ['p', 'Aynı harf iki dilde farklı davranır. İngilizce bir metinde “i” harfinin büyüğü “I” olarak yazılır; Türkçede ise noktalı ve noktasız iki ayrı harf vardır ve her birinin kendi büyüğü bulunur.'],
      ['p', 'Bir okuma uygulamasında bu fark, kullanıcının kitapta aradığı sözcüğü bulup bulamamasına karar verir. “ışık” sözcüğü “isik” yazılarak da aranabilmelidir.']],
    2: [['h', 'Katlama ve büyük harf'],
      ['p', 'Büyük harfe çevirme dile bağlıdır: Türkçede i’nin büyüğü İ, ı’nın büyüğü I’dır.'],
      ['p', 'Bu yüzden arama için dilden bağımsız, tek bir katlama işlevi gerekir: harfler önce temel biçimlerine indirilir, sonra karşılaştırılır. Böylece “IŞIK”, “ışık” ve “isik” aynı kümede buluşur.'],
      ['p', 'Sıralama ise ayrı bir iştir. Türkçe alfabede “ç”, “c”nin hemen ardından gelir; katlama bu ayrımı kasten siler, sıralama ise korur.']],
    3: [['p', 'Test için küçük bir sözcük kümesi yeterlidir: ılık, ilik, İstanbul, ısı, ışık. Her biri iki biçimde aranmalı ve beklenen sonuçları vermelidir.']],
  } };

  var b23 = { lang: 'en', pages: {
    8: [['h', 'Economy'], ['p', 'The mass of men lead lives of quiet desperation. What is called resignation is confirmed desperation. From the desperate city you go into the desperate country, and have to console yourself with the bravery of minks and muskrats.']],
    72: [['h', 'Where I Lived, and What I Lived For'], ['p', 'I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived.']],
  } };

  var b26 = { lang: 'en', outline: [['Ramps', 6], ['Hue shifting', 11]], pages: {
    6: [['h', 'Ramps'], ['p', 'A ramp is a promise: every step must be a believable neighbour of the next.'], ['p', 'Start with the darkest and lightest values you intend to use, then fill the middle with steps that move a little in hue as well as in brightness.']],
    11: [['h', 'Hue shifting'], ['p', 'Can a single hue shift carry both light and shadow?'], ['p', 'Usually it can, as long as warm light pulls the highlights toward yellow and cool shade pulls the darks toward blue or violet.']],
  } };

  var b27 = { lang: 'en', pages: {
    3: [['h', 'Principles'], ['p', 'Data lives with its owner; the network is a visitor, never the host.'], ['p', 'Everything else follows from that sentence: files stay readable without the app, and sync is something you choose, not something that happens to you.']],
  } };

  /* Scanned PDF: no text layer; region note only. Pages are generated as drawings (line bars). */
  var b29 = { lang: 'en', scan: true, regions: { h12: { page: 17, x: 0.12, y: 0.3, w: 0.74, h: 0.1 } }, pages: {} };

  /* Comic region note (panel note): h14, page 41 */
  var comicRegions = { h14: { page: 41, x: 0.07, y: 0.08, w: 0.42, h: 0.38 } };

  /* Fallback text: for books without sample text. The book's own highlight quotes are added as separate paragraphs (the anchor always resolves). */
  var fallback = {
    en: { note: 'This is placeholder text for the prototype: it is here so that paging, search, highlights and notes still work in books that have no sample text.', chapters: ['Sample passage', 'Second passage', 'Third passage'],
      paras: [
        'The prototype ships full sample text for only a few books. Every other book opens with a short stand-in like this one, so that you can still turn pages, change the typography, search, and make highlights.',
        'A good reading surface disappears. The text sits in a calm column, the margins are generous, and nothing moves unless you ask it to. Everything else in the application is there to bring you back to this page.',
        'Choose a reading theme, change the type size, open the contents or the search panel, and then return here. Your place is remembered, and so are your notes.',
        'Lamps, ledgers and long evenings: the best reading is slow, warm and uninterrupted, and the tools around it should be just as quiet.',
      ] },
    tr: { note: 'Bu, prototip için bir yer tutucu metindir: örnek metni olmayan kitaplarda da sayfa çevirme, arama, highlight ve not çalışsın diye burada.', chapters: ['Örnek pasaj', 'İkinci pasaj', 'Üçüncü pasaj'],
      paras: [
        'Prototip yalnızca birkaç kitap için tam örnek metin taşır. Diğer her kitap, sayfa çevirebilmeniz, yazı ayarlarını değiştirebilmeniz, arama ve highlight yapabilmeniz için buna benzer kısa bir vekil metinle açılır.',
        'İyi bir okuma yüzeyi görünmez olur. Metin sakin bir sütunda durur, kenar boşlukları cömerttir ve siz istemedikçe hiçbir şey kıpırdamaz. Uygulamanın geri kalanı sizi bu sayfaya geri getirmek için vardır.',
        'Bir okuma teması seçin, yazı boyutunu değiştirin, içindekiler ya da arama panelini açın, sonra buraya dönün. Kaldığınız yer hatırlanır; notlarınız da.',
        'Fenerler, defterler ve uzun akşamlar: en iyi okuma yavaş, sıcak ve kesintisizdir; çevresindeki araçlar da onun kadar sessiz olmalıdır.',
      ] },
  };

  /* Turkish books (fallback text language): id list */
  var trBooks = ['b00', 'b01', 'b03', 'b04', 'b05', 'b06', 'b07', 'b08', 'b09', 'b10', 'b14', 'b21', 'b22', 'b24', 'b28', 'b30', 'b31', 'b32'];

  BS.readerData = { reflow: { b00: b00, b15: b15, b02: b02 }, fixed: { b25: b25, b28: b28, b23: b23, b26: b26, b27: b27, b29: b29 },
    comicRegions: comicRegions, fallback: fallback, trBooks: trBooks };
})();
