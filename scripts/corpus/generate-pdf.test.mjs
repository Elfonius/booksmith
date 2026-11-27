// Tests of the synthetic PDF generator. Generation is done once, in a temporary directory;
// the 500-page profile is produced here with 5 pages (the full 200 MB generation is a separate step).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

import { generateProfiles, PROFILE_IDS } from './generate-pdf.mjs';

const here = import.meta.dirname;
const repoRoot = path.resolve(here, '..', '..');
const SENTENCE_P3 = "İstanbul'da ılık bir öğleden sonra, Çağrı şiir okuyordu.";
const SENTENCE_P5 = 'Pencereden süzülen ışık, eski kitapların sırtlarına düşüyordu.';
// pdf-lib 1.17.1 adds a fixed suffix to the embedded font name with SimpleRNG.withSeed(1) (addRandomSuffix); it must be fixed.
const EXPECTED_SUBSET_SUFFIX = '3965';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const latin1 = (buf) => Buffer.from(buf).toString('latin1');

let tmp;
let outA;
let rootA;
let manifestA;
const files = {};

/** For each page, the concatenation of the decoded (Flate-inflated) content streams. */
function decodedContents(pdf) {
  return pdf.getPages().map((page) => {
    const contents = page.node.Contents();
    const arr = contents.asArray ? contents.asArray() : [contents];
    return arr
      .map((ref) => {
        const stream = pdf.context.lookup(ref);
        return latin1(stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents());
      })
      .join('\n');
  });
}

async function loadPdfjs() {
  return import('pdfjs-dist/legacy/build/pdf.mjs');
}

async function openWithPdfjs(file) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(fs.readFileSync(file));
  return pdfjs.getDocument({ data, verbosity: 0, isEvalSupported: false }).promise;
}

async function pageText(doc, n) {
  const page = await doc.getPage(n);
  const tc = await page.getTextContent();
  return tc.items.map((i) => i.str).join('');
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-corpus-'));
  rootA = path.join(tmp, 'root-a');
  outA = path.join(rootA, 'test-corpus', 'synthetic');
  manifestA = path.join(tmp, 'a-manifest.json');
  await generateProfiles({
    profile: 'all',
    outDir: outA,
    seed: 20261025,
    pages: 5,
    manifestPath: manifestA,
    rootDir: rootA,
  });
  files.tr = path.join(outA, 'synthetic-pdf-tr-10p.pdf');
  files.big = path.join(outA, 'synthetic-pdf-500p-200mb.pdf');
  files.scanned = path.join(outA, 'synthetic-pdf-scanned-5p.pdf');
  files.broken = path.join(outA, 'synthetic-pdf-broken-xref.pdf');
  files.truncated = path.join(outA, 'synthetic-pdf-truncated.pdf');
});

after(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

describe('synthetic-pdf-tr-10p', () => {
  test('tr-10p: Türkçe test cümlesi birebir çıkarılır', async () => {
    const doc = await openWithPdfjs(files.tr);
    assert.equal(doc.numPages, 10);
    assert.ok((await pageText(doc, 3)).includes(SENTENCE_P3), 'sayfa 3 test cümlesi');
    assert.ok((await pageText(doc, 5)).includes(SENTENCE_P5), 'sayfa 5 arama cümlesi');
    const outline = await doc.getOutline();
    assert.equal(outline.length, 3);
    assert.deepEqual(await doc.getPageLabels(), ['i', 'ii', '1', '2', '3', '4', '5', '6', '7', '8']);
    await doc.loadingTask.destroy();
  });

  test('tr-10p: klasik xref tablosu var', () => {
    const text = latin1(fs.readFileSync(files.tr));
    assert.ok(text.includes('\nxref\n') || text.includes('\nxref\r'), 'xref anahtar kelimesi');
    const m = [...text.matchAll(/startxref\s+(\d+)\s+%%EOF/g)].at(-1);
    assert.ok(m, 'startxref');
    assert.equal(text.slice(Number(m[1]), Number(m[1]) + 4), 'xref', 'startxref xref tablosuna işaret eder');
  });

  test('tr-10p: gömülü font alt kümesi + ToUnicode, alt küme adı soneki sabit', () => {
    const text = latin1(fs.readFileSync(files.tr));
    assert.ok(text.includes('/ToUnicode'), 'ToUnicode');
    const m = text.match(/\/BaseFont\s*\/SourceSerif4-Regular-(\d+)/);
    assert.ok(m, 'alt küme adı');
    assert.equal(m[1], EXPECTED_SUBSET_SUFFIX);
    const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
    assert.equal(pkg.devDependencies['pdf-lib'], '1.17.1', 'pdf-lib sürümü sabit');
  });
});

describe('diğer profiller', () => {
  test('500p: sayfa başına boyut hedefle uyumlu', async () => {
    const size = fs.statSync(files.big).size;
    const perPage = size / 5;
    assert.ok(perPage >= 360_000 && perPage <= 440_000, `sayfa başına ${Math.round(perPage)} bayt`);
    const doc = await openWithPdfjs(files.big);
    assert.equal(doc.numPages, 5);
    assert.ok((await pageText(doc, 1)).length > 0, 'görünmez metin katmanı çıkarılabilir');
    await doc.loadingTask.destroy();
    const streams = decodedContents(await PDFDocument.load(fs.readFileSync(files.big)));
    assert.equal(streams.length, 5);
    assert.ok(streams.every((c) => /\b3 Tr\b/.test(c)), 'her sayfada görünmez metin (3 Tr)');
  });

  test('scanned: metin operatörü yok', async () => {
    const bytes = fs.readFileSync(files.scanned);
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), 5);
    const streams = decodedContents(pdf);
    assert.equal(streams.length, 5);
    for (const c of streams) assert.ok(!/\b(?:BT|Tj|TJ)\b/.test(c), 'BT/Tj/TJ yok');
    for (const page of pdf.getPages()) {
      const fonts = page.node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict);
      assert.ok(!fonts || fonts.keys().length === 0, '/Font sözlüğü boş');
    }
    const doc = await openWithPdfjs(files.scanned);
    assert.equal((await pageText(doc, 1)).trim(), '');
    await doc.loadingTask.destroy();
  });

  test('broken-xref: xref ofseti geçersiz', () => {
    const text = latin1(fs.readFileSync(files.broken));
    const m = [...text.matchAll(/startxref\s+(\d+)\s+%%EOF/g)].at(-1);
    assert.ok(m, 'startxref hâlâ okunabilir');
    assert.notEqual(text.slice(Number(m[1]), Number(m[1]) + 4), 'xref');
  });

  test('truncated: trailer yok', () => {
    const buf = fs.readFileSync(files.truncated);
    assert.equal(buf.length, 4096);
    assert.ok(!latin1(buf).includes('%%EOF'));
  });

  test('path-long: göreli yol tam 240 karakter, Türkçe/boşluklu, segment <= 255, kökten bağımsız', async () => {
    const manifest = JSON.parse(fs.readFileSync(manifestA, 'utf8'));
    const entry = manifest.entries.find((e) => e.id === 'synthetic-path-tr-long');
    assert.ok(entry);
    assert.equal(entry.duplicate_of, 'synthetic-pdf-tr-10p');
    assert.equal(entry.path.length, 240);
    assert.ok(entry.path.includes(' ') && /[çğıöşüÇĞİÖŞÜ]/.test(entry.path));
    assert.ok(entry.path.split('/').every((seg) => seg.length > 0 && seg.length <= 255 && !seg.endsWith(' ')));
    assert.match(entry.notes, /göreli 240/);
    const abs = path.resolve(rootA, entry.path);
    assert.equal(abs.length, rootA.length + 1 + 240);
    assert.ok(fs.existsSync(abs), 'uzun yoldaki dosya okunabilir');
    assert.equal(entry.sha256, manifest.entries.find((e) => e.id === 'synthetic-pdf-tr-10p').sha256);
    // The same relative path must come out for a root of a different length.
    const rootB = path.join(tmp, 'baska-daha-uzun-kok-adi', 'root-b');
    const manifestB = path.join(tmp, 'pl-manifest.json');
    await generateProfiles({
      profile: 'synthetic-path-tr-long',
      outDir: path.join(rootB, 'test-corpus', 'synthetic'),
      manifestPath: manifestB,
      rootDir: rootB,
    });
    const entryB = JSON.parse(fs.readFileSync(manifestB, 'utf8')).entries[0];
    assert.equal(entryB.path, entry.path);
  });
});

describe('belirlenimcilik ve CLI', () => {
  test('aynı tohum aynı sha256', async () => {
    const outB = path.join(tmp, 'b');
    await generateProfiles({
      profile: 'synthetic-pdf-tr-10p',
      outDir: outB,
      seed: 20261025,
      manifestPath: path.join(tmp, 'b-manifest.json'),
      rootDir: repoRoot,
    });
    const a = sha256(fs.readFileSync(files.tr));
    const b = sha256(fs.readFileSync(path.join(outB, 'synthetic-pdf-tr-10p.pdf')));
    assert.equal(a, b);
  });

  test('farklı tohum farklı /ID ve içerik', async () => {
    const outC = path.join(tmp, 'c');
    await generateProfiles({
      profile: 'synthetic-pdf-tr-10p',
      outDir: outC,
      seed: 7,
      manifestPath: path.join(tmp, 'c-manifest.json'),
      rootDir: repoRoot,
    });
    assert.notEqual(
      sha256(fs.readFileSync(files.tr)),
      sha256(fs.readFileSync(path.join(outC, 'synthetic-pdf-tr-10p.pdf'))),
    );
  });

  test('CLI: --profile ve --out ile çalışır, manifest kaydı geçerli biçimde yazılır', () => {
    const outD = path.join(tmp, 'd');
    const r = spawnSync(
      process.execPath,
      [path.join(here, 'generate-pdf.mjs'), '--out', outD, '--profile', 'synthetic-pdf-scanned-5p', '--manifest', path.join(tmp, 'd-manifest.json')],
      { encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(outD, 'synthetic-pdf-scanned-5p.pdf')));
    const m = JSON.parse(fs.readFileSync(path.join(tmp, 'd-manifest.json'), 'utf8'));
    assert.equal(m.schema, 'booksmith.corpus');
    assert.equal(m.version, 1);
    const e = m.entries[0];
    assert.equal(e.kind, 'synthetic');
    assert.equal(e.regenerable, true);
    assert.equal(e.seed, 20261025);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
    const bad = spawnSync(process.execPath, [path.join(here, 'generate-pdf.mjs'), '--profile', 'yok'], { encoding: 'utf8' });
    assert.notEqual(bad.status, 0);
  });

  test('profil kimlikleri planla birebir', () => {
    assert.deepEqual(PROFILE_IDS, [
      'synthetic-pdf-tr-10p',
      'synthetic-pdf-500p-200mb',
      'synthetic-pdf-scanned-5p',
      'synthetic-pdf-broken-xref',
      'synthetic-pdf-truncated',
      'synthetic-path-tr-long',
    ]);
  });
});

describe('manifest güvenliği', () => {
  test('outDir test-corpus dışında: repo manifesti değişmez, manifest çıktı klasörüne yazılır', async () => {
    const root = path.join(tmp, 'manifest-koru', 'root');
    const out = path.join(root, 'gecici-cikti');
    const repoManifest = path.join(root, 'test-corpus', 'manifests', 'synthetic.json');
    const sentinel = '{"schema":"booksmith.corpus","version":1,"entries":[{"id":"korunan"}]}\n';
    fs.mkdirSync(path.dirname(repoManifest), { recursive: true });
    fs.writeFileSync(repoManifest, sentinel);

    await generateProfiles({ profile: 'synthetic-pdf-tr-10p', outDir: out, seed: 20261025, rootDir: root });

    assert.equal(fs.readFileSync(repoManifest, 'utf8'), sentinel, 'repo manifesti değişmemeli');
    const localManifest = path.join(out, 'synthetic.manifest.json');
    assert.ok(fs.existsSync(localManifest), 'manifest çıktı klasöründe olmalı');
    const entry = JSON.parse(fs.readFileSync(localManifest, 'utf8')).entries.find(
      (e) => e.id === 'synthetic-pdf-tr-10p',
    );
    assert.equal(entry.path, 'gecici-cikti/synthetic-pdf-tr-10p.pdf');
    assert.ok(fs.existsSync(path.resolve(root, entry.path)), 'manifest yolu üretilen dosyayı göstermeli');
  });

  test('outDir test-corpus içinde: repo manifestine test-corpus/synthetic yolu yazılır', async () => {
    const root = path.join(tmp, 'manifest-koru', 'repo-root');
    const out = path.join(root, 'test-corpus', 'synthetic');
    await generateProfiles({ profile: 'synthetic-pdf-tr-10p', outDir: out, seed: 20261025, rootDir: root });

    const repoManifest = path.join(root, 'test-corpus', 'manifests', 'synthetic.json');
    assert.ok(fs.existsSync(repoManifest), 'repo manifesti yazılmalı');
    const entry = JSON.parse(fs.readFileSync(repoManifest, 'utf8')).entries.find(
      (e) => e.id === 'synthetic-pdf-tr-10p',
    );
    assert.equal(entry.path, 'test-corpus/synthetic/synthetic-pdf-tr-10p.pdf');
    assert.ok(fs.existsSync(path.join(out, 'synthetic-pdf-tr-10p.pdf')));
  });
});
