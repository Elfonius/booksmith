// Matrix in-page collectors: the functions that run in the page only collect SUMMARIES (the decision is in `matrix-rules.mjs`).
// `collectRuleInputs` and `probePage` are self-contained (no outer variables): they are sent to the page as
// source via `Function.prototype.toString` (CDP `Runtime.evaluate`, not subject to the CSP). No browser or npm package is
// needed (dependency-free rule); `probeClickEffects` takes the page and the screenshot functions from outside.
import { isDeniedProbeLabel } from './matrix-rules.mjs';

/**
 * Collects the rule inputs in the page. `opts.wantSources`: the PNG bytes (base64; from the canvas, no network) of large art images are also fetched
 * (for pixel evidence; not needed if `pngjs` is missing). Called BEFORE the screenshot is taken.
 * @param {{ wantSources?: boolean }} opts
 */
export async function collectRuleInputs(opts) {
  const root = document.documentElement;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const bsPx = Number.parseFloat(getComputedStyle(root).getPropertyValue('--bs-px')) || 1;

  const styles = new Map();
  const styleOf = (el) => {
    let s = styles.get(el);
    if (s === undefined) {
      s = getComputedStyle(el);
      styles.set(el, s);
    }
    return s;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  const areaOf = (r) => Math.max(0, r.w) * Math.max(0, r.h);
  const intersect = (a, b) => {
    if (a === null || b === null) return null;
    const x0 = Math.max(a.x, b.x);
    const y0 = Math.max(a.y, b.y);
    const x1 = Math.min(a.x + a.w, b.x + b.w);
    const y1 = Math.min(a.y + a.h, b.y + b.h);
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  };
  // Hidden definition (single): visibility:hidden OR effective opacity 0 OR inert.
  const states = new Map();
  const stateOf = (el) => {
    let s = states.get(el);
    if (s === undefined) {
      let opacity = 1;
      let inert = false;
      for (let n = el; n !== null; n = n.parentElement) {
        opacity *= Number.parseFloat(styleOf(n).opacity);
        if (n.inert === true || n.hasAttribute('inert')) inert = true;
      }
      s = { visibility: styleOf(el).visibility, opacity: Number(opacity.toFixed(3)), inert };
      states.set(el, s);
    }
    return s;
  };
  const hiddenOf = (el) => {
    const s = stateOf(el);
    return s.visibility === 'hidden' || s.opacity === 0 || s.inert;
  };
  // The selector does not depend on language (no aria-label): tag + first two classes + data-act/id.
  const selectorOf = (el) => {
    const cls =
      typeof el.className === 'string' && el.className.trim() !== ''
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : '';
    const act = el.getAttribute('data-act');
    const extra = act ? `[data-act=${act}]` : el.id ? `#${el.id}` : '';
    return `${el.tagName.toLowerCase()}${cls}${extra}`;
  };
  // hardOnly: only overflow hidden/clip (scrollable auto/scroll ancestors are not counted as clipping the art).
  const clipsOf = (el, hardOnly = false) => {
    const st = styleOf(el);
    if (st.position === 'fixed') return [];
    let waiting = null;
    if (st.position === 'absolute') {
      waiting = el.offsetParent;
      if (waiting === null) return [];
    }
    let reached = waiting === null;
    const out = [];
    for (let n = el.parentElement; n !== null; n = n.parentElement) {
      if (!reached) {
        if (n !== waiting) continue;
        reached = true;
      }
      if (n === root || n === document.body) continue;
      const s = styleOf(n);
      const hard = (v) => v === 'hidden' || v === 'clip';
      const soft = (v) => v === 'auto' || v === 'scroll';
      if (
        hard(s.overflowX) ||
        hard(s.overflowY) ||
        (!hardOnly && (soft(s.overflowX) || soft(s.overflowY)))
      ) {
        const r = n.getBoundingClientRect();
        // hardOnly: a scrollable axis does not clip (the content becomes visible on scroll); only a hiding axis clips.
        const clipX = !hardOnly || hard(s.overflowX);
        const clipY = !hardOnly || hard(s.overflowY);
        out.push({
          x: clipX ? r.left + n.clientLeft : -1e9,
          y: clipY ? r.top + n.clientTop : -1e9,
          w: clipX ? n.clientWidth : 2e9,
          h: clipY ? n.clientHeight : 2e9,
        });
      }
      // hardOnly: the nearest scrollable ancestor is the element's visibility boundary; clipping ABOVE it does not
      // apply to the scrolled content (it comes into view on scroll), so we stop here.
      if (hardOnly && (soft(s.overflowX) || soft(s.overflowY))) break;
    }
    return out;
  };
  const scrollableOf = (el) => {
    for (let n = el.parentElement; n !== null; n = n.parentElement) {
      const s = styleOf(n);
      if (['auto', 'scroll'].includes(s.overflowX) || ['auto', 'scroll'].includes(s.overflowY))
        return true;
    }
    return false;
  };
  // Visible area: rect ∩ viewport ∩ clipping ancestors. A scrollable ancestor also clips what is visible RIGHT NOW.
  const visibleRectOf = (el, rect) => {
    let out = intersect(rect, { x: 0, y: 0, w: vw, h: vh });
    for (const clip of clipsOf(el)) out = intersect(out, clip);
    return out;
  };
  // Icon family: `icon-size` measures only the mask/`currentColor` family. The Smithy raster sprite is drawn with
  // background-image, the mask icon with mask-image; the Minimal line SVG is a visible `svg`/`.bs-svg`.
  const iconKindOf = (el) => {
    // `.bs-rd-hl-drop`: the glyph of the color-drop button (a background-image sprite in Smithy, a flat color dot in Minimal).
    const icon = el.matches('.bs-ic, .bs-svg, svg')
      ? el
      : el.querySelector('.bs-ic, .bs-svg, svg, .bs-rd-hl-drop');
    if (icon === null) return undefined;
    const candidates = icon.matches('.bs-ic')
      ? [icon, icon.querySelector('.bs-svg, svg')].filter((node) => node !== null)
      : [icon];
    for (const node of candidates) {
      const st = styleOf(node);
      const painted = (value) =>
        value !== undefined && value !== null && value !== '' && value !== 'none';
      if (painted(st.maskImage)) return 'mask';
      if (painted(st.backgroundImage)) return 'raster-sprite';
      if (node.tagName.toLowerCase() === 'svg' || node.classList.contains('bs-svg')) {
        if (st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0) {
          return 'mask'; // single-color currentColor line icon (Minimal)
        }
      }
    }
    return undefined;
  };
  const insideRect = (r, px, py) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
  // An element that is inside the central viewport area and all clipping ancestors, and is not hidden, is "visible".
  const visibleCenter = (el) => {
    if (hiddenOf(el)) return false;
    const r = rectOf(el);
    if (areaOf(r) === 0) return false;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    return (
      insideRect({ x: 0, y: 0, w: vw, h: vh }, cx, cy) &&
      clipsOf(el).every((c) => insideRect(c, cx, cy))
    );
  };
  const withOrdinals = (items) => {
    const seen = new Map();
    for (const it of items) {
      const n = (seen.get(it.selector) ?? 0) + 1;
      seen.set(it.selector, n);
      if (n > 1) it.selector = `${it.selector}~${n}`;
    }
    return items;
  };

  // ---- limits: if a list is cut at its limit it is written to `truncated` (a rule reading that list counts as unmeasured)
  const truncated = [];
  const capped = (name, list, cap) => {
    if (list.length > cap) truncated.push(name);
    return list.slice(0, cap);
  };
  // pointer-events values are read BEFORE the force-enable style is added.
  const peMap = new Map();
  for (const el of document.querySelectorAll('*')) peMap.set(el, styleOf(el).pointerEvents);
  const peOf = (el) => peMap.get(el) ?? styleOf(el).pointerEvents;
  // Is it painted? (background color/image, border, media/form element, or direct text)
  const paintedOf = (el) => {
    const s = styleOf(el);
    const bg = s.backgroundColor;
    if (bg !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(bg)) return true;
    if (s.backgroundImage !== 'none') return true;
    if (Number.parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none') return true;
    // Blurring (backdrop-filter) and inner-shadow (inset box-shadow) layers also cover what is behind them.
    if ((s.backdropFilter ?? 'none') !== 'none' || /inset/.test(s.boxShadow ?? '')) return true;
    // A cover drawn with ::before / ::after (if the content-generating pseudo-element is painted, the element is painted).
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo);
      if (ps.content === 'none' || ps.content === 'normal' || ps.display === 'none') continue;
      const pbg = ps.backgroundColor;
      if (
        (pbg !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(pbg)) ||
        ps.backgroundImage !== 'none' ||
        (ps.backdropFilter ?? 'none') !== 'none' ||
        /inset/.test(ps.boxShadow ?? '') ||
        (Number.parseFloat(ps.borderTopWidth) > 0 && ps.borderTopStyle !== 'none') ||
        ps.content.replace(/^["']|["']$/g, '').trim() !== ''
      )
        return true;
    }
    if (
      ['IMG', 'SVG', 'CANVAS', 'VIDEO', 'SELECT', 'INPUT', 'TEXTAREA', 'BUTTON'].includes(
        el.tagName.toUpperCase(),
      )
    )
      return true;
    for (const child of el.childNodes) {
      if (child.nodeType === 3 && (child.nodeValue ?? '').trim() !== '') return true;
    }
    return false;
  };
  // Visible text: sr-only (1-2 px box, clip rect(0), clip-path inset(50%)) and unsized text do not count.
  const ZERO_CLIP = /^rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)$/;
  const srOnlyEl = (el) => {
    const s = styleOf(el);
    if (ZERO_CLIP.test(s.clip ?? '') || /^inset\(\s*50%/.test(s.clipPath ?? '')) return true;
    const r = el.getBoundingClientRect();
    const clipping = s.overflowX === 'hidden' || s.overflowX === 'clip' || s.overflowY === 'hidden';
    return clipping && (r.width <= 2 || r.height <= 2);
  };
  const visibleTextOf = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.nodeValue ?? '').trim() === '') continue;
      const parent = node.parentElement;
      if (parent === null || hiddenOf(parent)) continue;
      let sr = false;
      for (let q = parent; q !== null && q !== el.parentElement; q = q.parentElement) {
        if (srOnlyEl(q)) {
          sr = true;
          break;
        }
      }
      if (sr) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some((r) => r.width > 1.5 && r.height > 1.5)) return true;
    }
    return false;
  };

  // ---- interactive elements (blank-control, rect-overlap, icon-only-has-title, icon-size)
  const INTERACTIVE =
    'button, a[href], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], summary, input:not([type="hidden"]), select, textarea';
  const interactiveEls = capped('interactive', [...document.querySelectorAll(INTERACTIVE)], 400);
  // Intentional open layer: menu/listbox/dialog/alertdialog role, aria-modal, an open dialog/popover or an aria-expanded=true
  // trigger. (status and tooltip roles are not exempt: a persistent bar cannot hide behind them.)
  const OVERLAY_ROLES = ['menu', 'listbox', 'dialog', 'alertdialog'];
  // Truly modal: dialog:modal, or a layer that has aria-modal=true and contains focus or has an aria-expanded=true trigger.
  // This stops a persistent cover from exempting itself by writing aria-modal.
  const isRealModal = (n) => {
    try {
      if (n.matches('dialog:modal')) return true;
    } catch {
      // :modal is not supported
    }
    if (n.getAttribute('aria-modal') !== 'true') return false;
    if (n.contains(document.activeElement) && document.activeElement !== document.body) return true;
    return (
      n.id !== '' &&
      document.querySelector(`[aria-expanded="true"][aria-controls~="${CSS.escape(n.id)}"]`) !==
        null
    );
  };
  const overlayOf = (top, el) => {
    for (let n = top; n !== null && n !== document.body; n = n.parentElement) {
      const role = n.getAttribute('role');
      let intentional = (role !== null && OVERLAY_ROLES.includes(role)) || isRealModal(n);
      if (!intentional) {
        try {
          intentional = n.matches('dialog[open], [popover]:popover-open');
        } catch {
          intentional = n.matches('dialog[open]');
        }
      }
      if (!intentional && n.id !== '') {
        intentional =
          document.querySelector(`[aria-expanded="true"][aria-controls~="${CSS.escape(n.id)}"]`) !==
          null;
      }
      if (intentional)
        return { intentional: true, role: role ?? 'popover', rootContainsSelf: n.contains(el) };
    }
    return { intentional: false, rootContainsSelf: false };
  };
  const layerEls = [
    ...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], [role="menu"], [role="listbox"]',
    ),
  ].filter((l) => areaOf(rectOf(l)) > 0 && !hiddenOf(l));
  const modalLayers = layerEls.filter((l) => isRealModal(l));
  // Painted stack: with pointer-events force-enabled (temporary style), via `elementsFromPoint`; each element's OWN pointer-events
  // value was read in advance above. The stack ends when it reaches the element itself/a descendant/an ancestor.
  const stackAt = (px, py, el) => {
    const out = [];
    for (const n of document.elementsFromPoint(px, py).slice(0, 14)) {
      const own = n === el || el.contains(n) || n.contains(el);
      out.push({
        selector: selectorOf(n),
        self: n === el || el.contains(n),
        own,
        pointerEventsNone: peOf(n) === 'none',
        painted: own ? true : paintedOf(n),
        state: stateOf(n),
        overlay: own ? { intentional: false, rootContainsSelf: false } : overlayOf(n, el),
      });
      if (own) break;
    }
    return out;
  };
  // Center + four inner corners (inset 15% of the box); points outside the viewport are skipped.
  const stacksOf = (el, rect) => {
    const ix = Math.max(1, rect.w * 0.15);
    const iy = Math.max(1, rect.h * 0.15);
    const points = [
      ['c', rect.x + rect.w / 2, rect.y + rect.h / 2],
      ['tl', rect.x + ix, rect.y + iy],
      ['tr', rect.x + rect.w - ix, rect.y + iy],
      ['bl', rect.x + ix, rect.y + rect.h - iy],
      ['br', rect.x + rect.w - ix, rect.y + rect.h - iy],
    ];
    return points
      .filter(([, px, py]) => px >= 0 && py >= 0 && px <= vw && py <= vh)
      .map(([point, px, py]) => ({ point, stack: stackAt(px, py, el) }));
  };
  // Temporary style to force-enable pointer-events. An inline <style> runs into the page's CSP (style-src 'self') (console
  // error + blocked): a constructable stylesheet (CSSOM) is used. If unsupported, stacks are unreliable: rect-overlap
  // counts as unmeasured (truncated: stacks).
  const forcer = typeof CSSStyleSheet === 'function' ? new CSSStyleSheet() : null;
  // adoptedStyleSheets is a live array: if a copy (Array.from) is not taken, the restore leaves the forcing style in the page.
  const previousSheets = Array.from(document.adoptedStyleSheets ?? []);
  if (forcer !== null && 'replaceSync' in forcer) {
    forcer.replaceSync('*,*::before,*::after{pointer-events:auto!important}');
    document.adoptedStyleSheets = [...previousSheets, forcer];
  } else {
    truncated.push('stacks');
  }
  const groupIds = new Map();
  let interactive;
  let occludables;
  try {
    interactive = withOrdinals(
      interactiveEls.map((el, i) => {
        const rect = rectOf(el);
        const visibleRect = visibleRectOf(el, rect);
        const state = stateOf(el);
        // The stack is also computed for opacity:0 elements' hit-testability (closed menu distinction); only visibility:hidden/inert are excluded.
        // Corners outside a clipping scroll container (e.g. an overflowing sidebar) are not on screen; if the visible area is > 0 only the visible rectangle is sampled.
        const stackRect = visibleRect !== null && areaOf(visibleRect) > 0 ? visibleRect : rect;
        const stacks =
          areaOf(rect) > 0 && state.visibility !== 'hidden' && !state.inert
            ? stacksOf(el, stackRect)
            : [];
        // Hit test: the center stack is walked from the TOP and pointer-events:none elements are skipped (they pass the click through; since the stack
        // is collected with the forcing style they appear in the list too). If the first remaining element is not itself/a descendant (a real
        // cover, clipping, off-screen) it gets no hit; ancestors (html/body) are not `self`, so they never count as a hit.
        const firstHit = (stacks.find((c) => c.point === 'c')?.stack ?? []).find(
          (e) => !e.pointerEventsNone,
        );
        const groupEl =
          el.closest(
            '[role="toolbar"], [role="group"], [role="listitem"], [role="radiogroup"], [role="tablist"]',
          ) ?? el.parentElement;
        if (!groupIds.has(groupEl))
          groupIds.set(groupEl, `${selectorOf(groupEl)}@${groupIds.size}`);
        const describedBy = el.getAttribute('aria-describedby');
        const tip =
          describedBy === null ? null : document.getElementById(describedBy.split(/\s+/)[0]);
        const layer = layerEls.findIndex((l) => l.contains(el));
        return {
          i,
          selector: selectorOf(el),
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role'),
          rect,
          // The inner sample is clipped to the visible region; most clipped controls are not measured in blank-control.
          visibleRect,
          // Raster sprites are outside the icon-size measurement (the mask family is a separate art family).
          iconKind: iconKindOf(el),
          state,
          pointerEvents: peOf(el),
          hasText: visibleTextOf(el),
          ariaLabel: el.getAttribute('aria-label') ?? '',
          title: el.getAttribute('title') ?? '',
          // Empty data-tooltip attributes are not hints; aria-describedby goes only to a role=tooltip element that has text.
          tooltip:
            (el.getAttribute('data-tooltip') ?? '').trim() !== '' ||
            (tip !== null &&
              (tip.textContent ?? '').trim() !== '' &&
              tip.getAttribute('role') === 'tooltip' &&
              !hiddenOf(tip) &&
              areaOf(rectOf(tip)) > 0),
          // A closed menu item (aria-hidden ancestor or no hit) does not count as "invisible but clickable".
          ariaHidden: el.closest('[aria-hidden="true"]') !== null,
          hitTestable: firstHit?.self === true,
          expanded: el.getAttribute('aria-expanded') === 'true',
          nativeDisabled: el.matches(':disabled'),
          swatch: el.hasAttribute('data-swatch') || el.closest('[data-swatches]') !== null,
          // Declared "hit area" (`data-hit-area`): a borderless extended link covering the whole row. The marker alone is not
          // enough: the element must cover >= 90% of its parent and the parent must have visible text (the marker is not a rule escape).
          hitArea: (() => {
            if (!el.hasAttribute('data-hit-area')) return false;
            const parent = el.parentElement;
            if (parent === null || (parent.textContent ?? '').trim() === '') return false;
            const pr = rectOf(parent);
            const w = Math.min(rect.x + rect.w, pr.x + pr.w) - Math.max(rect.x, pr.x);
            const h = Math.min(rect.y + rect.h, pr.y + pr.h) - Math.max(rect.y, pr.y);
            return areaOf(pr) > 0 && w > 0 && h > 0 && (w * h) / areaOf(pr) >= 0.9;
          })(),
          smallGlyph: ['minus', 'plus'].includes(el.getAttribute('data-glyph') ?? ''),
          group: groupIds.get(groupEl),
          layerId: layer < 0 ? null : layer,
          modalOutside: modalLayers.length > 0 && !modalLayers.some((l) => l.contains(el)),
          stacks,
          ancestors: interactiveEls.flatMap((other, j) =>
            j !== i && other.contains(el) ? [j] : [],
          ),
        };
      }),
    );
    // Non-interactive targets (headings): the search panel covers the "Chapter N" heading; it is not a control but must be readable.
    const occludableEls = capped(
      'occludables',
      [
        ...document.querySelectorAll(
          'h1, h2, h3, h4, h5, h6, [role="heading"], legend, th, [data-occlusion-target]',
        ),
      ],
      100,
    );
    occludables = [];
    occludableEls.forEach((el, k) => {
      // A non-interactive target = the area where the text is PAINTED (union of line boxes), not the element's box: a search input
      // covering the empty half of a wide heading box does not count as covering the heading.
      const range = document.createRange();
      range.selectNodeContents(el);
      const boxes = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
      if (boxes.length === 0 || hiddenOf(el)) return;
      // A visually hidden (sr-only) heading or its ancestor cannot be covered: by design it is not on screen.
      for (let q = el; q !== null; q = q.parentElement) if (srOnlyEl(q)) return;
      const x0 = Math.min(...boxes.map((r) => r.left));
      const y0 = Math.min(...boxes.map((r) => r.top));
      const rect = {
        x: x0,
        y: y0,
        w: Math.max(...boxes.map((r) => r.right)) - x0,
        h: Math.max(...boxes.map((r) => r.bottom)) - y0,
      };
      occludables.push({
        i: 10_000 + k,
        selector: selectorOf(el),
        interactive: false,
        rect,
        state: stateOf(el),
        stacks: stacksOf(el, rect),
        ancestors: [],
        modalOutside: modalLayers.length > 0 && !modalLayers.some((l) => l.contains(el)),
      });
    });
    withOrdinals(occludables);
  } finally {
    if (forcer !== null) document.adoptedStyleSheets = previousSheets;
  }

  // ---- art elements: background image (url layers) and <img>
  const splitTop = (text) => {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const ch of text) {
      if (ch === '(') depth += 1;
      if (ch === ')') depth -= 1;
      if (ch === ',' && depth === 0) {
        out.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const absUrl = (u) => {
    try {
      return new URL(u, document.baseURI).href;
    } catch {
      return null;
    }
  };
  const artRecords = [];
  let artsTruncated = false;
  for (const el of document.querySelectorAll('*')) {
    // Upper bound: the Stats ember map draws ~370 small sprite cells (53 weeks x 7 days); when cut at 300 the art-* rules were
    // counted as unmeasured through `truncated` (populated Stats cells were unmeasured). The limit is high enough to fit, a runaway
    // page is still cut and the report writes `truncated: arts`.
    if (artRecords.length >= 1200) {
      artsTruncated = true;
      break;
    }
    const st = styleOf(el);
    const rect = rectOf(el);
    if (areaOf(rect) === 0) continue;
    const common = () => {
      const pad =
        el.clientWidth > 0 && el.clientHeight > 0
          ? {
              x: rect.x + el.clientLeft,
              y: rect.y + el.clientTop,
              w: el.clientWidth,
              h: el.clientHeight,
            }
          : rect;
      const focusEl = el.closest('[data-art-focus]');
      const focusParts =
        focusEl === null ? [] : focusEl.getAttribute('data-art-focus').split(',').map(Number);
      return {
        box: rect,
        padBox: pad,
        clips: clipsOf(el, true),
        scrollable: scrollableOf(el),
        viewport: { w: vw, h: vh },
        state: stateOf(el),
        focus: focusParts.length === 2 && focusParts.every(Number.isFinite) ? focusParts : null,
        bsPx,
        designated:
          el.hasAttribute('data-art') ||
          el.hasAttribute('data-scene') ||
          el.hasAttribute('data-art-size'),
        window: el.hasAttribute('data-art-window'),
        windowSizeText: el.getAttribute('data-art-window'),
        // data-art-size is read only from the element ITSELF (not inherited from an ancestor).
        artSize: el.getAttribute('data-art-size'),
        sceneContainer:
          el.closest(
            '[data-art-column], .bs-lib-diorama, .bs-lib-invite, .bs-lib-scene, [data-scene], [data-art-scene]',
          ) !== null,
      };
    };
    if (el.tagName === 'IMG') {
      const src = absUrl(el.currentSrc || el.src);
      if (src === null) continue;
      artRecords.push({
        el,
        raw: {
          ...common(),
          selector: selectorOf(el),
          kind: 'img',
          url: src,
          natural: el.naturalWidth > 0 ? { w: el.naturalWidth, h: el.naturalHeight } : null,
          objectFit: st.objectFit,
          objectPosition: st.objectPosition,
        },
      });
      continue;
    }
    const image = st.backgroundImage;
    if (image === 'none' || !image.includes('url(')) continue;
    const layers = splitTop(image);
    const sizes = splitTop(st.backgroundSize);
    const positions = splitTop(st.backgroundPosition);
    const repeats = splitTop(st.backgroundRepeat);
    layers.forEach((layer, k) => {
      const m = /url\(\s*(['"]?)(.*?)\1\s*\)/.exec(layer);
      if (m === null) return;
      const url = absUrl(m[2]);
      if (url === null) return;
      artRecords.push({
        el,
        raw: {
          ...common(),
          selector: k === 0 ? selectorOf(el) : `${selectorOf(el)}#layer${k}`,
          kind: 'bg',
          url,
          natural: null,
          bgSize: sizes[k % sizes.length],
          bgPosition: positions[k % positions.length],
          bgRepeat: repeats[k % repeats.length],
        },
      });
    });
  }
  if (artsTruncated) truncated.push('arts');
  // Natural sizes: loaded and measured (a cached image loads immediately; 3 s upper bound).
  const naturals = {};
  const images = {};
  await Promise.all(
    [...new Set(artRecords.map((a) => a.raw.url))].map(
      (url) =>
        new Promise((done) => {
          const im = new Image();
          const timer = setTimeout(done, 3000);
          im.onload = () => {
            if (im.naturalWidth > 0) {
              naturals[url] = { w: im.naturalWidth, h: im.naturalHeight };
              images[url] = im;
            }
            clearTimeout(timer);
            done();
          };
          im.onerror = () => {
            clearTimeout(timer);
            done();
          };
          im.src = url;
        }),
    ),
  );
  for (const rec of artRecords) {
    const raw = rec.raw;
    if (raw.natural === null) raw.natural = naturals[raw.url] ?? null;
    // Intended visible window (art pixels): the data-art-size="WxH" DECLARATION. For an art element without a declaration the fallback expectation
    // is natural size / asset scale and the rule also gives an expectation-missing finding (fails closed).
    const sized = raw.artSize === null ? null : /^(\d+)x(\d+)$/.exec(raw.artSize);
    raw.expectedDeclared = sized !== null;
    if (sized !== null) raw.expectedArt = { w: Number(sized[1]), h: Number(sized[2]) };
    else if (raw.designated && raw.natural !== null) {
      const scale = Number(/-(\d+)x\./.exec(raw.url)?.[1] ?? 1) || 1;
      raw.expectedArt = { w: raw.natural.w / scale, h: raw.natural.h / scale };
    }
    delete raw.artSize;
    // Scene-like: in scene containers or under the /art/scenes/ asset. If unmarked it gives an art-visible art-unmarked finding
    // and is still measured like scene art (deleting the marker is not a rule escape).
    // Identity art folders (art-v2): /art/scenes/ always; under /art/{night,day,common}/ only pictorial (natural
    // size >= 192x192) files (not frame/button/icon parts or textures).
    const identityArt =
      /\/art\/scenes\//.test(raw.url) ||
      (/\/art\/(?:night|day|common)\//.test(raw.url) &&
        raw.natural !== null &&
        raw.natural.w >= 192 &&
        raw.natural.h >= 192);
    raw.sceneLike = raw.sceneContainer || identityArt;
    const ws = raw.windowSizeText === null ? null : /^(\d+)x(\d+)$/.exec(raw.windowSizeText);
    if (ws !== null) raw.windowSize = { w: Number(ws[1]), h: Number(ws[2]) };
    // `data-art-window="fluid"`: a decorative window whose size depends on the layout tier (the reader side strip).
    if (raw.windowSizeText === 'fluid') raw.windowFluid = true;
    delete raw.windowSizeText;
    delete raw.sceneContainer;
  }
  const arts = withOrdinals(artRecords.map((a) => a.raw));
  // Art columns: declared (data-art-column), a known class, or the nearest column-like ancestor of a scene (data-scene/data-art-scene)
  // (so the column is found even if the class name changes).
  const columnScenes = new Map();
  for (const col of document.querySelectorAll('[data-art-column], .bs-lib-diorama')) {
    columnScenes.set(col, col.querySelector('[data-art-scene], .bs-lib-scene, [data-scene]'));
  }
  for (const scene of document.querySelectorAll('[data-scene], [data-art-scene]')) {
    const col =
      scene.closest('[data-art-column], .bs-lib-diorama, section, aside') ?? scene.parentElement;
    if (col !== null && !columnScenes.has(col)) columnScenes.set(col, scene);
  }
  const artColumns = [];
  for (const [col, sceneEl] of columnScenes) {
    const box = rectOf(col);
    if (areaOf(box) === 0 || hiddenOf(col)) continue;
    const artIndex = sceneEl === null ? -1 : artRecords.findIndex((a) => a.el === sceneEl);
    artColumns.push({ selector: selectorOf(col), box, artIndex: artIndex < 0 ? null : artIndex });
  }
  const sources = {};
  const skippedSources = [];
  if (opts?.wantSources) {
    let total = 0;
    const wanted = [
      ...new Set(
        arts
          .filter(
            (a) =>
              a.designated &&
              ((a.box.w >= 64 && a.box.h >= 64) || (a.box.w / bsPx >= 64 && a.box.h / bsPx >= 64)),
          )
          .map((a) => a.url),
      ),
    ].slice(0, 12);
    // Source bytes are obtained not from the network but by drawing the loaded image onto a canvas and reading it as PNG: fetch/XHR
    // violates the page's CSP connect-src rule (a console error) and the harness must not pollute the product's console.
    for (const url of wanted) {
      try {
        const im = images[url];
        if (im === undefined) throw new Error('not loaded');
        const canvas = document.createElement('canvas');
        canvas.width = im.naturalWidth;
        canvas.height = im.naturalHeight;
        canvas.getContext('2d').drawImage(im, 0, 0);
        const dataUrl = canvas.toDataURL('image/png');
        const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        if (total + b64.length > 6_000_000) throw new Error('too large');
        total += b64.length;
        sources[url] = b64;
      } catch {
        skippedSources.push(url);
      }
    }
  }

  // ---- visible text nodes + the title/placeholder/aria-label of visible controls (dev-wording), book cards (truth-text)
  const texts = [];
  let textsTruncated = false;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (texts.length >= 2000) {
      textsTruncated = true;
      break;
    }
    const text = (node.nodeValue ?? '').trim();
    const parent = node.parentElement;
    if (text === '' || parent === null) continue;
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(parent.tagName)) continue;
    if (parent.getClientRects().length === 0 || hiddenOf(parent)) continue;
    texts.push({ selector: selectorOf(parent), text: text.slice(0, 160) });
  }
  for (const el of document.querySelectorAll('[title], [placeholder], [aria-label]')) {
    if (hiddenOf(el) || areaOf(rectOf(el)) === 0) continue;
    for (const attr of ['title', 'placeholder', 'aria-label']) {
      const value = el.getAttribute(attr);
      if (value !== null && value.trim() !== '' && texts.length < 2200) {
        texts.push({ selector: `${selectorOf(el)}@${attr}`, text: value.slice(0, 160) });
      }
    }
  }
  if (textsTruncated) truncated.push('texts');
  const cardEls = capped('cards', [...document.querySelectorAll('.bs-bk[data-id]')], 200);
  const cards = cardEls.map((card) => ({
    selector: selectorOf(card),
    id: card.getAttribute('data-id'),
    text: (card.innerText ?? '').slice(0, 240),
  }));

  // ---- vertically overflowing boxes (unreachable-overflow)
  const overflowBoxes = [];
  const INTERACTIVE_CHILD =
    'button, a[href], [role="button"], [role="menuitem"], [role="tab"], input, select, textarea';
  for (const el of document.querySelectorAll('*')) {
    const s = styleOf(el);
    if (s.overflowY === 'visible' || el.clientHeight === 0) continue;
    if (overflowBoxes.length >= 200) {
      truncated.push('overflowBoxes');
      break;
    }
    let scrollbarHidden =
      s.overflowY === 'hidden' || s.overflowY === 'clip' || s.scrollbarWidth === 'none';
    if (!scrollbarHidden) {
      try {
        scrollbarHidden = getComputedStyle(el, '::-webkit-scrollbar').display === 'none';
      } catch {
        scrollbarHidden = false;
      }
    }
    let interactiveBelow = 0;
    if (el.scrollHeight > el.clientHeight + 1) {
      const box = el.getBoundingClientRect();
      for (const child of el.querySelectorAll(INTERACTIVE_CHILD)) {
        if (hiddenOf(child)) continue;
        const r = child.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const bottomInContent = r.bottom - box.top - el.clientTop + el.scrollTop;
        if (bottomInContent > el.clientHeight + 1) interactiveBelow += 1;
      }
    }
    overflowBoxes.push({
      selector: selectorOf(el),
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollbarHidden,
      interactiveBelow,
      // The exemption for a script-scrolled box applies only if it was really scrolled (scrollTop > 0); the declaration alone is not enough.
      scrollManaged: el.hasAttribute('data-scroll-managed') && el.scrollTop > 0,
    });
  }

  // ---- form controls (native-select) and selector lists (selected-distinct)
  // A native select opens the OS dropdown even with opacity:0 (overlaid on a themed box): only visibility:hidden / inert / zero area
  // are left out. Other controls follow the hidden definition.
  const formControls = [
    ...document.querySelectorAll(
      'select, input:not([type="hidden"]), textarea, [role="combobox"], [role="listbox"]',
    ),
  ]
    .filter((el) => {
      if (areaOf(rectOf(el)) === 0) return false;
      if (el.tagName === 'SELECT') {
        const s = stateOf(el);
        return s.visibility !== 'hidden' && !s.inert;
      }
      return !hiddenOf(el);
    })
    .map((el) => ({
      selector: selectorOf(el),
      tag: el.tagName.toLowerCase(),
      srOnly: srOnlyEl(el),
      pointerEvents: peOf(el),
    }));
  const selectGroups = [];
  const groupEls = capped(
    'selectGroups',
    [
      ...document.querySelectorAll(
        '[role="listbox"], [role="menu"], [role="radiogroup"], [role="tablist"]',
      ),
    ],
    20,
  );
  for (const group of groupEls) {
    const rows = [
      ...group.querySelectorAll(
        '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="tab"]',
      ),
    ]
      .filter((row) => areaOf(rectOf(row)) > 0)
      .map((row) => ({
        selector: selectorOf(row),
        rect: rectOf(row),
        // A row clipped in a scroll container: the rule samples only the visible part (the 0.1/255 false difference of a clipped row).
        visibleRect: visibleRectOf(row, rectOf(row)),
        state: stateOf(row),
        selected:
          row.getAttribute('aria-selected') === 'true' ||
          row.getAttribute('aria-checked') === 'true' ||
          (row.hasAttribute('aria-current') && row.getAttribute('aria-current') !== 'false'),
        hover: row.matches(':hover'),
      }));
    if (rows.length >= 2)
      selectGroups.push({ selector: selectorOf(group), rows: withOrdinals(rows) });
  }

  // ---- reader bar (toolbar-parity): only REAL (interactive, >= 16x16 css px) and VISIBLE data-act (hidden,
  // clipped, off-screen, 1 px decorative elements do not count). `domPresent` is the DOM set of the same filter without the visibility step:
  // when the bar is intentionally hidden in quiet reading (data-quiet), the rule measures parity with it, because the controls stay in the DOM.
  let toolbar = null;
  const bar = document.querySelector('[role="toolbar"]');
  if (bar !== null) {
    const present = [];
    const domPresent = [];
    for (const el of document.querySelectorAll(
      '[role="toolbar"] [data-act], [role="menu"] [data-act]',
    )) {
      const act = el.getAttribute('data-act');
      const r = rectOf(el);
      if (!(el.matches(INTERACTIVE) && r.w >= 16 && r.h >= 16)) continue;
      if (!domPresent.includes(act)) domPresent.push(act);
      if (visibleCenter(el) && !present.includes(act)) present.push(act);
    }
    const more = bar.querySelector('[data-act="more"]');
    let moreItems = null;
    if (more !== null) {
      const menuId = more.getAttribute('aria-controls');
      const menu = menuId === null ? null : document.getElementById(menuId);
      if (menu !== null) {
        moreItems = menu.querySelectorAll('[role="menuitem"], [data-act], button').length;
      }
    }
    const barState = stateOf(bar);
    toolbar = {
      present,
      domPresent,
      layout: root.dataset.layout ?? null,
      moreItems,
      // Hidden definition is the same as the rule engine's: visibility:hidden OR effective opacity 0 OR inert.
      hidden: barState.visibility === 'hidden' || barState.opacity === 0 || barState.inert,
      // Quiet reading marker: the bar stays in the DOM, it is withdrawn only with opacity + pointer-events.
      quiet: document.querySelector('[data-quiet="1"]') !== null,
    };
  }

  // ---- quiet reading (quiet-hidden): the EFFECTIVE hidden state (visibility/opacity/inert) of every control in the bar.
  // Even when the bar is hidden the controls are in the DOM; the rule decides with the hidden definition.
  let toolbarControls = null;
  if (bar !== null) {
    const toolbarEls = [...bar.querySelectorAll(INTERACTIVE)];
    if (toolbarEls.length > 200) truncated.push('toolbarControls');
    toolbarControls = toolbarEls.slice(0, 200).map((el) => ({
      selector: selectorOf(el),
      state: stateOf(el),
    }));
  }

  // ---- reading page and active reader background (page-theme)
  // In continuous scroll mode the canvas is inside `.bs-rd-continuous-page-host` (in single page mode `.bs-rd-page-host`); both modes are
  // measured (previously only single page was selected: in reading theme cells `page-theme` examined 0 pages and counted as unmeasured).
  // The canvas overflows in the scroll container (page 900 css px, container 400): the rule samples only the VISIBLE part of the container
  // (excluding the scrollbar, `visibleRectOf`), otherwise the lower corners would fall on the wood/toolbar outside the container.
  const pages = [
    ...document.querySelectorAll(
      '.bs-rd-page-host canvas, .bs-rd-continuous-page-host canvas, [data-reader-page]',
    ),
  ]
    .filter((el) => !hiddenOf(el) && areaOf(rectOf(el)) > 0)
    .map((el) => ({ el, selector: selectorOf(el), rect: visibleRectOf(el, rectOf(el)) }))
    .filter((page) => page.rect !== null)
    // Per-corner cover check: if a popup/panel/result list covers the corner (e.g. the Personalize panel or the search result
    // list covers the page corner in a narrow window), the sampled margin is the cover's pixel, not the page's; that corner is not sampled
    // (`covered`), and a false "margin-mismatch" is not produced. `elementFromPoint` does not see a pointer-events:none cover: the cover boxes
    // are scanned directly (bounding rectangle).
    .map(({ el, selector, rect }) => {
      const overlays = [
        ...document.querySelectorAll(
          '.bs-pop, .bs-panel, .bs-rd-results, .bs-rd-viewpop, .bs-rd-pagenote, [role="dialog"], [role="menu"], [role="listbox"]',
        ),
      ]
        .filter((node) => !hiddenOf(node) && !el.contains(node) && !node.contains(el))
        .map((node) => rectOf(node));
      const box = 24;
      const covered = (x, y) => {
        const cell = { x: x - box / 2, y: y - box / 2, w: box, h: box };
        return overlays.some((o) => intersect(cell, o) !== null);
      };
      const r = rect;
      return {
        selector,
        rect,
        full: rectOf(el),
        covered: {
          tl: covered(r.x + 8, r.y + 8),
          tr: covered(r.x + r.w - 8, r.y + 8),
          bl: covered(r.x + 8, r.y + r.h - 8),
          br: covered(r.x + r.w - 8, r.y + r.h - 8),
        },
      };
    });
  let readerBg = null;
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;left:-9999px;top:0;width:1px;height:1px;background:var(--bs-reader-bg)';
  document.body.appendChild(probe);
  const m = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(probe).backgroundColor);
  if (m !== null && !/rgba\([^)]*,\s*0\s*\)/.test(getComputedStyle(probe).backgroundColor)) {
    readerBg = { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }
  probe.remove();

  return {
    viewport: { w: vw, h: vh },
    dsf: window.devicePixelRatio,
    bsPx,
    layout: root.dataset.layout ?? null,
    interactive,
    occludables,
    arts,
    artColumns,
    sources,
    skippedSources,
    texts,
    cards,
    overflowBoxes,
    formControls,
    selectGroups,
    toolbar,
    toolbarControls,
    pages,
    readerBg,
    truncated: [...new Set(truncated)],
  };
}

/** Expression source for `page.evaluate(...)`. */
export function ruleInputExpression(opts = {}) {
  return `(${collectRuleInputs.toString()})(${JSON.stringify(opts)})`;
}

// ---------------------------------------------------------------- click probing (click-has-effect, inert-hint)

/**
 * Probe scope: only the toolbar and explicitly marked panels (`data-probe-scope`). Dialogs are NOT in scope:
 * a confirm/delete button could change the isolated library for later cells (see isDeniedProbeLabel).
 */
export const DEFAULT_PROBE_SCOPE = '[role="toolbar"], [data-probe-scope]';

/**
 * In-page snapshot (self-contained): clickable targets in scope, visible nodes (a multiset),
 * aria states, live regions (key -> text), focus, route, fullscreen/window size and root data-* attributes
 * (theme/layout). Read-only.
 * @param {{ scope: string; target?: number | null }} arg
 */
export function probePage(arg) {
  const TARGET =
    'button, a[href], [role="button"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"]';
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  const hiddenOf = (el) => {
    let opacity = 1;
    for (let n = el; n !== null; n = n.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(n).opacity);
      if (n.inert === true || n.hasAttribute('inert')) return true;
    }
    return getComputedStyle(el).visibility === 'hidden' || opacity === 0;
  };
  const selectorOf = (el) => {
    const cls =
      typeof el.className === 'string' && el.className.trim() !== ''
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : '';
    const act = el.getAttribute('data-act');
    return `${el.tagName.toLowerCase()}${cls}${act ? `[data-act=${act}]` : el.id ? `#${el.id}` : ''}`;
  };
  // Clipping ancestors (overflow-hiding boxes): clicking at the coordinates of a clipped target is clicking another element.
  const clippedOut = (el, cx, cy) => {
    for (
      let n = el.parentElement;
      n !== null && n !== document.body && n !== document.documentElement;
      n = n.parentElement
    ) {
      const s = getComputedStyle(n);
      const clipping = (v) => v === 'hidden' || v === 'clip' || v === 'auto' || v === 'scroll';
      if (clipping(s.overflowX) || clipping(s.overflowY)) {
        const r = n.getBoundingClientRect();
        const x0 = r.left + n.clientLeft;
        const y0 = r.top + n.clientTop;
        if (cx < x0 || cy < y0 || cx > x0 + n.clientWidth || cy > y0 + n.clientHeight) return true;
      }
    }
    return false;
  };
  const set = new Set();
  for (const root of document.querySelectorAll(arg.scope)) {
    if (root.matches(TARGET)) set.add(root);
    for (const el of root.querySelectorAll(TARGET)) {
      if (el.closest('[role="dialog"], [role="alertdialog"]') === null) set.add(el);
    }
  }
  const all = [...set];
  const list = all.slice(0, 60);
  const seen = new Map();
  const targets = list.map((el, index) => {
    const rect = rectOf(el);
    const base = selectorOf(el);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    return {
      index,
      selector: n > 1 ? `${base}~${n}` : base,
      rect,
      ariaLabel: el.getAttribute('aria-label') ?? '',
      title: el.getAttribute('title') ?? '',
      hasText: (el.innerText ?? '').trim() !== '',
      nativeDisabled: el.matches(':disabled'),
      // A control that leaves the view (every href/data-nav such as Back): the probe tries these LAST and does not try to
      // restore the state after the click; the navigation itself is the visible effect.
      nav: el.hasAttribute('href') || el.hasAttribute('data-nav'),
      href: el.hasAttribute('href') && typeof el.href === 'string' ? el.href : '',
      navTarget: el.getAttribute('data-nav') ?? '',
      visible:
        rect.w > 0 &&
        rect.h > 0 &&
        !hiddenOf(el) &&
        cx >= 0 &&
        cy >= 0 &&
        cx <= vw &&
        cy <= vh &&
        !clippedOut(el, cx, cy),
    };
  });
  const nodes = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (nodes.length >= 3000) break;
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD'].includes(el.tagName)) continue;
    const r = rectOf(el);
    if (r.w === 0 || r.h === 0 || hiddenOf(el)) continue;
    let own = '';
    for (const child of el.childNodes) if (child.nodeType === 3) own += child.nodeValue;
    // Is it a live-region member? A timed hint (role=status) is not a separate effect, it is the hint itself.
    const live =
      el.closest(
        '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]',
      ) !== null;
    nodes.push({
      key: `${selectorOf(el)}@${Math.round(r.x / 4)},${Math.round(r.y / 4)}`,
      text: own.trim().slice(0, 60),
      rect: r,
      live,
    });
  }
  const aria = {};
  document
    .querySelectorAll(
      '[aria-pressed],[aria-expanded],[aria-checked],[aria-current],[aria-selected]',
    )
    .forEach((el, i) => {
      aria[`${selectorOf(el)}#${i}`] = [
        'aria-pressed',
        'aria-expanded',
        'aria-checked',
        'aria-current',
        'aria-selected',
      ]
        .map((name) => `${name}=${el.getAttribute(name)}`)
        .join(';');
    });
  const live = {};
  document
    .querySelectorAll(
      '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]',
    )
    .forEach((el, i) => {
      live[`${selectorOf(el)}#${i}`] = (el.textContent ?? '').trim();
    });
  const active = document.activeElement;
  return {
    url: location.href,
    viewport: { w: vw, h: vh },
    targets,
    targetsTotal: all.length,
    nodes,
    aria,
    live,
    active: active === null ? '' : selectorOf(active),
    activeIsTarget: arg.target !== undefined && arg.target !== null && active === list[arg.target],
    full: `${document.fullscreenElement !== null}:${window.innerWidth}x${window.innerHeight}`,
    // Theme/layout/reading theme: root and body data-* attributes (the restore compares these too).
    rootData: JSON.stringify([
      Object.entries(document.documentElement.dataset),
      Object.entries(document.body.dataset),
    ]),
  };
}

/** Releases focus (so the focus ring of the previous click does not enter the next measurement's pixel diff). Self-contained. */
export function blurActive() {
  const active = document.activeElement;
  if (active !== null && typeof active.blur === 'function') active.blur();
}

/**
 * Has the quiet reading bar been withdrawn (root `data-quiet="1"`)? Before probing, `probeClickEffects` wakes the bar with a real mouse
 * move and waits briefly with this probe until `data-quiet` is gone. If there is no product hook (plain page,
 * fake page) it returns `false`; no wake wait is done. Self-contained.
 */
export function quietRootPresent() {
  return document.querySelector('[data-quiet="1"]') !== null;
}

const defaultNap = (ms) => new Promise((done) => setTimeout(done, ms));

/** Multiset difference: key -> count; (noisy) keys in the `ignore` set are not counted. */
function nodeDiff(beforeNodes, afterNodes, ignore) {
  const count = (nodes) => {
    const m = new Map();
    for (const n of nodes) if (!ignore.has(n.key)) m.set(n.key, (m.get(n.key) ?? 0) + 1);
    return m;
  };
  const a = count(beforeNodes);
  const b = count(afterNodes);
  const added = [];
  const removed = [];
  for (const [key, n] of b) if (n > (a.get(key) ?? 0)) added.push(key);
  for (const [key, n] of a) if (n > (b.get(key) ?? 0)) removed.push(key);
  return { added, removed };
}

const rectGap = (a, b) => {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
  return Math.hypot(dx, dy);
};
/** Keys that differ between key -> value maps (excluding the `ignore` noise set). */
const mapDiff = (a, b, ignore) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => !ignore.has(k) && a[k] !== b[k]);
};

/**
 * Probes every interactive control in scope with a REAL mouse click. Each measurement starts from the same neutral state (focus
 * released, cursor in the corner); then the cursor is moved over the control (hover) and after a wait a SNAPSHOT is taken: the hover
 * hint is already present in this baseline, so it does not count as the click's "effect". The click's effect is measured against this
 * baseline: visible DOM (added/removed nodes), aria state, focus (moved away from itself), route, live region, fullscreen/window
 * size, theme/layout (root data-*) and view pixel difference (excluding its own region); it stops at the first effect within <= 500 ms.
 * In the idle observation, DOM nodes/aria/live region keys that change by themselves are noise and are ignored.
 * Controls that leave the view (`href`/`data-nav`; e.g. Back) are probed LAST and the navigation is their visible effect: since the probing ends
 * after the last control, there is no need to restore the state. For other controls the state is restored after the effect
 * (route -> goBack; otherwise Esc, wait, second click; a few clicks for the theme cycle). A timed LIVE REGION
 * hint (e.g. the 3 s role=status hint of Highlight without a selection) is the click's effect, not a separate effect; before restoring,
 * the hint window (`hintWaitMs`) is waited out and the click is NOT REPEATED (a repeated click resets the counter, the state does not
 * come back). If the restore fails the run is cut (`aborted`): this is not a PRODUCT finding but a MEASUREMENT gap (the rule
 * becomes unmeasured with `error:restore`). Native `disabled` controls and controls that look destructive (isDeniedProbeLabel)
 * are not clicked. If there are more targets than `maxTargets`, it is `truncated`; `examined` counts only controls actually probed.
 * @param {{ page: object; shot: () => Promise<Buffer>; pixelRatio: (a: Buffer, b: Buffer, exclude?: { x: number; y: number; w: number; h: number }[]) => Promise<number>; scope?: string; waitMs?: number; pollMs?: number; hoverMs?: number; idleMs?: number; hintWaitMs?: number; nap?: (ms: number) => Promise<void>; noiseRatio?: number; maxTargets?: number }} o
 * @returns {Promise<{ probes: object[]; aborted: string | null; truncated: boolean }>}
 */
export async function probeClickEffects(o) {
  const { page, shot, pixelRatio } = o;
  const scope = o.scope ?? DEFAULT_PROBE_SCOPE;
  const waitMs = o.waitMs ?? 500;
  const pollMs = o.pollMs ?? 60;
  const hoverMs = o.hoverMs ?? 450;
  const idleMs = o.idleMs ?? 1100;
  // Timed hint window: the product keeps the hint for 3 s; if the restore is tried BEFORE this period it becomes aborted.
  const hintWaitMs = o.hintWaitMs ?? 3200;
  const nap = o.nap ?? defaultNap;
  const snap = (target) => page.evaluate(probePage, { scope, target });
  // Quiet bar wake-up: if there is no pointer activity for 2.5 s the bar becomes `data-quiet` + opacity 0 +
  // pointer-events:none. If the snapshot is taken without waking it, targets count as "invisible" and the probe writes all of them as
  // `skipped: hidden` (inert-hint examined 0). Imitate the product's own behaviour: a real mouse move
  // (>= 4 px) wakes the bar; wait until `data-quiet` is gone and the opacity transition (--bs-motion-base = 160 ms) finishes.
  // If there is no product hook (plain/fake page) the probe returns `false` and no wait is done.
  const WAKE_PX = 8;
  const WAKE_POLL_MS = 40;
  const WAKE_WAIT_MS = 800;
  const WAKE_SETTLE_MS = 180;
  const quietState = async () => {
    try {
      return await page.evaluate(quietRootPresent);
    } catch {
      return null; // the probe is not supported (fake page): no wake wait is needed
    }
  };
  const waitAwake = async () => {
    if ((await quietState()) !== true) return true;
    for (let waited = 0; waited <= WAKE_WAIT_MS; waited += WAKE_POLL_MS) {
      await nap(WAKE_POLL_MS);
      if ((await quietState()) !== true) break;
    }
    if ((await quietState()) === true) return false;
    await nap(WAKE_SETTLE_MS);
    return true;
  };
  const wakePointer = async (viewport) => {
    const w = Math.max(1, Math.round(viewport?.w ?? 0));
    const h = Math.max(1, Math.round(viewport?.h ?? 0));
    const x = Math.max(1, w - 3);
    const y = Math.max(1, h - 3);
    // Three moves: the first may not produce an event if the cursor is already in the corner; the second/third produce a real pointermove of >= 4 px.
    await page.mouse.move(x, y);
    await page.mouse.move(Math.max(1, x - WAKE_PX), y);
    await page.mouse.move(x, y);
    return waitAwake();
  };
  // The first snapshot writes the target list and visibility BEFORE waking; it is refreshed after waking.
  const firstRead = await snap(null);
  await wakePointer(firstRead.viewport);
  const first = await snap(null);
  // Idle observation: nodes/aria/live keys that change independently of the click are noise.
  const idle1 = await (async () => {
    await nap(idleMs / 2);
    return snap(null);
  })();
  const idle2 = await (async () => {
    await nap(idleMs / 2);
    return snap(null);
  })();
  const noise = new Set();
  const ariaNoise = new Set();
  const liveNoise = new Set();
  for (const [a, b] of [
    [first, idle1],
    [idle1, idle2],
  ]) {
    const d = nodeDiff(a.nodes, b.nodes, new Set());
    for (const key of [...d.added, ...d.removed]) noise.add(key);
    for (const key of mapDiff(a.aria, b.aria, new Set())) ariaNoise.add(key);
    for (const key of mapDiff(a.live, b.live, new Set())) liveNoise.add(key);
  }
  let noiseRatio = o.noiseRatio;
  if (noiseRatio === undefined) {
    const a = await shot();
    await nap(pollMs);
    noiseRatio = await pixelRatio(a, await shot());
  }
  const probes = [];
  let aborted = null;
  const maxTargets = o.maxTargets ?? 40;
  const truncated = first.targets.length > maxTargets || first.targetsTotal > first.targets.length;
  // Probe order: non-navigating controls first (DOM order), those that leave the view (`href`/`data-nav`) LAST. That way
  // the probe already ends when a control like Back is clicked; an attempt to restore the state does not produce a false finding.
  const rankOf = (i) => (first.targets[i].nav === true ? 1 : 0);
  const ordered = first.targets.map((_, i) => i);
  ordered.sort((a, b) => rankOf(a) - rankOf(b) || a - b);
  const plan = ordered.slice(0, Math.min(ordered.length, maxTargets));
  // Did the navigation target really reach that screen? If the href is known, path + parameters + (if any) hash are compared;
  // if there is only data-nav, that name is looked for in the URL; if neither exists, navigation is judged only by the route change.
  const reachedDestination = (target, beforeUrl, afterUrl) => {
    const dest = typeof target.href === 'string' ? target.href : '';
    if (dest !== '') {
      try {
        const want = new URL(dest, beforeUrl);
        const got = new URL(afterUrl);
        if (want.origin !== got.origin || want.pathname !== got.pathname) return false;
        for (const [key, value] of want.searchParams) {
          if (got.searchParams.get(key) !== value) return false;
        }
        if (want.hash !== '' && got.hash !== want.hash) return false;
        return true;
      } catch {
        return null;
      }
    }
    const name = typeof target.navTarget === 'string' ? target.navTarget.trim() : '';
    if (name !== '') return afterUrl.includes(name);
    return null;
  };
  // Root/body dataset comparison: "off" values ('', '0', 'false', '[]', '{}') are ignored. When a control
  // turns off the flag it turned on, it leaves '0' or an empty list (e.g. the search box `data-bs-search-open` +
  // `data-bs-search-terms="[]"`); this is not a visible state change, otherwise a closed flag would make the state
  // look "not restored" and the probe would be wrongly cut.
  const OFF_DATASET_VALUE = new Set(['', '0', 'false', '[]', '{}']);
  const datasetOf = (text) => {
    try {
      const [rootEntries, bodyEntries] = JSON.parse(text);
      const map = new Map();
      for (const [scope, entries] of [
        ['root', rootEntries],
        ['body', bodyEntries],
      ]) {
        for (const [key, value] of entries) {
          if (OFF_DATASET_VALUE.has(String(value))) continue;
          map.set(`${scope}.${key}`, String(value));
        }
      }
      return map;
    } catch {
      return null;
    }
  };
  const sameRootData = (a, b) => {
    if (a === b) return true;
    const ma = datasetOf(a);
    const mb = datasetOf(b);
    if (ma === null || mb === null || ma.size !== mb.size) return false;
    for (const [key, value] of ma) if (mb.get(key) !== value) return false;
    return true;
  };
  const unchanged = (before, now) => {
    if (now.url !== before.url) return false;
    if (now.full !== before.full || !sameRootData(before.rootData, now.rootData)) return false;
    if (mapDiff(before.aria, now.aria, ariaNoise).length > 0) return false;
    const d = nodeDiff(before.nodes, now.nodes, noise);
    // The hint bubble (`div.bs-tooltip`) is hover chrome, not state: a bubble the previous probe's cursor left behind may remain in the
    // "before" image and disappear in this probe's restore; this is not "could not be restored" (a case that gave `error:restore` for click-has-effect in
    // 74 `reader-no-selection` cells). As the click's effect the bubble is measured separately with `hintShown`.
    const stateful = (key) => !/^div\.bs-tooltip@/.test(key);
    return d.added.filter(stateful).length === 0 && d.removed.filter(stateful).length === 0;
  };
  for (const index of plan) {
    // Each measurement starts from the same neutral state: focus released, cursor moved to the corner.
    await page.evaluate(blurActive);
    const neutral = { x: Math.max(0, first.viewport.w - 2), y: Math.max(0, first.viewport.h - 2) };
    await page.mouse.move(neutral.x, neutral.y);
    // Moving to the neutral corner wakes the bar; still, if the snapshot is taken before the transition ends, the target looks "hidden".
    await wakePointer(first.viewport);
    const pre = await snap(index);
    const t = pre.targets[index];
    if (t === undefined || t.selector !== first.targets[index].selector) {
      aborted = `the target list changed before probing ${first.targets[index].selector}`;
      break;
    }
    const base = { selector: t.selector, ariaLabel: t.ariaLabel, title: t.title };
    if (t.nativeDisabled) {
      probes.push({ ...base, nativeDisabled: true });
      continue;
    }
    if (isDeniedProbeLabel(`${t.ariaLabel} ${t.title} ${t.selector}`)) {
      probes.push({ ...base, skipped: 'denied' });
      continue;
    }
    if (!t.visible) {
      probes.push({ ...base, skipped: 'hidden' });
      continue;
    }
    const cx = t.rect.x + t.rect.w / 2;
    const cy = t.rect.y + t.rect.h / 2;
    // Hover baseline: the cursor is over the control, the hint may have appeared; the click effect is measured from THIS state.
    await page.mouse.move(cx, cy);
    await nap(hoverMs);
    // The hover move wakes too; the baseline must be taken AFTER the bar transition ends (so it does not leak into the pixel diff).
    await waitAwake();
    const before = await snap(index);
    const beforeShot = await shot();
    await page.mouse.click(cx, cy);
    let after = before;
    let diff = { added: [], removed: [] };
    let effect = null;
    for (let waited = 0; waited <= waitMs; waited += pollMs) {
      await nap(pollMs);
      after = await snap(index);
      diff = nodeDiff(before.nodes, after.nodes, noise);
      effect = {
        domChanged: diff.added.length > 0 || diff.removed.length > 0,
        ariaChanged: mapDiff(before.aria, after.aria, ariaNoise).length > 0,
        focusMoved: after.active !== before.active && !after.activeIsTarget,
        navigated: after.url !== before.url,
        liveChanged: mapDiff(before.live, after.live, liveNoise).length > 0,
        fullscreenChanged: after.full !== before.full,
        themeChanged: after.rootData !== before.rootData,
      };
      if (Object.values(effect).some(Boolean)) break;
    }
    // Navigation control: the visible effect = the app switching to the target screen (route). `navReached` records whether the target
    // held (null if there is no href/data-nav); the effect decision is still made through `navigated`.
    const nav = t.nav === true;
    const navReached = nav ? reachedDestination(t, before.url, after.url) : null;
    let pixelDiff = 0;
    if (!Object.values(effect).some(Boolean)) {
      // The clicked control's own region (focus ring, hover/pressed look) does not count as an effect: the box expanded by 8 css px is excluded.
      const own = { x: t.rect.x - 8, y: t.rect.y - 8, w: t.rect.w + 16, h: t.rect.h + 16 };
      const ratio = await pixelRatio(beforeShot, await shot(), [
        own,
        { x: neutral.x - 16, y: neutral.y - 16, w: 32, h: 32 },
      ]);
      pixelDiff = Math.max(0, ratio - noiseRatio);
    }
    // Hint: a visible element ADDED by the click (not present in the hover baseline), with text, within <= 80 css px of the button.
    const addedKeys = new Set(diff.added);
    const near = after.nodes.filter(
      (n) => addedKeys.has(n.key) && n.text !== '' && rectGap(n.rect, t.rect) <= 80,
    );
    const nearKeys = new Set(near.map((n) => n.key));
    const addedBeyondHint = diff.added.filter((key) => !nearKeys.has(key)).length;
    // A hint added as a live-region member (e.g. role=status): the live-region change IS the hint, not a separate effect.
    const liveHintShown = near.some((n) => n.live === true) && effect.liveChanged;
    const nonDom =
      effect.ariaChanged ||
      effect.focusMoved ||
      effect.navigated ||
      (!liveHintShown && effect.liveChanged) ||
      effect.fullscreenChanged ||
      effect.themeChanged ||
      pixelDiff > 0.002;
    const probe = {
      ...base,
      ...effect,
      ...(nav ? { nav: true, navReached } : {}),
      pixelDiff,
      hintShown: near.length > 0,
      // Timed live hint: its window is waited out before restoring and the click is not repeated.
      liveHint: liveHintShown,
      hintText: near.map((n) => n.text).join(' '),
      // Is there any effect other than the hint? (a working control's hint is not an "unresponsive hint")
      otherEffect: nonDom || diff.removed.length > 0 || addedBeyondHint > 0,
    };
    probes.push(probe);
    // Restore the state: route -> goBack; otherwise Esc, a short wait, a second click (and more for the theme cycle).
    const restored = async () => unchanged(before, await snap(index));
    const waitRestored = async () => {
      for (let i = 0; i < 12; i += 1) {
        if (await restored()) return true;
        await nap(pollMs * 2);
      }
      return false;
    };
    const last = index === plan[plan.length - 1];
    // Navigation controls are left to the end: if clicking left the view, restoring the state is NOT NEEDED (the probe ends).
    // If there are several navigation controls before the last, the transition in between is undone with goBack; if it cannot be, the remaining controls
    // are unmeasured (`aborted` -> `error:restore` below), not a finding.
    if (nav && probe.navigated) {
      if (!last) {
        await page.goBack();
        if (!(await waitRestored())) {
          aborted = `could not restore the state (route, aria, nodes, fullscreen, theme) after clicking ${t.selector}; the remaining controls were not probed`;
          break;
        }
      }
      continue;
    }
    // A timed live hint (>= 3 s) closes by itself: restore attempts made BEFORE the window
    // fail; repeating the click resets the hint counter and never brings the state back. Wait first.
    if (liveHintShown) await nap(hintWaitMs);
    let ok = await restored();
    if (!ok && probe.navigated) {
      await page.goBack();
      ok = await waitRestored();
    }
    if (!ok) {
      await page.keyboard.press('Escape');
      ok = await waitRestored();
    }
    if (!ok && !liveHintShown) {
      for (let again = 0; !ok && again < 6; again += 1) {
        const cur = await snap(index).catch(() => null);
        const ct = cur?.targets?.[index];
        const rx =
          ct !== undefined && ct.visible && ct.selector === t.selector
            ? ct.rect.x + ct.rect.w / 2
            : cx;
        const ry =
          ct !== undefined && ct.visible && ct.selector === t.selector
            ? ct.rect.y + ct.rect.h / 2
            : cy;
        await page.mouse.click(rx, ry);
        ok = await waitRestored();
      }
    } else if (!ok) {
      // The hint window may have been extended on the product side: wait one more window; do NOT repeat the click.
      await nap(hintWaitMs);
      ok = await waitRestored();
    }
    if (!ok) {
      aborted = `could not restore the state (route, aria, nodes, fullscreen, theme) after clicking ${t.selector}; the remaining controls were not probed`;
      break;
    }
  }
  return { probes, aborted, truncated };
}
