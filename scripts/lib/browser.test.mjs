// Browser resolver tests. This file and the modules it uses do not statically import the npm package
// (the CI `docs` job runs without a root pnpm install; see the "dependency-free" rule).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLaunchOptions, findHeadlessShell, parseRevisions } from './browser.mjs';

test('parseRevisions keeps only headless-shell dirs, newest first', () => {
  assert.deepEqual(
    parseRevisions([
      'chromium-1248',
      'chromium_headless_shell-1243',
      'chromium_headless_shell-1248',
      'ffmpeg-1013',
    ]),
    [1248, 1243],
  );
});

// Mimics the real ms-playwright tree: <root>/ms-playwright/chromium_headless_shell-<r>/chrome-headless-shell-win64/chrome-headless-shell.exe
const tree = (revs) => {
  const root = mkdtempSync(join(tmpdir(), 'bs-pw-'));
  for (const r of revs) {
    const d = join(
      root,
      'ms-playwright',
      `chromium_headless_shell-${r}`,
      'chrome-headless-shell-win64',
    );
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'chrome-headless-shell.exe'), '');
  }
  return root;
};

test('findHeadlessShell picks the newest installed revision and survives a revision change', () => {
  assert.match(
    findHeadlessShell({ env: { LOCALAPPDATA: tree([1243]) } }),
    /chromium_headless_shell-1243/,
  );
  assert.match(
    findHeadlessShell({ env: { LOCALAPPDATA: tree([1243, 1248]) } }),
    /chromium_headless_shell-1248/,
  );
  assert.equal(
    findHeadlessShell({ env: { LOCALAPPDATA: mkdtempSync(join(tmpdir(), 'bs-empty-')) } }),
    null,
  );
});

test('BS_CHROME wins when the file exists and is ignored when it does not', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'bs-chrome-')), 'chrome.exe');
  writeFileSync(f, '');
  assert.equal(findHeadlessShell({ env: { BS_CHROME: f, LOCALAPPDATA: tree([1248]) } }), f);
  assert.match(
    findHeadlessShell({ env: { BS_CHROME: f + '.missing', LOCALAPPDATA: tree([1248]) } }),
    /1248/,
  );
});

test('buildLaunchOptions keeps both scrollbar behaviours and falls back to the msedge channel only under CI', () => {
  assert.deepEqual(buildLaunchOptions({ exe: 'x', env: {} }).ignoreDefaultArgs, [
    '--hide-scrollbars',
  ]);
  assert.equal(
    buildLaunchOptions({ exe: 'x', env: {}, scrollbars: 'hide' }).ignoreDefaultArgs,
    undefined,
  );
  assert.equal(buildLaunchOptions({ exe: null, env: { CI: 'true' } }).channel, 'msedge');
  assert.throws(() => buildLaunchOptions({ exe: null, env: {} }), {
    name: 'Error',
    message:
      /^Headless Chromium bulunamadı\. Bir kez kurun: `pnpm exec playwright-core install chromium-headless-shell`/,
  });
});

test('buildLaunchOptions defaults: scrollbars shown (hide-scrollbars removed) and exe passed through', () => {
  assert.deepEqual(buildLaunchOptions({ exe: 'C:/x/chrome-headless-shell.exe', env: {} }), {
    executablePath: 'C:/x/chrome-headless-shell.exe',
    ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  assert.deepEqual(buildLaunchOptions({ exe: 'x', env: {}, scrollbars: 'hide' }), {
    executablePath: 'x',
  });
  assert.throws(() => buildLaunchOptions({ exe: 'x', env: {}, scrollbars: 'auto' }), TypeError);
});

test('no North Star tool hardcodes a Chromium revision or the TEMP playwright path', () => {
  const dir = new URL('../../docs/design/north-star/tools/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(src, /chromium_headless_shell-\d/, f);
    assert.doesNotMatch(src, /booksmith-explore-b/, f);
  }
});
