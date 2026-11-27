// axe-core runner (WCAG 2.2 AA). axe-core is a dev dependency only (MPL-2.0); it is not shipped with the product.
// The package is read as the file node_modules/axe-core/axe.min.js and injected into the page; the npm module is not imported into the page.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const AXE_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'node_modules',
  'axe-core',
  'axe.min.js',
);
export const DEFAULT_TAGS = ['wcag2a', 'wcag2aa', 'wcag22aa'];

/**
 * @typedef {{ id: string; impact: string | null; help: string; helpUrl: string; nodes: number; targets: string[] }} AxeViolation
 */

/**
 * axe scan of the app page. The app's CSP blocks inline scripts (`page.addScriptTag` is rejected and logs an
 * error to the console), so the axe source is run with `page.evaluate(source)` (Playwright sends it as CDP
 * `Runtime.evaluate`, which is not subject to the CSP). This is the only implementation.
 * `incomplete` results (need manual review, e.g. color contrast over a pixel-art background) are counted, not failed.
 * @param {import('playwright-core').Page} page
 * @param {{ tags?: string[]; axeFile?: string }} [o]
 * @returns {Promise<{ violations: AxeViolation[]; incomplete: AxeViolation[] }>}
 */
export async function runAxeInApp(page, { tags = DEFAULT_TAGS, axeFile = AXE_FILE } = {}) {
  if (!existsSync(axeFile)) {
    throw new Error(`axe-core not found (${axeFile}); run pnpm install at the repo root`);
  }
  await page.evaluate(readFileSync(axeFile, 'utf8'));
  return page.evaluate(async (runTags) => {
    const result = await window.axe.run(document, { runOnly: { type: 'tag', values: runTags } });
    const shape = (v) => ({
      id: v.id,
      impact: v.impact ?? null,
      help: v.help,
      helpUrl: v.helpUrl,
      nodes: v.nodes.length,
      targets: v.nodes.slice(0, 20).map((n) => n.target.join(' ')),
    });
    return { violations: result.violations.map(shape), incomplete: result.incomplete.map(shape) };
  }, tags);
}

/**
 * Reduces the violation list to a count and a list of ids.
 * @param {AxeViolation[] | { id: string }[]} violations
 * @returns {{ count: number; ids: string[] }}
 */
export function summarizeAxe(violations) {
  return { count: violations.length, ids: violations.map((v) => v.id) };
}
