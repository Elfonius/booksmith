// build.mjs — proof screenshots of the Minimal ("Sade") theme (identity pack v2).
// Usage: node build.mjs [filter]   (e.g. "minimal-dark-reader")
// Environment: playwright-core installed in a temp directory (shared with other explorations); Chromium
// headless shell from the ms-playwright cache (no Edge). No network is used.
// Canvas 1440x900 CSS px; at 125% deviceScaleFactor is 1.25 (1800x1125 device pixels), --bs-px is rewritten by the
// in-page script as round(2·dpr)/dpr.
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '..');
const TEMP = process.env.TEMP || process.env.TMPDIR || '/tmp';
const LOCAL = process.env.LOCALAPPDATA || '';
const require = createRequire(join(TEMP, 'claude/booksmith-explore-b/package.json'));
const { chromium } = require('playwright-core');
const CHROME = join(LOCAL, 'ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-win64/chrome-headless-shell.exe');
if (!existsSync(CHROME)) throw new Error('Chromium headless shell bulunamadı: ' + CHROME);

const VIEW = { width: 1440, height: 900 };
// [theme, screen, reading theme]
const SHOTS = [
  ['minimal-light', 'library', 'paper'],
  ['minimal-dark', 'library', 'dark'],
  ['minimal-light', 'reader', 'paper'],
  ['minimal-dark', 'reader', 'dark'],
];
const DPRS = [[1, '100'], [1.25, '125']];
const filter = process.argv[2] || '';

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ executablePath: CHROME, ignoreDefaultArgs: ['--hide-scrollbars'] });
const url = pathToFileURL(join(here, 'sade.html')).href;
for (const [dsf, tag] of DPRS) {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: dsf, locale: 'tr-TR' });
  for (const [theme, screen, reading] of SHOTS) {
    const name = `${theme}-${screen}-${tag}`;
    if (filter && !name.includes(filter)) continue;
    const page = await ctx.newPage();
    await page.goto(url);
    await page.evaluate(([t, s, r]) => {
      document.documentElement.dataset.theme = t;
      document.documentElement.dataset.screen = s;
      document.getElementById('stage').dataset.readingTheme = r;
    }, [theme, screen, reading]);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    const file = join(outDir, name + '.png');
    await page.screenshot({ path: file });
    console.log('yazıldı', name + '.png', `(dsf ${dsf})`);
    await page.close();
  }
  await ctx.close();
}
await browser.close();
