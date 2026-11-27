#!/usr/bin/env node
/*
 * clean.mjs — deletes the build output directories (`target/`, `dist/`) at the repo root.
 *
 * Usage: `node scripts/clean.mjs [--yes] [--help]`
 *   (default)     dry run: only prints what would be deleted.
 *   --yes         actually deletes the targets.
 *   --help        prints this text.
 *
 * Safety: only the two fixed directories directly under the repo root are targeted;
 * if the resolved path leaves the root the script stops without deleting anything.
 * Build directories outside the root (such as `CARGO_TARGET_DIR`) are deliberately out of scope.
 */
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = ['target', 'dist'];
const args = process.argv.slice(2);
const apply = args.includes('--yes');
const help = args.includes('--help');
const unknown = args.filter((arg) => arg !== '--yes' && arg !== '--help');
const USAGE = 'Kullanım: node scripts/clean.mjs [--yes] [--help]';

if (help) {
  console.log(USAGE);
  console.log('  --yes   kuru çalışmayı uygular: target/ ve dist/ silinir.');
  process.exit(0);
}
if (unknown.length > 0) {
  console.error(`clean: bilinmeyen argüman: ${unknown.join(', ')}`);
  console.error(USAGE);
  process.exit(2);
}

/** The target must be a directory directly under the repo root; no other path. */
function isDirectChild(path, name) {
  const rel = relative(ROOT, path);
  return rel === name && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Walks the directory tree; counts a symbolic link as a single entry without entering its target. */
function measure(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return { files: 1, bytes: 0 };
  if (!stat.isDirectory()) return { files: 1, bytes: stat.size };
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = measure(join(path, entry.name));
    files += child.files;
    bytes += child.bytes;
  }
  return { files, bytes };
}

const count = new Intl.NumberFormat('tr-TR');
const total = { files: 0, bytes: 0, present: 0 };

console.log(apply ? 'clean: silme' : 'clean: kuru çalışma (silmek için --yes)');
for (const name of TARGETS) {
  const path = resolve(ROOT, name);
  if (!isDirectChild(path, name)) {
    console.error(`clean: güvenlik: hedef repo kökü dışında: ${path}`);
    process.exit(1);
  }
  let info;
  try {
    info = measure(path);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      console.log(`  yok: ${name}/`);
      continue;
    }
    throw error;
  }
  total.files += info.files;
  total.bytes += info.bytes;
  total.present += 1;
  const size = `${count.format(info.files)} dosya, ${count.format(info.bytes)} bayt`;
  if (!apply) {
    console.log(`  silinecek: ${name}/ (${size})`);
    continue;
  }
  rmSync(path, { recursive: true, force: true });
  console.log(`  silindi: ${name}/ (${size})`);
}
console.log(
  `toplam: ${TARGETS.length} hedef, ${total.present} mevcut, ` +
    `${count.format(total.files)} dosya, ${count.format(total.bytes)} bayt`,
);
