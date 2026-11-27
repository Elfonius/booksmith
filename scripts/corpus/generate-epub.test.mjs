// Unit tests for generate-epub.mjs: valid ZIP/OPF/nav/NCX, security markers,
// deterministic output and the DRM profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { zipBuffer } from './generate-cbz.mjs';
import { PROFILES, entriesFor, generateEpub } from './generate-epub.mjs';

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

function entriesText(profile) {
  const buffer = zipBuffer(entriesFor(profile));
  const listed = listZip(buffer);
  return {
    buffer,
    listed,
    text: new Map(
      listed.map((entry) => [entry.name, readEntry(buffer, entry).toString('utf8')]),
    ),
  };
}

test('her profil geçerli ZIP, CRC ve boyut üretir; mimetype ilk ve STORE', () => {
  for (const profile of PROFILES) {
    const { buffer, listed } = entriesText(profile);
    for (const entry of listed) {
      const data = readEntry(buffer, entry);
      assert.equal(data.length, entry.size, `${profile}/${entry.name} boyutu`);
      assert.equal(zlib.crc32(data) >>> 0, entry.crc, `${profile}/${entry.name} CRC`);
    }
    assert.equal(listed[0]?.name, 'mimetype', profile);
    assert.equal(listed[0]?.method, 0, profile);
    assert.equal(readEntry(buffer, listed[0]).toString('utf8'), 'application/epub+zip');
  }
});

test('epub3: nav, 5 bölüm, görsel ve Türkçe metin', () => {
  const { text } = entriesText('synthetic-epub3.epub');
  for (const name of [
    'META-INF/container.xml',
    'OEBPS/content.opf',
    'OEBPS/nav.xhtml',
    'OEBPS/ch1.xhtml',
    'OEBPS/ch5.xhtml',
    'OEBPS/images/plate.png',
  ]) {
    assert.ok(text.has(name), name);
  }
  assert.match(text.get('OEBPS/content.opf'), /dc:title>Kızıl Haritacı/);
  assert.match(text.get('OEBPS/nav.xhtml'), /epub:type="toc"/);
  assert.match(text.get('OEBPS/ch1.xhtml'), /Işık, İstanbul/);
  assert.match(text.get('OEBPS/ch1.xhtml'), /ch2\.xhtml#baslik/);
  assert.match(text.get('OEBPS/ch1.xhtml'), /images\/plate\.png/);
  assert.equal(text.get('OEBPS/ch1.xhtml').match(/<h1/g)?.length, 1);
  assert.ok(new Set(text.get('OEBPS/nav.xhtml').match(/ch\d\.xhtml/g)).size >= 3);
});

test('epub2: toc.ncx ve iç içe navPoint', () => {
  const { text } = entriesText('synthetic-epub2.epub');
  assert.match(text.get('OEBPS/content.opf'), /version="2.0"/);
  assert.match(text.get('OEBPS/content.opf'), /<spine toc="ncx">/);
  assert.match(text.get('OEBPS/toc.ncx'), /<navMap>/);
  assert.match(text.get('OEBPS/toc.ncx'), /Alt başlık/);
  assert.ok(text.has('OEBPS/ch3.xhtml'));
});

test('hostile: script/onerror/javascript/iframe/dış görsel/style/arşiv dışı ve dev bölüm', () => {
  const { text } = entriesText('synthetic-epub-hostile.epub');
  const chapter = text.get('OEBPS/ch1.xhtml');
  for (const needle of [
    '<script>',
    'onerror=',
    'javascript:',
    '<iframe',
    'https://evil.example/x.png',
    'style="display:none"',
    '../../x',
    '<svg',
    '<math',
  ]) {
    assert.ok(chapter.includes(needle), needle);
  }
  const dev = text.get('OEBPS/ch2.xhtml');
  assert.ok(Buffer.byteLength(dev, 'utf8') > 500 * 1024);
});

test('encrypted: encryption.xml DRM işareti taşır', () => {
  const { text } = entriesText('synthetic-epub-encrypted.epub');
  const encryption = text.get('META-INF/encryption.xml');
  assert.match(encryption, /EncryptedData/);
  assert.match(encryption, /aes256-cbc/);
  assert.match(encryption, /OEBPS\/ch1\.xhtml/);
});

test('generateEpub: dosyalar yazılır ve aynı profil aynı baytları üretir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-epub-'));
  try {
    const first = generateEpub({ outDir: dir, profile: 'synthetic-epub3.epub' });
    assert.equal(first.length, 1);
    const bytes = fs.readFileSync(first[0]);
    const second = generateEpub({
      outDir: path.join(dir, 'again'),
      profile: 'synthetic-epub3.epub',
    });
    assert.ok(bytes.equals(fs.readFileSync(second[0])));
    assert.equal(generateEpub({ outDir: path.join(dir, 'all'), profile: 'all' }).length, PROFILES.length);
    assert.throws(() => entriesFor('nope'), /bilinmeyen profil/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fonts: kitabın kendi OFL yazı tipleri, güvenli ve zararlı CSS birlikte (ADR-054)', () => {
  const { listed, text, buffer } = entriesText('synthetic-epub-fonts.epub');
  const names = listed.map((entry) => entry.name);
  for (const name of [
    'OEBPS/css/book.css',
    'OEBPS/fonts/KitapSerif-Italic.woff2',
    'OEBPS/fonts/KitapPixel.woff2',
    'OEBPS/ch1.xhtml',
    'OEBPS/ch2.xhtml',
  ]) {
    assert.ok(names.includes(name), name);
  }
  // The embedded fonts are real WOFF2 and byte-identical to the app's OFL files (no GPL fonts).
  const publicFonts = path.resolve(import.meta.dirname, '..', '..', 'public', 'fonts');
  for (const [entryName, source] of [
    ['OEBPS/fonts/KitapSerif-Italic.woff2', 'SourceSerif4-It.woff2'],
    ['OEBPS/fonts/KitapPixel.woff2', 'Tiny5-Regular.woff2'],
  ]) {
    const entry = listed.find((item) => item.name === entryName);
    const bytes = readEntry(buffer, entry);
    assert.equal(bytes.toString('latin1', 0, 4), 'wOF2', entryName);
    assert.ok(bytes.equals(fs.readFileSync(path.join(publicFonts, source))), entryName);
  }
  assert.ok(fs.existsSync(path.join(publicFonts, 'SourceSerif4-OFL.md')));
  assert.ok(fs.existsSync(path.join(publicFonts, 'Tiny5-OFL.txt')));
  const opf = text.get('OEBPS/content.opf');
  assert.match(opf, /<item id="css" href="css\/book\.css" media-type="text\/css"\/>/);
  assert.equal(opf.match(/media-type="font\/woff2"/g)?.length, 2);
  // The safe subset and the things that must be dropped are found together (the app strips them).
  const css = text.get('OEBPS/css/book.css');
  for (const needle of [
    '@font-face',
    'font-family: "Kitap Serif"',
    'text-transform: uppercase',
    '::first-letter',
    'font-variant: small-caps',
    '@import url("https://evil.example/leak.css")',
    'https://evil.example/f.woff2',
    'url(data:font/woff2',
    'url(../../../etc/passwd)',
    'position: fixed',
    'display: none',
    'content: "SIZINTI"',
    '@media',
  ]) {
    assert.ok(css.includes(needle), needle);
  }
  assert.match(text.get('OEBPS/ch1.xhtml'), /<link rel="stylesheet" type="text\/css" href="css\/book\.css"\/>/);
  assert.match(text.get('OEBPS/ch1.xhtml'), /<style>/);
  assert.match(text.get('OEBPS/ch1.xhtml'), /style="text-align: center; position: fixed; color: red"/);
  assert.match(text.get('OEBPS/ch1.xhtml'), /Işık, İstanbul/);
});
