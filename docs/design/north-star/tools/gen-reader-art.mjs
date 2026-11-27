// Generator: reader-art.css (reader 16×16 multi-color icon sprites, per-theme URL tokens).
// Source: ../identity/art-v2/tools/reader-icons.mjs (grids) and art-v2/{night,day}/icon-<name>.png.
// Separate from theme-art.css (gen-theme-art.mjs skips the reader icons): the two generators do not overwrite each other's output.
// Run: node docs/design/north-star/tools/gen-reader-art.mjs   (then: pnpm sync:art)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NAMES } from '../../identity/art-v2/tools/reader-icons.mjs';
import { NAMES as HL_UL } from '../../identity/art-v2/tools/build-hl-patterns.mjs';
import { NAMES as WORKSHOP_SPRITES, PROPS as WORKSHOP_PROPS } from '../../identity/art-v2/tools/workshop-sprites.mjs';
import { NAMES as COVER_SKIN } from '../../identity/art-v2/tools/cover-skin.mjs';
import { NAMES as MENU_ICONS } from '../../identity/art-v2/tools/menu-icons.mjs';
import { NAMES as SEALS } from '../../identity/art-v2/tools/seal-icons.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const art = path.resolve(root, '../identity/art-v2');
const REL = '../identity/art-v2';

/* Reader dividers: a single token for the stitch strip pieces (the t/l pieces of the registered 9-slice set). */
const EXTRA = { 'stitch-h': 'stitch-t', 'stitch-v': 'stitch-l' };
for (const name of WORKSHOP_SPRITES) {
  for (const th of ['night', 'day']) {
    if (!fs.existsSync(path.join(art, th, `${name}.png`))) throw new Error(`eksik: ${th}/${name}.png (node art-v2/tools/build-workshop-sprites.mjs)`);
  }
}
for (const name of MENU_ICONS) {
  for (const th of ['night', 'day']) {
    if (!fs.existsSync(path.join(art, th, `${name}.png`))) throw new Error(`eksik: ${th}/${name}.png (node art-v2/tools/build-menu-icons.mjs)`);
  }
}
for (const name of SEALS) {
  for (const th of ['night', 'day']) {
    if (!fs.existsSync(path.join(art, th, `${name}.png`))) throw new Error(`eksik: ${th}/${name}.png (node art-v2/tools/build-seal-icons.mjs)`);
  }
}
for (const name of NAMES) {
  for (const th of ['night', 'day']) {
    if (!fs.existsSync(path.join(art, th, `icon-${name}.png`))) throw new Error(`eksik: ${th}/icon-${name}.png (node art-v2/tools/build-reader-icons.mjs)`);
  }
}
let out = `/* reader-art.css — GENERATED FILE (tools/gen-reader-art.mjs). Do not edit by hand.
   16×16 multi-color icon sprites for the reader toolbar and panel tabs: per-theme URL tokens.
   Same language as the sidebar sprites (theme-art.css \`--bs-art-icon-*\`); names do not collide. There are no sprites in the Minimal theme. */\n`;
for (const n of NAMES) out += `@property --bs-art-icon-${n}{syntax:'<url> | none';inherits:true;initial-value:none}\n`;
for (const n of HL_UL) out += `@property --bs-art-hl-ul-${n}{syntax:'<url> | none';inherits:true;initial-value:none}\n`;
for (const n of Object.keys(EXTRA)) out += `@property --bs-art-${n}{syntax:'<url> | none';inherits:true;initial-value:none}\n`;
/* Workshop: 12x12 seal (per theme) and item shelf sprites (theme independent). */
for (const n of WORKSHOP_SPRITES) out += `@property --bs-art-${n}{syntax:'<url> | none';inherits:true;initial-value:none}\n`;
/* Cover binding skin: 40x60 transparent leather layer (per theme; Smithy only). */
for (const n of COVER_SKIN) out += `@property --bs-art-${n}{syntax:'<url> | none';inherits:true;initial-value:none}
`;
/* Menu icons: 12x12 multi-color, per theme (`menu-open` ... `menu-info`). */
for (const n of MENU_ICONS) out += `@property --bs-art-${n}{syntax:'<url> | none';inherits:true;initial-value:none}
`;
/* About seals: 24x24 multi-color, per theme (`seal-local`, `seal-offline`, `seal-yours`). */
for (const n of SEALS) out += `@property --bs-art-${n}{syntax:'<url> | none';inherits:true;initial-value:none}
`;
for (const n of WORKSHOP_PROPS) out += `@property --bs-art-prop-${n}{syntax:'<url> | none';inherits:true;initial-value:none}\n`;
out += '\n';
for (const [th, sel] of [['night', 'smithy-night'], ['day', 'smithy-day']]) {
  out += `:root[data-theme="${sel}"]{\n`;
  for (const n of NAMES) out += `  --bs-art-icon-${n}:url(${REL}/${th}/icon-${n}.png);\n`;
  for (const [n, f] of Object.entries(EXTRA)) out += `  --bs-art-${n}:url(${REL}/${th}/${f}.png);\n`;
  for (const n of WORKSHOP_SPRITES) out += `  --bs-art-${n}:url(${REL}/${th}/${n}.png);\n`;
  for (const n of COVER_SKIN) out += `  --bs-art-${n}:url(${REL}/${th}/${n}.png);\n`;
  for (const n of MENU_ICONS) out += `  --bs-art-${n}:url(${REL}/${th}/${n}.png);\n`;
  out += '}\n';
}
out = out.replace(':root[data-theme="smithy-day"]{', ':root,:root[data-theme="smithy-day"]{');
/* Highlight underline masks: theme independent; also visible in Minimal (shape is an accessibility cue). */
out += ':root{\n';
for (const n of HL_UL) out += `  --bs-art-hl-ul-${n}:url(${REL}/common/hl/ul-${n}.png);\n`;
for (const n of WORKSHOP_PROPS) out += `  --bs-art-prop-${n}:url(${REL}/common/props/${n}.png);\n`;
out += '}\n';
fs.writeFileSync(path.join(root, 'reader-art.css'), out);
console.log('reader-art.css', out.length, 'bayt;', NAMES.length, 'simge +', Object.keys(EXTRA).length, 'ayraç +', HL_UL.length, 'alt çizgi maskesi');
