#!/usr/bin/env node
// Synthetic DOCX generator. Dependency-free Node.
// Usage: node scripts/corpus/generate-docx.mjs --out <dir> [--profile <id>|all]
// Synthetic content only: no personal files, no copyrighted text and no external resources. The same profile produces
// the same bytes (fixed clock/date, no randomness). DOCX = ZIP + XML; the `generate-cbz.mjs` ZIP writer is used.
//
// Profiles (`PROFILES`):
//   synthetic-docx-tr        with Turkish characters, heading/bold/italic/list/table/footnote/image; multi-page
//   synthetic-docx-hostile   external link, INCLUDETEXT field, macro/OLE/altChunk parts, DTD entities
//   synthetic-docx-corrupt   not a ZIP (corrupt file): "not a valid document" error
//   synthetic-docx-encrypted OLE2 + EncryptedPackage (password protected): "password protected" error
//   synthetic-docx-empty     only empty paragraphs: "empty text" error

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { zipBuffer } from './generate-cbz.mjs';

export const GENERATOR = 'scripts/corpus/generate-docx.mjs';
export const PROFILES = [
  'synthetic-docx-tr',
  'synthetic-docx-hostile',
  'synthetic-docx-corrupt',
  'synthetic-docx-encrypted',
  'synthetic-docx-empty',
];

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';

/** XML text escaping. */
export const esc = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const run = (text, props = '') =>
  `<w:r>${props === '' ? '' : `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
const para = (inner, style) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
const text = (value, style) => para(run(value), style);
const listItem = (value, numId) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${run(value)}</w:p>`;
const cell = (value) => `<w:tc>${text(value)}</w:tc>`;
const row = (...cells) => `<w:tr>${cells.map(cell).join('')}</w:tr>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}">
  <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/></w:rPr></w:rPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
</w:styles>`;

const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="${W}">
  <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
  <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

const FOOTNOTES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="${W}">
  <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
  <w:footnote w:id="1"><w:p>${run('Dipnot: haritacının defterinden alıntıdır.')}</w:p></w:footnote>
</w:footnotes>`;

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`;

const documentXml = (body) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}"><w:body>${body}</w:body></w:document>`;

const entry = (name, data) => ({
  name,
  data: Buffer.from(data, 'utf8'),
  method: 'deflate',
});

const SENTENCES = [
  'Işık, İstanbul’un dar sokaklarında ılık bir akşam bıraktı.',
  'Haritacı, kâğıdı ışığa tutup her çizginin yönünü sabırla izledi.',
  'Şiir, ğ ile başlayan sözcükleri bile nazikçe taşır; İĞŞÇÖÜ harfleri sınamadır.',
  'Dükkânın penceresinden sızan sarı ışık, sokağın taşlarına bir harita çizdi.',
];

/** Multi-page body: a few long paragraphs in each section (pagination >= 5 pages). */
function longBody() {
  const out = [text('Kızıl Haritacı', 'Heading1')];
  out.push(
    para(
      `${run('Giriş: ')}${run('kalın başlangıç', '<w:b/>')}${run(' ve ')}${run('italik vurgu', '<w:i/>')}${run('. ')}${run(SENTENCES[0])}${`<w:r><w:footnoteReference w:id="1"/></w:r>`}`,
    ),
  );
  for (let section = 1; section <= 4; section += 1) {
    out.push(text(`Bölüm ${section}`, 'Heading2'));
    for (let p = 1; p <= 5; p += 1) {
      const body = Array.from({ length: 8 }, (_, i) => SENTENCES[(section + p + i) % SENTENCES.length]).join(' ');
      out.push(text(`${body} [b${section}p${p}]`));
    }
    if (section === 1) {
      out.push(listItem('Birinci madde', 1), listItem('İkinci madde', 1), listItem('Üçüncü madde', 1));
      out.push(listItem('Önce harita', 2), listItem('Sonra yol', 2));
      out.push(
        `<w:tbl>${row('Ad', 'Şehir', 'Yıl')}${row('Işıl', 'İzmir', '1999')}${row('Ömer', 'Çanakkale', '2004')}</w:tbl>`,
      );
      out.push(
        `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Resim 1" descr="Kırmızı bir harita"/></wp:inline></w:drawing></w:r></w:p>`,
      );
    }
  }
  return out.join('');
}

export function entriesFor(profile) {
  switch (profile) {
    case 'synthetic-docx-tr':
      return [
        entry('[Content_Types].xml', CONTENT_TYPES),
        entry('_rels/.rels', ROOT_RELS),
        entry('word/document.xml', documentXml(longBody())),
        entry('word/styles.xml', STYLES),
        entry('word/numbering.xml', NUMBERING),
        entry('word/footnotes.xml', FOOTNOTES),
        entry(
          'docProps/core.xml',
          `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Kızıl Haritacı (özellik başlığı)</dc:title></cp:coreProperties>`,
        ),
      ];
    case 'synthetic-docx-hostile':
      return [
        entry('[Content_Types].xml', CONTENT_TYPES),
        entry('_rels/.rels', ROOT_RELS),
        entry(
          'word/document.xml',
          `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "AAAAAAAAAA"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY x SYSTEM "file:///c:/windows/win.ini">]>
<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${text('Zararlı örnek', 'Heading1')}${para(
            `<w:hyperlink r:id="rId5">${run('dış bağlantı metni')}</w:hyperlink>${run(' ve ')}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> INCLUDETEXT "file:///c:/gizli.txt" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('alan sonucu')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
          )}<w:p><w:r><w:t xml:space="preserve">Varlık: &b; &x; son</w:t></w:r></w:p><w:altChunk r:id="rId7"/></w:body></w:document>`,
        ),
        entry(
          'word/_rels/document.xml.rels',
          `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="${R}/hyperlink" Target="http://evil.example/x" TargetMode="External"/><Relationship Id="rId7" Type="${R}/aFChunk" Target="afchunk.htm"/></Relationships>`,
        ),
        entry('word/vbaProject.bin', 'MAKRO-GIZLI-METIN'),
        entry('word/embeddings/oleObject1.bin', 'OLE-GIZLI-METIN'),
        entry('word/afchunk.htm', '<script>alert(1)</script>ALTCHUNK-GIZLI-METIN'),
      ];
    case 'synthetic-docx-empty':
      return [
        entry('[Content_Types].xml', CONTENT_TYPES),
        entry('_rels/.rels', ROOT_RELS),
        entry('word/document.xml', documentXml('<w:p/><w:p><w:r><w:t xml:space="preserve"> </w:t></w:r></w:p>')),
      ];
    default:
      throw new Error(`ZIP profili değil: ${profile}`);
  }
}

/** Profile -> bytes. */
export function bytesFor(profile) {
  switch (profile) {
    case 'synthetic-docx-corrupt':
      return Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.from('bu bir Word belgesi değil '.repeat(20))]);
    case 'synthetic-docx-encrypted': {
      // OLE2 signature + the UTF-16LE directory name "EncryptedPackage" (a password-protected OOXML container).
      return Buffer.concat([
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        Buffer.alloc(600),
        Buffer.from('EncryptedPackage', 'utf16le'),
        Buffer.alloc(300),
      ]);
    }
    default:
      return zipBuffer(entriesFor(profile));
  }
}

/** Stable error code expected on open (Rust `AdapterError::code`). */
export const EXPECTED_ERROR_CODES = {
  'synthetic-docx-corrupt': 'invalid-document',
  'synthetic-docx-encrypted': 'encrypted-document',
  'synthetic-docx-empty': 'empty-text',
};

export function generateDocx(opts) {
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const ids = opts.profile === undefined || opts.profile === 'all' ? PROFILES : [opts.profile];
  return ids.map((id) => {
    const file = path.join(outDir, `${id}.docx`);
    fs.writeFileSync(file, bytesFor(id));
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
  for (const file of generateDocx(parseArgs(process.argv.slice(2)))) console.log(file);
}
