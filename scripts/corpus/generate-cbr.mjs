#!/usr/bin/env node
// Synthetic CBR (RAR) generator. Dependency-free Node.
// Usage: node scripts/corpus/generate-cbr.mjs --out <dir> [--profile <id>|all]
// Synthetic content only: the pages are the flat-color PNGs of `generate-cbz.mjs`; no personal files and
// no copyrighted images. The same profile produces the same bytes (no timestamp/randomness).
//
// No RAR creation tool (WinRAR/rar) is used and RAR compression is NOT implemented (the UnRAR license forbids it):
// the archives are built by hand byte by byte only as **STORE** (uncompressed), following the header layout in RARLAB's published
// "RAR 4.x / RAR 5.0 archive format" technical notes. The Rust twin of the same layout is
// `RarBuilder` in `crates/booksmith-adapters/src/testutil.rs`; both are read with the real UnRAR.
//
// Profiles (`PROFILES`):
//   synthetic-cbr-12p            RAR5, 12 pages, flat folder
//   synthetic-cbr-rar4-nested    RAR4, nested folders + natural-order trap + ComicInfo.xml
//   synthetic-cbr-actually-zip   a .cbr that carries ZIP bytes (the byte signature takes precedence over the extension)
//   synthetic-cbr-empty          RAR5, no images (only readme.txt): "no pages" error
//   synthetic-cbr-encrypted      RAR5, an entry marked encrypted: "password protected" error
//   synthetic-cbr-volume         RAR5, first volume of a multi-part archive: "multi-part archive" error
//   synthetic-cbr-corrupt        RAR5, a corrupt byte in the file header: "invalid archive" error

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

import { solidPng, zipBuffer } from './generate-cbz.mjs';

export const GENERATOR = 'scripts/corpus/generate-cbr.mjs';
export const PROFILES = [
  'synthetic-cbr-12p',
  'synthetic-cbr-rar4-nested',
  'synthetic-cbr-actually-zip',
  'synthetic-cbr-empty',
  'synthetic-cbr-encrypted',
  'synthetic-cbr-volume',
  'synthetic-cbr-corrupt',
];

const PAGE_W = 240;
const PAGE_H = 360;
const crc32 = (data) => zlib.crc32(data) >>> 0;

/** RAR5 variable-length integer (7 bits/byte, low bit first). */
export function vint(value) {
  const out = [];
  let v = BigInt(value);
  for (;;) {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v === 0n) {
      out.push(byte);
      return Buffer.from(out);
    }
    out.push(byte | 0x80);
  }
}

/** RAR5 block: CRC32 | size | type | flags | [extra size] | [data size] | body | extra area | data. */
function rar5Block(type, body, extra, data) {
  const flags = (extra ? 1 : 0) | (data ? 2 : 0);
  const content = Buffer.concat([
    vint(type),
    vint(flags),
    extra ? vint(extra.length) : Buffer.alloc(0),
    data ? vint(data.length) : Buffer.alloc(0),
    body,
    extra ?? Buffer.alloc(0),
  ]);
  const covered = Buffer.concat([vint(content.length), content]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32LE(crc32(covered));
  return Buffer.concat([crc, covered, data ?? Buffer.alloc(0)]);
}

/**
 * RAR5 STORE archive. `entries`: { name, data, directory?, encrypted? }; `volume`: first volume of a multi-part archive.
 */
export function rar5(entries, { volume = false } = {}) {
  const parts = [Buffer.from('Rar!\x1a\x07\x01\x00', 'latin1')];
  parts.push(rar5Block(1, vint(volume ? 1 : 0)));
  for (const entry of entries) {
    const dir = entry.directory === true;
    const name = Buffer.from(entry.name, 'utf8');
    const body = [vint(dir ? 1 : 4), vint(dir ? 0 : entry.data.length), vint(0)];
    if (!dir) {
      const crc = Buffer.alloc(4);
      crc.writeUInt32LE(crc32(entry.data));
      body.push(crc);
    }
    body.push(vint(0), vint(1), vint(name.length), name); // compression: store; operating system: Unix
    let extra = null;
    if (entry.encrypted) {
      // Type 1 = file encryption record: version 0, flags 0, KDF count, salt, IV.
      const record = Buffer.concat([
        vint(1),
        vint(0),
        vint(0),
        Buffer.from([15]),
        Buffer.alloc(16, 7),
        Buffer.alloc(16, 9),
      ]);
      extra = Buffer.concat([vint(record.length), record]);
    }
    parts.push(rar5Block(2, Buffer.concat(body), extra, dir ? null : entry.data));
  }
  parts.push(rar5Block(5, vint(volume ? 1 : 0)));
  return Buffer.concat(parts);
}

/** RAR4 block: CRC16 | type | flags | size | body. */
function rar4Block(type, flags, body) {
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt16LE(flags, 1);
  head.writeUInt16LE(7 + body.length, 3);
  const covered = Buffer.concat([head, body]);
  const crc = Buffer.alloc(2);
  crc.writeUInt16LE(crc32(covered) & 0xffff);
  return Buffer.concat([crc, covered]);
}

/** RAR4 STORE archive (method 0x30). */
export function rar4(entries, { volume = false } = {}) {
  const parts = [Buffer.from('Rar!\x1a\x07\x00', 'latin1')];
  parts.push(rar4Block(0x73, volume ? 0x0101 : 0, Buffer.alloc(6)));
  for (const entry of entries) {
    const dir = entry.directory === true;
    const name = Buffer.from(entry.name, 'utf8');
    const data = dir ? Buffer.alloc(0) : entry.data;
    let flags = 0x8000;
    if (entry.encrypted) flags |= 0x0004;
    if (dir) flags |= 0x00e0;
    const body = Buffer.alloc(25 + name.length);
    body.writeUInt32LE(data.length, 0); // packed size
    body.writeUInt32LE(data.length, 4); // unpacked size
    body[8] = 3; // operating system: Unix
    body.writeUInt32LE(crc32(data), 9);
    body.writeUInt32LE(0, 13); // DOS time
    body[17] = 29; // required version
    body[18] = 0x30; // method: store
    body.writeUInt16LE(name.length, 19);
    body.writeUInt32LE(0, 21); // attributes
    name.copy(body, 25);
    parts.push(rar4Block(0x74, flags, body), data);
  }
  parts.push(rar4Block(0x7b, 0x4000, Buffer.alloc(0)));
  return Buffer.concat(parts);
}

const page = (name, hue) => ({ name, data: solidPng(PAGE_W, PAGE_H, hue) });

/** Profile -> bytes. */
export function bytesFor(profile) {
  switch (profile) {
    case 'synthetic-cbr-12p':
      return rar5(
        Array.from({ length: 12 }, (_, i) => page(`${String(i + 1).padStart(3, '0')}.png`, i * 20)),
      );
    case 'synthetic-cbr-rar4-nested':
      return rar4([
        {
          name: 'ComicInfo.xml',
          data: Buffer.from(
            '<?xml version="1.0"?>\n<ComicInfo><Series>Kızıl Haritacı</Series><Number>2</Number>' +
              '<Writer>S. Dumas</Writer></ComicInfo>\n',
            'utf8',
          ),
        },
        page('Chapter 10/page10.png', 100),
        page('Chapter 10/page2.png', 90),
        page('Chapter 2/page10.png', 30),
        page('Chapter 2/page2.png', 20),
        page('Chapter 2/page1.png', 10),
        page('cover.png', 0),
        { name: 'notes.txt', data: Buffer.from('sayfa değil') },
        { name: '../evil.png', data: solidPng(8, 8, 1) },
      ]);
    case 'synthetic-cbr-actually-zip':
      return zipBuffer(
        Array.from({ length: 4 }, (_, i) => page(`${String(i + 1).padStart(2, '0')}.png`, i * 40)),
      );
    case 'synthetic-cbr-empty':
      return rar5([{ name: 'readme.txt', data: Buffer.from('görsel yok') }]);
    case 'synthetic-cbr-encrypted':
      return rar5([page('001.png', 10), { ...page('002.png', 20), encrypted: true }]);
    case 'synthetic-cbr-volume':
      return rar5([page('001.png', 10)], { volume: true });
    case 'synthetic-cbr-corrupt': {
      const bytes = Buffer.from(rar5([page('001.png', 10), page('002.png', 20)]));
      bytes[40] ^= 0xff; // one byte in the first file header
      return bytes;
    }
    default:
      throw new Error(`bilinmeyen profil: ${profile}`);
  }
}

/** Names that must be counted as pages (natural order; test expectation). */
export const EXPECTED_PAGE_NAMES = {
  'synthetic-cbr-12p': Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(3, '0')}.png`),
  'synthetic-cbr-rar4-nested': [
    'Chapter 2/page1.png',
    'Chapter 2/page2.png',
    'Chapter 2/page10.png',
    'Chapter 10/page2.png',
    'Chapter 10/page10.png',
    'cover.png',
  ],
  'synthetic-cbr-actually-zip': ['01.png', '02.png', '03.png', '04.png'],
};

/** Stable error code expected on open (Rust `AdapterError::code`). */
export const EXPECTED_ERROR_CODES = {
  'synthetic-cbr-empty': 'no-pages',
  'synthetic-cbr-encrypted': 'encrypted-archive',
  'synthetic-cbr-volume': 'multivolume-archive',
  'synthetic-cbr-corrupt': 'invalid-archive',
};

export function generateCbr(opts) {
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const ids = opts.profile === undefined || opts.profile === 'all' ? PROFILES : [opts.profile];
  return ids.map((id) => {
    const file = path.join(outDir, `${id}.cbr`);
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
  for (const file of generateCbr(parseArgs(process.argv.slice(2)))) console.log(file);
}
