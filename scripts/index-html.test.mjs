// index.html declares a tab icon and the file exists. Full Chromium/Edge (the design-browser CI job) requests
// the default `/favicon.ico`; without a declaration `vite preview` returns 404 and e2e counts a console error.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '..');

test('index.html rel=icon verir ve hedef public/ altında vardır', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const match = /<link\s+rel="icon"[^>]*href="\/([^"]+)"/.exec(html);
  assert.ok(match, 'index.html içinde <link rel="icon" href="/…"> yok');
  assert.ok(existsSync(join(ROOT, 'public', match[1])), `public/${match[1]} yok`);
});
