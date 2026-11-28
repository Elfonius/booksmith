/**
 * Art token contract: every name that uses `var(--bs-art-<name>)` must exist in the GENERATED CSS (`art.css` /
 * `reader-art.css`; source `north-star/tools/gen-theme-art.mjs` and `gen-reader-art.mjs`) with both an `@property` and
 * day and night definitions. Reason: `--bs-art-scene-winter` had been added by hand to `theme-art.css`; since the generator
 * did not produce it, the next `pnpm sync:art` deleted the line and the winter scene (Workshop + library side panel) SILENTLY
 * stayed empty (token undefined -> `background-image: none`). This test catches that silent breakage.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
};
const read = (file: string): string => readFileSync(resolve(root, file), 'utf8');

const generated = `${read('src/styles/art.css')}\n${read('src/styles/reader-art.css')}`;
const isGenerated = (file: string): boolean =>
  /(^|[\\/])styles[\\/](art|reader-art)\.css$/.test(file);

const used = new Map<string, string>();
for (const file of walk(resolve(root, 'src'))) {
  if (!/\.(css|tsx?)$/.test(file) || isGenerated(file) || /\.test\.tsx?$/.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/var\(--bs-art-([a-z0-9-]+)/g)) {
    const name = match[1] ?? '';
    if (!used.has(name)) used.set(name, file.slice(root.length + 1));
  }
}

describe('sanat token sözleşmesi', () => {
  it('finds_the_art_tokens_in_use', () => {
    expect(used.size).toBeGreaterThan(40);
    expect(used.has('scene-winter')).toBe(true);
  });

  it('every_used_art_token_is_defined_in_generated_css', () => {
    const problems: string[] = [];
    // Definition = `--bs-art-<name>:` (theme-dependent sprites day + night, shared ones once under `:root`). For sliced sets (`frame`, `btn`...) and dynamic prefixes
    // (`prop-${id}`, `ember-${n}`) a name or prefix match is looked for.
    const definitions = (name: string): number => {
      const exact = generated.split(`--bs-art-${name}:`).length - 1;
      if (exact > 0 || !name.endsWith('-')) return exact;
      return generated.split(`--bs-art-${name}`).length - 1;
    };
    for (const [name, file] of used) {
      if (definitions(name) < 1)
        problems.push(`${name}: üretilmiş CSS'te tanım yok (kullanım: ${file})`);
    }
    expect(problems).toEqual([]);
  });

  it('the_winter_scene_points_at_the_real_day_and_night_files', () => {
    // Live scene uses the cat-less base plate so the cat comes solely from the motion strip.
    expect(generated).toContain(
      '--bs-art-scene-winter:url(/art/scenes/winter-smithy-plate-day-1x.png)',
    );
    expect(generated).toContain(
      '--bs-art-scene-winter:url(/art/scenes/winter-smithy-plate-night-1x.png)',
    );
    for (const file of ['winter-smithy-plate-day-1x.png', 'winter-smithy-plate-night-1x.png']) {
      expect(statSync(resolve(root, 'public/art/scenes', file)).size).toBeGreaterThan(1000);
    }
  });
});
