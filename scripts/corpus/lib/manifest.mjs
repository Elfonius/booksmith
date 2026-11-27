// Corpus manifest validator. Pure Node, zero dependencies.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SCHEMA = 'booksmith.corpus';
export const VERSION = 1;
export const CORPUS_DIR = 'test-corpus';
export const LICENSE_ALLOWLIST = [
  'CC0-1.0',
  'Public Domain',
  'CC-BY-4.0',
  'OFL-1.1',
  'MIT',
  'Apache-2.0',
];
export const KINDS = ['synthetic', 'public'];
export const FORMAT_EXTENSIONS = {
  pdf: ['.pdf'],
  epub: ['.epub'],
  cbz: ['.cbz'],
  cbr: ['.cbr'],
};

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Hashes the file as a stream; memory does not balloon on a large file. */
export function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Walks every component from the corpus root to the target with lstat (including the root): if a symlink/junction is seen -> 'symlink'.
 * As a last defense the real path must be under the real corpus root, otherwise 'escapes'.
 * @returns {{ state: 'ok'|'missing'|'symlink'|'escapes', st?: fs.Stats }}
 */
function inspectPath(corpusRoot, target) {
  const segments = path.relative(corpusRoot, target).split(path.sep);
  let cur = corpusRoot;
  let st = null;
  for (let i = -1; i < segments.length; i++) {
    if (i >= 0) cur = path.join(cur, segments[i]);
    try {
      st = fs.lstatSync(cur);
    } catch {
      return { state: 'missing' };
    }
    if (st.isSymbolicLink()) return { state: 'symlink' };
  }
  const realRoot = fs.realpathSync(corpusRoot);
  const rel = path.relative(realRoot, fs.realpathSync(target));
  if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    return { state: 'escapes' };
  }
  return { state: 'ok', st };
}

/**
 * @param {string} rootDir repo root (contains test-corpus/)
 * @param {string[]} manifestPaths manifest part files
 * @param {{ allowMissing: boolean }} opts
 * @returns {Promise<{ ok: boolean, errors: string[] }>}
 */
export async function validateManifest(rootDir, manifestPaths, opts = { allowMissing: false }) {
  const errors = [];
  const corpusRoot = path.resolve(rootDir, CORPUS_DIR);
  const entries = []; // { file, entry }

  // 1) Read the parts, validate the schema.
  for (const mp of manifestPaths) {
    const file = path.basename(mp);
    let doc;
    try {
      if (fs.statSync(mp).isDirectory()) {
        errors.push(`ERROR ${file}:-: manifest path is a directory`);
        continue;
      }
      doc = JSON.parse(fs.readFileSync(mp, 'utf8'));
    } catch (err) {
      errors.push(`ERROR ${file}:-: cannot read manifest (${err.message})`);
      continue;
    }
    if (doc?.schema !== SCHEMA) {
      errors.push(`ERROR ${file}:-: bad schema (expected "${SCHEMA}")`);
      continue;
    }
    if (doc.version !== VERSION) {
      errors.push(`ERROR ${file}:-: bad version (expected ${VERSION})`);
      continue;
    }
    if (!Array.isArray(doc.entries)) {
      errors.push(`ERROR ${file}:-: entries must be an array`);
      continue;
    }
    for (const entry of doc.entries) entries.push({ file, entry: entry ?? {} });
  }

  // 2) Per-record rules.
  const seenIds = new Map(); // id -> sha256 (first record)
  const byId = new Map();
  for (const { file, entry } of entries) {
    const id = entry.id;
    const err = (msg) => errors.push(`ERROR ${file}:${id ?? '-'}: ${msg}`);

    if (!isNonEmptyString(id) || !KEBAB.test(id)) err('id must be kebab-case');
    if (isNonEmptyString(id)) {
      if (seenIds.has(id)) err('duplicate id');
      else {
        seenIds.set(id, true);
        byId.set(id, entry);
      }
    }
    if (!KINDS.includes(entry.kind)) err('kind must be "synthetic" or "public"');
    if (!Object.hasOwn(FORMAT_EXTENSIONS, entry.format)) err('unknown format');
    if (!isNonEmptyString(entry.sha256) || !SHA256.test(entry.sha256)) {
      err('sha256 must be 64 lowercase hex chars');
    }
    if (!Number.isInteger(entry.size_bytes) || entry.size_bytes < 0) {
      err('size_bytes must be a non-negative integer');
    }
    if (!LICENSE_ALLOWLIST.includes(entry.license)) {
      err(`license not allowed: ${entry.license}`);
    }
    if (entry.kind === 'synthetic') {
      if (!isNonEmptyString(entry.generator)) err('missing generator');
      const seedOk =
        (typeof entry.seed === 'number' && Number.isFinite(entry.seed)) || isNonEmptyString(entry.seed);
      if (!seedOk) err('missing seed');
    }
    if (entry.kind === 'public') {
      if (!isNonEmptyString(entry.url)) err('missing url');
      else if (!/^https:\/\/\S+$/.test(entry.url)) err('url must be https');
      if (!isNonEmptyString(entry.retrieved_at)) err('missing retrieved_at');
      if (!isNonEmptyString(entry.license_evidence)) err('missing license_evidence');
    }

    // Path rules.
    let resolved = null;
    if (!isNonEmptyString(entry.path)) {
      err('missing path');
    } else {
      resolved = path.resolve(rootDir, entry.path);
      const rel = path.relative(corpusRoot, resolved);
      if (
        path.isAbsolute(entry.path) ||
        rel === '' ||
        rel === '..' ||
        rel.startsWith('..' + path.sep) ||
        path.isAbsolute(rel)
      ) {
        err('path escapes corpus root');
        resolved = null;
      } else {
        const exts = FORMAT_EXTENSIONS[entry.format];
        if (exts && !exts.includes(path.extname(resolved).toLowerCase())) {
          err(`path extension does not match format "${entry.format}"`);
        }
      }
    }

    // File checks.
    if (resolved) {
      const { state, st } = inspectPath(corpusRoot, resolved);
      if (state === 'missing') {
        if (entry.regenerable !== true && !opts.allowMissing) err('missing file');
      } else if (state === 'symlink') {
        err('path is a symlink');
      } else if (state === 'escapes') {
        err('path escapes corpus root');
      } else if (!st.isFile()) {
        err('path is not a regular file');
      } else {
        if (Number.isInteger(entry.size_bytes) && st.size !== entry.size_bytes) {
          err(`size mismatch (manifest ${entry.size_bytes}, disk ${st.size})`);
        }
        if (SHA256.test(entry.sha256 ?? '')) {
          try {
            const actual = await hashFile(resolved);
            if (actual !== entry.sha256) err('checksum mismatch');
          } catch (e) {
            err(`cannot read file (${e.message})`);
          }
        }
      }
    }
  }

  // 3) (format, sha256) uniqueness and duplicate_of.
  const groups = new Map();
  for (const { file, entry } of entries) {
    if (!SHA256.test(entry.sha256 ?? '')) continue;
    const key = `${entry.format}:${entry.sha256}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ file, entry });
  }
  for (const { file, entry } of entries) {
    if (entry.duplicate_of === undefined) continue;
    const err = (msg) => errors.push(`ERROR ${file}:${entry.id ?? '-'}: ${msg}`);
    const target = byId.get(entry.duplicate_of);
    if (entry.duplicate_of === entry.id) err('duplicate_of cannot reference itself');
    else if (!target) err(`duplicate_of target not found: ${entry.duplicate_of}`);
    else if (target.duplicate_of !== undefined) {
      err(`duplicate_of target must be a primary entry (${entry.duplicate_of} is itself a duplicate)`);
    } else if (target.sha256 !== entry.sha256) {
      err(`duplicate_of mismatch (sha256 differs from ${entry.duplicate_of})`);
    }
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const primaries = group.filter(({ entry }) => entry.duplicate_of === undefined);
    // A violation if more than one record that is not an intentional copy carries the same content.
    for (const { file, entry } of primaries.slice(1)) {
      errors.push(
        `ERROR ${file}:${entry.id ?? '-'}: duplicate content (same format and sha256 as ${primaries[0].entry.id}); use duplicate_of for intentional copies`,
      );
    }
  }

  return { ok: errors.length === 0, errors };
}
