// Unit tests for fetch-public.mjs. No network: a fake fetchImpl is injected instead of fetch.
// Run: node --test scripts/corpus/fetch-public.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isAllowedUrl, downloadVerified } from './fetch-public.mjs';

const BODY = Buffer.from('%PDF-1.4 sahte test icerigi\n');
const BODY_SHA = crypto.createHash('sha256').update(BODY).digest('hex');
const OK_URL = 'https://archive.org/download/test-item/test.pdf';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bs-fetch-test-'));
}

/** A fake fetch that returns the next response; records the called URLs. */
function fakeFetch(responses) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const next = responses.shift();
    if (!next) throw new Error(`beklenmeyen istek: ${url}`);
    return next();
  };
  fn.calls = calls;
  return fn;
}

const entry = (over = {}) => ({
  id: 'test-entry',
  kind: 'public',
  url: OK_URL,
  sha256: BODY_SHA,
  size_bytes: BODY.length,
  ...over,
});

test('isAllowedUrl: izinli ve izinsiz adresler', () => {
  const allowed = [
    'https://archive.org/download/x/x.pdf',
    'https://ia800123.us.archive.org/5/items/x/x.pdf',
    'https://objects.githubusercontent.com/github-production/abc',
    'https://raw.githubusercontent.com/mozilla/pdf.js/8e62d2475645a9a625b3e98964fc241d3f9c144f/test/pdfs/a.pdf',
    'https://github.com/mozilla/pdf.js/blob/master/LICENSE',
  ];
  const denied = [
    'http://archive.org/download/x/x.pdf', // https required
    'https://archive.org.evil.example/x.pdf', // domain lookalike
    'https://notarchive.org/x.pdf',
    'https://evil.example/x.pdf',
    'https://api.github.com/repos/mozilla/pdf.js',
    'https://raw.githubusercontent.com/someone/else/main/x.pdf', // only the pdf.js repository
    'https://github.com/someone/else',
    'https://user:pass@archive.org/x.pdf', // no userinfo
    'https://archive.org:8443/x.pdf', // no port
    'not a url',
  ];
  for (const u of allowed) assert.equal(isAllowedUrl(u), true, `izinli olmalı: ${u}`);
  for (const u of denied) assert.equal(isAllowedUrl(u), false, `reddedilmeli: ${u}`);
});

test('downloadVerified: sha256 ve boyut doğruysa hedefi yazar, .part kalmaz', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'ok.pdf');
    const fetchImpl = fakeFetch([() => new Response(BODY, { status: 200 })]);
    const got = await downloadVerified(entry(), target, { fetchImpl, log: () => {} });
    assert.equal(got.sha256, BODY_SHA);
    assert.deepEqual(fs.readFileSync(target), BODY);
    assert.equal(fs.existsSync(`${target}.part`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadVerified: sha256 uyuşmazsa .part silinir, hedef yazılmaz, fatal hata', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'bad-sha.pdf');
    const fetchImpl = fakeFetch([() => new Response(BODY, { status: 200 })]);
    await assert.rejects(
      downloadVerified(entry({ sha256: 'f'.repeat(64) }), target, { fetchImpl, log: () => {} }),
      (err) => err.fatal === true && /sha256 uyuşmuyor/.test(err.message),
    );
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(`${target}.part`), false);
    assert.equal(fetchImpl.calls.length, 1, 'sha uyuşmazlığı yeniden denenmemeli');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadVerified: boyut uyuşmazsa .part silinir ve fatal hata', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'bad-size.pdf');
    const fetchImpl = fakeFetch([() => new Response(BODY, { status: 200 })]);
    await assert.rejects(
      downloadVerified(entry({ size_bytes: BODY.length + 1 }), target, { fetchImpl, log: () => {} }),
      (err) => err.fatal === true && /boyut uyuşmuyor/.test(err.message),
    );
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(`${target}.part`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadVerified: izinli olmayan ana makineye yönlendirme reddedilir, dosya yazılmaz', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'redirect-evil.pdf');
    const fetchImpl = fakeFetch([
      () => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal.pdf' } }),
    ]);
    await assert.rejects(
      downloadVerified(entry(), target, { fetchImpl, log: () => {} }),
      (err) => err.fatal === true && /izinli olmayan/.test(err.message),
    );
    assert.deepEqual(fetchImpl.calls, [OK_URL], 'evil.example hiç istenmemeli');
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(`${target}.part`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadVerified: izinli alt alana yönlendirme takip edilir', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'redirect-ok.pdf');
    const mirror = 'https://ia800123.us.archive.org/5/items/test-item/test.pdf';
    const fetchImpl = fakeFetch([
      () => new Response(null, { status: 302, headers: { location: mirror } }),
      () => new Response(BODY, { status: 200 }),
    ]);
    await downloadVerified(entry(), target, { fetchImpl, log: () => {} });
    assert.deepEqual(fetchImpl.calls, [OK_URL, mirror]);
    assert.deepEqual(fs.readFileSync(target), BODY);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadVerified: http (https değil) başlangıç adresi hiç istek atmadan reddedilir', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'plain-http.pdf');
    const fetchImpl = fakeFetch([]);
    await assert.rejects(
      downloadVerified(entry({ url: 'http://archive.org/download/x/x.pdf' }), target, { fetchImpl, log: () => {} }),
      (err) => err.fatal === true,
    );
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(fs.existsSync(target), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadVerified: 4xx yeniden denenmez (fatal)', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'not-found.pdf');
    const fetchImpl = fakeFetch([() => new Response('nope', { status: 404 })]);
    await assert.rejects(
      downloadVerified(entry(), target, { fetchImpl, log: () => {} }),
      (err) => err.fatal === true && /HTTP 404/.test(err.message),
    );
    assert.equal(fetchImpl.calls.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadVerified: 5xx en fazla 3 deneme, artan bekleme (2 s, 4 s)', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'server-error.pdf');
    const fetchImpl = fakeFetch([
      () => new Response('x', { status: 503 }),
      () => new Response('x', { status: 503 }),
      () => new Response('x', { status: 503 }),
    ]);
    const waits = [];
    await assert.rejects(
      downloadVerified(entry(), target, {
        fetchImpl,
        log: () => {},
        sleepImpl: async (ms) => {
          waits.push(ms);
        },
      }),
      (err) => !err.fatal && /HTTP 503/.test(err.message),
    );
    assert.equal(fetchImpl.calls.length, 3);
    assert.deepEqual(waits, [2000, 4000]);
    assert.equal(fs.existsSync(target), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
