// POSITIVE CONTROL test: `fixtures/u/NN-*.html` implements the expected behavior and the claims of steps 51-65
// give PASS there. In a broken (mutated) fixture the same claims give FAIL with the targeted signature,
// which proves the contract "if a claim returns false the test goes red".
// playwright-core is an optional dependency: loaded with `depTest`, the browser is opened with `launchHeadless`.
// No network (only file:// fixtures), no secrets, no exe needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { launchHeadless } from '../lib/browser.mjs';
import { depTest } from '../lib/optional-dep.mjs';
import { assert51 } from './steps/51-search-controls.mjs';
import { assert52, assert52Highlight } from './steps/52-toolbar-effects.mjs';
import { assert54 } from './steps/54-zoom-wheel.mjs';
import { assert55a } from './steps/55-personalize-selects.mjs';
import { assert55b } from './steps/55b-zoom-list.mjs';
import { assert56, parseThemeTokens } from './steps/56-page-theme.mjs';
import { assert57 } from './steps/57-library-menus.mjs';
import { assert58 } from './steps/58-progress-track.mjs';
import { assert59, assert59Clones } from './steps/59-sidebar.mjs';
import { assert60 } from './steps/60-empty-art.mjs';
import { assert61 } from './steps/61-card-fresh.mjs';
import { assert62 } from './steps/62-remove-undo.mjs';
import { assert63 } from './steps/63-quiet-reading.mjs';
import { assert64 } from './steps/64-ambience-ui.mjs';
import { assert65 } from './steps/65-focus-timer-ui.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => pathToFileURL(path.join(here, 'fixtures', 'u', name)).href;

async function open(page, name, query = '') {
  await page.goto(`${fixture(name)}${query}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
}

function describe(result) {
  const text = JSON.stringify(
    {
      ok: result.ok,
      signature: result.signature,
      claims: result.claims.map((claim) => ({
        signature: claim.signature,
        ok: claim.ok,
        examined: claim.examined,
      })),
    },
    null,
    1,
  );
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text;
}

function assertPass(result, step) {
  assert.equal(result.ok, true, `${step} fixture must PASS\n${describe(result)}`);
  for (const claim of result.claims) {
    assert.equal(claim.ok, true, `${step} claim ${claim.signature} must PASS\n${describe(result)}`);
  }
}

depTest(
  'playwright-core',
  'U0.4 positive controls: steps 51-59 claims PASS on fixtures and FAIL by signature when broken',
  async () => {
    const browser = await launchHeadless({ scrollbars: 'hide' });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

      // ---------------------------------------------------------------- positive controls
      await open(page, '51-search.html');
      const pass51 = await assert51(page, undefined);
      assertPass(pass51, '51');

      await open(page, '52-toolbar.html');
      const pass52 = await assert52(page, undefined);
      assertPass(pass52, '52');

      // The highlight rectangle claim passes in both cases: a SINGLE line (1 rectangle) and WRAPPED (>=2).
      await open(page, '52-toolbar.html');
      const single = await assert52Highlight(page, '[data-bs-paragraph][data-case="single"]');
      assert.equal(
        single.ok,
        true,
        `single-line highlight must PASS\n${JSON.stringify(single.examined)}`,
      );
      assert.equal(single.examined.painted, 1, JSON.stringify(single.examined));
      await open(page, '52-toolbar.html');
      const wrapped = await assert52Highlight(page, '[data-bs-paragraph][data-case="wrapped"]');
      assert.equal(
        wrapped.ok,
        true,
        `wrapped highlight must PASS\n${JSON.stringify(wrapped.examined)}`,
      );
      assert.ok(
        wrapped.examined.painted >= 2,
        `wrapped selection must paint >= 2 rects\n${JSON.stringify(wrapped.examined)}`,
      );

      // ---------------------------------------------------------------- broken fixture: 51
      await open(page, '51-search.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-search-close] svg').remove();
      });
      const broken51 = await assert51(page, undefined);
      assert.equal(
        broken51.ok,
        false,
        `51 with a blank close glyph must FAIL\n${describe(broken51)}`,
      );
      assert.equal(broken51.signature, '51.close-blank', describe(broken51));

      // ---------------------------------------------------------------- broken fixture: 52
      await open(page, '52-toolbar.html');
      await page.evaluate(() => {
        document.getElementById('u52-hint').remove();
        document.querySelector('[data-act="highlight"]').removeAttribute('aria-describedby');
      });
      const broken52 = await assert52(page, undefined);
      assert.equal(
        broken52.ok,
        false,
        `52 without the inline hint must FAIL\n${describe(broken52)}`,
      );
      assert.equal(broken52.signature, '52.highlight-no-hint', describe(broken52));

      // ---------------------------------------------------------------- positive: 54-57
      await open(page, '54-wheel.html');
      const pass54 = await assert54(page, undefined);
      assertPass(pass54, '54');
      const wheel54 = pass54.claims.find((claim) => claim.signature === '54.cdp-wheel');
      assert.ok(
        wheel54.examined.scaleRatio >= 1.1 && wheel54.examined.readoutRatio >= 1.1,
        `54 Ctrl+wheel must grow scale and readout by >=10%\n${JSON.stringify(wheel54.examined)}`,
      );
      const os54 = pass54.claims.find((claim) => claim.signature === '54.os-wheel');
      assert.equal(os54.skipped, true, '54.os-wheel is exe-only and must be SKIP on a fixture');
      const highlight54 = pass54.claims.find((claim) => claim.signature === '54.highlight');
      assert.ok(
        highlight54.examined.added >= 1 &&
          highlight54.examined.coverage.length > 0 &&
          highlight54.examined.coverage.every((value) => value >= 0.8),
        `54 zoomed selection must paint highlights covering >=80% of the selection\n${JSON.stringify(highlight54.examined)}`,
      );

      await open(page, '55a-selects.html');
      const pass55a = await assert55a(page, undefined);
      assertPass(pass55a, '55a');
      const lantern55a = pass55a.claims.find((claim) => claim.signature === '55a.lantern');
      assert.equal(
        lantern55a.examined.beforeSpace.readingTheme,
        'dark',
        `55a must start from a different theme\n${JSON.stringify(lantern55a.examined)}`,
      );
      assert.equal(
        lantern55a.examined.after.readingTheme,
        'lantern',
        `55a Space must select the lantern theme\n${JSON.stringify(lantern55a.examined)}`,
      );
      assert.ok(lantern55a.examined.tabs > 0, '55a must reach Lantern by keyboard focus');

      await open(page, '55b-zoomlist.html');
      const pass55b = await assert55b(page, undefined);
      assertPass(pass55b, '55b');

      await open(page, '56-theme.html');
      const pass56 = await assert56(page, undefined);
      assertPass(pass56, '56');
      const theme56 = pass56.claims.find((claim) => claim.signature === '56.page-theme');
      assert.equal(
        theme56.examined.themes.length,
        5,
        `56 must measure all five reading themes\n${JSON.stringify(theme56.examined.themes)}`,
      );
      assert.ok(
        theme56.examined.expectationSource.includes('tokens.css'),
        `56 expectations must come from tokens.css, got ${theme56.examined.expectationSource}`,
      );

      // Mutation: when a theme's EXPECTED token is flipped that theme must FAIL.
      const tokenCss = readFileSync(
        new URL('../../docs/design/identity/tokens.css', import.meta.url),
        'utf8',
      );
      const parsedTokens = parseThemeTokens(tokenCss);
      await open(page, '56-theme.html');
      const mutated56 = await assert56(page, {
        themeTokens: { ...parsedTokens, sepia: { ...parsedTokens.sepia, bg: '#FFFFFF' } },
      });
      assert.equal(
        mutated56.ok,
        false,
        `56 with a flipped sepia token must FAIL\n${describe(mutated56)}`,
      );
      assert.equal(mutated56.signature, '56.page-white', describe(mutated56));
      assert.ok(
        mutated56.claims[0].examined.failures.includes('sepia'),
        `flipped token must fail its own theme\n${JSON.stringify(mutated56.claims[0].examined.failures)}`,
      );
      // A missing token is never PASS: an explicit signature.
      await open(page, '56-theme.html');
      const missing56 = await assert56(page, {
        themeTokens: { ...parsedTokens, dark: null },
      });
      assert.equal(
        missing56.signature,
        '56.expectation-missing',
        `56 with a missing token must use the expectation signature\n${describe(missing56)}`,
      );

      await open(page, '57-menus.html');
      const pass57 = await assert57(page, undefined);
      assertPass(pass57, '57');
      assert.equal(
        pass57.claims.length,
        4,
        `57 must exercise the four library menus\n${JSON.stringify(pass57.examined)}`,
      );

      // In real mode the card menu has a SINGLE real action ("Open"); the focus/arrow/
      // Esc/open-close claims must pass with 1 item too (the item count is not part of the contract).
      await open(page, '57-menus.html');
      await page.evaluate(() => {
        window.__u57.items.card = ['Open'];
      });
      const pass57one = await assert57(page, undefined);
      assertPass(pass57one, '57');
      const card57one = pass57one.claims.find((claim) => claim.signature === '57.card');
      assert.equal(
        card57one.examined.items,
        1,
        `57 card menu must accept a single real item\n${JSON.stringify(card57one.examined)}`,
      );
      assert.equal(
        card57one.examined.arrowMoves,
        false,
        `57 single-item card menu keeps focus without index movement\n${JSON.stringify(card57one.examined)}`,
      );

      // The lower bound relaxed for the card does NOT carry over to Filters: a Filters menu with 1 item stays red.
      await open(page, '57-menus.html');
      await page.evaluate(() => {
        window.__u57.items.filters = ['Reading'];
      });
      const strict57 = await assert57(page, undefined);
      assert.equal(
        strict57.ok,
        false,
        `57 must keep the >=2 rule for Filters\n${describe(strict57)}`,
      );
      assert.equal(strict57.signature, '57.focus-not-in-menu', describe(strict57));
      const strictFilterClaim = strict57.claims.find((claim) => claim.ok !== true);
      assert.equal(
        strictFilterClaim.examined.reason,
        'too-few-items',
        JSON.stringify(strictFilterClaim.examined),
      );

      // ---------------------------------------------------------------- positive: 58-61
      await open(page, '58-track.html');
      const pass58 = await assert58(page, undefined);
      assertPass(pass58, '58');
      const track58 = pass58.claims.find((claim) => claim.signature === '58.track-interactive');
      assert.equal(
        track58.examined.clicked.ok && track58.examined.dragged.ok,
        true,
        `58 click and drag must change the page\n${JSON.stringify(track58.examined)}`,
      );
      assert.ok(
        track58.examined.keys.length === 4 && track58.examined.keys.every((key) => key.ok),
        `58 keyboard +/-1/Home/End must pass\n${JSON.stringify(track58.examined.keys)}`,
      );
      const target58 = pass58.claims.find((claim) => claim.signature === '58.target');
      assert.ok(
        target58.examined.hitWidth >= 24 && target58.examined.hitHeight >= 24,
        `58 hit target must be >= 24x24\n${JSON.stringify(target58.examined)}`,
      );

      await open(page, '59-sidebar.html');
      const pass59 = await assert59(page, undefined);
      assertPass(pass59, '59');
      const items59 = pass59.claims.find((claim) => claim.signature === '59.items');
      assert.equal(
        items59.examined.items,
        8,
        `59 fixture must exercise all eight real sidebar items\n${JSON.stringify(items59.examined)}`,
      );
      const clones59 = pass59.claims.find((claim) => claim.signature === '59.decor-clones');
      assert.equal(
        clones59.examined.geometries,
        3,
        `59 must measure all three geometries\n${JSON.stringify(clones59.examined)}`,
      );
      assert.ok(
        clones59.examined.cases.every(
          (entry) =>
            entry.clone.count === 8 &&
            entry.clone.itemCount === 8 &&
            entry.clone.added === 0 &&
            entry.items === 8 &&
            entry.cloned === 0 &&
            entry.clonedHitFailures.length === 0,
        ),
        `59 every geometry must measure 8 visible, clickable items\n${JSON.stringify(clones59.examined.cases)}`,
      );
      // The gate decision: not overflow, but html not overflowing and the list scrolling inside itself.
      assert.ok(
        clones59.examined.cases.every(
          (entry) =>
            typeof entry.navlistScrolls?.scrollHeight === 'number' &&
            typeof entry.navlistScrolls?.clientHeight === 'number' &&
            entry.htmlOverflow === false &&
            entry.navlistScrollable === true &&
            entry.navlistReach?.ok === true,
        ),
        `59 every geometry must keep html unclipped and the navlist reachable\n${JSON.stringify(clones59.examined.cases)}`,
      );
      const mid59 = clones59.examined.cases.find((entry) => entry.geometry === 'mid720');
      const wide59 = clones59.examined.cases.find((entry) => entry.geometry === 'win1200');
      assert.equal(
        mid59.decor.hidden,
        true,
        `59 mid720 must hide the decor (no room for 8 items)\n${JSON.stringify(mid59)}`,
      );
      assert.equal(
        wide59.decor.hidden,
        false,
        `59 win1200 must show the decor without overlap\n${JSON.stringify(wide59)}`,
      );
      // The gate decision: a list that overflows by 14 px but CAN scroll INSIDE itself PASSES (the positive control for the real case that the old
      // `scrollHeight <= clientHeight` rule counted as red).
      await open(page, '59-sidebar.html');
      await page.evaluate(() => {
        const list = document.querySelector('.bs-navlist');
        list.style.maxHeight = '300px';
        list.style.overflowY = 'auto';
      });
      const scroll59 = await assert59Clones(page, undefined);
      assert.equal(scroll59.ok, true, `59 scrollable overflow must PASS\n${describe(scroll59)}`);
      const scrollCase59 = scroll59.examined.cases[0];
      assert.ok(
        scrollCase59.navlistScrolls.scrollHeight > scrollCase59.navlistScrolls.clientHeight,
        `59 scrollable case must actually overflow\n${JSON.stringify(scrollCase59)}`,
      );
      assert.equal(scrollCase59.htmlOverflow, false, JSON.stringify(scrollCase59));
      assert.equal(scrollCase59.navlistScrollable, true, JSON.stringify(scrollCase59));
      assert.equal(
        scrollCase59.navlistReach.ok,
        true,
        `59 scrollable case must keep the last item reachable\n${JSON.stringify(scrollCase59.navlistReach)}`,
      );

      await open(page, '60-empty.html');
      const pass60 = await assert60(page, undefined);
      assertPass(pass60, '60');
      const art60 = pass60.claims.find((claim) => claim.signature === '60.art-visible');
      assert.ok(
        art60.examined.measured >= 1,
        `60 must measure at least one diorama\n${JSON.stringify(art60.examined)}`,
      );
      const fhd100 = art60.examined.cases.find((entry) => entry.geometry === 'fhd100');
      assert.deepEqual(
        art60.examined.missingRequired,
        [],
        `60 fhd100 is the required diorama geometry\n${JSON.stringify(art60.examined)}`,
      );
      assert.equal(
        fhd100.diorama.ok,
        true,
        `60 fhd100 diorama must be fully visible and painted\n${JSON.stringify(fhd100.diorama)}`,
      );
      assert.ok(
        fhd100.diorama.fraction >= 0.8 && fhd100.diorama.painted >= 0.05,
        `60 fhd100 must prove the art with geometry and screenshot pixels\n${JSON.stringify(fhd100.diorama)}`,
      );
      const invite60 = pass60.claims.find((claim) => claim.signature === '60.invite-aspect');
      assert.equal(
        invite60.examined.measured,
        4,
        `60 must measure the invite strip in all four geometries\n${JSON.stringify(invite60.examined)}`,
      );
      assert.deepEqual(
        invite60.examined.missingRequired,
        [],
        `60 must not drop a required invite geometry\n${JSON.stringify(invite60.examined)}`,
      );

      await open(page, '61-card.html');
      const pass61 = await assert61(page, undefined);
      assertPass(pass61, '61');
      const fresh61 = pass61.claims.find((claim) => claim.signature === '61.last-read');
      assert.equal(
        fresh61.examined.cardId,
        'fresh-1',
        `61 must measure the fresh card\n${JSON.stringify(fresh61.examined)}`,
      );

      // ---------------------------------------------------------------- positive: 62-65
      await open(page, '62-remove.html');
      const pass62 = await assert62(page, undefined);
      assertPass(pass62, '62');
      assert.equal(
        pass62.claims.length,
        5,
        `62 must exercise remove, last-book, undo and re-add\n${JSON.stringify(pass62.examined)}`,
      );
      const readd62 = pass62.claims.find((claim) => claim.signature === '62.readd');
      assert.ok(readd62, `62 must measure the re-add claim\n${describe(pass62)}`);
      assert.equal(
        readd62.examined.pageOk,
        true,
        `62 re-add must restore the reading page\n${JSON.stringify(readd62.examined)}`,
      );
      assert.equal(
        readd62.examined.noteOk,
        true,
        `62 re-add must restore the page note\n${JSON.stringify(readd62.examined)}`,
      );

      await open(page, '63-quiet.html');
      const pass63 = await assert63(page, undefined);
      assertPass(pass63, '63');
      assert.equal(
        pass63.claims.length,
        7,
        `63 must exercise idle, wake, reduced motion, search and panel\n${JSON.stringify(pass63.examined)}`,
      );
      const idle63 = pass63.claims.find((claim) => claim.signature === '63.idle-hidden');
      assert.equal(idle63.examined.after.hidden, true, JSON.stringify(idle63.examined));

      await open(page, '64-amb.html');
      const pass64 = await assert64(page, undefined);
      assert.equal(
        pass64.skipped,
        undefined,
        `64 must not SKIP with the fixture's running AudioContext\n${describe(pass64)}`,
      );
      assertPass(pass64, '64');
      const ready64 = pass64.claims.find((claim) => claim.signature === '64.amb-default-ready');
      assert.ok(ready64, `64 must measure the default ready claim\n${describe(pass64)}`);
      assert.equal(
        ready64.examined.startedOnFirstGesture,
        true,
        `64 default must start on the first gesture\n${JSON.stringify(ready64.examined)}`,
      );
      assert.equal(
        ready64.examined.quietDefault,
        true,
        `64 default volume must stay quiet\n${JSON.stringify(ready64.examined)}`,
      );
      const running64 = pass64.claims.find((claim) => claim.signature === '64.audio-running');
      assert.ok(
        running64.examined.contexts.some((entry) => entry.state === 'running'),
        `64 must observe a running AudioContext\n${JSON.stringify(running64.examined)}`,
      );
      const off64 = pass64.claims.find((claim) => claim.signature === '64.amb-off');
      assert.equal(
        off64.examined.stopped,
        true,
        `64 turning off must stop the audio graph\n${JSON.stringify(off64.examined)}`,
      );

      // 65: `page.clock` is CONTEXT-wide - it runs in a separate context, then closes.
      const context65 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      try {
        const page65 = await context65.newPage();
        await open(page65, '65-focus.html');
        const pass65 = await assert65(page65, undefined);
        assertPass(pass65, '65');
        const end65 = pass65.claims.find((claim) => claim.signature === '65.focus-end');
        assert.ok(end65, `65 must measure the end path\n${describe(pass65)}`);
        assert.equal(
          end65.examined.verified,
          true,
          `65 must drive the end with page.clock.fastForward\n${JSON.stringify(end65.examined)}`,
        );
      } finally {
        await context65.close();
      }

      // ---------------------------------------------------------------- broken fixture: 54
      await open(page, '54-wheel.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-zoom-readout]').remove();
      });
      const broken54 = await assert54(page, undefined);
      assert.equal(
        broken54.ok,
        false,
        `54 without a zoom readout must FAIL\n${describe(broken54)}`,
      );
      assert.equal(broken54.signature, '54.no-zoom', describe(broken54));

      // If there is no Highlight button the post-zoom selection/highlight claim FAILS with its own signature.
      await open(page, '54-wheel.html');
      await page.evaluate(() => {
        document.querySelector('[data-act="highlight"]').remove();
      });
      const broken54h = await assert54(page, undefined);
      assert.equal(
        broken54h.ok,
        false,
        `54 without a highlight control must FAIL\n${describe(broken54h)}`,
      );
      assert.equal(broken54h.signature, '54.highlight', describe(broken54h));

      // ---------------------------------------------------------------- broken fixture: 55a
      await open(page, '55a-selects.html');
      await page.evaluate(() => {
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Reading theme');
        document.querySelector('.bs-rd-bar').appendChild(select);
      });
      const broken55a = await assert55a(page, undefined);
      assert.equal(
        broken55a.ok,
        false,
        `55a with a native select must FAIL\n${describe(broken55a)}`,
      );
      assert.equal(broken55a.signature, '55a.native-select', describe(broken55a));

      // ---------------------------------------------------------------- broken fixture: 55b
      await open(page, '55b-zoomlist.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-zoom-select]').remove();
      });
      const broken55b = await assert55b(page, undefined);
      assert.equal(
        broken55b.ok,
        false,
        `55b without a ThemedSelect trigger must FAIL\n${describe(broken55b)}`,
      );
      assert.equal(broken55b.signature, '55b.list-not-reachable', describe(broken55b));

      // ---------------------------------------------------------------- broken fixture: 56
      await open(page, '56-theme.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-page]').style.background = '#ffffff';
      });
      const broken56 = await assert56(page, undefined);
      assert.equal(
        broken56.ok,
        false,
        `56 with a white page in every theme must FAIL\n${describe(broken56)}`,
      );
      assert.equal(broken56.signature, '56.page-white', describe(broken56));

      // ---------------------------------------------------------------- broken fixture: 57
      await open(page, '57-menus.html');
      await page.evaluate(() => {
        // Esc closes but does NOT return focus to the trigger (the older behavior).
        document.addEventListener(
          'keydown',
          (event) => {
            if (event.key !== 'Escape') return;
            const menu = document.getElementById('u57-menu');
            if (menu === null || menu.hidden) return;
            event.stopImmediatePropagation();
            event.preventDefault();
            menu.hidden = true;
            for (const trigger of document.querySelectorAll(
              '[aria-haspopup="menu"][aria-expanded="true"]',
            )) {
              trigger.setAttribute('aria-expanded', 'false');
            }
          },
          true,
        );
      });
      const broken57 = await assert57(page, undefined);
      assert.equal(
        broken57.ok,
        false,
        `57 with Esc that does not return focus must FAIL\n${describe(broken57)}`,
      );
      assert.equal(broken57.signature, '57.esc-noop', describe(broken57));

      // ---------------------------------------------------------------- broken fixture: 58
      // (a) A non-interactive bar: the node is cloned (event listeners are not copied) -> click/drag
      // and keyboard do nothing.
      await open(page, '58-track.html');
      await page.evaluate(() => {
        const track = document.querySelector('[data-bs-progress-track]');
        track.replaceWith(track.cloneNode(true));
      });
      const broken58 = await assert58(page, undefined);
      assert.equal(broken58.ok, false, `58 without handlers must FAIL\n${describe(broken58)}`);
      assert.equal(broken58.signature, '58.track-inert', describe(broken58));

      // (b) Interaction works but the role is not slider -> the aria claim (`58.aria`).
      await open(page, '58-track.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-progress-track]').setAttribute('role', 'progressbar');
      });
      const broken58a = await assert58(page, undefined);
      assert.equal(
        broken58a.ok,
        false,
        `58 with role=progressbar must FAIL\n${describe(broken58a)}`,
      );
      assert.equal(broken58a.signature, '58.aria', describe(broken58a));

      // (c) The hit area is 8 css px -> the target claim (`58.target`).
      await open(page, '58-track.html');
      await page.evaluate(() => {
        const style = document.createElement('style');
        style.textContent = '.rd-track::after{content:none}';
        document.head.appendChild(style);
      });
      const broken58t = await assert58(page, undefined);
      assert.equal(
        broken58t.ok,
        false,
        `58 with an 8px hit area must FAIL\n${describe(broken58t)}`,
      );
      assert.equal(broken58t.signature, '58.target', describe(broken58t));

      // (d) There is no page indicator -> a measurement setup error (`error:selector`), not a product red.
      await open(page, '58-track.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-page-readout]').remove();
      });
      const broken58r = await assert58(page, undefined);
      assert.equal(
        broken58r.ok,
        false,
        `58 without a page readout must FAIL\n${describe(broken58r)}`,
      );
      assert.equal(broken58r.signature, 'error:selector', describe(broken58r));

      // (e) `aria-valuetext` is EXTRA information: its absence must PASS (only role + aria-valuenow are required).
      await open(page, '58-track.html');
      await page.evaluate(() => {
        const track = document.querySelector('[data-bs-progress-track]');
        track.removeAttribute('aria-valuetext');
        const originalSet = track.setAttribute.bind(track);
        track.setAttribute = (name, value) => {
          if (name !== 'aria-valuetext') originalSet(name, value);
        };
      });
      const pass58v = await assert58(page, undefined);
      assertPass(pass58v, '58');
      assert.equal(
        pass58v.claims.find((claim) => claim.signature === '58.aria').ok,
        true,
        `58 must accept a missing aria-valuetext\n${describe(pass58v)}`,
      );

      // (f) No `aria-valuenow` -> the aria claim (`58.aria`); interaction is measured with the page indicator.
      await open(page, '58-track.html');
      await page.evaluate(() => {
        const track = document.querySelector('[data-bs-progress-track]');
        track.removeAttribute('aria-valuenow');
        // The fixture writes aria-valuenow back on every page change; block the write in the mutation.
        const originalSet = track.setAttribute.bind(track);
        track.setAttribute = (name, value) => {
          if (name !== 'aria-valuenow') originalSet(name, value);
        };
      });
      const broken58n = await assert58(page, undefined);
      assert.equal(
        broken58n.ok,
        false,
        `58 without aria-valuenow must FAIL\n${describe(broken58n)}`,
      );
      assert.equal(broken58n.signature, '58.aria', describe(broken58n));

      // ---------------------------------------------------------------- broken fixture: 59
      // (a) A placeholder screen opens (Notes-like) -> `59.placeholder-reachable`.
      await open(page, '59-sidebar.html', '?placeholder=1');
      const broken59p = await assert59(page, undefined);
      assert.equal(
        broken59p.ok,
        false,
        `59 with a reachable placeholder must FAIL\n${describe(broken59p)}`,
      );
      assert.equal(broken59p.signature, '59.placeholder-reachable', describe(broken59p));

      // (b) A hidden view address does not redirect -> `59.placeholder-reachable`.
      await open(page, '59-sidebar.html', '?noredirect=1');
      const broken59h = await assert59(page, undefined);
      assert.equal(
        broken59h.ok,
        false,
        `59 with an unredirected hidden view must FAIL\n${describe(broken59h)}`,
      );
      assert.equal(broken59h.signature, '59.placeholder-reachable', describe(broken59h));

      // (c) Visible development wording -> `59.dev-wording`.
      await open(page, '59-sidebar.html', '?wording=1');
      const broken59w = await assert59(page, undefined);
      assert.equal(
        broken59w.ok,
        false,
        `59 with visible development wording must FAIL\n${describe(broken59w)}`,
      );
      assert.equal(broken59w.signature, '59.dev-wording', describe(broken59w));

      // (d) The lamp overlaps the cloned items -> `59.decor-overlap-clones`.
      await open(page, '59-sidebar.html', '?decor=overlap');
      const broken59d = await assert59(page, undefined);
      assert.equal(
        broken59d.ok,
        false,
        `59 with a decor covering the cloned items must FAIL\n${describe(broken59d)}`,
      );
      assert.equal(broken59d.signature, '59.decor-overlap-clones', describe(broken59d));

      // (e) The list is CLIPPED at 8 items and cannot scroll (`overflow-y: hidden`) ->
      // `59.decor-overlap-clones`. The invariant is not overflow but the clipped content being unreachable;
      // since html does not overflow the red comes from scrollability, NOT from `htmlOverflow`.
      // Only the clone claim is measured: a clipped list cannot be clicked in `claimItems`, so
      // `assert59` would fall to the item signature in this case rather than the product's overflow signature.
      await open(page, '59-sidebar.html', '?overflow=1');
      const broken59o = await assert59Clones(page, undefined);
      assert.equal(
        broken59o.ok,
        false,
        `59 with a clipped, unscrollable nav list must FAIL\n${describe(broken59o)}`,
      );
      assert.equal(broken59o.signature, '59.decor-overlap-clones', describe(broken59o));
      const overflowCase59 = broken59o.claims[0]?.examined.cases[0];
      assert.equal(
        overflowCase59?.htmlOverflow,
        false,
        `59 unscrollable clipping must not be blamed on html overflow\n${JSON.stringify(overflowCase59)}`,
      );
      assert.equal(
        overflowCase59?.navlistScrollable,
        false,
        `59 unscrollable clipping must fail the scrollability check\n${JSON.stringify(overflowCase59)}`,
      );

      // (f) A SETUP error: when the list is removed from the DOM the clone claim does NOT produce a product red.
      await open(page, '59-sidebar.html');
      await page.evaluate(() => {
        document.querySelector('.bs-navlist').remove();
      });
      const broken59setup = await assert59Clones(page, undefined);
      assert.equal(broken59setup.ok, false, describe(broken59setup));
      assert.notEqual(
        broken59setup.signature,
        '59.decor-overlap-clones',
        `59 setup failure must not borrow the product red\n${describe(broken59setup)}`,
      );
      assert.match(broken59setup.signature, /^59\.precondition$/, describe(broken59setup));

      // (g) The HTML overflows (a block taller than the viewport is added) -> `59.decor-overlap-clones`:
      // the invariant's MAIN red is html overflow; scrollability stays GREEN here.
      await open(page, '59-sidebar.html');
      await page.evaluate(() => {
        const spill = document.createElement('div');
        spill.style.height = '200vh';
        document.body.appendChild(spill);
      });
      const broken59html = await assert59Clones(page, undefined);
      assert.equal(
        broken59html.ok,
        false,
        `59 with html overflow must FAIL\n${describe(broken59html)}`,
      );
      assert.equal(broken59html.signature, '59.decor-overlap-clones', describe(broken59html));
      const htmlCase59 = broken59html.examined.cases[0];
      assert.equal(
        htmlCase59?.htmlOverflow,
        true,
        `59 html spill must be reported as htmlOverflow\n${JSON.stringify(htmlCase59)}`,
      );
      assert.equal(
        htmlCase59?.navlistScrollable,
        true,
        `59 html spill red must not be blamed on scrollability\n${JSON.stringify(htmlCase59)}`,
      );
    } finally {
      await browser.close();
    }
  },
);

// 60-65 are SEPARATE test()s: even if 59 is red the empty-library mutations run and prove that they ran
// (in a single block 59's first assert never reached 60).
depTest(
  'playwright-core',
  'U0.4 positive controls: steps 60-65 claims PASS on fixtures and FAIL by signature when broken',
  async () => {
    const browser = await launchHeadless({ scrollbars: 'hide' });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

      // ---------------------------------------------------------------- broken fixture: 60
      // (a) The scene does not fit the column (4x wide) -> `60.art-visible-quarter`.
      await open(page, '60-empty.html');
      await page.evaluate(() => {
        const scene = document.querySelector('[data-bs-scene]');
        scene.style.width = 'calc(var(--bs-px) * 384)';
        scene.style.height = 'calc(var(--bs-px) * 256)';
        scene.style.left = '0';
        scene.style.top = '0';
      });
      const broken60a = await assert60(page, undefined);
      assert.equal(
        broken60a.ok,
        false,
        `60 with a cropped diorama must FAIL\n${describe(broken60a)}`,
      );
      assert.equal(broken60a.signature, '60.art-visible-quarter', describe(broken60a));

      // (b) The hearth strip is squashed (300x28) -> `60.invite-squash`.
      await open(page, '60-empty.html');
      await page.evaluate(() => {
        const art = document.querySelector('[data-bs-invite-art]');
        art.style.aspectRatio = 'auto';
        art.style.width = '300px';
        art.style.height = '28px';
      });
      const broken60i = await assert60(page, undefined);
      assert.equal(
        broken60i.ok,
        false,
        `60 with a squashed invite strip must FAIL\n${describe(broken60i)}`,
      );
      assert.equal(broken60i.signature, '60.invite-squash', describe(broken60i));

      // (c) The diorama is ABSENT in the full layout -> the required geometry could not be measured (`60.art-visible-quarter`).
      await open(page, '60-empty.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-diorama]').remove();
      });
      const broken60z = await assert60(page, undefined);
      assert.equal(
        broken60z.ok,
        false,
        `60 without a diorama at full layout must FAIL\n${describe(broken60z)}`,
      );
      assert.equal(broken60z.signature, '60.art-visible-quarter', describe(broken60z));

      // (d) A flat-color scene: the geometry is 100% visible but there is no paint in the screenshot -> the same signature.
      await open(page, '60-empty.html');
      await page.evaluate(() => {
        const scene = document.querySelector('[data-bs-scene]');
        scene.style.backgroundImage = 'none';
        scene.style.backgroundColor = '#3a2a18';
      });
      const broken60p = await assert60(page, undefined);
      assert.equal(
        broken60p.ok,
        false,
        `60 with a flat unpainted scene must FAIL\n${describe(broken60p)}`,
      );
      assert.equal(broken60p.signature, '60.art-visible-quarter', describe(broken60p));

      // ---------------------------------------------------------------- broken fixture: 61
      // (a) A visible "Last read" on a fresh card -> `61.last-read-fresh`.
      await open(page, '61-card.html');
      await page.evaluate(() => {
        const plate = document.querySelector('.bs-bk-plate');
        const last = document.createElement('span');
        last.className = 'bs-bk-last';
        last.textContent = 'Last read today';
        plate.appendChild(last);
      });
      const broken61a = await assert61(page, undefined);
      assert.equal(
        broken61a.ok,
        false,
        `61 with Last read on a fresh card must FAIL\n${describe(broken61a)}`,
      );
      assert.equal(broken61a.signature, '61.last-read-fresh', describe(broken61a));

      // (b) An empty second line reserves space -> `61.last-read-fresh`.
      await open(page, '61-card.html');
      await page.evaluate(() => {
        const plate = document.querySelector('.bs-bk-plate');
        const author = document.createElement('span');
        author.className = 'bs-bk-author';
        author.style.height = '20px';
        plate.appendChild(author);
      });
      const broken61b = await assert61(page, undefined);
      assert.equal(
        broken61b.ok,
        false,
        `61 with a reserved empty second line must FAIL\n${describe(broken61b)}`,
      );
      assert.equal(broken61b.signature, '61.last-read-fresh', describe(broken61b));

      // ---------------------------------------------------------------- broken fixture: 62
      await open(page, '62-remove.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-card-remove]').remove();
      });
      const broken62a = await assert62(page, undefined);
      assert.equal(
        broken62a.ok,
        false,
        `62 without the remove item must FAIL\n${describe(broken62a)}`,
      );
      assert.equal(broken62a.signature, '62.no-remove-item', describe(broken62a));

      await open(page, '62-remove.html');
      await page.evaluate(() => {
        document.querySelector('[data-bs-toast-undo]').remove();
      });
      const broken62b = await assert62(page, undefined);
      assert.equal(
        broken62b.ok,
        false,
        `62 without the Undo button must FAIL\n${describe(broken62b)}`,
      );
      assert.equal(broken62b.signature, '62.undo-missing', describe(broken62b));

      await open(page, '62-remove.html');
      await page.evaluate(() => {
        window.__u62.lossyReadd = true;
      });
      const broken62c = await assert62(page, undefined);
      assert.equal(broken62c.ok, false, `62 with a lossy re-add must FAIL\n${describe(broken62c)}`);
      assert.equal(broken62c.signature, '62.readd-lost-notes', describe(broken62c));

      // ---------------------------------------------------------------- broken fixture: 63
      await open(page, '63-quiet.html');
      await page.evaluate(() => {
        window.__u63.quiet = false;
      });
      const broken63 = await assert63(page, undefined);
      assert.equal(
        broken63.ok,
        false,
        `63 with quiet chrome disabled must FAIL\n${describe(broken63)}`,
      );
      assert.equal(broken63.signature, '63.toolbar-never-hides', describe(broken63));

      // ---------------------------------------------------------------- broken fixture: 64
      await open(page, '64-amb.html');
      await page.evaluate(() => {
        document.querySelector('[data-act="amb"]').remove();
      });
      const broken64 = await assert64(page, undefined);
      assert.equal(
        broken64.ok,
        false,
        `64 without the ambience control must FAIL\n${describe(broken64)}`,
      );
      assert.equal(broken64.signature, '64.no-amb-control', describe(broken64));

      // ---------------------------------------------------------------- broken fixture: 65
      await open(page, '65-focus.html');
      await page.evaluate(() => {
        document.querySelector('[data-act="focus"]').remove();
      });
      const broken65 = await assert65(page, undefined);
      assert.equal(
        broken65.ok,
        false,
        `65 without the focus control must FAIL\n${describe(broken65)}`,
      );
      assert.equal(broken65.signature, '65.no-focus-control', describe(broken65));
    } finally {
      await browser.close();
    }
  },
);
