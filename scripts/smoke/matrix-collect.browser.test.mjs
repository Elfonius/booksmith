// The in-page collectors against a real headless Chromium (synthetic pages; no exe, no network).
// Skipped when playwright-core or the headless shell is missing (BS_REQUIRE_DEPS=1 makes that a failure).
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
      await fn(async (html, head = '') => {
        await page.setContent(
          `<!doctype html><html><head>${head}</head><body style="margin:0">${html}</body></html>`,
        );
        return page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
      }, page);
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

brTest(
  'R1 M1 collector: a painted pointer-events:none veil and an opacity:0 click interceptor both cover a button',
  async (collect) => {
    const data = await collect(`
    <button id="a" style="position:absolute;left:10px;top:10px;width:40px;height:40px">A</button>
    <div style="position:absolute;left:0;top:0;width:100px;height:100px;background:#fc0;pointer-events:none;opacity:.9"></div>
    <button id="b" style="position:absolute;left:200px;top:10px;width:40px;height:40px">B</button>
    <div style="position:absolute;left:190px;top:0;width:100px;height:100px;opacity:0"></div>
    <button id="c" style="position:absolute;left:400px;top:10px;width:40px;height:40px">C</button>
    <div style="position:absolute;left:390px;top:0;width:100px;height:100px;opacity:0;pointer-events:none"></div>`);
    const found = rulesOf(data)['rect-overlap'].findings.filter(
      (f) => f.signature === 'rect-overlap.covered',
    );
    const names = found.map((f) => f.selector);
    assert.equal(found.length, 2, JSON.stringify(found));
    assert.ok(
      names.some((n) => n.startsWith('button#a') || n === 'button'),
      names.join(),
    );
  },
);

brTest(
  'R1 M9 collector: a corner covered while the centre is visible, and a non-interactive heading, are both detected',
  async (collect) => {
    const data = await collect(`
    <h2 style="position:absolute;left:10px;top:10px;width:200px;height:30px;margin:0">Chapter 3</h2>
    <button style="position:absolute;left:300px;top:10px;width:60px;height:40px">Z</button>
    <div style="position:absolute;left:0;top:0;width:150px;height:60px;background:#eee"></div>
    <div style="position:absolute;left:340px;top:10px;width:40px;height:20px;background:#eee"></div>`);
    const found = rulesOf(data)['rect-overlap'].findings.filter(
      (f) => f.signature === 'rect-overlap.covered',
    );
    assert.ok(
      found.some((f) => f.selector.startsWith('h2')),
      'heading covered',
    );
    assert.ok(
      found.some((f) => f.selector.startsWith('button')),
      'corner covered',
    );
  },
);

brTest(
  'R1 M11 collector: the backdrop of an open modal does not make every outside control covered',
  async (collect, page) => {
    const data = await collect(`
    <button style="position:absolute;left:10px;top:10px;width:40px;height:40px">Out</button>
    <div style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>
    <div role="dialog" aria-modal="true" style="position:fixed;left:300px;top:200px;width:200px;height:100px;background:#fff"><button>Ok</button></div>`);
    void data;
    // When a modal is truly modal (it contains focus), the backdrop is not counted as covering outside controls.
    await page.focus('[role=dialog] button');
    const live = await page.evaluate(matrix.ruleInputExpression({ wantSources: false }));
    assert.deepEqual(rulesOf(live)['rect-overlap'].findings, []);
  },
);

brTest(
  'R1 M13 collector: sr-only text does not count as visible text; an empty data-tooltip is not a tooltip',
  async (collect) => {
    const data = await collect(`
    <button aria-label="Close" style="width:30px;height:30px"><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Close</span></button>
    <button aria-label="Open" data-tooltip="" style="width:30px;height:30px"></button>
    <button aria-label="Fine" data-tooltip="Fine tip" style="width:30px;height:30px"></button>`);
    const found = rulesOf(data)['icon-only-has-title'].findings.map((f) => f.detail);
    assert.equal(found.length, 2, found.join('|'));
    assert.ok(found.every((d) => /Close|Open/.test(d)));
  },
);

brTest(
  'R1 M14 collector: an opacity:0 native select over a themed box is found',
  async (collect) => {
    const data = await collect(`
    <div style="position:relative;width:100px;height:30px"><select style="position:absolute;inset:0;opacity:0"><option>a</option></select></div>
    <select style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"><option>b</option></select>`);
    const r = rulesOf(data)['native-select'];
    assert.equal(r.findings.length, 1);
  },
);

brTest('R1 M16 collector: a list longer than its cap is reported as truncated', async (collect) => {
  const html = Array.from({ length: 430 }, (_, i) => `<button>b${i}</button>`).join('');
  const data = await collect(html);
  assert.ok(data.truncated.includes('interactive'));
  assert.equal(rulesOf(data)['rect-overlap'].skipped, 'truncated');
});

brTest(
  'R1 M18 collector: title / placeholder / aria-label of visible controls are scanned for development wording',
  async (collect) => {
    const data = await collect(`
    <button title="Coming in a later slice" style="width:30px;height:30px">x</button>
    <input placeholder="Next stage" aria-label="q"><button aria-label="Next update soon" style="width:30px;height:30px"></button>`);
    const out = rulesOf(data, {
      phrases: { en: ['later slice', 'next stage', 'next update'], tr: [] },
    })['dev-wording'];
    assert.equal(out.findings.length, 3);
  },
);

brTest(
  'R1 toolbar-parity collector: a decoy data-act span (tiny, not interactive) does not count as present',
  async (collect) => {
    const data = await collect(`
    <div role="toolbar"><button data-act="search" style="width:30px;height:30px">s</button>
    <span data-act="zin" style="display:inline-block;width:1px;height:1px"></span></div>`);
    assert.deepEqual(data.toolbar.present, ['search']);
  },
);

brTest(
  'R1 M3 collector: pointer-events, opacity, swatch and small-glyph declarations reach the rule items',
  async (collect) => {
    const data = await collect(`
    <button aria-label="Ghost" style="width:30px;height:30px;opacity:0">g</button>
    <button aria-label="Chip" data-swatch style="width:30px;height:30px"></button>
    <button aria-label="Minus" data-glyph="minus" style="width:30px;height:30px"></button>`);
    const [ghost, chip, minus] = data.interactive;
    assert.equal(ghost.state.opacity, 0);
    assert.equal(ghost.pointerEvents, 'auto');
    assert.equal(chip.swatch, true);
    assert.equal(minus.smallGlyph, true);
  },
);

brTest(
  'R1 M8 collector: data-art-size declares the expectation, data-art-window marks an intentional window',
  async (collect) => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbOAQBX0xGfAAAAABJRU5ErkJggg==';
    const data = await collect(`
    <span data-art="forge" data-art-size="150x60" data-art-window style="display:block;width:150px;height:60px;background:url(${png}) 0 0/100% 100% no-repeat"></span>
    <span data-art="other" style="display:block;width:150px;height:60px;background:url(${png}) 0 0/100% 100% no-repeat"></span>`);
    const [declared, undeclared] = data.arts;
    assert.equal(declared.expectedDeclared, true);
    assert.equal(declared.window, true);
    assert.deepEqual(declared.expectedArt, { w: 150, h: 60 });
    assert.equal(undeclared.expectedDeclared, false);
  },
);

brTest(
  'RC2 collector: data-art-window="fluid" marks a layout-sized decorative window; a computed four-value background-position reaches the rule as calc()',
  async (collect) => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbOAQBX0xGfAAAAABJRU5ErkJggg==';
    const data = await collect(`
    <span data-art="strip" data-art-size="84x384" data-art-window="fluid" style="display:block;width:150px;height:60px;background:url(${png}) center bottom/100% 100% no-repeat"></span>
    <span data-art="lantern" data-art-size="14x30" style="display:block;width:300px;height:80px;background:url(${png}) right 12px top 7px/28px 60px no-repeat"></span>`);
    const [strip, lantern] = data.arts;
    assert.equal(strip.window, true);
    assert.equal(strip.windowFluid, true);
    assert.equal(strip.windowSize, undefined);
    assert.equal(lantern.windowFluid, undefined);
    assert.match(lantern.bgPosition, /^calc\(100% - 12px\) 7px$/);
  },
);

brTest(
  'hit-area collector: data-hit-area counts only for a link that covers >= 90% of a parent that has visible text (the marker alone is no escape)',
  async (collect) => {
    const data = await collect(`
    <li style="position:relative;width:300px;height:60px;list-style:none">
      <a data-hit-area aria-label="Open" href="#a" style="position:absolute;inset:0"></a><p style="position:relative;margin:0">Row title</p>
    </li>
    <li style="position:relative;width:300px;height:60px;list-style:none">
      <a data-hit-area aria-label="Small" href="#b" style="position:absolute;left:0;top:0;width:30px;height:20px"></a><p style="position:relative;margin:0">Row two</p>
    </li>
    <li style="position:relative;width:300px;height:60px;list-style:none">
      <a data-hit-area aria-label="Empty parent" href="#c" style="position:absolute;inset:0"></a>
    </li>
    <li style="position:relative;width:300px;height:60px;list-style:none">
      <a aria-label="Plain" href="#d" style="position:absolute;inset:0"></a><p style="position:relative;margin:0">Row four</p>
    </li>`);
    const byLabel = Object.fromEntries(data.interactive.map((c) => [c.ariaLabel, c.hitArea]));
    assert.equal(byLabel.Open, true);
    assert.equal(byLabel.Small, false);
    assert.equal(byLabel['Empty parent'], false);
    assert.equal(byLabel.Plain, false);
  },
);

brTest(
  'R1 art-fill collector: a column is found from its scene even when the class name changes',
  async (collect) => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbOAQBX0xGfAAAAABJRU5ErkJggg==';
    const data = await collect(`
    <section class="renamed" style="width:200px;height:400px"><span data-scene="library" style="display:block;width:200px;height:100px;background:url(${png}) 0 0/100% 100% no-repeat"></span></section>`);
    assert.equal(data.artColumns.length, 1);
  },
);

brTest(
  'R1 CSP: the pointer-events forcing does not use an inline <style> (style-src-elem blocked) and adds no console error; veils are still found',
  async (collect, page) => {
    const errors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    const data = await collect(
      `<button style="position:absolute;left:10px;top:10px;width:40px;height:40px">A</button>
    <div style="position:absolute;left:0;top:0;width:100px;height:100px;background:#fc0;pointer-events:none"></div>`,
      `<meta http-equiv="Content-Security-Policy" content="style-src-elem 'self'; style-src-attr 'unsafe-inline'">`,
    );
    assert.deepEqual(errors, []);
    assert.equal(data.truncated.includes('stacks'), false);
    assert.equal(
      rulesOf(data)['rect-overlap'].findings.filter((f) => f.signature === 'rect-overlap.covered')
        .length,
      1,
    );
  },
);

brTest(
  'R1 M9 collector: a non-interactive heading is judged where its text is painted: an input over the empty half of a wide h1 is no cover, over the text it is',
  async (collect) => {
    const empty = await collect(`
    <h1 style="margin:0;width:600px;font:20px sans-serif">Title</h1>
    <input style="position:absolute;left:300px;top:0;width:200px;height:30px">`);
    assert.deepEqual(
      rulesOf(empty)['rect-overlap'].findings.filter((f) => f.selector.startsWith('h1')),
      [],
    );
    const over = await collect(`
    <h1 style="margin:0;width:600px;font:20px sans-serif">Title</h1>
    <input style="position:absolute;left:0;top:0;width:200px;height:30px">`);
    assert.equal(
      rulesOf(over)['rect-overlap'].findings.filter((f) => f.selector.startsWith('h1')).length,
      1,
    );
  },
);

brTest(
  'R1 art collector: art inside a scroll container is flagged scrollable; overflow:hidden ancestors still clip it',
  async (collect) => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbOAQBX0xGfAAAAABJRU5ErkJggg==';
    const data = await collect(`
    <div style="height:100px;overflow:auto"><div style="height:400px"></div>
      <span style="display:block;width:80px;height:80px;background:url(${png}) 0 0/100% 100% no-repeat"></span></div>
    <div style="height:50px;overflow:hidden"><div style="height:100px"></div>
      <span style="display:block;width:80px;height:80px;background:url(${png}) 0 0/100% 100% no-repeat"></span></div>`);
    const [scrolling, hidden] = data.arts;
    assert.equal(scrolling.scrollable, true);
    assert.equal(scrolling.clips.length, 0);
    assert.equal(hidden.clips.length, 1);
  },
);

brTest(
  'R1 groups collector: a card link and its corner button share a group (listitem), toolbar buttons share the toolbar',
  async (collect) => {
    const data = await collect(`
    <div role="listitem"><a href="#x" style="display:block;width:100px;height:100px">c</a><button aria-label="More" style="position:absolute;left:70px;top:5px;width:24px;height:24px"></button></div>`);
    const [link, more] = data.interactive;
    assert.equal(link.group, more.group);
    assert.equal(
      rulesOf(data)['rect-overlap'].findings.filter(
        (f) => f.signature === 'rect-overlap.sibling-overlap',
      ).length,
      0,
    );
  },
);

brTest(
  'R1 art collector: a scroller with overflow-x:hidden only clips on x (content below the fold is not cropped)',
  async (collect) => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbOAQBX0xGfAAAAABJRU5ErkJggg==';
    const data = await collect(`
    <div style="height:100px;overflow-x:hidden;overflow-y:auto"><div style="height:400px"></div>
      <span style="display:block;width:80px;height:80px;background:url(${png}) 0 0/100% 100% no-repeat"></span></div>`);
    const art = matrix.deriveArtItem(data.arts[0]);
    assert.equal(art.imageRectVisibleFraction, 1);
  },
);

brTest(
  'R1 M9 collector: a visually hidden (sr-only) heading or a heading inside an sr-only block is never "covered"',
  async (collect) => {
    const data = await collect(`
    <div style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"><h1>Library</h1></div>
    <input style="position:absolute;left:0;top:0;width:200px;height:30px">`);
    assert.deepEqual(
      rulesOf(data)['rect-overlap'].findings.filter((f) => f.selector.startsWith('h1')),
      [],
    );
  },
);

brTest(
  'R1 art collector: clips above the nearest scrolling ancestor do not apply to its scrolled-out content',
  async (collect) => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAbOAQBX0xGfAAAAABJRU5ErkJggg==';
    const data = await collect(`
    <section style="height:150px;overflow:hidden"><div style="height:100px;overflow:auto"><div style="height:400px"></div>
      <span style="display:block;width:80px;height:80px;background:url(${png}) 0 0/100% 100% no-repeat"></span></div></section>`);
    assert.equal(matrix.deriveArtItem(data.arts[0]).imageRectVisibleFraction, 1);
  },
);
