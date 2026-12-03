<div align="center">

<img src="docs/media/hero.png" alt="BookSmith: kitapların dövüldüğü ve okunduğu sıcak bir piksel sanatı demirhane" width="100%">

# BookSmith

**Okuduğunu hatırlayan sakin bir oda.**
PDF, EPUB, çizgiroman ve notların için yerel-öncelikli bir masaüstü okuyucu.

[![CI](https://github.com/Elfonius/booksmith/actions/workflows/ci.yml/badge.svg)](https://github.com/Elfonius/booksmith/actions/workflows/ci.yml)
[![Lisans: BUSL-1.1](https://img.shields.io/badge/lisans-BUSL--1.1-8a5a2b)](LICENSE)
[![Platformlar: Windows | macOS | Linux](https://img.shields.io/badge/platformlar-Windows%20%7C%20macOS%20%7C%20Linux-4b6a78)](#indirme-ve-kurulum)
[![Durum: erken önizleme](https://img.shields.io/badge/durum-erken%20%C3%B6nizleme%20v0.1.4-c28a2c)](#proje-durumu-ve-bilinen-sınırlar)
[![Tauri 2, Rust ve React ile yapıldı](https://img.shields.io/badge/yap%C4%B1m-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React-5b7a4a)](#kaynaktan-derleme)

[English](README.md) | **Türkçe**

[![Microsoft Store'dan indir](https://img.shields.io/badge/Microsoft%20Store-%C4%B0ndir-2b5d8c?style=for-the-badge&logo=microsoft&logoColor=white)](https://apps.microsoft.com/detail/9NHTHBG727ZH)
[![Windows için indir](https://img.shields.io/badge/Windows%20i%C3%A7in%20indir-4b6a78?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_x64-setup.exe)
[![macOS için indir](https://img.shields.io/badge/macOS%20i%C3%A7in%20indir-8a5a2b?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_universal.dmg)
[![Linux .deb indir](https://img.shields.io/badge/Linux%20.deb%20indir-c28a2c?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_amd64.deb)
[![Linux AppImage indir](https://img.shields.io/badge/Linux%20AppImage%20indir-5b7a4a?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_amd64.AppImage)

<sub>v0.1.4 · imzasız erken önizleme · [tüm indirmeler ve sağlama toplamları](https://github.com/Elfonius/booksmith/releases/latest)</sub>

</div>

BookSmith bütün okumalarını tek ve sakin bir yerde toplar. Bir kitabı aç, oku, vurgula, not al, pencereyi kapat; yarın tam kaldığın yerden devam et. Kütüphanen, notların ve ilerlemen kendi bilgisayarında durur: hesap, bulut ve telemetri yoktur; isteğe bağlı Çırak'ı bilerek açmadıkça uygulama hiçbir ağ isteği yapmaz. BookSmith **kaynağı açık (source-available)** bir yazılımdır (Business Source License 1.1); OSI onaylı "açık kaynak" değildir. Bkz. [Lisans](#lisans).

<p align="center">
  <img src="docs/media/screenshots/library-night.png" alt="BookSmith kütüphanesi, Demirhane gece temasında: kapaklar, ilerleme ve kaldığın yer kartı" width="100%">
  <br>
  <sub>Gece Demirhane'de rafın: kapaklar, ilerleme ve "kaldığın yer". (Ekran görüntülerinde arayüz, aksi belirtilmedikçe İngilizcedir.)</sub>
</p>

## Ekran görüntüleri

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/reader-night-tr.png" alt="Gece, tam Türkçe arayüzde Türkçe bir EPUB: vurgu ve not">
      <br><sub>Gece, tam Türkçe arayüz: Türkçe bir EPUB'da vurgu ve not.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/reader-night-selection.png" alt="Okuyucuda metin seçilince Vurgula, Not ve renk seçenekleri olan bir balon açılır">
      <br><sub>Metni seçince balon Vurgula, Not ve renkleri sunar.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/notebook-night.png" alt="Birkaç kitaptan toplanan vurguları ve notları listeleyen Defter ekranı">
      <br><sub>Defter, tüm kitaplarındaki vurguları ve notları toplar.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/apprentice-night.png" alt="Çırak, yanıtını etiketli bölümlerle ve tıklanabilir kaynak çipleriyle veriyor">
      <br><sub>İsteğe bağlı Çırak, etiketli bölümler ve tıklanabilir kaynak çipleriyle yanıt verir. Varsayılan olarak kapalıdır.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/room-night.png" alt="Oda ekranı: ateşin başında atölye, isteğe bağlı ortam sesiyle">
      <br><sub>Ateşin başında atölye, isteğe bağlı ortam sesiyle.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/library-day.png" alt="Aynı kütüphane, Demirhane gündüz temasında">
      <br><sub>Aynı raf, Demirhane gündüz temasında.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/reader-day.png" alt="Gündüz okuma: vurgular ve notlar kenar panelinde">
      <br><sub>Gündüz okuma: vurgular ve notlar panelde.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/apprentice-day.png" alt="Gündüz temasında Çırak">
      <br><sub>Gündüz temasında Çırak.</sub>
    </td>
  </tr>
</table>

<sub>Bütün ekran görüntüleri, bir test kütüphanesindeki uydurma, özgün metinli (CC0) kitapları gösterir ve gerçek uygulamadan alınmıştır. Çırak görüntülerindeki yanıt gerçek bir modelden değil, yerel bir test sağlayıcısından gelen yazılı bir metindir. Ayrıca her şeyi koruyup süsü bırakan, düz bir **Sade** tema (açık ve koyu) da vardır.</sub>

## Özellikler

### Okuma

- **PDF, EPUB, CBZ, CBR, TXT, Markdown ve DOCX** için tek bir yerel kütüphane. Çizgiroman arşivleri dönüştürmeden açılır; DOCX güvenli metne çevrilip Markdown gibi okunur, görseller yer tutucu olarak gösterilir.
- Okuma konumun sürekli kaydedilir; çökme ya da zorla kapatma sonrasında geri yüklenir.
- PDF: sayfa sayfa, çift sayfa ve sürekli kaydırma kipleri, metin seçimi, kitap içi arama ve taranmış sayfalar için bölge notları.
- EPUB: sayfalı ve kaydırmalı akış. Kitap içeriği güvenilmez sayılır: betik yok, dış kaynak yok.
- Çizgiroman: sağdan sola, çift sayfa ve uzun şerit okuma.
- Okurken araç çubuğu sessizce gizlenir.

### Kütüphane

- Kitaplar bulundukları yerde kalır. BookSmith dosyalarını salt okunur açar; taşımaz, değiştirmez.
- Koleksiyonlar, yer imleri ve "kaldığın yer" kartı.
- Türkçeye uygun arama: `isik` yazınca "ışık" bulunur.

### Notlar ve Defter

- Anlamlarına göre renklendirilmiş vurgular, bir pasaja ya da bir bölgeye bağlı notlar ve yer imleri.
- Defter, bütün kitaplarındaki vurguları ve notları bir araya getirir. JSON ya da Markdown olarak dışa aktarabilirsin (Obsidian'a hazır); JSON dışa aktarmanın gidiş-dönüşü test edilmiştir.
- Çapa onarımı bir notu asla silmez ve sessizce başka yere taşımaz. Pasaj artık bulunamazsa not, yetim olarak görünür kalır.

### Oda

- İsteğe bağlı okuma ambiyansı (ocak ve atölye sesleri) ve odak zamanlayıcısı. İkisi de sen açana kadar kapalıdır. Günlük seri sayaçları ve suçluluk yaratan göstergeler yoktur.

### Çırak (isteğe bağlı yapay zekâ)

- Varsayılan olarak kapalıdır. Sağlayıcıyı ve anahtarı sen getirirsin; anahtar işletim sisteminin kimlik bilgisi deposunda saklanır.
- Yanıtlar nereden geldiklerine göre etiketlenir: metinden, hafızadan (kendi notların ve okumaların), yorum ya da genel bilgi.
- Sürprizbozan konusunda özenlidir; okuma konumunun ötesine geçmez.
- Sen açıp bir sağlayıcı ayarlamadıkça hiçbir şey hiçbir yere gönderilmez.

### Temalar ve diller

- **Demirhane** (sıcak bir piksel sanatı atölye; gündüz ve gece) ve **Sade** (açık ve koyu), bir de kitap başına okuma temaları.
- İngilizce (varsayılan) ve Türkçe, hem arayüzde hem aramada birinci sınıftır.

### Gizlilik

- Yerel-öncelikli: hesap yok, bulut yok, telemetri yok. Varsayılan olarak ağ isteği yok; tek istisna Çırak'tır ve yalnızca sen açtıktan sonra.
- Uygulama yalnızca kendi veri klasörlerine ve senin seçtiğin dışa aktarma konumlarına yazar.
- Windows'ta, işletim sisteminin WebView2 bileşeni kendi başına Microsoft hizmetlerine bağlanabilir; bu, BookSmith'in kodunun dışındadır. Bkz. [`docs/security.md`](docs/security.md).

<a id="indirme-ve-kurulum"></a>

## İndirme ve kurulum

[Sürümler sayfasındaki](https://github.com/Elfonius/booksmith/releases) her sürüm, projenin [sürüm iş akışı](.github/workflows/release.yml) tarafından derlenmiş her sistem için bir paket ve bir `SHA256SUMS.txt` dosyası içerir: Windows kurulum dosyası (`.exe`), macOS disk görüntüsü (`.dmg`) ve Linux paketleri (`.deb` ve `.AppImage`). Bu erken bir önizlemedir ve GitHub kurulum paketleri **kod imzalı değildir**; bu yüzden işletim sistemin ilk açılışta seni uyaracaktır. İndirdiğin dosyayı doğrulamak için SHA-256 değerini `SHA256SUMS.txt` ile karşılaştır (Windows'ta `Get-FileHash <dosya> -Algorithm SHA256`, macOS ve Linux'ta `shasum -a 256 <dosya>`).

İndirmeler (v0.1.4):

- Windows (önerilen): [Microsoft Store — BookSmith Reader](https://apps.microsoft.com/detail/9NHTHBG727ZH)
- Windows: [`BookSmith_0.1.4_x64-setup.exe`](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_x64-setup.exe)
- macOS: [`BookSmith_0.1.4_universal.dmg`](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_universal.dmg)
- Linux: [`BookSmith_0.1.4_amd64.deb`](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_amd64.deb) ya da [`BookSmith_0.1.4_amd64.AppImage`](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_amd64.AppImage)
- Sağlama toplamları: [`SHA256SUMS.txt`](https://github.com/Elfonius/booksmith/releases/latest/download/SHA256SUMS.txt)

**Microsoft Store (önerilen).** Windows'ta [Microsoft Store'dan BookSmith Reader](https://apps.microsoft.com/detail/9NHTHBG727ZH) kur. Store kopyası Microsoft tarafından imzalanır, bu yüzden SmartScreen uyarı vermez ve güncellemeler Store'dan gelir. Verilerini `%APPDATA%\BookSmith-Store` altında tutar; kurulum dosyasıyla kurulan kopyadan ayrıdır. Notları iki kopya arasında Notebook JSON dışa ve içe aktarımıyla taşı.

**Windows 11 kurulum dosyası** (`BookSmith_0.1.4_x64-setup.exe`)

1. Kurulum dosyasını çalıştır. Mevcut kullanıcı için kurulur, yönetici hakkı gerekmez.
2. SmartScreen "Windows bilgisayarınızı korudu" derse **Daha fazla bilgi → Yine de çalıştır**'ı seç.
3. Kurulum dilini (İngilizce ya da Türkçe) seç ve kurulumu bitir.

Verilerin `%APPDATA%\BookSmith` altında durur. Kaldırmak için Ayarlar → Uygulamalar'ı kullan; kaldırıcı, veri silme kutusunu işaretlemedikçe notlarını ve ilerlemeni korur. Ayrıntılar: [`docs/release/install.md`](docs/release/install.md).

**macOS** (`.dmg`, macOS 11 ve üzeri)

1. Disk görüntüsünü aç ve BookSmith'i Uygulamalar'a sürükle.
2. Uygulama imzalı olmadığı için Gatekeeper açmayı reddedebilir. Uygulamaya sağ tıkla (ya da Control ile tıkla) ve **Aç**'ı seç; ya da Sistem Ayarları → Gizlilik ve Güvenlik'ten **Yine de Aç**'ı seç.

**Linux** (`.deb` ya da `.AppImage`)

- `.deb`: paket yöneticinle kur, örneğin `sudo apt install ./<indirilen-dosya>.deb`. `libwebkit2gtk-4.1-0`, `libgtk-3-0`, `libayatana-appindicator3-1` ve `libsecret-1-0` paketlerine bağlıdır.
- AppImage: çalıştırılabilir yap (`chmod +x`) ve çalıştır. `libfuse2` gerekebilir.

macOS ve Linux paketleri sürüm iş akışıyla derlenir, ancak henüz elle denenmemiştir.

<a id="kaynaktan-derleme"></a>

## Kaynaktan derleme

Gerekenler:

- Node.js 24 ve pnpm 11 (depo `pnpm@11.24.0` sürümünü sabitler)
- Rust 1.90 ya da daha yenisi (çalışma alanı Rust edition 2024 kullanır; `rust-version` `Cargo.toml` içinde tanımlıdır)
- Windows: Microsoft C++ Build Tools ("Desktop development with C++" iş yüküyle Visual Studio Build Tools) ve WebView2 (Windows 11 ile gelir)
- macOS: Xcode Komut Satırı Araçları (`xcode-select --install`)
- Linux: CI'da kurulduğu gibi Tauri sistem kütüphaneleri:

```sh
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libsecret-1-dev pkg-config build-essential libfuse2 patchelf squashfs-tools
```

Sonra:

```sh
pnpm install
pnpm dev          # sahte IPC ile tarayıcı önizlemesi
pnpm tauri dev    # masaüstü penceresi
pnpm tauri build  # üretim derlemesi ve kurulum paketleri
```

`pnpm verify` lint, biçim denetimi, tip denetimi, birim testleri ve derlemeyi çalıştırır; `cargo test --workspace` Rust testlerini çalıştırır. Mimari notları: [`docs/architecture.md`](docs/architecture.md).

<a id="proje-durumu-ve-bilinen-sınırlar"></a>

## Proje durumu ve bilinen sınırlar

BookSmith bir **erken önizlemedir (v0.1.4)**. Kullanılabilir, ama pürüzler olabilir. Ayrıntılar için [değişiklik günlüğüne](CHANGELOG.md) bak.

- **İmzasız kurulum paketleri.** GitHub kurulum dosyaları kod imzalı değildir: Windows SmartScreen ve macOS Gatekeeper uyarı verir. Windows'taki Microsoft Store sürümü Microsoft tarafından imzalanır ve uyarı vermez.
- **macOS ve Linux daha az denendi.** Paketler sürüm iş akışıyla derleniyor, ama şimdiye kadarki testlerin çoğu Windows 11'de yapıldı.
- **Otomatik güncelleme yok.** Yeni sürümleri elle kur.
- **Çırak (yapay zekâ) isteğe bağlıdır, varsayılan olarak kapalıdır ve pürüzleri vardır.** Senin getireceğin bir sağlayıcı ve anahtar gerektirir.
- **CBR ve DOCX sınırlarla desteklenir.** Şifreli ya da birden çok cilde bölünmüş CBR dosyaları açılmaz. DOCX, Markdown benzeri bir metin alt kümesine çevrilir: metin kutuları, kayan nesneler, üst ve alt bilgiler, yorumlar ve sayfa düzeni atlanır; görseller yer tutucu olarak görünür.
- Kurulum paketinin desteklenen biçimler için eklediği "Birlikte aç" girdileri henüz gerçek bir kurulumda doğrulanmadı.

## Katkı

Sorunlar (issue) memnuniyetle karşılanır: hata bildirimi, özellik isteği ve ticari lisans soruları için şablonlar var. **Pull request'ler henüz kabul edilmiyor** ve katkı koşulları netleşmediği için incelenmeden kapatılır. Ayrıntılar [`CONTRIBUTING.md`](CONTRIBUTING.md) dosyasında; [Davranış Kuralları](CODE_OF_CONDUCT.md) her yerde geçerlidir.

## Güvenlik

Güvenlik açıklarını herkese açık bir issue ile değil, GitHub'ın özel güvenlik açığı bildirimi (private vulnerability reporting) üzerinden gizlice bildir (Security sekmesi → **Report a vulnerability**). Bkz. [`SECURITY.md`](SECURITY.md) ve [`docs/security.md`](docs/security.md) içindeki tehdit modeli.

<a id="lisans"></a>

## Lisans

BookSmith **kaynağı açık (source-available)** bir yazılımdır, OSI onaylı "açık kaynak" değildir: [Business Source License 1.1](LICENSE) ile lisanslıdır. Kişisel, eğitim, araştırma ve kurum içi kullanım ücretsizdir; satmak ya da ücretli bir ürün veya hizmetin parçası olarak sunmak ticari lisans gerektirir; her sürüm, Değişiklik Tarihinde (Change Date) Apache-2.0'a dönüşür. Bağlayıcı metin [`LICENSE`](LICENSE) dosyasıdır; aşağıda Ek Kullanım İznini (Additional Use Grant) özgün İngilizcesiyle aktarıyoruz ve sade bir dille açıklıyoruz.

> You may make production use of the Licensed Work for your own personal, educational, research, internal business or organizational purposes, including use by your employees, contractors and members, and you may copy, modify and redistribute the Licensed Work free of charge, provided that your use does not include a Commercial Offering.

Kısaca: kişisel, eğitim, araştırma ya da kurum içi kullanım için BookSmith'i ücretsiz kullanabilir, kopyalayabilir, değiştirebilir ve ücretsiz olarak yeniden dağıtabilirsin; yeter ki kullanımın bir "Ticari Sunum" (Commercial Offering) içermesin.

"Ticari Sunum", BookSmith'i, değiştirilmiş bir sürümünü ya da ondan türetilmiş bir işi, üçüncü kişilere bedel ya da başka bir karşılık karşılığında sunmak; ya da satılan, lisanslanan, abonelikle verilen, ücretle barındırılan veya başka biçimde gelir getiren bir ürün ya da hizmetin parçası olarak ya da onu desteklemek için sunmaktır (reklam, ortaklık ya da veriden türeyen gelir; satılan bir donanım veya yazılımla birlikte paketleme; asıl değeri BookSmith olan ücretli destek, eğitim ya da danışmanlık dahil). Ücretsiz ve ticari olmayan bir dağıtım için alınan gönüllü bağış ve sponsorluklar, o dağıtımı tek başına ticari yapmaz.

Ticari Sunum sayılan bir şey yapmak istiyorsan ayrı bir ticari lisansa ihtiyacın var: "Commercial license request" şablonuyla bir [issue](https://github.com/Elfonius/booksmith/issues/new/choose) aç. **2030-11-27** tarihinde bu sürüm Apache License 2.0'a dönüşür. "BookSmith" adı ve Demirhane görsel kimliği, üçüncü kişilerce ticari marka ya da logo olarak kullanılmak üzere lisanslanmamıştır (bkz. [`NOTICE`](NOTICE)).

## Teşekkürler

BookSmith, açık kaynak emeğin üzerinde yükselir; bunlar arasında [Tauri](https://tauri.app/), [PDF.js](https://mozilla.github.io/pdf.js/), React, SQLite, UnRAR kaynağı (CBR arşivlerinin salt okunur çıkarımı için) ve açık lisanslı birkaç yazı tipi var. Lisanslarıyla tam liste [`docs/legal/THIRD-PARTY-NOTICES.md`](docs/legal/THIRD-PARTY-NOTICES.md) dosyasında ve uygulamanın içinde Ayarlar → Hakkında bölümünde.

`docs/media` içindeki görseller dahil piksel sanatı, BookSmith için yapay zekâ araçlarıyla üretildi ve bu depoda işlendi; bkz. [`NOTICE`](NOTICE).

Elfonius tarafından yapıldı.
