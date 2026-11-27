// Pure rule tests (second round). Dependency-free.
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

const sceneRaw = (over = {}) => ({
  selector: 'span.bs-lib-scene',
  kind: 'bg',
  box: rect(0, 0, 196, 131),
  padBox: rect(0, 0, 196, 131),
  natural: { w: 384, h: 256 },
  bgSize: '100% 100%',
  bgPosition: '0% 0%',
  bgRepeat: 'no-repeat',
  clips: [],
  viewport: { w: 1920, h: 1080 },
  state: visible,
  bsPx: 1,
  designated: true,
  expectedDeclared: true,
  expectedArt: { w: 768, h: 512 },
  ...over,
});

test('R2 I1: a whole scene scaled to fit its column (aspect kept) is not squash; only a declared window has the height check', () => {
  const fitted = matrix.deriveArtItem(sceneRaw());
  assert.deepEqual(matrix.artSquash([fitted]).findings, []);
  // The hearth strip is a declared window: a squeezed window still fails.
  const strip = matrix.deriveArtItem(
    sceneRaw({
      box: rect(0, 0, 360, 28),
      padBox: rect(0, 0, 360, 28),
      bgSize: '921.6px 614.4px',
      bgPosition: '-144px -192px',
      expectedArt: { w: 150, h: 60 },
      window: true,
      bsPx: 2.4,
    }),
  );
  assert.deepEqual(
    matrix.artSquash([strip]).findings.map((f) => f.signature),
    ['art-squash.height'],
  );
  // Distortion is still squash for any declared art.
  const stretched = matrix.deriveArtItem(
    sceneRaw({ box: rect(0, 0, 196, 400), padBox: rect(0, 0, 196, 400) }),
  );
  assert.equal(matrix.artSquash([stretched]).findings[0].signature, 'art-squash.aspect');
});

test('R2 I2: art recognisable by place or asset (scene containers, /art/scenes/) without markers is reported art-unmarked and still judged as scene art', () => {
  const unmarked = matrix.deriveArtItem(
    sceneRaw({
      designated: false,
      expectedDeclared: false,
      sceneLike: true,
      box: rect(0, 0, 196, 512),
      padBox: rect(0, 0, 196, 512),
      bgSize: '768px 512px',
      expectedArt: undefined,
    }),
  );
  const out = matrix.artVisible([{ ...unmarked, pixelMeanDiff: 1 }]);
  assert.ok(out.findings.some((f) => f.signature === 'art-visible.art-unmarked'));
  // Removing the markers does not change the cropping verdict: 196 of 768 is visible either way.
  assert.ok(out.findings.some((f) => f.signature === 'art-visible.cropped'));
  assert.ok(matrix.RULE_SIGNATURES['art-visible'].includes('art-unmarked'));
  // A cover thumbnail outside scene containers is not art-unmarked.
  const cover = matrix.deriveArtItem(
    sceneRaw({ designated: false, sceneLike: false, expectedDeclared: false }),
  );
  assert.deepEqual(matrix.artVisible([{ ...cover, pixelMeanDiff: 1 }]).findings, []);
});

test('R2 I3: a declared plus/minus glyph is still compared with its siblings by glyph extent; a thin minus of full width is fine', () => {
  const mk = (x, n, over = {}) => ({
    selector: `button.b${n}`,
    group: 'bar',
    rect: rect(x, 0, 40, 40),
    hasText: false,
    state: visible,
    ...over,
  });
  const shot = solid(300, 60, WHITE);
  paint(shot, rect(12, 12, 16, 16), [0, 0, 0]);
  paint(shot, rect(52, 12, 16, 16), [0, 0, 0]);
  paint(shot, rect(92, 12, 16, 16), [0, 0, 0]);
  paint(shot, rect(135, 15, 10, 10), [0, 0, 0]); // 10 px "plus" among 16 px glyphs
  const buttons = [mk(0, 0), mk(40, 1), mk(80, 2), mk(120, 3, { smallGlyph: true })];
  const out = matrix.iconSize(buttons, shot, { dsf: 1 });
  assert.deepEqual(
    out.findings.map((f) => [f.selector, f.signature]),
    [['button.b3', 'icon-size.glyph-height']],
  );
  const thin = solid(300, 60, WHITE);
  paint(thin, rect(12, 12, 16, 16), [0, 0, 0]);
  paint(thin, rect(52, 12, 16, 16), [0, 0, 0]);
  paint(thin, rect(92, 12, 16, 16), [0, 0, 0]);
  paint(thin, rect(132, 19, 16, 2), [0, 0, 0]); // a minus bar as wide as the glyphs
  assert.deepEqual(matrix.iconSize(buttons, thin, { dsf: 1 }).findings, []);
});

test('R2 I4: the harness knows which rules a view must measure: probeClicks -> click-has-effect, reader* -> toolbar-parity, reader-theme-* -> page-theme', () => {
  assert.deepEqual(matrix.requiredRulesForView({ id: 'library', probeClicks: false }), {});
  assert.deepEqual(matrix.requiredRulesForView({ id: 'reader-no-selection', probeClicks: true }), {
    'click-has-effect': 1,
    'toolbar-parity': 1,
  });
  assert.deepEqual(matrix.requiredRulesForView({ id: 'reader-theme-sepia', probeClicks: false }), {
    'toolbar-parity': 1,
    'page-theme': 1,
  });
  // examined 0 with no skip then fails closed through ruleOutcome.
  const { rules } = matrix.classifyControls({}, { shot: solid(10, 10), dsf: 1 });
  const out = matrix.ruleOutcome(rules, {
    required: matrix.requiredRulesForView({ id: 'reader-no-selection', probeClicks: true }),
  });
  assert.deepEqual(out.unmeasured.sort(), ['click-has-effect', 'toolbar-parity']);
});

test('R2 minor: the opacity-0 invisible check does not depend on the screenshot', () => {
  const ghost = {
    selector: 'b',
    tag: 'button',
    rect: rect(0, 0, 30, 30),
    hasText: false,
    ariaLabel: 'x',
    state: { ...visible, opacity: 0 },
    pointerEvents: 'auto',
  };
  const { rules } = matrix.classifyControls({ interactive: [ghost] }, { shot: null, dsf: 1 });
  assert.equal(rules['blank-control'].findings[0].signature, 'blank-control.invisible');
  assert.equal(rules['blank-control'].skipped, 'no-png');
});

test('R2 medium: a closed menu item (aria-hidden or not hit-testable) with opacity 0 is not an invisible clickable control', () => {
  const base = {
    selector: 'li',
    tag: 'li',
    role: 'menuitem',
    rect: rect(0, 0, 30, 30),
    hasText: false,
    ariaLabel: 'x',
    state: { ...visible, opacity: 0 },
    pointerEvents: 'auto',
  };
  const shot = solid(50, 50, WHITE);
  assert.equal(
    matrix.blankControl([{ ...base, ariaHidden: true }], shot, { dsf: 1 }).findings.length,
    0,
  );
  assert.equal(
    matrix.blankControl([{ ...base, hitTestable: false }], shot, { dsf: 1 }).findings.length,
    0,
  );
  assert.equal(matrix.blankControl([base], shot, { dsf: 1 }).findings.length, 1);
});
