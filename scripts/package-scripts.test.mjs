// package.json script contract. Dependency-free: Node built-ins only.
//
// `verify` is the product gate and does not change; `verify:all` combines it with the script tests and the Rust gate
// (not run for the foundation slice: no product/Rust diff, disk is tight; used from then on).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const S = PKG.scripts;

test('verify is unchanged: the product gate (lint, format, art sync, typecheck, vitest, build)', () => {
  assert.equal(
    S.verify,
    'pnpm lint && pnpm format:check && pnpm sync:art:check && pnpm typecheck && pnpm test && pnpm build',
  );
});

test('test:scripts runs every script test with the node runner', () => {
  assert.equal(S['test:scripts'], 'node --test "scripts/**/*.test.mjs"');
});

test('verify:rust is the project Rust gate: fmt check, clippy -D warnings, workspace tests', () => {
  assert.equal(
    S['verify:rust'],
    'cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace',
  );
});

test('verify:all chains verify, test:scripts and verify:rust, in that order', () => {
  const all = S['verify:all'];
  assert.ok(all, 'verify:all missing');
  const parts = all.split('&&').map((p) => p.trim());
  assert.deepEqual(parts, ['pnpm verify', 'pnpm test:scripts', 'pnpm verify:rust']);
});

test('check:product and matrix:real exist and point at their scripts', () => {
  assert.equal(S['check:product'], 'node scripts/check-product-tokens.mjs');
  assert.equal(S['matrix:real'], 'node scripts/real-matrix.mjs');
  assert.equal(S['matrix:real:u'], 'node scripts/real-matrix.mjs --phase U');
});

test('verify does not silently grow: it must not call the script tests or the Rust gate', () => {
  assert.doesNotMatch(S.verify, /test:scripts|verify:rust|verify:all|cargo/);
});
