// Unit tests for generate-cbz.mjs: valid ZIP/PNG, determinism, profile contents.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { EXPECTED_PAGE_NAMES, PROFILES, entriesFor, generateCbz, solidPng, zipBuffer } from './generate-cbz.mjs';

/** A list of { name, method, crc, size, offset } from the central directory (an independent parser). */
function listZip(buffer) {
  const eocd = buffer.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  assert.ok(eocd >= 0, 'EOCD bulunmalı');
  const count = buffer.readUInt16LE(eocd + 10);
  let at = buffer.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.toString('latin1', at, at + 4), 'PK\x01\x02');
    const nameLen = buffer.readUInt16LE(at + 28);
    out.push({
      name: buffer.toString('utf8', at + 46, at + 46 + nameLen),
      method: buffer.readUInt16LE(at + 10),
      crc: buffer.readUInt32LE(at + 16),
      csize: buffer.readUInt32LE(at + 20),
      size: buffer.readUInt32LE(at + 24),
      offset: buffer.readUInt32LE(at + 42),
    });
    at += 46 + nameLen + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return out;
}

function readEntry(buffer, entry) {
  const nameLen = buffer.readUInt16LE(entry.offset + 26);
  const start = entry.offset + 30 + nameLen + buffer.readUInt16LE(entry.offset + 28);
  const raw = buffer.subarray(start, start + entry.csize);
  return entry.method === 8 ? zlib.inflateRawSync(raw) : raw;
}

test('solidPng: geçerli imza, IHDR boyutu ve çözülebilir piksel verisi', () => {
  const png = solidPng(16, 24, 77);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 16);
  assert.equal(png.readUInt32BE(20), 24);
  // Find and inflate the IDAT: 24 rows x (1 + 16x3) bytes.
  const idat = png.indexOf('IDAT');
  const length = png.readUInt32BE(idat - 4);
  assert.equal(zlib.inflateSync(png.subarray(idat + 4, idat + 4 + length)).length, 24 * (1 + 16 * 3));
});

test('her profil: geçerli arşiv, CRC ve boyutlar tutarlı', () => {
  for (const id of PROFILES) {
    const buffer = zipBuffer(entriesFor(id));
    for (const entry of listZip(buffer)) {
      if (id === 'synthetic-cbz-bomb' && entry.name === '002.png') {
        // Bomb: 8 MiB of zeros stays as a tiny DEFLATE stream.
        assert.equal(entry.size, 8 * 1024 * 1024);
        assert.ok(entry.csize < 16 * 1024);
        continue;
      }
      const data = readEntry(buffer, entry);
      assert.equal(data.length, entry.size, `${id}/${entry.name} boyutu`);
      assert.equal(zlib.crc32(data) >>> 0, entry.crc, `${id}/${entry.name} CRC`);
    }
  }
});

test('profiller beklenen sayfa adlarını taşır (okuyucu doğal sıra ve süzgeç testlerinin kaynağı)', () => {
  assert.equal(listZip(zipBuffer(entriesFor('synthetic-cbz-12p'))).length, 12);
  assert.equal(listZip(zipBuffer(entriesFor('synthetic-cbz-nested'))).length, 6);
  const names = listZip(zipBuffer(entriesFor('synthetic-cbz-hostile'))).map((e) => e.name);
  for (const evil of ['../evil.png', '..\\evil2.png', '/abs/evil3.png', 'C:/win/evil4.png']) {
    assert.ok(names.includes(evil), evil);
  }
  assert.deepEqual(EXPECTED_PAGE_NAMES['synthetic-cbz-hostile'], ['fake.png', 'good/001.png']);
  const manga = zipBuffer(entriesFor('synthetic-cbz-manga-rtl'));
  const info = listZip(manga).find((e) => e.name === 'ComicInfo.xml');
  assert.match(readEntry(manga, info).toString('utf8'), /<Manga>YesAndRightToLeft<\/Manga>/);
});

test('generateCbz: dosyalar yazılır ve aynı profil aynı baytları üretir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-cbz-'));
  try {
    const first = generateCbz({ outDir: dir, profile: 'synthetic-cbz-nested' });
    assert.equal(first.length, 1);
    const bytes = fs.readFileSync(first[0]);
    const second = generateCbz({ outDir: path.join(dir, 'again'), profile: 'synthetic-cbz-nested' });
    assert.ok(bytes.equals(fs.readFileSync(second[0])));
    assert.equal(generateCbz({ outDir: path.join(dir, 'all'), profile: 'all' }).length, PROFILES.length);
    assert.throws(() => entriesFor('nope'), /bilinmeyen profil/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
