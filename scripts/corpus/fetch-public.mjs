#!/usr/bin/env node
// Public-domain corpus downloader. Node built-in modules only; zero dependencies.
// Usage: node scripts/corpus/fetch-public.mjs [--only <id>]... [--manifest <path>]
// Default manifest: test-corpus/manifests/public.json. Target: test-corpus/public/ (outside git).
// Each entry: url (https, allowed host) -> streamed into a temporary .part file, sha256 and size are
// computed while streaming; on a mismatch the .part is deleted, the target is not written, and the script exits 1.
// Redirects are followed manually (redirect: 'manual'); every hop must pass the allowed-host list.
// A file that exists and has the right size + sha256 is not downloaded again. Sequential downloads, a pause between entries.
// Exit: 0 everything is in place and correct; 1 any error.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SCHEMA, VERSION, CORPUS_DIR, hashFile } from './lib/manifest.mjs';

const UA = 'BookSmith-corpus-fetch/0.1';
const MAX_ATTEMPTS = 3; // at most 3 requests including the first attempt
const MAX_REDIRECTS = 5;
const BACKOFF_BASE_MS = 2000; // increasing wait: 2 s, 4 s
const PAUSE_AFTER_DOWNLOAD_MS = 3000; // respect rate limits: a pause between downloads
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000; // upper limit for a single file (including 200+ MB streams)
const SHA256 = /^[0-9a-f]{64}$/;
const GITHUB_REPO_PREFIX = '/mozilla/pdf.js/'; // github hosts only for this repository path

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const publicRoot = path.join(rootDir, CORPUS_DIR, 'public');
const defaultManifest = path.join(rootDir, CORPUS_DIR, 'manifests', 'public.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (msg) => {
  const err = new Error(msg);
  err.fatal = true; // not retried
  return err;
};

/**
 * Network policy (pure function). https only; no userinfo/port;
 * archive.org and its subdomains; objects.githubusercontent.com; github.com and raw.githubusercontent.com
 * only under the /mozilla/pdf.js/ path.
 */
export function isAllowedUrl(input) {
  let u;
  try {
    u = new URL(input);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  if (u.username !== '' || u.password !== '' || u.port !== '') return false;
  const host = u.hostname.toLowerCase();
  if (host === 'archive.org' || host.endsWith('.archive.org')) return true;
  if (host === 'objects.githubusercontent.com') return true;
  if ((host === 'github.com' || host === 'raw.githubusercontent.com') && u.pathname.startsWith(GITHUB_REPO_PREFIX)) {
    return true;
  }
  return false;
}

/** Follows redirects manually; no request is made before each target passes isAllowedUrl. */
export async function fetchAllowed(startUrl, { fetchImpl = (...a) => fetch(...a), signal } = {}) {
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedUrl(url)) {
      throw fail(`izinli olmayan adres reddedildi: ${safeLabel(url)}`);
    }
    let res;
    try {
      res = await fetchImpl(url, {
        headers: { 'User-Agent': UA, Accept: 'application/pdf, */*;q=0.8' },
        redirect: 'manual',
        signal,
      });
    } catch (e) {
      throw new Error(`ağ hatası: ${e.cause?.code ?? e.message}`); // retryable
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) throw fail(`yönlendirme Location içermiyor (HTTP ${res.status})`);
      url = new URL(loc, url).href;
      continue;
    }
    return { res, url };
  }
  throw fail(`çok fazla yönlendirme (>${MAX_REDIRECTS})`);
}

/** Only the host appears in the error message (no path/query). */
function safeLabel(url) {
  try {
    return new URL(url).host || '(geçersiz)';
  } catch {
    return '(geçersiz)';
  }
}

/** A single attempt: downloads through the allowed chain, streams into the .part file, computes sha256 + size. */
async function streamOnce(url, part, fetchImpl) {
  const { res, url: finalUrl } = await fetchAllowed(url, {
    fetchImpl,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} (${safeLabel(finalUrl)})`);
    if (!(res.status === 429 || res.status >= 500)) err.fatal = true; // 4xx: retrying is pointless
    throw err;
  }
  if (!res.body) throw new Error('yanıt gövdesi yok');

  const hash = crypto.createHash('sha256');
  let bytes = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(part));
  } catch (e) {
    throw new Error(`akış kesildi: ${e.message}`); // retryable
  }
  return { size: bytes, sha256: hash.digest('hex') };
}

/**
 * Downloads and verifies the entry. On a size/sha256 mismatch or a disallowed redirect the .part is deleted,
 * the target is not written and a fatal error is thrown. On transient (network/5xx/429) errors at most MAX_ATTEMPTS attempts.
 */
export async function downloadVerified(entry, target, {
  fetchImpl = (...a) => fetch(...a),
  sleepImpl = sleep,
  log = (m) => console.error(m),
} = {}) {
  const part = `${target}.part`;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const got = await streamOnce(entry.url, part, fetchImpl);
      if (got.size !== entry.size_bytes) {
        throw fail(`boyut uyuşmuyor: manifest ${entry.size_bytes}, indirilen ${got.size}`);
      }
      if (got.sha256 !== entry.sha256) {
        throw fail(`sha256 uyuşmuyor: manifest ${entry.sha256}, indirilen ${got.sha256}`);
      }
      fs.renameSync(part, target);
      return got;
    } catch (err) {
      fs.rmSync(part, { force: true });
      if (err.fatal || attempt === MAX_ATTEMPTS) throw err;
      const wait = BACKOFF_BASE_MS * 2 ** (attempt - 1);
      log(`RETRY ${entry.id}: deneme ${attempt}/${MAX_ATTEMPTS} başarısız (${err.message}); ${wait / 1000} s sonra yeniden`);
      await sleepImpl(wait);
    }
  }
  throw new Error('beklenmeyen çıkış'); // unreachable
}

/** Whether the target path is under test-corpus/public. */
function checkTarget(target) {
  const rel = path.relative(publicRoot, target);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw fail(`hedef test-corpus/public dışında: ${target}`);
  }
}

/** State of the existing target: 'none' | 'file'; a symlink or directory is an error. */
function targetState(target) {
  let st;
  try {
    st = fs.lstatSync(target);
  } catch {
    return 'none';
  }
  if (st.isSymbolicLink()) throw fail(`hedef sembolik bağ, reddedildi: ${target}`);
  if (!st.isFile()) throw fail(`hedef düzenli dosya değil: ${target}`);
  return 'file';
}

/** Checks the fields of a manifest entry that are needed for download. */
function checkEntry(entry) {
  const id = entry.id ?? '-';
  if (entry.kind !== 'public') throw fail(`kind "public" olmalı (${id})`);
  if (typeof entry.url !== 'string' || !isAllowedUrl(entry.url)) throw fail(`url izinli değil (${id})`);
  if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) throw fail(`sha256 geçersiz (${id})`);
  if (!Number.isInteger(entry.size_bytes) || entry.size_bytes < 0) throw fail(`size_bytes geçersiz (${id})`);
  if (typeof entry.path !== 'string' || entry.path === '') throw fail(`path eksik (${id})`);
}

function parseArgs(argv) {
  const opts = { only: [], manifest: defaultManifest };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--only' && i + 1 < argv.length) opts.only.push(argv[++i]);
    else if (a.startsWith('--only=')) opts.only.push(a.slice('--only='.length));
    else if (a === '--manifest' && i + 1 < argv.length) opts.manifest = path.resolve(argv[++i]);
    else throw new Error(`bilinmeyen argüman: ${a} (kullanım: [--only <id>]... [--manifest <yol>])`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.manifest)) throw new Error(`manifest yok: ${opts.manifest}`);
  const doc = JSON.parse(fs.readFileSync(opts.manifest, 'utf8'));
  if (doc?.schema !== SCHEMA || doc.version !== VERSION || !Array.isArray(doc.entries)) {
    throw new Error(`manifest şeması geçersiz (beklenen schema "${SCHEMA}", version ${VERSION})`);
  }

  let entries = doc.entries;
  if (opts.only.length > 0) {
    const known = new Set(entries.map((e) => e.id));
    const missing = opts.only.filter((id) => !known.has(id));
    if (missing.length > 0) throw new Error(`manifestte yok: ${missing.join(', ')}`);
    entries = entries.filter((e) => opts.only.includes(e.id));
  }

  let failures = 0;
  let downloaded = 0;
  for (const entry of entries) {
    const id = entry.id ?? '-';
    try {
      checkEntry(entry);
      const target = path.resolve(rootDir, entry.path);
      checkTarget(target);

      if (targetState(target) === 'file') {
        const st = fs.statSync(target);
        if (st.size === entry.size_bytes && (await hashFile(target)) === entry.sha256) {
          console.log(`SKIP ${id}: zaten var, boyut ve sha256 doğru; indirilmedi`);
          continue;
        }
        console.error(`WARN ${id}: mevcut dosya boyut/sha256 uyuşmuyor; siliniyor ve yeniden indiriliyor`);
        fs.rmSync(target, { force: true });
      }

      fs.mkdirSync(path.dirname(target), { recursive: true });
      console.log(`GET  ${id}: ${entry.url}`);
      const got = await downloadVerified(entry, target);
      downloaded++;
      console.log(`OK   ${id}: ${got.size} bayt, sha256 ${got.sha256.slice(0, 12)}…`);
      await sleep(PAUSE_AFTER_DOWNLOAD_MS);
    } catch (err) {
      failures++;
      console.error(`ERROR ${id}: ${err.message}`);
    }
  }

  if (failures > 0) {
    console.error(`FAIL ${failures} kayıt başarısız (indirilen: ${downloaded})`);
    process.exitCode = 1;
  } else {
    console.log(`DONE ${entries.length} kayıt tamam (indirilen: ${downloaded})`);
  }
}

// main runs only when run directly; no side effects when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`ERROR cli:-: ${err.message}`);
    process.exitCode = 1;
  });
}
