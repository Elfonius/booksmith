#!/usr/bin/env node
// A small synthetic PDF set for the real-exe smoke (scripts/real-smoke.mjs).
// Usage: node scripts/corpus/generate-smoke-set.mjs --out <dir> [--count 25] [--seed 20261025]
//
// Produced (total < 1 MB):
//   - smoke-01.pdf ... smoke-NN.pdf: each from a separate seed with `buildTr10p` (different bytes, different
//     content digest) and a unique title ("Smoke Book 01"); so that library cards can be told apart.
//   - smoke-rotate90.pdf: every page of the same 10-page document is `/Rotate 90` (proof of rotation handling).
// Synthetic content only; no personal files. The same seed produces the same bytes.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFDocument, degrees } from 'pdf-lib';

import { DEFAULT_SEED, buildTr10p } from './generate-pdf.mjs';

/** File name: `smoke-07.pdf` (two digits; three digits if 100+). */
export function smokeFileName(index) {
  return `smoke-${String(index).padStart(2, '0')}.pdf`;
}

/** Book title: the name shown on the card. */
export function smokeTitle(index) {
  return `Smoke Book ${String(index).padStart(2, '0')}`;
}

/** Rotates every page by 90 degrees (the visual rotation is the `/Rotate` key). */
export async function rotateAllPages(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  for (const page of doc.getPages()) page.setRotation(degrees(90));
  doc.setTitle('Smoke Rotate 90');
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

/**
 * @param {{ outDir: string, count?: number, seed?: number }} opts
 * @returns {Promise<{ files: string[], rotated: string, sha256: string[] }>}
 */
export async function generateSmokeSet(opts) {
  const count = opts.count ?? 25;
  const seed = opts.seed ?? DEFAULT_SEED;
  if (!Number.isInteger(count) || count < 1) throw new Error('count pozitif tamsayı olmalı');
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const files = [];
  const sha256 = [];
  for (let i = 1; i <= count; i += 1) {
    const base = await buildTr10p(seed + i);
    const doc = await PDFDocument.load(base, { updateMetadata: false });
    doc.setTitle(smokeTitle(i));
    const bytes = Buffer.from(await doc.save({ useObjectStreams: false }));
    const file = path.join(outDir, smokeFileName(i));
    fs.writeFileSync(file, bytes);
    files.push(file);
    sha256.push(crypto.createHash('sha256').update(bytes).digest('hex'));
  }
  const rotated = path.join(outDir, 'smoke-rotate90.pdf');
  fs.writeFileSync(rotated, await rotateAllPages(await buildTr10p(seed)));
  return { files, rotated, sha256 };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') opts.outDir = argv[(i += 1)];
    else if (argv[i] === '--count') opts.count = Number(argv[(i += 1)]);
    else if (argv[i] === '--seed') opts.seed = Number(argv[(i += 1)]);
    else throw new Error(`bilinmeyen bayrak: ${argv[i]}`);
  }
  if (!opts.outDir) throw new Error('--out gerekli');
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  generateSmokeSet(parseArgs(process.argv.slice(2)))
    .then((r) => console.log(`${r.files.length} PDF + ${path.basename(r.rotated)} → ${path.dirname(r.rotated)}`))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
