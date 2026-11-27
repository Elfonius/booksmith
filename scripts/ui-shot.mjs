#!/usr/bin/env node
/*
 * ui-shot.mjs — browser verification (NO build, only Vite preview).
 *
 * What it does:
 *  0. Deterministic settle before every screenshot (`settle`): waiting until
 *     DOM mutations quiet down, `document.fonts.ready`, `<img>`/CSS background
 *     `decode()`, two frames. No fixed `waitForTimeout`; all contexts
 *     use `reducedMotion: 'reduce'`.
 *  1. Starts the `vite preview` server (the production output `dist/`).
 *  2. Opens the product with `?mock=1&theme=...&lang=...`; takes library x 4 themes x EN/TR,
 *     reader x 4 themes x EN (a mock book) and 1100x700 narrow-window screenshots
 *     (100% and 125%: viewport 1152x720 + dsf 1.25).
 *  3. Opens the North Star prototype in the same themes with `file://`; takes a
 *     screenshot at the same size.
 *  4. Merges the two side by side into a single PNG (`compare-*.png`).
 *  5. The smoke scenario (mock, 12 steps): library -> theme -> language -> search ->
 *     reader -> page -> back -> empty library -> missing-file dialog -> 125%
 *     pixel -> language tour; each step is recorded with a screenshot, a claim and a console error
 *     counter.
 *  6. Counts console errors/warnings, external requests and smoke failures; exits 1
 *     if any is non-zero.
 *
 * Usage: `node scripts/ui-shot.mjs` (`pnpm e2e`)
 * Output: `%TEMP%\\bs-s11\\` (product-*.png, ns-*.png, compare-*.png,
 * smoke-*.png, report.json)
 * Playwright: the repo devDependency `playwright-core`; the browser is resolved with scripts/lib/browser.mjs:
 * the newest chrome-headless-shell under %LOCALAPPDATA%/ms-playwright (no network).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchHeadless } from './lib/browser.mjs';
import { startPreview } from './lib/preview.mjs';
import { cellName, compose, SCALES, settle, THEMES } from './lib/shots.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(process.env.TEMP ?? '.', 'bs-s11');
const PORT = 4310;
const BASE = `http://127.0.0.1:${PORT}/`;
const NS = `file:///${ROOT.split('\\').join('/')}/docs/design/north-star/index.html`;

// The 100% / 125% / 200% scales and the themes come from scripts/lib/shots.mjs.
const [SIZE_FULL, SIZE_125, SIZE_200] = SCALES;
const SIZE_NARROW = { width: 1100, height: 700, dsf: 1 };

/** File name for a matrix cell: `<prefix>-<view>-<theme>-<lang>-<pct>.png`. */
const cellFile = (prefix, view, theme, lang, size) =>
  `${prefix}-${cellName({ view, theme, lang, pct: size.pct })}`;

mkdirSync(OUT, { recursive: true });

/** Collects page events: console errors/warnings, page errors, external requests. */
function monitor(page, sink) {
  page.on('console', (message) => {
    // For resource errors like 404 the text carries no URL; the location is added so that the source can be found.
    const url = message.location().url;
    const text = `${message.type()}: ${message.text()}${url ? ` [${url}]` : ''}`;
    if (message.type() === 'error') sink.consoleErrors.push(text);
    else if (message.type() === 'warning') sink.consoleWarnings.push(text);
  });
  page.on('pageerror', (error) => sink.consoleErrors.push(`pageerror: ${error.message}`));
  page.on('request', (request) => {
    const target = request.url();
    const local =
      target.startsWith(BASE) ||
      target.startsWith('file://') ||
      target.startsWith('data:') ||
      target.startsWith('blob:') ||
      target === 'about:blank';
    if (!local) sink.foreignRequests.push(target);
  });
}

/** A single page: collects console and network records, writes the screenshot. */
async function capture(browser, url, size, file, act) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.dsf,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const sink = { consoleErrors: [], consoleWarnings: [], foreignRequests: [] };
  const { consoleErrors, consoleWarnings, foreignRequests } = sink;
  monitor(page, sink);
  await page.goto(url, { waitUntil: 'load' });
  await settle(page);
  if (act !== undefined) {
    await act(page);
    await settle(page);
  }
  await page.screenshot({ path: join(OUT, file) });
  await context.close();
  return { file, consoleErrors, consoleWarnings, foreignRequests };
}

/**
 * The smoke scenario: the real product flow, with mock IPC.
 *
 * Steps (12): library open -> Personalize -> theme -> language -> search ->
 * reader -> page turn -> back to the library -> empty library -> missing-file
 * dialog -> 125% pixel settling -> language tour EN->TR->EN. Each step carries a claim and a
 * console error counter; a failed step is written to the report and the process
 * exits with 1.
 */
async function runSmoke(browser) {
  const context = await browser.newContext({
    viewport: { width: SIZE_FULL.width, height: SIZE_FULL.height },
    deviceScaleFactor: SIZE_FULL.dsf,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const sink = {
    consoleErrors: [],
    consoleWarnings: [],
    foreignRequests: [],
    /** The measurement of the 125% step (step 11 fills it). */
    px125: null,
    /** The TR/EN switch measurements (step 12 fills it). */
    languageSwitch: null,
  };
  monitor(page, sink);
  const steps = [];
  const shots = [];

  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const shot = async (name) => {
    const file = `smoke-${name}.png`;
    await settle(page);
    await page.screenshot({ path: join(OUT, file) });
    shots.push(file);
  };
  // Console error counter per step: the before/after difference is written to the record.
  // A step that opens a separate context (11) merges its own sink into the main sink inside the step.
  const step = async (name, fn) => {
    const errorsBefore = sink.consoleErrors.length;
    try {
      await fn();
      steps.push({ name, ok: true, consoleErrors: sink.consoleErrors.length - errorsBefore });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      steps.push({
        name,
        ok: false,
        error: message,
        consoleErrors: sink.consoleErrors.length - errorsBefore,
      });
      await shot(`fail-${String(steps.length).padStart(2, '0')}`).catch(() => undefined);
    }
  };

  await step('01 kütüphane 24 mock kitapla açılır', async () => {
    await page.goto(`${BASE}?view=library&mock=1&theme=smithy-night&lang=en`, {
      waitUntil: 'load',
    });
    await page.waitForSelector('.bs-bk');
    const count = await page.locator('.bs-bk').count();
    assert(count === 24, `24 kitap kartı bekleniyordu, ${count} bulundu`);
    const title = await page.locator('.bs-lib-title').innerText();
    assert(title === 'Library', `başlık "Library" değil: "${title}"`);
  });
  await shot('01-library-smithy-night-en');

  await step('02 Kişiselleştir paneli açılır', async () => {
    await page.locator('.bs-pers').click();
    await page.waitForSelector('.bs-pers-panel');
    const expanded = await page.locator('.bs-pers').getAttribute('aria-expanded');
    assert(expanded === 'true', `aria-expanded "true" değil: ${expanded}`);
  });

  await step('03 tema minimal-light olur; raf görünümü ızgaraya döner', async () => {
    await page.locator('.bs-opt[data-value="minimal-light"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'minimal-light');
    const mode = await page.locator('.bs-lib').getAttribute('data-mode');
    assert(mode === 'grid', `Sade temada ızgara bekleniyordu, "${mode}" bulundu`);
  });
  await shot('03-library-minimal-light-en');

  await step('04 dil anında Türkçeye döner', async () => {
    await page.locator('.bs-opt[data-value="tr"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'tr');
    const title = await page.locator('.bs-lib-title').innerText();
    assert(title === 'Kütüphane', `başlık "Kütüphane" değil: "${title}"`);
    const placeholder = await page.locator('.bs-search input').getAttribute('placeholder');
    assert(
      placeholder === 'Kitap, yazar, not ara',
      `arama yer tutucusu Türkçe değil: "${placeholder}"`,
    );
  });
  await shot('04-library-minimal-light-tr');

  await step('05 Esc paneli kapatır; "/" aramaya gider; "kişot" tek kitap bulur', async () => {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.bs-pers-panel') === null);
    await page.keyboard.press('/');
    const focused = await page.evaluate(
      () => document.activeElement?.getAttribute('type') === 'search',
    );
    assert(focused, 'arama alanı odaklanmadı');
    await page.locator('.bs-search input').fill('kişot');
    await page.waitForFunction(() => document.querySelectorAll('.bs-bk').length === 1);
    const id = await page.locator('.bs-bk').getAttribute('data-id');
    assert(id === 'b04', `b04 bekleniyordu, "${id}" bulundu`);
  });
  await shot('05-library-search-kisot-tr');

  await step('06 arama sonucundan okuyucu kaldığı sayfada açılır', async () => {
    await page.locator('.bs-bk-link').click();
    await page.waitForSelector('.bs-rd');
    await page.waitForFunction(() => window.location.search.includes('view=reader'));
    const title = await page.locator('.bs-rd-t1').innerText();
    assert(title === 'Don Kişot', `okuyucu başlığı "Don Kişot" değil: "${title}"`);
    const sample = await page.locator('.bs-rd-mockpage h2').innerText();
    assert(sample === 'Örnek pasaj', `örnek başlığı "Örnek pasaj" değil: "${sample}"`);
    // The mock book's progress is 67%: page 590 of 880 (resume).
    const info = await page.locator('.bs-rd-info').innerText();
    assert(info.includes('590 / 880'), `sayfa göstergesi "590 / 880" değil: "${info}"`);
  });
  await shot('06-reader-don-kisot-tr');

  await step('07 sayfa girişi 2. sayfaya çevirir', async () => {
    const input = page.locator('.bs-rd-pgin');
    await input.fill('2');
    await input.press('Enter');
    await page.waitForFunction(() => {
      const info = document.querySelector('.bs-rd-info');
      return info !== null && info.textContent.includes('2 / 880');
    });
  });
  await shot('07-reader-page-2-tr');

  await step('08 kütüphaneye dönüşte arama durumu korunur', async () => {
    await page.locator('.bs-rd-back').click();
    await page.waitForFunction(() => window.location.search.includes('view=library'));
    await page.waitForSelector('.bs-lib');
    const count = await page.locator('.bs-bk').count();
    assert(count === 1, `filtreli kütüphanede 1 kart bekleniyordu, ${count} bulundu`);
  });
  await shot('08-library-back-tr');

  // Empty library: in the mock the real path is `?state=empty` (libraryData + Library
  // state). Zero cards, the empty shelf class, the empty invitation and two "Add books" calls.
  await step('09 boş kütüphane: boş raf, davet ve "Add books" çağrısı görünür', async () => {
    await page.goto(`${BASE}?view=library&mock=1&theme=smithy-night&lang=en&state=empty`, {
      waitUntil: 'load',
    });
    await page.waitForSelector('.bs-lib-invite');
    const cards = await page.locator('.bs-bk').count();
    assert(cards === 0, `boş kütüphanede 0 kart bekleniyordu, ${cards} bulundu`);
    const state = await page.locator('.bs-lib').getAttribute('data-state');
    assert(state === 'empty', `kütüphane durumu "empty" değil: "${state}"`);
    const rowsClass = (await page.locator('#bs-lib-list').getAttribute('class')) ?? '';
    assert(rowsClass.includes('bs-lib-empty'), `boş raf sınıfı yok: "${rowsClass}"`);
    const heading = (await page.locator('.bs-lib-invite h2').innerText()).trim();
    assert(heading === 'Your library is empty', `boş başlık beklenen değil: "${heading}"`);
    const topAdd = page.locator('.bs-lib-add');
    assert(await topAdd.isVisible(), 'üst çubuktaki "Add books" çağrısı görünmüyor');
    assert((await topAdd.innerText()).includes('Add books'), 'üst çubuk çağrısı "Add books" değil');
    const inviteAdd = page.locator('.bs-lib-invite .bs-btn-primary');
    assert(await inviteAdd.isVisible(), 'boş davetteki "Add books" çağrısı görünmüyor');
    assert(
      (await inviteAdd.innerText()).includes('Add books'),
      'boş davet çağrısı "Add books" değil',
    );
    assert(await inviteAdd.isEnabled(), 'boş davet "Add books" çağrısı devre dışı');
    const emptyScene = page.locator('.bs-lib-diorama[data-empty="1"]');
    assert((await emptyScene.count()) === 1, 'boş raf sahnesi (data-empty) yok');
    assert(await emptyScene.isVisible(), 'boş raf sahnesi görünmüyor');
  });
  await shot('09-library-empty-en');

  // Missing-file dialog: the existing context menu -> "Relink file"
  // path; no new error kind is made up (the existing "missing file" dialog).
  await step(
    '10 eksik dosya penceresi başlık, iki eylem düğmesi ve bağlama paneliyle görünür',
    async () => {
      await page.goto(`${BASE}?view=library&mock=1&theme=smithy-night&lang=en`, {
        waitUntil: 'load',
      });
      await page.waitForSelector('.bs-bk[data-missing]');
      await page.locator('.bs-bk[data-missing]').click({ button: 'right' });
      await page.locator('.bs-menu-i[data-id="relink"]').click();
      const dialog = page.locator('dialog.bs-dialog');
      await dialog.waitFor({ state: 'visible' });
      assert(
        await dialog.evaluate((node) => node.open === true),
        'eksik dosya penceresi açık değil',
      );
      const title = (await dialog.locator('.bs-dialog-h').innerText()).trim();
      assert(title === 'File not found', `pencere başlığı "File not found" değil: "${title}"`);
      const body = (await dialog.locator('.bs-dialog-b').innerText()).trim();
      assert(body.includes('Anna Karenina'), `pencere gövdesinde kitap adı yok: "${body}"`);
      const buttons = dialog.locator('.bs-dialog-a .bs-btn');
      const count = await buttons.count();
      // The relink buttons are in the RelinkPanel in the dialog body; the bottom row has only
      // "Not now" and "Remove from library".
      assert(count === 2, `2 eylem düğmesi bekleniyordu, ${count} bulundu`);
      const labels = (await buttons.allInnerTexts()).map((label) => label.trim());
      assert(
        labels.join('|') === 'Not now|Remove from library',
        `eylem düğmeleri beklenen değil: "${labels.join('|')}"`,
      );
      for (let index = 0; index < count; index += 1) {
        assert(await buttons.nth(index).isVisible(), `eylem düğmesi ${index + 1} görünmüyor`);
      }
      // The relink path stays visible: when the search finishes RelinkPanel offers "Choose file..." (if there is no candidate with the same content).
      const choose = dialog
        .locator('.bs-dialog-b')
        .getByRole('button', { name: 'Choose the file…' });
      await choose.waitFor({ state: 'visible' });
    },
  );
  await shot('10-library-missing-dialog-en');

  // 125%: a separate context (1152x720 CSS + dsf 1.25 -> a 1440x900 PNG). `--bs-px`
  // is `round(2*dpr)/dpr` = 2.4px; 2.4 x 1.25 = 3 whole device pixels. There is no helper that reads this in the existing
  // matrix; the measurement is done inside the step.
  await step('11 %125: --bs-px tam sayı cihaz pikseline oturur', async () => {
    const context125 = await browser.newContext({
      viewport: { width: SIZE_125.width, height: SIZE_125.height },
      deviceScaleFactor: SIZE_125.dsf,
      reducedMotion: 'reduce',
    });
    const page125 = await context125.newPage();
    const sub = { consoleErrors: [], consoleWarnings: [], foreignRequests: [] };
    monitor(page125, sub);
    try {
      await page125.goto(`${BASE}?view=library&mock=1&theme=smithy-night&lang=en`, {
        waitUntil: 'load',
      });
      await page125.waitForSelector('.bs-lib-title');
      await settle(page125);
      const file = 'smoke-11-library-125.png';
      await page125.screenshot({ path: join(OUT, file) });
      shots.push(file);
      const measured = await page125.evaluate(() => ({
        dpr: window.devicePixelRatio,
        css: getComputedStyle(document.documentElement).getPropertyValue('--bs-px').trim(),
        data: document.documentElement.dataset.bsPx ?? null,
        width: window.innerWidth,
        height: window.innerHeight,
      }));
      const px = Number.parseFloat(measured.css);
      assert(Number.isFinite(px) && px > 0, `--bs-px okunamadı: "${measured.css}"`);
      assert(Math.abs(measured.dpr - 1.25) < 1e-9, `devicePixelRatio 1.25 değil: ${measured.dpr}`);
      const devicePixels = px * measured.dpr;
      assert(
        Math.abs(devicePixels - Math.round(devicePixels)) < 1e-6,
        `--bs-px ${px} × dpr ${measured.dpr} = ${devicePixels}; tam sayı cihaz pikseli değil`,
      );
      assert(
        measured.data === String(px),
        `data-bs-px "--bs-px" ile aynı değil: "${measured.data}" / "${px}"`,
      );
      sink.px125 = {
        css: measured.css,
        dpr: measured.dpr,
        devicePixels: Math.round(devicePixels),
        width: measured.width,
        height: measured.height,
      };
    } finally {
      await context125.close();
      sink.consoleErrors.push(...sub.consoleErrors);
      sink.consoleWarnings.push(...sub.consoleWarnings);
      sink.foreignRequests.push(...sub.foreignRequests);
    }
  });

  // Language tour EN->TR->EN: from the Personalize panel; it stays in the same document (the marker
  // is not lost, the navigation type stays a single "navigate"). Key `lib.add`.
  await step('12 dil EN→TR→EN anında değişir, sayfa yenilenmez', async () => {
    await page.goto(`${BASE}?view=library&mock=1&theme=smithy-night&lang=en`, {
      waitUntil: 'load',
    });
    await page.waitForSelector('.bs-bk');
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await page.locator('.bs-pers').click();
    await page.waitForSelector('.bs-pers-panel');
    const addButton = page.locator('.bs-lib-add');
    const enBefore = (await addButton.innerText()).trim();
    assert(enBefore.includes('Add books'), `başlangıç dili EN değil: "${enBefore}"`);
    await page.evaluate(() => {
      window.__bsSmokeLanguage = 'alive';
    });
    await page.locator('.bs-opt[data-value="tr"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'tr');
    await page.waitForFunction(() => document.documentElement.dataset.bsLangSwitchMs !== undefined);
    const trText = (await addButton.innerText()).trim();
    assert(trText.includes('Kitap ekle'), `Türkçe metin "Kitap ekle" değil: "${trText}"`);
    const trMs = Number(await page.evaluate(() => document.documentElement.dataset.bsLangSwitchMs));
    assert(Number.isFinite(trMs), `TR geçiş süresi okunamadı: "${trMs}"`);
    const markerAfterTr = await page.evaluate(() => window.__bsSmokeLanguage ?? null);
    assert(markerAfterTr === 'alive', 'TR geçişinde sayfa yenilendi (işaret kayboldu)');
    await page.evaluate(() => {
      delete document.documentElement.dataset.bsLangSwitchMs;
    });
    await page.locator('.bs-opt[data-value="en"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await page.waitForFunction(() => document.documentElement.dataset.bsLangSwitchMs !== undefined);
    const enText = (await addButton.innerText()).trim();
    assert(enText.includes('Add books'), `İngilizce metin "Add books" değil: "${enText}"`);
    const enMs = Number(await page.evaluate(() => document.documentElement.dataset.bsLangSwitchMs));
    assert(Number.isFinite(enMs), `EN geçiş süresi okunamadı: "${enMs}"`);
    const proof = await page.evaluate(() => ({
      marker: window.__bsSmokeLanguage ?? null,
      navigations: performance.getEntriesByType('navigation').length,
      type: performance.getEntriesByType('navigation')[0]?.type ?? '',
    }));
    assert(proof.marker === 'alive', 'EN dönüşünde sayfa yenilendi (işaret kayboldu)');
    assert(
      proof.navigations === 1 && proof.type === 'navigate',
      `gezinme yeniden yükleme gösteriyor: ${proof.type}/${proof.navigations}`,
    );
    sink.languageSwitch = { trMs, enMs };
  });
  await shot('12-library-language-en');

  await context.close();
  return { steps, shots, ...sink };
}

const report = {
  cases: [],
  compares: [],
  smoke: {
    steps: [],
    shots: [],
    consoleErrors: [],
    consoleWarnings: [],
    foreignRequests: [],
    px125: null,
    languageSwitch: null,
  },
};
const { server } = await startPreview({ root: ROOT, port: PORT });
const browser = await launchHeadless({ scrollbars: 'hide' });

try {
  const pairs = [];
  // The product and the North Star screenshots are taken; the comparison pair is written to `pairs`.
  const matrixCell = async (view, theme, lang, size, productUrl, nsUrl) => {
    const product = cellFile('product', view, theme, lang, size);
    const ns = cellFile('ns', view, theme, lang, size);
    report.cases.push(await capture(browser, productUrl, size, product));
    report.cases.push(await capture(browser, nsUrl, size, ns));
    pairs.push([product, ns, cellFile('compare', view, theme, lang, size), size, theme, lang]);
  };

  // Library: 4 themes x EN/TR x 100%/125%.
  for (const theme of THEMES) {
    for (const lang of ['en', 'tr']) {
      for (const size of [SIZE_FULL, SIZE_125]) {
        await matrixCell(
          'library',
          theme,
          lang,
          size,
          `${BASE}?view=library&mock=1&theme=${theme}&lang=${lang}`,
          `${NS}?view=library&theme=${theme}&lang=${lang}`,
        );
      }
    }
  }

  // Reader: 4 themes x EN, 100%.
  for (const theme of THEMES) {
    await matrixCell(
      'reader',
      theme,
      'en',
      SIZE_FULL,
      `${BASE}?view=reader&mock=1&book=b01&theme=${theme}&lang=en`,
      `${NS}?view=reader&theme=${theme}&lang=en&book=b01`,
    );
  }

  // Reader: additional evidence for TR and 125% (a required part of the matrix).
  for (const [theme, lang, size] of [
    ['smithy-night', 'tr', SIZE_FULL],
    ['minimal-light', 'tr', SIZE_FULL],
    ['smithy-night', 'en', SIZE_125],
  ]) {
    await matrixCell(
      'reader',
      theme,
      lang,
      size,
      `${BASE}?view=reader&mock=1&book=b01&theme=${theme}&lang=${lang}`,
      `${NS}?view=reader&theme=${theme}&lang=${lang}&book=b01`,
    );
  }

  // 200%: Smithy day/night in full, two samples from Minimal; TR + EN.
  for (const [theme, lang] of [
    ['smithy-night', 'en'],
    ['smithy-night', 'tr'],
    ['smithy-day', 'en'],
    ['smithy-day', 'tr'],
    ['minimal-light', 'en'],
    ['minimal-dark', 'tr'],
  ]) {
    await matrixCell(
      'library',
      theme,
      lang,
      SIZE_200,
      `${BASE}?view=library&mock=1&theme=${theme}&lang=${lang}`,
      `${NS}?view=library&theme=${theme}&lang=${lang}`,
    );
  }
  for (const [theme, lang] of [
    ['smithy-night', 'en'],
    ['minimal-light', 'tr'],
  ]) {
    await matrixCell(
      'reader',
      theme,
      lang,
      SIZE_200,
      `${BASE}?view=reader&mock=1&book=b01&theme=${theme}&lang=${lang}`,
      `${NS}?view=reader&theme=${theme}&lang=${lang}&book=b01`,
    );
  }

  for (const [view, theme, lang, extra] of [
    ['library', 'smithy-night', 'en', '&mock=1'],
    ['library', 'minimal-light', 'tr', '&mock=1'],
    ['reader', 'smithy-night', 'en', '&mock=1&book=b01'],
  ]) {
    const name = `${view}-${theme}-${lang}-narrow`;
    const productQuery = `?view=${view}&theme=${theme}&lang=${lang}${extra}`;
    const nsQuery = `?view=${view}&theme=${theme}&lang=${lang}${view === 'reader' ? '&book=b01' : ''}`;
    report.cases.push(
      await capture(browser, `${BASE}${productQuery}`, SIZE_NARROW, `product-${name}.png`),
    );
    report.cases.push(await capture(browser, `${NS}${nsQuery}`, SIZE_NARROW, `ns-${name}.png`));
    pairs.push([
      `product-${name}.png`,
      `ns-${name}.png`,
      `compare-${name}.png`,
      SIZE_NARROW,
      theme,
      lang,
    ]);
  }

  // State screens (product only): empty, search, list, compact grid, menu,
  // the Personalize panel, the missing-file dialog.
  const extras = [
    [
      'library-empty-smithy-night-en',
      `${BASE}?view=library&mock=1&theme=smithy-night&lang=en&state=empty`,
      SIZE_FULL,
      undefined,
    ],
    [
      'library-loading-smithy-night-en',
      `${BASE}?view=library&mock=1&theme=smithy-night&lang=en&state=loading`,
      SIZE_FULL,
      undefined,
    ],
    [
      'collections-placeholder-smithy-night-en',
      `${BASE}?view=collections&mock=1&theme=smithy-night&lang=en`,
      SIZE_FULL,
      undefined,
    ],
    [
      'library-search-kisot-smithy-night-tr',
      `${BASE}?view=library&mock=1&theme=smithy-night&lang=tr&q=KİŞOT`,
      SIZE_FULL,
      undefined,
    ],
    [
      'library-list-minimal-light-en',
      `${BASE}?view=library&mock=1&theme=minimal-light&lang=en&mode=list`,
      SIZE_FULL,
      undefined,
    ],
    [
      'library-grid-compact-smithy-day-en',
      `${BASE}?view=library&mock=1&theme=smithy-day&lang=en&mode=grid&density=compact`,
      SIZE_FULL,
      undefined,
    ],
    [
      'library-menu-smithy-night-en',
      `${BASE}?view=library&mock=1&theme=smithy-night&lang=en`,
      SIZE_FULL,
      async (page) => {
        await page.locator('.bs-lib-menu-btn').nth(1).click();
      },
    ],
    [
      'library-personalize-smithy-night-en',
      `${BASE}?view=library&mock=1&theme=smithy-night&lang=en`,
      SIZE_FULL,
      async (page) => {
        await page.locator('.bs-pers').click();
      },
    ],
    // "Add book" opens the file picker; the mock returns cancel and a guiding
    // notice is visible (no silent swallowing). The picker hooks stay as before.
    [
      'library-picker-cancel-smithy-night-en',
      `${BASE}?view=library&mock=1&theme=smithy-night&lang=en`,
      SIZE_FULL,
      async (page) => {
        await page.locator('.bs-lib-add').click();
      },
    ],
    [
      'library-picker-cancel-smithy-day-tr',
      `${BASE}?view=library&mock=1&theme=smithy-day&lang=tr`,
      SIZE_FULL,
      async (page) => {
        await page.locator('.bs-lib-add').click();
      },
    ],
    [
      'library-missing-dialog-smithy-night-en',
      `${BASE}?view=library&mock=1&theme=smithy-night&lang=en`,
      SIZE_FULL,
      async (page) => {
        await page.locator('.bs-bk[data-missing]').click({ button: 'right' });
        await page.locator('.bs-menu-i[data-id="relink"]').click();
      },
    ],
  ];
  for (const [name, url, size, act] of extras) {
    report.cases.push(await capture(browser, url, size, `product-${name}.png`, act));
  }

  // Smoke: the product flow (library -> reader -> back) and theme/language switching.
  try {
    report.smoke = await runSmoke(browser);
  } catch (error) {
    report.smoke.steps.push({
      name: 'duman çalıştırılamadı',
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  for (const [left, right, out, size, theme, lang] of pairs) {
    await compose(
      browser,
      join(OUT, left),
      join(OUT, right),
      join(OUT, out),
      [`product · ${theme} · ${lang}`, `north star · ${theme} · ${lang}`],
      size,
    );
    report.compares.push(out);
  }
} finally {
  await browser.close();
  server.kill();
}

const errors = report.cases.flatMap((item) =>
  item.consoleErrors.map((text) => `${item.file}: ${text}`),
);
const warnings = report.cases.flatMap((item) =>
  item.consoleWarnings.map((text) => `${item.file}: ${text}`),
);
const foreign = report.cases.flatMap((item) =>
  item.foreignRequests.map((url) => `${item.file}: ${url}`),
);
const smokeErrors = report.smoke.consoleErrors.map((text) => `smoke: ${text}`);
const smokeWarnings = report.smoke.consoleWarnings.map((text) => `smoke: ${text}`);
const smokeForeign = report.smoke.foreignRequests.map((url) => `smoke: ${url}`);
const smokeFailed = report.smoke.steps
  .filter((step) => !step.ok)
  .map((step) => `smoke: ${step.name}: ${step.error}`);
report.summary = {
  matrixShots: report.cases.length,
  smokeShots: report.smoke.shots.length,
  shots: report.cases.length + report.smoke.shots.length,
  compares: report.compares.length,
  smokeSteps: report.smoke.steps.length,
  smokeFailed: smokeFailed.length,
  consoleErrors: errors.length + smokeErrors.length,
  consoleWarnings: warnings.length + smokeWarnings.length,
  foreignRequests: foreign.length + smokeForeign.length,
};
writeFileSync(join(OUT, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

const allErrors = [...errors, ...smokeErrors, ...smokeFailed];
const allWarnings = [...warnings, ...smokeWarnings];
const allForeign = [...foreign, ...smokeForeign];
console.log(
  `ui-shot: ${report.cases.length} matris + ${report.smoke.shots.length} duman ekran görüntüsü, ` +
    `${report.compares.length} karşılaştırma → ${OUT}`,
);
console.log(
  `  duman: ${report.smoke.steps.length - smokeFailed.length}/${report.smoke.steps.length} adım geçti`,
);
console.log(
  `  duman adım konsol hataları: ${report.smoke.steps
    .map((item) => `${item.name.slice(0, 2)}:${item.consoleErrors ?? 0}`)
    .join(' ')}`,
);
if (report.smoke.px125 !== null) {
  const px = report.smoke.px125;
  console.log(`  %125 --bs-px: ${px.css} × ${px.dpr} = ${px.devicePixels} cihaz pikseli`);
}
if (report.smoke.languageSwitch !== null) {
  const sw = report.smoke.languageSwitch;
  console.log(`  dil turu: TR ${sw.trMs} ms, EN ${sw.enMs} ms (sayfa yenilenmedi)`);
}
console.log(
  `  konsol hata: ${allErrors.length}, uyarı: ${allWarnings.length}, dış istek: ${allForeign.length}`,
);
for (const line of [...allErrors, ...allWarnings, ...allForeign]) console.log(`  ! ${line}`);
process.exit(allErrors.length + allWarnings.length + allForeign.length === 0 ? 0 : 1);
