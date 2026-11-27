// Collector tests against real headless Chromium (veils, hit-testability, identity art folders).
import assert from 'node:assert/strict';
import test from 'node:test';

import { findHeadlessShell, launchHeadless } from '../lib/browser.mjs';
import { optionalImport } from '../lib/optional-dep.mjs';
import * as matrix from './matrix.mjs';

const pngjs = await optionalImport('pngjs');
const available =
  (await optionalImport('playwright-core')) !== null && findHeadlessShell() !== null;
let browser = null;

function brTest(title, fn) {
  test(title, async (t) => {
    if (!available) {
      if (process.env.BS_REQUIRE_DEPS === '1') throw new Error('headless Chromium unavailable');
      t.skip('playwright-core / headless Chromium unavailable');
      return;
    }
    browser ??= await launchHeadless({ scrollbars: 'hide' });
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    try {
      const page = await context.newPage();
      const collect = async (html) => {
        await page.setContent(
          `<!doctype html><html><head></head><body style="margin:0">${html}</body></html>`,
        );
        return page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
      };
      await fn(collect, page);
    } finally {
      await context.close();
    }
  });
}
test.after(async () => {
  if (browser !== null) await browser.close();
});

const rulesOf = (data, ctx = {}) =>
  matrix.classifyControls(data, { shot: null, dsf: 1, ...ctx }).rules;
const covered = (rules) =>
  rules['rect-overlap'].findings.filter((f) => f.signature === 'rect-overlap.covered');
const BUTTON =
  '<button style="position:absolute;left:10px;top:10px;width:40px;height:40px">A</button>';

brTest(
  'R3 veil: a backdrop-filter veil on an unpainted pointer-events:none layer covers the control',
  async (collect) => {
    const data = await collect(
      `${BUTTON}<div style="position:absolute;left:0;top:0;width:100px;height:100px;pointer-events:none;backdrop-filter:blur(4px)"></div>`,
    );
    assert.equal(covered(rulesOf(data)).length, 1);
  },
);

brTest(
  'R3 veil: an inset box-shadow veil on an unpainted pointer-events:none layer covers the control',
  async (collect) => {
    const data = await collect(
      `${BUTTON}<div style="position:absolute;left:0;top:0;width:100px;height:100px;pointer-events:none;box-shadow:inset 0 0 0 200px rgba(0,0,0,.5)"></div>`,
    );
    assert.equal(covered(rulesOf(data)).length, 1);
  },
);

brTest(
  'R3 veil: an empty transparent pointer-events:none layer (no filter, no shadow) is still looked through',
  async (collect) => {
    const data = await collect(
      `${BUTTON}<div style="position:absolute;left:0;top:0;width:100px;height:100px;pointer-events:none"></div>`,
    );
    assert.equal(covered(rulesOf(data)).length, 0);
  },
);

brTest(
  'R3 hit-testability: an opacity-0 item clipped out of its container is not hit-testable, so it is no invisible clickable control',
  async (collect) => {
    const data = await collect(`
    <div style="width:100px;height:20px;overflow:hidden"><div style="height:60px"></div>
      <button aria-label="Closed item" style="display:block;width:30px;height:30px;opacity:0"></button></div>
    <button aria-label="Ghost" style="position:absolute;left:200px;top:100px;width:30px;height:30px;opacity:0"></button>`);
    const closed = data.interactive.find((c) => c.ariaLabel === 'Closed item');
    const ghost = data.interactive.find((c) => c.ariaLabel === 'Ghost');
    assert.equal(closed.hitTestable, false);
    assert.equal(ghost.hitTestable, true);
    const shot = { width: 800, height: 600, data: new Uint8Array(800 * 600 * 4).fill(240) };
    const out = matrix
      .blankControl(data.interactive, shot, { dsf: 1 })
      .findings.filter((f) => f.signature === 'blank-control.invisible');
    assert.equal(out.length, 1);
  },
);

brTest(
  'R3 I2: a large picture under an identity art folder (/art/night|day) anywhere is scene-like; small chrome pieces are not',
  async (_collect, page) => {
    if (pngjs === null) return;
    const { PNG } = pngjs;
    const png = (w, h) => {
      const p = new PNG({ width: w, height: h });
      p.data.fill(200);
      return PNG.sync.write(p);
    };
    await page.route('http://bs.test/**', async (route) => {
      const url = route.request().url();
      if (url.endsWith('/')) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><body style="margin:0">
          <img src="/art/night/pictorial.png" style="width:200px;height:200px">
          <img src="/art/night/frame-tl.png" style="width:100px;height:100px">
          <img src="/elsewhere/pictorial.png" style="width:200px;height:200px"></body>`,
        });
      }
      if (url.includes('pictorial'))
        return route.fulfill({ contentType: 'image/png', body: png(200, 200) });
      return route.fulfill({ contentType: 'image/png', body: png(24, 24) });
    });
    await page.goto('http://bs.test/');
    await page.waitForLoadState('load');
    const data = await page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
    const byUrl = Object.fromEntries(
      data.arts.map((a) => [a.url.replace('http://bs.test', ''), a]),
    );
    assert.equal(byUrl['/art/night/pictorial.png'].sceneLike, true);
    assert.equal(byUrl['/art/night/frame-tl.png'].sceneLike, false);
    assert.equal(byUrl['/elsewhere/pictorial.png'].sceneLike, false);
  },
);
