#!/usr/bin/env node
// Synthetic CBZ generator. Dependency-free Node.
// Usage: node scripts/corpus/generate-cbz.mjs --out <dir> [--profile <id>|all]
// Synthetic content only: the pages are flat-color PNGs drawn by this script; no personal files
// and no copyrighted images. The same profile produces the same bytes (fixed timestamp, no randomness).
//
// Profiles (`PROFILES`):
//   synthetic-cbz-12p        12 pages, flat folder, no ComicInfo.xml
//   synthetic-cbz-nested     nested folders + natural-order trap (page2 < page10, Chapter 2 < Chapter 10)
//   synthetic-cbz-manga-rtl  ComicInfo.xml: Series/Number/Writer + Manga=YesAndRightToLeft
//   synthetic-cbz-hostile    zip-slip names, non-image entries, a fake image (the reader must not count these as pages)
//   synthetic-cbz-bomb       a small DEFLATE bomb (exceeds the ratio limit; must not be extracted)

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

export const GENERATOR = 'scripts/corpus/generate-cbz.mjs';
export const PROFILES = [
  'synthetic-cbz-12p',
  'synthetic-cbz-nested',
  'synthetic-cbz-manga-rtl',
  'synthetic-cbz-hostile',
  'synthetic-cbz-bomb',
];

const PAGE_W = 240;
const PAGE_H = 360;

/** Single-color PNG (8-bit RGB). `hue` 0..255 tells the pages apart. */
export function solidPng(width, height, hue) {
  const crcTable = (chunk) => zlib.crc32(chunk) >>> 0;
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crcTable(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = hue & 0xff;
    row[2 + x * 3] = (x * 255) / width;
    row[3 + x * 3] = (hue * 7) & 0xff;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Minimal ZIP writer. `entries`: { name, data, method?: 'store'|'deflate', declaredSize? }.
 * `declaredSize` is for a central directory entry that lies (hostile profile only).
 */
export function zipBuffer(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const method = entry.method === 'deflate' ? 8 : 0;
    const data = method === 8 ? zlib.deflateRawSync(entry.data, { level: 9 }) : entry.data;
    const crc = zlib.crc32(entry.data) >>> 0;
    const size = entry.declaredSize ?? entry.data.length;
    const local = Buffer.alloc(30);
    local.write('PK\x03\x04', 0, 'latin1');
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 name
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0x21000000, 10); // fixed time/date (2000-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.write('PK\x01\x02', 0, 'latin1');
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0x21000000, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

const page = (name, hue) => ({ name, data: solidPng(PAGE_W, PAGE_H, hue) });

const comicInfo = (xml) => ({
  name: 'ComicInfo.xml',
  data: Buffer.from(`<?xml version="1.0"?>\n<ComicInfo>${xml}</ComicInfo>\n`, 'utf8'),
  method: 'deflate',
});

/** Profile -> ZIP entries. */
export function entriesFor(profile) {
  switch (profile) {
    case 'synthetic-cbz-12p':
      return Array.from({ length: 12 }, (_, i) => page(`${String(i + 1).padStart(3, '0')}.png`, i * 20));
    case 'synthetic-cbz-nested':
      return [
        page('Chapter 10/page10.png', 100),
        page('Chapter 10/page2.png', 90),
        page('Chapter 2/page10.png', 30),
        page('Chapter 2/page2.png', 20),
        page('Chapter 2/page1.png', 10),
        page('cover.png', 0),
      ];
    case 'synthetic-cbz-manga-rtl':
      return [
        comicInfo(
          '<Series>Kızıl Haritacı</Series><Number>3</Number><Writer>S. Dumas</Writer>' +
            '<Manga>YesAndRightToLeft</Manga>',
        ),
        ...Array.from({ length: 8 }, (_, i) => page(`p${String(i + 1).padStart(2, '0')}.png`, i * 30)),
      ];
    case 'synthetic-cbz-hostile':
      return [
        page('good/001.png', 50),
        { name: 'notes.txt', data: Buffer.from('not a page') },
        { name: 'script.svg', data: Buffer.from("<svg onload='x()'/>") },
        { name: '../evil.png', data: solidPng(8, 8, 1) },
        { name: '..\\evil2.png', data: solidPng(8, 8, 2) },
        { name: '/abs/evil3.png', data: solidPng(8, 8, 3) },
        { name: 'C:/win/evil4.png', data: solidPng(8, 8, 4) },
        { name: '__MACOSX/good/._001.png', data: solidPng(8, 8, 5) },
        { name: 'fake.png', data: Buffer.from('<html><script>alert(1)</script></html>') },
      ];
    case 'synthetic-cbz-bomb':
      return [page('001.png', 10), { name: '002.png', data: Buffer.alloc(8 * 1024 * 1024), method: 'deflate' }];
    default:
      throw new Error(`bilinmeyen profil: ${profile}`);
  }
}

/** Names that must be counted as pages (the reader's natural-order output; test expectation). */
export const EXPECTED_PAGE_NAMES = {
  'synthetic-cbz-12p': Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(3, '0')}.png`),
  'synthetic-cbz-nested': [
    'Chapter 2/page1.png',
    'Chapter 2/page2.png',
    'Chapter 2/page10.png',
    'Chapter 10/page2.png',
    'Chapter 10/page10.png',
    'cover.png',
  ],
  'synthetic-cbz-manga-rtl': Array.from({ length: 8 }, (_, i) => `p${String(i + 1).padStart(2, '0')}.png`),
  // The `fake.png` extension is an image (it enters the page list) but its bytes are not an image: it is rejected when read.
  'synthetic-cbz-hostile': ['fake.png', 'good/001.png'],
};

export function generateCbz(opts) {
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const ids = opts.profile === undefined || opts.profile === 'all' ? PROFILES : [opts.profile];
  return ids.map((id) => {
    const file = path.join(outDir, `${id}.cbz`);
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
  for (const file of generateCbz(parseArgs(process.argv.slice(2)))) console.log(file);
}
