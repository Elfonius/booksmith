/**
 * Winter-night blacksmith house: the library aside scene.
 *
 * Layers (all decorative, `aria-hidden`; the scene itself becomes `role="img"` in an empty library):
 *  1. base scene (static PNG, separate night/day; this component is never drawn in the Minimal theme),
 *  2. forge and lantern flicker: "diff" strips sitting on the base (CSS `steps(6)`, same pattern as `sprites.css`),
 *  3. sleeping cat + cushion and mug steam: 8 frames from Codex contact strips (`steps(8)`),
 *  4. snow in the window: canvas 2D, at art-pixel resolution, 12 frames/s.
 *
 * Motion rules: while `document.hidden`, `prefers-reduced-motion`, `data-animations="off"` or the scene is hidden
 * (off-screen / `display: none`), the snow timer STOPS and a single still snow frame remains; the strips return via CSS
 * to the first frame (the base). No GIF/video; no network.
 *
 * Scale: one source pixel of the scene is one integer device pixel (`--bs-ws-u` = k / dpr CSS px). The sidebar
 * column is 196 art pixels; k = the largest integer multiple. So there is no pixel irregularity even at 125%/150%.
 */

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';

import '../styles/ambient.css';
import {
  CAT_CYCLE_MS,
  FIRE_CYCLE_MS,
  LANTERN_CYCLE_MS,
  SCENE_H,
  SCENE_W,
  SNOW_FRAME_MS,
  STEAM_CYCLE_MS,
  WINDOW_RECT,
  createSnow,
  drawSnow,
  stepSnow,
} from './winterGeometry';

/** Width of the right column, in art pixels (`shell.css` `.bs-aside` / `grid-template-columns`). */
const ASIDE_ART_W = 196;
/** The snow color is re-read every this many frames (theme change). */
const COLOR_REFRESH_FRAMES = 24;

/** dpr -> scene unit (CSS px / source pixel) and integer multiple k. */
export function sceneUnit(dpr: number): { k: number; unit: number } {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const device = Math.max(1, Math.round(2 * ratio));
  const k = Math.max(1, Math.floor((ASIDE_ART_W * device) / SCENE_W));
  return { k, unit: k / ratio };
}

/**
 * Workshop screen: the scene fits the given width (CSS px) at an INTEGER multiple scale and is not cropped horizontally.
 * One source pixel of the scene is one integer device pixel (`unit` = k / dpr CSS px). If `maxHeight` is given
 * the scene shrinks until it does not exceed that height (CSS px); the smallest scale is k = 1 (if that is not enough the scene stays small, not cropped).
 */
export function sceneUnitForSize(
  width: number,
  dpr: number,
  maxHeight?: number,
): { k: number; unit: number } {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const byWidth = Math.floor((Math.max(width, 0) * ratio) / SCENE_W);
  const byHeight =
    maxHeight === undefined ? Number.POSITIVE_INFINITY : Math.floor((maxHeight * ratio) / SCENE_H);
  const k = Math.max(1, Math.min(byWidth, byHeight));
  return { k, unit: k / ratio };
}

/** Tracks `devicePixelRatio` (updates when the window moves to another screen or the scale changes). */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() =>
    typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    let media: MediaQueryList | null = null;
    const watch = (): void => {
      media?.removeEventListener('change', onChange);
      media = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      media.addEventListener('change', onChange);
    };
    const onChange = (): void => {
      setDpr(window.devicePixelRatio || 1);
      watch();
    };
    watch();
    return () => media?.removeEventListener('change', onChange);
  }, []);
  return dpr;
}

/** jsdom cannot draw on canvas (getContext "not implemented" noise); only drawing is skipped there. */
function canDraw2d(): boolean {
  return typeof navigator === 'undefined' || !/jsdom/i.test(navigator.userAgent);
}

/** Whether motion should run: animations on, no reduced motion, tab visible, scene on screen. */
function useMotion(rootRef: RefObject<HTMLElement | null>): boolean {
  const [running, setRunning] = useState(false);
  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    let onScreen = true;
    const reduce =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const decide = (): void => {
      const animations = document.documentElement.dataset.animations !== 'off';
      const next = animations && !(reduce?.matches ?? false) && !document.hidden && onScreen;
      root.dataset.paused = next ? 'false' : 'true';
      root.dataset.motion = next ? 'on' : 'off';
      setRunning(next);
    };
    decide();
    document.addEventListener('visibilitychange', decide);
    reduce?.addEventListener('change', decide);
    const attrs = new MutationObserver(decide);
    attrs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-animations'],
    });
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        const last = entries[entries.length - 1];
        if (last === undefined) return;
        onScreen = last.isIntersecting;
        decide();
      });
      io.observe(root);
    }
    return () => {
      document.removeEventListener('visibilitychange', decide);
      reduce?.removeEventListener('change', decide);
      attrs.disconnect();
      io?.disconnect();
    };
  }, [rootRef]);
  return running;
}

/** Snow on the window pane: 12 frames/s while motion is allowed, a single still frame otherwise. */
function SnowCanvas({ running }: { running: boolean }): ReactNode {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (canvas === null || !canDraw2d()) return;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    // The color comes from a token (`ambient.css` `color`); re-read about every 2 s to catch theme changes.
    let color = getComputedStyle(canvas).color;
    const state = createSnow(7);
    if (!running) {
      drawSnow(ctx, state, color);
      return;
    }
    let last = performance.now();
    let frame = 0;
    const tick = (): void => {
      const now = performance.now();
      stepSnow(state, (now - last) / 1000);
      last = now;
      frame += 1;
      if (frame % COLOR_REFRESH_FRAMES === 0) color = getComputedStyle(canvas).color;
      drawSnow(ctx, state, color);
    };
    tick();
    const timer = setInterval(tick, SNOW_FRAME_MS);
    return () => clearInterval(timer);
  }, [running]);
  return (
    <canvas
      ref={ref}
      className="bs-ws-snow"
      width={WINDOW_RECT.w}
      height={WINDOW_RECT.h}
      aria-hidden="true"
    />
  );
}

export interface WinterDioramaProps {
  /** Empty library: the scene is announced as an image and `data-empty` is written. */
  empty: boolean;
  /** The user hid the scene (View > Scene): the scene and the sound bar under it are not shown. */
  hidden: boolean;
  /** Accessible name of the scene in an empty library. */
  label: string | undefined;
  /** Scene unit (CSS px / source pixel): the Workshop screen supplies its own integer scale; otherwise the side panel scale. */
  unit?: number;
  /** Wraps the scene in a 9-slice frame (Library side drawer); Workshop is already inside a framed case. */
  framed?: boolean;
  /** Bottom of the scene (sound bar); same width as the scene. */
  children?: ReactNode;
}

/** Wraps the scene in a 9-slice framed box when `framed` is true; otherwise renders children directly. */
function FrameIf({ framed, children }: { framed: boolean; children: ReactNode }): ReactNode {
  return framed ? <div className="bs-ws-frame bs-frame">{children}</div> : children;
}

export function WinterDiorama({
  empty,
  hidden,
  label,
  unit: fixedUnit,
  framed = false,
  children,
}: WinterDioramaProps): ReactNode {
  const rootRef = useRef<HTMLDivElement>(null);
  const dpr = useDevicePixelRatio();
  const { unit } = fixedUnit === undefined ? sceneUnit(dpr) : { unit: fixedUnit };
  const running = useMotion(rootRef);
  const style = {
    '--bs-ws-u': `${unit}px`,
    '--bs-ws-fire-cycle': `${FIRE_CYCLE_MS}ms`,
    '--bs-ws-lantern-cycle': `${LANTERN_CYCLE_MS}ms`,
    '--bs-ws-cat-cycle': `${CAT_CYCLE_MS}ms`,
    '--bs-ws-steam-cycle': `${STEAM_CYCLE_MS}ms`,
  } as CSSProperties;
  return (
    <div
      ref={rootRef}
      className="bs-ws"
      data-paused="false"
      data-motion="off"
      data-framed={framed ? '1' : undefined}
      hidden={hidden}
      style={style}
    >
      <FrameIf framed={framed}>
        <section
          className="bs-lib-diorama bs-frame"
          data-bs-diorama="1"
          data-empty={empty ? '1' : undefined}
          aria-label={empty ? label : undefined}
          role={empty ? 'img' : undefined}
          aria-hidden={empty ? undefined : true}
        >
          {/*
           * Art markers: the scene is fully visible; `data-art-size` is the source size (art pixels),
           * `data-art-focus` is the normalized position of the main focus (the forge). No window: no cropping.
           */}
          <div className="bs-lib-diorama-clip">
            <span
              className="bs-lib-scene"
              data-bs-scene="1"
              data-scene={empty ? 'empty' : 'library'}
              data-art-scene={empty ? 'empty' : 'library'}
              data-art-size={`${SCENE_W}x${SCENE_H}`}
              data-art-focus="0.2,0.5"
            >
              <span className="bs-ws-fire" data-bs-motion="fire" aria-hidden="true">
                <span className="bs-ws-strip" />
              </span>
              <span className="bs-ws-lantern" data-bs-motion="lantern" aria-hidden="true">
                <span className="bs-ws-strip" />
              </span>
              {/*
               * The cat and steam were reduced to 8 frames from Codex contact strips. The cat has separate night/day
               * palettes; the steam is the same file in both themes. Layers sit above the base scene, `steps(8)`.
               */}
              <span className="bs-ws-cat" data-bs-motion="cat" aria-hidden="true">
                <span className="bs-ws-strip" />
              </span>
              <span className="bs-ws-steam" data-bs-motion="steam" aria-hidden="true">
                <span className="bs-ws-strip" />
              </span>
              <SnowCanvas running={running} />
            </span>
          </div>
        </section>
      </FrameIf>
      {children}
    </div>
  );
}
