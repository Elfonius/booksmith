#!/usr/bin/env node
// Synthetic TXT/MD generator (the pattern for adding a format). Dependency-free Node.
// Usage: node scripts/corpus/generate-text.mjs --out <dir> [--profile <id>|all]
// Synthetic content only: no personal files, no copyrighted text and no external resources.
// The same profile produces the same bytes (no timestamp/randomness).
//
// Profiles:
//   synthetic-text-tr.txt       UTF-8 with Turkish characters (I/İ/ı/ş/ğ)
//   synthetic-text-utf16.txt    UTF-16 LE BOM, with Turkish characters
//   synthetic-text-long.txt     >= 2 MiB plain text (pagination/search load)
//   synthetic-text-hostile.md   script/onerror/javascript/iframe + image (security test)
//   synthetic-text-headings.md  H1 + subheadings (table of contents/metadata test)

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const GENERATOR = 'scripts/corpus/generate-text.mjs';
export const PROFILES = [
  'synthetic-text-tr.txt',
  'synthetic-text-utf16.txt',
  'synthetic-text-long.txt',
  'synthetic-text-hostile.md',
  'synthetic-text-headings.md',
];

const TURKISH = [
  'Işık, İstanbul’un dar sokaklarında ılık bir akşam bıraktı.',
  'Şiir, ğ ile başlayan sözcükleri bile nazikçe taşır.',
  'İĞŞÇÖÜ harfleri bu sentetik metnin sınamasıdır.',
].join('\n\n');

const LONG_PARAGRAPH =
  'Uzun metin, sayfalama ve arama davranışını ölçmek için tekrarlanır. ' +
  'Her paragraf deterministiktir; rastgelelik ve zaman damgası yoktur.\n\n';

export function contentFor(profile) {
  switch (profile) {
    case 'synthetic-text-tr.txt':
      return Buffer.from(`${TURKISH}\n`, 'utf8');
    case 'synthetic-text-utf16.txt': {
      // UTF-16 LE + BOM; the text keeps the Turkish characters.
      const text = 'İstanbul ışık İĞŞ\n\nİkinci paragraf.\n';
      const body = Buffer.from(text, 'utf16le');
      return Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
    }
    case 'synthetic-text-long.txt': {
      const target = 2 * 1024 * 1024;
      const paragraphBytes = Buffer.byteLength(LONG_PARAGRAPH, 'utf8');
      const count = Math.ceil(target / paragraphBytes);
      // A single `join`: no O(n^2) string concatenation, generation is fast and deterministic.
      return Buffer.from(LONG_PARAGRAPH.repeat(count), 'utf8');
    }
    case 'synthetic-text-hostile.md':
      return Buffer.from(
        [
          '# Zararlı örnek',
          '',
          '<script>alert(1)</script>',
          '',
          '<img src=x onerror="alert(2)">',
          '',
          '[bağlantı](javascript:alert(3))',
          '',
          '<iframe src="https://evil.example/x"></iframe>',
          '',
          '![alt metin](http://evil.example/x.png)',
          '',
          'Metin gövdesi.',
          '',
        ].join('\n'),
        'utf8',
      );
    case 'synthetic-text-headings.md':
      return Buffer.from(
        [
          '# Kızıl Haritacı',
          '',
          'Giriş paragrafı.',
          '',
          '## Birinci bölüm',
          '',
          'Metin.',
          '',
          '### Alt başlık',
          '',
          'Daha fazla metin.',
          '',
          '```',
          '# kod içinde başlık değil',
          '```',
          '',
        ].join('\n'),
        'utf8',
      );
    default:
      throw new Error(`bilinmeyen profil: ${profile}`);
  }
}

export function generateText(opts) {
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const ids = opts.profile === undefined || opts.profile === 'all' ? PROFILES : [opts.profile];
  return ids.map((id) => {
    const file = path.join(outDir, id);
    fs.writeFileSync(file, contentFor(id));
    return file;
  });
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') opts.outDir = argv[(i += 1)];
    else if (argv[i] === '--profile') opts.profile = argv[(i += 1)];
    else throw new Error(`bilinmeyen bayrak: ${argv[i]}`);
  }
  if (!opts.outDir) throw new Error('--out gerekli');
  return opts;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const file of generateText(parseArgs(process.argv.slice(2)))) console.log(file);
}
