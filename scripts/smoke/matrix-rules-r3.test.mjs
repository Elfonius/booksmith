// Pure rule tests (third round): box-vs-declared aspect. Dependency-free.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as matrix from './matrix.mjs';

const rect = (x, y, w, h) => ({ x, y, w, h });
const visible = { visibility: 'visible', opacity: 1, inert: false };

const stripRaw = (over = {}) => ({
  selector: 'span.bs-lib-invite-art',
  kind: 'bg',
  box: rect(0, 0, 360, 28),
  padBox: rect(0, 0, 360, 28),
  natural: { w: 384, h: 256 },
  bgSize: '921.6px 614.4px',
  bgPosition: '-144px -192px',
  bgRepeat: 'no-repeat',
  clips: [],
  viewport: { w: 1200, h: 800 },
  state: visible,
  bsPx: 2.4,
  designated: true,
  expectedDeclared: true,
  expectedArt: { w: 150, h: 60 },
  ...over,
});

test('R3 N1: a squeezed 150x28 strip fails art-squash.aspect when it does not declare a window (removing data-art-window is no escape)', () => {
  const out = matrix.artSquash([matrix.deriveArtItem(stripRaw())]);
  assert.deepEqual(
    out.findings.map((f) => f.signature),
    ['art-squash.aspect'],
  );
  assert.match(out.findings[0].detail, /declared/);
});

test('R3 N1: with a declared window the height check applies; a window whose declared size matches the box passes', () => {
  const squeezed = matrix.deriveArtItem(stripRaw({ window: true }));
  assert.deepEqual(
    matrix.artSquash([squeezed]).findings.map((f) => f.signature),
    ['art-squash.height'],
  );
  const good = matrix.deriveArtItem(
    stripRaw({
      window: true,
      windowSize: { w: 150, h: 60 },
      box: rect(0, 0, 360, 144),
      padBox: rect(0, 0, 360, 144),
    }),
  );
  assert.deepEqual(matrix.artSquash([good]).findings, []);
});

test('R3 N1: a window whose declared size has another aspect than its box fails aspect', () => {
  const lying = matrix.deriveArtItem(stripRaw({ window: true, windowSize: { w: 150, h: 60 } }));
  const sig = matrix.artSquash([lying]).findings.map((f) => f.signature);
  assert.ok(sig.includes('art-squash.aspect'), sig.join());
});

test('R3 N1: a whole scene fitted to a column (box aspect = declared aspect) still passes', () => {
  const fitted = matrix.deriveArtItem(
    stripRaw({
      box: rect(0, 0, 196, 131),
      padBox: rect(0, 0, 196, 131),
      bgSize: '100% 100%',
      bgPosition: '0% 0%',
      bsPx: 1,
      expectedArt: { w: 768, h: 512 },
    }),
  );
  assert.deepEqual(matrix.artSquash([fitted]).findings, []);
});

test('R3 N1: an image-aspect squash and a box-aspect mismatch are one finding, not two', () => {
  const both = matrix.deriveArtItem(
    stripRaw({ bgSize: '100% 100%', bgPosition: '0% 0%', natural: { w: 150, h: 60 } }),
  );
  assert.equal(
    matrix.artSquash([both]).findings.filter((f) => f.signature === 'art-squash.aspect').length,
    1,
  );
});

// art-visible closure: the reader edge strip is a decorative art window; the right lantern of the Collection invitation wall
// was measured as "cropped" because of the four-value `background-position` (`calc(100% - 24px)`).
const reader = (over = {}) => ({
  selector: 'div.bs-rd-strip',
  kind: 'bg',
  // Full layout: 84 art pixels (168 css) x the height that fits the screen (330 css); art 168x768 css, centered at the bottom.
  box: rect(0, 60, 168, 330),
  padBox: rect(0, 60, 168, 330),
  natural: { w: 168, h: 768 },
  bgSize: '168px 768px',
  bgPosition: '50% 100%',
  bgRepeat: 'no-repeat',
  clips: [],
  viewport: { w: 720, h: 450 },
  state: visible,
  bsPx: 2,
  designated: true,
  sceneLike: true,
  expectedDeclared: true,
  expectedArt: { w: 84, h: 384 },
  window: true,
  windowFluid: true,
  ...over,
});

test('RC2: a fluid art window (reader strip) passes art-squash at any layout width/height and art-visible stays measured', () => {
  for (const [w, h] of [
    [168, 330],
    [72, 330],
    [48, 200],
  ]) {
    const item = matrix.deriveArtItem(
      reader({ box: rect(0, 60, w, h), padBox: rect(0, 60, w, h) }),
    );
    assert.deepEqual(matrix.artSquash([item]).findings, [], `${w}x${h}`);
  }
  const full = matrix.deriveArtItem(reader());
  assert.equal(full.windowFluid, true);
  assert.deepEqual(matrix.artVisible([full]).findings, []);
});

test('RC2: without the fluid declaration the same strip still fails the height check (no escape hatch)', () => {
  const item = matrix.deriveArtItem(reader({ windowFluid: false }));
  assert.ok(matrix.artSquash([item]).findings.some((f) => f.signature === 'art-squash.height'));
});

test('RC2: a fluid window the art does not fill, or art squashed inside it, is still reported', () => {
  // If the window shows empty space above the art (the art does not fill the box), art-visible reports cropped/empty.
  const unfilled = matrix.deriveArtItem(
    reader({ bgSize: '168px 200px', natural: { w: 168, h: 768 } }),
  );
  const squashed = matrix.artSquash([unfilled]).findings.map((f) => f.signature);
  assert.ok(squashed.includes('art-squash.aspect'), squashed.join());
  const missing = matrix.deriveArtItem(
    reader({
      bgSize: '168px 768px',
      bgPosition: '50% 0%',
      box: rect(0, 60, 168, 900),
      padBox: rect(0, 60, 168, 900),
    }),
  );
  assert.ok(
    matrix.artVisible([missing]).findings.some((f) => f.signature === 'art-visible.cropped'),
  );
});

test('RC2: calc(P% - Npx) background positions (four-value syntax) are parsed, not treated as NaN (collections invite lantern)', () => {
  const lantern = (position) =>
    matrix.deriveArtItem(
      reader({
        selector: 'div.bs-col-invite#layer1',
        viewport: { w: 1000, h: 600 },
        box: rect(0, 0, 800, 300),
        padBox: rect(0, 0, 800, 300),
        natural: { w: 14, h: 30 },
        bgSize: '28px 60px',
        bgPosition: position,
        window: false,
        windowFluid: false,
        expectedArt: { w: 14, h: 30 },
      }),
    );
  const right = lantern('calc(100% - 24px) 14px');
  assert.equal(right.imageRect.x, 800 - 28 - 24);
  assert.equal(right.imageRect.y, 14);
  assert.equal(right.imageRectVisibleFraction, 1);
  assert.deepEqual(matrix.artVisible([right]).findings, []);
  // consistent with `+` and in the opposite direction too.
  assert.equal(lantern('calc(0% + 24px) 14px').imageRect.x, 24);
  // Ordinary values are unchanged.
  assert.equal(lantern('24px 14px').imageRect.x, 24);
  assert.equal(lantern('100% 14px').imageRect.x, 800 - 28);
});

// Stretched link (Bookmarks row): a hit area without a line has no glyph of its own (blank-control.empty-glyph was a false positive).
const hitLink = (over = {}) => ({
  selector: 'a.bs-bm-link',
  tag: 'a',
  rect: rect(0, 0, 100, 60),
  hasText: false,
  ariaLabel: 'Open at this page',
  state: visible,
  pointerEvents: 'auto',
  ...over,
});
const flat = () => ({
  width: 100,
  height: 100,
  data: new Uint8Array(100 * 100 * 4).fill(255),
});

test('blank-control: a declared stretched hit-area link (hitArea) is not judged by glyph contrast, an undeclared one still is', () => {
  const shot = flat();
  assert.deepEqual(
    matrix.blankControl([hitLink({ hitArea: true })], shot, { dsf: 1 }).findings,
    [],
  );
  const plain = matrix.blankControl([hitLink()], shot, { dsf: 1 });
  assert.deepEqual(
    plain.findings.map((f) => f.signature),
    ['blank-control.empty-glyph'],
  );
  assert.equal(matrix.blankControl([hitLink({ hitArea: true })], shot, { dsf: 1 }).examined, 1);
});

test('blank-control: a hit-area link that is fully transparent AND clickable is still an invisible-clickable finding', () => {
  const out = matrix.blankControl(
    [hitLink({ hitArea: true, state: { ...visible, opacity: 0 } })],
    flat(),
    { dsf: 1 },
  );
  assert.deepEqual(
    out.findings.map((f) => f.signature),
    ['blank-control.invisible'],
  );
});

test('blank-control: an opacity-0 hover-revealed action is no finding once it also has pointer-events none (Notes/Bookmarks actions)', () => {
  const action = {
    selector: 'button.bs-nt-act',
    tag: 'button',
    rect: rect(0, 0, 26, 26),
    hasText: false,
    ariaLabel: 'Delete',
    state: { ...visible, opacity: 0 },
    pointerEvents: 'none',
  };
  assert.deepEqual(matrix.blankControl([action], flat(), { dsf: 1 }).findings, []);
  assert.equal(
    matrix.blankControl([{ ...action, pointerEvents: 'auto' }], flat(), { dsf: 1 }).findings.length,
    1,
  );
});

test('rect-overlap: row content that sits above a hit-area link with pointer-events none is the intended stack; a click-taking cover is still a finding', () => {
  const link = (entry) => ({
    i: 0,
    selector: 'a.bs-bm-link',
    rect: rect(0, 0, 100, 60),
    state: visible,
    hitArea: true,
    interactive: true,
    ancestors: [],
    stacks: [{ point: 'c', stack: [entry] }],
  });
  const text = {
    selector: 'p.bs-bm-w',
    own: false,
    state: visible,
    pointerEventsNone: true,
    painted: true,
  };
  assert.deepEqual(matrix.rectOverlap([link(text)]).findings, []);
  const sig = matrix
    .rectOverlap([link({ ...text, pointerEventsNone: false })])
    .findings.map((f) => f.signature);
  assert.deepEqual(sig, ['rect-overlap.covered']);
  // A link without a declaration is still counted as covered in the same stack (no free pass without the marker).
  const undeclared = { ...link(text), hitArea: false };
  assert.equal(matrix.rectOverlap([undeclared]).findings.length, 1);
});

test('icon-only-has-title: a declared hit-area link needs no tooltip; an undeclared icon-only link still does', () => {
  const link = {
    selector: 'a.bs-bm-link',
    rect: rect(0, 0, 100, 60),
    state: visible,
    hasText: false,
    ariaLabel: 'Open at this page',
    title: '',
    tooltip: false,
  };
  assert.deepEqual(matrix.iconOnlyHasTitle([{ ...link, hitArea: true }]).findings, []);
  assert.equal(matrix.iconOnlyHasTitle([link]).findings.length, 1);
});
