// Every Major/Medium finding of the independent review has a test that fails on the earlier code.
// Pure decision functions only (the in-page collectors have their own browser test file). Dependency-free.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as matrix from './matrix.mjs';

function solid(width, height, [r, g, b, a = 255] = [0, 0, 0]) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set([r, g, b, a], i * 4);
  return { width, height, data };
}
function paint(img, { x, y, w, h }, [r, g, b, a = 255]) {
  for (let yy = y; yy < y + h; yy += 1) {
    for (let xx = x; xx < x + w; xx += 1) img.data.set([r, g, b, a], (yy * img.width + xx) * 4);
  }
  return img;
}
const rect = (x, y, w, h) => ({ x, y, w, h });
const visible = { visibility: 'visible', opacity: 1, inert: false };
const WHITE = [240, 240, 240];
const labelled = (over = {}) => ({
  selector: 'button.close',
  tag: 'button',
  role: null,
  rect: rect(10, 10, 24, 24),
  hasText: false,
  ariaLabel: 'Close search',
  state: visible,
  pointerEvents: 'auto',
  ...over,
});
const own = (selector = 'button.close') => ({ selector, own: true, state: visible, painted: true });
const cover = (selector, over = {}) => ({
  selector,
  own: false,
  pointerEventsNone: false,
  painted: true,
  state: visible,
  overlay: { intentional: false, rootContainsSelf: false },
  ...over,
});
const stackItem = (stack, over = {}) => ({
  i: 0,
  selector: 'button.close',
  rect: rect(100, 100, 24, 24),
  state: visible,
  ancestors: [],
  stacks: [{ point: 'c', stack }],
  ...over,
});

// ---------------------------------------------------------------- painted covers

test('R1 M1: a painted pointer-events:none veil over a control is a cover (visual block)', () => {
  const out = matrix.rectOverlap([
    stackItem([cover('div.veil', { pointerEventsNone: true, painted: true }), own()]),
  ]);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].signature, 'rect-overlap.covered');
});

test('R1 M1: an invisible opacity:0 interceptor that still takes clicks is a cover; opacity:0 + pointer-events:none is nothing', () => {
  const ghost = cover('div.ghost', { state: { ...visible, opacity: 0 } });
  assert.equal(matrix.rectOverlap([stackItem([ghost, own()])]).findings.length, 1);
  const inert = cover('div.ghost', {
    state: { ...visible, opacity: 0 },
    pointerEventsNone: true,
    painted: false,
  });
  assert.equal(matrix.rectOverlap([stackItem([inert, own()])]).findings.length, 0);
});

test('R1 M1: transparent pointer-events:none wrappers are looked through; an unpainted wrapper that takes clicks is a cover', () => {
  const wrapper = cover('div.layer', { pointerEventsNone: true, painted: false });
  assert.equal(matrix.rectOverlap([stackItem([wrapper, own()])]).findings.length, 0);
  const blocker = cover('div.blocker', { pointerEventsNone: false, painted: false });
  assert.equal(matrix.rectOverlap([stackItem([blocker, own()])]).findings.length, 1);
  // visibility:hidden and inert elements are never hit-testable.
  const hidden = cover('div.x', { state: { ...visible, visibility: 'hidden' } });
  assert.equal(matrix.rectOverlap([stackItem([hidden, own()])]).findings.length, 0);
});

// ---------------------------------------------------------------- several points and non-interactive targets

test('R1 M9: a control covered at a corner (visible centre) is a finding; the finding names the point', () => {
  const item = stackItem([own()], {
    stacks: [
      { point: 'c', stack: [own()] },
      { point: 'tl', stack: [cover('div.panel'), own()] },
    ],
  });
  const out = matrix.rectOverlap([item]);
  assert.equal(out.findings.length, 1);
  assert.match(out.findings[0].detail, /tl/);
});

test('R1 M9: a non-interactive header covered by a panel is measured (U14) and never compared as an interactive sibling', () => {
  const header = stackItem([cover('div.bs-rd-find'), own('h2.chapter')], {
    i: 5,
    selector: 'h2.chapter',
    interactive: false,
  });
  const button = stackItem([own()], { i: 6, rect: header.rect });
  const out = matrix.rectOverlap([header, button]);
  assert.deepEqual(
    out.findings.map((f) => [f.selector, f.signature]),
    [['h2.chapter', 'rect-overlap.covered']],
  );
});

// ---------------------------------------------------------------- layers

test('R1 M11: controls outside an open modal layer are not covered by its backdrop; controls inside it still are', () => {
  const backdrop = cover('div.backdrop');
  const outside = stackItem([backdrop, own()], { modalOutside: true });
  assert.equal(matrix.rectOverlap([outside]).findings.length, 0);
  const insideCovered = stackItem(
    [cover('div.sheet', { overlay: { intentional: true, rootContainsSelf: true } }), own()],
    { modalOutside: false },
  );
  assert.equal(matrix.rectOverlap([insideCovered]).findings.length, 1);
});

test('R1 M11: sibling overlap is exempt between an item inside an open layer and one outside it, not within one layer', () => {
  const a = stackItem([own()], {
    i: 0,
    selector: 'button.a',
    rect: rect(0, 0, 40, 40),
    layerId: null,
  });
  const b = stackItem([own()], {
    i: 1,
    selector: 'li.item',
    rect: rect(10, 10, 40, 40),
    layerId: 0,
  });
  assert.equal(matrix.rectOverlap([a, b]).findings.length, 0);
  const c = stackItem([own()], {
    i: 2,
    selector: 'li.item2',
    rect: rect(20, 20, 40, 40),
    layerId: 0,
  });
  assert.equal(matrix.rectOverlap([b, c]).findings.length, 1);
});

test('R1 M11: siblings in one control group (card link + corner button, toolbar) are by design; the same overlap across groups is a finding', () => {
  const a = stackItem([own()], {
    i: 0,
    selector: 'a.card',
    rect: rect(0, 0, 100, 100),
    group: 'card1',
  });
  const b = stackItem([own()], {
    i: 1,
    selector: 'button.more',
    rect: rect(70, 5, 24, 24),
    group: 'card1',
  });
  assert.equal(matrix.rectOverlap([a, b]).findings.length, 0);
  const c = stackItem([own()], {
    i: 1,
    selector: 'button.more',
    rect: rect(70, 5, 24, 24),
    group: 'card2',
  });
  assert.equal(matrix.rectOverlap([a, c]).findings.length, 1);
  // A control actually being covered is caught by the hit test inside the group too.
  const covered = stackItem([cover('button.more'), own('a.card')], {
    i: 0,
    selector: 'a.card',
    rect: rect(0, 0, 100, 100),
    group: 'card1',
  });
  assert.equal(matrix.rectOverlap([covered, b]).findings.length, 1);
});

test('R1 art: an unmarked background image (cover thumbnail, decoration) is judged on what an ancestor or the viewport takes away, not on its own box', () => {
  const cover = {
    selector: 'span.bs-bk-cover',
    kind: 'bg',
    box: rect(0, 0, 100, 150),
    padBox: rect(0, 0, 100, 150),
    natural: { w: 400, h: 400 },
    bgSize: 'cover',
    bgPosition: '50% 50%',
    bgRepeat: 'no-repeat',
    clips: [],
    viewport: { w: 1000, h: 1000 },
    state: visible,
  };
  assert.equal(matrix.deriveArtItem(cover).imageRectVisibleFraction, 1);
  // Marked art keeps the whole-image measure.
  assert.ok(matrix.deriveArtItem({ ...cover, designated: true }).imageRectVisibleFraction < 0.8);
  // A real outside clip still counts for unmarked art.
  const clipped = matrix.deriveArtItem({ ...cover, clips: [rect(0, 0, 100, 40)] });
  assert.ok(clipped.imageRectVisibleFraction < 0.5);
});

test('R1 art: art inside a scrollable ancestor is not "cropped" by the viewport (scrolling brings it in)', () => {
  const below = {
    selector: 'span.bs-bk-cover~9',
    kind: 'bg',
    box: rect(0, 1200, 100, 150),
    padBox: rect(0, 1200, 100, 150),
    natural: { w: 100, h: 150 },
    bgSize: '100% 100%',
    bgPosition: '0% 0%',
    bgRepeat: 'no-repeat',
    clips: [],
    viewport: { w: 1000, h: 800 },
    state: visible,
  };
  assert.equal(matrix.deriveArtItem(below).imageRectVisibleFraction, 0);
  assert.equal(matrix.deriveArtItem({ ...below, scrollable: true }).imageRectVisibleFraction, 1);
});

test('R1 art: pixel evidence is only collected for marked art (decorations with filters/opacity are not pixel-judged)', () => {
  const raw = {
    selector: 'span.bs-lib-glow',
    kind: 'bg',
    url: '/art/glow.png',
    box: rect(0, 0, 200, 200),
    padBox: rect(0, 0, 200, 200),
    natural: { w: 200, h: 200 },
    bgSize: '100% 100%',
    bgPosition: '0% 0%',
    bgRepeat: 'no-repeat',
    clips: [],
    viewport: { w: 300, h: 300 },
    state: visible,
  };
  const shot = solid(300, 300, [250, 0, 0]);
  const src = solid(200, 200, [0, 0, 250]);
  const plain = matrix.classifyControls(
    { arts: [raw] },
    { shot, dsf: 1, sources: { '/art/glow.png': src } },
  ).rules;
  assert.deepEqual(plain['art-visible'].findings, []);
  assert.equal(plain['art-visible'].skipped, undefined);
  const marked = matrix.classifyControls(
    { arts: [{ ...raw, designated: true, expectedDeclared: true }] },
    { shot, dsf: 1, sources: { '/art/glow.png': src } },
  ).rules;
  assert.equal(marked['art-visible'].findings[0].signature, 'art-visible.pixel-mismatch');
});

test('R1 M12: bare role=status / role=tooltip is no longer an exemption (a permanent bar cannot hide behind it)', () => {
  for (const role of ['status', 'tooltip']) {
    const out = matrix.rectOverlap([
      stackItem([
        cover('div.bar', { overlay: { intentional: false, role, rootContainsSelf: false } }),
        own(),
      ]),
    ]);
    assert.equal(out.findings.length, 1, role);
  }
  for (const role of ['menu', 'listbox', 'dialog']) {
    const out = matrix.rectOverlap([
      stackItem([
        cover('div.l', { overlay: { intentional: true, role, rootContainsSelf: false } }),
        own(),
      ]),
    ]);
    assert.equal(out.findings.length, 0, role);
  }
});

test('R1 m1: rect-overlap examined counts only controls that were actually hit-tested (or compared as siblings)', () => {
  const noStack = { i: 0, selector: 'a', rect: rect(0, 0, 10, 10), state: visible, ancestors: [] };
  assert.equal(matrix.rectOverlap([noStack]).examined, 0);
  assert.equal(matrix.rectOverlap([stackItem([own()])]).examined, 1);
});

// ---------------------------------------------------------------- blank-control

test('R1 M2: a 2-10% opacity glyph (contrast below 3:1) fails even though it is a second colour', () => {
  for (const glyph of [
    [236, 236, 236],
    [233, 233, 233],
    [228, 228, 228],
    [215, 215, 215],
  ]) {
    const shot = solid(100, 100, WHITE);
    for (let y = 16; y < 28; y += 1)
      for (let x = 16; x < 28; x += 1) if ((x + y) % 2 === 0) paint(shot, rect(x, y, 1, 1), glyph);
    const out = matrix.blankControl([labelled()], shot, { dsf: 1 });
    assert.equal(out.findings.length, 1, `glyph ${glyph}`);
    assert.equal(out.findings[0].signature, 'blank-control.empty-glyph');
  }
});

test('R1 M2: a glyph at 3:1 or better passes; the single-colour rule is a subset', () => {
  const shot = paint(solid(100, 100, WHITE), rect(18, 18, 8, 8), [120, 120, 120]);
  assert.equal(matrix.blankControl([labelled()], shot, { dsf: 1 }).findings.length, 0);
  assert.equal(
    matrix.blankControl([labelled()], solid(100, 100, WHITE), { dsf: 1 }).findings.length,
    1,
  );
});

test('R1 M2: a swatch (declared solid colour chip) is fine when it stands out from the ring around it, blank when it does not', () => {
  const chip = paint(solid(100, 100, WHITE), rect(10, 10, 24, 24), [200, 60, 60]);
  assert.equal(
    matrix.blankControl([labelled({ swatch: true })], chip, { dsf: 1 }).findings.length,
    0,
  );
  const invisible = solid(100, 100, WHITE);
  assert.equal(
    matrix.blankControl([labelled({ swatch: true })], invisible, { dsf: 1 }).findings.length,
    1,
  );
  // Undeclared solid chip is still blank (no free pass).
  assert.equal(matrix.blankControl([labelled()], chip, { dsf: 1 }).findings.length, 1);
});

test('R1 M2: a disabled control is judged by the other rules, not by glyph contrast', () => {
  const out = matrix.blankControl([labelled({ nativeDisabled: true })], solid(100, 100, WHITE), {
    dsf: 1,
  });
  assert.equal(out.findings.length, 0);
});

test('R1 M3: an opacity:0 control that still takes clicks is reported (blank-control.invisible); visibility:hidden / inert / pointer-events:none are not', () => {
  const shot = solid(100, 100, WHITE);
  const ghost = matrix.blankControl([labelled({ state: { ...visible, opacity: 0 } })], shot, {
    dsf: 1,
  });
  assert.equal(ghost.examined, 1);
  assert.equal(ghost.findings[0].signature, 'blank-control.invisible');
  for (const state of [{ visibility: 'hidden' }, { inert: true }]) {
    const out = matrix.blankControl(
      [labelled({ state: { ...visible, opacity: 0, ...state } })],
      shot,
      { dsf: 1 },
    );
    assert.deepEqual(out, { findings: [], examined: 0 });
  }
  const noPointer = matrix.blankControl(
    [labelled({ state: { ...visible, opacity: 0 }, pointerEvents: 'none' })],
    shot,
    { dsf: 1 },
  );
  assert.deepEqual(noPointer, { findings: [], examined: 0 });
});

// ---------------------------------------------------------------- skipped / truncated => unmeasured

test('R1 M4: a skipped rule (no png, no truth, no phrases, no inventory, no source, truncated) is unmeasured through ruleOutcome and applyKnown', () => {
  const { rules } = matrix.classifyControls(
    { interactive: [{ ...labelled({ title: 'x' }), i: 0, stacks: [] }] },
    { shot: null, dsf: 1 },
  );
  const outcome = matrix.ruleOutcome(rules);
  assert.ok(outcome.unmeasured.includes('blank-control'), JSON.stringify(outcome.unmeasured));
  const cell = {
    name: 'a.png',
    view: 'v',
    findings: outcome.findings,
    unmeasured: outcome.unmeasured,
    checks: { ok: true, failures: [] },
  };
  assert.equal(matrix.applyKnown([cell], []).cells[0].status, 'unmeasured');
  // Same for the data-dependent skips.
  const data = matrix.classifyControls(
    {
      cards: [{ selector: 'x', id: 'b', text: 'Last read' }],
      texts: [{ selector: 'p', text: 'x' }],
      toolbar: { present: [], layout: 'full', moreItems: null },
    },
    { shot: solid(10, 10), dsf: 1 },
  );
  assert.deepEqual(matrix.ruleOutcome(data.rules).unmeasured.sort(), [
    'dev-wording',
    'toolbar-parity',
    'truth-text',
  ]);
});

test('R1 M16: a truncated collector list makes the rules that read it unmeasured, never green', () => {
  const { rules } = matrix.classifyControls(
    { truncated: ['interactive', 'texts'] },
    {
      shot: solid(10, 10),
      dsf: 1,
      phrases: { en: ['x'] },
    },
  );
  for (const id of [
    'rect-overlap',
    'blank-control',
    'icon-only-has-title',
    'icon-size',
    'dev-wording',
  ]) {
    assert.equal(rules[id].skipped, 'truncated', id);
  }
  assert.equal(rules['native-select'].skipped, undefined);
  assert.ok(matrix.ruleOutcome(rules).unmeasured.includes('rect-overlap'));
});

// ---------------------------------------------------------------- inert-hint / hover

test('R1 M5: a hint on a control that did something else is not an inert hint; hint-only clicks are still checked', () => {
  const works = matrix.inertHint([
    {
      selector: 'b',
      hintShown: true,
      hintText: 'Highlight',
      ariaLabel: 'Highlight',
      otherEffect: true,
    },
  ]);
  assert.deepEqual(works, { findings: [], examined: 0 });
  const dead = matrix.inertHint([
    {
      selector: 'b',
      hintShown: true,
      hintText: 'Highlight',
      ariaLabel: 'Highlight',
      otherEffect: false,
    },
  ]);
  assert.equal(dead.findings.length, 1);
});

test('R1 M7: a theme/layout change after a click counts as an effect', () => {
  assert.deepEqual(matrix.clickHasEffect([{ selector: 'rt', themeChanged: true }]), {
    findings: [],
    examined: 1,
  });
});

// ---------------------------------------------------------------- art expectation windows

const windowRaw = (over = {}) => ({
  selector: 'span.bs-lib-invite-art',
  kind: 'bg',
  box: rect(0, 0, 360, 144),
  padBox: rect(0, 0, 360, 144),
  natural: { w: 384, h: 256 },
  bgSize: '921.6px 614.4px',
  bgPosition: '-144px -192px',
  bgRepeat: 'no-repeat',
  clips: [],
  viewport: { w: 1200, h: 800 },
  state: visible,
  bsPx: 2.4,
  designated: true,
  window: true,
  expectedArt: { w: 150, h: 60 },
  expectedDeclared: true,
  ...over,
});

test('R1 M8: the correct 150x60 art-px window passes art-squash and art-visible; the squeezed Phase A window fails art-squash', () => {
  const good = matrix.deriveArtItem(windowRaw());
  assert.deepEqual(matrix.artSquash([good]).findings, []);
  assert.deepEqual(matrix.artVisible([{ ...good, pixelMeanDiff: 1 }]).findings, []);
  const squeezed = matrix.deriveArtItem(
    windowRaw({
      box: rect(0, 0, 360, 28),
      padBox: rect(0, 0, 360, 28),
      clips: [rect(0, 0, 360, 28)],
    }),
  );
  assert.equal(matrix.artSquash([squeezed]).findings[0].signature, 'art-squash.height');
});

test('R1 M8: a window that is clipped by an ancestor is cropped; a window the image does not fill is cropped', () => {
  const clipped = matrix.deriveArtItem(windowRaw({ clips: [rect(0, 0, 360, 60)] }));
  assert.ok(clipped.imageRectVisibleFraction < 0.8);
  const unfilled = matrix.deriveArtItem(
    windowRaw({ bgPosition: '0px 0px', bgSize: '100px 100px' }),
  );
  assert.ok(unfilled.imageRectVisibleFraction < 0.8);
});

test('R1 M8: designated art without a declared expectation (data-art-size) fails closed with art-squash.expectation-missing', () => {
  const art = matrix.deriveArtItem(windowRaw({ expectedDeclared: false }));
  const out = matrix.artSquash([art]);
  assert.ok(out.findings.some((f) => f.signature === 'art-squash.expectation-missing'));
  assert.ok(matrix.RULE_SIGNATURES['art-squash'].includes('expectation-missing'));
});

// ---------------------------------------------------------------- art-visible gaps

test('R1 M15: tiled art is examined (a clipped repeat is cropped); the large gate accepts css OR art px', () => {
  const tiled = matrix.deriveArtItem({
    selector: 'div.tile',
    kind: 'bg',
    box: rect(0, 0, 768, 512),
    padBox: rect(0, 0, 768, 512),
    natural: { w: 64, h: 64 },
    bgSize: 'auto',
    bgPosition: '0% 0%',
    bgRepeat: 'repeat',
    clips: [rect(0, 0, 196, 512)],
    viewport: { w: 1920, h: 1080 },
    state: visible,
  });
  const out = matrix.artVisible([tiled]);
  assert.equal(out.examined, 1);
  assert.equal(out.findings[0].signature, 'art-visible.cropped');
  const small = matrix.deriveArtItem(
    windowRaw({
      box: rect(0, 0, 60, 60),
      padBox: rect(0, 0, 60, 60),
      bsPx: 0.5,
      window: false,
      bgSize: '100% 100%',
      bgPosition: '0% 0%',
    }),
  );
  assert.equal(small.large, true);
  assert.equal(
    matrix.deriveArtItem(
      windowRaw({ box: rect(0, 0, 40, 40), padBox: rect(0, 0, 40, 40), bsPx: 1 }),
    ).large,
    false,
  );
});

test('R1 M15: large art without pixel evidence while a screenshot exists is a skipped rule (unmeasured), not a silent pass', () => {
  const raw = windowRaw({
    window: false,
    expectedDeclared: true,
    box: rect(0, 0, 200, 200),
    padBox: rect(0, 0, 200, 200),
    natural: { w: 200, h: 200 },
    bgSize: '100% 100%',
    bgPosition: '0% 0%',
    url: '/art/x.png',
  });
  const { rules } = matrix.classifyControls(
    { arts: [raw] },
    { shot: solid(300, 300), dsf: 1, sources: {} },
  );
  assert.equal(rules['art-visible'].skipped, 'no-source');
  assert.ok(matrix.ruleOutcome(rules).unmeasured.includes('art-visible'));
});

// ---------------------------------------------------------------- icon-size

test('R1 M10: a declared small glyph (minus/plus) among 10 px glyphs is not an outlier when its hit target is big enough', () => {
  const shot = solid(300, 60, WHITE);
  paint(shot, rect(9, 9, 12, 12), [0, 0, 0]);
  paint(shot, rect(49, 9, 12, 12), [0, 0, 0]);
  paint(shot, rect(89, 14, 12, 2), [0, 0, 0]); // 2 px "minus"
  const mk = (x, n, over = {}) => ({
    selector: `button.b${n}`,
    group: 'bar',
    rect: rect(x, 0, 30, 30),
    hasText: false,
    state: visible,
    ...over,
  });
  const buttons = [mk(0, 0), mk(40, 1), mk(80, 2, { smallGlyph: true })];
  assert.deepEqual(matrix.iconSize(buttons, shot, { dsf: 1 }).findings, []);
  // Compared with the glyph size (the long side of the bounding box): a thin minus bar at full width is not an outlier even without a declaration.
  assert.equal(
    matrix.iconSize([mk(0, 0), mk(40, 1), mk(80, 2)], shot, { dsf: 1 }).findings.length,
    0,
  );
});

test('R1 M10: the hit target is measured, not the glyph: unequal sibling targets and a small glyph in a small target are findings', () => {
  const shot = solid(300, 60, WHITE);
  paint(shot, rect(9, 9, 12, 12), [0, 0, 0]);
  paint(shot, rect(49, 9, 12, 12), [0, 0, 0]);
  paint(shot, rect(89, 14, 12, 2), [0, 0, 0]);
  const mk = (x, n, over = {}) => ({
    selector: `button.b${n}`,
    group: 'bar',
    rect: rect(x, 0, 30, 30),
    hasText: false,
    state: visible,
    ...over,
  });
  const smaller = [
    mk(0, 0),
    mk(40, 1, { rect: rect(40, 0, 30, 20) }),
    mk(80, 2, { smallGlyph: true }),
  ];
  const out = matrix.iconSize(smaller, shot, { dsf: 1 });
  assert.ok(
    out.findings.some((f) => f.selector === 'button.b1' && f.signature === 'icon-size.target-size'),
  );
  const tiny = [mk(0, 0), mk(40, 1), mk(80, 2, { smallGlyph: true, rect: rect(80, 0, 16, 16) })];
  assert.ok(
    matrix.iconSize(tiny, shot, { dsf: 1 }).findings.some((f) => f.selector === 'button.b2'),
  );
  assert.ok(matrix.RULE_SIGNATURES['icon-size'].includes('target-size'));
});

// ---------------------------------------------------------------- native-select

test('R1 M14: an opacity-0 native select with pointer events is a finding; sr-only / pointer-events:none selects are not', () => {
  const out = matrix.nativeSelect([
    { selector: 'select.ghost', tag: 'select', srOnly: false, pointerEvents: 'auto' },
    { selector: 'select.sr', tag: 'select', srOnly: true, pointerEvents: 'auto' },
    { selector: 'select.off', tag: 'select', srOnly: false, pointerEvents: 'none' },
  ]);
  assert.deepEqual(
    out.findings.map((f) => f.selector),
    ['select.ghost'],
  );
  assert.equal(out.examined, 3);
});

// ---------------------------------------------------------------- dev-wording evasions

test('R1 M18: zero-width and soft-hyphen characters inside a phrase do not hide it', () => {
  const phrases = { en: ['later slice'], tr: [] };
  for (const text of ['later​slice', 'later­slice', 'la⁠ter slice', 'later ​slice']) {
    assert.equal(
      matrix.devWording([{ selector: 'p', text }], phrases).findings.length,
      1,
      JSON.stringify(text),
    );
  }
});

test('R1 M18: the shipped phrase list also covers "coming soon" / "yakında" style placeholders', async () => {
  const { readFileSync } = await import('node:fs');
  const list = JSON.parse(readFileSync(new URL('./dev-wording.json', import.meta.url), 'utf8'));
  for (const text of ['Coming soon', 'Çok yakında', 'Lorem ipsum dolor']) {
    assert.equal(matrix.devWording([{ selector: 'p', text }], list).findings.length, 1, text);
  }
});

// ---------------------------------------------------------------- truth-text

test('R1 M19: wording variants ("Last opened", "Son açılış") are caught and an empty last_opened_at counts as no data', () => {
  const out = matrix.truthText(
    [
      { selector: 'a', id: '1', text: 'Dune Last opened today' },
      { selector: 'b', id: '2', text: 'Emma Son açılış: dün' },
      { selector: 'c', id: '3', text: 'Ulysses last   read yesterday' },
      { selector: 'd', id: '4', text: 'Walden Last read now' },
    ],
    { 1: null, 2: null, 3: '', 4: '2026-11-01T00:00:00Z' },
  );
  assert.deepEqual(
    out.findings.map((f) => f.selector),
    ['a', 'b', 'c'],
  );
});

// ---------------------------------------------------------------- misc small rules

test('R1 m3: selected-distinct samples the row background away from the text (bold text cannot make a row look distinct)', () => {
  const shot = solid(100, 40, [50, 60, 70]);
  paint(shot, rect(0, 0, 40, 20), [250, 250, 250]); // heavy text block on the left of the selected row
  const group = [
    {
      selector: 'ul',
      rows: [
        { selector: 'li.sel', rect: rect(0, 0, 100, 20), selected: true, state: visible },
        { selector: 'li.plain', rect: rect(0, 20, 100, 20), state: visible },
      ],
    },
  ];
  assert.equal(matrix.selectedDistinct(group, shot, { dsf: 1 }).findings.length, 1);
});

test('R1 m4: a known-finding entry for a rule check must carry its signature', () => {
  assert.throws(
    () =>
      matrix.validateKnown([
        { view: 'v', check: 'rect-overlap', selector: 's', cells: '*', bug: 'x', why: 'y' },
      ]),
    /signature/,
  );
  assert.doesNotThrow(() =>
    matrix.validateKnown([
      { view: 'v', check: 'clipped', selector: 's', cells: '*', bug: 'x', why: 'y' },
    ]),
  );
});

test('R1 m5: a declared scroll-managed overflow box is not examined', () => {
  const box = {
    selector: 'ul',
    scrollHeight: 400,
    clientHeight: 300,
    scrollbarHidden: true,
    interactiveBelow: 2,
  };
  assert.equal(matrix.unreachableOverflow([{ ...box, scrollManaged: true }]).examined, 0);
  assert.equal(matrix.unreachableOverflow([box]).findings.length, 1);
});

// ---------------------------------------------------------------- probe deny list

test('R1 M17: destructive-looking probe targets are never clicked', () => {
  for (const label of [
    'Delete book',
    'Remove',
    'Export notes',
    'Sil',
    'Kaldır',
    'Dışa aktar',
    'Temizle',
  ]) {
    assert.equal(matrix.isDeniedProbeLabel(label), true, label);
  }
  for (const label of ['Highlight', 'Search', 'Back', 'Zoom in']) {
    assert.equal(matrix.isDeniedProbeLabel(label), false, label);
  }
});
