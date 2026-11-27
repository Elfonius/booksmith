// Unit tests for generate-text.mjs: BOM/encoding, size, security content, determinism.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { PROFILES, contentFor, generateText } from './generate-text.mjs';

test('her profil boş olmayan ve tanınan bir dosya üretir', () => {
  for (const id of PROFILES) {
    const bytes = contentFor(id);
    assert.ok(bytes.length > 0, id);
    if (id.endsWith('.txt')) assert.ok(!id.includes('utf16') || bytes.length > 2, id);
  }
});

test('Türkçe UTF-8 profili I/İ/ı/ş/ğ karakterlerini korur', () => {
  const text = contentFor('synthetic-text-tr.txt').toString('utf8');
  for (const char of ['I', 'İ', 'ı', 'ş', 'ğ']) assert.ok(text.includes(char), char);
});

test('UTF-16 profili BOM ile başlar ve Türkçe metni taşır', () => {
  const bytes = contentFor('synthetic-text-utf16.txt');
  assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xfe]);
  const text = bytes.subarray(2).toString('utf16le');
  assert.ok(text.includes('İstanbul'));
  assert.equal(bytes.length % 2, 0);
});

test('uzun TXT profili en az 2 MiB ve deterministik', () => {
  const first = contentFor('synthetic-text-long.txt');
  const second = contentFor('synthetic-text-long.txt');
  assert.ok(first.length >= 2 * 1024 * 1024);
  assert.ok(first.equals(second));
  assert.ok(first.toString('utf8').includes('Uzun metin'));
});

test('zararlı MD profili script/onerror/javascript/iframe ve görsel taşır', () => {
  const text = contentFor('synthetic-text-hostile.md').toString('utf8');
  for (const needle of ['<script>', 'onerror=', 'javascript:', '<iframe', '![alt metin]']) {
    assert.ok(text.includes(needle), needle);
  }
});

test('başlıklı MD profili H1 ve alt başlıkları taşır', () => {
  const text = contentFor('synthetic-text-headings.md').toString('utf8');
  assert.ok(text.startsWith('# Kızıl Haritacı'));
  assert.ok(text.includes('## Birinci bölüm'));
  assert.ok(text.includes('### Alt başlık'));
});

test('generateText: dosyalar yazılır, all profilleri üretir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-text-'));
  try {
    const one = generateText({ outDir: dir, profile: 'synthetic-text-tr.txt' });
    assert.equal(one.length, 1);
    assert.ok(fs.existsSync(one[0]));
    const all = generateText({ outDir: path.join(dir, 'all'), profile: 'all' });
    assert.equal(all.length, PROFILES.length);
    assert.throws(() => contentFor('nope'), /bilinmeyen profil/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
