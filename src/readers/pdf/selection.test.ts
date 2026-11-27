// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applyCropWindow } from './crop';
import { layoutTextItems, locatorToRects, type PdfLocator, type Rect } from './locator';
import {
  charRangeToRects,
  selectionPageContainer,
  selectionToLocator,
  type SelectionPageContext,
} from './selection';

// Selection → locator → screen on a rotated (/Rotate 90/180/270) page.
// The transform math runs through the real code; only `Range.getClientRects`, which jsdom lacks, is faked, and screen
// coordinates come from PDF.js's real `PageViewport` matrix (an independent source of truth).

type ViewBox = [number, number, number, number];
/** Default MediaBox; two boxes with non-zero origin are covered below. */
const DEFAULT_VIEW_BOX: ViewBox = [0, 0, 600, 800];
const OFFSET_VIEW_BOXES: ViewBox[] = [
  [20, 30, 632, 822],
  [-100, 50, 512, 300],
];
const SCALE = 1.5;
/** Container position in the window: rectangles must be measured relative to the container. */
const ORIGIN = { left: 100, top: 50 };

interface SpanSpec {
  text: string;
  /** Unrotated page, top-left origin, PDF units. */
  rect: Rect;
}

// Two lines: line 1 is two adjacent pieces, line 2 one piece; to the right of line 1,
// after a large gap, a second-column piece (must not merge).
const SPANS: SpanSpec[] = [
  { text: 'Hello ', rect: { x: 60, y: 100, w: 90, h: 20 } },
  { text: 'world', rect: { x: 154, y: 100, w: 80, h: 20 } },
  { text: 'second line', rect: { x: 60, y: 130, w: 170, h: 20 } },
  { text: 'column two', rect: { x: 400, y: 100, w: 120, h: 20 } },
];

const displayRects = new WeakMap<Element, Rect>();
let originalGetClientRects: typeof Range.prototype.getClientRects | undefined;

beforeEach(() => {
  originalGetClientRects = Range.prototype.getClientRects;
  // Missing in jsdom: returns the recorded screen box of the span that contains the text node.
  Range.prototype.getClientRects = function getClientRects(this: Range): DOMRectList {
    const node = this.startContainer;
    const element = node instanceof Element ? node : node.parentElement;
    const rect = element === null ? undefined : displayRects.get(element);
    if (rect === undefined) return [] as unknown as DOMRectList;
    return [
      {
        left: ORIGIN.left + rect.x,
        top: ORIGIN.top + rect.y,
        width: rect.w,
        height: rect.h,
        right: ORIGIN.left + rect.x + rect.w,
        bottom: ORIGIN.top + rect.y + rect.h,
      },
    ] as unknown as DOMRectList;
  };
});

afterEach(() => {
  if (originalGetClientRects === undefined) {
    // @ts-expect-error — it was undefined in jsdom initially; restore that state before the test.
    delete Range.prototype.getClientRects;
  } else {
    Range.prototype.getClientRects = originalGetClientRects;
  }
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

/**
 * Exact equivalent of the PDF.js `PageViewport` matrix (pdfjs-dist 6.4.299, `PageViewport`
 * constructor; the class is not exported by the package) for viewBox `[0, 0, w, h]`.
 * The test uses it as a source of truth independent of production code.
 */
class TestViewport {
  readonly width: number;
  readonly height: number;
  private readonly m: [number, number, number, number, number, number];

  constructor(
    rotation: number,
    readonly viewBox: ViewBox,
  ) {
    const table: Record<number, [number, number, number, number]> = {
      0: [1, 0, 0, -1],
      90: [0, 1, 1, 0],
      180: [-1, 0, 0, 1],
      270: [0, -1, -1, 0],
    };
    const [a, b, c, d] = table[rotation % 360] as [number, number, number, number];
    const [x0, y0, x1, y1] = viewBox;
    const cx = (x1 + x0) / 2;
    const cy = (y1 + y0) / 2;
    const swapped = a === 0;
    const offX = Math.abs(swapped ? cy - y0 : cx - x0) * SCALE;
    const offY = Math.abs(swapped ? cx - x0 : cy - y0) * SCALE;
    this.width = (swapped ? y1 - y0 : x1 - x0) * SCALE;
    this.height = (swapped ? x1 - x0 : y1 - y0) * SCALE;
    this.m = [
      a * SCALE,
      b * SCALE,
      c * SCALE,
      d * SCALE,
      offX - a * SCALE * cx - c * SCALE * cy,
      offY - b * SCALE * cx - d * SCALE * cy,
    ];
  }

  convertToViewportPoint(x: number, y: number): [number, number] {
    const [m0, m1, m2, m3, m4, m5] = this.m;
    return [m0 * x + m2 * y + m4, m1 * x + m3 * y + m5];
  }
}

function viewportFor(rotation: number, viewBox: ViewBox): TestViewport {
  return new TestViewport(rotation, viewBox);
}

/** Unrotated top-left-origin PDF-unit rectangle → displayed CSS px. */
function toDisplay(viewport: TestViewport, rect: Rect): Rect {
  // Unrotated top-left (u, v) → PDF point (x0 + u, y1 − v).
  const [x0, , , y1] = viewport.viewBox;
  const [x1, y1p] = viewport.convertToViewportPoint(x0 + rect.x, y1 - rect.y);
  const [x2, y2p] = viewport.convertToViewportPoint(x0 + rect.x + rect.w, y1 - (rect.y + rect.h));
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1p, y2p),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2p - y1p),
  };
}

interface Fixture {
  context: SelectionPageContext;
  spans: HTMLElement[];
  viewport: TestViewport;
  pageSize: { w: number; h: number };
}

interface BuildOptions {
  viewBox?: ViewBox;
  spans?: SpanSpec[];
  /**
   * The `--rotate` (degrees) PDF.js writes on the span = the text's angle in UNROTATED page space;
   * the page `/Rotate` is not included (the view rotation is applied by the container CSS).
   * Screen angle = this angle + `rotation`. Default 0: horizontal text in page space
   * (the property is not written when 0).
   */
  angle?: number;
}

function buildPage(rotation: number, options: BuildOptions = {}): Fixture {
  const viewBox = options.viewBox ?? DEFAULT_VIEW_BOX;
  const specs = options.spans ?? SPANS;
  const angle = options.angle ?? 0;
  const viewport = viewportFor(rotation, viewBox);
  const pageSize = { w: viewBox[2] - viewBox[0], h: viewBox[3] - viewBox[1] };
  const container = document.createElement('div');
  container.getBoundingClientRect = () =>
    ({
      left: ORIGIN.left,
      top: ORIGIN.top,
      width: viewport.width,
      height: viewport.height,
      right: ORIGIN.left + viewport.width,
      bottom: ORIGIN.top + viewport.height,
    }) as DOMRect;
  const root = document.createElement('div');
  container.append(root);
  document.body.append(container);

  const spanIndex = new Map<Element, number>();
  const spans: HTMLElement[] = [];
  specs.forEach((spec, index) => {
    const span = document.createElement('span');
    span.textContent = spec.text;
    if (angle !== 0) span.style.setProperty('--rotate', `${angle}deg`);
    root.append(span);
    spanIndex.set(span, index);
    displayRects.set(span, toDisplay(viewport, spec.rect));
    spans.push(span);
  });
  const layout = layoutTextItems(specs.map((spec) => ({ str: spec.text, hasEOL: false })));
  return {
    viewport,
    spans,
    pageSize,
    context: {
      page: 1,
      pageLabel: null,
      pageSize,
      rotation,
      scale: SCALE,
      pageText: layout.text,
      container,
      root,
      spanIndex,
      slices: layout.slices,
    },
  };
}

function select(from: HTMLElement, to: HTMLElement): Selection {
  const selection = window.getSelection();
  if (selection === null) throw new Error('jsdom selection missing');
  const range = document.createRange();
  range.setStart(from.firstChild as Text, 0);
  range.setEnd(to.firstChild as Text, (to.firstChild as Text).length);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

/** Expected merged line boxes (unrotated PDF units, top-left origin). */
const EXPECTED_LINES: Rect[] = [
  { x: 60, y: 100, w: 174, h: 20 }, // 'Hello ' + 'world'
  { x: 60, y: 130, w: 170, h: 20 }, // 'second line'
];

function expectClose(actual: Rect, expected: Rect, tolerance: number): void {
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actual.w - expected.w)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actual.h - expected.h)).toBeLessThanOrEqual(tolerance);
}

/** Locator box (0..1, unrotated) → PDF units. */
function inPdfUnits(rect: Rect, size: { w: number; h: number }): Rect {
  return { x: rect.x * size.w, y: rect.y * size.h, w: rect.w * size.w, h: rect.h * size.h };
}

function storedRects(locator: PdfLocator | null, size: { w: number; h: number }): Rect[] {
  return (locator?.segments?.[0]?.rects ?? []).map((rect) => inPdfUnits(rect, size));
}

describe('selectionToLocator — döndürülmüş sayfa', () => {
  describe.each([DEFAULT_VIEW_BOX, ...OFFSET_VIEW_BOXES].map((box) => [box]))(
    'viewBox %j',
    (viewBox) => {
      it.each([0, 90, 180, 270])(
        'rotated_page_selection_yields_locator (rotation %i)',
        (rotation) => {
          const { context, spans, viewport, pageSize } = buildPage(rotation, { viewBox });
          const locator = selectionToLocator(select(spans[0]!, spans[2]!), context);

          expect(locator).not.toBeNull();
          if (locator === null) return;
          expect(locator.rotation).toBe(rotation);
          expect(locator.page_size).toEqual(pageSize);
          expect(locator.quote).toBe('Hello worldsecond line');

          // Rectangles are independent of rotation: normalized on an unrotated page, within ±1 PDF unit.
          const stored = storedRects(locator, pageSize);
          expect(stored).toHaveLength(2);
          stored.forEach((rect, index) => {
            expectClose(rect, EXPECTED_LINES[index]!, 1);
          });

          // Round trip: locator → screen px, within ±1 px of the selection's real screen boxes.
          const painted = locatorToRects(locator, SCALE, rotation);
          expect(painted).toHaveLength(2);
          painted.forEach((rect, index) => {
            expectClose(rect, toDisplay(viewport, EXPECTED_LINES[index]!), 1);
          });
          // The locator's own rotation is the default display rotation.
          expect(locatorToRects(locator, SCALE)).toEqual(painted);
        },
      );
    },
  );

  it('aynı locator farklı görüntü dönüşünde aynı PDF alanını işaretler', () => {
    const { context, spans } = buildPage(90);
    const locator = selectionToLocator(select(spans[0]!, spans[2]!), context);
    expect(locator).not.toBeNull();
    if (locator === null) return;
    const upright = viewportFor(0, DEFAULT_VIEW_BOX);
    // A box stored at rotation 90 overlaps the unrotated box when the page is drawn unrotated.
    const painted = locatorToRects(locator, SCALE, 0);
    painted.forEach((rect, index) => {
      expectClose(rect, toDisplay(upright, EXPECTED_LINES[index]!), 1);
    });
  });

  it('empty_selection_is_null', () => {
    const { context, spans } = buildPage(90);
    expect(selectionToLocator(null, context)).toBeNull();

    const collapsed = window.getSelection();
    const range = document.createRange();
    range.setStart(spans[0]!.firstChild as Text, 2);
    range.collapse(true);
    collapsed?.removeAllRanges();
    collapsed?.addRange(range);
    expect(selectionToLocator(collapsed, context)).toBeNull();

    // A selection outside the text layer also yields no locator (no made-up −1 offset).
    const outside = document.createElement('p');
    outside.textContent = 'outside';
    document.body.append(outside);
    const stray = document.createRange();
    stray.selectNodeContents(outside);
    collapsed?.removeAllRanges();
    collapsed?.addRange(stray);
    expect(selectionToLocator(collapsed, context)).toBeNull();
  });

  it.each([0, 90, 270])('multiline_selection_merges_rects_per_line (rotation %i)', (rotation) => {
    const { context, spans, pageSize } = buildPage(rotation);
    // 4 spans → line 1 (2 adjacent pieces) + line 2 + far-column piece = 3 boxes.
    const rects = storedRects(selectionToLocator(select(spans[0]!, spans[3]!), context), pageSize);
    expect(rects).toHaveLength(3);
    // Two adjacent pieces in one box: width 'Hello ' + space + 'world'.
    expectClose(rects[0]!, EXPECTED_LINES[0]!, 1);
    expectClose(rects[1]!, EXPECTED_LINES[1]!, 1);
    // The far column did not merge: keeps its own width (order preserves input order).
    expectClose(rects[2]!, { x: 400, y: 100, w: 120, h: 20 }, 1);
  });

  // The merge axis comes from the text's on-screen direction, not the page /Rotate.
  it('/Rotate 0 sayfada iki dikey sütun birleşmez', () => {
    const spans: SpanSpec[] = [
      { text: 'vertical one', rect: { x: 100, y: 100, w: 20, h: 200 } },
      { text: 'vertical two', rect: { x: 126, y: 100, w: 20, h: 200 } },
    ];
    // On screen −90°: PDF.js writes `--rotate: -90deg`.
    const { context, spans: nodes, pageSize } = buildPage(0, { spans, angle: -90 });
    const rects = storedRects(selectionToLocator(select(nodes[0]!, nodes[1]!), context), pageSize);
    expect(rects).toHaveLength(2);
    expectClose(rects[0]!, spans[0]!.rect, 1);
    expectClose(rects[1]!, spans[1]!.rect, 1);
  });

  it('/Rotate 0 sayfada dikey metin kendi ekseninde (satır boyunca) birleşir', () => {
    const spans: SpanSpec[] = [
      { text: 'top part', rect: { x: 100, y: 100, w: 20, h: 90 } },
      { text: 'bottom part', rect: { x: 100, y: 194, w: 20, h: 80 } },
    ];
    const { context, spans: nodes, pageSize } = buildPage(0, { spans, angle: -90 });
    const rects = storedRects(selectionToLocator(select(nodes[0]!, nodes[1]!), context), pageSize);
    expect(rects).toHaveLength(1);
    expectClose(rects[0]!, { x: 100, y: 100, w: 20, h: 174 }, 1);
  });

  it('/Rotate 90 sayfada ekranda yatay metin satırı doğru eksende birleşir', () => {
    // Vertical boxes in page space; at 90° rotation they become a horizontal line on screen
    // (page-space angle −90 + page rotation 90 = 0 on screen).
    const spans: SpanSpec[] = [
      { text: 'word one', rect: { x: 100, y: 100, w: 20, h: 90 } },
      { text: 'word two', rect: { x: 100, y: 194, w: 20, h: 80 } },
    ];
    const { context, spans: nodes, pageSize } = buildPage(90, { spans, angle: -90 });
    const rects = storedRects(selectionToLocator(select(nodes[0]!, nodes[1]!), context), pageSize);
    expect(rects).toHaveLength(1);
    expectClose(rects[0]!, { x: 100, y: 100, w: 20, h: 174 }, 1);
  });

  it('/Rotate 90 sayfada ekranda dikey iki sütun birleşmez', () => {
    // Horizontal lines in page space (no angle written) → two vertical columns at 90° rotation.
    const spans: SpanSpec[] = [
      { text: 'line one', rect: { x: 100, y: 100, w: 200, h: 20 } },
      { text: 'line two', rect: { x: 100, y: 126, w: 200, h: 20 } },
    ];
    const { context, spans: nodes, pageSize } = buildPage(90, { spans, angle: 0 });
    const rects = storedRects(selectionToLocator(select(nodes[0]!, nodes[1]!), context), pageSize);
    expect(rects).toHaveLength(2);
  });

  it('eğik ya da okunamayan metin açısında birleştirmez (güvenli taraf)', () => {
    const spans: SpanSpec[] = [
      { text: 'diag a', rect: { x: 60, y: 100, w: 90, h: 20 } },
      { text: 'diag b', rect: { x: 154, y: 100, w: 80, h: 20 } },
    ];
    const { context, spans: nodes } = buildPage(0, { spans, angle: 40 });
    const locator = selectionToLocator(select(nodes[0]!, nodes[1]!), context);
    expect(locator?.segments?.[0]?.rects).toHaveLength(2);
  });
});

describe('selectionPageContainer (P1.4 sürekli kip)', () => {
  it('seçimin başladığı sayfayı bulur; sayfa sınırını aşan seçimde ilk sayfa', () => {
    const pageA = document.createElement('div');
    pageA.className = 'bs-page';
    const spanA = document.createElement('span');
    spanA.textContent = 'birinci sayfa';
    pageA.append(spanA);
    const pageB = document.createElement('div');
    pageB.className = 'bs-page';
    const spanB = document.createElement('span');
    spanB.textContent = 'ikinci sayfa';
    pageB.append(spanB);
    document.body.append(pageA, pageB);

    const selection = window.getSelection();
    if (selection === null) throw new Error('jsdom selection missing');
    const range = document.createRange();
    range.setStart(spanA.firstChild as Text, 0);
    range.setEnd(spanB.firstChild as Text, 4);
    selection.removeAllRanges();
    selection.addRange(range);

    expect(selectionPageContainer(selection)).toBe(pageA);

    // A selection crossing a page boundary yields no locator (no made-up multi-page box
    // is written); the first-page context cannot find the end of the selection.
    const context: SelectionPageContext = {
      page: 1,
      pageLabel: null,
      pageSize: { w: 600, h: 800 },
      rotation: 0,
      scale: 1,
      pageText: 'birinci sayfa',
      container: pageA,
      root: pageA,
      spanIndex: new Map<Element, number>([[spanA, 0]]),
      slices: [{ str: 'birinci sayfa', start: 0, end: 13, hasEOL: false }],
    };
    expect(selectionToLocator(selection, context)).toBeNull();

    selection.removeAllRanges();
    expect(selectionPageContainer(selection)).toBeNull();
    pageA.remove();
    pageB.remove();
  });
});

describe('charRangeToRects — döndürülmüş sayfa', () => {
  it.each([90, 180, 270])(
    'arama isabeti görüntü uzayında 0..1 kutu üretir (rotation %i)',
    (rotation) => {
      const { context, viewport } = buildPage(rotation);
      const rects = charRangeToRects(context, 0, 6); // 'Hello '
      expect(rects).toHaveLength(1);
      const expected = toDisplay(viewport, SPANS[0]!.rect);
      const hit = rects[0]!;
      expectClose(
        {
          x: hit.x * viewport.width,
          y: hit.y * viewport.height,
          w: hit.w * viewport.width,
          h: hit.h * viewport.height,
        },
        expected,
        1,
      );
    },
  );
});

describe('kenar kırpma (ADR-061): locator tam sayfa koordinatında kalır', () => {
  const crop = { l: 0.1, t: 0.05, r: 0.2, b: 0.05 };

  it.each([0, 90])(
    'kırpma penceresinde tam sayfa ters yönde kaysa da seçim aynı locator ve aynı arama kutularını üretir (rotation %i)',
    (rotation) => {
      const plain = buildPage(rotation);
      const plainLocator = selectionToLocator(
        select(plain.spans[0]!, plain.spans[2]!),
        plain.context,
      );
      const plainHit = charRangeToRects(plain.context, 0, 5);
      expect(plainLocator).not.toBeNull();
      document.body.replaceChildren();
      window.getSelection()?.removeAllRanges();

      // Cropped: the container is full size and shifted (−l·W, −t·H) inside the window; the container's screen box and every
      // box inside shift by the same amount (as the real layout does).
      const saved = { ...ORIGIN };
      try {
        const fixture = buildPage(rotation);
        const { viewport } = fixture;
        const frame = applyCropWindow(
          fixture.context.container as HTMLElement,
          viewport.width,
          viewport.height,
          crop,
        );
        document.body.append(frame);
        expect(parseFloat(frame.style.width)).toBeCloseTo(viewport.width * (1 - crop.l - crop.r));
        ORIGIN.left = saved.left - crop.l * viewport.width;
        ORIGIN.top = saved.top - crop.t * viewport.height;
        const locator = selectionToLocator(
          select(fixture.spans[0]!, fixture.spans[2]!),
          fixture.context,
        );
        expect(locator).toEqual(plainLocator);
        expect(charRangeToRects(fixture.context, 0, 5)).toEqual(plainHit);
        // The page container is unaffected by cropping: same size.
        expect((fixture.context.container as HTMLElement).getBoundingClientRect().width).toBe(
          viewport.width,
        );
      } finally {
        ORIGIN.left = saved.left;
        ORIGIN.top = saved.top;
      }
    },
  );
});
