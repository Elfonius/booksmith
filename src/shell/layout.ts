import { useEffect, useState, type RefObject } from 'react';

/**
 * Layout tiers and art-pixel measurement.
 *
 * Product twin of the prototype `fit()`: window width/height is split into tiers
 * in **art pixels**:
 *   width: full >=700 · mid >=580 · compact
 *   height: tall >=400 · mid >=330 · short
 * So the layout flips at the same art-pixel thresholds whatever the screen
 * scale; at 125% components grow but the tier does not jump.
 *
 * `--bs-scrollbar-w` is chosen as a whole-number multiple of art pixels: since Chromium
 * rounds the scrollbar width to a whole CSS pixel, the multiple closest to 6 art
 * pixels that is a whole pixel wins (same method as the prototype).
 */

export type LayoutTier = 'full' | 'mid' | 'compact';
export type HeightTier = 'tall' | 'mid' | 'short';

/** Width tier (art pixels). */
export function layoutFor(artWidth: number): LayoutTier {
  if (artWidth >= 700) return 'full';
  if (artWidth >= 580) return 'mid';
  return 'compact';
}

/** Height tier (art pixels). */
export function heightFor(artHeight: number): HeightTier {
  if (artHeight >= 400) return 'tall';
  if (artHeight >= 330) return 'mid';
  return 'short';
}

/**
 * Scrollbar width: of 4-8 art pixels, the multiple closest to 6 that
 * lands on a whole CSS pixel (prototype `fit()`).
 */
export function scrollbarWidth(px: number): number {
  let best = 6;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let k = 4; k <= 8; k += 1) {
    const width = k * px;
    const distance = Math.abs(width - Math.round(width)) + Math.abs(k - 6) * 0.01;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = k;
    }
  }
  return best * px;
}

/** Art pixel read from the document (`initTheme` writes it); 2 if missing. */
export function artPx(): number {
  if (typeof window === 'undefined') return 2;
  const value = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--bs-px'),
  );
  return Number.isFinite(value) && value > 0 ? value : 2;
}

/** Writes the tiers and scrollbar; updates when the window is resized. */
export function applyLayoutTiers(): void {
  const root = document.documentElement;
  const px = artPx();
  const width = window.innerWidth;
  const height = window.innerHeight;
  const artWidth = width / px;
  const artHeight = height / px;
  root.dataset.layout = layoutFor(artWidth);
  root.dataset.height = heightFor(artHeight);
  root.style.setProperty('--bs-scrollbar-w', `${scrollbarWidth(px)}px`);
  // The grid lands on whole art pixels (prototype: .ns-app size).
  root.style.setProperty('--bs-app-w', `${Math.floor(artWidth) * px}px`);
  root.style.setProperty('--bs-app-h', `${Math.floor(artHeight) * px}px`);
}

/* ---------------------------------------------------------------- lamp rail */

export interface DecorFitInput {
  /** Measured height of the sidebar (clientHeight; padding INCLUDED; 0 if unmeasured). */
  readonly sidebarH: number;
  /** Sum of the sidebar's vertical padding (`paddingTop + paddingBottom`). */
  readonly paddingH: number;
  /** ACTUAL content height of the menu list (`navlist.scrollHeight`). */
  readonly navContentH: number;
  /** Vertical cost of the decoration: its height + bottom gap. */
  readonly decorH: number;
  /** Fixed chrome apart from the decoration: sign, divider, Personalize, margins. */
  readonly gaps: number;
}

/**
 * "List first, decoration after": the lamp is visible only if the measured content + lamp + fixed
 * chrome fit the sidebar. The input has no ITEM COUNT: the decision
 * is made from `navContentH` (the real `scrollHeight`); 8 clones take the same path.
 *
 * The decision is made against the CONTENT BOX: since `clientHeight` includes vertical
 * padding, `paddingH` is subtracted (`shell.css` `.bs-frame`/`.bs-side`: Smithy 7+7,
 * Sade 6+4 art pixels). Otherwise free space is over-counted, the lamp opens
 * and Personalize slides into the lower frame padding. With no measurement (0) it returns `false`
 * so as not to wrongly say "fits".
 */
export function decorFits({
  sidebarH,
  paddingH,
  navContentH,
  decorH,
  gaps,
}: DecorFitInput): boolean {
  if (!(sidebarH > 0) || !(decorH > 0)) return false;
  const contentH = sidebarH - paddingH;
  if (!(contentH > 0)) return false;
  return navContentH + decorH + gaps <= contentH;
}

/**
 * Art-pixel height of the decoration: drawn only in the tall/mid tier
 * (`shell.css .bs-decor`; hidden in compact and short).
 */
export function decorArtHeight(height: HeightTier, layout: LayoutTier): number {
  if (layout === 'compact' || height === 'short') return 0;
  return height === 'tall' ? 64 : 50;
}

/**
 * Height of the single lantern (lamp), in art pixels: when the rail does not fit, only the lantern and its round glow are
 * drawn under the sidebar (`shell.css .bs-side[data-decor='lamp'] .bs-decor`). There is no room in a short window; in every
 * layout including compact, MEASUREMENT decides: both rail and lantern come after the list, only if they fit.
 */
export function lampArtHeight(height: HeightTier): number {
  return height === 'short' ? 0 : 32;
}

/**
 * Art-pixel height of the hanging sign (Smithy): in a narrow (compact) or short window the small sign is
 * 46, otherwise the wide sign is 68 (`shell.css` `.bs-sign`). In Sade the sign is inline text: 0 (no decision).
 */
export function signArtHeight(height: HeightTier, layout: LayoutTier, smithy: boolean): number {
  if (!smithy) return 0;
  return layout === 'compact' || height === 'short' ? 46 : 68;
}

/**
 * Does the sign fit ("decoration/sign fades first")? The list comes first: the sign is drawn only if list + sign + fixed chrome
 * fit the sidebar's content box; if not it is hidden and the list is fully visible without falling into a scrollbar.
 * `gaps` is the fixed chrome EXCLUDING the sign. The decision is independent of whether the sign is hidden/visible (no flicker).
 */
export function signFits(input: Omit<DecorFitInput, 'decorH'> & { signH: number }): boolean {
  if (!(input.signH > 0)) return true;
  return decorFits({ ...input, decorH: input.signH });
}

/** Sidebar decoration decision: `on` = full rail, `lamp` = single lantern, `off` = no decoration (list first). */
export type DecorState = 'on' | 'lamp' | 'off';

/** Rail first, a single lantern if it does not fit, no decoration if that does not fit either. Both are tested with the same `decorFits` measure. */
export function decorStateFor(
  base: Omit<DecorFitInput, 'decorH'>,
  railH: number,
  lampH: number,
): DecorState {
  if (railH > 0 && decorFits({ ...base, decorH: railH })) return 'on';
  if (lampH > 0 && decorFits({ ...base, decorH: lampH })) return 'lamp';
  return 'off';
}

interface MeasuredDecorFit {
  sidebarH: number;
  paddingH: number;
  navContentH: number;
  gaps: number;
}

/** Converts a CSS length to a number; `auto`/empty -> 0 (flexible space is left to the available area). */
function cssPx(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Vertical cost of a box that takes space in the flow (height + outer margins); `display: none` -> 0. */
function boxHeight(el: HTMLElement): number {
  const style = getComputedStyle(el);
  if (style.display === 'none') return 0;
  const rect = el.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  return rect.height + cssPx(style.marginTop) + cssPx(style.marginBottom);
}

/** Measures the sidebar and list; sums the fixed chrome (apart from decoration and list) from the real boxes. */
function measureDecorFit(sidebar: HTMLElement, nav: HTMLElement): MeasuredDecorFit {
  const sidebarH =
    sidebar.clientHeight > 0 ? sidebar.clientHeight : sidebar.getBoundingClientRect().height;
  // clientHeight/rect include padding; the decision is made against the content box.
  const sidebarStyle = getComputedStyle(sidebar);
  const paddingH = cssPx(sidebarStyle.paddingTop) + cssPx(sidebarStyle.paddingBottom);
  const navContentH = nav.scrollHeight > 0 ? nav.scrollHeight : nav.getBoundingClientRect().height;
  let gaps = 0;
  for (const child of Array.from(sidebar.children)) {
    if (child === nav || child.classList.contains('bs-decor')) continue;
    if (!(child instanceof HTMLElement)) continue;
    // Only absolutely/fixed positioned children take no space in the flow; `relative` (the sign) does.
    const position = getComputedStyle(child).position;
    if (position === 'absolute' || position === 'fixed') continue;
    const rect = child.getBoundingClientRect();
    if (rect.height <= 0) continue;
    const style = getComputedStyle(child);
    gaps += rect.height + cssPx(style.marginTop) + cssPx(style.marginBottom);
  }
  const navStyle = getComputedStyle(nav);
  gaps += cssPx(navStyle.marginTop) + cssPx(navStyle.marginBottom);
  const decor = sidebar.querySelector('.bs-decor');
  if (decor !== null) gaps += cssPx(getComputedStyle(decor).marginBottom);
  return { sidebarH, paddingH, navContentH, gaps };
}

/**
 * Lamp rail visibility: watches the sidebar and list with `ResizeObserver`,
 * writes `sidebar[data-decor="on|off"]` on every measurement. `decorHeightPx`
 * comes from the tier (fixed design height); the two CHANGING values are measured:
 * the sidebar height and the list's real content. Item count does not enter the decision.
 */
export function useDecorFit(
  sidebarRef: RefObject<HTMLElement | null>,
  navRef: RefObject<HTMLElement | null>,
  decorHeightPx: number,
  lampHeightPx = 0,
  signHeightPx = 0,
): void {
  useEffect(() => {
    const sidebar = sidebarRef.current;
    const nav = navRef.current;
    if (sidebar === null || nav === null) return;
    const decide = (): void => {
      const measured = measureDecorFit(sidebar, nav);
      const { sidebarH, paddingH, navContentH } = measured;
      // Sign: while visible its box is inside `gaps`; for the decision the sign-less chrome and the sign height are kept separate.
      let gaps = measured.gaps;
      if (signHeightPx > 0) {
        const sign = sidebar.querySelector('.bs-sign');
        const signBox = sign instanceof HTMLElement ? boxHeight(sign) : 0;
        const bare = gaps - signBox;
        const fits = signFits({ sidebarH, paddingH, navContentH, gaps: bare, signH: signHeightPx });
        sidebar.dataset.sign = fits ? 'on' : 'off';
        gaps = fits ? bare + signBox : bare;
      }
      sidebar.dataset.decor = decorStateFor(
        { sidebarH, paddingH, navContentH, gaps },
        decorHeightPx,
        lampHeightPx,
      );
    };
    decide();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', decide);
      return () => window.removeEventListener('resize', decide);
    }
    const observer = new ResizeObserver(decide);
    observer.observe(sidebar);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [sidebarRef, navRef, decorHeightPx, lampHeightPx, signHeightPx]);
}

/** Pulls the tiers into React state; updates when the window is resized. */
export function useLayoutTier(): { layout: LayoutTier; height: HeightTier } {
  const read = (): { layout: LayoutTier; height: HeightTier } => {
    const px = artPx();
    return {
      layout: layoutFor(window.innerWidth / px),
      height: heightFor(window.innerHeight / px),
    };
  };
  const [tier, setTier] = useState(read);
  useEffect(() => {
    const update = (): void => setTier(read());
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return tier;
}

/* ---------------------------------------------------------------- empty library invitation card */

export interface InviteFitInput {
  /** Height the card could fit in the visible area (CSS px). */
  readonly availableH: number;
  /** Card content OTHER than the scene strip (title, text, buttons). */
  readonly contentH: number;
  /** Full height of the scene strip (CSS px). */
  readonly artH: number;
}

/**
 * Does the empty-library invitation card fit in the visible area together with the scene strip?
 * The card counterpart of the `decorFits` pattern: the decoration (strip) is sacrificed first, the text
 * and the "Add book" button always stay. With no measurement (0) the strip is not hidden:
 * no wrong "did not fit" decision in jsdom/unmeasurable environments.
 */
export function inviteArtFits({ availableH, contentH, artH }: InviteFitInput): boolean {
  if (!(availableH > 0) || !(artH > 0)) return true;
  return decorFits({
    sidebarH: availableH,
    paddingH: 0,
    navContentH: contentH,
    decorH: artH,
    gaps: 0,
  });
}

/** CSS height of the strip from the `data-art-size="150x60"` declaration; the measured height if missing. */
function declaredArtHeight(art: HTMLElement): number {
  const match = /^\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*$/i.exec(
    art.getAttribute('data-art-size') ?? '',
  );
  if (match === null) return art.offsetHeight;
  const height = Number(match[2]);
  return Number.isFinite(height) && height > 0 ? height * artPx() : art.offsetHeight;
}

/**
 * Watches the invitation card's fit in the visible area with `ResizeObserver` and
 * writes `card[data-fit="full|compact"]`. `compact` only hides the scene
 * strip; the card has no scrollbar of its own. If measurement fails the decision
 * stays `full` (the CSS default).
 */
export function useInviteFit(
  containerRef: RefObject<HTMLElement | null>,
  cardRef: RefObject<HTMLElement | null>,
  artRef: RefObject<HTMLElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    const container = containerRef.current;
    const card = cardRef.current;
    const art = artRef.current;
    if (!active || container === null || card === null || art === null) return;
    const decide = (): void => {
      const containerRect = container.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const availableH = containerRect.bottom - cardRect.top;
      const artH = declaredArtHeight(art);
      const contentH = Math.max(0, card.scrollHeight - art.offsetHeight);
      card.dataset.fit = inviteArtFits({ availableH, contentH, artH }) ? 'full' : 'compact';
    };
    decide();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', decide);
      return () => window.removeEventListener('resize', decide);
    }
    const observer = new ResizeObserver(decide);
    observer.observe(container);
    observer.observe(card);
    return () => observer.disconnect();
  }, [active, artRef, cardRef, containerRef]);
}
