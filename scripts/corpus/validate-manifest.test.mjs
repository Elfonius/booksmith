import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as lib from './lib/manifest.mjs';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-corpus-'));
  fs.mkdirSync(path.join(root, 'test-corpus', 'manifests'), { recursive: true });
  return root;
}

function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

function synthetic(root, id, content, extra = {}) {
  const rel = `test-corpus/${id}.pdf`;
  if (content !== null) writeFile(root, rel, content);
  const buf = Buffer.from(content ?? 'x');
  return {
    id,
    kind: 'synthetic',
    format: 'pdf',
    path: rel,
    size_bytes: buf.length,
    sha256: sha(buf),
    license: 'CC0-1.0',
    generator: 'generate-pdf.mjs',
    seed: 1,
    ...extra,
  };
}

function publicEntry(root, id, content, extra = {}) {
  const rel = `test-corpus/${id}.pdf`;
  writeFile(root, rel, content);
  const buf = Buffer.from(content);
  return {
    id,
    kind: 'public',
    format: 'pdf',
    path: rel,
    size_bytes: buf.length,
    sha256: sha(buf),
    license: 'Public Domain',
    url: 'https://example.org/a.pdf',
    retrieved_at: '2026-10-27',
    license_evidence: 'https://example.org/license',
    ...extra,
  };
}

function writeManifest(root, name, entries) {
  const p = path.join(root, 'test-corpus', 'manifests', name);
  fs.writeFileSync(p, JSON.stringify({ schema: 'booksmith.corpus', version: 1, entries }));
  return p;
}

async function run(root, manifests, opts = { allowMissing: false }) {
  return lib.validateManifest(root, manifests, opts);
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

const hasError = (res, frag) => res.errors.some((e) => e.includes(frag));

test('temiz manifest geçer', async () => {
  const root = makeRoot();
  try {
    const m = writeManifest(root, 'a.json', [synthetic(root, 'doc-one', 'hello')]);
    const res = await run(root, [m]);
    assert.equal(res.ok, true);
    assert.equal(res.errors.length, 0);
  } finally {
    cleanup(root);
  }
});

test('eksik dosya hata verir', async () => {
  const root = makeRoot();
  try {
    const e = synthetic(root, 'doc-one', 'hello');
    fs.rmSync(path.join(root, e.path));
    const m = writeManifest(root, 'a.json', [e]);
    const res = await run(root, [m]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'missing file'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('regenerable kayıtta dosya yokluğu geçer', async () => {
  const root = makeRoot();
  try {
    const e = synthetic(root, 'doc-big', 'hello', { regenerable: true });
    fs.rmSync(path.join(root, e.path));
    const m = writeManifest(root, 'a.json', [e]);
    const res = await run(root, [m]);
    assert.equal(res.ok, true, res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('sha256 uyuşmazlığı hata verir', async () => {
  const root = makeRoot();
  try {
    const e = synthetic(root, 'doc-one', 'hello', { sha256: sha(Buffer.from('other')) });
    const m = writeManifest(root, 'a.json', [e]);
    const res = await run(root, [m]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'checksum mismatch'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('parçalar arası tekrar eden id hata verir', async () => {
  const root = makeRoot();
  try {
    const a = synthetic(root, 'same-id', 'aaa');
    const b = publicEntry(root, 'same-id-file', 'bbb', { id: 'same-id' });
    const m1 = writeManifest(root, 'a.json', [a]);
    const m2 = writeManifest(root, 'b.json', [b]);
    const res = await run(root, [m1, m2]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'duplicate id'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('aynı sha256 duplicate_of olmadan hata verir', async () => {
  const root = makeRoot();
  try {
    const a = synthetic(root, 'doc-a', 'same');
    const b = synthetic(root, 'doc-b', 'same');
    const m = writeManifest(root, 'a.json', [a, b]);
    const res = await run(root, [m]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'duplicate content'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('duplicate_of ile kasıtlı kopya geçer', async () => {
  const root = makeRoot();
  try {
    const a = synthetic(root, 'doc-a', 'same');
    const b = synthetic(root, 'doc-b', 'same', { duplicate_of: 'doc-a' });
    const m = writeManifest(root, 'a.json', [a, b]);
    const res = await run(root, [m]);
    assert.equal(res.ok, true, res.errors.join('\n'));

    // if the target's sha256 differs
    const c = synthetic(root, 'doc-c', 'different', { duplicate_of: 'doc-a' });
    const m2 = writeManifest(root, 'c.json', [a, c]);
    const res2 = await run(root, [m2]);
    assert.equal(res2.ok, false);
    assert.ok(hasError(res2, 'duplicate_of mismatch'), res2.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('bilinmeyen lisans hata verir', async () => {
  const root = makeRoot();
  try {
    const e = synthetic(root, 'doc-one', 'hello', { license: 'GPL-3.0' });
    const m = writeManifest(root, 'a.json', [e]);
    const res = await run(root, [m]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'license not allowed'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('public kaydında url yoksa hata verir', async () => {
  const root = makeRoot();
  try {
    const e = publicEntry(root, 'pub-one', 'hello');
    delete e.url;
    const m = writeManifest(root, 'a.json', [e]);
    const res = await run(root, [m]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'missing url'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('yol korpus dışına çıkarsa hata verir', async () => {
  const root = makeRoot();
  try {
    writeFile(root, 'outside.pdf', 'hello');
    const e = synthetic(root, 'doc-one', 'hello', { path: 'test-corpus/../outside.pdf' });
    const m = writeManifest(root, 'a.json', [e]);
    const res = await run(root, [m]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'path escapes corpus root'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('hiç manifest yoksa 0 kayıt geçerlidir', async () => {
  const root = makeRoot();
  try {
    const res = await run(root, []);
    assert.equal(res.ok, true);
  } finally {
    cleanup(root);
  }
});

// ---- Hardening: real path / junction, duplicate_of, edge cases ----

function junction(target, linkPath) {
  fs.symlinkSync(target, linkPath, 'junction');
}

function unlinkJunction(linkPath) {
  try {
    fs.rmdirSync(linkPath);
  } catch {
    /* fine if it does not exist */
  }
}

test("ara dizin junction'ı repo dışına çıkamaz", async () => {
  const root = makeRoot();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-outside-'));
  const link = path.join(root, 'test-corpus', 'link');
  try {
    fs.writeFileSync(path.join(outside, 'x.pdf'), 'secret');
    junction(outside, link);
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'junction oluşturulamadı');
    const buf = Buffer.from('secret');
    const e = synthetic(root, 'doc-one', null, {
      path: 'test-corpus/link/x.pdf',
      size_bytes: buf.length,
      sha256: sha(buf),
    });
    const m = writeManifest(root, 'a.json', [e]);
    const res = await run(root, [m]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'path is a symlink') || hasError(res, 'path escapes corpus root'), res.errors.join('\n'));
  } finally {
    unlinkJunction(link);
    cleanup(root);
    cleanup(outside);
  }
});

test('test-corpus kökünün kendisi junction ise reddedilir', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-corpus-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-outside-'));
  const link = path.join(root, 'test-corpus');
  try {
    fs.writeFileSync(path.join(outside, 'x.pdf'), 'secret');
    junction(outside, link);
    const buf = Buffer.from('secret');
    const e = {
      id: 'doc-one', kind: 'synthetic', format: 'pdf', path: 'test-corpus/x.pdf',
      size_bytes: buf.length, sha256: sha(buf), license: 'CC0-1.0', generator: 'g', seed: 1,
    };
    const mp = path.join(root, 'm.json');
    fs.writeFileSync(mp, JSON.stringify({ schema: 'booksmith.corpus', version: 1, entries: [e] }));
    const res = await run(root, [mp]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'path is a symlink') || hasError(res, 'path escapes corpus root'), res.errors.join('\n'));
  } finally {
    unlinkJunction(link);
    cleanup(root);
    cleanup(outside);
  }
});

test('duplicate_of kendisini gösteremez', async () => {
  const root = makeRoot();
  try {
    const a = synthetic(root, 'doc-a', 'same', { duplicate_of: 'doc-a' });
    const res = await run(root, [writeManifest(root, 'a.json', [a])]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'duplicate_of cannot reference itself'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('duplicate_of zinciri/döngüsü reddedilir', async () => {
  const root = makeRoot();
  try {
    const a = synthetic(root, 'doc-a', 'same', { duplicate_of: 'doc-b' });
    const b = synthetic(root, 'doc-b', 'same', { duplicate_of: 'doc-a' });
    const res = await run(root, [writeManifest(root, 'a.json', [a, b])]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'duplicate_of target must be a primary entry'), res.errors.join('\n'));
    const a2 = synthetic(root, 'doc-a', 'same');
    const b2 = synthetic(root, 'doc-b', 'same', { duplicate_of: 'doc-a' });
    const c2 = synthetic(root, 'doc-c', 'same', { duplicate_of: 'doc-b' });
    const res2 = await run(root, [writeManifest(root, 'c.json', [a2, b2, c2])]);
    assert.equal(res2.ok, false);
    assert.ok(hasError(res2, 'duplicate_of target must be a primary entry'), res2.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('duplicate_of bilinmeyen hedefi reddedilir', async () => {
  const root = makeRoot();
  try {
    const a = synthetic(root, 'doc-a', 'same', { duplicate_of: 'nope' });
    const res = await run(root, [writeManifest(root, 'a.json', [a])]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'duplicate_of target not found'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('meşru ..pdf ve ..klasör adları reddedilmez', async () => {
  const root = makeRoot();
  try {
    const a = synthetic(root, 'doc-a', 'aaa', { path: 'test-corpus/..pdf' });
    writeFile(root, 'test-corpus/..pdf', 'aaa');
    const b = synthetic(root, 'doc-b', 'bbb', { path: 'test-corpus/..klasör/a.pdf' });
    writeFile(root, 'test-corpus/..klasör/a.pdf', 'bbb');
    const res = await run(root, [writeManifest(root, 'a.json', [a, b])]);
    assert.equal(res.ok, true, res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('mutlak yol ve korpus kökünün kendisi reddedilir', async () => {
  const root = makeRoot();
  try {
    writeFile(root, 'outside.pdf', 'hello');
    const abs = synthetic(root, 'doc-a', 'hello', { path: path.join(root, 'outside.pdf') });
    const res = await run(root, [writeManifest(root, 'a.json', [abs])]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'path escapes corpus root'), res.errors.join('\n'));
    const same = synthetic(root, 'doc-b', 'hello', { path: 'test-corpus' });
    const res2 = await run(root, [writeManifest(root, 'b.json', [same])]);
    assert.equal(res2.ok, false);
  } finally {
    cleanup(root);
  }
});

test('seed boş string olamaz; sayı ve boş olmayan string geçer', async () => {
  const root = makeRoot();
  try {
    const bad = synthetic(root, 'doc-a', 'aaa', { seed: '' });
    const res = await run(root, [writeManifest(root, 'a.json', [bad])]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'missing seed'), res.errors.join('\n'));
    const okNum = synthetic(root, 'doc-b', 'bbb', { seed: 0 });
    const okStr = synthetic(root, 'doc-c', 'ccc', { seed: 'abc' });
    const res2 = await run(root, [writeManifest(root, 'b.json', [okNum, okStr])]);
    assert.equal(res2.ok, true, res2.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('public url yalnız https olabilir', async () => {
  const root = makeRoot();
  try {
    const e = publicEntry(root, 'pub-one', 'hello', { url: 'http://example.org/a.pdf' });
    const res = await run(root, [writeManifest(root, 'a.json', [e])]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'url must be https'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('uzantı büyük/küçük harfe duyarsız; format küçük harf kanonik', async () => {
  const root = makeRoot();
  try {
    const up = synthetic(root, 'doc-a', 'aaa', { path: 'test-corpus/doc-a.PDF' });
    writeFile(root, 'test-corpus/doc-a.PDF', 'aaa');
    const res = await run(root, [writeManifest(root, 'a.json', [up])]);
    assert.equal(res.ok, true, res.errors.join('\n'));
    const badFmt = synthetic(root, 'doc-b', 'bbb', { format: 'PDF' });
    const res2 = await run(root, [writeManifest(root, 'b.json', [badFmt])]);
    assert.equal(res2.ok, false);
    assert.ok(hasError(res2, 'unknown format'), res2.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('size uyumsuzluğu hata verir', async () => {
  const root = makeRoot();
  try {
    const e = synthetic(root, 'doc-a', 'hello', { size_bytes: 999 });
    const res = await run(root, [writeManifest(root, 'a.json', [e])]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'size mismatch'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('kebab-case olmayan id hata verir', async () => {
  const root = makeRoot();
  try {
    for (const bad of ['Doc_One', 'doc--one', '-doc', 'doc one']) {
      const e = synthetic(root, 'doc-ok', 'hello', { id: bad });
      const res = await run(root, [writeManifest(root, 'a.json', [e])]);
      assert.equal(res.ok, false, bad);
      assert.ok(hasError(res, 'id must be kebab-case'), `${bad}: ${res.errors.join('\n')}`);
    }
  } finally {
    cleanup(root);
  }
});

test('format/uzantı uyumsuzluğu hata verir', async () => {
  const root = makeRoot();
  try {
    const e = synthetic(root, 'doc-a', 'hello', { format: 'epub' });
    const res = await run(root, [writeManifest(root, 'a.json', [e])]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'extension does not match format'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('synthetic kayıtta generator ve seed eksikliği hata verir', async () => {
  const root = makeRoot();
  try {
    const noGen = synthetic(root, 'doc-a', 'aaa');
    delete noGen.generator;
    const res = await run(root, [writeManifest(root, 'a.json', [noGen])]);
    assert.ok(hasError(res, 'missing generator'), res.errors.join('\n'));
    const noSeed = synthetic(root, 'doc-b', 'bbb');
    delete noSeed.seed;
    const res2 = await run(root, [writeManifest(root, 'b.json', [noSeed])]);
    assert.ok(hasError(res2, 'missing seed'), res2.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('public kayıtta retrieved_at ve license_evidence eksikliği hata verir', async () => {
  const root = makeRoot();
  try {
    const a = publicEntry(root, 'pub-a', 'aaa');
    delete a.retrieved_at;
    const res = await run(root, [writeManifest(root, 'a.json', [a])]);
    assert.ok(hasError(res, 'missing retrieved_at'), res.errors.join('\n'));
    const b = publicEntry(root, 'pub-b', 'bbb');
    delete b.license_evidence;
    const res2 = await run(root, [writeManifest(root, 'b.json', [b])]);
    assert.ok(hasError(res2, 'missing license_evidence'), res2.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('manifest olarak dizin verilirse anlaşılır hata', async () => {
  const root = makeRoot();
  try {
    const res = await run(root, [path.join(root, 'test-corpus', 'manifests')]);
    assert.equal(res.ok, false);
    assert.ok(hasError(res, 'manifest path is a directory'), res.errors.join('\n'));
  } finally {
    cleanup(root);
  }
});

// ---- CLI: the scripts are copied into a temporary root, the repo root is not touched ----

function makeCliRoot() {
  const root = makeRoot();
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dest = path.join(root, 'scripts', 'corpus');
  fs.mkdirSync(path.join(dest, 'lib'), { recursive: true });
  fs.copyFileSync(path.join(here, 'validate-manifest.mjs'), path.join(dest, 'validate-manifest.mjs'));
  fs.copyFileSync(path.join(here, 'lib', 'manifest.mjs'), path.join(dest, 'lib', 'manifest.mjs'));
  return { root, cli: path.join(dest, 'validate-manifest.mjs') };
}

function cli(cliPath, args = []) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
}

test('CLI: manifest yoksa exit 0; temiz manifest exit 0', () => {
  const { root, cli: c } = makeCliRoot();
  try {
    assert.equal(cli(c).status, 0);
    writeManifest(root, 'a.json', [synthetic(root, 'doc-a', 'hello')]);
    assert.equal(cli(c).status, 0);
  } finally {
    cleanup(root);
  }
});

test('CLI: eksik dosyada exit 1, --allow-missing ile exit 0', () => {
  const { root, cli: c } = makeCliRoot();
  try {
    const e = synthetic(root, 'doc-a', 'hello');
    fs.rmSync(path.join(root, e.path));
    writeManifest(root, 'a.json', [e]);
    const r = cli(c);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^ERROR a\.json:doc-a: missing file/m);
    assert.equal(cli(c, ['--allow-missing']).status, 0);
  } finally {
    cleanup(root);
  }
});

test('CLI: bozuk JSON exit 1', () => {
  const { root, cli: c } = makeCliRoot();
  try {
    fs.writeFileSync(path.join(root, 'test-corpus', 'manifests', 'bad.json'), '{ not json');
    const r = cli(c);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cannot read manifest/);
  } finally {
    cleanup(root);
  }
});

test('CLI: bilinmeyen bayrak exit 1', () => {
  const { root, cli: c } = makeCliRoot();
  try {
    const r = cli(c, ['--nope']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unknown argument/);
  } finally {
    cleanup(root);
  }
});

test('CLI: --manifest ile dizin verilirse anlaşılır hata, exit 1', () => {
  const { root, cli: c } = makeCliRoot();
  try {
    const r = cli(c, ['--manifest', path.join(root, 'test-corpus', 'manifests')]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /manifest path is a directory/);
  } finally {
    cleanup(root);
  }
});
