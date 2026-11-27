#!/usr/bin/env node
// Real-exe reading-surface settings and book details editing run (it only produces evidence,
// it does not touch product code).
// Questions:
//   Text layout: in TXT and EPUB do the three presets (Comfortable / Balanced / Compact) look right in Smithy day/night, EN/TR and Minimal light;
//     is the reading position (the paragraph at the top of the screen) kept when the layout changes; does a single field change
//     make it "Custom"; in a PDF are the controls disabled and the hint written; does Settings > Reading write the same value;
//     when the app is closed and reopened does the setting come back from the Rust `settings`; does the EPUB's own CSS override the layout (the synthetic
//     EPUB carries a style that hides the body)?
//   Book details: menu -> "Edit details" -> title/author/series; the new title in the library and in search;
//     "Revert to file info" returns to the original; the book file bytes do not change; persistent after a restart.
// Usage: node scripts/smoke/shots-typography-real.mjs
// Prerequisite: `pnpm build` + `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Input: only synthetic files (the script produces its own long TXT/EPUB; BS_SHOT_CORPUS for the PDF).
// Output: BS_SHOT_OUT (default %TEMP%\bs-typography-real\out): PNGs and report.json.
// Data is isolated (APPDATA/LOCALAPPDATA in a temporary directory); CDP only on 127.0.0.1; the DPR is emulated with CDP (the Windows
// display/DPI setting is not touched).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { entriesFor } from '../corpus/generate-epub.mjs';
import { zipBuffer } from '../corpus/generate-cbz.mjs';
import { createHelpers, ipcInvoke, refreshLibrary } from './helpers.mjs';
import { externalRequests, sleep } from './pure.mjs';
import {
  acquireExeLock,
  appProcessCount,
  closeSession,
  findFreePort,
  launchSession,
  resolveExe,
  testEnv,
} from './session.mjs';
import { wakePointer } from './steps/_u-page.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT_SHOTS = path.join(os.tmpdir(), 'bs-real-shots');
const ROOT = path.join(os.tmpdir(), 'bs-typography-real');
const CORPUS = path.resolve(process.env.BS_SHOT_CORPUS ?? path.join(ROOT_SHOTS, 'corpus'));
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const REPORT_FILE = path.join(OUT, 'report.json');

const PRESETS = ['comfortable', 'balanced', 'compact'];
const COMBOS = [
  { key: 'day-en', theme: 'smithy-day', lang: 'en' },
  { key: 'night-tr', theme: 'smithy-night', lang: 'tr' },
  { key: 'light-en', theme: 'minimal-light', lang: 'en' },
];
const EDIT_LABEL = { en: 'Edit details', tr: 'Ayrıntıları düzenle' };
const RESET_LABEL = { en: 'Back to file info', tr: 'Dosyadaki bilgiye dön' };
const SAVE_LABEL = { en: 'Save', tr: 'Kaydet' };

const sha256File = (file) =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const report = {
  startedAt: new Date().toISOString(),
  exe: null,
  exeBytes: null,
  exeSha256Prefix: null,
  steps: [],
  measures: {},
  totals: { consoleErrors: 0, consoleWarnings: 0, pageErrors: 0, externalRequests: 0 },
  sessions: [],
  finished: false,
};

function writeReport() {
  report.totals = report.steps.reduce(
    (acc, s) => ({
      consoleErrors: acc.consoleErrors + s.consoleErrors,
      consoleWarnings: acc.consoleWarnings + s.consoleWarnings,
      pageErrors: acc.pageErrors + s.pageErrors,
      externalRequests: acc.externalRequests + s.externalRequests,
    }),
    { consoleErrors: 0, consoleWarnings: 0, pageErrors: 0, externalRequests: 0 },
  );
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

/** Synthetic long Turkish text: each paragraph carries a unique number (for position measurement). */
const paragraph = (i) =>
  `Paragraf ${i}. Işık, İstanbul’un dar sokaklarında ılık bir akşam bıraktı; şiirin ağır ağır yürüyen cümleleri, ğ ile başlayan sözcükleri bile nazikçe taşıdı. ${'Okur satırdan satıra ilerlerken sözcükler yan yana dizilir, boşluk nefes alır. '.repeat(1 + (i % 3))}`;

function buildCorpus() {
  fs.mkdirSync(WORK, { recursive: true });
  const txt = path.join(WORK, 'uzun-sakin-metin.txt');
  fs.writeFileSync(
    txt,
    Array.from({ length: 240 }, (_, i) => paragraph(i + 1)).join('\n\n'),
    'utf8',
  );
  const entries = entriesFor('synthetic-epub3.epub').map((entry) => {
    if (entry.name === 'OEBPS/content.opf') {
      return {
        ...entry,
        data: Buffer.from(
          entry.data.toString('utf8').replace('Kızıl Haritacı', 'Uzun Sakin Roman'),
          'utf8',
        ),
      };
    }
    if (entry.name === 'OEBPS/ch1.xhtml') {
      const body = Array.from({ length: 160 }, (_, i) => `<p>${paragraph(i + 1)}</p>`).join('\n');
      return {
        ...entry,
        data: Buffer.from(
          `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="tr"><head><title>Bölüm 1</title><link rel="stylesheet" href="style.css"/></head>
<body><h1 id="baslik">Bölüm 1</h1><h2 id="alt">Alt başlık</h2>${body}</body></html>`,
          'utf8',
        ),
      };
    }
    return entry;
  });
  const epub = path.join(WORK, 'uzun-sakin-roman.epub');
  fs.writeFileSync(epub, zipBuffer(entries));
  const pdf = path.join(CORPUS, 'synthetic-pdf-tr-10p.pdf');
  if (!fs.existsSync(pdf)) throw new Error('korpus dosyası yok: synthetic-pdf-tr-10p.pdf');
  return { txt, epub, pdf };
}

/** In page: the paragraph at the top of the visible reading surface (the scroll container) and the setting attributes. */
const PROBE = () => {
  const host =
    document.querySelector('.bs-rd-continuous') ?? document.querySelector('.bs-rd-page-host');
  const article = document.querySelector('.bs-text-article');
  const hostBox = host ? host.getBoundingClientRect() : null;
  const topParagraph = (() => {
    if (!hostBox) return null;
    const probe = document.elementFromPoint(
      hostBox.left + hostBox.width / 2,
      hostBox.top + Math.min(40, hostBox.height / 4),
    );
    let node = probe?.closest('p') ?? null;
    if (!node) {
      // The point left in the blank: the first visible paragraph.
      node =
        Array.from(document.querySelectorAll('.bs-text-article p')).find((p) => {
          const r = p.getBoundingClientRect();
          return r.bottom > hostBox.top + 8 && r.top < hostBox.bottom;
        }) ?? null;
    }
    return node ? (node.textContent ?? '').slice(0, 48) : null;
  })();
  const cs = article ? getComputedStyle(article) : null;
  return {
    top: topParagraph,
    scrollTop: host ? Math.round(host.scrollTop) : null,
    scrollRange: host ? Math.round(host.scrollHeight - host.clientHeight) : null,
    attrs: article
      ? {
          lines: article.dataset.bsLines ?? null,
          measure: article.dataset.bsMeasure ?? null,
          font: article.dataset.bsFont ?? null,
          margin: article.dataset.bsMargin ?? null,
        }
      : null,
    css: cs
      ? {
          lineHeight: cs.lineHeight,
          fontSize: cs.fontSize,
          fontFamily: cs.fontFamily.slice(0, 40),
          maxWidth: cs.maxWidth,
          paddingLeft: cs.paddingLeft,
          boxWidth: Math.round(article.getBoundingClientRect().width),
        }
      : null,
    hostW: hostBox ? Math.round(hostBox.width) : null,
  };
};

/** Whether the searched paragraph is visible in the scroll container and its top gap. */
const VISIBLE = (needle) => {
  const host =
    document.querySelector('.bs-rd-continuous') ?? document.querySelector('.bs-rd-page-host');
  if (!host) return { found: false, visible: false };
  const box = host.getBoundingClientRect();
  const p = Array.from(document.querySelectorAll('.bs-text-article p')).find((n) =>
    (n.textContent ?? '').startsWith(needle),
  );
  if (!p) return { found: false, visible: false };
  const r = p.getBoundingClientRect();
  return {
    found: true,
    visible: r.bottom > box.top && r.top < box.bottom,
    offset: Math.round(r.top - box.top),
  };
};

class SkipStep extends Error {
  constructor(message) {
    super(message);
    this.skip = true;
  }
}

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe))
    throw new Error(`release exe yok: ${exe} (önce pnpm tauri build --no-bundle)`);
  report.exe = exe.replaceAll(REPO, '<repo>');
  report.exeBytes = fs.statSync(exe).size;
  report.exeSha256Prefix = sha256File(exe).slice(0, 16);
  const files = buildCorpus();
  const shaBefore = { txt: sha256File(files.txt), epub: sha256File(files.epub) };

  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (name.endsWith('.png') || name === 'report.json') fs.rmSync(path.join(OUT, name));
  }
  const appData = path.join(WORK, 'AppData', 'Roaming');
  const localAppData = path.join(WORK, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // The generated TXT/EPUB is under `WORK`, the optional PDF in `CORPUS`; both in the shared test root.
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { corpus: CORPUS, work: WORK },
    ),
  };

  const helpers = createHelpers({ shotDir: OUT, repo: REPO });
  const { mask, waitState, waitLibraryReady, libraryCards, shot, openCard } = helpers;
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  let session = null;
  let emu = null;
  let nativeDpr = 1;
  let combo = COMBOS[0];
  const P = () => session.page;
  const ids = {};
  const titles = {};

  const launch = async (label) => {
    const port = await findFreePort();
    session = await launchSession({ env, exe, rec, label, port, mask });
    report.sessions.push({ label, cdpPort: port, consoleProbe: session.consoleProbe === true });
    return session.page;
  };
  const snap = async (name) => {
    const file = await shot(P(), name);
    if (!file) throw new Error(`ekran görüntüsü alınamadı: ${name}`);
    return path.basename(file);
  };
  const setViewport = async (win, dpr = nativeDpr) => {
    if (emu === null) emu = await P().context().newCDPSession(P());
    await emu.send('Emulation.setDeviceMetricsOverride', {
      width: win.width,
      height: win.height,
      deviceScaleFactor: dpr,
      mobile: false,
    });
    await sleep(500);
  };
  const clearViewport = async () => {
    if (emu === null) return;
    await emu.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    await emu.detach().catch(() => undefined);
    emu = null;
    await sleep(300);
  };
  const clickTool = async (selector) => {
    await wakePointer(P());
    await P().locator(selector).first().click({ timeout: 8000 });
    await sleep(350);
  };
  const toLibrary = async () => {
    await wakePointer(P());
    const back = P().locator('[data-bs-library]');
    if ((await back.count()) > 0) await back.first().click({ timeout: 8000 });
    else await P().locator('[data-nav="library"]').first().click({ timeout: 8000 });
    await waitLibraryReady(P());
  };
  const setLook = async (next) => {
    combo = next;
    await P().evaluate(({ theme, lang }) => {
      localStorage.setItem('bs.theme', theme);
      localStorage.setItem('bs.lang', lang);
    }, next);
    await P().reload();
    await waitLibraryReady(P(), 30_000);
  };
  const openBook = async (id, label) => {
    await openCard(P(), id);
    await waitState(P(), (s) => s.bsBook === id && s.bsPage !== null, 25_000, `açılış ${label}`);
    await sleep(1600);
  };
  const probe = () => P().evaluate(PROBE);
  /** Brings the scroll container to the `ratio` of the range and waits for it to settle. */
  const scrollTo = async (ratio) => {
    await P().evaluate((r) => {
      const host =
        document.querySelector('.bs-rd-continuous') ?? document.querySelector('.bs-rd-page-host');
      if (host) host.scrollTop = (host.scrollHeight - host.clientHeight) * r;
    }, ratio);
    await sleep(1400);
  };
  const lookOpen = async ({ typography = true } = {}) => {
    // If the window is already open, clicking again closes it; if it is open leave it as is.
    if ((await P().locator('#bs-rd-viewpop').count()) === 0) await clickTool('[data-act="look"]');
    // The Text layout section is not drawn in a PDF: the window itself is awaited.
    await P().waitForSelector(typography ? '[data-bs-typography]' : '#bs-rd-viewpop', {
      timeout: 6000,
    });
    await sleep(250);
  };
  const lookClose = async () => {
    await P().keyboard.press('Escape');
    await sleep(500);
  };
  /** Selects a preset from the View dialog; waits for the redraw + position settling. */
  const choosePreset = async (name) => {
    await lookOpen();
    await P().locator(`[data-bs-typo-preset="${name}"]`).first().click({ timeout: 6000 });
    await sleep(1800);
  };
  /** A screenshot with the View dialog open; then closes it. */
  const snapLook = async (name) => {
    const file = await snap(name);
    await lookClose();
    return file;
  };

  const step = async (id, name, fn) => {
    const c0 = rec.console.length;
    const r0 = rec.requests.length;
    const p0 = rec.pageErrors.length;
    const entry = { id, name, status: 'fail', note: '' };
    try {
      entry.note = String((await fn()) ?? '');
      entry.status = 'pass';
    } catch (error) {
      entry.status = error?.skip ? 'skip' : 'fail';
      entry.note = mask(error?.message ?? String(error)).slice(0, 700);
    }
    const span = rec.console.slice(c0);
    const errors = span.filter((e) => e.type === 'error');
    entry.consoleErrors = errors.length;
    entry.consoleWarnings = span.filter((e) => e.type === 'warning').length;
    entry.consoleErrorTexts = errors.slice(0, 3).map((e) => mask(e.text).slice(0, 200));
    entry.pageErrors = rec.pageErrors.length - p0;
    entry.externalRequests = externalRequests(rec.requests.slice(r0)).length;
    report.steps.push(entry);
    console.log(
      `[${entry.status.toUpperCase()}] ${id} ${name}${entry.note ? ` — ${entry.note}` : ''}`,
    );
    writeReport();
    return entry;
  };

  /** Cycles through the three presets in one book: attribute, computed style, position keeping and screenshot. */
  const walkPresets = async (kind, id, label) => {
    await openBook(id, label);
    await scrollTo(0.45);
    const base = await probe();
    if (base.attrs === null) throw new Error('metin yüzeyi (.bs-text-article) yok');
    const issues = [];
    const notes = [];
    const measures = {};
    let anchor = base.top;
    if (anchor === null) issues.push('üstteki paragraf bulunamadı');
    for (const name of PRESETS) {
      await choosePreset(name);
      const m = await probe();
      const vis =
        anchor === null ? { found: false, visible: false } : await P().evaluate(VISIBLE, anchor);
      const want = {
        comfortable: { lines: 'relaxed', measure: 'narrow', margin: 'wide' },
        balanced: { lines: 'normal', measure: 'medium', margin: 'medium' },
        compact: { lines: 'tight', measure: 'wide', margin: 'narrow' },
      }[name];
      if (
        m.attrs?.lines !== want.lines ||
        m.attrs?.measure !== want.measure ||
        m.attrs?.margin !== want.margin ||
        m.attrs?.font !== 'book' // the presets come with the "Book's own" font
      )
        issues.push(`${name}: öznitelikler ${JSON.stringify(m.attrs)}`);
      if (!vis.found || !vis.visible)
        issues.push(`${name}: konum kayboldu (paragraf ${vis.found ? 'ekran dışı' : 'yok'})`);
      measures[name] = { css: m.css, offset: vis.offset ?? null };
      const file = await snapLook(`${kind}-${name}-${combo.key}`);
      notes.push(`${name} lh=${m.css?.lineHeight} genişlik=${m.css?.boxWidth} konum=${vis.offset}`);
      anchor = m.top ?? anchor;
      void file;
    }
    report.measures[`${kind}-${combo.key}`] = measures;
    // Are line spacing and column width really different (the three settings must differ from each other).
    const lhs = new Set(PRESETS.map((n) => measures[n].css?.lineHeight));
    const widths = PRESETS.map((n) => measures[n].css?.boxWidth ?? 0);
    if (lhs.size < 3) issues.push(`satır aralığı ayrışmadı: ${[...lhs].join(',')}`);
    if (!(widths[0] < widths[1] && widths[1] <= widths[2]))
      issues.push(`sütun genişliği sırası bozuk: ${widths.join('<')}`);
    if (issues.length > 0) throw new Error(issues.join(' | '));
    return notes.join('; ');
  };

  /** Opens the Settings > Reading tab (sidebar -> Personalize -> all settings -> Reading). */
  const openSettingsReading = async () => {
    await toLibrary();
    await clickTool('.bs-pers');
    await clickTool('[data-bs-all-settings]');
    await P().waitForFunction(() => location.search.includes('view=settings'), null, {
      timeout: 8000,
    });
    await sleep(500);
    await clickTool('[data-tab="reading"]');
    await P().waitForSelector('[data-bs-typo-preview]', { timeout: 6000 });
    await sleep(500);
  };

  const cardTitle = (id) =>
    P().evaluate(
      (cardId) =>
        (
          document
            .querySelector(`.bs-bk[data-id="${cardId}"] .bs-bk-link`)
            ?.getAttribute('aria-label') ?? ''
        ).slice(0, 120),
      id,
    );
  const openDetails = async (id) => {
    // The card's "..." button is visible while the mouse is over it (not visible when closed).
    await P().locator(`.bs-bk[data-id="${id}"]`).first().hover({ timeout: 8000 });
    await sleep(250);
    await P().locator(`.bs-bk[data-id="${id}"] .bs-bk-more`).first().click({ timeout: 8000 });
    await sleep(250);
    await P()
      .getByRole('menuitem', { name: EDIT_LABEL[combo.lang], exact: true })
      .first()
      .click({ timeout: 6000 });
    await P().waitForSelector('[data-bs-book-details]', { timeout: 6000 });
    await sleep(350);
  };
  const dialogButton = (label) => P().locator('dialog[open] button', { hasText: label }).first();

  try {
    await step('00', 'exe açılışı (izole veri), smithy-day, EN', async () => {
      await launch('main');
      await waitLibraryReady(P(), 30_000);
      await setLook(COMBOS[0]);
      const vp = await P().evaluate(() => ({
        w: innerWidth,
        h: innerHeight,
        dpr: devicePixelRatio,
      }));
      nativeDpr = vp.dpr > 0 ? vp.dpr : 1;
      return `viewport ${vp.w}x${vp.h} dpr=${vp.dpr}`;
    });

    await step(
      '00b',
      'sentetik dosyaları ekle (IPC open_picked_path): uzun TXT, uzun EPUB, PDF',
      async () => {
        const failures = {};
        for (const [key, file] of [
          ['txt', files.txt],
          ['epub', files.epub],
          ['pdf', files.pdf],
        ]) {
          const before = new Set((await libraryCards(P())).map((c) => c.id));
          try {
            const grant = await ipcInvoke(P(), 'test_register_book', { path: file });
            await ipcInvoke(P(), 'open_picked_path', { grant });
          } catch (error) {
            failures[key] = String(error?.message ?? error);
          }
          await refreshLibrary(P());
          await waitLibraryReady(P());
          const fresh = (await libraryCards(P())).find((c) => !before.has(c.id));
          if (fresh) ids[key] = fresh.id;
        }
        const missing = ['txt', 'epub', 'pdf'].filter((k) => !ids[k]);
        if (missing.length > 0)
          throw new Error(
            `eklenemedi: ${missing
              .map((key) => `${key}${failures[key] ? ` (${failures[key]})` : ''}`)
              .join(', ')}`,
          );
        for (const key of Object.keys(ids)) titles[key] = await cardTitle(ids[key]);
        return Object.entries(titles)
          .map(([k, v]) => `${k}="${v}"`)
          .join(' ');
      },
    );

    // ---- text layout matrix: TXT and EPUB in every combination, three presets
    for (const next of COMBOS) {
      await step(
        `t-${next.key}-txt`,
        `TXT üç hazır ayar, konum korunuyor [${next.key}]`,
        async () => {
          if (combo !== next) {
            await toLibrary();
            await setLook(next);
          } else {
            await toLibrary();
          }
          return walkPresets('txt', ids.txt, 'txt');
        },
      );
      await step(
        `t-${next.key}-epub`,
        `EPUB üç hazır ayar, konum korunuyor [${next.key}]`,
        async () => {
          await toLibrary();
          return walkPresets('epub', ids.epub, 'epub');
        },
      );
    }

    await step(
      't-custom',
      'tek alan değişince hazır ayar Özel olur (satır aralığı Ferah)',
      async () => {
        await toLibrary();
        await setLook(COMBOS[0]);
        await openBook(ids.txt, 'txt');
        await choosePreset('balanced');
        await lookOpen();
        await P()
          .locator('[data-bs-typo-field="font"][data-value="sans"]')
          .first()
          .click({ timeout: 6000 });
        await sleep(1600);
        const m = await probe();
        const custom = await P().evaluate(
          () =>
            document
              .querySelector('[data-bs-typo-preset="custom"]')
              ?.getAttribute('aria-checked') ?? null,
        );
        const file = await snapLook('t-custom-sans');
        if (m.attrs?.font !== 'sans') throw new Error(`yazı tipi ${m.attrs?.font}`);
        if (custom !== 'true') throw new Error(`Özel işaretli değil: ${custom}`);
        if (!/inter/i.test(m.css?.fontFamily ?? '')) throw new Error(`aile ${m.css?.fontFamily}`);
        // Back: when Balanced is selected it returns to the "Book's own" font (the default).
        await choosePreset('balanced');
        const back = await probe();
        await lookClose();
        if (back.attrs?.font !== 'book') throw new Error('Dengeli yazı tipini geri getirmedi');
        return `${file} aile=${m.css?.fontFamily}`;
      },
    );

    await step(
      't-pdf',
      'PDF: Metin düzeni bölümü hiç çizilmez (ADR-058: çalışmayan denetim gösterilmez)',
      async () => {
        await toLibrary();
        await openBook(ids.pdf, 'pdf');
        await lookOpen({ typography: false });
        const info = await P().evaluate(() => ({
          section: document.querySelector('[data-bs-typography]') !== null,
          fields: document.querySelectorAll('[data-bs-typo-field]').length,
          presets: document.querySelectorAll('[data-bs-typo-preset]').length,
          crop: document.querySelector('[data-bs-crop-section]') !== null,
        }));
        const file = await snapLook('t-pdf-none');
        await lookClose();
        if (info.section || info.fields !== 0 || info.presets !== 0 || !info.crop)
          throw new Error(
            'PDF Metin düzeni bölümü çizilmemeli, kırpma bölümü olmalı: ' + JSON.stringify(info),
          );
        return file + ' Metin düzeni yok, kırpma bölümü var';
      },
    );

    // ---- Settings > Reading
    for (const next of COMBOS) {
      await step(`s-${next.key}`, `Ayarlar > Okuma metin düzeni [${next.key}]`, async () => {
        if (combo !== next) {
          await toLibrary();
          await setLook(next);
        }
        await openSettingsReading();
        await P().locator('[data-value="comfortable"]').first().click({ timeout: 6000 });
        await sleep(500);
        const info = await P().evaluate(() => {
          const a = document.querySelector('[data-bs-typo-preview] article');
          return {
            lines: a?.getAttribute('data-bs-lines') ?? null,
            measure: a?.getAttribute('data-bs-measure') ?? null,
            width: a ? Math.round(a.getBoundingClientRect().width) : null,
          };
        });
        const file = await snap(`s-reading-${next.key}`);
        if (info.lines !== 'relaxed' || info.measure !== 'narrow')
          throw new Error(`önizleme ${JSON.stringify(info)}`);
        return `${file} ${JSON.stringify(info)}`;
      });
    }

    await step(
      's-restart',
      "ayar uygulama kapanıp açılınca Rust settings'ten geri gelir",
      async () => {
        // Last selection: Comfortable. Set Compact and restart; the reader must be Compact.
        await P().locator('[data-value="compact"]').first().click({ timeout: 6000 });
        await sleep(600);
        await toLibrary();
        await sleep(600);
        await closeSession(session);
        session = null;
        await sleep(5000);
        await launch('second');
        await waitLibraryReady(P(), 30_000);
        await openBook(ids.txt, 'txt yeniden başlatma');
        const m = await probe();
        const file = await snap('s-restart-compact');
        if (m.attrs?.lines !== 'tight' || m.attrs?.measure !== 'wide')
          throw new Error(`geri gelmedi: ${JSON.stringify(m.attrs)}`);
        return `${file} ${JSON.stringify(m.attrs)}`;
      },
    );

    await step('t-dpr125', '%125 ekran: TXT Rahat ve Sıkı (Demirhane gündüz EN)', async () => {
      // A restart brings back the app's saved theme/language: the desired view is set up explicitly.
      await toLibrary();
      await setLook(COMBOS[0]);
      await openBook(ids.txt, 'txt %125');
      await setViewport({ width: 1440, height: 900 }, 1.25);
      await scrollTo(0.3);
      await choosePreset('comfortable');
      const a = await snapLook('t-dpr125-comfortable');
      await choosePreset('compact');
      const b = await snapLook('t-dpr125-compact');
      await clearViewport();
      return `${a} ${b}`;
    });

    // ---- book details
    await step(
      'e1',
      'menü → Ayrıntıları düzenle: diyalog açılır, alanlar dolu, boş başlık engellenir',
      async () => {
        await toLibrary();
        await setLook(COMBOS[0]);
        await openDetails(ids.txt);
        const info = await P().evaluate(() => ({
          title: document.querySelector('dialog[open] input[name="title"]')?.value ?? null,
          focused: document.activeElement?.getAttribute('name') ?? null,
        }));
        const f0 = await snap('e1-dialog');
        if (!info.title) throw new Error(`başlık alanı boş: ${JSON.stringify(info)}`);
        await P().locator('dialog[open] input[name="title"]').fill('   ');
        await sleep(250);
        const blocked = await P().evaluate(() => {
          const save = [...document.querySelectorAll('dialog[open] button')].find(
            (b) => b.textContent === 'Save',
          );
          return {
            disabled: save?.disabled ?? null,
            error: document.querySelector('dialog[open] #bs-bd-title-err')?.textContent ?? null,
          };
        });
        const f1 = await snap('e1-dialog-empty');
        if (blocked.disabled !== true || !blocked.error)
          throw new Error(`boş başlık engellenmedi: ${JSON.stringify(blocked)}`);
        return `${f0} ${f1} odak=${info.focused}`;
      },
    );

    await step(
      'e2',
      'kaydet: kütüphanede yeni başlık, yazar; Türkçe arama yeni başlığı bulur',
      async () => {
        await P().locator('dialog[open] input[name="title"]').fill('Yeni Kitap Başlığı Ğ');
        await P().locator('dialog[open] input[name="author"]').fill('Ayşe Çınar');
        await P().locator('dialog[open] input[name="series"]').fill('Atölye Dizisi');
        await dialogButton(SAVE_LABEL.en).click({ timeout: 6000 });
        await P().waitForSelector('dialog[open]', { state: 'detached', timeout: 6000 });
        await sleep(700);
        const label = await cardTitle(ids.txt);
        const f0 = await snap('e2-library-edited');
        if (!label.includes('Yeni Kitap Başlığı Ğ')) throw new Error(`kart "${label}"`);
        // Turkish folded search: "yeni kitap başlığı ğ" and "AYŞE ÇINAR" (without the dotted/dotless I trap) find the card.
        const search = P().locator('input[type="search"]').first();
        const found = [];
        for (const query of ['yeni kitap', 'AYŞE ÇINAR', 'ğ']) {
          await search.fill(query);
          await sleep(450);
          found.push(
            await P().evaluate(
              (cardId) => document.querySelector(`.bs-bk[data-id="${cardId}"]`) !== null,
              ids.txt,
            ),
          );
        }
        const f1 = await snap('e2-library-search');
        await search.fill('');
        await sleep(300);
        if (found.some((x) => !x)) throw new Error(`arama bulamadı: ${found.join(',')}`);
        return `${f0} ${f1}`;
      },
    );

    await step('e3', 'yeniden başlat: düzenleme kalıcı; okuyucu başlığı da yeni', async () => {
      await closeSession(session);
      session = null;
      // The WebView2 user data folder is not released right after close (0x800700AA): wait briefly.
      await sleep(5000);
      await launch('third');
      await waitLibraryReady(P(), 30_000);
      const label = await cardTitle(ids.txt);
      if (!label.includes('Yeni Kitap Başlığı Ğ')) throw new Error(`kart "${label}"`);
      await openBook(ids.txt, 'txt düzenlenmiş');
      const title = await P().evaluate(
        () => document.querySelector('.bs-rd-t1')?.textContent ?? document.title,
      );
      const file = await snap('e3-reader-edited-title');
      await toLibrary();
      return `${file} okuyucu başlığı="${title}"`;
    });

    await step(
      'e4',
      'Dosyadaki bilgiye dön: özgün başlık geri gelir, diyalogda özgün yazılı',
      async () => {
        await setLook(COMBOS[0]);
        await openDetails(ids.txt);
        const original = await P().evaluate(
          () => document.querySelector('dialog[open] [data-bs-book-original]')?.textContent ?? '',
        );
        const f0 = await snap('e4-dialog-edited');
        await dialogButton(RESET_LABEL.en).click({ timeout: 6000 });
        await P().waitForSelector('dialog[open]', { state: 'detached', timeout: 6000 });
        await sleep(700);
        const label = await cardTitle(ids.txt);
        const f1 = await snap('e4-library-reset');
        if (label.includes('Yeni Kitap')) throw new Error(`sıfırlanmadı: "${label}"`);
        if (!original) throw new Error('özgün başlık ipucu yok');
        return `${f0} ${f1} özgün="${original}" kart="${label}"`;
      },
    );

    await step('e5', 'TR diyalog (Demirhane gece) + EPUB düzenle/sıfırla', async () => {
      await setLook(COMBOS[1]);
      await openDetails(ids.epub);
      const f0 = await snap('e5-dialog-tr-night');
      await P().locator('dialog[open] input[name="title"]').fill('Işık İçin Yeni Ad');
      await dialogButton(SAVE_LABEL.tr).click({ timeout: 6000 });
      await P().waitForSelector('dialog[open]', { state: 'detached', timeout: 6000 });
      await sleep(600);
      const edited = await cardTitle(ids.epub);
      const f1 = await snap('e5-library-tr-night');
      await openDetails(ids.epub);
      await dialogButton(RESET_LABEL.tr).click({ timeout: 6000 });
      await P().waitForSelector('dialog[open]', { state: 'detached', timeout: 6000 });
      await sleep(600);
      const back = await cardTitle(ids.epub);
      if (!edited.includes('Işık İçin Yeni Ad')) throw new Error(`düzenlenmedi "${edited}"`);
      if (back.includes('Yeni Ad')) throw new Error(`sıfırlanmadı "${back}"`);
      return `${f0} ${f1} önce="${edited}" sonra="${back}"`;
    });

    await step('e6', 'kitap dosyalarının baytları değişmedi (SHA-256)', async () => {
      const after = { txt: sha256File(files.txt), epub: sha256File(files.epub) };
      if (after.txt !== shaBefore.txt || after.epub !== shaBefore.epub)
        throw new Error('kitap dosyası değişti');
      return `txt ${after.txt.slice(0, 12)} epub ${after.epub.slice(0, 12)} aynı`;
    });
  } finally {
    await clearViewport().catch(() => undefined);
    if (session) await closeSession(session).catch(() => undefined);
    session = null;
    report.finished = true;
    writeReport();
  }
}

const lock = await acquireExeLock();
try {
  if (appProcessCount() !== 0) throw new Error('booksmith-tauri zaten çalışıyor; önce kapatın');
  await main();
  const failed = report.steps.filter((s) => s.status === 'fail').map((s) => s.id);
  const skipped = report.steps.filter((s) => s.status === 'skip').map((s) => s.id);
  console.log(
    `bitti: ${report.steps.length} adım, başarısız: ${failed.length ? failed.join(', ') : 'yok'}, atlanan: ${skipped.length ? skipped.join(', ') : 'yok'}`,
  );
  console.log(
    `konsol hata=${report.totals.consoleErrors} uyarı=${report.totals.consoleWarnings} sayfa hatası=${report.totals.pageErrors} dış istek=${report.totals.externalRequests}`,
  );
  if (failed.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`HATA: ${error?.message ?? error}`);
  process.exitCode = 1;
  writeReport();
} finally {
  lock.release();
}
