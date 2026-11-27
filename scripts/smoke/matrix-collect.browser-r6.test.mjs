// `page-theme` also sees the canvas in continuous scroll mode (`.bs-rd-continuous-page-host`) and clips the canvas to the
// VISIBLE part of the scroll container; the color-drop button (`.bs-rd-hl-drop`) counts as a raster sprite for `icon-size`
// (Smithy) or is measured (Minimal flat dot). Real headless Chromium; skipped if unavailable (an error with BS_REQUIRE_DEPS=1).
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
      await fn(async (html) => {
        await page.setContent(`<!doctype html><html><body style="margin:0">${html}</body></html>`);
        return page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
      });
    } finally {
      await context.close();
    }
  });
}
test.after(async () => {
  if (browser !== null) await browser.close();
});

brTest(
  'page-theme: a canvas in the continuous page host is collected and clipped to the scroll container',
  async (collect) => {
    const data = await collect(`
      <div id="view" style="position:absolute;left:100px;top:50px;width:300px;height:200px;overflow:auto">
        <div class="bs-rd-continuous-page-host" style="width:280px;height:900px">
          <div class="bs-page"><canvas class="bs-page-canvas" width="280" height="900"
            style="display:block;width:280px;height:900px"></canvas></div>
        </div>
      </div>`);
    assert.equal(data.pages.length, 1);
    const rect = data.pages[0].rect;
    assert.ok(rect.h <= 200, `page rect must be clipped to the 200 px container, got ${rect.h}`);
    assert.equal(Math.round(rect.y), 50);
  },
);

brTest('page-theme: a canvas in the single-page host is still collected', async (collect) => {
  const data = await collect(`
    <div class="bs-rd-page-host" style="position:absolute;left:10px;top:10px;width:300px;height:300px">
      <canvas width="200" height="200" style="display:block;width:200px;height:200px"></canvas>
    </div>`);
  assert.equal(data.pages.length, 1);
});

brTest(
  'icon-size: the colour-drop button counts as a raster sprite when drawn with a background image',
  async (collect) => {
    const data = await collect(`
      <div role="toolbar">
        <button class="bs-rd-hl" aria-label="Highlight" style="width:28px;height:32px">
          <i class="bs-rd-hl-drop" style="display:block;width:16px;height:16px;background-image:linear-gradient(red,red)"></i>
        </button>
        <button class="bs-rd-hl" aria-label="Highlight 2" style="width:28px;height:32px">
          <i class="bs-rd-hl-drop" style="display:block;width:16px;height:16px;background:#c00;border-radius:50%"></i>
        </button>
      </div>`);
    const kinds = data.interactive
      .filter((control) => control.selector.startsWith('button'))
      .map((control) => control.iconKind);
    assert.deepEqual(kinds, ['raster-sprite', undefined]);
  },
);
