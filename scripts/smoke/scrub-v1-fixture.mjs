#!/usr/bin/env node
// Produces a fixture from a raw v1 database that can safely enter the repo (path scrubbing is REQUIRED, before commit).
//
//   node scripts/smoke/scrub-v1-fixture.mjs --in <raw booksmith.db> --out scripts/smoke/fixtures/v1/booksmith.db
//
// Flow: the raw db (+ -wal/-shm if present) is COPIED to the operating system temp directory; the Rust example
// `crates/booksmith-store/examples/scrub_fixture.rs` runs on the copy (writes absolute paths to the synthetic root,
// recomputes `path_key` with the real function, `wal_checkpoint(TRUNCATE)` + `VACUUM`); the result is scanned
// at the byte level (UTF-8 and UTF-16LE) and on a single match `--out` is NEVER written. This script does not touch the raw file,
// its sidecar files or WebView2/app data (it only reads).
// No network. No personal files.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The synthetic root (the same as `SYNTHETIC_ROOT` in the Rust example). */
export const SYNTHETIC_ROOT = 'C:\\bs-fixture';

/**
 * FORBIDDEN patterns in the fixture bytes (case-insensitive, ASCII). Each is searched as both UTF-8 and UTF-16LE.
 * The drive-user pattern `X:\Users` / `X:/Users` is searched separately with its own regular expression.
 */
export const FORBIDDEN_LITERALS = Object.freeze(['Users\\', 'Users/', 'AppData', 'Temp\\']);

/** `X:\Users` or `X:/Users` (drive-user pattern; case-insensitive). */
const DRIVE_USER_RE = /[A-Za-z]:[\\/]users/i;

/** The user name of the machine running the test (scanned; very short names give false positives and are skipped). */
export function machineUserNames(env = process.env, osName = safeUserInfoName()) {
  const names = new Set();
  for (const candidate of [env.USERNAME, env.USER, osName]) {
    if (typeof candidate === 'string' && candidate.length >= 3) names.add(candidate);
  }
  return [...names];
}

function safeUserInfoName() {
  try {
    return os.userInfo().username;
  } catch {
    return undefined;
  }
}

const utf16le = (text) => Buffer.from(text, 'utf16le');

/** Is `needle` (ASCII, case-insensitive) in `haystack`? At the byte level, ASCII folding. */
function includesAsciiCI(haystack, needle) {
  const n = needle.length;
  if (n === 0 || haystack.length < n) return false;
  const lower = (b) => (b >= 0x41 && b <= 0x5a ? b + 0x20 : b);
  const want = Array.from(needle, (b) => lower(b));
  outer: for (let i = 0; i <= haystack.length - n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      if (lower(haystack[i + j]) !== want[j]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Scans bytes for forbidden patterns. Each returned element is `{ pattern, encoding }`; an empty array = clean.
 * Pattern values (including the user name) are hidden as `<machine-user>` in the output, the context found is not printed.
 * @param {Uint8Array} bytes
 * @param {{ extraNames?: string[] }} [o]
 */
export function scanFixtureBytes(bytes, o = {}) {
  const buf = Buffer.from(bytes);
  const hits = [];
  const extra = (o.extraNames ?? machineUserNames()).map((name) => ({
    label: '<machine-user>',
    text: name,
  }));
  const literals = [...FORBIDDEN_LITERALS.map((text) => ({ label: text, text })), ...extra];
  for (const { label, text } of literals) {
    if (includesAsciiCI(buf, Buffer.from(text, 'utf8')))
      hits.push({ pattern: label, encoding: 'utf-8' });
    if (includesAsciiCI(buf, utf16le(text))) hits.push({ pattern: label, encoding: 'utf-16le' });
  }
  // Drive-user pattern: the latin1 view carries ASCII to bytes one to one; for UTF-16LE the zero bytes are dropped.
  if (DRIVE_USER_RE.test(buf.toString('latin1')))
    hits.push({ pattern: 'X:\\Users', encoding: 'utf-8' });
  const asUtf16 = buf.toString('latin1').replaceAll('\u0000', '');
  if (DRIVE_USER_RE.test(asUtf16)) hits.push({ pattern: 'X:\\Users', encoding: 'utf-16le' });
  // Skip duplicates.
  const seen = new Set();
  return hits.filter((hit) => {
    const key = `${hit.pattern}|${hit.encoding}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Takes the raw db (and its sidecar files if present) into a temporary copy, scrubs it with the Rust example, scans it, writes to `out`. */
export function scrubFixture({ rawDb, outDb, repo = REPO }) {
  if (!fs.existsSync(rawDb)) throw new Error('raw database not found');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-scrub-'));
  try {
    const copy = path.join(work, 'booksmith.db');
    fs.copyFileSync(rawDb, copy);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(rawDb + suffix)) fs.copyFileSync(rawDb + suffix, copy + suffix);
    }
    const run = spawnSync(
      'cargo',
      [
        'run',
        '--quiet',
        '--offline',
        '-p',
        'booksmith-store',
        '--example',
        'scrub_fixture',
        '--',
        copy,
      ],
      { cwd: repo, encoding: 'utf8' },
    );
    if (run.status !== 0) {
      throw new Error(
        `scrub_fixture failed (exit ${run.status}): ${run.stderr.trim() || run.stdout.trim()}`,
      );
    }
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(copy + suffix)) {
        throw new Error(`scrub left a ${suffix} sidecar behind; refusing to publish`);
      }
    }
    const bytes = fs.readFileSync(copy);
    const hits = scanFixtureBytes(bytes);
    if (hits.length > 0) {
      throw new Error(
        `scrubbed database still matches forbidden patterns: ${hits
          .map((hit) => `${hit.pattern} (${hit.encoding})`)
          .join(', ')}; nothing was written`,
      );
    }
    fs.mkdirSync(path.dirname(outDb), { recursive: true });
    fs.writeFileSync(outDb, bytes);
    return { bytes: bytes.length, rustSummary: run.stdout.trim() };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function argValue(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rawDb = argValue(process.argv, 'in');
  const outDb = argValue(process.argv, 'out');
  if (!rawDb || !outDb) {
    console.error(
      'usage: node scripts/smoke/scrub-v1-fixture.mjs --in <raw booksmith.db> --out <fixture booksmith.db>',
    );
    process.exit(2);
  }
  try {
    const result = scrubFixture({ rawDb, outDb });
    console.log(`fixture written (${result.bytes} bytes). ${result.rustSummary}`);
  } catch (error) {
    console.error(`scrub-v1-fixture: ${error.message}`);
    process.exit(1);
  }
}
