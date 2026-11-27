// Matrix in-page measurement rules: PURE decision functions. All of them work on plain objects and RGBA pixel patterns
// (`{ width, height, data }`); no browser, exe or npm package is needed (dependency-free rule:
// `pngjs` is loaded only inside `decodePng` through `optionalImport`). The in-page collector only gathers summaries
// (`matrix-collect.mjs`); the decision is made here and each rule returns `{ findings, examined }`.
//
// Finding schema: `{ check, selector, detail, signature }`. `signature` = `<check>.<kind>`: the rule's INTENDED
// failure signature (the u-map `expectSignature` matches against it; if a rule is red for the wrong reason the gate does not pass).
// `examined` is the number of elements the rule actually looked at; if 0 the rule was not measured (never counted as green).
import { optionalImport } from '../lib/optional-dep.mjs';

/** Rule ids: the 16 rules of the rule table plus the `quiet-hidden` rule. */
export const RULE_IDS = Object.freeze([
  'blank-control',
  'click-has-effect',
  'inert-hint',
  'rect-overlap',
  'art-squash',
  'art-visible',
  'art-fill',
  'unreachable-overflow',
  'native-select',
  'selected-distinct',
  'dev-wording',
  'icon-size',
  'icon-only-has-title',
  'toolbar-parity',
  'quiet-hidden',
  'page-theme',
  'truth-text',
]);

/** The finding kinds of each rule (signature = `<rule>.<kind>`): a table of which rule goes red for which reason. */
export const RULE_SIGNATURES = Object.freeze({
  'blank-control': ['empty-glyph', 'invisible'],
  'click-has-effect': ['inert-click', 'native-disabled-control'],
  'inert-hint': ['hint-empty', 'hint-equals-name'],
  'rect-overlap': ['covered', 'sibling-overlap'],
  'art-squash': ['aspect', 'height', 'expectation-missing'],
  'art-visible': ['cropped', 'pixel-mismatch', 'focus-outside', 'art-unmarked'],
  'art-fill': ['gap'],
  'unreachable-overflow': ['hidden-below'],
  'native-select': ['present'],
  'selected-distinct': ['selected', 'hover'],
  'dev-wording': ['phrase'],
  'icon-size': ['glyph-height', 'target-size'],
  'icon-only-has-title': ['no-visible-hint'],
  'toolbar-parity': ['missing', 'unknown', 'placeholder', 'empty-more'],
  'quiet-hidden': ['visible'], // quiet reading: the bar must be hidden
  'page-theme': ['margin-mismatch'],
  'truth-text': ['last-read-without-data'],
});

const finding = (check, kind, selector, detail) => ({
  check,
  selector,
  detail,
  signature: `${check}.${kind}`,
});
const result = (findings, examined) => ({ findings, examined });

/**
 * Hidden definition (single across all rules): `visibility:hidden` OR `opacity:0` (effective; multiplied through ancestors) OR `inert`.
 * `aria-hidden` is not part of this definition: visible decorative art (e.g. the diorama) carries `aria-hidden` and must be measured.
 * @param {{ visibility?: string; opacity?: number; inert?: boolean } | undefined | null} state
 */
export function isHiddenState(state) {
  if (state === undefined || state === null) return false;
  return state.visibility === 'hidden' || Number(state.opacity) === 0 || state.inert === true;
}

// ---------------------------------------------------------------- geometry and pixel helpers

const area = (r) => (r === null || r === undefined ? 0 : Math.max(0, r.w) * Math.max(0, r.h));

/** The intersection of two rectangles, or `null` if empty. */
export function intersectRects(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return null;
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** Converts a CSS rectangle to device pixels (edges are rounded) and clips it to the image bounds; `null` if empty. */
export function deviceRect(shot, r, dsf) {
  const x0 = Math.max(0, Math.round(r.x * dsf));
  const y0 = Math.max(0, Math.round(r.y * dsf));
  const x1 = Math.min(shot.width, Math.round((r.x + r.w) * dsf));
  const y1 = Math.min(shot.height, Math.round((r.y + r.h) * dsf));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

const pixelAt = (shot, x, y) => {
  const o = (y * shot.width + x) * 4;
  return [shot.data[o], shot.data[o + 1], shot.data[o + 2], shot.data[o + 3]];
};
const maxChannelDiff = (a, b) =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

/**
 * The number of distinct colors in a device-pixel rectangle (first-come palette; two colors count as the
 * same if they are within `tolerance` on every channel). Returns early when `cap` is reached (2 is enough to tell whether a control is "empty").
 */
export function distinctColors(shot, dev, tolerance = 2, cap = 2) {
  const palette = [];
  for (let y = dev.y; y < dev.y + dev.h; y += 1) {
    for (let x = dev.x; x < dev.x + dev.w; x += 1) {
      const p = pixelAt(shot, x, y);
      if (!palette.some((q) => maxChannelDiff(p, q) <= tolerance)) {
        palette.push(p);
        if (palette.length >= cap) return palette.length;
      }
    }
  }
  return palette.length;
}

function averageColor(shot, dev) {
  let r = 0;
  let g = 0;
  let b = 0;
  const n = dev.w * dev.h;
  for (let y = dev.y; y < dev.y + dev.h; y += 1) {
    for (let x = dev.x; x < dev.x + dev.w; x += 1) {
      const p = pixelAt(shot, x, y);
      r += p[0];
      g += p[1];
      b += p[2];
    }
  }
  return [r / n, g / n, b / n];
}
const meanChannelDistance = (a, b) =>
  (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;

/**
 * The ratio of differing pixels between two RGBA patterns (relative to the total area). The `exclude` (css px) region is not counted; 1 if the sizes differ.
 * click-has-effect pixel evidence: the clicked control's own focus ring/hover look is excluded so that it does not count as an effect.
 */
export function pixelDiffRatio(a, b, { dsf = 1, exclude = null, tolerance = 4 } = {}) {
  if (a.width !== b.width || a.height !== b.height) return 1;
  const list = exclude === null ? [] : Array.isArray(exclude) ? exclude : [exclude];
  const skips = list.map((r) => deviceRect(a, r, dsf)).filter((r) => r !== null);
  let differing = 0;
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      if (skips.some((k) => x >= k.x && x < k.x + k.w && y >= k.y && y < k.y + k.h)) continue;
      if (maxChannelDiff(pixelAt(a, x, y), pixelAt(b, x, y)) > tolerance) differing += 1;
    }
  }
  return differing / (a.width * a.height);
}

/** Converts PNG bytes into an `{ width, height, data }` RGBA pattern (`null` if `pngjs` is missing). */
export async function decodePng(bytes) {
  const pngjs = await optionalImport('pngjs');
  if (pngjs === null) return null;
  const png = pngjs.PNG.sync.read(bytes);
  return { width: png.width, height: png.height, data: png.data };
}

// ---------------------------------------------------------------- blank-control

const BLANK_ROLES = new Set(['button', 'menuitem', 'tab', 'option']);
const BLANK_TOLERANCE = 2;
const GLYPH_MIN_CONTRAST = 3; // WCAG 1.4.11 (user interface components)

/** WCAG relative luminance (sRGB 0-255). */
function relativeLuminance([r, g, b]) {
  const f = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
/** WCAG contrast ratio (1-21). */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Dominant color clusters in the region (first-come; colors within the tolerance form a cluster), largest to smallest. */
function colorClusters(shot, dev, tolerance = BLANK_TOLERANCE, cap = 96) {
  const clusters = [];
  for (let y = dev.y; y < dev.y + dev.h; y += 1) {
    for (let x = dev.x; x < dev.x + dev.w; x += 1) {
      const p = pixelAt(shot, x, y);
      const hit = clusters.find((c) => maxChannelDiff(p, c.color) <= tolerance);
      if (hit) hit.n += 1;
      else if (clusters.length < cap) clusters.push({ color: p, n: 1 });
    }
  }
  return clusters.sort((a, b) => b.n - a.n);
}

/** The average color of the 3 css px ring just outside the rectangle (css px); null if off-screen. */
function ringColor(shot, r, dsf) {
  const pad = 3;
  const strips = [
    { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: pad },
    { x: r.x - pad, y: r.y + r.h, w: r.w + 2 * pad, h: pad },
    { x: r.x - pad, y: r.y, w: pad, h: r.h },
    { x: r.x + r.w, y: r.y, w: pad, h: r.h },
  ]
    .map((strip) => deviceRect(shot, strip, dsf))
    .filter((d) => d !== null);
  if (strips.length === 0) return null;
  const colors = strips.map((d) => averageColor(shot, d));
  return [0, 1, 2].map((k) => colors.reduce((sum, c) => sum + c[k], 0) / colors.length);
}

const MIN_INNER_VISIBLE = 0.5;

/**
 * Inner 50% of a text-less button (the pixels of the cell screenshot; no canvas.getImageData): the CONTRAST of the drawn glyph against the ground
 * must be >= 3:1 (WCAG 1.4.11; a thin/faint icon is invisible even if it is a second color). A single color is a subset
 * of this. A declared (swatch) flat color chip only has to stand out from its surroundings. A control that has opacity:0 but is clickable
 * (pointer-events on, not visibility/inert) is an "invisible but clickable" defect (invisible). Hidden
 * (visibility:hidden, inert), disabled and text-bearing controls are not tested with glyph contrast in this rule.
 *
 * If the button is clipped by the viewport/an ancestor (`visibleRect`, supplied by the collector) most of the inner sample may be
 * off-screen; then the region in the screenshot is only filler and a false "empty glyph" (1.00:1) is produced. If less than half of
 * the inner sample is visible the control is left OUT of examined and reported with `skippedItems`; with partial
 * visibility the sample is clipped to the visible region.
 * @param {{ selector: string; tag: string; role?: string | null; rect: object; visibleRect?: object | null; hasText: boolean; ariaLabel?: string; state?: object; pointerEvents?: string; swatch?: boolean; nativeDisabled?: boolean }[]} controls
 */
export function blankControl(controls, shot, { dsf = 1 } = {}) {
  const findings = [];
  const skippedItems = [];
  let examined = 0;
  for (const c of controls) {
    const inScope = c.tag === 'button' || c.tag === 'a' || BLANK_ROLES.has(c.role ?? '');
    if (!inScope || c.hasText) continue;
    const state = c.state ?? {};
    const labelled = (c.ariaLabel ?? '').trim() !== '';
    if (
      Number(state.opacity) === 0 &&
      state.visibility !== 'hidden' &&
      state.inert !== true &&
      c.pointerEvents !== 'none' &&
      c.ariaHidden !== true &&
      c.hitTestable !== false &&
      area(c.rect) > 0
    ) {
      examined += 1;
      findings.push(
        finding(
          'blank-control',
          'invisible',
          c.selector,
          'the control is fully transparent (opacity 0) but still takes clicks: invisible but clickable',
        ),
      );
      continue;
    }
    if (isHiddenState(c.state)) continue;
    // Stretched link (a hit area without a line that covers the whole row): it has no glyph of its own, the glyph is the row's content;
    // glyph contrast is meaningless. The collector gives `hitArea` only to an element that covers >= 90% of its parent, has a parent with text and carries a
    // `data-hit-area` declaration; opacity:0 + clickable (the "invisible" case above) is still a finding.
    if (c.hitArea === true) {
      examined += 1;
      continue;
    }
    if (shot === null) continue; // glyph contrast needs pixels (the result is skipped: no-png in classifyControls)
    const inner = {
      x: c.rect.x + c.rect.w / 4,
      y: c.rect.y + c.rect.h / 4,
      w: c.rect.w / 2,
      h: c.rect.h / 2,
    };
    // If visible-area information exists the inner sample is intersected with it. Most clipped controls are not measured.
    let sample = inner;
    if (c.visibleRect !== undefined) {
      const visibleInner = intersectRects(inner, c.visibleRect);
      const visibleFraction = area(visibleInner) / Math.max(1, area(inner));
      if (visibleFraction < MIN_INNER_VISIBLE) {
        skippedItems.push({
          selector: c.selector,
          skipped: 'clipped',
          detail: `only ${(visibleFraction * 100).toFixed(0)}% of the inner sample is inside the viewport/ancestor clip`,
        });
        continue;
      }
      sample = visibleInner;
    }
    const dev = deviceRect(shot, sample, dsf);
    if (dev === null || dev.w * dev.h < 4) continue;
    examined += 1;
    if (c.nativeDisabled || !labelled) continue;
    const clusters = colorClusters(shot, dev);
    const background = clusters[0].color;
    if (c.swatch === true) {
      const ring = ringColor(shot, c.rect, dsf);
      if (ring !== null && maxChannelDiff(background, ring) <= 24) {
        findings.push(
          finding(
            'blank-control',
            'empty-glyph',
            c.selector,
            'the colour chip does not stand out from the surface around it (invisible swatch)',
          ),
        );
      }
      continue;
    }
    const minCount = Math.max(2, Math.ceil(dev.w * dev.h * 0.005));
    const others = clusters.slice(1).filter((cl) => cl.n >= minCount);
    const ratio =
      others.length === 0 ? 1 : Math.max(...others.map((o) => contrastRatio(background, o.color)));
    if (ratio < GLYPH_MIN_CONTRAST) {
      findings.push(
        finding(
          'blank-control',
          'empty-glyph',
          c.selector,
          `the drawn glyph contrasts ${ratio.toFixed(2)}:1 with its background (needs >= 3:1) but the control carries aria-label "${c.ariaLabel}"`,
        ),
      );
    }
  }
  const out = result(findings, examined);
  // Controls left out of measurement stay visible in the report (no silent skipping); a clean result has no key.
  if (skippedItems.length > 0) out.skippedItems = skippedItems;
  return out;
}

// ---------------------------------------------------------------- click-has-effect + inert-hint

const PIXEL_EFFECT_RATIO = 0.002; // 0.2% of the viewport

function hasEffect(p) {
  return Boolean(
    p.domChanged ||
    p.ariaChanged ||
    p.focusMoved ||
    p.navigated ||
    p.liveChanged ||
    p.fullscreenChanged ||
    p.themeChanged ||
    p.hintShown ||
    p.pixelDiff > PIXEL_EFFECT_RATIO,
  );
}

/**
 * The real click of every interactive toolbar/panel control must produce a visible result within 500 ms
 * (no unresponsive buttons). A control with a native `disabled` attribute is a finding without being clicked. `opts.aborted`: if the probe
 * could not restore the state and was cut off, the remaining controls were not really measured; this is NOT a product finding (a closed
 * failure path: the rule returns `skipped: 'error:restore'`, the cell becomes `unmeasured`).
 * @param {object[]} probes `probeClickEffects` records
 * @param {{ aborted?: string | null }} [opts]
 */
export function clickHasEffect(probes, opts = {}) {
  const findings = [];
  let examined = 0;
  for (const p of probes) {
    if (p.skipped) continue;
    examined += 1;
    if (p.nativeDisabled) {
      findings.push(
        finding(
          'click-has-effect',
          'native-disabled-control',
          p.selector,
          'toolbar/panel control carries the native disabled attribute: a dead button (S4)',
        ),
      );
    } else if (!hasEffect(p)) {
      findings.push(
        finding(
          'click-has-effect',
          'inert-click',
          p.selector,
          'a real click had no visible result within 500 ms (no DOM, aria, focus, route, live-region or pixel change)',
        ),
      );
    }
  }
  const out = result(findings, examined);
  // If the restore failed the following controls were not measured: not a finding but `error:restore` (the cell is unmeasured).
  // Another interruption (e.g. the target list changed) is not a finding either; it is written with its own measurement-gap label.
  if (typeof opts.aborted === 'string' && opts.aborted !== '') {
    out.skipped = opts.aborted.startsWith('could not restore') ? 'error:restore' : 'error:probe';
  }
  return out;
}

/**
 * If a click showed a hint (a visible element within <= 80 css px of the button) the hint text must not be empty and must not be the same as the control's
 * name (`aria-label`/`title`). `title` alone does not count as a hint: the probe does not make it `hintShown`.
 * A live-region hint (role=status) IS the hint itself, not a separate effect: the probe removes `liveHint` from the `otherEffect`
 * calculation (without the 3 s hint of Highlight with no selection, inert-hint stayed unmeasured).
 */
export function inertHint(probes) {
  const findings = [];
  let examined = 0;
  for (const p of probes) {
    // The hint of a control that has another effect (a working one) is not an "unresponsive hint": only clicks that consist solely of a hint are tested.
    if (p.skipped || !p.hintShown || p.otherEffect) continue;
    examined += 1;
    const text = normalizeText(p.hintText ?? '');
    if (text === '') {
      findings.push(
        finding(
          'inert-hint',
          'hint-empty',
          p.selector,
          'the hint element near the control is empty',
        ),
      );
    } else if (
      text === normalizeText(p.ariaLabel ?? '') ||
      (typeof p.title === 'string' && p.title.trim() !== '' && text === normalizeText(p.title))
    ) {
      findings.push(
        finding(
          'inert-hint',
          'hint-equals-name',
          p.selector,
          `the hint "${p.hintText}" only repeats the control name; it explains nothing`,
        ),
      );
    }
  }
  return result(findings, examined);
}

// ---------------------------------------------------------------- rect-overlap

const SIBLING_OVERLAP_PX2 = 2;

/** Covering decision for an element in the stack: 'skip' (looked through), 'exempt' (an intentional open layer) or 'cover'. */
function coverVerdict(entry) {
  const state = entry.state ?? {};
  if (state.visibility === 'hidden' || state.inert === true) return 'skip'; // does not receive the click
  const overlay = entry.overlay ?? {};
  if (overlay.intentional && !overlay.rootContainsSelf) return 'exempt';
  if (entry.pointerEventsNone) {
    // Lets the click through: it is a cover only if it covers VISUALLY (painted and not opaque).
    if (Number(state.opacity) === 0 || entry.painted === false) return 'skip';
    return 'cover';
  }
  return 'cover'; // receives the click: a real obstacle even if it is opacity:0 or unpainted
}

/**
 * An element (an interactive control or a non-interactive target such as a heading) is covered if, at several of its points (center + inner corners),
 * the painted stack (elementsFromPoint, pointer-events forced on) yields another element before itself/its descendant/its ancestor:
 * an element that receives the click (even with opacity:0), or a painted cover even with pointer-events:none. Intentional open
 * layers (role menu/listbox/dialog/alertdialog, aria-modal, an open popover or an aria-expanded=true trigger) are tested only for the elements
 * INSIDE THEM; for elements outside an open modal (modalOutside) the backdrop covering them is intended.
 * Also, the intersection of two interactive siblings > 2 px2 is a finding (except pairs that cross an intentional layer boundary and a 1 px
 * shared border line within the same group).
 * @param {{ i: number; selector: string; rect: object; state?: object; interactive?: boolean; stacks?: { point: string; stack: object[] }[]; top?: object | null; ancestors?: number[]; group?: string; layerId?: number | null; modalOutside?: boolean }[]} items
 */
export function rectOverlap(items) {
  const findings = [];
  const measured = items.filter((it) => !isHiddenState(it.state) && area(it.rect) > 0);
  const interactive = measured.filter((it) => it.interactive !== false);
  let examined = 0;
  for (const it of measured) {
    const stacks = it.stacks ?? (it.top ? [{ point: 'c', stack: [it.top] }] : []);
    if (stacks.length > 0 || (it.interactive !== false && interactive.length >= 2)) examined += 1;
    if (it.modalOutside) continue;
    let reported = false;
    for (const { point, stack } of stacks) {
      for (const entry of stack) {
        if (entry.own) break;
        const verdict = coverVerdict(entry);
        if (verdict === 'skip') continue;
        // Stretched link (`hitArea`): the row's content sits ABOVE it and passes the click to it (pointer-events:none);
        // this is an intentional stack, not a cover. An element that RECEIVES the click sitting on top is still a finding.
        if (it.hitArea === true && entry.pointerEventsNone) continue;
        if (verdict === 'exempt') break;
        findings.push(
          finding(
            'rect-overlap',
            'covered',
            it.selector,
            `at point ${point} the topmost element is ${entry.selector}, not the element (covered${entry.pointerEventsNone ? ', pointer-events:none veil' : ''}${Number(entry.state?.opacity) === 0 ? ', invisible interceptor' : ''})`,
          ),
        );
        reported = true;
        break;
      }
      if (reported) break;
    }
  }
  for (let a = 0; a < interactive.length; a += 1) {
    for (let b = a + 1; b < interactive.length; b += 1) {
      const p = interactive[a];
      const q = interactive[b];
      if ((p.ancestors ?? []).includes(q.i) || (q.ancestors ?? []).includes(p.i)) continue;
      const lp = p.layerId ?? null;
      const lq = q.layerId ?? null;
      if (lp !== lq && (lp !== null || lq !== null)) continue;
      const inter = intersectRects(p.rect, q.rect);
      const overlap = area(inter);
      if (overlap <= SIBLING_OVERLAP_PX2) continue;
      // Overlapping siblings in the same control group (toolbar, card, list item) are by design (card link +
      // corner button); an overlap defect is caught by the hit test (covered). Only an intersection BETWEEN groups is a finding.
      if (p.group !== undefined && p.group === q.group) continue;
      findings.push(
        finding(
          'rect-overlap',
          'sibling-overlap',
          p.selector,
          `overlaps the interactive sibling ${q.selector} by ${Math.round(overlap)} px2`,
        ),
      );
    }
  }
  return result(findings, examined);
}

// ---------------------------------------------------------------- art geometry (art-squash / art-visible / art-fill)

const parseLength = (token, base) => {
  if (token === undefined || token === 'auto') return null;
  if (token.endsWith('%')) return (base * Number.parseFloat(token)) / 100;
  return Number.parseFloat(token);
};

/** The size of the background image (CSS `background-size`; computed value: `cover|contain|<w> <h>`). */
function backgroundImageSize(sizeText, areaBox, nat) {
  const tokens = String(sizeText ?? 'auto')
    .trim()
    .split(/\s+/);
  if (tokens[0] === 'cover' || tokens[0] === 'contain') {
    const sx = areaBox.w / nat.w;
    const sy = areaBox.h / nat.h;
    const scale = tokens[0] === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
    return { w: nat.w * scale, h: nat.h * scale };
  }
  let w = parseLength(tokens[0], areaBox.w);
  let h = parseLength(tokens[1] ?? 'auto', areaBox.h);
  if (w === null && h === null) return { w: nat.w, h: nat.h };
  if (w === null) w = (h * nat.w) / nat.h;
  if (h === null) h = (w * nat.h) / nat.w;
  return { w, h };
}

const POSITION_KEYWORDS = { left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%' };
// In the computed four-value `background-position` syntax (`right 12px top 7px`) Chromium writes `calc(100% - 24px)`
// (distance from the edge = back from the percent position by pixels). `parseFloat` turned this into NaN and counted the image as "cropped"
// (the lantern layer of the Collection invitation wall); the `calc(<percent> +- <px>)` form is parsed.
const CALC_POSITION = /^calc\(\s*(-?[\d.]+)%\s*([+-])\s*(-?[\d.]+)px\s*\)$/;
function positionOffset(token, areaDim, imgDim) {
  const t = POSITION_KEYWORDS[token] ?? token ?? '50%';
  const calc = CALC_POSITION.exec(t);
  if (calc !== null) {
    const base = ((areaDim - imgDim) * Number.parseFloat(calc[1])) / 100;
    const offset = Number.parseFloat(calc[3]);
    return calc[2] === '-' ? base - offset : base + offset;
  }
  if (t.endsWith('%')) return ((areaDim - imgDim) * Number.parseFloat(t)) / 100;
  return Number.parseFloat(t);
}
function splitPosition(text) {
  // Spaces inside `calc(...)` must not split the token.
  const tokens = String(text ?? '50% 50%')
    .trim()
    .match(/calc\([^)]*\)|\S+/g) ?? ['50%', '50%'];
  return [tokens[0] ?? '50%', tokens[1] ?? '50%'];
}

/**
 * From the raw summary of an art element (gathered by `matrix-collect`), derives the DRAWN image rectangle and the metrics.
 * The visible art is measured, not the box: the image rectangle is intersected with its own box, all overflow-clipping ancestors and the viewport;
 * `imageRectVisibleFraction` = intersection area / the whole image area.
 * Raw input: `{ selector, kind: 'bg'|'img', url?, box, padBox, natural, bgSize, bgPosition, bgRepeat, objectFit,
 * objectPosition, clips[], viewport, state, focus?, expectedArt?, bsPx? }`.
 */
export function deriveArtItem(raw) {
  const out = { selector: raw.selector, kind: raw.kind, url: raw.url, state: raw.state };
  if (!raw.natural || !(raw.natural.w > 0) || !(raw.natural.h > 0))
    return { ...out, unknown: true };
  const nat = raw.natural;
  const pad = raw.padBox ?? raw.box;
  let size;
  let positionText;
  if (raw.kind === 'img') {
    const fit = raw.objectFit ?? 'fill';
    const sx = pad.w / nat.w;
    const sy = pad.h / nat.h;
    if (fit === 'fill') size = { w: pad.w, h: pad.h };
    else if (fit === 'cover') size = { w: nat.w * Math.max(sx, sy), h: nat.h * Math.max(sx, sy) };
    else if (fit === 'contain') size = { w: nat.w * Math.min(sx, sy), h: nat.h * Math.min(sx, sy) };
    else if (fit === 'scale-down') {
      const s = Math.min(1, sx, sy);
      size = { w: nat.w * s, h: nat.h * s };
    } else size = { w: nat.w, h: nat.h };
    positionText = raw.objectPosition ?? '50% 50%';
  } else {
    size = backgroundImageSize(raw.bgSize, pad, nat);
    positionText = raw.bgPosition ?? '0% 0%';
  }
  const [px, py] = splitPosition(positionText);
  const imageRect = {
    x: pad.x + positionOffset(px, pad.w, size.w),
    y: pad.y + positionOffset(py, pad.h, size.h),
    w: size.w,
    h: size.h,
  };
  // Tiling (background-repeat) axes fill the box: the visible ratio is measured against the tiled area (no exemption).
  const repeatTokens = String(raw.bgRepeat ?? 'no-repeat')
    .trim()
    .split(/\s+/);
  const repeatsOn = (token) => ['repeat', 'space', 'round'].includes(token);
  let repeatX = false;
  let repeatY = false;
  if (raw.kind !== 'img') {
    if (repeatTokens[0] === 'repeat-x') repeatX = true;
    else if (repeatTokens[0] === 'repeat-y') repeatY = true;
    else {
      repeatX = repeatsOn(repeatTokens[0]);
      repeatY = repeatsOn(repeatTokens[1] ?? repeatTokens[0]);
    }
  }
  const fillRect = {
    x: repeatX ? pad.x : imageRect.x,
    y: repeatY ? pad.y : imageRect.y,
    w: repeatX ? pad.w : imageRect.w,
    h: repeatY ? pad.h : imageRect.h,
  };
  const viewportRect = { x: 0, y: 0, w: raw.viewport.w, h: raw.viewport.h };
  // Art inside a scrollable ancestor is not judged against the viewport (it becomes visible on scroll; not counted as cropped).
  let boxVisibleRect = raw.scrollable ? raw.box : intersectRects(raw.box, viewportRect);
  let visibleRect = intersectRects(fillRect, raw.box);
  if (!raw.scrollable) visibleRect = intersectRects(visibleRect, viewportRect);
  for (const clip of raw.clips ?? []) {
    visibleRect = intersectRects(visibleRect, clip);
    boxVisibleRect = intersectRects(boxVisibleRect, clip);
  }
  // Declared window (data-art-window): the intended visible window is the box; ratio = the part of the window that is visible AND filled with art
  // / the window (not the whole image).
  // An element MARKED as art (data-art/data-scene/data-art-size) is measured against the whole image, a declared window against the box;
  // an unmarked background image (cover, ornament texture) is measured by the area it paints inside its own box: clipping by its own box
  // is a design decision, only outside clipping (an overflow-hidden ancestor, the viewport) is a defect.
  const denominator =
    raw.window === true
      ? area(raw.box)
      : raw.designated || raw.sceneLike
        ? area(fillRect)
        : area(intersectRects(fillRect, raw.box));
  const fraction = denominator > 0 ? area(visibleRect) / denominator : 0;
  let focusInside = null;
  if (Array.isArray(raw.focus)) {
    const fx = imageRect.x + raw.focus[0] * imageRect.w;
    const fy = imageRect.y + raw.focus[1] * imageRect.h;
    focusInside =
      visibleRect !== null &&
      fx >= visibleRect.x &&
      fx <= visibleRect.x + visibleRect.w &&
      fy >= visibleRect.y &&
      fy <= visibleRect.y + visibleRect.h;
  }
  return {
    ...out,
    box: raw.box,
    imageRect,
    visibleRect,
    imageRectVisibleFraction: fraction,
    boxVisible: area(raw.box) > 0 ? area(boxVisibleRect) / area(raw.box) : 0,
    // Large art: >= 64x64 in css px or in art pixels (box / --bs-px).
    large:
      (raw.box.w >= 64 && raw.box.h >= 64) ||
      (raw.bsPx > 0 && raw.box.w / raw.bsPx >= 64 && raw.box.h / raw.bsPx >= 64),
    tiled: repeatX || repeatY,
    boxAspect: raw.box.h > 0 ? raw.box.w / raw.box.h : null,
    declaredAspect:
      raw.expectedDeclared && raw.expectedArt ? raw.expectedArt.w / raw.expectedArt.h : null,
    windowAspect: raw.windowSize ? raw.windowSize.w / raw.windowSize.h : null,
    designated: Boolean(raw.designated),
    sceneLike: Boolean(raw.sceneLike),
    window: raw.window === true,
    // `data-art-window="fluid"`: the window is painted according to the layout tier (width 24/36/84 art pixels, height fits the screen);
    // a fixed WxH cannot be declared. The window being filled with art (art-visible) and the art not being distorted (art-squash.aspect
    // drawn/natural) are still measured; comparing the box aspect and the expected height is meaningless.
    windowFluid: raw.windowFluid === true,
    expectationDeclared: Boolean(raw.expectedDeclared),
    naturalAspect: nat.w / nat.h,
    drawnAspect: imageRect.w / imageRect.h,
    // Drawn height = the height of the art element's box VISIBLE on the screen (box ∩ clipping ancestors ∩ viewport): the hearth strip
    // (a 150x60 art squashed to 28 px) is about the element's visible height, not the image rectangle.
    drawnHeight: boxVisibleRect === null ? 0 : boxVisibleRect.h,
    expectedHeight: raw.expectedArt ? raw.expectedArt.h * (raw.bsPx ?? 1) : null,
    focusInside,
  };
}

const SQUASH_ASPECT_TOLERANCE = 0.1;
const SQUASH_MIN_HEIGHT_FRACTION = 0.6;

/** The art is squashed if the drawn aspect deviates > 10% from the natural aspect or the drawn height is < 60% of the expected one. */
export function artSquash(items) {
  const findings = [];
  let examined = 0;
  for (const it of items) {
    if (it.unknown || isHiddenState(it.state)) continue;
    examined += 1;
    // An element marked as art must declare the intended visible window (data-art-size="WxH", in art pixels): art without a declaration
    // fails closed. (Without a declaration the collector gives a fallback expectation derived from the natural size.)
    if (it.designated && !it.expectationDeclared) {
      findings.push(
        finding(
          'art-squash',
          'expectation-missing',
          it.selector,
          'art element carries data-art / data-scene but no data-art-size="WxH" (the intended visible window in art px)',
        ),
      );
    }
    const ratio = it.drawnAspect / it.naturalAspect;
    let aspectReported = false;
    if (Math.abs(ratio - 1) > SQUASH_ASPECT_TOLERANCE) {
      aspectReported = true;
      findings.push(
        finding(
          'art-squash',
          'aspect',
          it.selector,
          `drawn aspect ${it.drawnAspect.toFixed(2)} vs natural ${it.naturalAspect.toFixed(2)} (${(ratio * 100).toFixed(0)}%): the art is squashed`,
        ),
      );
    }
    // If the box's aspect deviates from the declared art aspect (data-art-size) the element must either declare a window whose aspect matches the box
    // (data-art-window="WxH") or it gets an aspect-distortion finding: deleting data-art-window does not
    // rescue a squashed strip. In a window (if WxH is declared) the box must have the window's aspect; with no value there is only the height check.
    const reference = it.window === true ? it.windowAspect : it.declaredAspect;
    if (
      !aspectReported &&
      !it.windowFluid &&
      reference !== null &&
      reference !== undefined &&
      it.boxAspect !== null &&
      Math.abs(it.boxAspect / reference - 1) > SQUASH_ASPECT_TOLERANCE
    ) {
      findings.push(
        finding(
          'art-squash',
          'aspect',
          it.selector,
          `box aspect ${it.boxAspect.toFixed(2)} differs from the declared ${it.window === true ? 'window' : 'art'} aspect ${reference.toFixed(2)} (declare a data-art-window matching the box, or fix the box)`,
        ),
      );
    }
    // The height check exists only in a DECLARED window (data-art-window: a fixed-size clipping window, the hearth strip);
    // a full scene fitted to the column (aspect preserved) is not squashed: it is measured by aspect (distortion) and visible ratio (cropping).
    if (
      it.window === true &&
      !it.windowFluid &&
      typeof it.expectedHeight === 'number' &&
      it.expectedHeight > 0 &&
      it.drawnHeight < it.expectedHeight * SQUASH_MIN_HEIGHT_FRACTION
    ) {
      findings.push(
        finding(
          'art-squash',
          'height',
          it.selector,
          `drawn height ${it.drawnHeight.toFixed(0)} css px is under 60% of the expected ${it.expectedHeight.toFixed(0)}`,
        ),
      );
    }
  }
  return result(findings, examined);
}

const VISIBLE_MIN_FRACTION = 0.8;
const PIXEL_MEAN_MAX = 12;
const PIXEL_COVERAGE_MIN = 0.75;

/**
 * The VISIBLE part of large (>= 64x64 css) art: (1) the visible ratio of the drawn image >= 0.80; (2) the screenshot
 * pixel evidence matches the source (the same region cropped/scaled; mean channel difference <= 12/255); (3) the focus point
 * (`data-art-focus`) is in the visible region. The box's visibility is not a criterion (on an opaque scene the box is always filled).
 */
export function artVisible(items) {
  const findings = [];
  let examined = 0;
  for (const it of items) {
    if (it.large === false || it.unknown || isHiddenState(it.state)) continue;
    examined += 1;
    // Unmarked art inside a scene container / under a scene asset: deleting the marker is not an escape from the rule.
    if (it.sceneLike && !it.designated) {
      findings.push(
        finding(
          'art-visible',
          'art-unmarked',
          it.selector,
          'scene art (in a scene container or under /art/scenes/) carries no data-art / data-scene / data-art-size marker',
        ),
      );
    }
    if (it.imageRectVisibleFraction < VISIBLE_MIN_FRACTION) {
      findings.push(
        finding(
          'art-visible',
          'cropped',
          it.selector,
          `only ${(it.imageRectVisibleFraction * 100).toFixed(0)}% of the drawn art is visible (needs >= 80%)`,
        ),
      );
    }
    const mismatch =
      it.pixelMeanDiff !== undefined
        ? it.pixelMeanDiff > PIXEL_MEAN_MAX
        : it.pixelCoverageRatio !== undefined && it.pixelCoverageRatio < PIXEL_COVERAGE_MIN;
    if (mismatch) {
      findings.push(
        finding(
          'art-visible',
          'pixel-mismatch',
          it.selector,
          `screenshot pixels do not match the same region of the source image (mean diff ${it.pixelMeanDiff?.toFixed?.(1) ?? 'n/a'}/255, match ratio ${it.pixelCoverageRatio?.toFixed?.(2) ?? 'n/a'})`,
        ),
      );
    }
    if (it.focusInside === false) {
      findings.push(
        finding(
          'art-visible',
          'focus-outside',
          it.selector,
          'the art focus point (data-art-focus) is outside the visible region',
        ),
      );
    }
  }
  return result(findings, examined);
}

/**
 * Pixel evidence: compares the art region visible in the screenshot with the SAME region of the source PNG (sample
 * grid <= ~40x40; only the opaque pixels of the source are counted, the ground under a transparent region is unknown).
 * `pixelMeanDiff`: the mean channel difference of the best 75% of samples (a trimmed mean that is robust to overlays such as a button/text on top);
 * `pixelCoverageRatio`: the ratio of samples whose difference is <= 12.
 */
export function artPixelEvidence(art, shot, source, { dsf = 1 } = {}) {
  if (art.visibleRect === null || art.visibleRect === undefined || !source) return { samples: 0 };
  const dev = deviceRect(shot, art.visibleRect, dsf);
  if (dev === null) return { samples: 0 };
  const step = Math.max(1, Math.ceil(Math.max(dev.w, dev.h) / 40));
  const diffs = [];
  for (let y = dev.y; y < dev.y + dev.h; y += step) {
    for (let x = dev.x; x < dev.x + dev.w; x += step) {
      const cx = (x + 0.5) / dsf;
      const cy = (y + 0.5) / dsf;
      const u = (cx - art.imageRect.x) / art.imageRect.w;
      const v = (cy - art.imageRect.y) / art.imageRect.h;
      const sx = Math.min(source.width - 1, Math.max(0, Math.floor(u * source.width)));
      const sy = Math.min(source.height - 1, Math.max(0, Math.floor(v * source.height)));
      const s = pixelAt(source, sx, sy);
      if (s[3] !== 255) continue;
      const p = pixelAt(shot, x, y);
      diffs.push((Math.abs(p[0] - s[0]) + Math.abs(p[1] - s[1]) + Math.abs(p[2] - s[2])) / 3);
    }
  }
  if (diffs.length === 0) return { samples: 0 };
  const sorted = [...diffs].sort((a, b) => a - b);
  const kept = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.75)));
  return {
    samples: diffs.length,
    pixelMeanDiff: kept.reduce((s, d) => s + d, 0) / kept.length,
    pixelCoverageRatio: diffs.filter((d) => d <= PIXEL_MEAN_MAX).length / diffs.length,
  };
}

const FILL_MAX_UNCOVERED = 0.1;

/** The area of the art column not overlapped by the scene must not exceed 10% of the column (an empty dark block at the bottom). */
export function artFill(columns) {
  const findings = [];
  let examined = 0;
  for (const c of columns) {
    const total = area(c.column);
    if (total === 0) continue;
    examined += 1;
    const covered = area(intersectRects(c.column, c.sceneVisible ?? null));
    const uncovered = 1 - covered / total;
    if (uncovered > FILL_MAX_UNCOVERED) {
      findings.push(
        finding(
          'art-fill',
          'gap',
          c.selector,
          `${(uncovered * 100).toFixed(0)}% of the art column is not covered by the visible scene (max 10%)`,
        ),
      );
    }
  }
  return result(findings, examined);
}

// ---------------------------------------------------------------- unreachable-overflow, native-select

/**
 * An interactive child that overflows vertically, in a box with a hidden scrollbar (or overflow:hidden), and falls below the clientHeight limit
 * is unreachable (e.g. Statistics in the side menu).
 */
export function unreachableOverflow(boxes) {
  const findings = [];
  // An overflow box scrolled by script (data-scroll-managed) gives false positives: it is not examined.
  boxes = boxes.filter((b) => !b.scrollManaged);
  for (const b of boxes) {
    if (b.scrollHeight > b.clientHeight + 1 && b.scrollbarHidden && (b.interactiveBelow ?? 0) > 0) {
      findings.push(
        finding(
          'unreachable-overflow',
          'hidden-below',
          b.selector,
          `scrollHeight ${b.scrollHeight} > clientHeight ${b.clientHeight}, no visible scrollbar, ${b.interactiveBelow} interactive child(ren) below the box`,
        ),
      );
    }
  }
  return result(findings, boxes.length);
}

/** A visible native `select`: the product uses a themed picker. Other form controls are only examined. */
export function nativeSelect(controls) {
  // A native select overlaid on a themed box with opacity:0 also opens the operating system dropdown: only sr-only ones
  // (1 px / clipped) and pointer-events:none ones are not findings.
  const findings = controls
    .filter((c) => c.tag === 'select' && !c.srOnly && c.pointerEvents !== 'none')
    .map((c) =>
      finding(
        'native-select',
        'present',
        c.selector,
        'a native <select> is visible (use the themed select)',
      ),
    );
  return result(findings, controls.length);
}

// ---------------------------------------------------------------- selected-distinct

const DISTINCT_MIN = 12;

/**
 * Open list/picker: the screenshot average color of the selected and hovered row must differ from ordinary rows by at least
 * 12/255. If the selected/hovered row and an ordinary row are not both present the group is not examined.
 * @param {{ selector: string; rows: { selector: string; rect: object; selected?: boolean; hover?: boolean; state?: object }[] }[]} groups
 */
export function selectedDistinct(groups, shot, { dsf = 1 } = {}) {
  const findings = [];
  let examined = 0;
  for (const g of groups) {
    const rows = g.rows
      .filter((r) => !isHiddenState(r.state))
      // The row's background is sampled away from the text (the right edge strip): bold text must not change the average color.
      .map((r) => ({
        ...r,
        dev: deviceRect(
          shot,
          {
            x: r.rect.x + r.rect.w * 0.85,
            y: r.rect.y + r.rect.h * 0.2,
            w: r.rect.w * 0.12,
            h: r.rect.h * 0.6,
          },
          dsf,
        ),
      }))
      .filter((r) => r.dev !== null);
    const plain = rows.filter((r) => !r.selected && !r.hover);
    // If most of the selected/hovered row is clipped in the scroll container (visible area < 50%) it is not examined: the few-pixel strip on screen is not the row's
    // color (at 200% in Smithy the "Reading theme" row of the View dialog was under the scroll, a false 0.1/255).
    // Ordinary rows are sampled as before (even if clipped they enter the average).
    const marked = rows.filter(
      (r) =>
        (r.selected || r.hover) &&
        (r.visibleRect === undefined ||
          (r.visibleRect !== null && area(r.visibleRect) >= 0.5 * area(r.rect))),
    );
    if (plain.length === 0 || marked.length === 0) continue;
    const plainColors = plain.map((r) => averageColor(shot, r.dev));
    const base = [0, 1, 2].map(
      (k) => plainColors.reduce((s, c) => s + c[k], 0) / plainColors.length,
    );
    for (const r of marked) {
      examined += 1;
      const distance = meanChannelDistance(averageColor(shot, r.dev), base);
      if (distance < DISTINCT_MIN) {
        const kind = r.selected ? 'selected' : 'hover';
        findings.push(
          finding(
            'selected-distinct',
            kind,
            r.selector,
            `the ${kind} row is indistinguishable from an ordinary row (mean colour distance ${distance.toFixed(1)}/255, needs >= 12)`,
          ),
        );
      }
    }
  }
  return result(findings, examined);
}

// ---------------------------------------------------------------- dev-wording

/**
 * Text normalization: `NFKD`, combining marks (`\p{M}`) are removed, `toLocaleLowerCase('en')`; the Turkish dotless
 * `ı` is also mapped to `i` (since both the text and the expression go through the same operation, `İ/ı` are equivalent).
 */
export function normalizeText(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '') // combining marks and invisible format characters (U+200B, U+00AD, U+2060 ...)
    .toLocaleLowerCase('en')
    .replaceAll('ı', 'i')
    .trim();
}

/**
 * Development wording in visible text nodes (`later slice`, a Turkish "next slice" phrase, a slice-number prefix ...) is a finding.
 * @param {{ selector: string; text: string }[]} texts
 * @param {{ en?: string[]; tr?: string[] } | string[]} phrases `dev-wording.json`
 */
export function devWording(texts, phrases) {
  const list = Array.isArray(phrases) ? phrases : [...(phrases.en ?? []), ...(phrases.tr ?? [])];
  // Compared with spaces removed too: words separated by an invisible character (U+200B) cannot be hidden.
  const compact = (text) => normalizeText(text).replace(/\s+/g, '');
  const wanted = list.map(compact).filter((p) => p !== '');
  const findings = [];
  for (const t of texts) {
    const normalized = compact(t.text);
    const hit = wanted.find((p) => normalized.includes(p));
    if (hit !== undefined) {
      findings.push(
        finding(
          'dev-wording',
          'phrase',
          t.selector,
          `development wording "${hit}" in "${String(t.text).slice(0, 80)}"`,
        ),
      );
    }
  }
  return result(findings, texts.length);
}

// ---------------------------------------------------------------- icon-size

const ICON_HEIGHT_TOLERANCE = 2; // css px
const INK_THRESHOLD = 24;

/** The bounding-box height of the pixels (ink) that stand out from the ground in the button's inner region, in device pixels. */
function inkExtent(shot, dev) {
  // Ground = the most frequent color in the outer ring of the region.
  const counts = new Map();
  const note = (x, y) => {
    const p = pixelAt(shot, x, y);
    const key = `${p[0]},${p[1]},${p[2]}`;
    counts.set(key, { p, n: (counts.get(key)?.n ?? 0) + 1 });
  };
  for (let x = dev.x; x < dev.x + dev.w; x += 1) {
    note(x, dev.y);
    note(x, dev.y + dev.h - 1);
  }
  for (let y = dev.y; y < dev.y + dev.h; y += 1) {
    note(dev.x, y);
    note(dev.x + dev.w - 1, y);
  }
  const bg = [...counts.values()].sort((a, b) => b.n - a.n)[0].p;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (let y = dev.y; y < dev.y + dev.h; y += 1) {
    for (let x = dev.x; x < dev.x + dev.w; x += 1) {
      if (maxChannelDiff(pixelAt(shot, x, y), bg) > INK_THRESHOLD) {
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
    }
  }
  // Glyph size = the long side of the bounding box: a thin minus bar (full width) and a plus/magnifier count as the same size,
  // the declaration (data-glyph) does not evade this comparison.
  return maxY >= minY ? Math.max(maxY - minY + 1, maxX - minX + 1) : null;
}

const MIN_TARGET_CSS_PX = 24; // WCAG 2.5.8

const lowerMedian = (values) =>
  [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/**
 * Sibling MASK icon buttons in the same bar: (1) the HIT TARGET (the control's box) size must not deviate from the median by more than 2 css px;
 * (2) a declared small glyph (smallGlyph: data-glyph="minus|plus") is exempt only if its target is >= 24x24 css px;
 * (3) for other glyphs the drawn glyph height (the inner ink bounds in the screenshot) must not deviate from the siblings' median by more than
 * 2 css px. A thin bar without a small-glyph declaration is not exempt. A group of a single button, text-bearing
 * and hidden buttons are not compared.
 *
 * Contract: `icon-size` is the rule of the single-color MASK-icon family (12x12 mask / `currentColor` line
 * SVG). Multi-color 16x16 raster sprites are their own art family (a separate set per variant); their ink boxes
 * cannot be compared with 12x12 masks. When the Smithy bar mixed the two it produced 40/40 false `glyph-height` findings.
 * The collector gives `iconKind`: `raster-sprite` is outside measurement and is reported with `skippedItems`; `mask` is measured.
 * Without `iconKind` (an old caller/pure test) the old behavior is kept.
 * @param {{ selector: string; group: string; rect: object; hasText?: boolean; smallGlyph?: boolean; state?: object; iconKind?: string | null }[]} buttons
 */
export function iconSize(buttons, shot, { dsf = 1 } = {}) {
  const groups = new Map();
  const skippedItems = [];
  for (const b of buttons) {
    if (b.hasText || isHiddenState(b.state) || area(b.rect) === 0) continue;
    // The screenshot of a button covered by a popup is the popup (the View dialog covers the toolbar on a narrow screen):
    // the covered button's glyph cannot be measured, it is reported with `skippedItems` (a false 9/31 css px).
    if (b.hitTestable === false) {
      skippedItems.push({ selector: b.selector, skipped: 'covered' });
      continue;
    }
    if (b.iconKind === 'raster-sprite') {
      skippedItems.push({ selector: b.selector, skipped: 'raster-sprite' });
      continue;
    }
    const inset = {
      x: b.rect.x + b.rect.w * 0.1,
      y: b.rect.y + b.rect.h * 0.1,
      w: b.rect.w * 0.8,
      h: b.rect.h * 0.8,
    };
    const dev = deviceRect(shot, inset, dsf);
    const ink = dev === null || dev.w < 3 || dev.h < 3 ? null : inkExtent(shot, dev);
    const list = groups.get(b.group) ?? [];
    list.push({
      selector: b.selector,
      w: b.rect.w,
      h: b.rect.h,
      small: b.smallGlyph === true,
      ink: ink === null ? null : ink / dsf,
    });
    groups.set(b.group, list);
  }
  const findings = [];
  let examined = 0;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    examined += list.length;
    const medH = lowerMedian(list.map((x) => x.h));
    const medW = lowerMedian(list.map((x) => x.w));
    const flagged = new Set();
    for (const entry of list) {
      const off =
        Math.abs(entry.h - medH) > ICON_HEIGHT_TOLERANCE ||
        Math.abs(entry.w - medW) > ICON_HEIGHT_TOLERANCE;
      const tiny = entry.small && (entry.w < MIN_TARGET_CSS_PX || entry.h < MIN_TARGET_CSS_PX);
      if (off || tiny) {
        flagged.add(entry.selector);
        findings.push(
          finding(
            'icon-size',
            'target-size',
            entry.selector,
            tiny
              ? `small glyph in a ${entry.w.toFixed(0)}x${entry.h.toFixed(0)} css px target (needs >= 24x24)`
              : `hit target is ${entry.w.toFixed(0)}x${entry.h.toFixed(0)} css px, its siblings ${medW.toFixed(0)}x${medH.toFixed(0)} (max 2 css px apart)`,
          ),
        );
      }
    }
    const inks = list.filter((x) => x.ink !== null);
    if (inks.length >= 2) {
      const median = lowerMedian(inks.map((x) => x.ink));
      for (const entry of inks) {
        if (Math.abs(entry.ink - median) > ICON_HEIGHT_TOLERANCE && !flagged.has(entry.selector)) {
          findings.push(
            finding(
              'icon-size',
              'glyph-height',
              entry.selector,
              `glyph extent is ${entry.ink.toFixed(1)} css px, its siblings ${median.toFixed(1)} (max 2 css px apart)`,
            ),
          );
        }
      }
    }
  }
  const out = result(findings, examined);
  if (skippedItems.length > 0) out.skippedItems = skippedItems;
  return out;
}

// ---------------------------------------------------------------- icon-only-has-title

/**
 * A visible interactive element that has no text node and carries an `aria-label` must also carry a visible hint (`title` or a
 * tooltip component). Hidden or zero-size elements are not examined: the rule cannot be passed by giving `title` to an invisible control.
 */
export function iconOnlyHasTitle(items) {
  const findings = [];
  let examined = 0;
  for (const it of items) {
    if (it.hasText || isHiddenState(it.state) || area(it.rect) === 0) continue;
    examined += 1;
    // Stretched row link (`hitArea`): its visible name is the row's own text; a tooltip covering the whole row
    // would interrupt reading the row. It is not an icon button (the collector confirms only the marker + >= 90% coverage + a parent with text).
    if (it.hitArea === true) continue;
    if ((it.ariaLabel ?? '').trim() !== '' && (it.title ?? '').trim() === '' && !it.tooltip) {
      findings.push(
        finding(
          'icon-only-has-title',
          'no-visible-hint',
          it.selector,
          `icon-only control has aria-label "${it.ariaLabel}" but no title or tooltip (no visible hint)`,
        ),
      );
    }
  }
  return result(findings, examined);
}

// ---------------------------------------------------------------- toolbar-parity

const packageNumber = (text) => {
  const m = /^U(\d+)$/.exec(String(text ?? ''));
  return m === null ? null : Number(m[1]);
};

/**
 * The `data-act` set in the reader bar versus the `ns-reader-controls.json` inventory: a `product` entry with `since <= package` that is wanted in the current
 * layout is `missing` if it is not in the bar; one not in the inventory is `unknown`; a `later` one in the bar is
 * `placeholder` (placeholders are forbidden); a `more` with an empty menu is `empty-more`. If no package is given (a full run) every `product` is wanted.
 *
 * HIDDEN BAR: in quiet reading the bar stays in the DOM but is retracted with `data-quiet` + opacity 0 +
 * pointer-events:none. The collector's visibility-filtered `present` set is then empty and the rule would
 * consider every product control "missing" (10 false `missing` findings in reader-quiet cells). While the bar is hidden parity
 * is measured with `domPresent` (the data-act set in the DOM without the visibility step): the controls are in the DOM and come back with Tab/pointer;
 * being hidden does not mean they are missing. While the bar is VISIBLE the existing behavior is kept exactly
 * (the visible set) -- parity measurement in other views is not weakened; a control that is not in the DOM is missing in a hidden bar as well.
 * @param {{ present: string[]; domPresent?: string[]; hidden?: boolean; quiet?: boolean; layout?: string | null; moreItems?: number | null } | null} toolbar
 * @param {{ id: string; status: string; since: string; layouts: 'all' | string[] }[]} inventory
 * @param {{ package?: string | null }} [opts]
 */
export function toolbarParity(toolbar, inventory, opts = {}) {
  if (toolbar === null || toolbar === undefined || !Array.isArray(toolbar.present)) {
    return result([], 0);
  }
  const limit = packageNumber(opts.package) ?? Number.POSITIVE_INFINITY;
  const byId = new Map(inventory.map((e) => [e.id, e]));
  // Hidden bar: the DOM set instead of the visibility filter (explanation above). `quiet` is the product marker, `hidden` is the effective
  // hiding (visibility/opacity/inert); either one is enough.
  const domPresent = Array.isArray(toolbar.domPresent) ? toolbar.domPresent : toolbar.present;
  const hidden = toolbar.hidden === true || toolbar.quiet === true;
  const present = new Set(hidden ? domPresent : toolbar.present);
  const layoutOk = (e) =>
    e.layouts === 'all' ||
    toolbar.layout === null ||
    toolbar.layout === undefined ||
    e.layouts.includes(toolbar.layout);
  const required = inventory.filter(
    (e) =>
      e.status === 'product' &&
      e.id !== 'more' &&
      (packageNumber(e.since) ?? 0) <= limit &&
      layoutOk(e),
  );
  const findings = [];
  for (const e of required) {
    if (!present.has(e.id)) {
      findings.push(
        finding(
          'toolbar-parity',
          'missing',
          e.id,
          `North Star control "${e.id}" (product, since ${e.since}) is not on the reader toolbar in layout ${toolbar.layout ?? '?'}`,
        ),
      );
    }
  }
  for (const id of present) {
    const e = byId.get(id);
    if (e === undefined) {
      findings.push(
        finding(
          'toolbar-parity',
          'unknown',
          id,
          `toolbar control "${id}" is not in the North Star inventory`,
        ),
      );
    } else if (e.status === 'later') {
      findings.push(
        finding(
          'toolbar-parity',
          'placeholder',
          id,
          `"${id}" is a later-slice control (${e.since}) and must not be on the toolbar (no placeholders)`,
        ),
      );
    }
  }
  if (present.has('more') && toolbar.moreItems === 0) {
    findings.push(
      finding(
        'toolbar-parity',
        'empty-more',
        'more',
        'the "more" control is on the bar but its menu is empty',
      ),
    );
  }
  return result(findings, present.size + required.length);
}

// ---------------------------------------------------------------- quiet-hidden

/**
 * Quiet reading: after 3 s of inactivity the reader bar must be hidden. The hidden definition is the same as in all matrix rules:
 * `visibility:hidden` OR effective `opacity: 0` OR `inert`. `controls` = the in-page collector's control summaries in the bar
 * (`[role="toolbar"]`) (`{ selector, state }`); if `null` there is no bar (examined 0: never green).
 * Every control that stays visible is a `quiet-hidden.visible` finding; `examined` is the number of controls examined (the hidden ones are
 * also examined).
 * @param {{ selector: string; state?: object }[] | null | undefined} controls
 */
export function quietHidden(controls) {
  if (controls === null || controls === undefined) return result([], 0);
  const findings = [];
  for (const c of controls) {
    if (isHiddenState(c.state)) continue;
    findings.push(
      finding(
        'quiet-hidden',
        'visible',
        c.selector,
        'the reader toolbar control is still visible after the quiet wait (quiet reading must hide the bar with visibility:hidden, opacity:0 or inert)',
      ),
    );
  }
  return result(findings, controls.length);
}

// ---------------------------------------------------------------- page-theme, truth-text

const PAGE_THEME_MAX = 12;
const PAGE_INSET_DEVICE_PX = 8;

/**
 * While a reading theme is selected, the margin of the PDF page (8 device pixels inside the page edge in the screenshot,
 * four corners, median) must differ from the active `--bs-reader-bg` by at most 12/255.
 * @param {{ selector: string; rect: object }[]} pages
 * @param {{ r: number; g: number; b: number } | null} bg
 */
export function pageTheme(pages, bg, shot, { dsf = 1 } = {}) {
  if (bg === null || bg === undefined) return result([], 0);
  const expected = [bg.r, bg.g, bg.b];
  const findings = [];
  let examined = 0;
  for (const page of pages) {
    const dev = deviceRect(shot, page.rect, dsf);
    if (
      dev === null ||
      dev.w < 2 * PAGE_INSET_DEVICE_PX + 2 ||
      dev.h < 2 * PAGE_INSET_DEVICE_PX + 2
    )
      continue;
    // A corner is margin only if it is the page's REAL corner: if the scroll container clips the page (continuous mode: the bottom edge; zoom:
    // all four edges) the corner of the clipped rectangle falls on the page content (text). Corners where an unclipped (<= 1 css px overlap with the full rectangle)
    // horizontal and vertical edge pair meet are sampled; if there are fewer than two corners the page is not examined.
    const full = page.full ?? page.rect;
    const eps = 1;
    const left = Math.abs(page.rect.x - full.x) <= eps;
    const right = Math.abs(page.rect.x + page.rect.w - (full.x + full.w)) <= eps;
    const top = Math.abs(page.rect.y - full.y) <= eps;
    const bottom = Math.abs(page.rect.y + page.rect.h - (full.y + full.h)) <= eps;
    const i = PAGE_INSET_DEVICE_PX;
    const cov = page.covered ?? {};
    const corners = [
      [left && top && !cov.tl, dev.x + i, dev.y + i],
      [right && top && !cov.tr, dev.x + dev.w - 1 - i, dev.y + i],
      [left && bottom && !cov.bl, dev.x + i, dev.y + dev.h - 1 - i],
      [right && bottom && !cov.br, dev.x + dev.w - 1 - i, dev.y + dev.h - 1 - i],
    ].filter(([valid]) => valid);
    if (corners.length < 2) continue;
    examined += 1;
    const diffs = corners
      .map(([, x, y]) => maxChannelDiff(pixelAt(shot, x, y), expected))
      .sort((a, b) => a - b);
    const mid = Math.floor(diffs.length / 2);
    const median = diffs.length % 2 === 0 ? (diffs[mid - 1] + diffs[mid]) / 2 : diffs[mid];
    if (median > PAGE_THEME_MAX) {
      const [, gx, gy] = corners[0];
      const got = pixelAt(shot, gx, gy);
      findings.push(
        finding(
          'page-theme',
          'margin-mismatch',
          page.selector,
          `page margin pixel is rgb(${got[0]}, ${got[1]}, ${got[2]}), the active reader background is rgb(${expected.join(', ')}) (distance ${median.toFixed(0)} > 12)`,
        ),
      );
    }
  }
  return result(findings, examined);
}

/**
 * Card text must rest on real data: it is a finding if the card says "Last read"/"Son okuma" but the book has no `last_opened_at` data.
 * `truth`: book id -> `last_opened_at` or `null`; an id missing from the map cannot be measured (not examined).
 * @param {{ selector: string; id: string; text: string }[]} cards
 * @param {Record<string, string | null>} truth
 */
export function truthText(cards, truth) {
  const findings = [];
  let examined = 0;
  for (const card of cards) {
    if (!(card.id in truth)) continue;
    examined += 1;
    const text = normalizeText(card.text).replace(/\s+/g, ' ');
    const value = truth[card.id];
    const noData = value === null || value === undefined || String(value).trim() === '';
    if (/last (read|opened)|son (okuma|acilis)/.test(text) && noData) {
      findings.push(
        finding(
          'truth-text',
          'last-read-without-data',
          card.selector,
          `book ${card.id}: the card says "Last read/opened" but the book has no last_opened_at`,
        ),
      );
    }
  }
  return result(findings, examined);
}

// ---------------------------------------------------------------- probe safety

const DENIED_PROBE =
  /\b(delete|remove|export|erase|clear|discard|confirm|sil|kaldir|disa aktar|temizle|onayla)\b/;

/**
 * A probe (a real click) is never made on a control that looks destructive (delete, remove, export, clear,
 * confirm): it would change the isolated library for later cells or open a local save dialog.
 */
export function isDeniedProbeLabel(label) {
  return DENIED_PROBE.test(normalizeText(label ?? ''));
}
