// Unit tests for generate-docx.mjs: ZIP structure, security content, error profiles, determinism.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { EXPECTED_ERROR_CODES, PROFILES, bytesFor, entriesFor, esc, generateDocx } from './generate-docx.mjs';

/** Reads entry names and inflated bytes from the central directory (DEFLATE/STORE only; a test tool). */
function unzip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  assert.ok(eocd >= 0, 'EOCD yok');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.subarray(at, at + 4).toString('latin1'), 'PK\x01\x02');
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const offset = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const localName = buf.readUInt16LE(offset + 26);
    const start = offset + 30 + localName;
    const raw = buf.subarray(start, start + packed);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.equal(zlib.crc32(data) >>> 0, crc, `CRC ${name}`);
    out.set(name, data.toString('utf8'));
    at += 46 + nameLen;
  }
  return out;
}

test('esc XML özel karakterlerini kaçırır', () => {
  assert.equal(esc('a & b < c > d'), 'a &amp; b &lt; c &gt; d');
});

test('tr profili: ZIP + gerekli OPC parçaları + Türkçe içerik + liste/tablo/dipnot/görsel', () => {
  const parts = unzip(bytesFor('synthetic-docx-tr'));
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    'word/document.xml',
    'word/styles.xml',
    'word/numbering.xml',
    'word/footnotes.xml',
    'docProps/core.xml',
  ]) {
    assert.ok(parts.has(name), name);
  }
  const body = parts.get('word/document.xml');
  for (const needle of ['Işık', 'İstanbul', '<w:tbl>', '<w:numPr>', '<w:footnoteReference', '<w:drawing>', 'Heading1']) {
    assert.ok(body.includes(needle), needle);
  }
  assert.ok(body.length > 15_000, 'çok sayfalı gövde');
  // The document's default font (the local system font) is declared in docDefaults.
  assert.match(parts.get('word/styles.xml'), /<w:docDefaults>.*w:ascii="Georgia"/s);
});

test('zararlı profil: dış ilişki, makro, OLE, altChunk, alan kodu ve DTD varlığı içerir', () => {
  const parts = unzip(bytesFor('synthetic-docx-hostile'));
  assert.ok(parts.get('word/_rels/document.xml.rels').includes('TargetMode="External"'));
  assert.ok(parts.has('word/vbaProject.bin'));
  assert.ok(parts.has('word/embeddings/oleObject1.bin'));
  assert.ok(parts.has('word/afchunk.htm'));
  const body = parts.get('word/document.xml');
  assert.ok(body.includes('INCLUDETEXT'));
  assert.ok(body.includes('<!ENTITY'));
  assert.ok(body.includes('<w:altChunk'));
});

test('hata profilleri: bozuk ZIP değil, şifreli OLE imzalı, boş belge geçerli ZIP', () => {
  const corrupt = bytesFor('synthetic-docx-corrupt');
  assert.equal(corrupt.subarray(0, 2).toString('latin1'), 'PK');
  assert.equal(corrupt.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')), -1);
  const encrypted = bytesFor('synthetic-docx-encrypted');
  assert.deepEqual([...encrypted.subarray(0, 8)], [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  assert.ok(encrypted.includes(Buffer.from('EncryptedPackage', 'utf16le')));
  const empty = unzip(bytesFor('synthetic-docx-empty'));
  assert.ok(empty.get('word/document.xml').includes('<w:p/>'));
  assert.deepEqual(Object.keys(EXPECTED_ERROR_CODES).sort(), [
    'synthetic-docx-corrupt',
    'synthetic-docx-empty',
    'synthetic-docx-encrypted',
  ]);
});

test('ZIP olmayan profil için entriesFor açık hata verir', () => {
  assert.throws(() => entriesFor('synthetic-docx-corrupt'), /ZIP profili değil/);
  assert.throws(() => bytesFor('yok'), /ZIP profili değil/);
});

test('her profil deterministiktir', () => {
  for (const id of PROFILES) assert.ok(bytesFor(id).equals(bytesFor(id)), id);
});

test('generateDocx dosyaları .docx uzantısıyla yazar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-docx-'));
  try {
    const files = generateDocx({ outDir: dir, profile: 'all' });
    assert.equal(files.length, PROFILES.length);
    for (const file of files) assert.ok(file.endsWith('.docx') && fs.statSync(file).size > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
