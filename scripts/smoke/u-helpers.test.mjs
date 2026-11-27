// Unit tests of the pure helpers of the U phase. No browser, exe, network or npm dependency.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import {
  aspectRatio,
  backgroundImageRect,
  borderBandMean,
  centerOf,
  countExternalRequests,
  decodePng,
  growthRatio,
  hiddenByAnyMechanism,
  imagePixel,
  intersectRect,
  intersectionArea,
  maxTransitionSeconds,
  mostDistantFraction,
  normalizeRect,
  paintedFractionOf,
  pageFromTrackClick,
  parseColor,
  percentOf,
  pixelNear,
  rectsEqual,
  renderedScale,
  scrollFits,
  secondsRemaining,
  signature,
  visibleArtFraction,
  visibleFraction,
  wheelDeltaFor,
} from './steps/_u-helpers.mjs';
import * as selectors from './steps/_u-selectors.mjs';
import { STEP52_SELECTORS } from './steps/52-toolbar-effects.mjs';
import { STEP54_SELECTORS } from './steps/54-zoom-wheel.mjs';
import { STEP55A_SELECTORS } from './steps/55-personalize-selects.mjs';
import { STEP55B_SELECTORS, listInsideViewport } from './steps/55b-zoom-list.mjs';
import { STEP56_SELECTORS, parseThemeTokens } from './steps/56-page-theme.mjs';
import { STEP57_SELECTORS } from './steps/57-library-menus.mjs';
import { STEP58_SELECTORS } from './steps/58-progress-track.mjs';
import { STEP59_SELECTORS } from './steps/59-sidebar.mjs';
import { STEP60_SELECTORS } from './steps/60-empty-art.mjs';
import { STEP61_SELECTORS } from './steps/61-card-fresh.mjs';
import { fileForCard, STEP62_SELECTORS } from './steps/62-remove-undo.mjs';
import { STEP63_SELECTORS } from './steps/63-quiet-reading.mjs';
import { STEP64_SELECTORS } from './steps/64-ambience-ui.mjs';
import { STEP65_SELECTORS } from './steps/65-focus-timer-ui.mjs';
import { WHEEL_PS1, validateWheelRequest, wheelTargetAllowed } from './steps/_u-os.mjs';

test('normalizeRect accepts x/y/width/height, x/y/w/h and left/top/right/bottom', () => {
  assert.deepEqual(normalizeRect({ x: 1, y: 2, width: 30, height: 40 }), {
    x: 1,
    y: 2,
    w: 30,
    h: 40,
  });
  assert.deepEqual(normalizeRect({ x: 1, y: 2, w: 30, h: 40 }), { x: 1, y: 2, w: 30, h: 40 });
  assert.deepEqual(normalizeRect({ left: 1, top: 2, right: 31, bottom: 42 }), {
    x: 1,
    y: 2,
    w: 30,
    h: 40,
  });
  assert.deepEqual(normalizeRect({ x: 0, y: 0, width: 0, height: 0 }), { x: 0, y: 0, w: 0, h: 0 });
});

test('normalizeRect rejects missing, non-finite and negative sizes', () => {
  assert.throws(() => normalizeRect(null), /rect must be an object/);
  assert.throws(() => normalizeRect({ x: 0, y: 0 }), /width\/height/);
  assert.throws(() => normalizeRect({ x: 0, y: 0, width: Number.NaN, height: 1 }), /width\/height/);
  assert.throws(() => normalizeRect({ x: 0, y: 0, width: -1, height: 1 }), />= 0/);
});

test('centerOf returns the middle of both rect shapes', () => {
  assert.deepEqual(centerOf({ x: 10, y: 20, width: 40, height: 60 }), { x: 30, y: 50 });
  assert.deepEqual(centerOf({ left: 0, top: 0, right: 8, bottom: 4 }), { x: 4, y: 2 });
});

test('intersectionArea is the overlap of two rects and 0 when disjoint or touching', () => {
  assert.equal(intersectionArea({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }), 25);
  assert.equal(intersectionArea({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }), 0);
  assert.equal(intersectionArea({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 20, w: 5, h: 5 }), 0);
  // Full coverage: the small rectangle is entirely inside the larger one.
  assert.equal(intersectionArea({ x: 4, y: 4, w: 2, h: 2 }, { x: 0, y: 0, w: 10, h: 10 }), 4);
});

test('visibleFraction: fully inside = 1, fully outside = 0, partial is area weighted', () => {
  const box = { x: 0, y: 0, w: 100, h: 100 };
  assert.equal(visibleFraction([{ x: 10, y: 10, w: 20, h: 20 }], box), 1);
  assert.equal(visibleFraction([{ x: 110, y: 10, w: 20, h: 20 }], box), 0);
  assert.equal(visibleFraction([{ x: 90, y: 0, w: 20, h: 10 }], box), 0.5);
  // Several rectangles: an area-weighted ratio.
  assert.equal(
    visibleFraction(
      [
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 100, y: 100, w: 10, h: 10 },
      ],
      { x: 0, y: 0, w: 10, h: 10 },
    ),
    0.5,
  );
  // An empty list and zero-area rectangles give 0.
  assert.equal(visibleFraction([], box), 0);
  assert.equal(visibleFraction([{ x: 0, y: 0, w: 0, h: 0 }], box), 0);
  // Partial intersection area: 25%.
  assert.equal(
    visibleFraction([{ x: -5, y: -5, w: 20, h: 20 }], { x: 0, y: 0, w: 10, h: 10 }),
    0.25,
  );
  assert.throws(() => visibleFraction('nope', box), /array/);
});

test('renderedScale is page units per CSS pixel per axis', () => {
  assert.deepEqual(renderedScale({ width: 600, height: 800 }, { width: 1200, height: 1600 }), {
    x: 2,
    y: 2,
  });
  // Different axes (a rotated page): measured separately.
  assert.deepEqual(renderedScale({ w: 500, h: 800 }, { w: 1000, h: 1200 }), { x: 2, y: 1.5 });
  // Scale growth: the same page, a larger canvas -> the ratio shrinks.
  const before = renderedScale({ width: 500, height: 700 }, { width: 1000, height: 1400 });
  const after = renderedScale({ width: 600, height: 840 }, { width: 1000, height: 1400 });
  assert.ok(after.x < before.x && after.y < before.y);
  assert.throws(() => renderedScale({ width: 0, height: 10 }, { width: 1, height: 1 }), /> 0/);
  assert.throws(() => renderedScale({ width: 1, height: 1 }, { width: -1, height: 1 }), />= 0/);
});

test('pixelNear compares channels within the tolerance', () => {
  assert.equal(pixelNear(10, 10, 0), true);
  assert.equal(pixelNear(10, 13, 3), true);
  assert.equal(pixelNear(10, 14, 3), false);
  assert.equal(pixelNear([250, 249, 246], [252, 251, 244], 3), true);
  assert.equal(pixelNear([250, 249, 246], [250, 249, 244], 1), false);
  assert.equal(pixelNear([0, 0, 0, 255], [1, 1, 1, 255], 2), true);
  assert.throws(() => pixelNear([0, 0, 0], [0, 0], 1), /same channel count/);
  assert.throws(() => pixelNear([], [], 1), /must not be empty/);
  assert.throws(() => pixelNear(1, 1, -1), /tol/);
  assert.throws(() => pixelNear(Number.NaN, 1, 0), /finite/);
});

test('signature builds NN.claim and appends a comma-joined detail', () => {
  assert.equal(signature('51', 'close-blank'), '51.close-blank');
  assert.equal(
    signature('53', 'parity-missing', ['zin', 'zout', 'amb', 'focus']),
    '53.parity-missing:zin,zout,amb,focus',
  );
  assert.equal(signature('53', 'parity-missing', 'more'), '53.parity-missing:more');
  assert.equal(signature('51', 'close-blank', []), '51.close-blank');
  assert.equal(signature('51', 'close-blank', ''), '51.close-blank');
  assert.equal(signature('53', 'icon-only-title', ['back']), '53.icon-only-title:back');
  assert.throws(() => signature('', 'x'), /id/);
  assert.throws(() => signature('51', '  '), /claim/);
});

test('wheelDeltaFor converts deltaY into signed notches', () => {
  assert.equal(wheelDeltaFor(100), -1);
  assert.equal(wheelDeltaFor(-100), 1);
  assert.equal(wheelDeltaFor(50), -0.5);
  assert.equal(wheelDeltaFor(120, { unit: 120 }), -1);
  assert.equal(wheelDeltaFor(0), 0);
  assert.throws(() => wheelDeltaFor('x'), /deltaY/);
  assert.throws(() => wheelDeltaFor(100, { unit: 0 }), /unit/);
});

// ---------------------------------------------------------------- the single-selector contract

test('U0.4 selector sets: one concept, one set, identical wherever used', () => {
  const {
    PAGE_NOTE_BOX,
    PAGE_NOTE_OPEN,
    PAGE_NOTE_FIELD,
    PAGE_NOTE_FIELD_HIT,
    PAGE_NOTE_MARKER,
    NOTE_BUTTONS,
    join,
  } = selectors;
  // "The box" and "is the box open" are the same set (a single reference).
  assert.equal(PAGE_NOTE_OPEN, PAGE_NOTE_BOX);
  assert.equal(PAGE_NOTE_BOX[0], '[data-bs-page-note-box]');
  assert.ok(PAGE_NOTE_BOX.includes('.bs-rd-note'), 'legacy .bs-rd-note box must be accepted');
  // The field hit-test set covers ALL of the field set; a plain input is also included for a product input without a type.
  for (const field of PAGE_NOTE_FIELD) {
    assert.ok(PAGE_NOTE_FIELD_HIT.includes(field), `hit set must include ${field}`);
  }
  assert.ok(PAGE_NOTE_FIELD_HIT.includes('input'), 'type-less input must be hit-testable');
  assert.equal(join(PAGE_NOTE_MARKER), PAGE_NOTE_MARKER.join(', '));
  const canonical = {
    save: '[data-bs-note-save]',
    cancel: '[data-bs-note-cancel]',
    delete: '[data-bs-note-delete]',
    confirm: '[data-bs-note-delete-confirm]',
  };
  for (const kind of ['save', 'cancel', 'delete', 'confirm']) {
    assert.equal(NOTE_BUTTONS[kind][0], canonical[kind]);
  }
  // Every set that step 52 uses must be the SAME reference as the canonical module.
  assert.equal(STEP52_SELECTORS.box, PAGE_NOTE_BOX);
  assert.equal(STEP52_SELECTORS.open, PAGE_NOTE_OPEN);
  assert.equal(STEP52_SELECTORS.field, PAGE_NOTE_FIELD);
  assert.equal(STEP52_SELECTORS.fieldHit, PAGE_NOTE_FIELD_HIT);
  assert.equal(STEP52_SELECTORS.fieldHitSelector, join(PAGE_NOTE_FIELD_HIT));
  assert.equal(STEP52_SELECTORS.marker, PAGE_NOTE_MARKER);
  assert.equal(STEP52_SELECTORS.buttons, NOTE_BUTTONS);
});

// ---------------------------------------------------------------- pure helpers 54-56

test('growthRatio is after/before and rejects a non-positive baseline', () => {
  assert.equal(growthRatio(100, 115), 1.15);
  assert.equal(growthRatio(1, 0.5), 0.5);
  assert.throws(() => growthRatio(0, 1), /> 0/);
  assert.throws(() => growthRatio(Number.NaN, 1), /before/);
  assert.throws(() => growthRatio(1, -1), />= 0/);
});

test('percentOf reads the first number of a localized readout', () => {
  assert.equal(percentOf('100%'), 100);
  assert.equal(percentOf('Zoom 115 %'), 115);
  assert.equal(percentOf('1,5×'), 1.5);
  assert.equal(percentOf('no number here'), null);
  assert.equal(percentOf(null), null);
});

test('parseColor reads hex and rgb()/rgba() token values', () => {
  assert.deepEqual(parseColor('#FAF9F6'), [250, 249, 246]);
  assert.deepEqual(parseColor('#fff'), [255, 255, 255]);
  assert.deepEqual(parseColor('rgb(22, 21, 20)'), [22, 21, 20]);
  assert.deepEqual(parseColor('rgba(230, 184, 111, 0.8)'), [230, 184, 111]);
  assert.deepEqual(parseColor('rgb(250 249 246 / 50%)'), [250, 249, 246]);
  assert.throws(() => parseColor('not-a-color'), /unsupported color/);
  assert.throws(() => parseColor('rgb(300, 0, 0)'), /out of range/);
});

/** A hand-built PNG (the CRC is not verified so it is written as zero; the IDAT is compressed with zlib). */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  return out;
}
function buildPng({ width, height, colorType, rows }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('decodePng reads RGBA pixels from the PNG bytes (no getImageData)', () => {
  const image = decodePng(
    buildPng({
      width: 2,
      height: 2,
      colorType: 6,
      rows: [
        Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 255]),
        Buffer.from([0, 0, 0, 255, 255, 255, 255, 255, 255]),
      ],
    }),
  );
  assert.equal(image.width, 2);
  assert.equal(image.height, 2);
  assert.deepEqual(imagePixel(image, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(imagePixel(image, 1, 0), [0, 255, 0, 255]);
  assert.deepEqual(imagePixel(image, 0, 1), [0, 0, 255, 255]);
  assert.deepEqual(imagePixel(image, 1, 1), [255, 255, 255, 255]);
});

test('decodePng unfilters Sub and Up rows and expands RGB to RGBA', () => {
  const image = decodePng(
    buildPng({
      width: 2,
      height: 2,
      colorType: 2,
      rows: [
        // Sub: second pixel = (5,5,5) - (10,20,30) mod 256
        Buffer.from([1, 10, 20, 30, 251, 241, 231]),
        // Up: row = (1,2,3),(4,5,6) - (10,20,30),(5,5,5) mod 256
        Buffer.from([2, 247, 238, 229, 255, 0, 1]),
      ],
    }),
  );
  assert.deepEqual(imagePixel(image, 0, 0), [10, 20, 30, 255]);
  assert.deepEqual(imagePixel(image, 1, 0), [5, 5, 5, 255]);
  assert.deepEqual(imagePixel(image, 0, 1), [1, 2, 3, 255]);
  assert.deepEqual(imagePixel(image, 1, 1), [4, 5, 6, 255]);
});

test('decodePng rejects bad signatures, palette color and interlaced PNGs', () => {
  assert.throws(() => decodePng(Buffer.from('not a png')), /bad signature/);
  assert.throws(
    () => decodePng(buildPng({ width: 1, height: 1, colorType: 3, rows: [Buffer.from([0, 0])] })),
    /unsupported color type/,
  );
  const interlaced = buildPng({ width: 1, height: 1, colorType: 0, rows: [Buffer.from([0, 7])] });
  // The IHDR interlace byte (signature 8 + length 4 + type 4 + 12 within the data) -> 8+8+12 = 28.
  interlaced[28] = 1;
  assert.throws(() => decodePng(interlaced), /interlaced/);
});

test('borderBandMean averages only the outer band', () => {
  const image = {
    width: 4,
    height: 4,
    data: new Uint8Array(4 * 4 * 4),
  };
  for (let index = 0; index < 16; index += 1) image.data.set([10, 20, 30, 255], index * 4);
  for (const [x, y] of [
    [1, 1],
    [2, 1],
    [1, 2],
    [2, 2],
  ]) {
    image.data.set([200, 100, 50, 255], (y * 4 + x) * 4);
  }
  assert.deepEqual(borderBandMean(image, 0.25), [10, 20, 30]);
  assert.throws(() => borderBandMean(image, 0), /bandFraction/);
});

test('mostDistantFraction averages the pixels farthest from the reference', () => {
  const image = { width: 2, height: 2, data: new Uint8Array(16) };
  image.data.set([0, 0, 0, 255], 0); // black: farthest
  image.data.set([255, 255, 255, 255], 4); // white: reference
  image.data.set([128, 128, 128, 255], 8); // middle
  image.data.set([255, 0, 0, 255], 12); // red
  assert.deepEqual(mostDistantFraction(image, [255, 255, 255], 0.25), [0, 0, 0]);
  assert.deepEqual(mostDistantFraction(image, [255, 255, 255], 0.5), [127.5, 0, 0]);
  assert.throws(() => mostDistantFraction(image, [0, 0], 0.25), /reference/);
  assert.throws(() => mostDistantFraction(image, [0, 0, 0], 0), /fraction/);
});

// ---------------------------------------------------------------- pure helpers 58-61

test('aspectRatio is width/height and rejects a non-positive height', () => {
  assert.equal(aspectRatio(300, 120), 2.5);
  assert.equal(aspectRatio(150, 60), 2.5);
  assert.equal(aspectRatio(0, 60), 0);
  assert.throws(() => aspectRatio(10, 0), /> 0/);
  assert.throws(() => aspectRatio(Number.NaN, 1), /width/);
  assert.throws(() => aspectRatio(1, -1), /> 0/);
});

test('scrollFits allows a one-pixel rounding tolerance and rejects real overflow', () => {
  assert.equal(scrollFits(100, 100), true);
  assert.equal(scrollFits(101, 100), true);
  assert.equal(scrollFits(102, 100), false);
  assert.equal(scrollFits(100, 100, 0), true);
  assert.equal(scrollFits(101, 100, 0), false);
  assert.throws(() => scrollFits(-1, 10), />= 0/);
  assert.throws(() => scrollFits(1, 1, -1), /tolerance/);
});

test('intersectRect overlaps or returns null when disjoint/touching', () => {
  assert.deepEqual(intersectRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }), {
    x: 5,
    y: 5,
    w: 5,
    h: 5,
  });
  assert.equal(intersectRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }), null);
  assert.equal(intersectRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 20, w: 5, h: 5 }), null);
});

test('visibleArtFraction measures the drawn art after every clip', () => {
  const art = { x: 0, y: 0, w: 768, h: 512 };
  assert.equal(visibleArtFraction(art, []), 1);
  assert.equal(visibleArtFraction(art, [{ x: 0, y: 0, w: 196, h: 512 }]), 196 / 768);
  // Two clippers: the narrowest intersection applies.
  assert.equal(
    visibleArtFraction(art, [
      { x: 0, y: 0, w: 384, h: 512 },
      { x: 0, y: 0, w: 192, h: 256 },
    ]),
    (192 * 256) / (768 * 512),
  );
  assert.equal(visibleArtFraction(art, [{ x: 800, y: 0, w: 10, h: 10 }]), 0);
  assert.throws(() => visibleArtFraction({ x: 0, y: 0, w: 0, h: 1 }, []), /positive area/);
  assert.throws(() => visibleArtFraction(art, 'nope'), /array/);
});

test('pageFromTrackClick maps the ratio to a page and clamps to the ends', () => {
  const track = { x: 100, y: 0, w: 400, h: 8 };
  assert.equal(pageFromTrackClick(100, track, 1, 12), 1);
  assert.equal(pageFromTrackClick(500, track, 1, 12), 12);
  assert.equal(pageFromTrackClick(200, track, 1, 12), 4); // 25% -> round(0.25*11)+1
  assert.equal(pageFromTrackClick(300, track, 1, 12), 7); // 50% -> round(5.5)+1 = 7
  assert.equal(pageFromTrackClick(0, track, 1, 12), 1); // the left outside is clipped
  assert.equal(pageFromTrackClick(999, track, 1, 12), 12); // the right outside is clipped
  assert.throws(() => pageFromTrackClick(1, { x: 0, y: 0, w: 0, h: 8 }), /width/);
  assert.throws(() => pageFromTrackClick(1, track, 5, 1), /min\/max/);
});

test('backgroundImageRect resolves percentages, pixels, cover and auto', () => {
  const box = { x: 10, y: 20, width: 200, height: 100 };
  assert.deepEqual(backgroundImageRect(box, '100% 100%', '0% 0%'), {
    x: 10,
    y: 20,
    w: 200,
    h: 100,
  });
  assert.deepEqual(backgroundImageRect(box, '100px 50px', '50% 50%', { width: 100, height: 50 }), {
    x: 60,
    y: 45,
    w: 100,
    h: 50,
  });
  assert.deepEqual(backgroundImageRect(box, '10px 20px', '5px 6px'), {
    x: 15,
    y: 26,
    w: 10,
    h: 20,
  });
  // cover: a 100x100 natural image in a 200x100 box -> scale 2 -> 200x200, overflows vertically.
  assert.deepEqual(backgroundImageRect(box, 'cover', '50% 50%', { width: 100, height: 100 }), {
    x: 10,
    y: -30,
    w: 200,
    h: 200,
  });
  // contain: scale 1 -> 100x100, centered.
  assert.deepEqual(backgroundImageRect(box, 'contain', '50% 50%', { width: 100, height: 100 }), {
    x: 60,
    y: 20,
    w: 100,
    h: 100,
  });
  assert.throws(() => backgroundImageRect(box, 'auto', '0% 0%'), /natural size/);
  assert.throws(() => backgroundImageRect(box, 'cover', '0% 0%'), /natural size/);
});

test('paintedFractionOf counts pixels far from the modal bucket', () => {
  const image = { width: 2, height: 2, data: new Uint8Array(16) };
  image.data.set([58, 42, 24, 255], 0);
  image.data.set([58, 42, 24, 255], 4);
  image.data.set([58, 42, 24, 255], 8);
  image.data.set([230, 184, 111, 255], 12);
  assert.equal(paintedFractionOf(image).painted, 0.25);
  assert.equal(paintedFractionOf(image, { tolerance: 500 }).painted, 0);
  const flat = { width: 2, height: 1, data: new Uint8Array(8).fill(200) };
  assert.equal(paintedFractionOf(flat).painted, 0);
  assert.throws(() => paintedFractionOf({ width: 0, height: 1, data: new Uint8Array(0) }), /empty/);
});

test('62 fileForCard maps both synthetic title formats to the corpus file', () => {
  const files = Array.from({ length: 25 }, (_, index) => `C:/corpus/file-${index + 1}.pdf`);
  // The old form ("Smoke Book 3") and the new file-name form ("smoke-25", body smoke-25.pdf).
  assert.equal(fileForCard({ title: 'Smoke Book 3' }, { files }), files[2]);
  assert.equal(fileForCard({ title: 'smoke-25' }, { files }), files[24]);
  assert.equal(fileForCard({ title: 'smoke 7' }, { files }), files[6]);
  assert.equal(fileForCard({ title: 'smoke-book 2' }, { files }), files[1]);
  // If there is no match: a single file is accepted, with several files an explicit null (no silent wrong file).
  assert.equal(fileForCard({ title: 'unknown' }, { files: ['only.pdf'] }), 'only.pdf');
  assert.equal(fileForCard({ title: 'unknown' }, { files }), null);
  assert.equal(fileForCard({ title: 'smoke-99' }, { files }), null);
});

test('55b listInsideViewport accepts a contained list and rejects overflow', () => {
  const viewport = { width: 1280, height: 800 };
  assert.equal(listInsideViewport({ x: 16, y: 56, width: 220, height: 200 }, viewport), true);
  assert.equal(listInsideViewport({ x: 1200, y: 56, width: 220, height: 200 }, viewport), false);
  assert.equal(listInsideViewport({ x: 16, y: 700, width: 220, height: 200 }, viewport), false);
  assert.equal(listInsideViewport(null, viewport), false);
});

test('U0.4c selector sets: canonical first and identical in steps 58–61', () => {
  assert.equal(selectors.PROGRESS_TRACK[0], '[data-bs-progress-track]');
  assert.ok(selectors.PROGRESS_TRACK.includes('.rd-track'));
  assert.ok(selectors.PROGRESS_TRACK.includes('.bs-rd-track'));
  assert.equal(selectors.PAGE_READOUT[0], '[data-bs-page-readout]');
  assert.equal(selectors.NAV_LIST[0], '[data-bs-navlist]');
  assert.ok(selectors.NAV_LIST.includes('.bs-navlist'));
  assert.equal(selectors.NAV_DECOR[0], '[data-bs-nav-decor]');
  assert.ok(selectors.PLACEHOLDER.includes('.bs-todo'));
  assert.equal(selectors.LIB_DIORAMA[0], '[data-bs-diorama]');
  assert.equal(selectors.LIB_SCENE[0], '[data-bs-scene]');
  assert.equal(selectors.INVITE_ART[0], '[data-bs-invite-art]');
  assert.equal(selectors.CARD_TITLE[0], '[data-bs-card-title]');
  assert.ok(selectors.CARD_LINE2.includes('.bs-bk-author'));
  assert.ok(selectors.CARD_LAST_READ.includes('.bs-bk-last'));
  assert.equal(STEP58_SELECTORS.track, selectors.PROGRESS_TRACK);
  assert.equal(STEP58_SELECTORS.readout, selectors.PAGE_READOUT);
  assert.equal(STEP59_SELECTORS.list, selectors.NAV_LIST);
  assert.equal(STEP59_SELECTORS.decor, selectors.NAV_DECOR);
  assert.equal(STEP59_SELECTORS.placeholder, selectors.PLACEHOLDER);
  assert.equal(STEP60_SELECTORS.diorama, selectors.LIB_DIORAMA);
  assert.equal(STEP60_SELECTORS.scene, selectors.LIB_SCENE);
  assert.equal(STEP60_SELECTORS.inviteArt, selectors.INVITE_ART);
  assert.equal(STEP61_SELECTORS.title, selectors.CARD_TITLE);
  assert.equal(STEP61_SELECTORS.line2, selectors.CARD_LINE2);
  assert.equal(STEP61_SELECTORS.lastRead, selectors.CARD_LAST_READ);
  for (const list of [
    selectors.PROGRESS_TRACK,
    selectors.PAGE_READOUT,
    selectors.SIDEBAR,
    selectors.NAV_LIST,
    selectors.NAV_DECOR,
    selectors.PLACEHOLDER,
    selectors.LIB_DIORAMA,
    selectors.LIB_SCENE,
    selectors.INVITE_ART,
    selectors.CARD_TITLE,
    selectors.CARD_LINE2,
    selectors.CARD_LAST_READ,
  ]) {
    assert.ok(Object.isFrozen(list));
  }
});

test('U0.4c step sources derive selectors from _u-selectors.mjs', () => {
  for (const file of [
    '58-progress-track.mjs',
    '59-sidebar.mjs',
    '60-empty-art.mjs',
    '61-card-fresh.mjs',
  ]) {
    const source = readFileSync(new URL(`./steps/${file}`, import.meta.url), 'utf8');
    assert.ok(source.includes('./_u-selectors.mjs'), `${file} must import the shared selectors`);
  }
});

test('U0.4b F6: parseThemeTokens reads the five reader themes from the committed token CSS', () => {
  const css = readFileSync(
    new URL('../../docs/design/identity/tokens.css', import.meta.url),
    'utf8',
  );
  const tokens = parseThemeTokens(css);
  assert.deepEqual(Object.keys(tokens), ['paper', 'sepia', 'dark', 'eink', 'lantern']);
  for (const theme of Object.keys(tokens)) {
    assert.ok(tokens[theme] !== null, `${theme} tokens must exist`);
    assert.match(tokens[theme].bg, /^#[0-9a-f]{6}$/i, `${theme} bg must be hex`);
    assert.match(tokens[theme].text, /^#[0-9a-f]{6}$/i, `${theme} text must be hex`);
  }
  assert.equal(tokens.paper.bg, '#FAF9F6');
  assert.equal(tokens.sepia.bg, '#F4ECD8');
  assert.equal(tokens.dark.text, '#D8D4CC');
  assert.equal(tokens.eink.bg, '#F2F2F0');
  assert.equal(tokens.lantern.text, '#E6B86F');
  // A missing theme is not guessed (null) — the step gives `56.expectation-missing`.
  assert.equal(parseThemeTokens(css, ['nope']).nope, null);
  assert.equal(parseThemeTokens('[data-reading-theme="paper"] { }', ['paper']).paper, null);
});

test('U0.4b OS helper script sends Ctrl+wheel via SendInput and restores the cursor', () => {
  for (const token of [
    'SendInput',
    'SetForegroundWindow',
    'GetForegroundWindow',
    'WindowFromPoint',
    'GetAncestor',
    'GetCursorPos',
    'SetCursorPos',
    '0x0800', // MOUSEEVENTF_WHEEL
    'Key(0x11, 2)', // Ctrl keyup
  ]) {
    assert.ok(WHEEL_PS1.includes(token), `WHEEL_PS1 must contain ${token}`);
  }
  // A SetCursorPos failure must stop BEFORE Ctrl-down.
  const cursorGuard = WHEEL_PS1.indexOf('if (!SetCursorPos(cx, cy)) return "NO_TARGET:point";');
  const ctrlDown = WHEEL_PS1.indexOf('Key(0x11, 0)');
  assert.ok(cursorGuard > 0, 'WHEEL_PS1 must guard the SetCursorPos result');
  assert.ok(ctrlDown > cursorGuard, 'the cursor guard must run before Ctrl keydown');
  assert.deepEqual(validateWheelRequest({ pid: 42, fx: 0.5, fy: 0.5, notches: 1 }), {
    pid: 42,
    fx: 0.5,
    fy: 0.5,
    notches: 1,
    timeoutSec: 8,
  });
  assert.throws(() => validateWheelRequest({ pid: 0, fx: 0.5, fy: 0.5, notches: 1 }), /pid/);
  assert.throws(() => validateWheelRequest({ pid: 1, fx: 1, fy: 0.5, notches: 1 }), /fx/);
  assert.throws(() => validateWheelRequest({ pid: 1, fx: 0.5, fy: 0.5, notches: 0 }), /notches/);
});

test('U0.4b F3+FR2 safety predicate: foreground/point-root/cursor must all be verified', () => {
  const safe = {
    appWindow: 100,
    foregroundWindow: 100,
    pointRootWindow: 100,
    pointRootProcessId: 4242,
    appProcessId: 4242,
    cursorSet: true,
  };
  assert.equal(wheelTargetAllowed(safe), true);
  assert.equal(wheelTargetAllowed({ ...safe, foregroundWindow: 101 }), false);
  assert.equal(wheelTargetAllowed({ ...safe, pointRootWindow: 101 }), false);
  assert.equal(wheelTargetAllowed({ ...safe, pointRootProcessId: 9 }), false);
  assert.equal(wheelTargetAllowed({ ...safe, appWindow: 0 }), false);
  assert.equal(wheelTargetAllowed({ ...safe, appProcessId: 0 }), false);
  assert.equal(wheelTargetAllowed({ ...safe, appWindow: 100.5 }), false);
  // If SetCursorPos fails (the cursor is not on the target) there is NO input.
  assert.equal(wheelTargetAllowed({ ...safe, cursorSet: false }), false);
  assert.equal(wheelTargetAllowed({ ...safe, cursorSet: undefined }), false);
  assert.equal(wheelTargetAllowed(null), false);
});

test('U0.4b selector sets: canonical first, frozen, and identical in every step', () => {
  // The product writes `data-bs-page` on `<html>`; a plain selector would select the document.
  assert.equal(selectors.PAGE_CANVAS[0], '[data-bs-page]:not(html) canvas');
  assert.equal(selectors.PAGE_AREA[0], '[data-bs-page]:not(html)');
  assert.ok(selectors.PAGE_CANVAS.includes('.bs-rd-page-host canvas'));
  assert.equal(selectors.ZOOM_READOUT[0], '[data-bs-zoom-readout]');
  // The product readout: the percent label of the ThemedSelect trigger.
  assert.ok(selectors.ZOOM_READOUT.includes('#bs-rd-zoom-preset .bs-select-v'));
  assert.equal(selectors.ZOOM_IN_BUTTON[0], '[data-act="zin"]');
  assert.equal(selectors.ZOOM_OUT_BUTTON[0], '[data-act="zout"]');
  assert.equal(selectors.ZOOM_SELECT_TRIGGER[0], '[data-bs-zoom-select]');
  assert.ok(selectors.ZOOM_SELECT_TRIGGER.includes('button#bs-rd-zoom-preset.bs-select-t'));
  assert.equal(selectors.LOOK_BUTTON, '[data-act="look"]');
  assert.equal(selectors.LOOK_PANEL[0], '[data-bs-look-panel]');
  assert.equal(selectors.READING_VALUE_ATTRS[0], 'data-value');
  assert.equal(selectors.LIB_MENU, '[role="menu"]');
  assert.equal(selectors.CARD_MORE[0], '.bs-bk-more');
  assert.ok(Object.isFrozen(selectors.PAGE_CANVAS));
  assert.equal(typeof selectors.LIB_MENU_ITEM, 'string'); // the combined selector string
  assert.equal(STEP54_SELECTORS.canvas, selectors.PAGE_CANVAS);
  assert.equal(STEP54_SELECTORS.readout, selectors.ZOOM_READOUT);
  assert.equal(STEP55A_SELECTORS.look, selectors.LOOK_BUTTON);
  assert.equal(STEP55A_SELECTORS.panel, selectors.LOOK_PANEL);
  assert.equal(STEP55A_SELECTORS.valueAttrs, selectors.READING_VALUE_ATTRS);
  assert.equal(STEP55B_SELECTORS.trigger, selectors.ZOOM_SELECT_TRIGGER);
  assert.equal(STEP56_SELECTORS.area, selectors.PAGE_AREA);
  assert.equal(STEP57_SELECTORS.menu, selectors.LIB_MENU);
  assert.equal(STEP57_SELECTORS.cardMore, selectors.CARD_MORE);
});

test('U0.4b step sources derive selectors from _u-selectors.mjs', () => {
  for (const file of [
    '54-zoom-wheel.mjs',
    '55-personalize-selects.mjs',
    '55b-zoom-list.mjs',
    '56-page-theme.mjs',
    '57-library-menus.mjs',
  ]) {
    const source = readFileSync(new URL(`./steps/${file}`, import.meta.url), 'utf8');
    assert.ok(source.includes('./_u-selectors.mjs'), `${file} must import the shared selectors`);
  }
});

test('U0.4 step sources derive selectors from _u-selectors.mjs (N1/N2 regression)', () => {
  const source = readFileSync(new URL('./steps/52-toolbar-effects.mjs', import.meta.url), 'utf8');
  // Note: a string of the form `from '...'` is NOT written here; deps-free.test.mjs would mistake it for a static import.
  assert.ok(
    source.includes('./_u-selectors.mjs'),
    'step 52 must import the shared selector module',
  );
  // The field hit-test must not be done with the old narrow selector.
  assert.ok(
    !source.includes(`closest('textarea, input[type="text"]')`),
    'field hit-test must use PAGE_NOTE_FIELD_HIT, not the old narrow selector',
  );
  // The "is the box open" snapshot must not be taken with the old narrow list.
  assert.ok(
    !source.includes(`anyVisible(['[data-bs-page-note-box]'`),
    'noteOpen must use PAGE_NOTE_OPEN (includes .bs-rd-note)',
  );
});

// ---------------------------------------------------------------- steps 62-65

test('hiddenByAnyMechanism accepts all three UR8 hide mechanisms', () => {
  assert.equal(hiddenByAnyMechanism({ visibility: 'hidden', opacity: 1, inert: false }), true);
  assert.equal(hiddenByAnyMechanism({ visibility: 'collapse', opacity: 1, inert: false }), true);
  assert.equal(hiddenByAnyMechanism({ visibility: 'visible', opacity: 0, inert: false }), true);
  assert.equal(hiddenByAnyMechanism({ visibility: 'visible', opacity: 0.05, inert: false }), true);
  assert.equal(hiddenByAnyMechanism({ visibility: 'visible', opacity: 1, inert: true }), true);
  assert.equal(hiddenByAnyMechanism({ visibility: 'visible', opacity: 0.9, inert: false }), false);
  assert.equal(hiddenByAnyMechanism({ opacity: 1 }), false);
  assert.throws(() => hiddenByAnyMechanism(null), /state must be an object/);
  assert.throws(() => hiddenByAnyMechanism({ opacity: Number.NaN }), /opacity/);
});

test('rectsEqual tolerates sub-pixel rounding but catches a real shift', () => {
  const base = { x: 10, y: 20, width: 100, height: 300 };
  assert.equal(rectsEqual(base, { x: 10.5, y: 19.6, width: 99.7, height: 300.4 }), true);
  assert.equal(rectsEqual(base, { ...base, y: 24 }), false);
  assert.equal(rectsEqual(base, { ...base, height: 280 }), false);
  assert.equal(rectsEqual(base, { ...base, y: 22 }, 2), true);
  assert.throws(() => rectsEqual(base, base, -1), /tolerance/);
});

test('secondsRemaining parses m:ss first, then minutes, then seconds', () => {
  assert.equal(secondsRemaining('14:59'), 899);
  assert.equal(secondsRemaining('Focus 0:05 left'), 5);
  assert.equal(secondsRemaining('24:00'), 1440);
  assert.equal(secondsRemaining('15 min'), 900);
  assert.equal(secondsRemaining('12 dk kaldı'), 720);
  assert.equal(secondsRemaining('59 s'), 59);
  assert.equal(secondsRemaining('no countdown'), null);
  assert.equal(secondsRemaining(''), null);
});

test('maxTransitionSeconds takes the largest duration and understands ms', () => {
  assert.equal(maxTransitionSeconds('180ms'), 0.18);
  assert.equal(maxTransitionSeconds('180ms, 0.2s'), 0.2);
  assert.equal(maxTransitionSeconds('0s'), 0);
  assert.equal(maxTransitionSeconds('0s, 0ms'), 0);
  assert.equal(maxTransitionSeconds(''), 0);
  assert.equal(maxTransitionSeconds('none'), 0);
  assert.equal(maxTransitionSeconds('1.5s'), 1.5);
});

test('countExternalRequests ignores the app origin and Tauri custom-protocol hosts', () => {
  const urls = [
    'https://tauri.localhost/assets/app.js',
    'http://ipc.localhost/call',
    'http://localhost:1420/dev.js',
    'data:text/plain,hello',
    'file:///C:/tmp/x.html',
    'https://example.com/tracker.js',
    'wss://example.com/socket',
    'not a url',
  ];
  const counted = countExternalRequests(urls, {
    allowedOrigins: ['https://app.example'],
    allowedHosts: ['tauri.localhost', 'ipc.localhost', 'localhost'],
  });
  assert.equal(counted.count, 2);
  assert.deepEqual(counted.external, [
    'https://example.com/tracker.js',
    'wss://example.com/socket',
  ]);
  const withApp = countExternalRequests(['https://app.example/x', 'https://other.example/y'], {
    allowedOrigins: ['https://app.example'],
  });
  assert.equal(withApp.count, 1);
  assert.throws(() => countExternalRequests('nope'), /array/);
});

test('U0.4d selector sets: canonical first, frozen, and identical in steps 62–65', () => {
  assert.equal(selectors.CARD_REMOVE[0], '[data-bs-card-remove]');
  assert.ok(Object.isFrozen(selectors.CARD_REMOVE));
  assert.ok(selectors.CARD_REMOVE_PATTERN.test('Remove from library'));
  assert.ok(selectors.CARD_REMOVE_PATTERN.test('Kütüphaneden kaldır'));
  assert.equal(selectors.TOAST_ACTION[0], '[data-bs-toast-action]');
  assert.ok(selectors.TOAST_ACTION.includes('[data-bs-toast-undo]'));
  assert.ok(selectors.UNDO_PATTERN.test('Undo'));
  assert.ok(selectors.UNDO_PATTERN.test('Geri al'));
  assert.equal(selectors.LIB_ADD[0], '[data-bs-add-books]');
  assert.ok(selectors.LIB_ADD.includes('.bs-lib-add'));
  assert.equal(selectors.SEARCH_BAR[0], '[data-bs-search-bar]');
  assert.equal(selectors.SEARCH_BUTTON, '[data-act="search"]');
  assert.equal(selectors.AMB_BUTTON, '[data-act="amb"]');
  assert.equal(selectors.AMB_PANEL[0], '[data-bs-amb-panel]');
  assert.equal(selectors.AMB_CHIP[0], '[data-bs-amb-chip]');
  assert.equal(selectors.AMB_VOLUME[0], '[data-bs-amb-volume]');
  assert.equal(selectors.AMB_OFF[0], '[data-bs-amb-off]');
  // "Quiet workshop" is a sound kind; the off pattern does not catch it.
  assert.equal(selectors.AMB_OFF_PATTERN.test('Quiet workshop'), false);
  assert.equal(selectors.AMB_OFF_PATTERN.test('Off'), true);
  assert.equal(selectors.FOCUS_BUTTON, '[data-act="focus"]');
  assert.equal(selectors.FOCUS_PANEL[0], '[data-bs-focus-panel]');
  assert.equal(selectors.FOCUS_PRESET[0], '[data-bs-focus-preset]');
  assert.equal(selectors.FOCUS_START[0], '[data-bs-focus-start]');
  assert.equal(selectors.FOCUS_CANCEL[0], '[data-bs-focus-cancel]');
  assert.equal(selectors.FOCUS_REMAINING[0], '[data-bs-focus-remaining]');
  assert.equal(selectors.FOCUS_SUMMARY[0], '[data-bs-focus-summary]');
  assert.equal(STEP62_SELECTORS.card, selectors.CARD);
  assert.equal(STEP62_SELECTORS.remove, selectors.CARD_REMOVE);
  assert.equal(STEP62_SELECTORS.toastAction, selectors.TOAST_ACTION);
  assert.equal(STEP62_SELECTORS.add, selectors.LIB_ADD);
  assert.equal(STEP63_SELECTORS.bar, selectors.TOOLBAR_BAR);
  assert.equal(STEP63_SELECTORS.pageArea, selectors.PAGE_AREA);
  assert.equal(STEP63_SELECTORS.searchBar, selectors.SEARCH_BAR);
  assert.equal(STEP63_SELECTORS.lookPanel, selectors.LOOK_PANEL);
  assert.equal(STEP64_SELECTORS.button, selectors.AMB_BUTTON);
  assert.equal(STEP64_SELECTORS.panel, selectors.AMB_PANEL);
  assert.equal(STEP64_SELECTORS.chip, selectors.AMB_CHIP);
  assert.equal(STEP64_SELECTORS.volume, selectors.AMB_VOLUME);
  assert.equal(STEP65_SELECTORS.button, selectors.FOCUS_BUTTON);
  assert.equal(STEP65_SELECTORS.preset, selectors.FOCUS_PRESET);
  assert.equal(STEP65_SELECTORS.remaining, selectors.FOCUS_REMAINING);
  assert.equal(STEP65_SELECTORS.summary, selectors.FOCUS_SUMMARY);
  for (const list of [
    selectors.CARD_REMOVE,
    selectors.TOAST_ACTION,
    selectors.LIB_ADD,
    selectors.SEARCH_BAR,
    selectors.AMB_PANEL,
    selectors.AMB_CHIP,
    selectors.AMB_VOLUME,
    selectors.AMB_OFF,
    selectors.FOCUS_PANEL,
    selectors.FOCUS_PRESET,
    selectors.FOCUS_START,
    selectors.FOCUS_CANCEL,
    selectors.FOCUS_REMAINING,
    selectors.FOCUS_SUMMARY,
  ]) {
    assert.ok(Object.isFrozen(list));
  }
});

test('U0.4d step sources derive selectors from _u-selectors.mjs', () => {
  for (const file of [
    '62-remove-undo.mjs',
    '63-quiet-reading.mjs',
    '64-ambience-ui.mjs',
    '65-focus-timer-ui.mjs',
  ]) {
    const source = readFileSync(new URL(`./steps/${file}`, import.meta.url), 'utf8');
    assert.ok(source.includes('./_u-selectors.mjs'), `${file} must import the shared selectors`);
  }
});

test('U0.4d step definitions declare the U plan scope (needs/phase/since/fixture)', async () => {
  const { loadSteps } = await import('./registry.mjs');
  const steps = await loadSteps(fileURLToPath(new URL('./steps/', import.meta.url)));
  const byId = new Map(steps.map((step) => [step.id, step]));
  for (const id of ['62', '63', '64', '65']) {
    const step = byId.get(id);
    assert.ok(step, `step ${id} must be shipped`);
    assert.equal(step.needs, 'exe', id);
    assert.equal(step.phase, 'U', id);
    assert.ok(step.fixture, `${id} must declare its positive-control fixture`);
  }
  // Steps 62 and 63 belong to the second package; 64/65 too.
  assert.equal(byId.get('62').since, 'U2');
  assert.equal(byId.get('63').since, 'U2');
  assert.equal(byId.get('64').since, 'U2');
  assert.equal(byId.get('65').since, 'U2');
});
