#!/usr/bin/env node
/*
 * shots-apprentice.mjs — Apprentice (AI) provider flow screenshots
 * (mock IPC, dist/).
 *
 * What it does: opens the built product with `vite preview`; in the Settings -> Apprentice tab
 * it turns the switch on, fills in the provider form, saves the key, captures the card and the connection
 * test, opens the delete confirmation and closes it with Escape. Four themes x languages,
 * plus 125% and narrow-window variants.
 *
 * Selectors are taken from Settings.tsx and src/i18n/{en,tr}.ts; they are not guessed.
 * The fake key is only for the mock IPC and at every card step it is checked
 * that it does not appear in page.content().
 *
 * Usage: node scripts/smoke/shots-apprentice.mjs
 * Output: BS_SHOTS_OUT or %TEMP%\bs-apprentice (PNGs + report.json).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchHeadless } from '../lib/browser.mjs';
import { startPreview } from '../lib/preview.mjs';
import { settle } from '../lib/shots.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const OUT = process.env.BS_SHOTS_OUT ?? join(process.env.TEMP ?? '.', 'bs-apprentice');
const PORT = 4320;
const BASE = `http://127.0.0.1:${PORT}/`;
const TEST_KEY = 'sk-test-0000';
const CASES = [
  ['smithy-night', 'en'],
  ['smithy-day', 'tr'],
  ['minimal-light', 'en'],
  ['minimal-dark', 'tr'],
];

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

/** Verifies that a value exists; if not, stops the step with a clear error. */
function need(value, message) {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}

/** If a condition is not met, writes to failures; does not stop the script. */
function check(condition, name, error) {
  if (!condition) failures.push({ name, error });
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
}

/** Tries a step; an error does not stop the script, it is written to the report with its first line. */
async function tryStep(name, fn) {
  try {
    await fn();
  } catch (error) {
    failures.push({ name, error: firstLine(error) });
  }
}

/** Brings the element into the visible area; centers it for cards and status notes. */
async function reveal(page, locator) {
  await locator.evaluate((element) =>
    element.scrollIntoView({ block: 'center', inline: 'nearest' }),
  );
  await settle(page);
}

/** Aligns the long form to the top; so that the name/preset/model fields are visible. */
async function revealTop(page, locator) {
  await locator.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await settle(page);
}

/** If the test key leaked into the DOM, writes to failures. */
async function checkNoKeyLeak(page, name) {
  const html = await page.content();
  if (html.includes(TEST_KEY)) {
    failures.push({
      name: `${name} key leak`,
      error: 'Test anahtarı page.content() içinde görünüyor.',
    });
  }
}

/* ------------------------------------------------------------ flow steps */

/** Opens the Apprentice tab in Settings with the real `.bs-se-tab[data-tab="cirak"]`. */
async function gotoCirak(page) {
  await page.locator('.bs-se-tab[data-tab="cirak"]').click({ timeout: 4000 });
  const panel = page.locator('#bs-se-panel[aria-labelledby="bs-se-tab-cirak"]');
  await panel.waitFor({ state: 'visible', timeout: 4000 });
  return panel;
}

/** Settings.tsx: row `bs-se-cai`, Toggle role="switch", label from i18n. */
function apprenticeSwitch(panel) {
  return panel.getByRole('switch', {
    name: /Apprentice \(AI\)|Çırak \(yapay zekâ\)/,
  });
}

/** Settings.tsx: the provider form (renderProviders -> form.bs-se-prov-form). */
function providerForm(panel) {
  return panel.locator('form.bs-se-prov-form');
}

/**
 * The "Add provider" button (settings.cirak.provider.add) opens the form.
 * The same i18n text is used in the empty state and in a populated list.
 */
async function addProvider(panel) {
  await panel
    .getByRole('button', { name: /Add a provider|Sağlayıcı ekle/ })
    .click({ timeout: 4000 });
  const form = providerForm(panel);
  await form.waitFor({ state: 'visible', timeout: 4000 });
  return form;
}

/**
 * Selects Ollama from the preset cards: the name and address fill in by themselves, and since the model is empty
 * "Advanced" opens; test-model is written to the model field. The key is not written at this step.
 */
async function fillQuick(page, form) {
  await form.getByRole('radio', { name: /^Ollama/ }).click({ timeout: 4000 });
  await form.getByLabel(/^Model$/).fill('test-model');
}

/** Verifies the masked last four on the card and the network-class badge. */
async function checkCardEvidence(card, name) {
  const badge = card.locator('.bs-se-prov-badge');
  const net = await badge.getAttribute('data-net');
  const badgeText = (await badge.innerText()).trim();
  check(net === 'local', `${name} badge`, `Ağ sınıfı local değil: ${String(net)}`);
  check(
    /^(Local|Yerel)$/.test(badgeText),
    `${name} badge text`,
    `Ağ sınıfı rozeti beklenen metinde değil: ${badgeText}`,
  );

  const keyLine = card.locator('.bs-se-prov-key');
  const present = await keyLine.getAttribute('data-present');
  const keyText = (await keyLine.innerText()).trim();
  check(present === 'true', `${name} key present`, 'Kart anahtar durumu present değil.');
  check(/\u2022{4}0000/.test(keyText), `${name} key mask`, `Maskeli son dört yok: ${keyText}`);
}

/** Waits for the connection test success note and verifies its content. */
async function waitForTestSuccess(form) {
  const note = form
    .locator('.bs-mi-note[role="status"]')
    .filter({ hasText: /Connected|Bağlandı/ })
    .first();
  await note.waitFor({ state: 'visible', timeout: 4000 });
  const text = (await note.innerText()).trim();
  check(text.includes('test-model'), 'tested model', `Test notunda model yok: ${text}`);
  check(/(Local|Yerel)/.test(text), 'tested network', `Test notunda yerel sınıf yok: ${text}`);
  return note;
}

/* ---------------------------------------------------------------- scenario */

/**
 * Runs the flow of a single theme/language (or an extra variant).
 * `names` carries only the PNG names of the requested steps; `through` determines the last step.
 */
async function runFlow({ theme, lang, size, names, through = 'delete' }) {
  const query = `?view=settings&mock=1&theme=${theme}&lang=${lang}`;
  let session;
  let panel = null;
  let form = null;
  let card = null;

  await tryStep(`open ${theme}/${lang}`, async () => {
    session = await open(query, size);
  });
  if (session === undefined) return;
  const { ctx, page } = session;

  try {
    await tryStep(`${theme}/${lang} off`, async () => {
      panel = await gotoCirak(page);
      const toggle = apprenticeSwitch(panel);
      await toggle.waitFor({ state: 'visible', timeout: 4000 });
      const checked = await toggle.getAttribute('aria-checked');
      await reveal(page, toggle);
      if (names.off !== undefined) await shot(page, names.off);
      if (checked !== 'false') {
        throw new Error(`Çırak başlangıçta kapalı değil (aria-checked=${String(checked)})`);
      }
    });

    await tryStep(`${theme}/${lang} empty`, async () => {
      const currentPanel = need(panel, 'Çırak paneli açılmadı.');
      await apprenticeSwitch(currentPanel).click({ timeout: 4000 });
      const empty = currentPanel.locator('.bs-se-prov-empty');
      await empty.waitFor({ state: 'visible', timeout: 4000 });
      const heading = (await currentPanel.locator('.bs-se-prov-empty-h').innerText()).trim();
      check(
        /Your Apprentice needs a provider\.|Çırağının bir sağlayıcıya ihtiyacı var\./.test(heading),
        `${theme}/${lang} empty`,
        `Sağlayıcı yok metni beklenen değil: ${heading}`,
      );
      await reveal(page, empty);
      if (names.empty !== undefined) await shot(page, names.empty);
    });

    await tryStep(`${theme}/${lang} form`, async () => {
      const currentPanel = need(panel, 'Çırak paneli açılmadı.');
      form = await addProvider(currentPanel);
      await revealTop(page, form);
      if (names.form !== undefined) await shot(page, names.form);
    });

    if (through === 'form') return;

    await tryStep(`${theme}/${lang} form filled`, async () => {
      const currentForm = need(form, 'Sağlayıcı formu açılmadı.');
      await fillQuick(page, currentForm);
      const base = await currentForm.getByLabel(/^(Base URL|Taban URL)$/).inputValue();
      check(
        base === 'http://127.0.0.1:11434/v1',
        `${theme}/${lang} preset`,
        `Ollama ön ayarı taban URL'yi doldurmadı: ${base}`,
      );
      await revealTop(page, currentForm);
      if (names.filled !== undefined) await shot(page, names.filled);
    });

    await tryStep(`${theme}/${lang} card`, async () => {
      const currentPanel = need(panel, 'Çırak paneli açılmadı.');
      const currentForm = need(form, 'Sağlayıcı formu açılmadı.');
      // In a local Ollama the key field comes hidden; for a synthetic key it is opened with the button.
      await currentForm
        .getByRole('button', { name: /My server needs a key|Sunucum anahtar istiyor/ })
        .click({ timeout: 4000 });
      await currentForm.getByLabel(/^API key$|^API anahtarı$/).fill(TEST_KEY);
      await currentForm.getByRole('button', { name: /^(Save|Kaydet)$/ }).click({ timeout: 4000 });
      card = currentPanel.locator('.bs-se-prov-card').first();
      await card.waitFor({ state: 'visible', timeout: 4000 });
      await reveal(page, card);
      if (names.card !== undefined) await shot(page, names.card);
      await checkCardEvidence(card, names.card ?? `${theme}/${lang} card`);
      await checkNoKeyLeak(page, names.card ?? `${theme}/${lang} card`);
    });

    if (through === 'card') return;

    await tryStep(`${theme}/${lang} tested`, async () => {
      const currentPanel = need(panel, 'Çırak paneli açılmadı.');
      const currentCard = need(card, 'Sağlayıcı kartı görünmedi.');
      // The Settings.tsx card actions offer only "Edit"; the connection test
      // is inside the saved form, so the form is reopened from the card.
      await currentCard.getByRole('button', { name: /^(Edit|Düzenle)$/ }).click({ timeout: 4000 });
      const currentForm = providerForm(currentPanel);
      await currentForm.waitFor({ state: 'visible', timeout: 4000 });
      await currentForm
        .getByRole('button', { name: /^(Test connection|Bağlantıyı dene)$/ })
        .click({ timeout: 4000 });
      const note = await waitForTestSuccess(currentForm);
      await reveal(page, note);
      if (names.tested !== undefined) await shot(page, names.tested);
      await checkNoKeyLeak(page, names.tested ?? `${theme}/${lang} tested`);
    });

    await tryStep(`${theme}/${lang} delete confirm`, async () => {
      const currentPanel = need(panel, 'Çırak paneli açılmadı.');
      const currentForm = providerForm(currentPanel);
      await currentForm.waitFor({ state: 'visible', timeout: 4000 });
      await currentForm.getByRole('button', { name: /^(Delete|Sil)$/ }).click({ timeout: 4000 });
      const dialog = page.getByRole('dialog', {
        name: /Delete provider\?|Sağlayıcı silinsin mi\?/,
      });
      await dialog.waitFor({ state: 'visible', timeout: 4000 });
      if (names.confirm !== undefined) await shot(page, names.confirm);
      await checkNoKeyLeak(page, names.confirm ?? `${theme}/${lang} delete-confirm`);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden', timeout: 4000 });
    });
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

try {
  preview = await startPreview({ root: ROOT, port: PORT });
  browser = await launchHeadless({ scrollbars: 'hide' });

  // A) Four themes x languages: off, empty state, form, filled form, card, test, delete.
  for (const [theme, lang] of CASES) {
    await runFlow({
      theme,
      lang,
      names: {
        off: `ap-${theme}-${lang}-off`,
        empty: `ap-${theme}-${lang}-empty`,
        form: `ap-${theme}-${lang}-form`,
        filled: `ap-${theme}-${lang}-form-filled`,
        card: `ap-${theme}-${lang}-card`,
        tested: `ap-${theme}-${lang}-tested`,
        confirm: `ap-${theme}-${lang}-delete-confirm`,
      },
    });
  }

  // B) 125%: 1152x720 CSS + dsf 1.25; up to the card step.
  await runFlow({
    theme: 'smithy-night',
    lang: 'tr',
    size: { width: 1152, height: 720, dsf: 1.25 },
    names: { card: 'ap-smithy-night-tr-125-card' },
    through: 'card',
  });

  // C) Narrow window: 1100x700; the form step.
  await runFlow({
    theme: 'smithy-day',
    lang: 'en',
    size: { width: 1100, height: 700, dsf: 1 },
    names: { form: 'ap-smithy-day-en-narrow-form' },
    through: 'form',
  });
} catch (error) {
  const message = firstLine(error);
  failures.push({ name: 'run', error: message });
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

// The report is at most 8 lines: 4 summary + at most 4 detail.
console.log(`shots: ${shots.length} → ${OUT}`);
console.log(`failures: ${failures.length}`);
console.log(`issues: ${issues.length}`);
console.log(`foreign: ${foreign.length}`);
const details = [
  ...failures.map((failure) => `${failure.name}: ${failure.error}`),
  ...issues,
  ...foreign,
];
for (const line of details.slice(0, 4)) console.log(`  ! ${line}`);

process.exit(failures.length > 0 || issues.length > 0 || foreign.length > 0 ? 1 : 0);
