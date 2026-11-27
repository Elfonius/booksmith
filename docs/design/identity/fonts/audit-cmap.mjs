#!/usr/bin/env node
// audit-cmap.mjs — audits the glyph coverage of candidate pixel fonts from the font file's cmap table.
// Usage: FONTKIT_DIR=<parent dir of the node_modules where fontkit is installed> node audit-cmap.mjs <font...>
// fontkit is not committed to the repo; it is installed outside the project, in a temporary directory (fontkit@2.0.4, MIT).
import { createRequire } from 'node:module';
import { basename } from 'node:path';
const dir = process.env.FONTKIT_DIR;
if (!dir) { console.error('FONTKIT_DIR gerekli'); process.exit(2); }
const fontkit = createRequire(dir.replace(/[\/]?$/, '/') + 'x.js')('fontkit');

const REQUIRED = [...'İıĞğŞşÇçÖöÜüâîû'];
const EXTRA = [...'ÄäßéèÂÎÛ’“”‘…–—₺€№'];
const files = process.argv.slice(2);
let bad = 0;
const rows = [];
for (const f of files) {
  const font = fontkit.openSync(f);
  const has = (ch) => font.hasGlyphForCodePoint(ch.codePointAt(0));
  const miss = REQUIRED.filter((c) => !has(c));
  const missExtra = EXTRA.filter((c) => !has(c));
  const digits = [...'0123456789'].every(has) && [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'].every(has);
  rows.push({ f: basename(f), name: font.fullName, upm: font.unitsPerEm, req: `${REQUIRED.length - miss.length}/${REQUIRED.length}`, miss: miss.join(' ') || '-', extraMiss: missExtra.join(' ') || '-', ascii: digits ? 'tam' : 'EKSİK', glyphs: font.numGlyphs });
  if (miss.length) bad++;
}
console.table(rows);
console.log(bad ? `${bad} aday zorunlu kümede eksik` : 'tüm adaylar zorunlu 15 glyph kümesini içeriyor');
