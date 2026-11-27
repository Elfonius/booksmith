// Unit tests for generate-cbr.mjs: header layout (CRCs), order/name expectations, determinism.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import {
  EXPECTED_ERROR_CODES,
  EXPECTED_PAGE_NAMES,
  PROFILES,
  bytesFor,
  generateCbr,
  rar4,
  rar5,
  vint,
} from './generate-cbr.mjs';

const crc32 = (data) => zlib.crc32(data) >>> 0;

/** Reads a vint: [value, new position]. */
function readVint(buf, at) {
  let value = 0n;
  let shift = 0n;
  for (let i = at; ; i += 1) {
    value |= BigInt(buf[i] & 0x7f) << shift;
    shift += 7n;
    if ((buf[i] & 0x80) === 0) return [Number(value), i + 1];
  }
}

/** Reads RAR5 blocks and verifies every header CRC. */
function parseRar5(buf) {
  assert.deepEqual([...buf.subarray(0, 8)], [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
  const blocks = [];
  let at = 8;
  while (at < buf.length) {
    const crc = buf.readUInt32LE(at);
    const [size, bodyAt] = readVint(buf, at + 4);
    const end = bodyAt + size;
    assert.equal(crc32(buf.subarray(at + 4, end)), crc, `blok CRC @${at}`);
    let [type, p] = readVint(buf, bodyAt);
    let flags;
    [flags, p] = readVint(buf, p);
    if (flags & 1) [, p] = readVint(buf, p);
    let dataSize = 0;
    if (flags & 2) [dataSize, p] = readVint(buf, p);
    const block = { type, flags, dataSize };
    if (type === 2) {
      let fileFlags;
      [fileFlags, p] = readVint(buf, p);
      [block.unpacked, p] = readVint(buf, p);
      [, p] = readVint(buf, p); // attributes
      if (fileFlags & 4) {
        block.crc = buf.readUInt32LE(p);
        p += 4;
      }
      [, p] = readVint(buf, p); // compression
      [, p] = readVint(buf, p); // operating system
      let nameLen;
      [nameLen, p] = readVint(buf, p);
      block.name = buf.subarray(p, p + nameLen).toString('utf8');
      block.directory = (fileFlags & 1) !== 0;
      block.data = buf.subarray(end, end + dataSize);
    }
    blocks.push(block);
    at = end + dataSize;
  }
  return blocks;
}

test('vint 7 bit gruplar halinde yazılır', () => {
  assert.deepEqual([...vint(0)], [0]);
  assert.deepEqual([...vint(127)], [127]);
  assert.deepEqual([...vint(128)], [0x80, 0x01]);
  assert.deepEqual([...vint(300)], [0xac, 0x02]);
});

test('RAR5: ana başlık, dosya başlıkları ve son blok CRC ile tutarlıdır; veri CRC32 eşleşir', () => {
  const data = Buffer.from('merhaba ışık');
  const blocks = parseRar5(rar5([{ name: 'a/İş.png', data }, { name: 'd', data: Buffer.alloc(0), directory: true }]));
  assert.deepEqual(
    blocks.map((b) => b.type),
    [1, 2, 2, 5],
  );
  const file = blocks[1];
  assert.equal(file.name, 'a/İş.png');
  assert.equal(file.unpacked, data.length);
  assert.equal(file.crc, crc32(data));
  assert.ok(file.data.equals(data));
  assert.equal(blocks[2].directory, true);
});

test('RAR5 cilt ve şifre bayrakları yazılır', () => {
  const volume = parseRar5(rar5([], { volume: true }));
  assert.deepEqual(
    volume.map((block) => block.type),
    [1, 5],
  );
  const encrypted = parseRar5(rar5([{ name: 'x.png', data: Buffer.from('1'), encrypted: true }]));
  assert.equal(encrypted[1].flags & 1, 1, 'ek alan (şifreleme kaydı) var');
});

test('RAR4: imza, ana başlık tipi ve dosya başlığı CRC16 tutarlıdır', () => {
  const buf = rar4([{ name: 'a.png', data: Buffer.from('xyz') }]);
  assert.deepEqual([...buf.subarray(0, 7)], [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
  let at = 7;
  const types = [];
  while (at < buf.length) {
    const crc = buf.readUInt16LE(at);
    const type = buf[at + 2];
    const size = buf.readUInt16LE(at + 5);
    assert.equal(crc32(buf.subarray(at + 2, at + size)) & 0xffff, crc, `CRC16 @${at}`);
    types.push(type);
    at += size;
    if (type === 0x74) at += buf.readUInt32LE(at - size + 7 + 0);
  }
  assert.deepEqual(types, [0x73, 0x74, 0x7b]);
});

test('her profil boş olmayan dosya üretir ve deterministiktir', () => {
  for (const id of PROFILES) {
    const first = bytesFor(id);
    assert.ok(first.length > 0, id);
    assert.ok(first.equals(bytesFor(id)), `${id} deterministik`);
  }
});

test('profil beklentileri: sayfa adları ve hata kodları tanımlıdır', () => {
  assert.equal(EXPECTED_PAGE_NAMES['synthetic-cbr-12p'].length, 12);
  assert.deepEqual(Object.keys(EXPECTED_ERROR_CODES).sort(), [
    'synthetic-cbr-corrupt',
    'synthetic-cbr-empty',
    'synthetic-cbr-encrypted',
    'synthetic-cbr-volume',
  ]);
  const blocks = parseRar5(bytesFor('synthetic-cbr-12p'));
  assert.deepEqual(
    blocks.filter((b) => b.type === 2).map((b) => b.name),
    EXPECTED_PAGE_NAMES['synthetic-cbr-12p'],
  );
});

test('actually-zip profili ZIP imzası taşır (RAR değil)', () => {
  const bytes = bytesFor('synthetic-cbr-actually-zip');
  assert.equal(bytes.subarray(0, 2).toString('latin1'), 'PK');
});

test('generateCbr dosyaları .cbr uzantısıyla yazar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-cbr-'));
  try {
    const files = generateCbr({ outDir: dir, profile: 'all' });
    assert.equal(files.length, PROFILES.length);
    for (const file of files) {
      assert.ok(file.endsWith('.cbr'));
      assert.ok(fs.statSync(file).size > 0);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
