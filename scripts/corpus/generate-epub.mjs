#!/usr/bin/env node
// Synthetic EPUB generator (the pattern for adding a format). Dependency-free Node.
// Usage: node scripts/corpus/generate-epub.mjs --out <dir> [--profile <id>|all]
//
// Synthetic content only: the Turkish sample texts are written in this script, the image is a flat-color
// PNG; no personal files or copyrighted content. ZIP writing is a helper of the CBZ generator
// (`zipBuffer`), so both formats use the same safe generator.
//
// Profiles:
//   synthetic-epub3.epub           EPUB3 nav, 5 chapters, Turkish text, internal link, image
//   synthetic-epub2.epub           EPUB2 toc.ncx, 3 chapters
//   synthetic-epub-hostile.epub    script/onerror/javascript/iframe/external image/style,
//                                  href outside the archive, a huge chapter, SVG/MathML
//   synthetic-epub-encrypted.epub  encryption.xml marked as DRM (a clear error is expected)
//   synthetic-epub-fonts.epub      publisher fonts: the book's own OFL `@font-face` rules
//                                  (public/fonts), a safe CSS subset + malicious CSS/@font-face

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { solidPng, zipBuffer } from './generate-cbz.mjs';

export const GENERATOR = 'scripts/corpus/generate-epub.mjs';
export const PROFILES = [
  'synthetic-epub3.epub',
  'synthetic-epub2.epub',
  'synthetic-epub-hostile.epub',
  'synthetic-epub-encrypted.epub',
  'synthetic-epub-fonts.epub',
];

// The embedded fonts are the app's own OFL-licensed files (public/fonts; no GPL fonts):
// body = Source Serif 4 Italic (`SourceSerif4-OFL.md`), heading = Tiny5 (`Tiny5-OFL.txt`).
const PUBLIC_FONTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'public',
  'fonts',
);

const PNG = solidPng(48, 72, 24);
const CHAPTERS = [
  'Işık, İstanbul’un dar sokaklarında ılık bir akşam bıraktı.',
  'Şiir, ğ ile başlayan sözcükleri bile nazikçe taşır.',
  'İĞŞÇÖÜ harfleri bu sentetik metnin sınamasıdır.',
  'Bölümler kendi tipografimizle, tek tek okunur.',
  'Son bölüm içindekilerden ve bağlantılardan açılır.',
];

const container = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

function xhtml(title, body) {
  return `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="tr">
<head><title>${title}</title><link rel="stylesheet" href="style.css"/></head>
<body>${body}</body>
</html>`;
}

function nav() {
  return xhtml(
    'İçindekiler',
    `<nav epub:type="toc" xmlns:epub="http://www.idpf.org/2007/ops">
      <h1>İçindekiler</h1>
      <ol>
        <li><a href="ch1.xhtml#baslik">Birinci bölüm</a>
          <ol>
            <li><a href="ch1.xhtml#alt">Alt başlık</a></li>
            <li><a href="ch2.xhtml#baslik">İkinci bölüm</a></li>
          </ol>
        </li>
        <li><a href="ch3.xhtml#baslik">Üçüncü bölüm</a></li>
        <li><a href="ch4.xhtml#baslik">Dördüncü bölüm</a></li>
        <li><a href="ch5.xhtml#baslik">Beşinci bölüm</a></li>
      </ol>
    </nav>`,
  );
}

function epub3Entries() {
  const manifest = CHAPTERS.map(
    (_, index) =>
      `<item id="c${index + 1}" href="ch${index + 1}.xhtml" media-type="application/xhtml+xml"/>`,
  ).join('');
  const spine = CHAPTERS.map(
    (_, index) => `<itemref idref="c${index + 1}"/>`,
  ).join('');
  return [
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf8') },
    { name: 'META-INF/container.xml', data: Buffer.from(container, 'utf8'), method: 'deflate' },
    {
      name: 'OEBPS/content.opf',
      data: Buffer.from(
        `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">synthetic-epub3</dc:identifier>
    <dc:title>Kızıl Haritacı</dc:title>
    <dc:creator>S. Dumas</dc:creator>
    <dc:language>tr</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="plate" href="images/plate.png" media-type="image/png"/>
    <item id="css" href="style.css" media-type="text/css"/>
    ${manifest}
  </manifest>
  <spine>${spine}</spine>
</package>`,
        'utf8',
      ),
      method: 'deflate',
    },
    { name: 'OEBPS/nav.xhtml', data: Buffer.from(nav(), 'utf8'), method: 'deflate' },
    {
      name: 'OEBPS/images/plate.png',
      data: PNG,
    },
    {
      name: 'OEBPS/style.css',
      data: Buffer.from('body { background: #000; color: #fff; display: none; }', 'utf8'),
      method: 'deflate',
    },
    ...CHAPTERS.map((text, index) => ({
      name: `OEBPS/ch${index + 1}.xhtml`,
      data: Buffer.from(
        xhtml(
          `Bölüm ${index + 1}`,
          `<h1 id="baslik">Bölüm ${index + 1}</h1>
           ${index === 0 ? '<h2 id="alt">Alt başlık</h2>' : ''}
           <p>${text}</p>
           ${index === 0 ? '<p><img src="images/plate.png" alt="Harita"/></p>' : ''}
           ${index === 0 ? '<p><a href="ch2.xhtml#baslik">İkinci bölüme git</a> · <a href="#alt">Alt başlık</a></p>' : ''}
           ${index === 1 ? '<p><a href="ch1.xhtml#baslik">Geri</a></p>' : ''}
           <p><a href="https://example.invalid/kaynak">Dış kaynak</a></p>`,
        ),
        'utf8',
      ),
      method: 'deflate',
    })),
  ];
}

function epub2Entries() {
  const manifest = [1, 2, 3]
    .map(
      (index) =>
        `<item id="c${index}" href="ch${index}.xhtml" media-type="application/xhtml+xml"/>`,
    )
    .join('');
  const spine = [1, 2, 3].map((index) => `<itemref idref="c${index}"/>`).join('');
  const navPoints = [1, 2, 3]
    .map(
      (index) =>
        `<navPoint id="n${index}" playOrder="${index}"><navLabel><text>Bölüm ${index}</text></navLabel><content src="ch${index}.xhtml#baslik"/>${
          index === 1
            ? '<navPoint id="n1a" playOrder="1"><navLabel><text>Alt başlık</text></navLabel><content src="ch1.xhtml#alt"/></navPoint>'
            : ''
        }</navPoint>`,
    )
    .join('');
  return [
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf8') },
    { name: 'META-INF/container.xml', data: Buffer.from(container, 'utf8') },
    {
      name: 'OEBPS/content.opf',
      data: Buffer.from(
        `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Eski Harita</dc:title><dc:creator>Anonim</dc:creator><dc:language>tr</dc:language>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    ${manifest}
  </manifest>
  <spine toc="ncx">${spine}</spine>
</package>`,
        'utf8',
      ),
      method: 'deflate',
    },
    {
      name: 'OEBPS/toc.ncx',
      data: Buffer.from(
        `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>${navPoints}</navMap></ncx>`,
        'utf8',
      ),
      method: 'deflate',
    },
    ...[1, 2, 3].map((index) => ({
      name: `OEBPS/ch${index}.xhtml`,
      data: Buffer.from(
        xhtml(
          `Bölüm ${index}`,
          `<h1 id="baslik">Bölüm ${index}</h1>${index === 1 ? '<h2 id="alt">Alt başlık</h2>' : ''}<p>${CHAPTERS[index - 1]}</p>`,
        ),
        'utf8',
      ),
      method: 'deflate',
    })),
  ];
}

const HOSTILE_DEV = 'Uzun bölüm. '.repeat(48_000);

function hostileEntries() {
  return [
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf8') },
    { name: 'META-INF/container.xml', data: Buffer.from(container, 'utf8') },
    {
      name: 'OEBPS/content.opf',
      data: Buffer.from(
        `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Zararlı EPUB</dc:title><dc:creator>Test</dc:creator><dc:language>tr</dc:language>
  </metadata>
  <manifest>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="c3" href="ch3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine>
</package>`,
        'utf8',
      ),
      method: 'deflate',
    },
    {
      name: 'OEBPS/ch1.xhtml',
      data: Buffer.from(
        xhtml(
          'Zararlı',
          `<h1 id="baslik">Zararlı örnek</h1>
           <script>alert(1)</script>
           <p style="display:none">style ile gizli içerik</p>
           <p><img src="x" onerror="alert(2)" alt="onerror"/></p>
           <p><a href="javascript:alert(3)">javascript bağlantısı</a></p>
           <iframe src="https://evil.example/x"></iframe>
           <p><img src="https://evil.example/x.png" alt="dış görsel"/></p>
           <p><a href="../../x">arşiv dışı</a></p>
           <svg xmlns="http://www.w3.org/2000/svg"><script>alert(4)</script><text>svg</text></svg>
           <math><mtext>math</mtext></math>
           <p>Metin gövdesi.</p>`,
        ),
        'utf8',
      ),
      method: 'deflate',
    },
    {
      name: 'OEBPS/ch2.xhtml',
      data: Buffer.from(
        xhtml('Dev bölüm', `<h1>Dev bölüm</h1><p>${HOSTILE_DEV}</p>`),
        'utf8',
      ),
      method: 'deflate',
    },
    {
      name: 'OEBPS/ch3.xhtml',
      data: Buffer.from(xhtml('Son', '<h1>Son</h1><p>Son bölüm.</p>'), 'utf8'),
      method: 'deflate',
    },
  ];
}

function encryptedEntries() {
  const entries = epub3Entries();
  entries.push({
    name: 'META-INF/encryption.xml',
    data: Buffer.from(
      `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"
            xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/ch1.xhtml"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>`,
      'utf8',
    ),
    method: 'deflate',
  });
  return entries;
}

const FONTS_CSS = `/* Sentetik yayıncı CSS'i: güvenli alt küme + atılması gerekenler (ADR-054). */
@import url("https://evil.example/leak.css");
@font-face { font-family: "Kitap Serif"; font-style: italic; src: url("../fonts/KitapSerif-Italic.woff2") format("woff2"), url(https://evil.example/f.woff2); }
@font-face { font-family: "Kitap Pixel"; src: url(../fonts/KitapPixel.woff2) format("woff2"); }
@font-face { font-family: "Dis Kaynak"; src: url(https://evil.example/dis.woff2); }
@font-face { font-family: "Veri"; src: url(data:font/woff2;base64,d09GMgABAAAAAA==); }
@font-face { font-family: "Kacis"; src: url(../../../etc/passwd); }
body { font-family: "Kitap Serif", Georgia, serif; font-style: italic; text-align: justify; margin: 0; color: #f00; background: #000; line-height: 3; }
h1 { font-family: "Kitap Pixel", monospace; font-style: normal; font-size: 1.6em; text-transform: uppercase; letter-spacing: 0.05em; position: fixed; top: 0; }
p.ilk::first-letter { font-size: 300%; font-weight: bold; }
p + p { text-indent: 1.5em; }
.kucuk { font-variant: small-caps; letter-spacing: 0.08em; font-size: 12px; }
#app, .bs-library, button { display: none !important; }
body::before { content: "SIZINTI"; }
@media (min-width: 1px) { p { text-align: right; } }
`;

function fontsEntries() {
  const chapter = (index, body) => ({
    name: `OEBPS/ch${index}.xhtml`,
    data: Buffer.from(
      `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="tr">
<head><title>Bölüm ${index}</title><link rel="stylesheet" type="text/css" href="css/book.css"/><style>.satir { font-variant: small-caps; } p.inline { text-align: center; position: absolute; }</style></head>
<body>${body}</body>
</html>`,
      'utf8',
    ),
    method: 'deflate',
  });
  return [
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf8') },
    { name: 'META-INF/container.xml', data: Buffer.from(container, 'utf8'), method: 'deflate' },
    {
      name: 'OEBPS/content.opf',
      data: Buffer.from(
        `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">synthetic-epub-fonts</dc:identifier>
    <dc:title>Harf Atölyesi</dc:title>
    <dc:creator>S. Dumas</dc:creator>
    <dc:language>tr</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="css/book.css" media-type="text/css"/>
    <item id="f1" href="fonts/KitapSerif-Italic.woff2" media-type="font/woff2"/>
    <item id="f2" href="fonts/KitapPixel.woff2" media-type="font/woff2"/>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>`,
        'utf8',
      ),
      method: 'deflate',
    },
    {
      name: 'OEBPS/nav.xhtml',
      data: Buffer.from(
        `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>İçindekiler</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml#baslik">Harfler</a></li><li><a href="ch2.xhtml#baslik">Satırlar</a></li></ol></nav></body></html>`,
        'utf8',
      ),
      method: 'deflate',
    },
    { name: 'OEBPS/css/book.css', data: Buffer.from(FONTS_CSS, 'utf8'), method: 'deflate' },
    {
      name: 'OEBPS/fonts/KitapSerif-Italic.woff2',
      data: fs.readFileSync(path.join(PUBLIC_FONTS, 'SourceSerif4-It.woff2')),
    },
    {
      name: 'OEBPS/fonts/KitapPixel.woff2',
      data: fs.readFileSync(path.join(PUBLIC_FONTS, 'Tiny5-Regular.woff2')),
    },
    chapter(
      1,
      `<h1 id="baslik">Harfler</h1>
       <p class="ilk">Işık, İstanbul’un dar sokaklarında ılık bir akşam bıraktı; sayfa kitabın kendi yazı tipiyle dizildi.</p>
       <p>İkinci paragraf girintiyle başlar ve iki yana yaslanır; ğ, ş, ı, İ harfleri doğru çizilir.</p>
       <p class="kucuk">Küçük büyük harf ve harf aralığı</p>
       <p class="inline">Satır içi stil kapsamı</p>
       <p style="text-align: center; position: fixed; color: red">Satır içi stil: yalnız hizalama kalır.</p>`,
    ),
    chapter(
      2,
      `<h1 id="baslik">Satırlar</h1>
       <p class="ilk">Son bölüm. Seçim, vurgu ve arama kitabın yazı tipinde de aynı metne bağlanır.</p>
       <p>Bir daha: ışık, gölge ve İstanbul.</p>`,
    ),
  ];
}

/** Profile -> ZIP entries. */
export function entriesFor(profile) {
  switch (profile) {
    case 'synthetic-epub3.epub':
      return epub3Entries();
    case 'synthetic-epub2.epub':
      return epub2Entries();
    case 'synthetic-epub-hostile.epub':
      return hostileEntries();
    case 'synthetic-epub-encrypted.epub':
      return encryptedEntries();
    case 'synthetic-epub-fonts.epub':
      return fontsEntries();
    default:
      throw new Error(`bilinmeyen profil: ${profile}`);
  }
}

export function generateEpub(opts) {
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const ids = opts.profile === undefined || opts.profile === 'all' ? PROFILES : [opts.profile];
  return ids.map((id) => {
    const file = path.join(outDir, id);
    fs.writeFileSync(file, zipBuffer(entriesFor(id)));
    return file;
  });
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') opts.outDir = argv[(i += 1)];
    else if (argv[i] === '--profile') opts.profile = argv[(i += 1)];
    else throw new Error(`bilinmeyen bayrak: ${argv[i]}`);
  }
  if (!opts.outDir) throw new Error('--out gerekli');
  return opts;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const file of generateEpub(parseArgs(process.argv.slice(2)))) console.log(file);
}
