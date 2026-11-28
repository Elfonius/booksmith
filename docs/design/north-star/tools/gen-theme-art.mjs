// Generator: theme-art.css (per-theme sprite URLs, registered <url> custom properties). No build at runtime;
// the output file lives in the repo. Source: ../identity/art-v2/{night,day,scenes}/ (relative path, no copying).
// Run: node docs/design/north-star/tools/gen-theme-art.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NAMES as READER_ICONS } from '../../identity/art-v2/tools/reader-icons.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const art = path.resolve(root, '../identity/art-v2');
const REL = '../identity/art-v2';

const NINE = { // order: CSS layers (corners on top, then edges, fill at the bottom); art/css layout is in app.css
  frame: ['tl', 'tr', 'bl', 'br', 't', 'b', 'l', 'r'],
  stitch: ['tl', 'tr', 'bl', 'br', 't', 'b', 'l', 'r'],
  btn: ['tl', 'tr', 'bl', 'br', 't', 'b', 'l', 'r', 'c'],
  'btn-hover': ['tl', 'tr', 'bl', 'br', 't', 'b', 'l', 'r', 'c'],
  label: ['tl', 'tr', 'bl', 'br', 't', 'b', 'l', 'r', 'c'],
  'label-hover': ['tl', 'tr', 'bl', 'br', 't', 'b', 'l', 'r', 'c'],
};
// The winter-night smithy scene (`--bs-art-scene-winter`: ambient.css, library.css) is GENERATED from here: a hand-added line
// would be deleted on every regeneration (it left an empty scene in the library/Workshop side panel). The base is the cat-less plate
// (`tools/scene-catless.py`) so the sleeping cat comes solely from the motion strip without doubling. Contract test: src/styles/art-tokens.test.ts.
const SCENES = {
  night: { 'scene-diorama': 'diorama-library-night-1x', 'scene-empty': 'empty-library-night-1x', 'scene-reader-strip': 'reader-strip-night-1x', 'scene-winter': 'winter-smithy-plate-night-1x' },
  day: { 'scene-diorama': 'library-day2-1x', 'scene-empty': 'empty-library-day-1x', 'scene-reader-strip': 'reader-strip-day-1x', 'scene-winter': 'winter-smithy-plate-day-1x' },
};
const used = new Set(Object.entries(NINE).flatMap(([n, ps]) => ps.map((p) => `${n}-${p}`)));
const files = (th) => fs.readdirSync(path.join(art, th)).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4));
const readerIcon = new Set(READER_ICONS.map((n) => `icon-${n}`));   // reader icons go to reader-art.css (gen-reader-art.mjs)
const singles = files('night').filter((n) => !used.has(n) && !readerIcon.has(n) && !n.startsWith('menu-')).sort(); // menu-* are in gen-reader-art.mjs
for (const n of singles) if (!fs.existsSync(path.join(art, 'day', n + '.png'))) throw new Error('day eksik: ' + n);
for (const [n, ps] of Object.entries(NINE)) for (const p of ps) for (const th of ['night', 'day']) if (!fs.existsSync(path.join(art, th, `${n}-${p}.png`))) throw new Error(`eksik: ${th}/${n}-${p}`);

const singleNames = [...singles, ...Object.keys(SCENES.night)];
let out = `/* theme-art.css — GENERATED FILE (tools/gen-theme-art.mjs). Do not edit by hand.
   Per-theme sprite URLs as CSS variables: components use only var(--bs-art-*).
   The variables are registered as <url> with @property: the URL is resolved relative to this file (the right path even if the view CSS is under views/).
   There are no sprites in the Minimal theme: the variables stay empty (initial) and Minimal component rules do not use sprite layers. */\n`;
for (const n of singleNames) out += `@property --bs-art-${n}{syntax:'<url> | none';inherits:true;initial-value:none}\n`;
for (const n of Object.keys(NINE)) out += `@property --bs-art-${n}{syntax:'<url>#';inherits:true;initial-value:url("data:,")}\n`;
out += '\n';
for (const [th, sel] of [['night', 'smithy-night'], ['day', 'smithy-day']]) {
  out += `:root[data-theme="${sel}"]{\n`;
  for (const n of singles) out += `  --bs-art-${n}:url(${REL}/${th}/${n}.png);\n`;
  for (const [n, f] of Object.entries(SCENES[th])) out += `  --bs-art-${n}:url(${REL}/scenes/${f}.png);\n`;
  for (const [n, ps] of Object.entries(NINE)) out += `  --bs-art-${n}:${ps.map((p) => `url(${REL}/${th}/${n}-${p}.png)`).join(',')};\n`;
  out += '}\n';
}
// default (no attribute) = Smithy Day, the same rule as tokens.css
out = out.replace(':root[data-theme="smithy-day"]{', ':root,:root[data-theme="smithy-day"]{');
fs.writeFileSync(path.join(root, 'theme-art.css'), out);
console.log('theme-art.css', out.length, 'bayt;', singleNames.length, 'tekil +', Object.keys(NINE).length, 'dilimli');
