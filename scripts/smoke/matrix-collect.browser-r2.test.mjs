// In-page collector tests against real headless Chromium. Skipped when unavailable
// (BS_REQUIRE_DEPS=1 makes that a failure).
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
      const collect = async (html, head = '') => {
        await page.setContent(
          `<!doctype html><html><head>${head}</head><body style="margin:0">${html}</body></html>`,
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
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbOAQBX0xGfAAAAABJRU5ErkJggg==';
const covered = (rules) =>
  rules['rect-overlap'].findings.filter((f) => f.signature === 'rect-overlap.covered');

brTest(
  'R2 C1: two collections leave the page exactly as it was (no forced pointer-events sheet left behind)',
  async (collect, page) => {
    await collect(`<button id="p" style="pointer-events:none;width:30px;height:30px">p</button>`);
    const state = () =>
      page.evaluate(() => ({
        sheets: document.adoptedStyleSheets.length,
        pe: getComputedStyle(document.getElementById('p')).pointerEvents,
      }));
    assert.deepEqual(await state(), { sheets: 0, pe: 'none' });
    await page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
    assert.deepEqual(await state(), { sheets: 0, pe: 'none' });
  },
);

brTest('R2 C1: sheets the page already had are kept exactly', async (collect, page) => {
  await collect(`<button style="width:30px;height:30px">b</button>`);
  await page.evaluate(() => {
    const own = new CSSStyleSheet();
    own.replaceSync('button{color:red}');
    document.adoptedStyleSheets = [own];
  });
  await page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
  assert.equal(await page.evaluate(() => document.adoptedStyleSheets.length), 1);
});

brTest(
  'R2 I5: a pseudo-element veil (::before) on an unpainted pointer-events:none wrapper covers the control',
  async (collect) => {
    const data = await collect(
      `<style>.veil{position:absolute;left:0;top:0;width:100px;height:100px;pointer-events:none}.veil::before{content:"";position:absolute;inset:0;background:#fc0}</style>
     <button style="position:absolute;left:10px;top:10px;width:40px;height:40px">A</button><div class="veil"></div>`,
    );
    assert.equal(covered(rulesOf(data)).length, 1);
  },
);

brTest(
  'R2 I2 collector: art in a scene container without markers is recognised as scene-like; plain art is not',
  async (collect) => {
    const data = await collect(`
    <section class="bs-lib-diorama" style="width:200px;height:200px"><span style="display:block;width:100px;height:100px;background:url(${PNG}) 0 0/100% 100% no-repeat"></span></section>
    <span style="display:block;width:100px;height:100px;background:url(${PNG}) 0 0/100% 100% no-repeat"></span>`);
    const [inDiorama, plain] = data.arts;
    assert.equal(inDiorama.sceneLike, true);
    assert.equal(plain.sceneLike, false);
  },
);

brTest(
  'R2 minor: data-art-size is read from the element itself, not inherited by descendants',
  async (collect) => {
    const data = await collect(`
    <div data-art-size="150x60"><span data-art="x" style="display:block;width:100px;height:100px;background:url(${PNG}) 0 0/100% 100% no-repeat"></span></div>`);
    assert.equal(data.arts[0].expectedDeclared, false);
  },
);

brTest(
  'R2 medium: aria-modal only exempts a layer that is really modal (contains focus)',
  async (collect, page) => {
    const html = `<button style="position:absolute;left:10px;top:10px;width:40px;height:40px">A</button>
    <div id="m" aria-modal="true" style="position:absolute;left:0;top:0;width:100px;height:100px;background:#eee"><button id="in" style="position:absolute;left:60px;top:60px;width:20px;height:20px"></button></div>`;
    const cold = await collect(html);
    assert.ok(covered(rulesOf(cold)).length >= 1, 'a permanent aria-modal cover is a cover');
    await page.focus('#in');
    const live = await page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
    assert.equal(covered(rulesOf(live)).length, 0);
  },
);

brTest(
  'R2 medium: data-scroll-managed exempts only a box that is really scrolled (scrollTop > 0)',
  async (collect, page) => {
    const data = await collect(
      `<nav data-scroll-managed style="width:100px;height:60px;overflow:hidden"><button style="display:block;height:40px">a</button><button style="display:block;height:40px">b</button><button style="display:block;height:40px">c</button></nav>`,
    );
    assert.equal(rulesOf(data)['unreachable-overflow'].findings.length, 1);
    await page.evaluate(() => {
      document.querySelector('nav').scrollTop = 40;
    });
    const scrolled = await page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
    assert.equal(rulesOf(scrolled)['unreachable-overflow'].findings.length, 0);
  },
);

brTest(
  'R2 medium: an aria-describedby tooltip that is not visible is no hint; a visible one is',
  async (collect) => {
    const data = await collect(`
    <button aria-label="Hidden tip" aria-describedby="t1" style="width:30px;height:30px"></button><div id="t1" role="tooltip" style="display:none">Tip</div>
    <button aria-label="Shown tip" aria-describedby="t2" style="width:30px;height:30px"></button><div id="t2" role="tooltip">Tip</div>`);
    const found = rulesOf(data)['icon-only-has-title'].findings.map((f) => f.detail);
    assert.equal(found.length, 1);
    assert.match(found[0], /Hidden tip/);
  },
);

brTest(
  'R2 medium: closed menu items (aria-hidden ancestor, opacity 0) are not invisible controls; a plain opacity-0 button is',
  async (collect) => {
    const data = await collect(`
    <div role="menu" aria-hidden="true" style="opacity:0"><button role="menuitem" aria-label="Closed item" style="width:30px;height:30px"></button></div>
    <button aria-label="Ghost" style="width:30px;height:30px;opacity:0"></button>`);
    const shot = { width: 800, height: 600, data: new Uint8Array(800 * 600 * 4).fill(240) };
    const out = matrix
      .blankControl(data.interactive, shot, { dsf: 1 })
      .findings.filter((f) => f.signature === 'blank-control.invisible');
    assert.equal(out.length, 1);
  },
);
