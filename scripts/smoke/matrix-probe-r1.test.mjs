// probeClickEffects behaviour (hover baseline, live/aria noise, full restore, deny list, truncation) against a scripted
// fake page. Dependency-free.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as matrix from './matrix.mjs';

const rect = (x, y, w, h) => ({ x, y, w, h });

function fakeWorld(targets) {
  const world = {
    url: 'app://reader',
    nodes: [],
    aria: {},
    live: {},
    full: 'false:1000x800',
    root: 'a',
    active: 'body',
    hovered: null,
    clicks: [],
    presses: [],
    ticks: 0,
    targets,
  };
  const snapshot = (n) => {
    if (world.tick) world.tick(world);
    const hoverNodes = world.hovered?.hoverTip ? [world.hovered.hoverTip] : [];
    return {
      url: world.url,
      viewport: { w: 1000, h: 800 },
      targets: world.targets.map((t, index) => ({
        index,
        selector: t.selector,
        rect: t.rect,
        ariaLabel: t.ariaLabel ?? '',
        title: '',
        hasText: false,
        nativeDisabled: Boolean(t.disabled),
        visible: t.visible !== false,
        nav: t.nav === true,
        href: t.href ?? '',
        navTarget: t.navTarget ?? '',
      })),
      nodes: [...world.nodes, ...hoverNodes].map((x) => ({ ...x })),
      aria: { ...world.aria },
      live: { ...world.live },
      active: world.active,
      activeIsTarget: n !== undefined && n !== null && world.active === world.targets[n]?.selector,
      full: world.full,
      rootData: world.root,
    };
  };
  const hit = (x, y) =>
    world.targets.find(
      (t) => x >= t.rect.x && x <= t.rect.x + t.rect.w && y >= t.rect.y && y <= t.rect.y + t.rect.h,
    );
  const page = {
    async evaluate(fn, arg) {
      if (fn.name === 'probePage') return snapshot(arg?.target);
      if (fn.name === 'blurActive') {
        world.active = 'body';
        return undefined;
      }
      throw new Error(`unexpected evaluate ${fn.name}`);
    },
    mouse: {
      async move(x, y) {
        world.hovered = hit(x, y) ?? null;
      },
      async click(x, y) {
        world.clicks.push([x, y]);
        hit(x, y)?.onClick?.(world);
      },
    },
    keyboard: {
      async press(key) {
        world.presses.push(key);
        if (key === 'Escape') for (const t of world.targets) t.onEscape?.(world);
      },
    },
    async goBack() {
      world.url = 'app://reader';
    },
  };
  return { world, page };
}
const tgt = (selector, x, over = {}) => ({
  selector,
  rect: rect(x, 0, 24, 24),
  ariaLabel: selector,
  ...over,
});
const base = {
  shot: async () => Buffer.from('x'),
  pixelRatio: async () => 0,
  nap: async () => {},
  waitMs: 120,
  pollMs: 40,
};

test('R1 M5: a hover tooltip that is already there when the click lands is not an effect; the dead button stays inert-click', async () => {
  const tip = { key: 'div.tip@1,1', text: 'Zoom in', rect: rect(0, 30, 60, 16) };
  const { page } = fakeWorld([tgt('button.zin', 0, { ariaLabel: 'Zoom in', hoverTip: tip })]);
  const out = await matrix.probeClickEffects({ page, ...base });
  assert.equal(out.probes[0].domChanged, false);
  assert.equal(out.probes[0].hintShown, false);
  assert.deepEqual(
    matrix.clickHasEffect(out.probes).findings.map((f) => f.signature),
    ['click-has-effect.inert-click'],
  );
});

test('R1 M5: a working button with a hover tooltip repeating its label is not flagged by inert-hint', async () => {
  const tip = { key: 'div.tip@1,1', text: 'Highlight', rect: rect(0, 30, 60, 16) };
  const { page } = fakeWorld([
    tgt('button.hl', 0, {
      ariaLabel: 'Highlight',
      hoverTip: tip,
      onClick: (w) => {
        w.aria['mark#0'] = 'aria-pressed=true';
      },
      onEscape: (w) => {
        delete w.aria['mark#0'];
      },
    }),
  ]);
  const out = await matrix.probeClickEffects({ page, ...base });
  assert.equal(out.aborted, null);
  assert.equal(out.probes[0].ariaChanged, true);
  assert.equal(matrix.inertHint(out.probes).findings.length, 0);
});

test('R1 M6: a ticking live region or aria value is noise: an inert button next to it stays inert-click', async () => {
  const { world, page } = fakeWorld([tgt('button.dead', 0)]);
  world.tick = (w) => {
    w.ticks += 1;
    w.live['status#0'] = `elapsed ${w.ticks}`;
    w.aria['timer#0'] = `aria-valuenow=${w.ticks}`;
  };
  const out = await matrix.probeClickEffects({ page, ...base });
  assert.equal(out.probes[0].liveChanged, false);
  assert.equal(out.probes[0].ariaChanged, false);
  assert.equal(matrix.clickHasEffect(out.probes).findings.length, 1);
});

test('R1 M7: fullscreen is restored (second click) and reported as an effect; a stuck fullscreen aborts the run', async () => {
  const toggle = (w) => {
    w.full = w.full.startsWith('true') ? 'false:1000x800' : 'true:1920x1080';
  };
  const ok = fakeWorld([tgt('button.full', 0, { onClick: toggle }), tgt('button.next', 40)]);
  const out = await matrix.probeClickEffects({ page: ok.page, ...base });
  assert.equal(out.aborted, null);
  assert.equal(out.probes[0].fullscreenChanged, true);
  assert.equal(ok.world.full, 'false:1000x800');
  const stuck = fakeWorld([
    tgt('button.full', 0, {
      onClick: (w) => {
        w.full = 'true:1920x1080';
      },
    }),
    tgt('button.next', 40),
  ]);
  const aborted = await matrix.probeClickEffects({ page: stuck.page, ...base });
  assert.match(aborted.aborted ?? '', /button\.full/);
});

test('R1 M7: a reading-theme cycle is an effect and is cycled back before the next control is probed', async () => {
  const cycle = (w) => {
    w.root = { a: 'b', b: 'c', c: 'a' }[w.root];
  };
  const { world, page } = fakeWorld([
    tgt('button.rt', 0, { onClick: cycle }),
    tgt('button.next', 40),
  ]);
  const out = await matrix.probeClickEffects({ page, ...base });
  assert.equal(out.aborted, null);
  assert.equal(out.probes[0].themeChanged, true);
  assert.equal(world.root, 'a', 'theme restored');
  assert.equal(matrix.clickHasEffect(out.probes).findings.length, 1, 'only button.next is dead');
});

test('U0.5b: a control that closes leaves off dataset markers (=0 / []): the state still restores', async () => {
  const EMPTY = JSON.stringify([[], []]);
  const ON = JSON.stringify([[['bsSearchOpen', '1']], []]);
  // The close leaves the flag at '0' and also writes empty-list markers (clearSearch).
  const OFF = JSON.stringify([
    [
      ['bsSearchOpen', '0'],
      ['bsSearchTerms', '[]'],
      ['bsSearchCounts', '[]'],
      ['bsSearchQuery', ''],
    ],
    [],
  ]);
  const { world, page } = fakeWorld([
    tgt('button.search', 0, {
      onClick: (w) => {
        w.root = ON;
        w.nodes.push({ key: 'div.panel@1,1', text: 'Search', rect: rect(0, 30, 80, 40) });
      },
      onEscape: (w) => {
        w.root = OFF;
        w.nodes = w.nodes.filter((n) => n.key !== 'div.panel@1,1');
      },
    }),
    tgt('button.next', 40),
  ]);
  world.root = EMPTY;
  const out = await matrix.probeClickEffects({ page, ...base });
  // A closed flag ('0') and a key that is absent are the same state: the restore succeeds, the run is not cut.
  assert.equal(out.aborted, null);
  assert.equal(out.probes[0].themeChanged, true);
  assert.equal(matrix.clickHasEffect(out.probes).findings.length, 1, 'only button.next is dead');
});

test('R1 M17: destructive-looking controls are never clicked and are not examined', async () => {
  const { world, page } = fakeWorld([
    tgt('button.del', 0, { ariaLabel: 'Delete book', onClick: (w) => w.clicks.push('boom') }),
    tgt('button.ok', 40),
  ]);
  const out = await matrix.probeClickEffects({ page, ...base });
  assert.equal(out.probes[0].skipped, 'denied');
  assert.equal(world.clicks.filter((c) => c === 'boom').length, 0);
  assert.equal(matrix.clickHasEffect(out.probes).examined, 1);
});

test('R1 M16: more targets than maxTargets reports truncated (the rule must then be unmeasured)', async () => {
  const { page } = fakeWorld([tgt('button.a', 0), tgt('button.b', 40), tgt('button.c', 80)]);
  const out = await matrix.probeClickEffects({ page, ...base, maxTargets: 2 });
  assert.equal(out.truncated, true);
  assert.equal(out.probes.length, 2);
  const { rules } = matrix.classifyControls({ probes: out.probes, probesTruncated: true }, {});
  assert.equal(rules['click-has-effect'].skipped, 'truncated');
});

test('hover-chrome: a tooltip left over from the previous probe that is gone after this probe is not "could not restore"', async () => {
  const lingering = { key: 'div.bs-tooltip@207,16', text: 'Search', rect: rect(200, 30, 60, 16) };
  const { world, page } = fakeWorld([
    tgt('button.hl', 0, {
      ariaLabel: 'Highlight',
      onClick: (w) => {
        // The click moves the cursor: the bubble left over from the previous probe disappears (not persistent state, hover chrome).
        w.nodes = w.nodes.filter((n) => !n.key.startsWith('div.bs-tooltip@'));
      },
    }),
  ]);
  world.nodes = [lingering];
  const out = await matrix.probeClickEffects({ page, ...base });
  assert.equal(out.aborted, null);
  assert.equal(out.probes.length, 1);
});

test('hover-chrome: a real node that disappears and stays gone is still "could not restore"', async () => {
  const panel = { key: 'div.bs-panel@10,10', text: 'Panel', rect: rect(0, 40, 100, 100) };
  const { world, page } = fakeWorld([
    tgt('button.close', 0, {
      ariaLabel: 'Close',
      onClick: (w) => {
        w.nodes = w.nodes.filter((n) => n.key !== 'div.bs-panel@10,10');
      },
    }),
  ]);
  world.nodes = [panel];
  const out = await matrix.probeClickEffects({ page, ...base });
  assert.match(out.aborted ?? '', /could not restore/);
});
