#!/usr/bin/env node
// Synthetic PDF corpus generator.
// Usage: node scripts/corpus/generate-pdf.mjs --out test-corpus/synthetic --profile <id>|all
//           [--seed 20261025] [--pages <n>] [--manifest <path>] [--report <path>]
// The same seed produces the same bytes (pdf-lib 1.17.1 pinned version; timestamp and /ID derived from the seed).
// Note: pdf-lib builds the document entirely in memory; the 200 MB profile is produced entirely in RAM (peak RSS is in the --report output as `peak_rss_bytes`).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import fontkit from '@pdf-lib/fontkit';
import {
  PDFDocument,
  PDFHexString,
  PDFName,
  TextRenderingMode,
  concatTransformationMatrix,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setTextRenderingMode,
} from 'pdf-lib';

export const GENERATOR = 'scripts/corpus/generate-pdf.mjs';
export const GENERATOR_VERSION = 1;
export const DEFAULT_SEED = 20261025;
export const PROFILE_IDS = [
  'synthetic-pdf-tr-10p',
  'synthetic-pdf-500p-200mb',
  'synthetic-pdf-scanned-5p',
  'synthetic-pdf-broken-xref',
  'synthetic-pdf-truncated',
  'synthetic-path-tr-long',
];

const here = import.meta.dirname;
const REPO_ROOT = path.resolve(here, '..', '..');
const FONT_PATH = path.join(here, 'fonts', 'SourceSerif4-Regular.ttf');
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');
const PAGE_W = 595;
const PAGE_H = 842;
const SENTENCE_P3 = "İstanbul'da ılık bir öğleden sonra, Çağrı şiir okuyordu.";
const SENTENCE_P5 = 'Pencereden süzülen ışık, eski kitapların sırtlarına düşüyordu.';
// 500p profile: image 630x630 gray (396,900 bytes of noise) -> about 400 KB per page.
const NOISE_SIDE = 630;
// Independent of the root: the path relative to the repo root (including the file name) is a fixed 240 characters; absolute path = root + 240.
const LONG_PATH_REL_LENGTH = 240;

const POOL = [
  'Akşamüstü, Üsküdar iskelesinde martılar simit kırıntıları için çığlık çığlığa dönüyordu.',
  'Öğretmen, çocuklara Şükrü Bey’in bahçesindeki ağaçların hikâyesini yavaş yavaş anlattı.',
  'Küçük kız, çiçekçinin önünde durup sarı güllere uzun uzun baktı.',
  'Gece boyunca yağan kar, sabaha doğru sokakları ve çatıları bembeyaz bir örtüyle kapladı.',
  'Eski kütüphanenin loş köşesinde, tozlu raflar arasında unutulmuş bir defter buldu.',
  'Çocukluğumuzun yazları, ağustos böceklerinin sesi ve incir ağacının gölgesiyle geçerdi.',
  'Güneş batarken Boğaz’ın üzerinde şehir, turuncu ve mor ışıkların içinde yavaşça eridi.',
  'Yolcular, İzmir vapurunun güvertesinde çay içip uzaktan yaklaşan kıyıyı seyrettiler.',
  'Ağabeyim, çarşıdan aldığı yeşil kapaklı kitabı akşam yemeğine kadar bitirmişti.',
  'Rüzgâr, pencerenin önündeki mor salkımları usulca sallıyor, odaya ince bir koku taşıyordu.',
  'Köprünün altından geçen sandal, durgun suda gümüş renkli dalgalar bıraktı.',
  'Ustanın elleri, deri ciltli kitabın sırtını özenle ve sabırla yeniden dikti.',
];

// --- Helpers -------------------------------------------------------------------------

/** A small, fast, deterministic PRNG (mulberry32). */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** A 32-hex-character document id from the profile + seed. */
const docIdHex = (profile, seed, salt) => sha256Hex(`${GENERATOR}:${profile}:${seed}:${salt}`).slice(0, 32);

/** A 32-bit internal seed from the seed. */
const subSeed = (seed, label) => parseInt(sha256Hex(`${seed}:${label}`).slice(0, 8), 16);

async function newDocument(profile, seed, { withFont }) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  doc.setTitle(`BookSmith sentetik PDF (${profile})`);
  doc.setAuthor('BookSmith test korpusu');
  doc.setProducer(`${GENERATOR} v${GENERATOR_VERSION} (pdf-lib)`);
  doc.setCreator(`${GENERATOR} v${GENERATOR_VERSION}`);
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  doc.context.trailerInfo.ID = doc.context.obj([
    PDFHexString.of(docIdHex(profile, seed, 'a')),
    PDFHexString.of(docIdHex(profile, seed, 'b')),
  ]);
  const font = withFont ? await doc.embedFont(fs.readFileSync(FONT_PATH), { subset: true }) : null;
  return { doc, font };
}

/** Draws with word wrapping; returns the next y position. */
function drawParagraph(page, font, text, { x, y, size, maxWidth, lineHeight }) {
  const words = text.split(' ');
  let line = '';
  const flush = () => {
    if (!line) return;
    page.drawText(line, { x, y, size, font, color: rgb(0.1, 0.1, 0.1) });
    y -= lineHeight;
    line = '';
  };
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      flush();
      line = word;
    } else line = candidate;
  }
  flush();
  return y;
}

/** Low level: draws the image XObject so that it covers the page. */
function paintFullPage(page, name) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(PAGE_W, 0, 0, PAGE_H, 0, 0), drawObject(name), popGraphicsState());
}

/** A paragraph from the pool: for texts reaching tr-10p the special sentences are not in the pool. */
function pagePool(rand, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(POOL[Math.floor(rand() * POOL.length)]);
  return out.join(' ');
}

// --- Profiles ---------------------------------------------------------------------------

/** 10 pages; embedded Source Serif 4 subset, ToUnicode, a 3-entry outline, page labels i, ii, 1..8. */
export async function buildTr10p(seed) {
  const profile = 'synthetic-pdf-tr-10p';
  const { doc, font } = await newDocument(profile, seed, { withFont: true });
  const rand = mulberry32(subSeed(seed, profile));
  const pages = [];
  for (let n = 1; n <= 10; n++) {
    const page = doc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    let y = PAGE_H - 90;
    page.drawText(`Bölüm ${n}`, { x: 60, y, size: 22, font, color: rgb(0.05, 0.05, 0.05) });
    y -= 40;
    if (n === 3) {
      page.drawText(SENTENCE_P3, { x: 60, y, size: 14, font });
      y -= 34;
    }
    if (n === 5) {
      page.drawText(SENTENCE_P5, { x: 60, y, size: 14, font });
      y -= 34;
    }
    for (let p = 0; p < 4; p++) {
      y = drawParagraph(page, font, pagePool(rand, 3), {
        x: 60,
        y,
        size: 12,
        maxWidth: PAGE_W - 120,
        lineHeight: 17,
      });
      y -= 12;
    }
  }

  // Outline: 3 entries, a flat list (low-level dictionary API).
  const ctx = doc.context;
  const titles = [
    ['Giriş', 2],
    ['İstanbul’da Bir Öğleden Sonra', 4],
    ['Işığın Sırtlarda Gezintisi', 6],
  ];
  const outlinesRef = ctx.nextRef();
  const itemRefs = titles.map(() => ctx.nextRef());
  titles.forEach(([title, pageIndex], i) => {
    const dict = ctx.obj({
      Title: PDFHexString.fromText(title),
      Parent: outlinesRef,
      Dest: [pages[pageIndex].ref, PDFName.of('XYZ'), null, null, null],
    });
    if (i > 0) dict.set(PDFName.of('Prev'), itemRefs[i - 1]);
    if (i < titles.length - 1) dict.set(PDFName.of('Next'), itemRefs[i + 1]);
    ctx.assign(itemRefs[i], dict);
  });
  ctx.assign(
    outlinesRef,
    ctx.obj({
      Type: 'Outlines',
      First: itemRefs[0],
      Last: itemRefs[itemRefs.length - 1],
      Count: titles.length,
    }),
  );
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);

  // Page labels: 0-1 lowercase roman (i, ii); from 2 on decimal, starting at 1.
  doc.catalog.set(
    PDFName.of('PageLabels'),
    ctx.obj({
      Nums: [0, ctx.obj({ S: 'r' }), 2, ctx.obj({ S: 'D', St: 1 })],
    }),
  );
  return doc.save({ useObjectStreams: false });
}

/** Large file: seeded noise per page (Flate) + an invisible text layer on top. */
export async function buildBig(seed, pageCount = 500) {
  const profile = 'synthetic-pdf-500p-200mb';
  const { doc, font } = await newDocument(profile, seed, { withFont: true });
  const base = subSeed(seed, profile);
  const rand = mulberry32(base ^ 0x9e3779b9);
  const pixels = new Uint8Array(NOISE_SIDE * NOISE_SIDE);
  const words = new Uint32Array(pixels.buffer, 0, pixels.length >> 2);
  for (let n = 1; n <= pageCount; n++) {
    // Seeded noise with xorshift32; different on every page, incompressible.
    let s = (subSeed(seed, `${profile}:${n}`) | 1) >>> 0;
    for (let i = 0; i < words.length; i++) {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      words[i] = s;
    }
    const compressed = zlib.deflateSync(pixels, { level: 1 });
    const imgRef = doc.context.register(
      doc.context.stream(compressed, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: NOISE_SIDE,
        Height: NOISE_SIDE,
        ColorSpace: 'DeviceGray',
        BitsPerComponent: 8,
        Filter: 'FlateDecode',
        Length: compressed.length,
      }),
    );
    const page = doc.addPage([PAGE_W, PAGE_H]);
    const name = page.node.newXObject('Im', imgRef);
    paintFullPage(page, name);
    // Invisible text (Tr 3): a scanned-OCR-like layer.
    page.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
    page.drawText(`Sayfa ${n}. ${POOL[Math.floor(rand() * POOL.length)]}`, { x: 60, y: PAGE_H - 100, size: 12, font });
    page.pushOperators(setTextRenderingMode(TextRenderingMode.Fill));
  }
  return doc.save({ useObjectStreams: false });
}

/** Image only; no text operators and no font. */
export async function buildScanned(seed, pageCount = 5) {
  const profile = 'synthetic-pdf-scanned-5p';
  const { doc } = await newDocument(profile, seed, { withFont: false });
  const w = 300;
  const h = 424;
  for (let n = 1; n <= pageCount; n++) {
    const rand = mulberry32(subSeed(seed, `${profile}:${n}`));
    const pixels = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Paper-like light ground + fine noise + horizontal "line" bands.
        const band = y % 18 < 3 && x > 24 && x < w - 24 ? -70 : 0;
        pixels[y * w + x] = Math.max(0, Math.min(255, 225 + band + Math.floor((rand() - 0.5) * 20)));
      }
    }
    const compressed = zlib.deflateSync(pixels, { level: 6 });
    const imgRef = doc.context.register(
      doc.context.stream(compressed, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: w,
        Height: h,
        ColorSpace: 'DeviceGray',
        BitsPerComponent: 8,
        Filter: 'FlateDecode',
        Length: compressed.length,
      }),
    );
    const page = doc.addPage([PAGE_W, PAGE_H]);
    const name = page.node.newXObject('Im', imgRef);
    paintFullPage(page, name);
  }
  return doc.save({ useObjectStreams: false });
}

/** Corrupts every offset in the classic xref table and the startxref value; the file size stays the same. */
export function breakXref(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const sx = [...text.matchAll(/startxref\r?\n(\d+)\r?\n%%EOF/g)].at(-1);
  if (!sx) throw new Error('startxref bulunamadı');
  const xrefPos = Number(sx[1]);
  if (text.slice(xrefPos, xrefPos + 4) !== 'xref') throw new Error('kaynak dosyada klasik xref tablosu yok');
  const out = Buffer.from(bytes);
  // Table entries: "oooooooooo ggggg n \n" (20 bytes). Shift the offsets at a fixed width.
  const tableEnd = text.indexOf('trailer', xrefPos);
  const entry = /(\d{10}) (\d{5}) n/g;
  const region = text.slice(xrefPos, tableEnd);
  for (const m of region.matchAll(entry)) {
    const bad = String((Number(m[1]) + 7919) % 10_000_000_000).padStart(10, '0');
    out.write(bad, xrefPos + m.index, 'latin1');
  }
  // Move the startxref pointer to an offset not aligned with the table (the same number of digits).
  const digits = sx[1].length;
  const badStart = String((xrefPos + 13) % 10 ** digits).padStart(digits, '0');
  out.write(badStart, sx.index + 'startxref\n'.length, 'latin1');
  return out;
}

/** First 4 KB; no body and no trailer. */
export function truncate(bytes) {
  const out = Buffer.from(bytes).subarray(0, 4096);
  if (out.length !== 4096) throw new Error('kaynak 4096 bayttan kısa');
  return Buffer.from(out);
}

/** A folder chain with Turkish characters and spaces; the path relative to the root (including the file name) is exactly `target` characters. */
export function longPathSegments(rootDir, outDir, fileName, target) {
  const segs = ['Türkçe Klasör Çok Uzun Yol', 'İkinci Düzey Şiir Dinleti', 'Üçüncü Katman Öğleden Sonra'];
  const filler = 'Ğüzel Şehir Işıkları Çağrı Öğretmen ';
  const sep = path.sep.length;
  let remaining = target - (path.relative(rootDir, path.resolve(outDir, ...segs)).length + sep + fileName.length);
  if (remaining < 0) throw new Error('hedef yol için dizin zinciri zaten uzun');
  while (remaining > 0) {
    if (remaining <= sep) {
      segs[segs.length - 1] += 'x'.repeat(remaining); // no longer fits in one segment
      break;
    }
    const len = remaining <= 150 + sep ? remaining - sep : 150;
    // Windows strips a trailing space; the end must not be a space.
    segs.push(filler.repeat(Math.ceil(len / filler.length)).slice(0, len).replace(/ $/, 'x'));
    remaining -= len + sep;
  }
  return segs;
}

// --- Manifest ----------------------------------------------------------------------------

function readManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) return { schema: 'booksmith.corpus', version: 1, entries: [] };
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

function writeManifestEntry(manifestPath, entry) {
  const doc = readManifest(manifestPath);
  const idx = doc.entries.findIndex((e) => e.id === entry.id);
  if (idx >= 0) doc.entries[idx] = entry;
  else doc.entries.push(entry);
  doc.entries.sort((a, b) => PROFILE_IDS.indexOf(a.id) - PROFILE_IDS.indexOf(b.id));
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const tmp = `${manifestPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
  fs.renameSync(tmp, manifestPath); // atomic
}

/** Is the sub path inside the parent directory? On Windows path.resolve + path.relative normalize letter/separator differences. */
function isInside(parentDir, childPath) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

// --- Main flow ---------------------------------------------------------------------------

/**
 * @param {{ profile: string, outDir: string, seed?: number, pages?: number, manifestPath?: string, rootDir?: string, log?: (m: string) => void }} opts
 * @returns {Promise<Array<{ id: string, file: string, size_bytes: number, sha256: string, ms: number }>>}
 */
export async function generateProfiles(opts) {
  const seed = opts.seed ?? DEFAULT_SEED;
  const rootDir = path.resolve(opts.rootDir ?? REPO_ROOT);
  const outDir = path.resolve(opts.outDir);
  const log = opts.log ?? (() => {});
  // With the default manifest, the repo manifest is written only for output inside test-corpus/; for temporary output
  // outside it the manifest is written to the output folder so that it does not corrupt the repo manifest.
  let manifestPath;
  if (opts.manifestPath != null) {
    manifestPath = path.resolve(opts.manifestPath);
  } else if (isInside(path.join(rootDir, 'test-corpus'), outDir)) {
    manifestPath = path.join(rootDir, 'test-corpus', 'manifests', 'synthetic.json');
  } else {
    manifestPath = path.join(outDir, 'synthetic.manifest.json');
    log(`manifest: çıktı test-corpus dışında; repo manifesti değişmedi, ${manifestPath} dosyasına yazılır.`);
  }
  const ids = opts.profile === 'all' ? PROFILE_IDS : [opts.profile];
  for (const id of ids) if (!PROFILE_IDS.includes(id)) throw new Error(`bilinmeyen profil: ${id}`);

  let trBytes = null;
  const getTr = async () => (trBytes ??= Buffer.from(await buildTr10p(seed)));
  const results = [];
  const rel = (f) => path.relative(rootDir, f).split(path.sep).join('/');

  for (const id of ids) {
    const t0 = performance.now();
    let file;
    let bytes;
    let notes;
    let duplicateOf;
    let seedNote = '';
    switch (id) {
      case 'synthetic-pdf-tr-10p':
        bytes = await getTr();
        file = path.join(outDir, `${id}.pdf`);
        notes =
          'Source Serif 4 gömülü alt küme + ToUnicode; sayfa 3 test cümlesi, sayfa 5 arama cümlesi; outline 3 girdi; sayfa etiketleri i, ii, 1-8; klasik xref.';
        break;
      case 'synthetic-pdf-500p-200mb': {
        const pageCount = opts.pages ?? 500;
        bytes = await buildBig(seed, pageCount);
        file = path.join(outDir, `${id}.pdf`);
        notes = `${pageCount} sayfa; sayfa başına ${NOISE_SIDE}x${NOISE_SIDE} gri tohumlu gürültü (Flate) + görünmez metin katmanı (Tr 3). Büyük dosya: T13 kapısına kadar yerelde kalır.`;
        if (pageCount !== 500) seedNote = 'skip-manifest';
        break;
      }
      case 'synthetic-pdf-scanned-5p':
        bytes = await buildScanned(seed);
        file = path.join(outDir, `${id}.pdf`);
        notes = 'Yalnız görüntü; metin operatörü yok, font nesnesi kullanılmıyor.';
        break;
      case 'synthetic-pdf-broken-xref':
        bytes = breakXref(await getTr());
        file = path.join(outDir, `${id}.pdf`);
        notes = "synthetic-pdf-tr-10p'nin xref tablosu ofsetleri ve startxref değeri bozulmuş kopyası; boyut aynı.";
        break;
      case 'synthetic-pdf-truncated':
        bytes = truncate(await getTr());
        file = path.join(outDir, `${id}.pdf`);
        notes = "synthetic-pdf-tr-10p'nin ilk 4096 baytı; gövde ve trailer yok.";
        break;
      case 'synthetic-path-tr-long': {
        bytes = await getTr();
        const fileName = 'şiir defteri çağrı.pdf';
        const segs = longPathSegments(rootDir, outDir, fileName, LONG_PATH_REL_LENGTH);
        file = path.join(outDir, ...segs, fileName);
        const relLen = path.relative(rootDir, file).length;
        notes = `Türkçe karakterli ve boşluklu klasör zinciri; göreli ${relLen} karakter (hedef ${LONG_PATH_REL_LENGTH}); mutlak yol = kök + ${LONG_PATH_REL_LENGTH}. Kök en az 20 karakterse mutlak yol 260'ı aşar.`;
        duplicateOf = 'synthetic-pdf-tr-10p';
        break;
      }
      default:
        throw new Error(`bilinmeyen profil: ${id}`);
    }
    writeAtomic(file, bytes);
    const ms = Math.round(performance.now() - t0);
    const sha256 = sha256Hex(bytes);
    const size_bytes = bytes.length;
    log(`${id}: ${size_bytes} bayt, ${ms} ms, sha256 ${sha256.slice(0, 12)}…`);
    results.push({ id, file, size_bytes, sha256, ms });
    if (seedNote === 'skip-manifest') {
      log(`${id}: --pages 500 dışında; manifest kaydı yazılmadı.`);
      continue;
    }
    const entry = {
      id,
      kind: 'synthetic',
      format: 'pdf',
      path: rel(file),
      sha256,
      size_bytes,
      license: 'MIT',
      regenerable: true,
      generator: `${GENERATOR} --profile ${id}`,
      seed,
      notes,
    };
    if (duplicateOf) entry.duplicate_of = duplicateOf;
    writeManifestEntry(manifestPath, entry);
  }
  return results;
}

// --- CLI ---------------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { out: path.join(REPO_ROOT, 'test-corpus', 'synthetic'), seed: DEFAULT_SEED };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} için değer gerekli`);
      return argv[++i];
    };
    if (a === '--out') opts.out = val();
    else if (a === '--profile') opts.profile = val();
    else if (a === '--seed') opts.seed = Number(val());
    else if (a === '--pages') opts.pages = Number(val());
    else if (a === '--manifest') opts.manifest = val();
    else if (a === '--report') opts.report = val();
    else throw new Error(`bilinmeyen bayrak: ${a}`);
  }
  if (!opts.profile) throw new Error('--profile <id>|all gerekli');
  if (!Number.isInteger(opts.seed)) throw new Error('--seed tamsayı olmalı');
  if (opts.pages !== undefined && (!Number.isInteger(opts.pages) || opts.pages < 1)) {
    throw new Error('--pages pozitif tamsayı olmalı');
  }
  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
    const t0 = performance.now();
    let peakRss = 0;
    const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 100);
    const results = await generateProfiles({
      profile: opts.profile,
      outDir: opts.out,
      seed: opts.seed,
      pages: opts.pages,
      manifestPath: opts.manifest,
      log: (m) => console.log(m),
    });
    clearInterval(sampler);
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    const totalMs = Math.round(performance.now() - t0);
    console.log(`bitti: ${results.length} profil, ${totalMs} ms`);
    if (opts.report) {
      const report = {
        generator: GENERATOR,
        seed: opts.seed,
        node: process.version,
        platform: `${process.platform} ${os.release()}`,
        total_ms: totalMs,
        peak_rss_bytes: peakRss,
        profiles: results.map(({ id, size_bytes, sha256, ms }) => ({ id, size_bytes, sha256, ms })),
      };
      writeAtomic(path.resolve(opts.report), JSON.stringify(report, null, 2) + '\n');
    }
  } catch (err) {
    console.error(`HATA: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
