// In-page measurement rules (pure decision functions). Each rule is tested with plain objects and small RGBA pixel patterns;
// no browser, exe or npm package is needed (pngjs only in depTest). Each rule returns `{ findings, examined }`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { depTest } from '../lib/optional-dep.mjs';
import * as matrix from './matrix.mjs';

const { cellChecks, cellFindings, classifyElements } = matrix;

const readSmoke = (name) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), 'utf8'));

/** RGBA pattern: a w x h image filled with a single color. */
function solid(width, height, [r, g, b, a = 255] = [0, 0, 0]) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set([r, g, b, a], i * 4);
  return { width, height, data };
}
/** Paints a rectangle of the pattern (device pixels). */
function paint(img, { x, y, w, h }, [r, g, b, a = 255]) {
  for (let yy = y; yy < y + h; yy += 1) {
    for (let xx = x; xx < x + w; xx += 1) img.data.set([r, g, b, a], (yy * img.width + xx) * 4);
  }
  return img;
}
const rect = (x, y, w, h) => ({ x, y, w, h });
const visible = { visibility: 'visible', opacity: 1, inert: false, ariaHidden: false };
const RED = [200, 40, 40];
const WHITE = [240, 240, 240];
const okCell = {
  pxProduct: 2,
  scrollW: 1440,
  innerW: 1440,
  clipped: 0,
  consoleErrors: 0,
  externalRequests: 0,
  axeViolations: 0,
};

test('U0.2 + U0.2b: the sixteen brief-table rules plus quiet-hidden (S13), each with a signature table', () => {
  assert.deepEqual([...matrix.RULE_IDS].sort(), [
    'art-fill',
    'art-squash',
    'art-visible',
    'blank-control',
    'click-has-effect',
    'dev-wording',
    'icon-only-has-title',
    'icon-size',
    'inert-hint',
    'native-select',
    'page-theme',
    'quiet-hidden',
    'rect-overlap',
    'selected-distinct',
    'toolbar-parity',
    'truth-text',
    'unreachable-overflow',
  ]);
  for (const id of matrix.RULE_IDS) {
    assert.ok(
      Array.isArray(matrix.RULE_SIGNATURES[id]) && matrix.RULE_SIGNATURES[id].length > 0,
      id,
    );
  }
});

test('U0.2: the hidden definition is visibility:hidden OR opacity:0 OR inert (one for every rule)', () => {
  assert.equal(matrix.isHiddenState(visible), false);
  assert.equal(matrix.isHiddenState({ ...visible, visibility: 'hidden' }), true);
  assert.equal(matrix.isHiddenState({ ...visible, opacity: 0 }), true);
  assert.equal(matrix.isHiddenState({ ...visible, inert: true }), true);
  assert.equal(matrix.isHiddenState({ ...visible, opacity: 0.5 }), false);
  assert.equal(matrix.isHiddenState(undefined), false);
});

// ---------------------------------------------------------------- classifyElements: examined, no exemption

test('U0.2: classifyElements examined counts only what it inspected, not the length of the list it was handed', () => {
  const clip = (over = {}) => ({
    selector: 'div.c',
    scrollWidth: 100,
    clientWidth: 100,
    width: 100,
    height: 20,
    overflowX: 'hidden',
    textOverflow: 'clip',
    clip: 'auto',
    clipPath: 'none',
    ellipsisMarker: false,
    text: '',
    cuts: [],
    ...over,
  });
  // Of four elements only two are examined: the third is overflow visible, the fourth has zero size.
  const mixed = [
    clip(),
    clip({ overflowX: 'clip' }),
    clip({ overflowX: 'visible' }),
    clip({ width: 0, height: 0 }),
  ];
  assert.equal(classifyElements(mixed).examined, 2);
  assert.equal(classifyElements([clip({ overflowX: 'auto' })]).examined, 0);
  assert.equal(classifyElements([]).examined, 0);
  assert.equal(classifyElements(Array.from({ length: 5 }, () => clip())).examined, 5);
});

test('U0.2: the diorama clip exemption (artCrop / allowedClips) is removed from the collector and the classifier', () => {
  const source = matrix.measureExpression();
  assert.doesNotMatch(source, /bs-lib-diorama-clip/);
  assert.doesNotMatch(source, /artCrop/);
  assert.doesNotMatch(source, /allowedClips/);
});

// ---------------------------------------------------------------- blank-control

const labelled = (over = {}) => ({
  selector: 'button.bs-rd-find-close',
  tag: 'button',
  role: null,
  rect: rect(10, 10, 24, 24),
  hasText: false,
  ariaLabel: 'Close search',
  state: visible,
  ...over,
});

test('U0.2 blank-control: a text-less labelled control whose inner half is one colour is a finding', () => {
  const shot = solid(100, 100, WHITE);
  const out = matrix.blankControl([labelled()], shot, { dsf: 1 });
  assert.equal(out.examined, 1);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].check, 'blank-control');
  assert.equal(out.findings[0].signature, 'blank-control.empty-glyph');
  assert.equal(out.findings[0].selector, 'button.bs-rd-find-close');
});

test('U0.2 blank-control: a glyph (a second colour) inside, or visible text, is healthy', () => {
  const shot = paint(solid(100, 100, WHITE), rect(18, 18, 8, 8), RED);
  assert.deepEqual(matrix.blankControl([labelled()], shot, { dsf: 1 }), {
    findings: [],
    examined: 1,
  });
  // A control with text is not icon-only: it is not examined and produces no finding.
  const withText = matrix.blankControl([labelled({ hasText: true })], solid(100, 100, WHITE), {
    dsf: 1,
  });
  assert.deepEqual(withText, { findings: [], examined: 0 });
});

test('U0.2 blank-control: tolerance is 2/255 and the region is the inner 50% in device pixels', () => {
  // The left half is another color: a single color if within 2/255, two colors if 4/255 away.
  const near = paint(solid(100, 100, [100, 100, 100]), rect(0, 0, 22, 100), [102, 100, 98]);
  assert.equal(matrix.blankControl([labelled()], near, { dsf: 1 }).findings.length, 1);
  // If the other color has enough contrast (>= 3:1) the glyph is drawn; a 4/255 difference is not contrast.
  const far = paint(solid(100, 100, [100, 100, 100]), rect(0, 0, 22, 100), [0, 0, 0]);
  assert.equal(matrix.blankControl([labelled()], far, { dsf: 1 }).findings.length, 0);
  const faint = paint(solid(100, 100, [100, 100, 100]), rect(0, 0, 22, 100), [104, 100, 100]);
  assert.equal(matrix.blankControl([labelled()], faint, { dsf: 1 }).findings.length, 1);
  // A control whose glyph is in the outer 25% ring of the box is empty in the inner region (the inner 50% is measured).
  const ring = paint(solid(100, 100, WHITE), rect(10, 10, 24, 3), RED);
  assert.equal(matrix.blankControl([labelled()], ring, { dsf: 1 }).findings.length, 1);
  // dsf 2: box (10,10,24,24) css = (20,20,48,48) device px; inner half (32,32,24,24).
  const dpr2 = paint(solid(120, 120, WHITE), rect(40, 40, 6, 6), RED);
  assert.equal(matrix.blankControl([labelled()], dpr2, { dsf: 2 }).findings.length, 0);
  assert.equal(
    matrix.blankControl([labelled()], solid(120, 120, WHITE), { dsf: 2 }).findings.length,
    1,
  );
});

test('U0.2 blank-control: hidden controls are not examined; no aria-label is no finding; only buttons/roles are in scope', () => {
  const shot = solid(100, 100, WHITE);
  // opacity:0 + clickable is now an `invisible` finding; here only those that are really hidden.
  for (const hide of [{ visibility: 'hidden' }, { inert: true }]) {
    const out = matrix.blankControl([labelled({ state: { ...visible, ...hide } })], shot, {
      dsf: 1,
    });
    assert.deepEqual(out, { findings: [], examined: 0 }, JSON.stringify(hide));
  }
  const noLabel = matrix.blankControl([labelled({ ariaLabel: '' })], shot, { dsf: 1 });
  assert.equal(noLabel.findings.length, 0);
  assert.equal(noLabel.examined, 1);
  const input = matrix.blankControl([labelled({ tag: 'input', role: null })], shot, { dsf: 1 });
  assert.equal(input.examined, 0);
  assert.equal(
    matrix.blankControl([labelled({ tag: 'div', role: 'tab' })], shot, { dsf: 1 }).examined,
    1,
  );
});

// ---------------------------------------------------------------- click-has-effect + inert-hint

test('U0.2 click-has-effect: no DOM change, no pixel change, no focus move is inert-click (S4)', () => {
  const out = matrix.clickHasEffect([
    {
      selector: 'button.bs-rd-tb[data-act=zin]',
      domChanged: false,
      pixelDiff: 0,
      focusMoved: false,
    },
  ]);
  assert.equal(out.examined, 1);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].check, 'click-has-effect');
  assert.equal(out.findings[0].signature, 'click-has-effect.inert-click');
});

test('U0.2 click-has-effect: each kind of effect is an effect (dom, aria, focus, navigation, live region, fullscreen, pixels)', () => {
  const base = { selector: 'b', domChanged: false, pixelDiff: 0, focusMoved: false };
  const effects = [
    { domChanged: true },
    { ariaChanged: true },
    { focusMoved: true },
    { navigated: true },
    { liveChanged: true },
    { fullscreenChanged: true },
    { pixelDiff: 0.0021 },
  ];
  for (const effect of effects) {
    const out = matrix.clickHasEffect([{ ...base, ...effect }]);
    assert.deepEqual(out, { findings: [], examined: 1 }, JSON.stringify(effect));
  }
  // Below the 0.2% threshold is not an effect.
  assert.equal(matrix.clickHasEffect([{ ...base, pixelDiff: 0.0019 }]).findings.length, 1);
});

test('U0.2 click-has-effect: a native disabled toolbar control is a finding without a click (S4: no dead button)', () => {
  const out = matrix.clickHasEffect([
    { selector: 'button.bs-rd-tb[data-act=highlight]', nativeDisabled: true },
    { selector: 'button.ok', domChanged: true },
  ]);
  assert.equal(out.examined, 2);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].signature, 'click-has-effect.native-disabled-control');
  assert.equal(out.findings[0].selector, 'button.bs-rd-tb[data-act=highlight]');
});

test('U0.2 click-has-effect: no probe means nothing examined (unmeasured), never green', () => {
  assert.deepEqual(matrix.clickHasEffect([]), { findings: [], examined: 0 });
  // A target that cannot be clicked (hidden, off-screen) does not count as examined.
  assert.deepEqual(matrix.clickHasEffect([{ selector: 'x', skipped: 'hidden' }]), {
    findings: [],
    examined: 0,
  });
});

test('U0.2 click-has-effect: an aborted probe is unmeasured (error:restore), never a product finding', () => {
  const out = matrix.clickHasEffect([{ selector: 'button.a', domChanged: true }], {
    aborted: 'could not restore the state after clicking button.b',
  });
  assert.equal(out.findings.length, 0);
  assert.equal(out.skipped, 'error:restore');
  assert.equal(out.examined, 1);
  const outcome = matrix.ruleOutcome({ 'click-has-effect': out });
  assert.ok(outcome.unmeasured.includes('click-has-effect'));
  assert.ok(outcome.unmeasured.includes('error:restore'));
  // An interruption other than a restore failure (the target list changed) is not labeled restore.
  assert.equal(
    matrix.clickHasEffect([], { aborted: 'the target list changed before probing x' }).skipped,
    'error:probe',
  );
});

test('U0.2 inert-hint: a hint equal to the control name is a finding; title alone is not a hint', () => {
  const same = matrix.inertHint([
    {
      selector: 'button[data-act=highlight]',
      hintShown: true,
      hintText: 'Highlight',
      ariaLabel: 'Highlight',
    },
  ]);
  assert.equal(same.examined, 1);
  assert.equal(same.findings.length, 1);
  assert.equal(same.findings[0].signature, 'inert-hint.hint-equals-name');
  const empty = matrix.inertHint([
    { selector: 'b', hintShown: true, hintText: '   ', ariaLabel: 'Highlight' },
  ]);
  assert.equal(empty.findings[0].signature, 'inert-hint.hint-empty');
  const viaTitle = matrix.inertHint([
    {
      selector: 'b',
      hintShown: true,
      hintText: 'Highlight',
      ariaLabel: 'Note',
      title: 'highlight',
    },
  ]);
  assert.equal(viaTitle.findings[0].signature, 'inert-hint.hint-equals-name');
  const good = matrix.inertHint([
    {
      selector: 'b',
      hintShown: true,
      hintText: 'Select some text first',
      ariaLabel: 'Highlight',
      title: 'Highlight',
    },
  ]);
  assert.deepEqual(good, { findings: [], examined: 1 });
  // A click that shows no hint is not examined here (click-has-effect already catches it).
  assert.deepEqual(matrix.inertHint([{ selector: 'b', hintShown: false, ariaLabel: 'x' }]), {
    findings: [],
    examined: 0,
  });
});

// ---------------------------------------------------------------- rect-overlap

const item = (over = {}) => ({
  i: 0,
  selector: 'button.bs-rd-find-close',
  rect: rect(100, 100, 24, 24),
  state: visible,
  top: null,
  ancestors: [],
  ...over,
});
const coveredBy = (selector, over = {}) => ({
  selector,
  own: false,
  pointerEventsNone: false,
  state: visible,
  overlay: { intentional: false, rootContainsSelf: false },
  ...over,
});

test('U0.2 rect-overlap: a control whose centre is hit by another element is a finding', () => {
  const out = matrix.rectOverlap([item({ top: coveredBy('div.bs-rd-find') })]);
  assert.equal(out.examined, 1);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].check, 'rect-overlap');
  assert.equal(out.findings[0].signature, 'rect-overlap.covered');
  assert.match(out.findings[0].detail, /div\.bs-rd-find/);
});

test('U0.2 rect-overlap: own/descendant top, unpainted pointer-events:none and hidden coverers are not covers', () => {
  const none = [
    item({ top: coveredBy('span.glyph', { own: true }) }),
    item({ top: coveredBy('div.x', { pointerEventsNone: true, painted: false }) }),
    item({
      top: coveredBy('div.x', {
        pointerEventsNone: true,
        state: { ...visible, opacity: 0 },
      }),
    }),
    item({ top: coveredBy('div.x', { state: { ...visible, visibility: 'hidden' } }) }),
    item({ top: coveredBy('div.x', { state: { ...visible, inert: true } }) }),
  ];
  for (const one of none) assert.equal(matrix.rectOverlap([one]).findings.length, 0);
});

test('U0.2 rect-overlap: an intentionally open layer (menu, dialog, listbox, alertdialog, or expanded trigger) is not a cover', () => {
  for (const role of ['menu', 'listbox', 'dialog', 'alertdialog']) {
    const out = matrix.rectOverlap([
      item({
        top: coveredBy('ul.menu', {
          overlay: { intentional: true, role, rootContainsSelf: false },
        }),
      }),
    ]);
    assert.equal(out.findings.length, 0, role);
  }
  // The trigger is aria-expanded=true and the layer is its menu: no finding.
  const trigger = matrix.rectOverlap([
    item({
      expanded: true,
      top: coveredBy('div.pop', { overlay: { intentional: true, rootContainsSelf: false } }),
    }),
  ]);
  assert.equal(trigger.findings.length, 0);
  // But if another element in the same layer covers a control INSIDE the layer, this is a real cover.
  const inside = matrix.rectOverlap([
    item({
      top: coveredBy('div.sheet', { overlay: { intentional: true, rootContainsSelf: true } }),
    }),
  ]);
  assert.equal(inside.findings.length, 1);
});

test('U0.2 rect-overlap: hidden controls are skipped (and not examined); two interactive siblings must not intersect by more than 2 px2', () => {
  const hidden = matrix.rectOverlap([
    item({ state: { ...visible, opacity: 0 }, top: coveredBy('div.x') }),
    item({ i: 1, state: { ...visible, inert: true }, top: coveredBy('div.x') }),
  ]);
  assert.deepEqual(hidden, { findings: [], examined: 0 });
  const a = item({ i: 0, selector: 'button.a', rect: rect(0, 0, 24, 24) });
  const b = item({ i: 1, selector: 'button.b', rect: rect(20, 20, 24, 24) }); // 4x4 = 16 px2
  const sibling = matrix.rectOverlap([a, b]);
  assert.equal(sibling.examined, 2);
  assert.equal(sibling.findings.length, 1);
  assert.equal(sibling.findings[0].signature, 'rect-overlap.sibling-overlap');
  const touching = matrix.rectOverlap([
    a,
    item({ i: 1, selector: 'button.b', rect: rect(24, 0, 24, 24) }),
  ]);
  assert.equal(touching.findings.length, 0);
  const sliver = matrix.rectOverlap([
    a,
    item({ i: 1, selector: 'button.b', rect: rect(23, 23, 24, 24) }), // 1 px2
  ]);
  assert.equal(sliver.findings.length, 0);
  // A nested pair (the ancestor is interactive) is not siblings.
  const nested = matrix.rectOverlap([
    a,
    item({ i: 1, selector: 'span.in', rect: rect(2, 2, 10, 10), ancestors: [0] }),
  ]);
  assert.equal(nested.findings.length, 0);
  // A hidden element does not enter the sibling intersection.
  const hiddenSibling = matrix.rectOverlap([
    a,
    item({
      i: 1,
      selector: 'button.b',
      rect: rect(10, 10, 24, 24),
      state: { ...visible, opacity: 0 },
    }),
  ]);
  assert.equal(hiddenSibling.findings.length, 0);
});

// ---------------------------------------------------------------- art-squash

test('U0.2 art-squash: a drawn aspect more than 10% off the natural aspect is a finding', () => {
  const out = matrix.artSquash([
    { selector: 'span.bs-lib-invite-art', naturalAspect: 150 / 60, drawnAspect: 360 / 28 },
  ]);
  assert.equal(out.examined, 1);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].signature, 'art-squash.aspect');
  assert.deepEqual(
    matrix.artSquash([{ selector: 'x', naturalAspect: 2.5, drawnAspect: 2.74 }]).findings,
    [],
  );
  assert.equal(
    matrix.artSquash([{ selector: 'x', naturalAspect: 2.5, drawnAspect: 2.76 }]).findings.length,
    1,
  );
  assert.equal(
    matrix.artSquash([{ selector: 'x', naturalAspect: 2.5, drawnAspect: 2.24 }]).findings.length,
    1,
  );
});

test('U0.2 art-squash: a drawn height under 60% of the expected art height is a finding', () => {
  const short = matrix.artSquash([
    {
      selector: 'x',
      naturalAspect: 2.5,
      drawnAspect: 2.5,
      drawnHeight: 28,
      expectedHeight: 60,
      window: true, // the height check only in a declared window
    },
  ]);
  assert.equal(short.findings.length, 1);
  assert.equal(short.findings[0].signature, 'art-squash.height');
  const fine = matrix.artSquash([
    {
      selector: 'x',
      naturalAspect: 2.5,
      drawnAspect: 2.5,
      drawnHeight: 36,
      expectedHeight: 60,
      window: true,
    },
  ]);
  assert.equal(fine.findings.length, 0);
  assert.deepEqual(matrix.artSquash([]), { findings: [], examined: 0 });
});

// ---------------------------------------------------------------- art-visible / art-fill

test('U0.2 art-visible: the visible fraction of the DRAWN image is measured, not the element box', () => {
  assert.equal(
    matrix.artVisible([{ selector: 's', imageRectVisibleFraction: 0.24 }]).findings.length,
    1,
  );
  // The box is fully visible but the scene is a quarter: the rule measures the art, not the box.
  const boxFull = matrix.artVisible([
    { selector: 's', boxVisible: 1, imageRectVisibleFraction: 0.25 },
  ]);
  assert.equal(boxFull.findings.length, 1);
  assert.equal(boxFull.findings[0].signature, 'art-visible.cropped');
  assert.deepEqual(
    matrix.artVisible([
      { selector: 's', imageRectVisibleFraction: 0.85, pixelCoverageRatio: 0.8, focusInside: true },
    ]),
    { findings: [], examined: 1 },
  );
  assert.equal(
    matrix.artVisible([{ selector: 's', imageRectVisibleFraction: 0.79 }]).findings.length,
    1,
  );
  assert.equal(
    matrix.artVisible([{ selector: 's', imageRectVisibleFraction: 0.8 }]).findings.length,
    0,
  );
});

test('U0.2 art-visible: wrong pixels and a focus point outside the visible region are findings of their own', () => {
  const px = matrix.artVisible([
    { selector: 's', imageRectVisibleFraction: 0.9, pixelMeanDiff: 30, pixelCoverageRatio: 0.2 },
  ]);
  assert.equal(px.findings.length, 1);
  assert.equal(px.findings[0].signature, 'art-visible.pixel-mismatch');
  const okPx = matrix.artVisible([
    { selector: 's', imageRectVisibleFraction: 0.9, pixelMeanDiff: 12 },
  ]);
  assert.equal(okPx.findings.length, 0);
  const focus = matrix.artVisible([
    { selector: 's', imageRectVisibleFraction: 0.9, pixelMeanDiff: 3, focusInside: false },
  ]);
  assert.equal(focus.findings.length, 1);
  assert.equal(focus.findings[0].signature, 'art-visible.focus-outside');
  // If no focus is defined (null) there is no third criterion.
  assert.equal(
    matrix.artVisible([{ selector: 's', imageRectVisibleFraction: 0.9, focusInside: null }])
      .findings.length,
    0,
  );
  // Small (< 64x64 css) art is not examined by this rule.
  assert.deepEqual(
    matrix.artVisible([{ selector: 's', large: false, imageRectVisibleFraction: 0.1 }]),
    { findings: [], examined: 0 },
  );
});

const sceneRaw = (over = {}) => ({
  selector: 'span.bs-lib-scene',
  kind: 'bg',
  box: rect(0, 0, 768, 512),
  padBox: rect(0, 0, 768, 512),
  natural: { w: 768, h: 512 },
  bgSize: '100% 100%',
  bgPosition: '0% 0%',
  bgRepeat: 'no-repeat',
  clips: [rect(0, 0, 196, 512)],
  viewport: { w: 1920, h: 1080 },
  state: visible,
  ...over,
});

test('U0.2 art geometry: background-size/position and every overflow-clipping ancestor decide the drawn image rect', () => {
  const art = matrix.deriveArtItem(sceneRaw());
  assert.deepEqual(art.imageRect, rect(0, 0, 768, 512));
  assert.ok(Math.abs(art.imageRectVisibleFraction - 196 / 768) < 1e-9);
  assert.equal(art.large, true);
  // Even if the box is fully visible (no clip) the criterion is still the image rectangle.
  assert.equal(matrix.deriveArtItem(sceneRaw({ clips: [] })).imageRectVisibleFraction, 1);
  // The viewport clips too.
  const vp = matrix.deriveArtItem(sceneRaw({ clips: [], viewport: { w: 384, h: 512 } }));
  assert.ok(Math.abs(vp.imageRectVisibleFraction - 0.5) < 1e-9);
  // Position: the scene is right-aligned, the box is 400 px: visible ratio 400/768.
  const right = matrix.deriveArtItem(
    sceneRaw({
      box: rect(0, 0, 400, 512),
      padBox: rect(0, 0, 400, 512),
      bgSize: '768px 512px',
      bgPosition: '100% 0%',
      clips: [],
      designated: true, // marked as art: measured against the whole image
    }),
  );
  assert.equal(right.imageRect.x, 400 - 768);
  assert.ok(Math.abs(right.imageRectVisibleFraction - 400 / 768) < 1e-9);
  // A 150x60 image squashed with 100% 100%: it looks squashed on the art-squash side.
  const squashed = matrix.deriveArtItem(
    sceneRaw({
      box: rect(0, 0, 360, 28),
      padBox: rect(0, 0, 360, 28),
      natural: { w: 150, h: 60 },
      clips: [],
    }),
  );
  assert.ok(Math.abs(squashed.naturalAspect - 2.5) < 1e-9);
  assert.ok(Math.abs(squashed.drawnAspect - 360 / 28) < 1e-9);
  assert.equal(matrix.artSquash([squashed]).findings.length, 1);
  // cover preserves the aspect ratio.
  const cover = matrix.deriveArtItem(sceneRaw({ bgSize: 'cover', clips: [] }));
  assert.ok(Math.abs(cover.drawnAspect - cover.naturalAspect) < 1e-9);
  // A tiled (repeat) background is not "large art".
  assert.equal(matrix.deriveArtItem(sceneRaw({ bgRepeat: 'repeat' })).tiled, true);
});

test('U0.2 art geometry: the drawn height is the visible height of the art element; a squeezed strip is an art-squash height finding', () => {
  // A 150x60 art px sprite (bsPx 2): the box should have been 300x120; its parent ancestor clips it to a 28 px height.
  const strip = matrix.deriveArtItem(
    sceneRaw({
      box: rect(0, 0, 300, 120),
      padBox: rect(0, 0, 300, 120),
      natural: { w: 150, h: 60 },
      bgSize: '100% 100%',
      clips: [rect(0, 0, 300, 28)],
      expectedArt: { w: 150, h: 60 },
      bsPx: 2,
      window: true,
    }),
  );
  assert.equal(strip.drawnHeight, 28);
  assert.equal(strip.expectedHeight, 120);
  const out = matrix.artSquash([strip]);
  assert.deepEqual(
    out.findings.map((f) => f.signature),
    ['art-squash.height'],
  );
  // With no clipping (fully visible) the same art is healthy.
  const whole = matrix.deriveArtItem(
    sceneRaw({
      box: rect(0, 0, 300, 120),
      padBox: rect(0, 0, 300, 120),
      natural: { w: 150, h: 60 },
      clips: [],
      expectedArt: { w: 150, h: 60 },
      bsPx: 2,
    }),
  );
  assert.equal(whole.drawnHeight, 120);
  assert.deepEqual(matrix.artSquash([whole]).findings, []);
});

test('U0.2 art geometry: img object-fit, the expected art height and the data-art-focus point are honoured', () => {
  const img = matrix.deriveArtItem({
    selector: 'img.art',
    kind: 'img',
    box: rect(0, 0, 200, 100),
    padBox: rect(0, 0, 200, 100),
    natural: { w: 100, h: 100 },
    objectFit: 'contain',
    objectPosition: '50% 50%',
    clips: [],
    viewport: { w: 1000, h: 1000 },
    state: visible,
  });
  assert.deepEqual(img.imageRect, rect(50, 0, 100, 100));
  const focusRaw = sceneRaw({
    box: rect(0, 0, 100, 100),
    padBox: rect(0, 0, 100, 100),
    natural: { w: 100, h: 100 },
    clips: [rect(0, 0, 50, 100)],
    viewport: { w: 1000, h: 1000 },
  });
  assert.equal(matrix.deriveArtItem({ ...focusRaw, focus: [0.25, 0.5] }).focusInside, true);
  assert.equal(matrix.deriveArtItem({ ...focusRaw, focus: [0.8, 0.5] }).focusInside, false);
  assert.equal(matrix.deriveArtItem(focusRaw).focusInside, null);
  // Expected art height: art px x --bs-px.
  const expected = matrix.deriveArtItem({
    ...focusRaw,
    expectedArt: { w: 100, h: 100 },
    bsPx: 0.5,
  });
  assert.equal(expected.expectedHeight, 50);
});

test('U0.2 art-visible pixel evidence: the screenshot region must equal the same region of the source image', () => {
  // 4x4 source, the quarter regions are different colors; drawn at 2x scale on an 8x8 device pixel area.
  const source = solid(4, 4, [10, 10, 10]);
  paint(source, rect(2, 0, 2, 2), [200, 0, 0]);
  paint(source, rect(0, 2, 2, 2), [0, 200, 0]);
  paint(source, rect(2, 2, 2, 2), [0, 0, 200]);
  const drawn = solid(8, 8, [0, 0, 0]);
  paint(drawn, rect(0, 0, 4, 4), [10, 10, 10]);
  paint(drawn, rect(4, 0, 4, 4), [200, 0, 0]);
  paint(drawn, rect(0, 4, 4, 4), [0, 200, 0]);
  paint(drawn, rect(4, 4, 4, 4), [0, 0, 200]);
  const art = matrix.deriveArtItem(
    sceneRaw({
      box: rect(0, 0, 8, 8),
      padBox: rect(0, 0, 8, 8),
      natural: { w: 4, h: 4 },
      clips: [],
      viewport: { w: 8, h: 8 },
    }),
  );
  const good = matrix.artPixelEvidence(art, drawn, source, { dsf: 1 });
  assert.ok(good.samples > 0);
  assert.ok(good.pixelMeanDiff <= 1, String(good.pixelMeanDiff));
  assert.ok(good.pixelCoverageRatio >= 0.99);
  // Wrong position/scale: the image is drawn in another color.
  const bad = matrix.artPixelEvidence(art, solid(8, 8, [90, 90, 90]), source, { dsf: 1 });
  assert.ok(bad.pixelMeanDiff > 12, String(bad.pixelMeanDiff));
  assert.equal(
    matrix.artVisible([{ selector: 's', imageRectVisibleFraction: 1, ...bad }]).findings[0]
      .signature,
    'art-visible.pixel-mismatch',
  );
});

test('U0.2 art-fill: the part of the art column not covered by the visible scene is at most 10%', () => {
  const column = rect(0, 0, 196, 1000);
  const covered = matrix.artFill([
    { selector: 'section.bs-lib-diorama', column, sceneVisible: rect(0, 0, 196, 950) },
  ]);
  assert.deepEqual(covered, { findings: [], examined: 1 });
  const gap = matrix.artFill([
    { selector: 'section.bs-lib-diorama', column, sceneVisible: rect(0, 0, 196, 700) },
  ]);
  assert.equal(gap.findings.length, 1);
  assert.equal(gap.findings[0].check, 'art-fill');
  assert.equal(gap.findings[0].signature, 'art-fill.gap');
  assert.equal(matrix.artFill([{ selector: 'c', column, sceneVisible: null }]).findings.length, 1);
  assert.deepEqual(matrix.artFill([]), { findings: [], examined: 0 });
});

// ---------------------------------------------------------------- unreachable-overflow

test('U0.2 unreachable-overflow: overflow with a hidden scrollbar and an interactive child below the fold is a finding', () => {
  const base = {
    selector: 'nav.bs-navlist',
    scrollHeight: 413,
    clientHeight: 346,
    scrollbarHidden: true,
    interactiveBelow: 1,
  };
  const out = matrix.unreachableOverflow([base]);
  assert.equal(out.examined, 1);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].signature, 'unreachable-overflow.hidden-below');
  for (const fine of [{ scrollbarHidden: false }, { interactiveBelow: 0 }, { scrollHeight: 347 }]) {
    assert.equal(
      matrix.unreachableOverflow([{ ...base, ...fine }]).findings.length,
      0,
      JSON.stringify(fine),
    );
  }
  assert.equal(matrix.unreachableOverflow([{ ...base, scrollHeight: 348 }]).findings.length, 1);
  assert.deepEqual(matrix.unreachableOverflow([]), { findings: [], examined: 0 });
});

// ---------------------------------------------------------------- native-select

test('U0.2 native-select: a visible native select is a finding; other form controls are only examined', () => {
  const out = matrix.nativeSelect([
    { selector: 'select.bs-rd-zoom', tag: 'select' },
    { selector: 'input.bs-rd-pgin', tag: 'input' },
  ]);
  assert.equal(out.examined, 2);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].signature, 'native-select.present');
  assert.equal(out.findings[0].selector, 'select.bs-rd-zoom');
  assert.deepEqual(matrix.nativeSelect([]), { findings: [], examined: 0 });
});

// ---------------------------------------------------------------- selected-distinct

const row = (role, y) => ({
  selector: `li.${role}`,
  rect: rect(0, y, 100, 20),
  selected: role === 'selected',
  hover: role === 'hover',
  state: visible,
});

test('U0.2 selected-distinct: a selected or hovered row must differ from an ordinary row by 12/255', () => {
  const same = solid(100, 100, [50, 60, 70]);
  const group = [
    { selector: 'ul.list', rows: [row('selected', 0), row('hover', 20), row('plain', 40)] },
  ];
  const out = matrix.selectedDistinct(group, same, { dsf: 1 });
  assert.equal(out.examined, 2);
  assert.equal(out.findings.length, 2);
  assert.deepEqual(out.findings.map((f) => f.signature).sort(), [
    'selected-distinct.hover',
    'selected-distinct.selected',
  ]);
  const shot = paint(solid(100, 100, [50, 60, 70]), rect(0, 0, 100, 20), [90, 100, 110]);
  paint(shot, rect(0, 20, 100, 20), [53, 60, 70]);
  const mixed = matrix.selectedDistinct(group, shot, { dsf: 1 });
  assert.equal(mixed.examined, 2);
  assert.deepEqual(
    mixed.findings.map((f) => f.signature),
    ['selected-distinct.hover'],
  );
});

test('U0.2 selected-distinct: a group with nothing selected/hovered or no ordinary row is not examined', () => {
  const shot = solid(100, 100, [50, 60, 70]);
  assert.deepEqual(
    matrix.selectedDistinct([{ selector: 'ul', rows: [row('plain', 0), row('plain', 20)] }], shot, {
      dsf: 1,
    }),
    { findings: [], examined: 0 },
  );
  assert.deepEqual(
    matrix.selectedDistinct([{ selector: 'ul', rows: [row('selected', 0)] }], shot, { dsf: 1 }),
    { findings: [], examined: 0 },
  );
  assert.deepEqual(matrix.selectedDistinct([], shot, { dsf: 1 }), { findings: [], examined: 0 });
});

// ---------------------------------------------------------------- dev-wording

test('U0.2 dev-wording: the phrase list is a JSON file with the brief entries in both languages', () => {
  const list = readSmoke('dev-wording.json');
  for (const phrase of ['later slice', 'next stage', 'next update', '1A-', 'arrives in the next']) {
    assert.ok(list.en.includes(phrase), `en lacks ${phrase}`);
  }
  for (const phrase of ['sonraki dilim', 'sonraki aşama', 'sonraki güncelleme']) {
    assert.ok(list.tr.includes(phrase), `tr lacks ${phrase}`);
  }
});

test('U0.2 dev-wording: normalisation is NFKD, combining marks removed, en-locale lower case (Turkish İ/ı safe)', () => {
  assert.equal(matrix.normalizeText('SONRAKİ DİLİM'), 'sonraki dilim');
  assert.equal(matrix.normalizeText('Sonraki Aşama'), 'sonraki asama');
  assert.equal(matrix.normalizeText('Önceki dilim'), 'onceki dilim');
  assert.equal(matrix.normalizeText('SONRAKI GÜNCELLEME'), 'sonraki guncelleme');
  assert.equal(matrix.normalizeText('Dotless ı and dotted İ'), 'dotless i and dotted i');
});

test('U0.2 dev-wording: a visible text node with a development phrase is a finding, in any case or accent', () => {
  const phrases = readSmoke('dev-wording.json');
  const out = matrix.devWording(
    [
      { selector: 'p.a', text: 'Coming in a Later Slice' },
      { selector: 'p.b', text: 'SONRAKİ DİLİMDE gelecek' },
      { selector: 'p.c', text: 'Arrives in the next update' },
      { selector: 'p.d', text: 'Planned for 1A-3' },
      { selector: 'p.e', text: 'Sonraki Güncelleme ile' },
      { selector: 'p.f', text: 'Your library is empty' },
      { selector: 'p.g', text: 'Sonraki sayfa' },
    ],
    phrases,
  );
  assert.equal(out.examined, 7);
  assert.deepEqual(
    out.findings.map((f) => f.selector),
    ['p.a', 'p.b', 'p.c', 'p.d', 'p.e'],
  );
  assert.equal(out.findings[0].signature, 'dev-wording.phrase');
  assert.deepEqual(matrix.devWording([], phrases), { findings: [], examined: 0 });
});

// ---------------------------------------------------------------- icon-size

const iconButtons = () =>
  [0, 40, 80].map((x, n) => ({
    selector: `button.b${n}`,
    group: 'toolbar',
    rect: rect(x, 0, 30, 30),
    hasText: false,
    state: visible,
  }));

test('U0.2 icon-size: sibling icon glyphs of different drawn height (by more than 2 css px) are a finding', () => {
  const shot = solid(200, 60, WHITE);
  // Three siblings with 30x30 boxes; the first two have a 12 px glyph, the third an 18 px tall one.
  paint(shot, rect(9, 9, 12, 12), RED);
  paint(shot, rect(49, 9, 12, 12), RED);
  paint(shot, rect(87, 6, 14, 18), RED);
  const out = matrix.iconSize(iconButtons(), shot, { dsf: 1 });
  assert.equal(out.examined, 3);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].selector, 'button.b2');
  assert.equal(out.findings[0].signature, 'icon-size.glyph-height');
  // Within the 2 css px limit: accepted.
  const near = solid(200, 60, WHITE);
  paint(near, rect(9, 9, 12, 12), RED);
  paint(near, rect(49, 9, 12, 14), RED);
  paint(near, rect(89, 9, 12, 12), RED);
  assert.deepEqual(matrix.iconSize(iconButtons(), near, { dsf: 1 }), { findings: [], examined: 3 });
  // dsf 2: the same difference is 2 css px (below 3 css px) accepted; 4 in device pixels.
  const hi = solid(400, 120, WHITE);
  paint(hi, rect(18, 18, 24, 24), RED);
  paint(hi, rect(98, 18, 24, 24), RED);
  paint(hi, rect(178, 16, 24, 28), RED);
  assert.equal(matrix.iconSize(iconButtons(), hi, { dsf: 2 }).findings.length, 0);
});

test('U0.2 icon-size: buttons with text, hidden buttons, and groups of one are not compared', () => {
  const shot = paint(solid(100, 40, WHITE), rect(9, 9, 12, 12), RED);
  const one = [
    { selector: 'b', group: 'g', rect: rect(0, 0, 30, 30), hasText: false, state: visible },
  ];
  assert.equal(matrix.iconSize(one, shot, { dsf: 1 }).findings.length, 0);
  assert.equal(matrix.iconSize([{ ...one[0], hasText: true }], shot, { dsf: 1 }).examined, 0);
  assert.equal(
    matrix.iconSize([{ ...one[0], state: { ...visible, opacity: 0 } }], shot, { dsf: 1 }).examined,
    0,
  );
});

// ---------------------------------------------------------------- icon-only-has-title

const iconOnly = (over = {}) => ({
  selector: 'a.bs-rd-back',
  hasText: false,
  ariaLabel: 'Back',
  title: '',
  tooltip: false,
  rect: rect(0, 0, 32, 32),
  state: visible,
  ...over,
});

test('U0.2 icon-only-has-title: an icon-only control with only an aria-label and no visible hint is a finding', () => {
  const out = matrix.iconOnlyHasTitle([iconOnly()]);
  assert.equal(out.examined, 1);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].signature, 'icon-only-has-title.no-visible-hint');
  for (const over of [{ title: 'Back' }, { tooltip: true }, { hasText: true }]) {
    assert.equal(
      matrix.iconOnlyHasTitle([iconOnly(over)]).findings.length,
      0,
      JSON.stringify(over),
    );
  }
});

test('U0.2 icon-only-has-title: an invisible control is not examined, so a title on it cannot buy a pass', () => {
  const hidden = matrix.iconOnlyHasTitle([
    iconOnly({ title: 'Back', state: { ...visible, opacity: 0 } }),
    iconOnly({ rect: rect(0, 0, 0, 0) }),
  ]);
  assert.deepEqual(hidden, { findings: [], examined: 0 });
  // A control whose title is only whitespace does not count as having a hint.
  assert.equal(matrix.iconOnlyHasTitle([iconOnly({ title: '  ' })]).findings.length, 1);
});

// ---------------------------------------------------------------- toolbar-parity

const inventory = () => readSmoke('ns-reader-controls.json');
const U1_BAR = ['search', 'highlight', 'note', 'panel', 'look', 'full'];

test('U0.2 ns-reader-controls.json is the current 18-entry inventory (2026-11-13): product, moved and later controls', () => {
  const entries = inventory();
  const byId = Object.fromEntries(entries.map((e) => [e.id, e]));
  assert.equal(entries.length, 18);
  assert.equal(new Set(entries.map((e) => e.id)).size, 18);
  for (const e of entries) {
    assert.ok(['product', 'moved', 'later'].includes(e.status), e.id);
    assert.equal(typeof e.since, 'string', e.id);
    assert.ok(e.layouts === 'all' || Array.isArray(e.layouts), e.id);
    assert.equal(typeof e.phase, 'string', e.id);
  }
  for (const id of ['search', 'highlight', 'note', 'panel', 'look']) {
    assert.deepEqual([byId[id].status, byId[id].since, byId[id].layouts], ['product', 'U1', 'all']);
  }
  // Full screen moves into the More menu in a narrow bar (<= 780 css px): it is in the bar only in the wide/medium layout.
  assert.deepEqual(
    [byId.full.status, byId.full.since, byId.full.layouts],
    ['product', 'U1', ['full', 'mid']],
  );
  assert.deepEqual(
    [byId.more.status, byId.more.since, byId.more.layouts],
    ['product', 'U1', ['compact', 'mid']],
  );
  // Controls that left the bar are "moved" and where they went is written.
  const moved = { rt: 'look', zout: 'zoom', zin: 'zoom', amb: 'more', focus: 'more' };
  for (const [id, to] of Object.entries(moved)) {
    assert.deepEqual([byId[id].status, byId[id].movedTo], ['moved', to], id);
  }
  const later = {
    toc: 'B5.5',
    notes: 'B3.5',
    ai: 'v0.3',
    layout: 'B5.11',
    region: 'v0.5',
    bm: 'B5.7',
  };
  for (const [id, since] of Object.entries(later)) {
    assert.deepEqual([byId[id].status, byId[id].since], ['later', since], id);
  }
});

test('U0.2 toolbar-parity: a product control that is missing from the bar is a finding', () => {
  const out = matrix.toolbarParity(
    { present: U1_BAR.filter((id) => id !== 'panel'), layout: 'full', moreItems: null },
    inventory(),
    { package: 'U2' },
  );
  assert.deepEqual(
    out.findings.map((f) => f.selector),
    ['panel'],
  );
  assert.equal(out.findings[0].signature, 'toolbar-parity.missing');
  assert.ok(out.examined > 0);
});

test('U0.2 toolbar-parity: moved controls are never required, and the current bar is clean in every package', () => {
  const bar = { present: U1_BAR, layout: 'full', moreItems: null };
  for (const options of [{ package: 'U1' }, { package: 'U2' }, {}]) {
    assert.deepEqual(matrix.toolbarParity(bar, inventory(), options).findings, []);
  }
  // Full screen is in the More menu in the narrow layout: not being in the bar is not a gap.
  const compact = {
    present: ['search', 'highlight', 'note', 'panel', 'look', 'more'],
    layout: 'compact',
    moreItems: 3,
  };
  assert.deepEqual(matrix.toolbarParity(compact, inventory(), {}).findings, []);
});

test('U0.2 toolbar-parity: an unknown control and a later-slice placeholder on the bar are findings', () => {
  const out = matrix.toolbarParity(
    { present: [...U1_BAR, 'toc', 'mystery'], layout: 'full', moreItems: null },
    inventory(),
    { package: 'U1' },
  );
  assert.deepEqual(out.findings.map((f) => [f.selector, f.signature]).sort(), [
    ['mystery', 'toolbar-parity.unknown'],
    ['toc', 'toolbar-parity.placeholder'],
  ]);
});

test('U0.2 toolbar-parity: layouts decide who is required; more is only wrong when its menu is empty', () => {
  const run = (present, layout, moreItems) =>
    matrix.toolbarParity({ present, layout, moreItems }, inventory(), { package: 'U1' });
  assert.deepEqual(run(U1_BAR, 'compact', null).findings, []);
  const emptyMore = run([...U1_BAR, 'more'], 'compact', 0);
  assert.equal(emptyMore.findings.length, 1);
  assert.equal(emptyMore.findings[0].signature, 'toolbar-parity.empty-more');
  assert.deepEqual(run([...U1_BAR, 'more'], 'compact', 2).findings, []);
  // An inventory entry is wanted only in the layouts listed in `layouts`.
  const only = [{ id: 'x', status: 'product', since: 'U1', layouts: ['full'], phase: 'U' }];
  const bar = (layout) => ({ present: [], layout, moreItems: null });
  assert.equal(matrix.toolbarParity(bar('full'), only, {}).findings.length, 1);
  assert.equal(matrix.toolbarParity(bar('compact'), only, {}).findings.length, 0);
});

test('U0.2 toolbar-parity: no toolbar means nothing examined (unmeasured)', () => {
  assert.deepEqual(matrix.toolbarParity(null, inventory(), { package: 'U1' }), {
    findings: [],
    examined: 0,
  });
});

// ---------------------------------------------------------------- page-theme

test('U0.2 page-theme: the pixels 8 device px inside the page edge must match the active --bs-reader-bg within 12', () => {
  const bg = { r: 244, g: 236, b: 216 };
  const page = [{ selector: 'canvas.pdf', rect: rect(10, 10, 80, 80) }];
  assert.deepEqual(matrix.pageTheme(page, bg, solid(100, 100, [244, 236, 216]), { dsf: 1 }), {
    findings: [],
    examined: 1,
  });
  const out = matrix.pageTheme(page, bg, solid(100, 100, [255, 255, 255]), { dsf: 1 });
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].signature, 'page-theme.margin-mismatch');
  // The limit of 12: a difference of 12 is accepted, 13 is a finding.
  const at = (r) => matrix.pageTheme(page, bg, solid(100, 100, [r, 236, 216]), { dsf: 1 });
  assert.equal(at(232).findings.length, 0);
  assert.equal(at(231).findings.length, 1);
  // dsf: the margin coordinates scale to device pixels.
  const dpr = paint(solid(240, 240, [255, 255, 255]), rect(40, 40, 160, 160), [244, 236, 216]);
  assert.equal(
    matrix.pageTheme([{ selector: 'c', rect: rect(20, 20, 80, 80) }], bg, dpr, { dsf: 2 }).findings
      .length,
    0,
  );
  assert.deepEqual(matrix.pageTheme([], bg, solid(100, 100), { dsf: 1 }), {
    findings: [],
    examined: 0,
  });
  assert.deepEqual(matrix.pageTheme(page, null, solid(100, 100), { dsf: 1 }), {
    findings: [],
    examined: 0,
  });
});

// ---------------------------------------------------------------- truth-text

test('U0.2 truth-text: "Last read" on a card whose book has no last_opened_at is a finding (EN and TR)', () => {
  const out = matrix.truthText(
    [
      { selector: 'div.bs-bk', id: 'b1', text: 'Dune Last read today' },
      { selector: 'div.bs-bk', id: 'b2', text: 'Emma Son okuma: bugün' },
      { selector: 'div.bs-bk', id: 'b3', text: 'Ulysses' },
      { selector: 'div.bs-bk', id: 'b4', text: 'Walden Last read 2 days ago' },
    ],
    { b1: null, b2: null, b3: null, b4: '2026-11-03T10:00:00Z' },
  );
  assert.equal(out.examined, 4);
  assert.equal(out.findings.length, 2);
  assert.match(out.findings[0].detail, /b1/);
  assert.match(out.findings[1].detail, /b2/);
  assert.equal(out.findings[0].signature, 'truth-text.last-read-without-data');
  assert.deepEqual(matrix.truthText([], {}), { findings: [], examined: 0 });
  // If the data is unknown (the book id is not in the map) this card cannot be measured: it does not count as examined.
  assert.deepEqual(matrix.truthText([{ selector: 'x', id: 'zz', text: 'Last read today' }], {}), {
    findings: [],
    examined: 0,
  });
});

// ---------------------------------------------------------------- quiet-hidden

test('U0.2b quiet-hidden: after the quiet wait every still-visible toolbar control is a finding', () => {
  const toolbar = [
    { selector: 'button.bs-rd-tb[data-act=search]', state: visible },
    { selector: 'button.bs-rd-tb[data-act=highlight]', state: visible },
  ];
  const out = matrix.quietHidden(toolbar);
  assert.equal(out.examined, 2);
  assert.deepEqual(
    out.findings.map((f) => [f.check, f.signature, f.selector]),
    [
      ['quiet-hidden', 'quiet-hidden.visible', 'button.bs-rd-tb[data-act=search]'],
      ['quiet-hidden', 'quiet-hidden.visible', 'button.bs-rd-tb[data-act=highlight]'],
    ],
  );
});

test('U0.2b quiet-hidden: all three hiding mechanisms (visibility, opacity, inert) count as hidden, examined >= 1', () => {
  for (const hide of [{ visibility: 'hidden' }, { opacity: 0 }, { inert: true }]) {
    const out = matrix.quietHidden([{ selector: 'button.x', state: { ...visible, ...hide } }]);
    assert.deepEqual(out, { findings: [], examined: 1 }, JSON.stringify(hide));
  }
  // opacity 0.5 counts as visible (the hidden definition: effective opacity exactly 0).
  assert.equal(
    matrix.quietHidden([{ selector: 'button.x', state: { ...visible, opacity: 0.5 } }]).findings
      .length,
    1,
  );
});

test('U0.2b quiet-hidden: a mixed bar reports only the still-visible controls and examines them all', () => {
  const out = matrix.quietHidden([
    { selector: 'button.hidden', state: { ...visible, opacity: 0 } },
    { selector: 'button.shown', state: visible },
  ]);
  assert.equal(out.examined, 2);
  assert.deepEqual(
    out.findings.map((f) => f.selector),
    ['button.shown'],
  );
});

test('U0.2b quiet-hidden: no toolbar means nothing examined (unmeasured, never green)', () => {
  assert.deepEqual(matrix.quietHidden(null), { findings: [], examined: 0 });
  assert.deepEqual(matrix.quietHidden(undefined), { findings: [], examined: 0 });
  assert.deepEqual(matrix.quietHidden([]), { findings: [], examined: 0 });
});

test('U0.2b quiet-hidden: the collector feeds the rule, the pipeline runs it only for a quiet view, and requiredRulesForView asks it of reader-quiet', () => {
  const collected = { toolbarControls: [{ selector: 'button.bs-rd-tb', state: visible }] };
  const { rules } = matrix.classifyControls(collected, { quiet: true });
  assert.equal(rules['quiet-hidden'].examined, 1);
  assert.equal(rules['quiet-hidden'].findings[0].signature, 'quiet-hidden.visible');
  assert.equal(
    matrix
      .ruleOutcome(rules, { required: { 'quiet-hidden': 1 } })
      .unmeasured.includes('quiet-hidden'),
    false,
  );
  // In a non-quiet view it is correct for the bar to be visible: the rule does not run there (and produces no finding).
  assert.deepEqual(matrix.classifyControls(collected, {}).rules['quiet-hidden'], {
    findings: [],
    examined: 0,
  });
  // If there is no bar at all, the required rule has examined 0: unmeasured, never green.
  const none = matrix.classifyControls({}, { quiet: true }).rules;
  assert.ok(
    matrix
      .ruleOutcome(none, { required: { 'quiet-hidden': 1 } })
      .unmeasured.includes('quiet-hidden'),
  );
  assert.equal(matrix.requiredRulesForView({ id: 'reader-quiet' })['quiet-hidden'], 1);
  assert.equal(matrix.requiredRulesForView({ id: 'reader' })['quiet-hidden'], undefined);
  assert.equal(
    matrix.requiredRulesForView({ id: 'reader-search-open' })['quiet-hidden'],
    undefined,
  );
  // The in-page collector gathers the bar controls (the source goes to the page).
  assert.match(matrix.ruleInputExpression(), /toolbarControls/);
});

// ---------------------------------------------------------------- classifyControls: routing and the ban on an empty pass

test('U0.2 classifyControls routes every rule through validateRuleResult and returns all of them', () => {
  const { rules } = matrix.classifyControls({}, {});
  assert.deepEqual(Object.keys(rules).sort(), [...matrix.RULE_IDS].sort());
  for (const id of matrix.RULE_IDS) {
    matrix.validateRuleResult(id, rules[id]);
    assert.equal(rules[id].examined, 0, id);
    assert.deepEqual(rules[id].findings, [], id);
  }
});

test('U0.2 classifyControls rejects a rule that returns a malformed result', () => {
  assert.throws(
    () => matrix.routeRuleResults({ 'blank-control': { findings: [] } }),
    /blank-control.*examined/,
  );
});

test('U0.2 classifyControls: pixel rules without a screenshot report skipped with examined 0, never a silent pass', () => {
  const summaries = {
    interactive: [{ ...labelled(), i: 0, top: null, ancestors: [] }],
    selectGroups: [{ selector: 'ul', rows: [row('selected', 0), row('plain', 20)] }],
    pages: [{ selector: 'c', rect: rect(0, 0, 80, 80) }],
    readerBg: { r: 1, g: 2, b: 3 },
  };
  const { rules } = matrix.classifyControls(summaries, { shot: null, dsf: 1 });
  for (const id of [
    'blank-control',
    'selected-distinct',
    'page-theme',
    'icon-size',
    'art-visible',
  ]) {
    assert.equal(rules[id].examined, 0, id);
    assert.equal(rules[id].skipped, 'no-png', id);
  }
  // A rule that needs no pixels still runs on the same input.
  // A single control: neither a hit test (no stack) nor a sibling comparison: it does not count as examined.
  assert.equal(rules['rect-overlap'].examined, 0);
});

test('U0.2 classifyControls: findings carry { check, selector, detail, signature } and a known signature', () => {
  const summaries = {
    interactive: [{ ...labelled(), i: 0, top: coveredBy('div.bs-rd-find'), ancestors: [] }],
    formControls: [{ selector: 'select.z', tag: 'select' }],
    texts: [{ selector: 'p', text: 'Next stage soon' }],
    overflowBoxes: [
      {
        selector: 'nav',
        scrollHeight: 413,
        clientHeight: 346,
        scrollbarHidden: true,
        interactiveBelow: 1,
      },
    ],
  };
  const { rules } = matrix.classifyControls(summaries, {
    shot: solid(100, 100, WHITE),
    dsf: 1,
    phrases: readSmoke('dev-wording.json'),
  });
  const all = matrix.RULE_IDS.flatMap((id) => rules[id].findings);
  assert.ok(all.length >= 5, `got ${all.length}`);
  for (const f of all) {
    assert.deepEqual(Object.keys(f).sort(), ['check', 'detail', 'selector', 'signature']);
    assert.ok(
      matrix.RULE_SIGNATURES[f.check].some((kind) => f.signature === `${f.check}.${kind}`),
      `${f.check} ${f.signature}`,
    );
  }
});

test('U0.2 classifyControls: art rules derive from raw art items and the decoded source images', () => {
  const art = sceneRaw({ url: '/art/scene.png' });
  const source = solid(768, 512, [10, 10, 10]);
  const shot = solid(300, 600, [10, 10, 10]);
  const { rules } = matrix.classifyControls(
    {
      arts: [art],
      artColumns: [{ selector: 'section.col', box: rect(0, 0, 196, 1000), artIndex: 0 }],
    },
    { shot, dsf: 1, sources: { '/art/scene.png': source } },
  );
  assert.equal(rules['art-visible'].examined, 1);
  assert.equal(rules['art-visible'].findings[0].signature, 'art-visible.cropped');
  assert.equal(rules['art-squash'].examined, 1);
  assert.equal(rules['art-fill'].examined, 1);
  assert.equal(rules['art-fill'].findings[0].signature, 'art-fill.gap');
});

test('U0.2 ruleOutcome: a required rule that examined nothing is unmeasured; a rule with findings never is', () => {
  const { rules } = matrix.classifyControls({}, {});
  const out = matrix.ruleOutcome(rules, { required: { 'blank-control': 3, 'rect-overlap': 1 } });
  // The two required ones + rules skipped because there is no pixel input.
  assert.deepEqual(out.unmeasured.sort(), [
    'art-visible',
    'blank-control',
    'icon-size',
    'page-theme',
    'rect-overlap',
    'selected-distinct',
  ]);
  assert.deepEqual(out.findings, []);
  // A skipped rule (no pixel input) is unmeasured even if it is not in the required list; with a screenshot this list empties.
  assert.deepEqual(matrix.ruleOutcome(rules).unmeasured.sort(), [
    'art-visible',
    'blank-control',
    'icon-size',
    'page-theme',
    'selected-distinct',
  ]);
  const withShot = matrix.classifyControls({}, { shot: solid(10, 10), dsf: 1 }).rules;
  assert.deepEqual(matrix.ruleOutcome(withShot).unmeasured, []);
  const hit = {
    'rect-overlap': {
      findings: [
        { check: 'rect-overlap', selector: 'x', detail: '', signature: 'rect-overlap.covered' },
      ],
      examined: 0,
    },
  };
  assert.deepEqual(matrix.ruleOutcome(hit, { required: { 'rect-overlap': 5 } }).unmeasured, []);
  assert.equal(matrix.ruleOutcome(hit).findings.length, 1);
  // minExamined: 3 required, 2 examined.
  const two = { 'blank-control': { findings: [], examined: 2 } };
  assert.deepEqual(matrix.ruleOutcome(two, { required: { 'blank-control': 3 } }).unmeasured, [
    'blank-control',
  ]);
  assert.deepEqual(matrix.ruleOutcome(two, { required: { 'blank-control': 2 } }).unmeasured, []);
});

test('U0.2 ruleOutcome makes the cell unmeasured (never pass) through applyKnown', () => {
  const { rules } = matrix.classifyControls({}, {});
  const outcome = matrix.ruleOutcome(rules, { required: { 'blank-control': 1 } });
  const cell = {
    name: 'a.png',
    view: 'reader-search-open',
    findings: outcome.findings,
    unmeasured: outcome.unmeasured,
    checks: { ok: true, failures: [] },
  };
  assert.equal(matrix.applyKnown([cell], []).cells[0].status, 'unmeasured');
});

// ---------------------------------------------------------------- finding pipelines: cellFindings / cellChecks / known

test('U0.2 cellFindings turns rule findings into cell findings keeping their signature; cellChecks fails the cell', () => {
  const f = {
    check: 'blank-control',
    selector: 'button.x',
    detail: 'inner 1 colour',
    signature: 'blank-control.empty-glyph',
  };
  const findings = cellFindings({ ruleFindings: [f] });
  assert.deepEqual(
    findings.map((x) => [x.check, x.selector, x.signature]),
    [['blank-control', 'button.x', 'blank-control.empty-glyph']],
  );
  const checks = cellChecks({ ...okCell, ruleFindings: [f] });
  assert.equal(checks.ok, false);
  assert.match(checks.failures[0], /blank-control.*button\.x/);
  assert.equal(cellChecks({ ...okCell, ruleFindings: [] }).ok, true);
});

test('U0.2 matrix-known accepts the new check names and an optional signature that must match', () => {
  const known = [
    {
      view: 'reader',
      check: 'rect-overlap',
      selector: 'button.x',
      signature: 'rect-overlap.covered',
      cells: '*',
      bug: 'U14',
      why: 'tracked',
    },
  ];
  assert.doesNotThrow(() => matrix.validateKnown(known));
  assert.throws(() => matrix.validateKnown([{ ...known[0], signature: 5 }]), /signature/);
  const finding = (signature) => ({
    check: 'rect-overlap',
    selector: 'button.x',
    detail: '',
    signature,
  });
  const cells = [
    { name: 'a.png', view: 'reader', findings: [finding('rect-overlap.covered')] },
    { name: 'b.png', view: 'reader', findings: [finding('rect-overlap.sibling-overlap')] },
  ];
  const out = matrix.applyKnown(cells, known);
  assert.deepEqual(
    out.cells.map((c) => c.status),
    ['known', 'fail'],
  );
});

// ---------------------------------------------------------------- probeClickEffects (with a fake page)

/** A small world: the target buttons and the effect a click produces. It imitates the in-page `probePage` function. */
function fakeWorld(targets) {
  const world = {
    url: 'app://reader',
    nodes: [],
    aria: {},
    active: 'body',
    live: '',
    full: false,
    clicks: [],
    presses: [],
    backs: 0,
    targets,
  };
  const snapshot = (n) => ({
    url: world.url,
    viewport: { w: 1000, h: 800 },
    targets: world.targets.map((t, index) => ({
      index,
      selector: t.selector,
      rect: t.rect,
      ariaLabel: t.ariaLabel ?? '',
      title: t.title ?? '',
      hasText: false,
      nativeDisabled: Boolean(t.disabled),
      visible: t.visible !== false,
      nav: t.nav === true,
      href: t.href ?? '',
      navTarget: t.navTarget ?? '',
    })),
    nodes: world.nodes.map((node) => ({ ...node })),
    aria: { ...world.aria },
    active: world.active,
    activeIsTarget: n !== undefined && n !== null && world.active === world.targets[n]?.selector,
    live: world.live,
    full: world.full,
  });
  const page = {
    async evaluate(fn, arg) {
      if (fn.name === 'probePage') return snapshot(arg?.target);
      if (fn.name === 'blurActive') {
        world.active = 'body';
        return undefined;
      }
      throw new Error(`fake page: unexpected evaluate ${fn.name}`);
    },
    mouse: {
      async move() {},
      async click(x, y) {
        world.clicks.push([x, y]);
        const hit = world.targets.find(
          (t) =>
            x >= t.rect.x && x <= t.rect.x + t.rect.w && y >= t.rect.y && y <= t.rect.y + t.rect.h,
        );
        hit?.onClick?.(world);
      },
    },
    keyboard: {
      async press(key) {
        world.presses.push(key);
        if (key === 'Escape') for (const t of world.targets) t.onEscape?.(world);
      },
    },
    async goBack() {
      world.backs += 1;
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
const noPixels = { shot: async () => Buffer.from('x'), pixelRatio: async () => 0 };
const fast = { nap: async () => {}, waitMs: 120, pollMs: 40 };

test('U0.2 probeClickEffects: clicks every target for real, reports effect / no effect, and restores the state', async () => {
  const { world, page } = fakeWorld([
    tgt('button.dead', 0),
    tgt('button.opens', 40, {
      onClick: (w) => {
        w.nodes.push({ key: 'div.menu@1,1', text: 'Menu', rect: rect(40, 30, 80, 40) });
        w.aria['button.opens'] = 'expanded:true';
      },
      onEscape: (w) => {
        w.nodes = w.nodes.filter((n) => n.key !== 'div.menu@1,1');
        delete w.aria['button.opens'];
      },
    }),
    tgt('button.hint', 80, {
      ariaLabel: 'Highlight',
      onClick: (w) =>
        w.nodes.push({ key: 'span.tip@1,1', text: 'Highlight', rect: rect(80, 30, 60, 16) }),
      onEscape: (w) => {
        w.nodes = w.nodes.filter((n) => n.key !== 'span.tip@1,1');
      },
    }),
    tgt('button.off', 120, { disabled: true }),
  ]);
  const out = await matrix.probeClickEffects({ page, ...noPixels, ...fast });
  assert.equal(out.aborted, null);
  assert.equal(world.clicks.length, 3, 'a native disabled control is not clicked');
  const by = Object.fromEntries(out.probes.map((p) => [p.selector, p]));
  assert.equal(by['button.dead'].domChanged, false);
  assert.equal(by['button.opens'].domChanged, true);
  assert.equal(by['button.opens'].ariaChanged, true);
  assert.equal(by['button.hint'].hintShown, true);
  assert.equal(by['button.hint'].hintText, 'Highlight');
  assert.equal(by['button.off'].nativeDisabled, true);
  assert.ok(world.presses.includes('Escape'), 'overlay closed with Escape');
  assert.deepEqual(world.nodes, [], 'state restored');
  const result = matrix.clickHasEffect(out.probes);
  assert.deepEqual(result.findings.map((f) => f.signature).sort(), [
    'click-has-effect.inert-click',
    'click-has-effect.native-disabled-control',
  ]);
  // Hint = the control's name: an inert-hint finding.
  assert.equal(matrix.inertHint(out.probes).findings.length, 1);
});

test('U0.2 probeClickEffects: a navigating control is probed LAST and its navigation is the effect (no restore)', async () => {
  const nav = fakeWorld([
    tgt('button.after', 40),
    tgt('a.back', 0, {
      nav: true,
      href: 'app://library',
      onClick: (w) => {
        w.url = 'app://library';
      },
    }),
  ]);
  const out = await matrix.probeClickEffects({ page: nav.page, ...noPixels, ...fast });
  assert.equal(out.aborted, null);
  assert.deepEqual(
    out.probes.map((p) => p.selector),
    ['button.after', 'a.back'],
    'the navigating control is probed last',
  );
  const last = out.probes.at(-1);
  assert.equal(last.navigated, true);
  assert.equal(last.navReached, true);
  assert.equal(nav.world.backs, 0, 'the last control needs no goBack');
  assert.equal(nav.world.url, 'app://library');
  // A change that cannot be undone: the run is cut so that later measurements are not polluted; the rule becomes unmeasured (not a finding).
  const stuck = fakeWorld([
    tgt('button.sticky', 0, {
      onClick: (w) => w.nodes.push({ key: 'div.x@1,1', text: 'stuck', rect: rect(0, 40, 10, 10) }),
    }),
    tgt('button.next', 40),
  ]);
  const aborted = await matrix.probeClickEffects({ page: stuck.page, ...noPixels, ...fast });
  assert.match(aborted.aborted, /button\.sticky/);
  assert.equal(aborted.probes.length, 1);
  // A state that cannot be undone is NOT a product finding: the rule becomes unmeasured (`error:restore`), it does not produce red.
  const rules = matrix.classifyControls(
    { probes: aborted.probes, probesAborted: aborted.aborted },
    {},
  ).rules;
  assert.equal(rules['click-has-effect'].findings.length, 0);
  assert.equal(rules['click-has-effect'].skipped, 'error:restore');
  const outcome = matrix.ruleOutcome(rules);
  assert.ok(outcome.unmeasured.includes('click-has-effect'));
  assert.ok(outcome.unmeasured.includes('error:restore'));
});

test('U0.2 probeClickEffects: a pixel change above 0.2% counts when nothing in the DOM changed', async () => {
  const { page } = fakeWorld([tgt('button.paint', 0)]);
  const out = await matrix.probeClickEffects({
    page,
    shot: async () => Buffer.from('frame'),
    pixelRatio: async () => 0.01,
    nap: async () => {},
    waitMs: 80,
    pollMs: 40,
    noiseRatio: 0,
  });
  assert.ok(out.probes[0].pixelDiff > 0.002, JSON.stringify(out.probes[0]));
  assert.equal(matrix.clickHasEffect(out.probes).findings.length, 0);
});

// ---------------------------------------------------------------- pixel pipeline: real PNG decoding (if pngjs is available)

depTest(
  'pngjs',
  'U0.2 decodePng turns a PNG buffer into the RGBA pixel shape the rules read',
  async (mod) => {
    const { PNG } = mod;
    const png = new PNG({ width: 4, height: 2 });
    for (let i = 0; i < 8; i += 1) png.data.set([i * 10, 5, 6, 255], i * 4);
    const decoded = await matrix.decodePng(PNG.sync.write(png));
    assert.equal(decoded.width, 4);
    assert.equal(decoded.height, 2);
    assert.deepEqual([...decoded.data.slice(4, 8)], [10, 5, 6, 255]);
    // A pattern read from a real PNG feeds the rules (the inner region has four colors: not empty).
    const rules = matrix.classifyControls(
      {
        interactive: [{ ...labelled({ rect: rect(0, 0, 4, 2) }), i: 0, top: null, ancestors: [] }],
      },
      { shot: decoded, dsf: 1 },
    ).rules;
    assert.equal(rules['blank-control'].skipped, undefined);
  },
);

test('U0.2 pixelDiffRatio: the share of differing pixels, ignoring the clicked control own region (focus ring, hover)', () => {
  const a = solid(100, 100, WHITE);
  const b = solid(100, 100, WHITE);
  assert.equal(matrix.pixelDiffRatio(a, b), 0);
  paint(b, rect(10, 10, 10, 10), RED); // 100 px = 1%
  assert.equal(matrix.pixelDiffRatio(a, b), 0.01);
  // A change inside the excluded box is not counted; outside it is counted.
  assert.equal(matrix.pixelDiffRatio(a, b, { exclude: rect(5, 5, 20, 20) }), 0);
  assert.equal(matrix.pixelDiffRatio(a, b, { exclude: rect(50, 50, 20, 20) }), 0.01);
  // dsf: the exclusion is in css px, the pattern is in device pixels.
  const c = solid(200, 200, WHITE);
  const d = paint(solid(200, 200, WHITE), rect(20, 20, 20, 20), RED);
  assert.equal(matrix.pixelDiffRatio(c, d, { dsf: 2, exclude: rect(5, 5, 20, 20) }), 0);
  assert.equal(matrix.pixelDiffRatio(solid(10, 10), solid(20, 10)), 1);
  // A near color (within the tolerance) is not a difference.
  assert.equal(matrix.pixelDiffRatio(solid(10, 10, [10, 10, 10]), solid(10, 10, [13, 10, 10])), 0);
});

test('U0.2 pixelDiffRatio: several excluded regions (the control and the neutral pointer corner) are all ignored', () => {
  const a = solid(100, 100, WHITE);
  const b = paint(
    paint(solid(100, 100, WHITE), rect(10, 10, 10, 10), RED),
    rect(80, 80, 10, 10),
    RED,
  );
  assert.equal(
    matrix.pixelDiffRatio(a, b, { exclude: [rect(5, 5, 20, 20), rect(75, 75, 20, 20)] }),
    0,
  );
  assert.equal(matrix.pixelDiffRatio(a, b, { exclude: [rect(5, 5, 20, 20)] }), 0.01);
});

test('matrix turu 2 page-theme: clipped sides are not page corners (zoomed or scrolled page), fewer than two real corners is not examined', () => {
  const bg = { r: 244, g: 236, b: 216 };
  const shot = solid(100, 100, [255, 255, 255]); // page content (text) color: far from the background
  // Continuous mode: page 10,10 80x300, the container clips at 80x80 (bottom clipped). The top two corners are real corners (they must match bg).
  const top = [{ selector: 'c', rect: rect(10, 10, 80, 80), full: rect(10, 10, 80, 300) }];
  assert.equal(matrix.pageTheme(top, bg, shot, { dsf: 1 }).examined, 1);
  assert.equal(matrix.pageTheme(top, bg, shot, { dsf: 1 }).findings.length, 1);
  // Zoomed: all four edges are clipped; no corners: not examined (no false mismatch is produced).
  const zoomed = [{ selector: 'c', rect: rect(10, 10, 80, 80), full: rect(-50, -50, 400, 400) }];
  assert.deepEqual(matrix.pageTheme(zoomed, bg, shot, { dsf: 1 }), { findings: [], examined: 0 });
  // Middle page: top and bottom clipped, only the horizontal edges intact: no corners.
  const middle = [{ selector: 'c', rect: rect(10, 10, 80, 80), full: rect(10, -200, 80, 600) }];
  assert.equal(matrix.pageTheme(middle, bg, shot, { dsf: 1 }).examined, 0);
});

test('matrix turu 2 selected-distinct: a row mostly clipped by its scroll container is not examined', () => {
  const row = (kind, y, visibleRect) => ({
    selector: `li.${kind}${y}`,
    rect: rect(0, y, 100, 20),
    ...(visibleRect === undefined ? {} : { visibleRect }),
    selected: kind === 'sel',
    state: { visibility: 'visible', opacity: 1, inert: false },
  });
  const shot = solid(100, 100, [10, 10, 10]);
  // Only 4 of the selected row's 20 px are visible (20%): not examined, no finding.
  const clipped = [
    { selector: 'ul', rows: [row('plain', 0), row('sel', 40, rect(0, 40, 100, 4))] },
  ];
  assert.deepEqual(matrix.selectedDistinct(clipped, shot, { dsf: 1 }), {
    findings: [],
    examined: 0,
  });
  // A fully visible row in the same color: a finding.
  const visible = [
    { selector: 'ul', rows: [row('plain', 0), row('sel', 40, rect(0, 40, 100, 20))] },
  ];
  assert.equal(matrix.selectedDistinct(visible, shot, { dsf: 1 }).findings.length, 1);
});

test('matrix turu 2 icon-size: a button covered by a popover is skipped, not measured', () => {
  const shot = solid(100, 100, [255, 255, 255]);
  const button = (selector, x, hitTestable) => ({
    selector,
    group: 'bar',
    rect: rect(x, 10, 20, 20),
    hitTestable,
    state: { visibility: 'visible', opacity: 1, inert: false },
  });
  const out = matrix.iconSize(
    [button('a', 0, true), button('b', 25, true), button('c', 50, false)],
    shot,
    { dsf: 1 },
  );
  assert.deepEqual(
    out.skippedItems?.map((item) => item.skipped),
    ['covered'],
  );
});
