// Pure parts of the PDF reading-theme bench — colour maths, tokens parsing, filter matrix, screenshot
// analysis helpers, the synthetic PDF builder, the selection rule and the bench's own structural contract.
// No browser and no package: this file runs in the dependency-free `docs` CI job.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BENCH_PDF,
  IMAGE_BOUNDS,
  LIMITS,
  MAX_RGB_DISTANCE,
  READING_THEMES,
  applyFilterMatrix,
  bboxDelta,
  benchPageContent,
  buildBenchPdf,
  clampRect,
  contrastRatio,
  darkestPixels,
  decide,
  decodePng,
  evaluateCandidate,
  filterMatrix,
  formatReport,
  hexOf,
  imageComparison,
  inkBBox,
  intersectionFraction,
  maxChannelDelta,
  meanColorAt,
  measureHighlight,
  medianColor,
  paintedBBox,
  parseHexColor,
  parseReadingThemes,
  pearson,
  percentile,
  relativeLuminance,
  rgbDistance,
} from './pdf-theme-bench.mjs';
import { depTest } from './lib/optional-dep.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(join(HERE, 'pdf-theme-bench.mjs'), 'utf8');
const TOKENS = readFileSync(join(HERE, '..', 'docs', 'design', 'identity', 'tokens.css'), 'utf8');

/** A tiny image fixture: `rows` is an array of `[r,g,b]` pixels, one row per string length. */
function imageFromRows(rows) {
  const height = rows.length;
  const width = rows[0].length;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = rows[y][x];
      const offset = (y * width + x) * 4;
      data[offset] = color[0];
      data[offset + 1] = color[1];
      data[offset + 2] = color[2];
      data[offset + 3] = 255;
    }
  }
  return { width, height, data };
}

function fullRect(img) {
  return { left: 0, top: 0, width: img.width, height: img.height };
}

// ------------------------------------------------------------------------------------------- colour maths

test('parseHexColor reads 6- and 3-digit hex and rejects anything else', () => {
  assert.deepEqual(parseHexColor('#1A2B3C'), { r: 26, g: 43, b: 60 });
  assert.deepEqual(parseHexColor('#abc'), { r: 170, g: 187, b: 204 });
  assert.deepEqual(parseHexColor('  #FAF9F6  '), { r: 250, g: 249, b: 246 });
  for (const bad of ['#12345', 'FAF9F6', '#GGGGGG', '', null]) {
    assert.throws(() => parseHexColor(bad), TypeError, String(bad));
  }
  assert.equal(hexOf({ r: 26, g: 43, b: 60 }), '#1a2b3c');
});

test('parseReadingThemes reads the real tokens.css: five themes, exact values, no duplicated constants', () => {
  const themes = parseReadingThemes(TOKENS);
  assert.deepEqual(Object.keys(themes), READING_THEMES);
  assert.deepEqual(themes.paper.bg, { r: 250, g: 249, b: 246 });
  assert.deepEqual(themes.paper.text, { r: 26, g: 26, b: 26 });
  assert.deepEqual(themes.sepia.bg, { r: 244, g: 236, b: 216 });
  assert.deepEqual(themes.sepia.text, { r: 59, g: 47, b: 47 });
  assert.deepEqual(themes.dark.bg, { r: 22, g: 21, b: 20 });
  assert.deepEqual(themes.dark.text, { r: 216, g: 212, b: 204 });
  assert.deepEqual(themes.eink.bg, { r: 242, g: 242, b: 240 });
  assert.deepEqual(themes.eink.text, { r: 17, g: 17, b: 17 });
  assert.deepEqual(themes.lantern.bg, { r: 22, g: 16, b: 10 });
  assert.deepEqual(themes.lantern.text, { r: 230, g: 184, b: 111 });
  // The `:root, [data-reading-theme="paper"]` block must be found through the attribute selector.
  assert.equal(themes.paper.bgHex, '#faf9f6');
  assert.deepEqual(
    parseReadingThemes('[data-reading-theme="paper"] { --bs-reader-text: #111; }'),
    {},
  );
});

test('contrastRatio is WCAG 2.x: 21 for black on white, 1 for identical colours', () => {
  const black = { r: 0, g: 0, b: 0 };
  const white = { r: 255, g: 255, b: 255 };
  assert.equal(relativeLuminance(black), 0);
  assert.equal(relativeLuminance(white), 1);
  assert.ok(Math.abs(contrastRatio(black, white) - 21) < 1e-9);
  assert.equal(contrastRatio(white, white), 1);
  assert.ok(Math.abs(contrastRatio(white, black) - 21) < 1e-9);
  // The five reading themes must clear the AA text threshold on their own tokens (sanity of the source).
  const themes = parseReadingThemes(TOKENS);
  for (const name of READING_THEMES) {
    const ratio = contrastRatio(themes[name].text, themes[name].bg);
    assert.ok(ratio >= 4.5, `${name} token contrast ${ratio.toFixed(2)}`);
  }
});

test('rgbDistance and maxChannelDelta are the documented metrics', () => {
  assert.equal(rgbDistance({ r: 0, g: 0, b: 0 }, { r: 0, g: 0, b: 0 }), 0);
  assert.ok(Math.abs(rgbDistance({ r: 0, g: 0, b: 0 }, { r: 255, g: 0, b: 0 }) - 255) < 1e-9);
  assert.ok(Math.abs(MAX_RGB_DISTANCE - 441.6729559) < 1e-6);
  assert.equal(maxChannelDelta({ r: 10, g: 20, b: 30 }, { r: 10, g: 20, b: 30 }), 0);
  assert.equal(maxChannelDelta({ r: 10, g: 20, b: 30 }, { r: 22, g: 20, b: 0 }), 30);
});

test('percentile is nearest-rank (ceil(p/100*n)) and rejects bad input', () => {
  const values = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(values, 50), 50);
  assert.equal(percentile(values, 95), 95);
  assert.equal(percentile(values, 100), 100);
  assert.equal(percentile([7], 50), 7);
  assert.equal(percentile([3, 1, 2], 50), 2);
  assert.throws(() => percentile([], 50), TypeError);
  assert.throws(() => percentile([1], 0), RangeError);
  assert.throws(() => percentile([1], 101), RangeError);
  // Shuffled input must not matter.
  assert.equal(percentile([5, 1, 9, 3, 7], 50), 5);
});

// ------------------------------------------------------------------------------------------- A2 filter

test('filterMatrix maps white paper to --bs-reader-bg and black ink to --bs-reader-text exactly', () => {
  for (const name of READING_THEMES) {
    const themes = parseReadingThemes(TOKENS);
    const theme = themes[name];
    const values = filterMatrix(theme).split(' ').map(Number);
    assert.equal(values.length, 20);
    const white = applyFilterMatrix(values, [1, 1, 1, 1]);
    const black = applyFilterMatrix(values, [0, 0, 0, 1]);
    const tolerance = 2e-6;
    assert.ok(Math.abs(white[0] - theme.bg.r / 255) < tolerance, `${name} white r`);
    assert.ok(Math.abs(white[1] - theme.bg.g / 255) < tolerance, `${name} white g`);
    assert.ok(Math.abs(white[2] - theme.bg.b / 255) < tolerance, `${name} white b`);
    assert.ok(Math.abs(black[0] - theme.text.r / 255) < tolerance, `${name} black r`);
    assert.ok(Math.abs(black[1] - theme.text.g / 255) < tolerance, `${name} black g`);
    assert.ok(Math.abs(black[2] - theme.text.b / 255) < tolerance, `${name} black b`);
    // Alpha is preserved (a solid canvas stays solid; the page paper comes from the filter, not from alpha).
    assert.deepEqual(applyFilterMatrix(values, [0, 0, 0, 1]).slice(3), [1]);
    assert.deepEqual(applyFilterMatrix(values, [1, 1, 1, 0]).slice(3), [0]);
  }
});

test('filterMatrix is a positive luminance ramp on light themes and inverts on dark themes', () => {
  const themes = parseReadingThemes(TOKENS);
  const lumaOf = (values, input) => {
    const [r, g, b] = applyFilterMatrix(values, [input, input, input, 1]);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const paper = filterMatrix(themes.paper).split(' ').map(Number);
  const dark = filterMatrix(themes.dark).split(' ').map(Number);
  // Grey rungs must move monotonically in the direction the theme demands.
  assert.ok(lumaOf(paper, 0.25) < lumaOf(paper, 0.75), 'paper keeps dark ink dark');
  assert.ok(lumaOf(dark, 0.25) > lumaOf(dark, 0.75), 'dark theme flips the page');
  // Mid-grey sits strictly between the two theme tokens in both directions.
  const mid = lumaOf(paper, 0.5);
  assert.ok(mid > lumaOf(paper, 0) && mid < lumaOf(paper, 1));
});

// ------------------------------------------------------------------------------------------- screenshot maths

test('medianColor and meanColorAt ignore a stray pixel respectively average the mask', () => {
  const img = imageFromRows([
    [
      [10, 10, 10],
      [10, 10, 10],
      [10, 10, 10],
      [250, 250, 250],
    ],
  ]);
  assert.deepEqual(medianColor(img, fullRect(img)), { r: 10, g: 10, b: 10 });
  const entries = darkestPixels(img, fullRect(img), 0.5);
  assert.equal(entries.length, 2);
  assert.deepEqual(meanColorAt(img, entries), { r: 10, g: 10, b: 10 });
});

test('darkestPixels returns the lowest-luminance fraction and never a fake count', () => {
  const rows = [];
  for (let y = 0; y < 10; y += 1) {
    const row = [];
    for (let x = 0; x < 10; x += 1) row.push([x * 10 + y, x * 10 + y, x * 10 + y]);
    rows.push(row);
  }
  const img = imageFromRows(rows);
  const mask = darkestPixels(img, fullRect(img), 0.02);
  assert.equal(mask.length, 2); // max(1, floor(100 * 0.02))
  assert.deepEqual(
    mask.map((entry) => entry.luma),
    [0, 1],
  );
  // Single-pixel region still yields one sample.
  assert.equal(darkestPixels(img, { left: 3, top: 3, width: 1, height: 1 }, 0.02).length, 1);
  assert.throws(() => darkestPixels(img, { left: 99, top: 99, width: 4, height: 4 }), RangeError);
});

// depTest: the screenshot decode path needs pngjs, so it runs only when the root install is present
// (`docs` CI job skips it; BS_REQUIRE_DEPS=1 turns a missing package into a failure).
depTest(
  'pngjs',
  'decodePng turns a real PNG into RGBA pixels (the screenshot path)',
  async (pngjs) => {
    const { PNG } = pngjs;
    const source = new PNG({ width: 2, height: 1 });
    source.data.set([10, 20, 30, 255, 40, 50, 60, 255]);
    const img = await decodePng(pngjs, PNG.sync.write(source));
    assert.equal(img.width, 2);
    assert.equal(img.height, 1);
    assert.deepEqual([...img.data.subarray(0, 8)], [10, 20, 30, 255, 40, 50, 60, 255]);
  },
);

test('clampRect clips to the image and rejects a rect that falls outside', () => {
  const img = imageFromRows([
    [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ],
  ]);
  assert.deepEqual(clampRect({ left: -2, top: -2, width: 5, height: 5 }, img.width, img.height), {
    left: 0,
    top: 0,
    width: 3,
    height: 1,
  });
  // A fully outside rect throws instead of silently measuring nothing.
  assert.throws(() => clampRect({ left: 10, top: 10, width: 5, height: 5 }, img.width, img.height));
});

test('pearson reports r, the least-squares line and tolerates constant input', () => {
  const xs = [1, 2, 3, 4];
  const ys = [2, 4, 6, 8];
  const fit = pearson(xs, ys);
  assert.ok(Math.abs(fit.r - 1) < 1e-12);
  assert.ok(Math.abs(fit.slope - 2) < 1e-12);
  assert.ok(Math.abs(fit.intercept) < 1e-12);
  const inverse = pearson(xs, [8, 6, 4, 2]);
  assert.ok(Math.abs(inverse.r + 1) < 1e-12);
  const flat = pearson(xs, [3, 3, 3, 3]);
  assert.equal(flat.r, 0);
  assert.equal(flat.slope, 0);
  assert.equal(flat.intercept, 3);
});

test('imageComparison: identical -> zero, inverted -> |r| 1, noise -> large residual', () => {
  const reference = imageFromRows([
    [
      [0, 0, 0],
      [80, 80, 80],
      [160, 160, 160],
      [255, 255, 255],
    ],
  ]);
  const same = imageComparison(reference, reference, fullRect(reference));
  assert.equal(same.meanDistance, 0);
  assert.equal(same.distanceNorm, 0);
  assert.ok(Math.abs(same.correlation - 1) < 1e-9);
  assert.equal(same.residualRms, 0);

  const inverted = imageFromRows([
    [
      [255, 255, 255],
      [175, 175, 175],
      [95, 95, 95],
      [0, 0, 0],
    ],
  ]);
  const flipped = imageComparison(reference, inverted, fullRect(reference));
  assert.ok(Math.abs(flipped.correlation + 1) < 1e-9);
  assert.ok(flipped.correlationAbs > 0.999);

  const noisy = imageFromRows([
    [
      [12, 200, 3],
      [250, 10, 90],
      [0, 255, 40],
      [200, 0, 130],
    ],
  ]);
  const broken = imageComparison(reference, noisy, fullRect(reference));
  assert.ok(broken.residualRms > 12, `residual ${broken.residualRms}`);
  assert.ok(broken.distanceNorm > 0.1);
});

test('inkBBox finds the glyph extent in light and dark themes and ignores the paper', () => {
  const rows = [];
  for (let y = 0; y < 20; y += 1) {
    const row = [];
    for (let x = 0; x < 40; x += 1) {
      row.push(y >= 8 && y < 12 && x >= 10 && x < 30 ? [0, 0, 0] : [250, 250, 250]);
    }
    rows.push(row);
  }
  const light = imageFromRows(rows);
  const lightBox = inkBBox(light, fullRect(light));
  assert.deepEqual(
    { left: lightBox.left, top: lightBox.top, width: lightBox.width, height: lightBox.height },
    { left: 10, top: 8, width: 20, height: 4 },
  );
  // The same structure inverted (light ink on dark paper) gives the same bbox: the check is theme-agnostic.
  const dark = imageFromRows(
    rows.map((row) => row.map((color) => (color[0] === 0 ? [216, 212, 204] : [22, 21, 20]))),
  );
  const darkBox = inkBBox(dark, fullRect(dark));
  assert.deepEqual(
    { left: darkBox.left, top: darkBox.top, width: darkBox.width, height: darkBox.height },
    { left: 10, top: 8, width: 20, height: 4 },
  );
  // A flat region has no ink: null, never a fake box.
  assert.equal(
    inkBBox(
      imageFromRows([
        [
          [5, 5, 5],
          [5, 5, 5],
        ],
      ]),
      { left: 0, top: 0, width: 2, height: 1 },
    ),
    null,
  );
});

test('bboxDelta and intersectionFraction measure what the highlight check needs', () => {
  const box = { left: 10, top: 20, width: 100, height: 30 };
  assert.equal(bboxDelta(box, { ...box }), 0);
  assert.equal(bboxDelta(box, { ...box, left: 11 }), 1);
  assert.equal(bboxDelta(box, { ...box, top: 23 }), 3);
  assert.equal(intersectionFraction(box, box), 1);
  const half = { left: 10, top: 20, width: 50, height: 30 };
  assert.equal(intersectionFraction(half, box), 1);
  assert.ok(Math.abs(intersectionFraction(box, half) - 0.5) < 1e-9);
  assert.equal(intersectionFraction(box, { left: 0, top: 0, width: 1, height: 1 }), 0);
});

test('paintedBBox locates the changed rect and measureHighlight combines the three checks', () => {
  const width = 60;
  const height = 30;
  const blank = (paint) => {
    const data = Buffer.alloc(width * height * 4, 255);
    if (paint) {
      for (let y = 10; y < 16; y += 1) {
        for (let x = 20; x < 45; x += 1) {
          const offset = (y * width + x) * 4;
          data[offset] = 98;
          data[offset + 1] = 79;
          data[offset + 2] = 10;
        }
      }
    }
    return { width, height, data };
  };
  const plain = blank(false);
  const painted = blank(true);
  const region = { left: 0, top: 0, width, height };
  const box = paintedBBox(painted, plain, region);
  assert.deepEqual(
    { left: box.left, top: box.top, width: box.width, height: box.height },
    { left: 20, top: 10, width: 25, height: 6 },
  );
  assert.equal(paintedBBox(plain, plain, region), null);

  const glyphRows = [];
  for (let y = 0; y < height; y += 1) {
    const row = [];
    for (let x = 0; x < width; x += 1) {
      row.push(y >= 11 && y < 15 && x >= 22 && x < 43 ? [0, 0, 0] : [255, 255, 255]);
    }
    glyphRows.push(row);
  }
  const reference = imageFromRows(glyphRows);
  const textBox = { left: 20, top: 10, width: 25, height: 6 };
  const sample = measureHighlight({
    referenceShot: reference,
    candidateShot: reference,
    highlightShot: painted,
    textBox,
    region,
  });
  assert.equal(sample.inkShiftPx, 0);
  assert.equal(sample.paintedVsTextBoxPx, 0);
  assert.equal(sample.intersection, 1);
  assert.deepEqual(
    {
      left: sample.inkBox.left,
      top: sample.inkBox.top,
      width: sample.inkBox.width,
      height: sample.inkBox.height,
    },
    { left: 22, top: 11, width: 21, height: 4 },
  );
});

// ------------------------------------------------------------------------------------------- synthetic PDF

function xrefOffsetOf(pdfText) {
  const match = /startxref\n(\d+)\n%%EOF/.exec(pdfText);
  assert.ok(match, 'startxref is present');
  return Number(match[1]);
}

test('buildBenchPdf writes a valid classic-xref PDF with text, vectors and one image', () => {
  const pdf = buildBenchPdf({ pages: 3 });
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.endsWith('%%EOF\n'));

  const size = Number(/\/Size (\d+)/.exec(text)[1]);
  assert.equal(size, 4 + 3 * 2 + 1);
  assert.equal(Number(/\/Count (\d+)/.exec(text)[1]), 3);
  assert.match(text, /\/Type \/Page /);
  assert.match(text, /\/BaseFont \/Helvetica/);
  assert.match(text, /\/Subtype \/Image/);
  assert.match(text, /\/ColorSpace \/DeviceRGB/);
  assert.match(text, /\/Kids \[5 0 R 7 0 R 9 0 R\]/);

  // Every xref entry points at the matching `N 0 obj` header (a broken offset would make PDF.js fail).
  const xrefAt = text.indexOf('xref\n0 ');
  assert.ok(xrefAt > 0);
  const headerLength = `xref\n0 ${size}\n`.length;
  assert.equal(
    text.slice(xrefAt + headerLength, xrefAt + headerLength + 20),
    '0000000000 65535 f \n',
  );
  for (let id = 1; id < size; id += 1) {
    const entryAt = xrefAt + headerLength + id * 20;
    const entry = text.slice(entryAt, entryAt + 20);
    assert.match(entry, /^\d{10} 00000 n \n$/, `entry ${id}`);
    const offset = Number(entry.slice(0, 10));
    assert.ok(
      text.startsWith(`${id} 0 obj\n`, offset),
      `xref entry ${id} -> ${offset} should point at "${id} 0 obj"`,
    );
  }
  const startxref = xrefOffsetOf(text);
  assert.equal(text.slice(startxref, startxref + 4), 'xref');

  // The content stream covers all three ingredients the bench needs.
  const content = benchPageContent(1, 3);
  assert.match(content, /\(BookSmith page theme bench\) Tj/);
  assert.match(content, /Page 1 of 3/);
  assert.match(content, / re f /);
  assert.match(content, / c f /);
  assert.match(content, /\/Im0 Do/);
  // Deterministic bytes: the same options produce the same buffer.
  assert.ok(buildBenchPdf({ pages: 3 }).equals(pdf));
  assert.ok(!buildBenchPdf({ pages: 4 }).equals(pdf));
});

test('bench image dimensions and page geometry match what the pixel checks assume', () => {
  assert.equal(BENCH_PDF.image.side, 64);
  const pdf = buildBenchPdf({ pages: 1 });
  const text = pdf.toString('latin1');
  assert.match(text, /\/Width 64 \/Height 64/);
  assert.match(text, /\/MediaBox \[0 0 595 842\]/);
  // The solid black rect must cover at least 2% of the page, or the darkest-2% mask stops being pure ink.
  const rectArea = 120 * 90;
  assert.ok(rectArea >= 0.02 * 595 * 842, `${rectArea} vs ${0.02 * 595 * 842}`);
});

// ------------------------------------------------------------------------------------------- selection rule

const HEALTHY_HIGHLIGHT = {
  inkBox: { left: 62, top: 72, width: 236, height: 18, count: 900 },
  inkShiftPx: 0,
  paintedBox: { left: 60, top: 70, width: 240, height: 22, count: 5280 },
  paintedVsTextBoxPx: 0,
  intersection: 1,
};

const HEALTHY_PIXELS = {
  margin: { r: 250, g: 249, b: 246 },
  marginDev: 0,
  ink: { r: 26, g: 26, b: 26 },
  inkDev: 0,
  contrast: 15.5,
  image: {
    meanDistance: 100,
    distanceNorm: 0.226,
    correlation: 0.99,
    correlationAbs: 0.99,
    residualRms: 1.2,
  },
  highlight: HEALTHY_HIGHLIGHT,
};

function healthyMeasurements() {
  const themes = [...READING_THEMES];
  const parsed = parseReadingThemes(TOKENS);
  const themesHex = {};
  const pixels = { a2: {}, b: {} };
  const switches = { a2: {}, b: {} };
  const turns = { a2: {}, b: {} };
  for (const name of themes) themesHex[name] = parsed[name];
  for (const name of themes) {
    for (const mode of ['a2', 'b']) {
      pixels[mode][name] = {
        ...HEALTHY_PIXELS,
        image: { ...HEALTHY_PIXELS.image },
        highlight: { ...HEALTHY_PIXELS.highlight },
      };
      switches[mode][name] = 4;
      turns[mode][name] = Array.from({ length: 50 }, (_, i) => 20 + (i % 3));
    }
  }
  return {
    themes,
    themesHex,
    baselineTurns: Array.from({ length: 50 }, (_, i) => 20 + (i % 3)),
    turns,
    switches,
    pixels,
  };
}

test('decide keeps A2 when everything passes (the plan default)', () => {
  const decision = decide(healthyMeasurements());
  assert.equal(decision.choice, 'A2');
  assert.equal(decision.a2.ok, true, decision.a2.failures.join('; '));
  assert.equal(decision.b.ok, true, decision.b.failures.join('; '));
  assert.equal(decision.a2.pageTurn.deltaP95, 0);
});

test('decide switches to B for each A2 plan-threshold failure, and names the cause', () => {
  // Rule (a) + (b) + the <200 ms theme-switch target. Image metrics are NOT here by design.
  const cases = [
    ['margin', (m) => (m.pixels.a2.dark.marginDev = 13), /page margin/],
    ['ink', (m) => (m.pixels.a2.lantern.inkDev = 41), /ink #/],
    ['contrast', (m) => (m.pixels.a2.paper.contrast = 4.4), /contrast 4.40/],
    ['switch', (m) => (m.switches.a2.sepia = 201), /theme switch/],
  ];
  for (const [label, mutate, pattern] of cases) {
    const measurements = healthyMeasurements();
    mutate(measurements);
    const decision = decide(measurements);
    assert.equal(decision.choice, 'B', label);
    assert.equal(decision.a2.ok, false, label);
    assert.match(decision.a2.failures.join('\n'), pattern, label);
  }
});

test('image metrics are informational: A2 stays chosen when the image bounds are missed', () => {
  const measurements = healthyMeasurements();
  measurements.pixels.a2.dark.image.residualRms = 30;
  measurements.pixels.a2.paper.image.distanceNorm = 0.9;
  const decision = decide(measurements);
  assert.equal(decision.choice, 'A2');
  assert.equal(decision.a2.ok, true);
  assert.deepEqual(decision.a2.failures, []);
  assert.equal(decision.a2.perTheme.dark.imageWithinBounds, false);
  assert.equal(decision.a2.perTheme.paper.imageWithinBounds, false);
  assert.equal(decision.a2.perTheme.sepia.imageWithinBounds, true);
  // The bounds are exported and documented as informational; they are not part of LIMITS (which gates).
  assert.equal(IMAGE_BOUNDS.distanceNormMax, 0.6);
  assert.equal(IMAGE_BOUNDS.correlationAbsMin, 0.9);
  assert.equal(IMAGE_BOUNDS.residualRmsMax, 12);
  assert.equal(Object.hasOwn(LIMITS, 'imageDistanceMax'), false);
});

test('A2 stays chosen when B fails plan thresholds (B never flips the choice)', () => {
  const measurements = healthyMeasurements();
  measurements.pixels.b.paper.marginDev = 30;
  measurements.switches.b.dark = 400;
  const decision = decide(measurements);
  assert.equal(decision.b.ok, false);
  assert.match(decision.b.failures.join('\n'), /page margin/);
  assert.equal(decision.choice, 'A2');
  assert.equal(decision.a2.ok, true);
});

test('decide switches to B when the A2 page turn grows more than 10 ms over the baseline p95', () => {
  const measurements = healthyMeasurements();
  // Baseline p95 = 22 ms; make one A2 theme's p95 40 ms (well past +10).
  measurements.turns.a2.paper = Array.from({ length: 50 }, () => 40);
  const decision = decide(measurements);
  assert.equal(decision.choice, 'B');
  assert.match(decision.a2.failures.join('\n'), /page turn p95/);
  // B is not judged by the A2 page-turn rule (its re-render is a design property, not a regression).
  assert.equal(decision.b.ok, true, decision.b.failures.join('; '));
});

test('the +10 ms rule is strict: exactly +10 is still A2', () => {
  const measurements = healthyMeasurements();
  const baselineP95 = percentile(measurements.baselineTurns, 95); // 22 ms
  const exact = baselineP95 + 10;
  measurements.turns.a2.paper = Array.from({ length: 50 }, (_, i) =>
    i < 47 ? baselineP95 - 2 : exact,
  );
  assert.equal(percentile(measurements.turns.a2.paper, 95), exact);
  const decision = decide(measurements);
  assert.equal(decision.a2.ok, true, decision.a2.failures.join('; '));
});

test('evaluateCandidate reports p50/p95 and the thresholds it used', () => {
  const measurements = healthyMeasurements();
  const a2 = evaluateCandidate('a2', measurements);
  // Nearest-rank p50 of 50 samples is the 25th smallest: 17 x 20, 17 x 21, 16 x 22 -> 21; p95 is the 48th -> 22.
  assert.equal(a2.perTheme.paper.p50, 21);
  assert.equal(a2.perTheme.paper.p95, 22);
  assert.equal(LIMITS.pageTurnP95DeltaMsMax, 10);
  assert.equal(LIMITS.themeSwitchMsMax, 200);
  assert.equal(LIMITS.marginChannelMax, 12);
  assert.equal(LIMITS.inkChannelMax, 40);
  assert.equal(LIMITS.contrastMin, 4.5);
  const report = formatReport({
    meta: {
      chrome: 'test',
      pdfjsVersion: '0',
      turns: 50,
      tokensSha256: 'a'.repeat(64),
    },
    baseline: { turnsP50: 20, turnsP95: 22 },
    decision: decide(measurements),
    consoleErrors: [],
  });
  assert.match(report, /RESULT: A2/);
  assert.match(report, /A2\s+page-turn p95/);
});

// ------------------------------------------------------------------------------------------- bench contract

test('the bench takes pixels from real screenshots, never from getImageData', () => {
  assert.match(SOURCE, /Page\.captureScreenshot/);
  assert.doesNotMatch(SOURCE, /\.getImageData\s*\(/);
  // The SVG filter must force sRGB; SVG defaults to linearRGB and would shift midtones/antialiased text.
  assert.match(SOURCE, /color-interpolation-filters="sRGB"/);
  assert.match(SOURCE, /feColorMatrix/);
  // The two candidates are actually wired: A2 through a CSS filter url(), B through pageColors.
  assert.match(SOURCE, /url\(#bs-page-map\)/);
  assert.match(SOURCE, /pageColors = \{ foreground: colors\.text, background: colors\.bg \}/);
  // The highlight check paints a synthetic overlay at the real text box and screenshots it.
  assert.match(SOURCE, /window\.__bench\.highlight\(true\)/);
  assert.match(SOURCE, /async textBox\(\)/);
  assert.match(SOURCE, /measureHighlight\(/);
});

test('the bench loads its packages only through optionalImport (dependency-free docs job)', () => {
  assert.match(SOURCE, /optionalImport\('playwright-core'\)/);
  assert.match(SOURCE, /optionalImport\('pngjs'\)/);
  // No static bare import (the repo-wide deps-free test scans this file's closure too).
  assert.doesNotMatch(SOURCE, /^\s*import .* from '(?!node:|\.)/m);
});

test('the bench reads the reading theme tokens from tokens.css instead of copying values', () => {
  assert.match(SOURCE, /docs', 'design', 'identity', 'tokens\.css'/);
  assert.match(SOURCE, /parseReadingThemes\(tokensCss\)/);
});
