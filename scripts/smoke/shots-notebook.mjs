#!/usr/bin/env node
/*
 * shots-notebook.mjs — Notebook and Settings/Apprentice screenshots (mock IPC, dist/).
 *
 * What it does: opens the built product with `vite preview`; captures the Notebook in four themes x languages,
 * the page/menu/forget/suggestion flows, 125% and a narrow window, the empty state; in Settings it captures
 * the Apprentice section. Writes console errors/warnings and external requests to the report.
 *
 * Usage: node scripts/smoke/shots-notebook.mjs
 * Output: BS_SHOTS_OUT or %TEMP%\bs-notebook (PNGs + report.json).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchHeadless } from '../lib/browser.mjs';
import { startPreview } from '../lib/preview.mjs';
import { settle } from '../lib/shots.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const OUT = process.env.BS_SHOTS_OUT ?? join(process.env.TEMP ?? '.', 'bs-notebook');
const PORT = 4319;
const BASE = `http://127.0.0.1:${PORT}/`;

mkdirSync(OUT, { recursive: true });

/** Collected evidence: screenshot names, step errors, console and external requests. */
const shots = [];
const failures = [];
const issues = [];
const foreign = [];

let browser = null;
let preview = null;

/** Only the first line of an error message goes into the report. */
function firstLine(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(/\r?\n/)[0] ?? message;
}

/**
 * Opens a new context + page; collects console errors/warnings, pageerror and external requests.
 * Starts with `query` (?view=...); settles before the screenshot.
 */
async function open(query, size = { width: 1440, height: 900, dsf: 1 }) {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.dsf,
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  page.on('console', (message) => {
    const type = message.type();
    if (type !== 'error' && type !== 'warning') return;
    issues.push(`${query} ${type}: ${message.text()}`);
  });
  page.on('pageerror', (error) => {
    issues.push(`${query} pageerror: ${error.message}`);
  });
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:')) return;
    foreign.push(`${query} ${url}`);
  });
  try {
    await page.goto(`${BASE}${query}`, { waitUntil: 'load' });
    await settle(page);
  } catch (error) {
    await ctx.close().catch(() => undefined);
    throw error;
  }
  return { ctx, page };
}

/** Writes a PNG after a deterministic settle and adds its name to `shots`. */
async function shot(page, name) {
  await settle(page);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  shots.push(`${name}.png`);
  console.log('shot', name);
}

/** Tries a step; an error does not stop the script, it is written to the report with its first line. */
async function tryStep(name, fn) {
  try {
    await fn();
  } catch (error) {
    const message = firstLine(error);
    failures.push({ name, error: message });
    console.log('STEP FAIL', name, message);
  }
}

try {
  preview = await startPreview({ root: ROOT, port: PORT });
  browser = await launchHeadless({ scrollbars: 'hide' });

  // A) Notebook: four themes x languages; click the list and the page.
  const notebookCases = [
    ['smithy-night', 'en'],
    ['smithy-day', 'tr'],
    ['minimal-light', 'en'],
    ['minimal-dark', 'tr'],
  ];
  for (const [theme, lang] of notebookCases) {
    const query = `?view=notebook&mock=1&theme=${theme}&lang=${lang}`;
    let session;
    await tryStep(`open ${theme}/${lang}`, async () => {
      session = await open(query);
    });
    if (session === undefined) continue;
    const { ctx, page } = session;
    try {
      await shot(page, `nb-${theme}-${lang}-list`);

      await tryStep(`${theme}/${lang} ilk sayfa`, async () => {
        await page.locator('.bs-nb-item').first().click({ timeout: 4000 });
      });
      await shot(page, `nb-${theme}-${lang}-page`);

      // Menu/forget/suggestion are proven only in the two Smithy variants.
      if (theme === 'smithy-night' || theme === 'smithy-day') {
        await tryStep(`${theme}/${lang} üçüncü sayfa`, async () => {
          await page.locator('.bs-nb-item').nth(2).click({ timeout: 4000 });
        });
        await shot(page, `nb-${theme}-${lang}-page3`);

        await tryStep(`${theme}/${lang} unut`, async () => {
          // Page actions: Notebook.tsx `aria-label={t('notebook.page.more')}`.
          await page
            .getByRole('button', { name: /Page actions|Sayfa eylemleri/ })
            .click({ timeout: 4000 });
          await shot(page, `nb-${theme}-${lang}-menu`);

          // The page menu radio:false -> role="menuitem"; the text from i18n.
          await page
            .getByRole('menuitem', { name: /Forget page|Sayfayı unut/ })
            .click({ timeout: 4000 });
          await shot(page, `nb-${theme}-${lang}-forget-confirm`);

          const forgetDialog = page.getByRole('dialog', { name: /Forget page|Sayfayı unut/ });
          await forgetDialog
            .getByRole('button', { name: /^(Forget|Unut)$/ })
            .click({ timeout: 4000 });

          const receipt = page.getByRole('dialog', { name: /Forgotten|Unutuldu/ });
          await receipt.waitFor({ state: 'visible', timeout: 4000 });
          await shot(page, `nb-${theme}-${lang}-forget-receipt`);

          await page.keyboard.press('Escape');
          await receipt.waitFor({ state: 'hidden', timeout: 4000 });
        });

        await tryStep(`${theme}/${lang} öneriler`, async () => {
          await page.locator('.bs-nb-sugbutton').click({ timeout: 4000 });
          await shot(page, `nb-${theme}-${lang}-suggestions`);

          // The first suggestion (append_line) is editable; the text from i18n.
          await page
            .locator('.bs-nb-sug')
            .first()
            .getByRole('button', { name: /Edit and accept|Düzenleyerek kabul et/ })
            .click({ timeout: 4000 });
          await shot(page, `nb-${theme}-${lang}-suggestion-edit`);
        });
      }
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }

  // B) Settings: the Apprentice tab and section; the heading text from Settings.tsx.
  const settingsCases = [
    ['smithy-night', 'en'],
    ['smithy-day', 'tr'],
    ['minimal-light', 'tr'],
  ];
  for (const [theme, lang] of settingsCases) {
    const query = `?view=settings&mock=1&theme=${theme}&lang=${lang}`;
    let session;
    await tryStep(`open settings ${theme}/${lang}`, async () => {
      session = await open(query);
    });
    if (session === undefined) continue;
    const { ctx, page } = session;
    try {
      await tryStep(`${theme}/${lang} Çırak bölümü`, async () => {
        // The tab is selected with the real class + data-tab (Settings.tsx).
        await page.locator('.bs-se-tab[data-tab="cirak"]').click({ timeout: 4000 });
        // When the panel is bound to the Apprentice tab it scrolls to the first section.bs-se-sec
        // (Settings.tsx: #bs-se-panel[aria-labelledby="bs-se-tab-cirak"]).
        const panel = page.locator('#bs-se-panel[aria-labelledby="bs-se-tab-cirak"]');
        await panel.waitFor({ state: 'visible', timeout: 4000 });
        const section = panel.locator('section.bs-se-sec').first();
        await section.waitFor({ state: 'visible', timeout: 4000 });
        await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      });
      await shot(page, `set-${theme}-${lang}-cirak`);
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }

  // C) 125%: 1152x720 CSS + dsf 1.25.
  await tryStep('notebook %125', async () => {
    const { ctx, page } = await open('?view=notebook&mock=1&theme=smithy-night&lang=tr', {
      width: 1152,
      height: 720,
      dsf: 1.25,
    });
    try {
      await page.locator('.bs-nb-item').first().click({ timeout: 4000 });
      await shot(page, 'nb-smithy-night-tr-125');
    } finally {
      await ctx.close().catch(() => undefined);
    }
  });

  // D) Narrow window: 1100x700.
  await tryStep('notebook dar', async () => {
    const { ctx, page } = await open('?view=notebook&mock=1&theme=smithy-day&lang=en', {
      width: 1100,
      height: 700,
      dsf: 1,
    });
    try {
      await page.locator('.bs-nb-item').first().click({ timeout: 4000 });
      await shot(page, 'nb-smithy-day-en-narrow');
    } finally {
      await ctx.close().catch(() => undefined);
    }
  });

  // E) The empty state URL; a screenshot is taken.
  await tryStep('notebook boş', async () => {
    const { ctx, page } = await open(
      '?view=notebook&mock=1&theme=smithy-night&lang=en&state=empty',
    );
    try {
      await shot(page, 'nb-smithy-night-en-empty');
    } finally {
      await ctx.close().catch(() => undefined);
    }
  });
} catch (error) {
  const message = firstLine(error);
  failures.push({ name: 'run', error: message });
  console.log('STEP FAIL', 'run', message);
} finally {
  if (browser !== null) await browser.close().catch(() => undefined);
  if (preview !== null) {
    try {
      preview.stop();
    } catch {
      // If the server has already closed there is nothing to do.
    }
  }
}

writeFileSync(
  join(OUT, 'report.json'),
  `${JSON.stringify({ shots, failures, issues, foreign }, null, 2)}\n`,
);

console.log(`shots: ${shots.length} → ${OUT}`);
console.log(`failures: ${failures.length}`);
console.log(`issues: ${issues.length}`);
for (const line of issues.slice(0, 10)) console.log(`  ! ${line}`);
console.log(`foreign: ${foreign.length}`);
for (const line of foreign.slice(0, 5)) console.log(`  ! ${line}`);

process.exit(failures.length > 0 || issues.length > 0 || foreign.length > 0 ? 1 : 0);
