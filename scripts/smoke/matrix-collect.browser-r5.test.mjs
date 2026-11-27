// Navigation controls (like Back, with href/data-nav) are probed LAST and the navigation is their visible effect; an attempt
// to restore the state does not produce a false finding. If the restore fails, the remaining controls are unmeasured
// (`error:restore`), not a finding. Real headless Chromium; skipped if playwright-core / the headless shell is missing
// (an error with BS_REQUIRE_DEPS=1).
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
      await fn(page);
    } finally {
      await context.close();
    }
  });
}
test.after(async () => {
  if (browser !== null) await browser.close();
});

// A pixel rule is not needed on a real page: a fake buffer and zero difference suffice (the rule decides with `domChanged`/`navigated`).
const probeOptions = {
  shot: async () => Buffer.from('frame'),
  pixelRatio: async () => 0,
  nap: async () => {},
  waitMs: 120,
  pollMs: 10,
  hoverMs: 0,
  idleMs: 0,
  noiseRatio: 0,
};

brTest(
  'U0.5b: a Back-like link (first in the DOM) is probed LAST, its navigation is the effect, and it is not restored',
  async (page) => {
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <div role="toolbar" style="position:absolute;left:0;top:0;width:400px;height:40px">
        <a id="back" class="bs-rd-back" href="#library" aria-label="Back"
           style="position:absolute;left:0;top:0;width:60px;height:24px">Back</a>
        <button id="menu" aria-label="Menu"
                style="position:absolute;left:100px;top:0;width:60px;height:24px">Menu</button>
      </div>
      <script>
        const close = () => document.getElementById('pop')?.remove();
        document.getElementById('menu').addEventListener('click', () => {
          if (document.getElementById('pop') !== null) return;
          const pop = document.createElement('div');
          pop.id = 'pop';
          pop.textContent = 'Menu opened';
          document.body.appendChild(pop);
        });
        document.addEventListener('keydown', (event) => {
          if (event.key === 'Escape') close();
        });
      </script>
    </body></html>`);
    const out = await matrix.probeClickEffects({ page, ...probeOptions });
    assert.equal(out.aborted, null, String(out.aborted));
    // Although Back comes first in DOM order, the navigation control is moved to the end.
    assert.deepEqual(
      out.probes.map((p) => p.selector),
      ['button#menu', 'a.bs-rd-back#back'],
      'the navigating link is probed last',
    );
    const back = out.probes.at(-1);
    assert.equal(back.nav, true);
    assert.equal(back.navigated, true, 'the click navigated');
    assert.equal(back.navReached, true, 'the app reached the href destination (#library)');
    // The navigation was not undone (the last control): the app stays in the library view.
    assert.equal(await page.evaluate(() => window.location.hash), '#library');
    // A valid navigation does NOT produce a "click had no effect" or "could not be restored" finding.
    assert.deepEqual(matrix.clickHasEffect(out.probes).findings, []);
  },
);

brTest(
  'U0.5b: a restore failure mid-probe is unmeasured (error:restore), never a finding',
  async (page) => {
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <div role="toolbar" style="position:absolute;left:0;top:0;width:400px;height:40px">
        <button id="sticky" aria-label="Sticky"
                style="position:absolute;left:0;top:0;width:80px;height:24px">Sticky</button>
        <button id="next" aria-label="Next"
                style="position:absolute;left:100px;top:0;width:80px;height:24px">Next</button>
      </div>
      <script>
        // Adds a new node on every click and ignores Esc: the state cannot be undone.
        document.getElementById('sticky').addEventListener('click', () => {
          const stuck = document.createElement('div');
          stuck.className = 'stuck';
          stuck.textContent = 'stuck';
          document.body.appendChild(stuck);
        });
      </script>
    </body></html>`);
    const out = await matrix.probeClickEffects({ page, ...probeOptions });
    assert.match(out.aborted ?? '', /button#sticky/);
    assert.deepEqual(
      out.probes.map((p) => p.selector),
      ['button#sticky'],
      'the remaining controls were not probed',
    );
    const rules = matrix.classifyControls(
      { probes: out.probes, probesAborted: out.aborted },
      {},
    ).rules;
    assert.deepEqual(
      rules['click-has-effect'].findings,
      [],
      'a restore failure is not a product finding',
    );
    assert.equal(rules['click-has-effect'].skipped, 'error:restore');
    const outcome = matrix.ruleOutcome(rules);
    assert.ok(outcome.unmeasured.includes('click-has-effect'), 'the rule is unmeasured');
    assert.ok(outcome.unmeasured.includes('error:restore'), 'the cell carries error:restore');
    // The cell is never green/pass.
    const known = matrix.applyKnown(
      [
        {
          name: 'cell.png',
          view: 'probe-view',
          findings: outcome.findings,
          unmeasured: outcome.unmeasured,
        },
      ],
      [],
    );
    assert.equal(known.cells[0].status, 'unmeasured');
  },
);

brTest(
  'U2 fix: a data-quiet toolbar is woken by a real >= 4 px pointer move before visibility is read',
  async (page) => {
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <div id="root" data-quiet="1">
        <div role="toolbar" id="bar"
             style="position:absolute;left:0;top:0;width:400px;height:40px;opacity:0;pointer-events:none;transition:opacity 160ms">
          <button id="act" aria-label="Act"
                  style="position:absolute;left:0;top:0;width:60px;height:24px">Act</button>
        </div>
      </div>
      <script>
        let last = null;
        document.addEventListener('pointermove', (event) => {
          const point = { x: event.clientX, y: event.clientY };
          const moved = last === null ? Infinity : Math.hypot(point.x - last.x, point.y - last.y);
          if (moved < 4) return;
          last = point;
          document.getElementById('root').removeAttribute('data-quiet');
          const bar = document.getElementById('bar');
          bar.style.opacity = '1';
          bar.style.pointerEvents = 'auto';
        });
        document.getElementById('act').addEventListener('click', () => {
          const pop = document.createElement('div');
          pop.className = 'pop';
          pop.textContent = 'Acted';
          document.body.appendChild(pop);
        });
        document.addEventListener('keydown', (event) => {
          if (event.key === 'Escape') document.querySelector('.pop')?.remove();
        });
      </script>
    </body></html>`);
    // Real nap: let the opacity transition (160 ms) after waking finish; a fake nap would skip it.
    const out = await matrix.probeClickEffects({ page, ...probeOptions, nap: undefined });
    assert.equal(out.aborted, null, String(out.aborted));
    assert.deepEqual(
      out.probes.map((probe) => probe.selector),
      ['button#act'],
    );
    assert.equal(out.probes[0].skipped, undefined, 'the woken control is probed, not skipped');
    assert.equal(out.probes[0].domChanged, true);
    assert.equal(matrix.clickHasEffect(out.probes).examined, 1);
  },
);
