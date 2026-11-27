/**
 * Empty-library diorama and the invitation card's forge strip.
 *
 * jsdom knows no layout (getBoundingClientRect returns zero), so the rule
 * text is read: if a box exactly overlaps the scene, `art-visible` (visible
 * ratio >= 80%), `art-fill` (column fill >= 90%) and `art-squash` (aspect
 * deviation <= 10%) pass through the same box geometry. Size contract:
 *
 * - Diorama box = scene: art-pixel size, an EXACT MULTIPLE of the source scene
 *   (empty 384x256 -> 192x128, full 256x384 -> 128x192 = 1/2 scale).
 * - Frame padding (`bs-frame` 7 art px) is zeroed: padding makes part of the column
 *   look like "no scene" and lowers art-fill.
 * - The invitation strip is 150x60 art pixels and `flex: none`: it is visible
 *   at every layout tier and is not squashed.
 *
 * Real pixel proof is the smoke step 60 (exe) and the matrix `art-visible`/`art-squash`/
 * `art-fill` rules; the CSS contract is pinned here.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readCss = (file: string): string =>
  readFileSync(resolve(process.cwd(), file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = readCss('src/styles/library.css');
const ambientCss = readCss('src/styles/ambient.css');

interface Rule {
  selectors: string[];
  decls: Record<string, string>;
}

function parseRules(source: string): Rule[] {
  const out: Rule[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '')
      .split(',')
      .map((selector) => selector.trim().replace(/\s+/g, ' '))
      .filter((selector) => selector !== '');
    if (selectors.length === 0 || selectors[0]?.startsWith('@')) continue;
    const decls: Record<string, string> = {};
    for (const declaration of (match[2] ?? '').split(';')) {
      const index = declaration.indexOf(':');
      if (index < 0) continue;
      const name = declaration.slice(0, index).trim();
      const value = declaration
        .slice(index + 1)
        .trim()
        .replace(/\s+/g, ' ');
      if (name !== '') decls[name] = value;
    }
    out.push({ selectors, decls });
  }
  return out;
}

const rules: Rule[] = parseRules(css);
const ambientRules: Rule[] = parseRules(ambientCss);

/** The LAST rule matching the exact selector (source order = cascade order). */
function ruleFor(selector: string, from: Rule[] = rules): Record<string, string> | null {
  const hits = from.filter((rule) => rule.selectors.includes(selector));
  return hits.length === 0 ? null : (hits[hits.length - 1]?.decls ?? null);
}

/** The n in a `calc(var(--bs-ws-u) * n)` size (scene source pixels = integer device pixels). */
function sceneUnits(value: string | undefined): number | null {
  const match = /^calc\(var\(--bs-ws-u\) \* (\d+(?:\.\d+)?)\)$/.exec(String(value ?? '').trim());
  return match === null ? null : Number(match[1]);
}

/** The n in a `calc(var(--bs-px) * n)` size (art pixels); any other form gives `null`. */
function artPx(value: string | undefined): number | null {
  const match = /^calc\(var\(--bs-px\) \* (\d+(?:\.\d+)?)\)$/.exec(String(value ?? '').trim());
  return match === null ? null : Number(match[1]);
}

const SCENE = { w: 384, h: 256 };
const ASPECT_TOLERANCE = 0.1;

/** Scene box = scene: size is `--bs-ws-u` (WinterScene.tsx: k / dpr, integer device pixels) x source pixels. */
function expectSceneBox(selector: string): void {
  const decls = ruleFor(selector, ambientRules);
  expect(decls, `${selector} kuralı bulunmalı`).not.toBeNull();
  const width = sceneUnits(decls?.width);
  const height = sceneUnits(decls?.height);
  expect(width, `${selector} width sahne birimi olmalı`).not.toBeNull();
  expect(height, `${selector} height sahne birimi olmalı`).not.toBeNull();
  // The box is the full scene size: 384x256 source pixels, the unit an integer device pixel.
  expect(width).toBe(SCENE.w);
  expect(height).toBe(SCENE.h);
  expect(
    Math.abs((width as number) / (height as number) / (SCENE.w / SCENE.h) - 1),
  ).toBeLessThanOrEqual(ASPECT_TOLERANCE);
  // Frame padding and the crop allowance do not make the column look empty: box = scene.
  expect(ruleFor('.bs-lib-diorama', rules)?.padding ?? '0').toBe('0');
}

describe('kütüphane sanat düzeni (U10, U19)', () => {
  it('empty_diorama_box_matches_scene_aspect: kutu sahnenin yarısı, en-boy %0 sapar', () => {
    // Empty and full libraries use the same winter scene (384x256, landscape).
    expectSceneBox('.bs-ws .bs-lib-diorama');
    expectSceneBox(".bs-ws .bs-lib-diorama[data-empty='1']");
    // Size fallback (if ambient.css does not load): half the scene = 192x128 art pixels.
    const fallback = ruleFor('.bs-lib-diorama');
    expect(artPx(fallback?.width)).toBe(192);
    expect(artPx(fallback?.height)).toBe(128);
  });

  it('diorama_clip_and_scene_fill_the_box: kırpıcı ve sahne kutunun tamamı', () => {
    expect(ruleFor('.bs-lib-diorama-clip')?.inset).toBe('0');
    expect(ruleFor('.bs-lib-scene')?.inset).toBe('0');
    expect(ruleFor('.bs-lib-scene')?.['background-size']).toBe('100% 100%');
    // The scene does not overflow the box: no clipping, visible ratio 100% (art-visible). Size/clipping lives only in the base rule;
    // scene variants only select `background-image` (the old `left/top/width/height` overflow pattern must not come back).
    const scenes = rules.filter((rule) =>
      rule.selectors.some((s) => s.startsWith('.bs-lib-scene[')),
    );
    // Single scene: no variant rule is left; the base rule selects the winter scene.
    expect(scenes).toEqual([]);
    expect(ruleFor('.bs-lib-scene')?.['background-image']).toBe('var(--bs-art-scene-winter)');
  });

  it('invite_card_grows_instead_of_squashing_the_strip: kart min-height ile büyür', () => {
    const invite = ruleFor('.bs-lib-invite');
    expect(invite).not.toBeNull();
    expect(invite?.height).toBeUndefined();
    expect(artPx(invite?.['min-height'])).toBe(120);
  });

  it('invite_has_no_forge_strip_only_a_48x48_cat: ocak şeridi kaldırıldı (ADR-047)', () => {
    // A double scene (in-card strip + side diorama) was a finding: the strip rule no longer exists.
    expect(ruleFor(".bs-lib-invite-art[data-art='forge']")).toBeNull();
    const cat = ruleFor(".bs-lib-invite-art[data-art='cat']");
    expect(cat, 'kedi kuralı bulunmalı').not.toBeNull();
    expect(cat?.display).toBe('block');
    expect(cat?.flex).toBe('none');
    expect(artPx(cat?.width)).toBe(48);
    expect(artPx(cat?.height)).toBe(48);
  });

  it('drop_zone_is_dashed_and_veil_never_swallows_clicks: bırak alanı kesikli, örtü tıklamayı yutmaz', () => {
    expect(ruleFor('.bs-lib-drop')?.border).toContain('dashed');
    // The same selector appears a second time inside `@media (prefers-reduced-motion: no-preference)` (only
    // `animation`). Because `parseRules` drops the media condition, `ruleFor` returns the last rule
    // and `pointer-events` is lost. The contract looks at all `.bs-lib-dropveil` definitions, not a single rule:
    // every rule that defines `pointer-events` must be `none`; no rule may be `auto`/`all`.
    const veils = rules.filter((rule) => rule.selectors.includes('.bs-lib-dropveil'));
    const pointerRules = veils.filter((rule) => 'pointer-events' in rule.decls);
    expect(pointerRules.length).toBeGreaterThan(0);
    for (const rule of pointerRules) {
      expect(rule.decls['pointer-events']).toBe('none');
    }
    for (const rule of veils) {
      expect(['auto', 'all'], rule.selectors.join(', ')).not.toContain(
        rule.decls['pointer-events'],
      );
    }
  });

  it('minimal_invite_does_not_inherit_the_strip_min_height: Sade kartı kendi boyunda', () => {
    expect(ruleFor("html[data-style='minimal'] .bs-lib-invite")?.['min-height']).toBe('0');
  });

  it('short_window_compact_invite_hides_only_the_strip_and_never_scrolls_internally', () => {
    // In a short window the scene strip is sacrificed first; the text and button stay.
    const compactArt = ruleFor(".bs-lib-invite[data-fit='compact'] .bs-lib-invite-art");
    expect(compactArt?.display).toBe('none');
    // The card does not scroll inside itself: there is no overflow/scroll rule.
    for (const selector of [
      '.bs-lib-invite',
      ".bs-lib-invite[data-fit='compact'] .bs-lib-invite-art",
    ]) {
      const rule = ruleFor(selector);
      expect(rule?.overflow, selector).toBeUndefined();
      expect(rule?.['overflow-y'], selector).toBeUndefined();
      expect(rule?.height, selector).toBeUndefined();
    }
  });
});

/* ---------------------------------------------------------------- lamp pack */

interface PngLike {
  width: number;
  height: number;
  data: Uint8Array;
}
interface PngModule {
  PNG: { sync: { read(buffer: Uint8Array): PngLike } };
}
const { PNG } = (await import('pngjs' as string)) as PngModule;
const readPng = (file: string): PngLike =>
  PNG.sync.read(readFileSync(resolve(process.cwd(), file)));
const alphaAt = (png: PngLike, x: number, y: number): number =>
  png.data[((png.width * y + x) << 2) + 3] ?? 0;

/** Bounding box of opaque pixels + the number of contiguous runs in each row (filled ellipse: 1 per row). */
function silhouette(png: PngLike): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  runsMax: number;
  partial: number;
} {
  let minX = png.width;
  let maxX = -1;
  let minY = png.height;
  let maxY = -1;
  let runsMax = 0;
  let partial = 0;
  for (let y = 0; y < png.height; y += 1) {
    let runs = 0;
    let inside = false;
    for (let x = 0; x < png.width; x += 1) {
      const a = alphaAt(png, x, y);
      if (a !== 0 && a !== 255) partial += 1;
      const on = a === 255;
      if (on && !inside) runs += 1;
      inside = on;
      if (on) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    runsMax = Math.max(runsMax, runs);
  }
  return { minX, maxX, minY, maxY, runsMax, partial };
}

function uniqueColours(png: PngLike): number {
  const seen = new Set<number>();
  for (let i = 0; i < png.width * png.height; i += 1) {
    if ((png.data[(i << 2) + 3] ?? 0) === 0) continue;
    seen.add(
      ((png.data[i << 2] ?? 0) << 16) |
        ((png.data[(i << 2) + 1] ?? 0) << 8) |
        (png.data[(i << 2) + 2] ?? 0),
    );
  }
  return seen.size;
}

describe('lambalar paketi: fener ve ışık her temada görünür (2026-11-12)', () => {
  it('lanterns_and_glow_are_drawn_in_night_and_day: gece de gündüz de gizleme kuralı yok', () => {
    // An earlier change had made the day light `display: none` (the lantern was left without light): this rule must not come back.
    for (const theme of ['smithy-day', 'smithy-night']) {
      expect(ruleFor(`html[data-theme='${theme}'] .bs-lib-glow`), `${theme} glow`).toBeNull();
      expect(ruleFor(`html[data-theme='${theme}'] .bs-lib-lamp`), `${theme} lamp`).toBeNull();
    }
    expect(ruleFor('.bs-lib-glow')?.display).toBeUndefined();
    expect(ruleFor('.bs-lib-lamp')?.display).toBeUndefined();
    expect(ruleFor('.bs-lib-glow.l')?.['background-image']).toBe('var(--bs-art-glow-l)');
    expect(ruleFor('.bs-lib-glow.r')?.['background-image']).toBe('var(--bs-art-glow-r)');
    // The light does not overflow the shelf box (no negative offset; the outer strip is dropped from the sprite position).
    expect(ruleFor('.bs-lib-glow.l')?.left).toBe('0');
    expect(ruleFor('.bs-lib-glow.r')?.right).toBe('0');
    // The lantern sprite comes from the same variable for each theme.
    expect(ruleFor('.bs-lib-lamp')?.background).toContain('var(--bs-art-lantern)');
    // Hiding is only for grid/list (the lantern is shelf furniture) and in Minimal.
    expect(ruleFor(".bs-lib[data-mode='grid'] .bs-lib-lamp")?.display).toBe('none');
    expect(ruleFor("html[data-style='minimal'] .bs-lib-lamp")?.display).toBe('none');
  });

  it('shelf_lamps_render_in_empty_and_no_result_shelves_too: boş raf da fenerli', () => {
    const tsx = readFileSync(resolve(process.cwd(), 'src/screens/Library.tsx'), 'utf8');
    expect(tsx).toMatch(/effectiveMode === 'shelf' && state !== 'loading' \? \(/);
    expect(tsx).not.toMatch(
      /effectiveMode === 'shelf' && state !== 'loading' && shown\.length > 0/,
    );
    for (const cls of ['bs-lib-glow l', 'bs-lib-glow r', 'bs-lib-lamp l', 'bs-lib-lamp r']) {
      expect(tsx).toContain(`className="${cls}"`);
    }
  });

  it('day_theme_uses_the_new_round_glow_not_the_old_rectangle: gündüz yuvarlak basamaklı ışık', () => {
    const art = readFileSync(resolve(process.cwd(), 'src/styles/art.css'), 'utf8');
    expect(art).toContain('--bs-art-glow-l:url(/art/day/glow-l.png)');
    expect(art).toContain('--bs-art-glow-s:url(/art/day/glow-s.png)');
    for (const file of ['day/glow-l', 'day/glow-r', 'day/glow-s', 'night/glow-s']) {
      const png = readPng(`public/art/${file}.png`);
      const sil = silhouette(png);
      // Binary alpha, no dither: a single contiguous run per row (filled ellipse), no partial alpha.
      expect(sil.partial, `${file} kısmi alfa`).toBe(0);
      expect(sil.runsMax, `${file} satırda tek parça`).toBe(1);
      // No new colors: at most 3 light levels.
      expect(uniqueColours(png), `${file} renk`).toBeLessThanOrEqual(3);
      // Touches NO edge of the box (the old sprite was cut off square at the case edge; rectangular halo).
      if (file.startsWith('day/glow-l') || file.startsWith('day/glow-r')) {
        expect(sil.minX, `${file} sol kenara değmez`).toBeGreaterThan(0);
        expect(sil.maxX, `${file} sağ kenara değmez`).toBeLessThan(png.width - 1);
        // The old sprite covered most of the 150x96 area (4500 opaque pixels); the new light is small and round.
        let opaque = 0;
        for (let y = 0; y < png.height; y += 1)
          for (let x = 0; x < png.width; x += 1) if (alphaAt(png, x, y) === 255) opaque += 1;
        expect(opaque, `${file} küçük`).toBeLessThan(900);
        expect(sil.maxX - sil.minX, `${file} genişlik < 30`).toBeLessThan(30);
        expect(sil.maxY - sil.minY, `${file} yükseklik < 40`).toBeLessThan(40);
      }
    }
    // The night shelf light is unchanged: a wide dithered ramp (the old sprite had nearly 4500 opaque pixels).
    const night = readPng('public/art/night/glow-l.png');
    expect(uniqueColours(night)).toBe(3);
    expect(silhouette(night).runsMax).toBeGreaterThan(1);
  });

  it('day_glow_l_and_r_are_mirrored_around_the_sprite: sol/sağ ışık aynalı', () => {
    const l = readPng('public/art/day/glow-l.png');
    const r = readPng('public/art/day/glow-r.png');
    expect(r.width).toBe(l.width);
    for (let y = 0; y < l.height; y += 1) {
      for (let x = 0; x < l.width; x += 1) {
        expect(alphaAt(r, l.width - 1 - x, y)).toBe(alphaAt(l, x, y));
      }
    }
  });
});

describe('P-D: Liste dili (2026-11-12)', () => {
  it('list_rows_are_label_plates_with_a_cover_crop_in_smithy: Demirhane liste satırı levha + mini kapak', () => {
    const tsx = readFileSync(resolve(process.cwd(), 'src/screens/Library.tsx'), 'utf8');
    expect(tsx).toContain("className={list ? 'bs-bk bs-plate' : 'bs-bk'}");
    expect(tsx).toContain('bs-lib-listhead bs-plate');
    const cover = ruleFor("html[data-style='smithy'] .bs-lib[data-mode='list'] .bs-bk-cover");
    expect(cover, 'mini kapak kuralı').not.toBeNull();
    // A 14x22 art-pixel cut, cover art 1:1 (40x60), no scaling.
    expect(artPx(cover?.width)).toBe(14);
    expect(artPx(cover?.height)).toBe(22);
    expect(cover?.['background-size']).toBe('calc(var(--bs-px) * 40) calc(var(--bs-px) * 60)');
    // Minimal List: the first column is not left empty; the same 14x22 cut is shown (no `background: none`).
    expect(ruleFor(".bs-lib[data-mode='list'] .bs-bk-cover")?.background).toBeUndefined();
    const minimalCover = rules.filter((rule) =>
      rule.selectors.includes("html[data-style='minimal'] .bs-lib[data-mode='list'] .bs-bk-cover"),
    );
    expect(minimalCover.some((rule) => rule.decls.background === 'none !important')).toBe(false);
    const minimal = minimalCover.find((rule) => 'width' in rule.decls);
    expect(artPx(minimal?.decls.width)).toBe(14);
    expect(artPx(minimal?.decls.height)).toBe(22);
  });

  it('notes_source_link_is_a_24px_target: kaynak bağlantısı en az 12 sanat pikseli', () => {
    const notes = parseRules(readCss('src/styles/notes.css'));
    expect(artPx(ruleFor('.bs-nt-src', notes)?.['min-height'])).toBe(12);
    expect(ruleFor('.bs-nt-src', notes)?.['text-decoration']).toBe('underline');
  });
});

describe('RC matrisi: %200 düzen kuralları (Notlar üst çubuğu, Defter dosya çubuğu, kitap kartı üç nokta)', () => {
  it('notes_top_bar_wraps_in_minimal_so_the_export_button_never_leaves_the_window', () => {
    const notes = parseRules(readCss('src/styles/notes.css'));
    const rule = notes.find((r) => r.selectors.includes("html[data-style='minimal'] .bs-nt-top"));
    expect(rule?.decls['flex-wrap']).toBe('wrap');
  });

  it('notebook_files_bar_drops_its_description_in_the_short_height_tier', () => {
    const notebook = parseRules(readCss('src/styles/notebook.css'));
    const rule = notebook.find((r) =>
      r.selectors.includes("html[data-height='short'] .bs-nb-files-text span"),
    );
    expect(rule?.decls.display).toBe('none');
  });

  it('book_card_more_glyph_is_bold_enough_to_read_as_three_dots', () => {
    const rule = rules.find((r) => r.selectors.includes('.bs-bk-more .bs-svg'));
    expect(rule?.decls.width).toBe('calc(var(--bs-px) * 9)');
  });
});

describe('RC matrisi: Atölye Sade başlık hizası', () => {
  it('workshop_minimal_top_has_no_extra_side_margin_on_top_of_the_topbar_padding', () => {
    const workshop = parseRules(readCss('src/styles/workshop.css'));
    const rule = workshop.find((r) =>
      r.selectors.includes("html[data-style='minimal'] .bs-wk-top"),
    );
    expect(rule?.decls.margin).toBe('0');
  });
});

describe('RC matrisi: Sade üst çubuk başlık hizası (İstatistik)', () => {
  it('minimal_page_tops_add_no_second_side_margin_on_top_of_the_topbar_padding', () => {
    const checks: Array<[string, string]> = [
      ['src/styles/stats.css', "html[data-style='minimal'] .bs-stats-top"],
    ];
    for (const [file, selector] of checks) {
      const rule = parseRules(readCss(file)).find((r) => r.selectors.includes(selector));
      expect(rule?.decls.margin, selector).toBe('0');
    }
  });
});

describe('RC matrisi: karşılama gövdesi kayar, eylem çubuğu içeriğin altında kalır', () => {
  it('onboarding_actions_sit_below_a_scrolling_body_in_the_short_height_tier: çubuk içerik kartlarını örtmez', () => {
    const onboarding = parseRules(readCss('src/styles/onboarding.css'));
    // (i) Scrolling body: `.bs-onb-body` flexes and scrolls vertically (content stays on its own row).
    const body = onboarding.find((r) => r.selectors.includes('.bs-onb-body'));
    expect(body, '.bs-onb-body kuralı bulunmalı').not.toBeNull();
    expect(body?.decls.flex).toBe('1 1 auto');
    expect(body?.decls['overflow-y']).toMatch(/^(auto|scroll)$/);
    // (ii) The action bar is NOT sticky: no `.bs-onb-acts` rule defines position: sticky.
    // (The old sticky bar covered the content cards at 200%; the bar is now a separate flex row outside the body.)
    const actsRules = onboarding.filter((r) =>
      r.selectors.some((selector) => /(^|[^\w-])\.bs-onb-acts(?![\w-])/.test(selector)),
    );
    expect(actsRules.length).toBeGreaterThan(0);
    for (const rule of actsRules) {
      expect(rule.decls.position, rule.selectors.join(', ')).not.toBe('sticky');
    }
    // (iii) Short-height layer: if there is a bar-specific rule that applies, otherwise the base rule.
    // In both cases the bar is not squashed: `flex: none` or `flex-shrink: 0`.
    const short = onboarding.find((r) =>
      r.selectors.includes("html[data-height='short'] .bs-onb-acts"),
    );
    const base = actsRules.find((rule) => rule.selectors.includes('.bs-onb-acts'));
    const bar = short ?? base;
    expect(bar, '.bs-onb-acts kuralı bulunmalı').toBeDefined();
    expect(
      bar?.decls.flex === 'none' || bar?.decls['flex-shrink'] === '0',
      'eylem çubuğu flex: none / flex-shrink: 0',
    ).toBe(true);
  });

  it('onboarding_scroll_area_leaves_room_for_the_dialog_frame_so_sticky_actions_are_not_clipped', () => {
    const onboarding = parseRules(readCss('src/styles/onboarding.css'));
    const rule = onboarding.find((r) => r.selectors.includes('.bs-onb-in'));
    expect(rule?.decls['max-height']).toContain('var(--bs-space-16)');
  });
});

describe('RC matrisi: Defter boş durum süsü kısa pencerede', () => {
  it('notebook_invite_art_is_dropped_in_the_short_height_tier_so_the_button_stays_in_view', () => {
    const notebook = parseRules(readCss('src/styles/notebook.css'));
    const rule = notebook.find((r) =>
      r.selectors.includes("html[data-height='short'] .bs-nb-invite-art"),
    );
    expect(rule?.decls.display).toBe('none');
  });

  it('notebook_invite_second_paragraph_is_dropped_in_the_short_height_tier_now_that_the_hub_tab_strip_takes_height', () => {
    const notebook = parseRules(readCss('src/styles/notebook.css'));
    const rule = notebook.find((r) =>
      r.selectors.includes("html[data-height='short'] .bs-nb-invite-diff"),
    );
    expect(rule?.decls.display).toBe('none');
  });
});
