/**
 * Geometry and snow simulation of the winter-night blacksmith house scene (pure TS, no DOM; unit-tested).
 *
 * Coordinates are on the scene's 384x256 art-pixel grid (same as `art-v2/scenes/winter-smithy-motion.json`;
 * the test compares the two). The snow window canvas is at art-pixel resolution: one canvas
 * pixel = one scene pixel; CSS scales by whole multiples (`image-rendering: pixelated`).
 */

export const SCENE_W = 384;
export const SCENE_H = 256;
export const SCENE_FRAMES = 6;
/** Room/Workshop motion layers: Codex contact strips, 8 frames. */
export const CAT_FRAMES = 8;
export const STEAM_FRAMES = 8;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const FIRE_RECT: Rect = { x: 20, y: 90, w: 60, h: 60 };
export const LANTERN_RECT: Rect = { x: 156, y: 140, w: 24, h: 22 };
/** Cat + cushion and mug steam (the offset that differs least from scene frame 1; `winter-smithy-motion.json`). */
export const CAT_RECT: Rect = { x: 5, y: 190, w: 80, h: 44 };
export const STEAM_RECT: Rect = { x: 260, y: 108, w: 20, h: 40 };
/** Window pane bounding box (the snow canvas covers this box). */
export const WINDOW_RECT: Rect = { x: 304, y: 62, w: 69, h: 77 };

/** Glass panes, relative to the window box (x0, y0, x1, y1 inclusive). Snow is not visible on the bars and the sill. */
export const WINDOW_PANES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 8, 27, 34],
  [34, 5, 68, 34],
  [0, 43, 27, 72],
  [34, 43, 68, 72],
];

/** Snowfall, frame rate and particle count: the "idle <2% CPU" budget (12 frames/s, a single canvas, ~50 particles). */
export const SNOW_FPS = 12;
export const SNOW_FRAME_MS = Math.round(1000 / SNOW_FPS);
export const SNOW_COUNT = 52;

/** Loop durations (ms) of the forge and lantern strips; reads the CSS `--bs-ws-*-cycle` variable. */
export const FIRE_CYCLE_MS = 840;
export const LANTERN_CYCLE_MS = 1500;
/** Cat 8 frames, an "idle" feel: ≈0.35 s per frame (8 frames ≈2.8 s); the steam is short and calm (≈1.6 s). */
export const CAT_CYCLE_MS = 2800;
export const STEAM_CYCLE_MS = 1600;

export interface Flake {
  x: number;
  y: number;
  /** Fall speed in art pixels/s. */
  vy: number;
  /** Sideways sway amplitude (pixels) and phase. */
  sway: number;
  phase: number;
  /** 1 = far (faint, 1x1), 2 = near (bright, 2x2). */
  size: 1 | 2;
}

export interface SnowState {
  readonly width: number;
  readonly height: number;
  readonly flakes: Flake[];
  time: number;
  random: () => number;
}

/** Small seeded random (mulberry32): the same snow in tests and in the still frame. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function spawn(state: SnowState, scatter: boolean): Flake {
  const r = state.random;
  const near = r() < 0.3;
  return {
    x: r() * state.width,
    y: scatter ? r() * state.height : -2 - r() * 6,
    vy: near ? 13 + r() * 6 : 7 + r() * 4,
    sway: 0.6 + r() * 1.4,
    phase: r() * Math.PI * 2,
    size: near ? 2 : 1,
  };
}

export function createSnow(
  seed = 1,
  width = WINDOW_RECT.w,
  height = WINDOW_RECT.h,
  count = SNOW_COUNT,
): SnowState {
  const state: SnowState = { width, height, flakes: [], time: 0, random: seededRandom(seed) };
  for (let i = 0; i < count; i += 1) state.flakes.push(spawn(state, true));
  return state;
}

/** Advances `dt` seconds; a particle that falls below the window respawns at the top. */
export function stepSnow(state: SnowState, dt: number): void {
  const step = Math.min(Math.max(dt, 0), 0.25);
  state.time += step;
  for (let i = 0; i < state.flakes.length; i += 1) {
    const f = state.flakes[i];
    if (f === undefined) continue;
    f.y += f.vy * step;
    if (f.y > state.height + 2) state.flakes[i] = spawn(state, false);
  }
}

export function flakeX(state: SnowState, flake: Flake): number {
  const raw = flake.x + Math.sin(state.time * 1.3 + flake.phase) * flake.sway;
  const wrapped = ((raw % state.width) + state.width) % state.width;
  return Math.floor(wrapped);
}

function inPane(x: number, y: number): boolean {
  for (const [x0, y0, x1, y1] of WINDOW_PANES) {
    if (x >= x0 && x <= x1 && y >= y0 && y <= y1) return true;
  }
  return false;
}

/** Whether a particle's pixel is on the window glass. */
export function visibleIn(x: number, y: number): boolean {
  return inPane(x, y);
}

/** Draws to the canvas: only in the glass panes, at integer pixel coordinates. `near`/`far` CSS colors. */
export function drawSnow(
  ctx: Pick<CanvasRenderingContext2D, 'clearRect' | 'fillRect' | 'fillStyle' | 'globalAlpha'>,
  state: SnowState,
  color: string,
): void {
  ctx.clearRect(0, 0, state.width, state.height);
  ctx.fillStyle = color;
  for (const flake of state.flakes) {
    const x = flakeX(state, flake);
    const y = Math.floor(flake.y);
    ctx.globalAlpha = flake.size === 2 ? 1 : 0.62;
    for (let dy = 0; dy < flake.size; dy += 1) {
      for (let dx = 0; dx < flake.size; dx += 1) {
        if (inPane(x + dx, y + dy)) ctx.fillRect(x + dx, y + dy, 1, 1);
      }
    }
  }
  ctx.globalAlpha = 1;
}
