// Hit-testability must look THROUGH pointer-events:none layers — the centre stack is walked
// from the top, pe:none entries are skipped, and the first remaining entry decides. Real headless Chromium; skipped
// when playwright-core or the headless shell is missing (BS_REQUIRE_DEPS=1 makes that a failure).
import assert from 'node:assert/strict';
import test from 'node:test';

import { findHeadlessShell, launchHeadless } from '../lib/browser.mjs';
import { optionalImport } from '../lib/optional-dep.mjs';
import * as matrix from './matrix.mjs';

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
const invisible = (rules) =>
  rules['blank-control'].findings.filter((f) => f.signature === 'blank-control.invisible');
const ghostOf = (data) => data.interactive.find((c) => c.ariaLabel === 'Ghost');

brTest(
  'R4 N2: a full-screen pointer-events:none overlay above an opacity-0 control is looked through: hit-testable, reported invisible',
  async (collect) => {
    const data = await collect(`
    <button aria-label="Ghost" style="position:absolute;left:10px;top:10px;width:40px;height:40px;opacity:0"></button>
    <div style="position:absolute;left:0;top:0;width:100vw;height:100vh;pointer-events:none"></div>`);
    const ghost = ghostOf(data);
    assert.equal(ghost.hitTestable, true);
    // The pure-rule side must report it: the click really reaches the invisible button through the layer.
    assert.equal(invisible(rulesOf(data)).length, 1);
  },
);

brTest(
  'R4 N2: the same overlay with pointer-events:auto is a real interceptor: not hit-testable, so no invisible finding',
  async (collect) => {
    const data = await collect(`
    <button aria-label="Ghost" style="position:absolute;left:10px;top:10px;width:40px;height:40px;opacity:0"></button>
    <div style="position:absolute;left:0;top:0;width:100vw;height:100vh;pointer-events:auto;background:rgba(0,0,0,.2)"></div>`);
    assert.equal(ghostOf(data).hitTestable, false);
    assert.deepEqual(invisible(rulesOf(data)), []);
  },
);

brTest(
  'R4 N2: the app-shell .bs-layer (fixed inset:0, pointer-events:none, z above content) does not make the invisible-clickable check vacuous',
  async (collect) => {
    const data = await collect(`
    <div id="root">
      <main id="bs-main" style="position:relative;height:200px">
        <button aria-label="Ghost" style="position:absolute;left:10px;top:10px;width:40px;height:40px;opacity:0"></button>
      </main>
      <div class="bs-layer" id="bs-layer" style="position:fixed;inset:0;pointer-events:none;z-index:30"></div>
    </div>`);
    assert.equal(ghostOf(data).hitTestable, true);
    assert.equal(invisible(rulesOf(data)).length, 1);
  },
);

brTest(
  'R4 N2: a real popover child of .bs-layer (pointer-events:auto, the shell rule) still blocks the control underneath',
  async (collect) => {
    const data = await collect(`
    <div id="root">
      <main id="bs-main" style="position:relative;height:200px">
        <button aria-label="Ghost" style="position:absolute;left:10px;top:10px;width:40px;height:40px;opacity:0"></button>
      </main>
      <div class="bs-layer" id="bs-layer" style="position:fixed;inset:0;pointer-events:none;z-index:30">
        <div class="bs-pop" style="position:absolute;left:0;top:0;width:200px;height:200px;pointer-events:auto;background:#fff"></div>
      </div>
    </div>`);
    assert.equal(ghostOf(data).hitTestable, false);
    assert.deepEqual(invisible(rulesOf(data)), []);
  },
);
