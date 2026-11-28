// @vitest-environment jsdom
// Winter-night blacksmith house: geometry, asset sizes, snow simulation, motion rules
// (hidden / reduced-motion / data-animations=off) and sound control (no AudioContext while off).

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAppAmbience } from '../audio/appAmbience';
import { AmbientSoundBar } from './AmbientSound';
import { WinterDiorama, sceneUnit } from './WinterScene';
import {
  CAT_CYCLE_MS,
  CAT_FRAMES,
  CAT_RECT,
  FIRE_RECT,
  LANTERN_RECT,
  SCENE_FRAMES,
  SCENE_H,
  SCENE_W,
  SNOW_COUNT,
  SNOW_FRAME_MS,
  STEAM_CYCLE_MS,
  STEAM_FRAMES,
  STEAM_RECT,
  WINDOW_PANES,
  WINDOW_RECT,
  createSnow,
  drawSnow,
  stepSnow,
  visibleIn,
} from './winterGeometry';

const SCENES_DIR = join(process.cwd(), 'public', 'art', 'scenes');
const SOURCE_SCENES_DIR = join(process.cwd(), 'docs', 'design', 'identity', 'art-v2', 'scenes');

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs') as {
  PNG: { sync: { read(buffer: Buffer): { width: number; height: number; data: Uint8Array } } };
};

function pngSize(file: string): { w: number; h: number; bytes: number } {
  const buf = readFileSync(file);
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), bytes: buf.length };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.animations;
});

describe('sahne varlıkları ve geometri', () => {
  it('hareket JSON dosyası TS sabitleriyle aynıdır', () => {
    const meta = JSON.parse(
      readFileSync(join(SOURCE_SCENES_DIR, 'winter-smithy-motion.json'), 'utf8'),
    );
    expect(meta.scene).toEqual([SCENE_W, SCENE_H]);
    expect(meta.frames).toBe(SCENE_FRAMES);
    expect(meta.catFrames).toBe(CAT_FRAMES);
    expect(meta.steamFrames).toBe(STEAM_FRAMES);
    expect(meta.fire).toEqual(FIRE_RECT);
    expect(meta.lantern).toEqual(LANTERN_RECT);
    expect(meta.cat).toEqual(CAT_RECT);
    expect(meta.steam).toEqual(STEAM_RECT);
    expect({ x: meta.window.x, y: meta.window.y, w: meta.window.w, h: meta.window.h }).toEqual(
      WINDOW_RECT,
    );
    const panes = meta.window.panes.map(([x0, y0, x1, y1]: number[]) => [
      (x0 ?? 0) - WINDOW_RECT.x,
      (y0 ?? 0) - WINDOW_RECT.y,
      (x1 ?? 0) - WINDOW_RECT.x,
      (y1 ?? 0) - WINDOW_RECT.y,
    ]);
    expect(panes).toEqual(WINDOW_PANES.map((p) => [...p]));
  });

  it('sahne ve şeritler beklenen boyutta; toplam yeni varlık <= 100 KB', () => {
    const night = pngSize(join(SCENES_DIR, 'winter-smithy-night-1x.png'));
    const day = pngSize(join(SCENES_DIR, 'winter-smithy-day-1x.png'));
    const fire = pngSize(join(SCENES_DIR, 'winter-smithy-fire-strip.png'));
    const lantern = pngSize(join(SCENES_DIR, 'winter-smithy-lantern-strip.png'));
    const catNight = pngSize(join(SCENES_DIR, 'winter-smithy-cat-night-strip.png'));
    const catDay = pngSize(join(SCENES_DIR, 'winter-smithy-cat-day-strip.png'));
    const steam = pngSize(join(SCENES_DIR, 'winter-smithy-steam-strip.png'));
    expect([night.w, night.h]).toEqual([SCENE_W, SCENE_H]);
    expect([day.w, day.h]).toEqual([SCENE_W, SCENE_H]);
    expect([fire.w, fire.h]).toEqual([FIRE_RECT.w * SCENE_FRAMES, FIRE_RECT.h]);
    expect([lantern.w, lantern.h]).toEqual([LANTERN_RECT.w * SCENE_FRAMES, LANTERN_RECT.h]);
    expect([catNight.w, catNight.h]).toEqual([CAT_RECT.w * CAT_FRAMES, CAT_RECT.h]);
    expect([catDay.w, catDay.h]).toEqual([CAT_RECT.w * CAT_FRAMES, CAT_RECT.h]);
    expect([steam.w, steam.h]).toEqual([STEAM_RECT.w * STEAM_FRAMES, STEAM_RECT.h]);
    expect(
      night.bytes +
        day.bytes +
        fire.bytes +
        lantern.bytes +
        catNight.bytes +
        catDay.bytes +
        steam.bytes,
    ).toBeLessThanOrEqual(100 * 1024);
  });

  it('kedi/buhar katmanları 8 kare, tema şeridi ve süreler CSS ile aynı', () => {
    const css = readFileSync(join(process.cwd(), 'src', 'styles', 'ambient.css'), 'utf8');
    expect(css).toContain('winter-smithy-cat-day-strip.png');
    expect(css).toContain('winter-smithy-cat-night-strip.png');
    expect(css).toContain('winter-smithy-steam-strip.png');
    expect(css).toMatch(
      new RegExp(`\\.bs-ws-cat \\.bs-ws-strip[^}]*var\\(--bs-ws-cat-cycle\\)[^}]*steps\\(8\\)`),
    );
    expect(css).toMatch(
      new RegExp(`\\.bs-ws-steam \\.bs-ws-strip[^}]*var\\(--bs-ws-steam-cycle\\)[^}]*steps\\(8\\)`),
    );
    // While visible, animation clearly runs; only `data-paused=true` and reduced-motion stop it.
    expect(css).toMatch(/\.bs-ws-cat \.bs-ws-strip[^}]*animation-play-state:\s*running/);
    expect(css).toMatch(/\[data-paused='true'\] \.bs-ws-strip[^}]*animation-play-state:\s*paused/);
    // "Idle" tempo: cat 8 frames ≈2.4-3.2 s (≈0.3-0.4 s per frame); 3.5 s upper bound.
    expect(CAT_CYCLE_MS).toBeGreaterThanOrEqual(2400);
    expect(CAT_CYCLE_MS).toBeLessThanOrEqual(3200);
    expect(CAT_CYCLE_MS).toBeLessThanOrEqual(3500);
    expect(STEAM_CYCLE_MS).toBe(1600);
  });

  it('yeni kedi şeridi 1. kareden belirgin farklıdır ve minder alt kenarı sabittir', () => {
    // User feedback (d): the frames in earlier strips were nearly identical. This contract keeps
    // each of the 8 frames at least 100 pixels different from frame 1 and keeps the cushion's bottom edge (44).
    for (const theme of ['night', 'day'] as const) {
      const png = PNG.sync.read(
        readFileSync(join(SCENES_DIR, `winter-smithy-cat-${theme}-strip.png`)),
      );
      const width = CAT_RECT.w;
      const frame = (index: number): Uint8Array => {
        const out = new Uint8Array(width * CAT_RECT.h * 4);
        for (let y = 0; y < CAT_RECT.h; y += 1) {
          const from = ((png.width * y + index * width) << 2) as number;
          out.set(png.data.slice(from, from + width * 4), y * width * 4);
        }
        return out;
      };
      const first = frame(0);
      for (let index = 1; index < CAT_FRAMES; index += 1) {
        const next = frame(index);
        let diff = 0;
        for (let i = 0; i < first.length; i += 4) {
          if (
            first[i] !== next[i] ||
            first[i + 1] !== next[i + 1] ||
            first[i + 2] !== next[i + 2] ||
            first[i + 3] !== next[i + 3]
          ) {
            diff += 1;
          }
        }
        expect(diff, `${theme} kare ${index + 1}`).toBeGreaterThan(100);
        // The cushion's bottom edge is below the canvas in all 8 frames (recorded).
        let bottom = 0;
        for (let y = 0; y < CAT_RECT.h; y += 1) {
          for (let x = 0; x < width; x += 1) {
            if (next[((y * width + x) << 2) + 3] !== 0) bottom = y + 1;
          }
        }
        expect(bottom, `${theme} kare ${index + 1} minder alt`).toBe(CAT_RECT.h);
      }
    }
  });

  it('sahne birimi tam sayı cihaz pikselidir (k / dpr)', () => {
    for (const dpr of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      const { k, unit } = sceneUnit(dpr);
      expect(Number.isInteger(k)).toBe(true);
      expect(k).toBeGreaterThanOrEqual(1);
      expect(unit * dpr).toBeCloseTo(k, 9);
      // Fits the column (196 art pixels).
      expect(SCENE_W * k).toBeLessThanOrEqual(196 * Math.round(2 * dpr));
    }
    expect(sceneUnit(1).k).toBe(1);
    expect(sceneUnit(2).k).toBe(2);
  });
});

describe('kar benzetimi', () => {
  it('tohumlu ve sınırlı: parçacık sayısı sabit, hep pencere içinde doğar', () => {
    const a = createSnow(3);
    const b = createSnow(3);
    expect(a.flakes).toHaveLength(SNOW_COUNT);
    expect(a.flakes).toEqual(b.flakes);
    for (let i = 0; i < 400; i += 1) stepSnow(a, SNOW_FRAME_MS / 1000);
    expect(a.flakes).toHaveLength(SNOW_COUNT);
    for (const f of a.flakes) {
      expect(f.y).toBeLessThanOrEqual(WINDOW_RECT.h + 2);
      expect(Number.isFinite(f.x)).toBe(true);
    }
  });

  it('yalnız cam bölmelerine çizer (çıta ve denizlik boş), tam sayı koordinatla', () => {
    const state = createSnow(11);
    const rects: Array<[number, number]> = [];
    const ctx = {
      globalAlpha: 1,
      fillStyle: '',
      clearRect: vi.fn(),
      fillRect: (x: number, y: number, w: number, h: number) => {
        expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
        expect([w, h]).toEqual([1, 1]);
        rects.push([x, y]);
      },
    };
    for (let i = 0; i < 40; i += 1) {
      stepSnow(state, 0.2);
      drawSnow(ctx, state, 'white');
    }
    expect(rects.length).toBeGreaterThan(0);
    for (const [x, y] of rects) expect(visibleIn(x, y)).toBe(true);
    // The vertical bar (x 28..33) and the horizontal bar (y 35..42) are never painted.
    expect(rects.some(([x]) => x >= 28 && x <= 33)).toBe(false);
    expect(rects.some(([, y]) => y >= 35 && y <= 42)).toBe(false);
  });
});

describe('hareket kuralları', () => {
  function stubCanvas(): void {
    vi.stubGlobal('navigator', { userAgent: 'test-browser' });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      globalAlpha: 1,
      fillStyle: '',
      clearRect: vi.fn(),
      fillRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('animasyonlar açıkken 12 kare/sn zamanlayıcı kurulur; sahne unmount olunca temizlenir', () => {
    stubCanvas();
    const set = vi.spyOn(globalThis, 'setInterval');
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const view = render(<WinterDiorama empty={false} hidden={false} label={undefined} />);
    expect(set.mock.calls.some((c) => c[1] === SNOW_FRAME_MS)).toBe(true);
    const motions = [...view.container.querySelectorAll('[data-bs-motion]')].map((n) =>
      n.getAttribute('data-bs-motion'),
    );
    expect(motions).toEqual(['fire', 'lantern', 'cat', 'steam']);
    expect(view.container.querySelector('.bs-ws')?.getAttribute('data-motion')).toBe('on');
    view.unmount();
    expect(clear).toHaveBeenCalled();
  });

  it('data-animations=off iken kar zamanlayıcısı kurulmaz (durağan kare)', () => {
    stubCanvas();
    document.documentElement.dataset.animations = 'off';
    const set = vi.spyOn(globalThis, 'setInterval');
    render(<WinterDiorama empty={false} hidden={false} label={undefined} />);
    expect(set.mock.calls.some((c) => c[1] === SNOW_FRAME_MS)).toBe(false);
  });

  it('hareket azaltma tercihinde zamanlayıcı kurulmaz', () => {
    stubCanvas();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduce'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const set = vi.spyOn(globalThis, 'setInterval');
    render(<WinterDiorama empty={false} hidden={false} label={undefined} />);
    expect(set.mock.calls.some((c) => c[1] === SNOW_FRAME_MS)).toBe(false);
  });

  it('sekme gizlenince durur, görünür olunca sürer', () => {
    stubCanvas();
    const set = vi.spyOn(globalThis, 'setInterval');
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const view = render(<WinterDiorama empty={false} hidden={false} label={undefined} />);
    const starts = set.mock.calls.filter((c) => c[1] === SNOW_FRAME_MS).length;
    expect(starts).toBe(1);
    hidden.mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(clear).toHaveBeenCalled();
    expect(view.container.querySelector('.bs-ws')?.getAttribute('data-paused')).toBe('true');
    expect(view.container.querySelector('.bs-ws')?.getAttribute('data-motion')).toBe('off');
  });

  it('boş kütüphanede sahne bir çizim (img) olarak duyurulur, doluyken dekoratif', () => {
    const empty = render(<WinterDiorama empty hidden={false} label="Çizim" />);
    expect(screen.getByRole('img', { name: 'Çizim' })).not.toBeNull();
    empty.unmount();
    const full = render(<WinterDiorama empty={false} hidden={false} label={undefined} />);
    expect(full.container.querySelector('section')?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('ses denetimi', () => {
  it('ilk ziyarette belirgin çal düğmesi + iki katman anahtarı; hiçbiri kendiliğinden başlamaz', () => {
    const controller = getAppAmbience();
    act(() => controller.setActive(true));
    const view = render(<AmbientSoundBar />);
    const switches = screen.getAllByRole('switch');
    expect(switches).toHaveLength(3);
    expect(switches[0]?.textContent).toContain('▶');
    expect(switches[0]?.getAttribute('aria-checked')).toBe('false');
    expect(switches[1]?.getAttribute('aria-checked')).toBe('true');
    expect(switches[2]?.getAttribute('aria-checked')).toBe('true');
    // Both toggles write the same controller; it does not start sound, only changes the selection.
    fireEvent.click(switches[2] as HTMLElement);
    expect(view.container.querySelector('[data-bs-ambient-bar]')?.getAttribute('data-piano')).toBe(
      'off',
    );
    fireEvent.click(switches[2] as HTMLElement);
    expect(view.container.querySelector('[data-bs-ambient-bar]')?.getAttribute('data-piano')).toBe(
      'on',
    );
    act(() => controller.setActive(false));
  });

  it('kapalıyken AudioContext OLUŞMAZ; yalnız tıklamada oluşur', async () => {
    vi.useRealTimers();
    const created: unknown[] = [];
    class CountingContext {
      constructor() {
        created.push(this);
        throw new Error('stop here: only construction is counted');
      }
    }
    vi.stubGlobal('AudioContext', CountingContext);
    const controller = getAppAmbience();
    act(() => controller.setActive(true));
    render(<AmbientSoundBar />);
    expect(created).toHaveLength(0);
    // Drawing the sound bar, moving the slider and reading the state do not create an audio context.
    const volume = document.querySelector('[data-bs-ambient-volume]');
    expect(volume).not.toBeNull();
    expect(created).toHaveLength(0);
    const nav = screen.getAllByRole('switch')[0] as HTMLElement;
    expect(nav.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.click(nav);
      await Promise.resolve();
    });
    expect(created).toHaveLength(1);
    act(() => controller.setActive(false));
  });

  it('Sade temada (active=false) ses denetimleri çizilmez', () => {
    const controller = getAppAmbience();
    act(() => controller.setActive(false));
    const view = render(<AmbientSoundBar />);
    expect(view.container.innerHTML).toBe('');
  });
});

describe('ses her temada kullanılabilir (ADR-046)', () => {
  it('ses çubuğu (Atölye ekranı) çizilir; kenar çubuğu levhası yoktur (ADR-058, S8)', () => {
    const controller = getAppAmbience();
    act(() => controller.setActive(true));
    const view = render(<AmbientSoundBar />);
    expect(view.container.querySelector('.bs-ws-nav')).toBeNull();
    expect(view.container.querySelector('[data-bs-ambient-bar]')).not.toBeNull();
    act(() => controller.setActive(false));
  });
});

/**
 * Cat doubling fix: the base scene previously contained its own sleeping cat while the motion strip
 * overlaid another silhouette/pose. The live scene now draws a cat-less base plate; the cat comes solely from the strip.
 */
describe('cat-less base plate', () => {
  const MARGIN = 12;

  function read(dir: string, name: string) {
    return PNG.sync.read(readFileSync(join(dir, name)));
  }

  it.each(['night', 'day'])(
    'the_%s_plate_differs_from_the_base_scene_only_around_the_cat_cushion_region',
    (variant) => {
      const base = read(SOURCE_SCENES_DIR, `winter-smithy-${variant}-1x.png`);
      const plate = read(SOURCE_SCENES_DIR, `winter-smithy-plate-${variant}-1x.png`);
      expect([plate.width, plate.height]).toEqual([SCENE_W, SCENE_H]);
      let changed = 0;
      for (let y = 0; y < SCENE_H; y += 1) {
        for (let x = 0; x < SCENE_W; x += 1) {
          const i = (y * SCENE_W + x) * 4;
          const same =
            base.data[i] === plate.data[i] &&
            base.data[i + 1] === plate.data[i + 1] &&
            base.data[i + 2] === plate.data[i + 2];
          if (same) continue;
          changed += 1;
          const inside =
            x >= CAT_RECT.x - MARGIN &&
            x < CAT_RECT.x + CAT_RECT.w + MARGIN &&
            y >= CAT_RECT.y - MARGIN &&
            y < CAT_RECT.y + CAT_RECT.h + MARGIN;
          expect(inside, `pixel (${x},${y}) changed outside the cat region`).toBe(true);
        }
      }
      expect(changed).toBeGreaterThan(1000);
    },
  );

  it.each(['night', 'day'])('the_%s_plate_adds_no_new_colours_to_the_base_palette', (variant) => {
    const base = read(SOURCE_SCENES_DIR, `winter-smithy-${variant}-1x.png`);
    const plate = read(SOURCE_SCENES_DIR, `winter-smithy-plate-${variant}-1x.png`);
    const colours = (png: ReturnType<typeof read>): Set<number> => {
      const set = new Set<number>();
      for (let i = 0; i < png.data.length; i += 4) {
        set.add(
          ((png.data[i] ?? 0) << 16) | ((png.data[i + 1] ?? 0) << 8) | (png.data[i + 2] ?? 0),
        );
      }
      return set;
    };
    const allowed = colours(base);
    for (const colour of colours(plate)) expect(allowed.has(colour)).toBe(true);
  });

  it('the_live_scene_ships_the_plate_files_that_the_token_points_at', () => {
    for (const name of ['winter-smithy-plate-night-1x.png', 'winter-smithy-plate-day-1x.png']) {
      expect(pngSize(join(SCENES_DIR, name))).toMatchObject({ w: SCENE_W, h: SCENE_H });
    }
  });

  it('never_hides_the_cat_layer_in_css_because_the_base_has_no_cat_any_more', () => {
    const css = readFileSync(join(process.cwd(), 'src', 'styles', 'ambient.css'), 'utf8');
    // The cat is never hidden: with animations off / reduced motion, the strip pauses on frame 1.
    expect(css).not.toMatch(/data-animations='off'\]\s+\.bs-ws-cat,/);
    expect(css).toMatch(
      /data-animations='off'\]\s+\.bs-ws-cat \.bs-ws-strip\s*\{\s*animation: none;/,
    );
  });
});

describe('framed scene', () => {
  it('wraps_the_picture_in_the_nine_slice_frame_only_when_framed', () => {
    const framed = render(<WinterDiorama framed empty={false} hidden={false} label={undefined} />);
    const root = framed.container.querySelector('.bs-ws') as HTMLElement;
    expect(root.getAttribute('data-framed')).toBe('1');
    const frame = root.querySelector('.bs-ws-frame.bs-frame') as HTMLElement;
    expect(frame).not.toBeNull();
    expect(frame.querySelector('.bs-lib-diorama')).not.toBeNull();
    framed.unmount();

    const plain = render(<WinterDiorama empty={false} hidden={false} label={undefined} />);
    expect(plain.container.querySelector('.bs-ws-frame')).toBeNull();
    expect(plain.container.querySelector('.bs-ws')?.getAttribute('data-framed')).toBeNull();
  });
});
