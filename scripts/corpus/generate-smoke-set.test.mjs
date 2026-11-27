// Unit tests for generate-smoke-set.mjs: unique bytes/titles, /Rotate 90, determinism.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';

import { generateSmokeSet, smokeFileName, smokeTitle } from './generate-smoke-set.mjs';

test('adlandırma iki hanelidir', () => {
  assert.equal(smokeFileName(7), 'smoke-07.pdf');
  assert.equal(smokeTitle(25), 'Smoke Book 25');
});

test('küme: dosyalar benzersiz, başlıklar benzersiz, döndürülmüş dosya /Rotate 90', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-smoke-set-'));
  try {
    const a = await generateSmokeSet({ outDir: dir, count: 2 });
    assert.equal(a.files.length, 2);
    assert.equal(new Set(a.sha256).size, 2);
    const titles = [];
    for (const file of a.files) {
      const doc = await PDFDocument.load(fs.readFileSync(file));
      titles.push(doc.getTitle());
      assert.equal(doc.getPageCount(), 10);
    }
    assert.deepEqual(titles, ['Smoke Book 01', 'Smoke Book 02']);
    const rotated = await PDFDocument.load(fs.readFileSync(a.rotated));
    assert.equal(rotated.getPageCount(), 10);
    assert.ok(rotated.getPages().every((page) => page.getRotation().angle === 90));
    // The same seed gives the same bytes.
    const b = await generateSmokeSet({ outDir: path.join(dir, 'again'), count: 1 });
    assert.deepEqual(b.sha256, a.sha256.slice(0, 1));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
