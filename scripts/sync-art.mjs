#!/usr/bin/env node
/*
 * sync-art.mjs — copies the identity pack v2 assets into the product.
 *
 * The single source of truth is under `docs/design/identity/`; `public/art/**`,
 * `public/fonts/**` and `src/styles/art.css` are GENERATED copies. The script is
 * idempotent: a file with identical bytes is not rewritten, only reported.
 *
 * Why a copy: Vite serves `public/` as is in the build; the product
 * CSS uses the fixed `/art/...` and `/fonts/...` paths. This way CSS variables carrying `url()`
 * resolve to the same place whichever style file uses them (no relative-path fragility).
 *
 * The source set is not made up:
 *  - Theme sprites: every `../identity/art-v2/<path>` reference that appears in
 *    `docs/design/north-star/theme-art.css` (the single list of truth).
 *  - Reader icons: 16x16 multi-color `art-v2/{day,night}/icon-<name>.png`
 *    (the source grids are `art-v2/tools/reader-icons.mjs`; the list is read from there) + the generated token
 *    file `north-star/reader-art.css` -> `src/styles/reader-art.css`. The old 12x12
 *    `currentColor` mask family was dropped.
 *  - Covers: the 24 text-free covers the prototype uses + the 8 spare covers under `covers/spare/`
 *    (files are not moved; the source path is kept) + the 2026-11-28 Codex sheets:
 *    16 article, 8 comic and 8 scenic covers.
 *  - Scenes: diorama + empty library + reader strip, night and day.
 *  - Minimal Workshop item line icons: `art-v2/common/mono/mono-<item>.{svg,png}`, 10 items.
 *  - The Apprentice mascot: `art-v2/mascot/mascot-<pose>.png` (6 poses).
 *  - Fonts: the five files defined in the product `fonts.css` + the OFL licenses
 *    (the license text is mandatory on redistribution).
 *
 * Usage: `node scripts/sync-art.mjs [--check]`
 *   --check  writes nothing; exits 1 if the target is out of date.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { NAMES as READER_ICON_NAMES } from '../docs/design/identity/art-v2/tools/reader-icons.mjs';
import { NAMES as HL_UL_NAMES } from '../docs/design/identity/art-v2/tools/build-hl-patterns.mjs';
import {
  NAMES as WORKSHOP_SPRITE_NAMES,
  PROPS as WORKSHOP_PROPS,
} from '../docs/design/identity/art-v2/tools/workshop-sprites.mjs';
import { NAMES as COVER_SKIN_NAMES } from '../docs/design/identity/art-v2/tools/cover-skin.mjs';
import { NAMES as MENU_ICON_NAMES } from '../docs/design/identity/art-v2/tools/menu-icons.mjs';
import { NAMES as SEAL_NAMES } from '../docs/design/identity/art-v2/tools/seal-icons.mjs';
import { NAMES as MONO_NAMES } from '../docs/design/identity/art-v2/tools/mono-icons.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IDENTITY = join(ROOT, 'docs', 'design', 'identity');
const ART_SRC = join(IDENTITY, 'art-v2');
const THEME_ART_CSS = join(ROOT, 'docs', 'design', 'north-star', 'theme-art.css');
const PUBLIC_ART = join(ROOT, 'public', 'art');
const PUBLIC_FONTS = join(ROOT, 'public', 'fonts');
const ART_CSS_OUT = join(ROOT, 'src', 'styles', 'art.css');
const READER_ART_CSS = join(ROOT, 'docs', 'design', 'north-star', 'reader-art.css');
const READER_ART_CSS_OUT = join(ROOT, 'src', 'styles', 'reader-art.css');

const checkOnly = process.argv.includes('--check');

/** The 24 text-free covers used in the prototype (the first 24 of content.js COVER_POOL). */
const COVERS = [
  'classicA-1', 'classicA-2', 'classicA-3', 'classicA-4', 'classicA-5', 'classicA-6', 'classicA-7',
  'classicA-8', 'classicB-1', 'classicB-2', 'classicB-3', 'classicB-4', 'classicB-5', 'classicB-6',
  'classicB-7', 'graphic-1', 'graphic-2', 'graphic-3', 'graphic-4', 'graphic-5', 'scenic-1',
  'scenic-2', 'scenic-3', 'scenic-4',
].map((name) => `covers/${name}.png`);

/** The 8 spare covers under `covers/spare/`: taken into the product pool, kept in the source. */
const SPARE_COVERS = [
  'classicB-8',
  'graphic-6',
  'graphic-7',
  'graphic-8',
  'scenic-5',
  'scenic-6',
  'scenic-7',
  'scenic-8',
].map((name) => `covers/spare/${name}.png`);

/**
 * New covers produced with Codex: 40x60, 28 colors.
 * Source: under `covers/`; the pool choice by format is in `src/screens/libraryData.ts`.
 */
const NEW_COVERS = [
  'scenic-9',
  'scenic-10',
  'scenic-11',
  'scenic-12',
  'graphic-9',
  'classicA-9',
  'classicA-10',
].map((name) => `covers/${name}.png`);

/**
 * Smithy front covers with leather/cloth binding (Codex, 2 contact sheets x 8):
 * 40x60, 28 colors. A plain front cover; the spine and corners come with the `cover-skin` overlay.
 */
const SMITHY_COVERS = Array.from({ length: 16 }, (_, index) => `covers/smithy-${index + 1}.png`);

/**
 * The 2026-11-28 Codex sheets (4x2, gray background) reduced with the same pipeline to
 * 40x60, 28 colors, no dither: two article sheets, one comic sheet and one book sheet.
 * On the book sheet the drawn frame was cropped away; the app adds its own leather/brass
 * cover skin. Numbering continues from the largest existing file, so there is no collision.
 */
const ARTICLE_COVERS = Array.from({ length: 16 }, (_, index) => `covers/article-${index + 1}.png`);
const COMIC_COVERS = Array.from({ length: 8 }, (_, index) => `covers/graphic-${index + 10}.png`);
const SCENIC_COVERS = Array.from({ length: 8 }, (_, index) => `covers/scenic-${index + 13}.png`);

/**
 * The product's cover pool: the existing 24 + spare 8 + new 7 + Smithy 16 + 16 article
 * + 8 comic + 8 scenic; the target path is the source-relative path.
 */
const COVER_POOL = [
  ...COVERS,
  ...SPARE_COVERS,
  ...NEW_COVERS,
  ...SMITHY_COVERS,
  ...ARTICLE_COVERS,
  ...COMIC_COVERS,
  ...SCENIC_COVERS,
];

/** Empty-state scenes (80x80, transparent): Notes, Bookmarks, Collections, Statistics. */
const EMPTY_SPRITES = [
  'common/empty/empty-notes.png',
  'common/empty/empty-bookmarks.png',
  'common/empty/empty-collections.png',
  'common/empty/empty-stats.png',
];

/** Animation strips (192x48, 4 frames horizontal; frame = 48x48). Decorative only. */
const ANIM_STRIPS = [
  'common/anim/anim-lantern.png',
  'common/anim/anim-hearth.png',
  'common/anim/anim-cat.png',
];

/** Diorama, empty state and reader strip (night + day). */
const SCENES = [
  'scenes/diorama-library-night-1x.png',
  'scenes/library-day2-1x.png',
  'scenes/empty-library-night-1x.png',
  'scenes/empty-library-day-1x.png',
  'scenes/reader-strip-night-1x.png',
  'scenes/reader-strip-day-1x.png',
  // The winter-night blacksmith house (a Codex base + a script-derived day version + fire/lantern difference strips).
  'scenes/winter-smithy-night-1x.png',
  'scenes/winter-smithy-day-1x.png',
  // Cat-less base plates: rendered by the live scene so the cat comes solely from the motion strip (tools/scene-catless.py).
  'scenes/winter-smithy-plate-night-1x.png',
  'scenes/winter-smithy-plate-day-1x.png',
  'scenes/winter-smithy-fire-strip.png',
  'scenes/winter-smithy-lantern-strip.png',
  // Room > Workshop motion layers: a cat (night/day) and mug steam downsampled to 8 frames from Codex contact strips.
  // The raw strips are not in the repo; the generator is `tools/scene-strips.py`.
  'scenes/winter-smithy-cat-night-strip.png',
  'scenes/winter-smithy-cat-day-strip.png',
  'scenes/winter-smithy-steam-strip.png',
];

/** Reader icons: day and night PNG; the grid source is `art-v2/tools/reader-icons.mjs`. */
const READER_ICONS = READER_ICON_NAMES.flatMap((name) => [
  `day/icon-${name}.png`,
  `night/icon-${name}.png`,
]);

/** Highlight underline masks: 5 theme-independent patterns; the grid source is `art-v2/tools/build-hl-patterns.mjs`. */
const HL_PATTERNS = HL_UL_NAMES.map((name) => `common/hl/ul-${name}.png`);

/** Workshop: a 12x12 seal (day/night; source `art-v2/tools/workshop-sprites.mjs`) and item shelf sprites (`common/props`). */
const WORKSHOP_ART = [
  ...WORKSHOP_SPRITE_NAMES.flatMap((name) => [`day/${name}.png`, `night/${name}.png`]),
  ...WORKSHOP_PROPS.map((name) => `common/props/${name}.png`),
];

/** Cover binding overlay: a 40x60 transparent leather layer, day/night; source `art-v2/tools/cover-skin.mjs`. */
const COVER_SKIN_ART = COVER_SKIN_NAMES.flatMap((name) => [`day/${name}.png`, `night/${name}.png`]);

/** Menu icons: 12x12 multi-color, day/night; source `art-v2/tools/menu-icons.mjs`. */
const MENU_ICON_ART = MENU_ICON_NAMES.flatMap((name) => [`day/${name}.png`, `night/${name}.png`]);

/** About seals: 24x24 multi-color, day/night; source `art-v2/tools/seal-icons.mjs`. */
const SEAL_ART = SEAL_NAMES.flatMap((name) => [`day/${name}.png`, `night/${name}.png`]);

/**
 * Minimal Workshop item icons: 16x16 single-color line, `currentColor`; each item `.svg` + `.png` (mask).
 * Source: `art-v2/tools/mono-icons.mjs` (generator `build-mono-icons.mjs`); no token, the component uses `/art/common/mono/<name>.svg|png`.
 */
const MONO_ART = MONO_NAMES.flatMap((name) => [`common/mono/${name}.svg`, `common/mono/${name}.png`]);

/**
 * The Apprentice mascot: 6 poses, 64x64, binary alpha, <= 32 colors, the same file for day/night.
 * Source: `art-v2/mascot/` (generator `art-v2/tools/build-mascot.py`); the poses are the same list as `mascot/palette.json`.
 */
const MASCOT_POSES = ['idle', 'thinking', 'speaking', 'reading', 'sleeping', 'waving'];
const MASCOT_ART = MASCOT_POSES.map((pose) => `mascot/mascot-${pose}.png`);

/** The files defined in `src/styles/fonts.css` + the OFL license texts. */
const FONTS = [
  'InterVariable.woff2',
  'SourceSerif4-Regular.woff2',
  'SourceSerif4-It.woff2',
  'SourceSerif4-Semibold.woff2',
  'Tiny5-Regular.woff2',
  'Inter-OFL.txt',
  'SourceSerif4-OFL.md',
  'Tiny5-OFL.txt',
];

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function toPosix(path) {
  return path.split('\\').join('/');
}

/** All art-v2 references in theme-art.css (the single sprite list of truth). */
function spriteList() {
  const css = readFileSync(THEME_ART_CSS, 'utf8');
  const found = new Set();
  for (const match of css.matchAll(/url\(\.\.\/identity\/art-v2\/([^)]+)\)/g)) {
    found.add(match[1]);
  }
  return [...found].sort();
}

const stats = { copied: 0, unchanged: 0, bytes: 0 };
const copiedFiles = [];
const unchangedFiles = [];
/** The unique art path that was copied (for report counts). */
const artPaths = new Set();

function place(sourcePath, targetPath, artRel) {
  const bytes = readFileSync(sourcePath);
  if (artRel !== undefined) artPaths.add(artRel);
  if (existsSync(targetPath)) {
    const current = readFileSync(targetPath);
    if (sha256(current) === sha256(bytes)) {
      stats.unchanged += 1;
      unchangedFiles.push(toPosix(relative(ROOT, targetPath)));
      return;
    }
  }
  if (checkOnly) {
    throw new Error(`out of date: ${toPosix(relative(ROOT, targetPath))}`);
  }
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, bytes);
  stats.copied += 1;
  stats.bytes += bytes.length;
  copiedFiles.push(toPosix(relative(ROOT, targetPath)));
}

/** The generated CSS copy: only the `../identity/art-v2/` path prefix becomes `/art/`. */
function writeGeneratedCss({ source, target, header }) {
  const body = readFileSync(source, 'utf8').replace(/\.\.\/identity\/art-v2\//g, '/art/');
  const out = `${header}${body}`;
  if (existsSync(target) && readFileSync(target, 'utf8') === out) {
    stats.unchanged += 1;
    unchangedFiles.push(toPosix(relative(ROOT, target)));
    return;
  }
  if (checkOnly) {
    throw new Error(`out of date: ${toPosix(relative(ROOT, target))}`);
  }
  writeFileSync(target, out);
  stats.copied += 1;
  stats.bytes += Buffer.byteLength(out);
  copiedFiles.push(toPosix(relative(ROOT, target)));
}

/** `theme-art.css` -> `src/styles/art.css`. */
function writeArtCss() {
  writeGeneratedCss({
    source: THEME_ART_CSS,
    target: ART_CSS_OUT,
    header: [
      '/* art.css — GENERATED FILE (scripts/sync-art.mjs). Do not edit by hand.',
      ' * Source: docs/design/north-star/theme-art.css; assets docs/design/identity/art-v2/.',
      ' * Only difference: the relative `../identity/art-v2/...` paths are rewritten to the',
      ' * `/art/...` paths the product serves. If a new sprite is needed, add it to the theme identity pack first.',
      ' */',
      '',
    ].join('\n'),
  });
}

/** `reader-art.css` -> `src/styles/reader-art.css` (reader icon tokens). */
function writeReaderArtCss() {
  writeGeneratedCss({
    source: READER_ART_CSS,
    target: READER_ART_CSS_OUT,
    header: [
      '/* reader-art.css — GENERATED FILE (scripts/sync-art.mjs). Do not edit by hand.',
      ' * Source: docs/design/north-star/reader-art.css (tools/gen-reader-art.mjs); icons art-v2/.',
      ' * Path prefix `../identity/art-v2/` -> `/art/`. Reader style rules: src/styles/reader.css.',
      ' */',
      '',
    ].join('\n'),
  });
}

try {
  // A single list: sprite references also include the scenes; covers/scenes/icons are still
  // listed explicitly so that a new asset does not slip through when it is added.
  const art = [
    ...new Set([...spriteList(), ...COVER_POOL, ...SCENES, ...READER_ICONS, ...HL_PATTERNS, ...WORKSHOP_ART, ...COVER_SKIN_ART, ...MENU_ICON_ART, ...SEAL_ART, ...EMPTY_SPRITES, ...ANIM_STRIPS, ...MASCOT_ART, ...MONO_ART]),
  ].sort();
  for (const rel of art) {
    place(join(ART_SRC, rel), join(PUBLIC_ART, rel), rel);
  }
  for (const name of FONTS) {
    place(join(IDENTITY, 'fonts', name), join(PUBLIC_FONTS, name));
  }
  writeArtCss();
  writeReaderArtCss();
} catch (error) {
  console.error(`sync-art: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const artCount = artPaths.size;
const listed = copiedFiles.length + unchangedFiles.length;
console.log(
  `${checkOnly ? 'sync-art --check' : 'sync-art'}: ${listed} dosya ` +
    `(${artCount} sanat varlığı: night/day sprite'ları + ${COVER_POOL.length} kapak + ` +
    `${SCENES.length} sahne + ${READER_ICONS.length} okuyucu simgesi; ${FONTS.length} yazı tipi/lisans; 2 üretilen CSS)`,
);
console.log(`  yazıldı: ${stats.copied}, değişmedi: ${stats.unchanged}, ${stats.bytes} bayt`);
for (const file of copiedFiles) console.log(`  + ${file}`);
