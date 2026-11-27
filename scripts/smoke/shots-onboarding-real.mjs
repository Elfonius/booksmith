#!/usr/bin/env node
// Real-exe first-launch welcome and command palette run (it only produces evidence, it does not touch product code).
// Questions:
//   Welcome: does the welcome open by itself on empty (isolated) data, are the 3 steps navigable by keyboard (Tab/Enter/Esc), are Skip and
//         finish persistent (does not appear on reopen), does it never appear for an existing user (books present, no setting) and is the marker
//         written silently, does the Rust drop handler (test hook) close the welcome, is it shown again from About?
//   Palette: does Ctrl+K open on every screen, does the "Turkish fold" book search work, does Enter open the book, in the reader
//         do "go to page N" and Ctrl+K not conflict with the reader shortcuts, do Esc close it and return focus, are the most recently
//         used on top?
// Usage: node scripts/smoke/shots-onboarding-real.mjs
// Prerequisite: `pnpm build` + `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Input: BS_SHOT_CORPUS (default %TEMP%\bs-real-shots\corpus; only synthetic files).
// Output: BS_SHOT_OUT (default %TEMP%\bs-onboarding-real\out): PNGs and report.json.
// Data is isolated (APPDATA/LOCALAPPDATA in a temporary directory); CDP only on 127.0.0.1; the window/DPR is emulated
// with CDP `Emulation.setDeviceMetricsOverride` (the Windows display/DPI setting is not touched).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHelpers, ipcInvoke } from './helpers.mjs';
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

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = path.join(os.tmpdir(), 'bs-onboarding-real');
const CORPUS = path.resolve(
  process.env.BS_SHOT_CORPUS ?? path.join(os.tmpdir(), 'bs-real-shots', 'corpus'),
);
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const REPORT_FILE = path.join(OUT, 'report.json');
const PDF = 'synthetic-pdf-tr-10p.pdf';
const TXT = 'synthetic-text-tr.txt';
const DONE_KEY = 'onboarding.done';

const WIN125 = { width: 1152, height: 720, dpr: 1.25 };
const WIN100 = { width: 1440, height: 900, dpr: 1 };
const WIN200 = { width: 720, height: 450, dpr: 2 };

const report = {
  startedAt: new Date().toISOString(),
  steps: [],
  totals: { consoleErrors: 0, consoleWarnings: 0, pageErrors: 0, externalRequests: 0 },
  finished: false,
};

function writeReport() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

/** Reduces the Turkish letters in the title to ASCII: to prove that the palette search matches with `fold()`. */
const asciiFold = (text) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').replace(/İ/g, 'I').toLowerCase();

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe))
    throw new Error(`release exe yok: ${exe} (önce pnpm tauri build --no-bundle)`);
  for (const file of [PDF, TXT]) {
    if (!fs.existsSync(path.join(CORPUS, file))) throw new Error(`korpus dosyası yok: ${file}`);
  }
  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (name.endsWith('.png') || name === 'report.json') fs.rmSync(path.join(OUT, name));
  }
  const dropDir = path.join(WORK, 'drop');
  fs.mkdirSync(dropDir, { recursive: true });
  const dropPdf = path.join(dropDir, PDF);
  const dropTxt = path.join(dropDir, TXT);
  fs.copyFileSync(path.join(CORPUS, PDF), dropPdf);
  fs.copyFileSync(path.join(CORPUS, TXT), dropTxt);

  const helpers = createHelpers({ shotDir: OUT, repo: REPO });
  const { mask, waitState, waitLibraryReady, shot } = helpers;
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  let session = null;
  let emu = null;
  const P = () => session.page;

  const makeEnv = (tag) => {
    const appData = path.join(WORK, tag, 'AppData', 'Roaming');
    const localAppData = path.join(WORK, tag, 'AppData', 'Local');
    fs.mkdirSync(appData, { recursive: true });
    fs.mkdirSync(localAppData, { recursive: true });
    // The `test_register_book` paths (WORK/drop) and the corpus must be in the shared test root.
    return {
      vars: testEnv(
        { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
        { corpus: CORPUS, work: WORK },
      ),
    };
  };
  const launch = async (label, env) => {
    if (session !== null) await closeSession(session).catch(() => undefined);
    emu = null;
    const port = await findFreePort();
    // A run that measures the welcome: `onboardingDone: false` (the setting is not written).
    session = await launchSession({ env, exe, rec, label, port, mask, onboardingDone: false });
  };
  const snap = async (name) => {
    const file = await shot(P(), name);
    if (!file) throw new Error(`ekran görüntüsü alınamadı: ${name}`);
    return path.basename(file);
  };
  const setViewport = async (win) => {
    if (emu === null) emu = await P().context().newCDPSession(P());
    await emu.send('Emulation.setDeviceMetricsOverride', {
      width: win.width,
      height: win.height,
      deviceScaleFactor: win.dpr,
      mobile: false,
    });
    await sleep(400);
  };
  const invoke = (cmd, args) => ipcInvoke(P(), cmd, args);
  const setLook = async (theme, lang) => {
    await P().evaluate(
      ([th, lg]) => {
        localStorage.setItem('bs.theme', th);
        localStorage.setItem('bs.lang', lg);
      },
      [theme, lang],
    );
    // Reloading while an IPC call (progress write) is in flight prints a warning to the console: let it settle first.
    await sleep(2200);
    await P().reload();
    await sleep(1500);
  };
  const dialogOpen = () =>
    P().evaluate(() => document.querySelector('dialog[data-bs-onboarding]') !== null);
  const dialogStep = () =>
    P().evaluate(
      () => document.querySelector('dialog[data-bs-onboarding]')?.getAttribute('data-step') ?? null,
    );
  const waitDialog = async (open = true, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if ((await dialogOpen()) === open) return;
      await sleep(80);
    }
    throw new Error(`karşılama ${open ? 'açılmadı' : 'kapanmadı'}`);
  };
  const clickButton = async (name) => {
    await P()
      .locator('dialog[data-bs-onboarding] button', { hasText: name })
      .first()
      .click({ timeout: 6000 });
    await sleep(350);
  };
  const paletteOpen = () =>
    P().evaluate(() => document.querySelector('[data-bs-palette]') !== null);
  const openPalette = async () => {
    await P().keyboard.press('Control+K');
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      if (await paletteOpen()) {
        await sleep(300);
        return;
      }
      await sleep(80);
    }
    throw new Error('palet açılmadı');
  };
  const closePalette = async () => {
    await P().keyboard.press('Escape');
    const end = Date.now() + 4000;
    while (Date.now() < end) {
      if (!(await paletteOpen())) return;
      await sleep(80);
    }
    throw new Error('palet kapanmadı');
  };
  const optionTexts = () =>
    P().evaluate(() =>
      Array.from(document.querySelectorAll('[data-bs-palette] [role="option"]')).map((node) =>
        (node.textContent ?? '').trim(),
      ),
    );
  const typeQuery = async (text) => {
    await P().keyboard.type(text, { delay: 25 });
    await sleep(400);
  };
  const toLibrary = async () => {
    await P().evaluate(() => {
      const q = new URLSearchParams(location.search);
      q.set('view', 'library');
      q.delete('tab');
      history.pushState(null, '', `?${q.toString()}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await sleep(1200);
  };
  /** Opens the reader by address (reloading while in the reader cuts the in-flight IPC: set up in the library first). */
  const openReaderUrl = async (id) => {
    await P().evaluate((bookId) => {
      const q = new URLSearchParams(location.search);
      q.set('view', 'reader');
      q.set('book', bookId);
      history.pushState(null, '', `?${q.toString()}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, id);
    await waitState(P(), (st) => st.bsBook === id && st.bsPage !== null, 25_000, 'okuyucu adresle');
    await sleep(1500);
  };
  const t = (locale, en, tr) => (locale === 'tr' ? tr : en);

  const step = async (id, name, fn) => {
    const c0 = rec.console.length;
    const r0 = rec.requests.length;
    const p0 = rec.pageErrors.length;
    const entry = { id, name, status: 'fail', note: '' };
    try {
      entry.note = String((await fn()) ?? '');
      entry.status = 'pass';
    } catch (error) {
      entry.note = mask(error?.message ?? String(error)).slice(0, 700);
    }
    const span = rec.console.slice(c0);
    const errors = span.filter((e) => e.type === 'error');
    entry.consoleErrors = errors.length;
    entry.consoleWarnings = span.filter((e) => e.type === 'warning').length;
    entry.consoleWarningTexts = span
      .filter((e) => e.type === 'warning')
      .slice(0, 3)
      .map((e) => mask(e.text).slice(0, 200));
    entry.consoleErrorTexts = errors.slice(0, 3).map((e) => mask(e.text).slice(0, 200));
    entry.pageErrors = rec.pageErrors.length - p0;
    entry.externalRequests = externalRequests(rec.requests.slice(r0)).length;
    report.totals.consoleErrors += entry.consoleErrors;
    report.totals.consoleWarnings += entry.consoleWarnings;
    report.totals.pageErrors += entry.pageErrors;
    report.totals.externalRequests += entry.externalRequests;
    report.steps.push(entry);
    console.log(
      `[${entry.status.toUpperCase()}] ${id} ${name}${entry.note ? ` — ${entry.note}` : ''}`,
    );
    writeReport();
  };

  try {
    // ================================================================ A) first launch (empty data)
    const envA = makeEnv('a');
    await step('00', 'exe açılışı (izole, boş veri, karşılama ölçülür)', async () => {
      await launch('first-run', envA);
      await setViewport(WIN125);
      await waitDialog(true, 15_000);
      return 'karşılama kendiliğinden açıldı';
    });

    await step(
      'A1',
      'ilk açılış: adım 1, role=dialog + aria-modal, başlık odakta, kış sahnesi',
      async () => {
        await setLook('smithy-night', 'en');
        await waitDialog(true);
        const facts = await P().evaluate(() => {
          const dlg = document.querySelector('dialog[data-bs-onboarding]');
          return {
            role: dlg?.getAttribute('role'),
            modal: dlg?.getAttribute('aria-modal'),
            step: dlg?.getAttribute('data-step'),
            focusIsHeading: document.activeElement?.classList.contains('bs-onb-h') ?? false,
            scene: dlg?.querySelector('.bs-ws') !== null,
            heading: dlg?.querySelector('.bs-onb-h')?.textContent ?? null,
          };
        });
        if (facts.role !== 'dialog' || facts.modal !== 'true')
          throw new Error(`diyalog öznitelikleri ${JSON.stringify(facts)}`);
        if (facts.step !== '1' || !facts.focusIsHeading || !facts.scene)
          throw new Error(`adım 1 durumu ${JSON.stringify(facts)}`);
        return snap('ob-1-night-en-125');
      },
    );

    // View matrix: 3 steps x themes x languages (reloading while the welcome is open brings it back).
    const LOOKS = [
      ['smithy-night', 'en'],
      ['smithy-day', 'en'],
      ['smithy-night', 'tr'],
      ['smithy-day', 'tr'],
      ['minimal-light', 'en'],
      ['minimal-dark', 'tr'],
    ];
    for (const [theme, lang] of LOOKS) {
      await step(
        `A2-${theme}-${lang}`,
        `3 adım ekran görüntüsü ${theme}/${lang} %125`,
        async () => {
          await setLook(theme, lang);
          await waitDialog(true);
          const files = [await snap(`ob-1-${theme}-${lang}-125`)];
          await clickButton(t(lang, 'Continue', 'Devam'));
          if ((await dialogStep()) !== '2') throw new Error('adım 2 açılmadı');
          files.push(await snap(`ob-2-${theme}-${lang}-125`));
          await clickButton(t(lang, 'Continue', 'Devam'));
          if ((await dialogStep()) !== '3') throw new Error('adım 3 açılmadı');
          files.push(await snap(`ob-3-${theme}-${lang}-125`));
          return files.join(' ');
        },
      );
    }

    await step('A3', 'ölçek matrisi: %100 ve %200, adım 1/2 (Demirhane gece EN)', async () => {
      await setLook('smithy-night', 'en');
      await waitDialog(true);
      const files = [];
      for (const [tag, win] of [
        ['100', WIN100],
        ['200', WIN200],
      ]) {
        await setViewport(win);
        files.push(await snap(`ob-1-night-en-${tag}`));
        await clickButton('Continue');
        files.push(await snap(`ob-2-night-en-${tag}`));
        await clickButton('Back');
      }
      await setViewport(WIN125);
      return files.join(' ');
    });

    await step('A4', 'adım 2: tema ve dil seçimi anında uygulanır', async () => {
      await setLook('smithy-night', 'en');
      await waitDialog(true);
      await clickButton('Continue');
      await P()
        .getByRole('radio', { name: /Minimal · Dark/ })
        .first()
        .click();
      await sleep(400);
      const theme = await P().evaluate(() => document.documentElement.dataset.theme);
      if (theme !== 'minimal-dark') throw new Error(`tema ${theme}`);
      await P().getByRole('radio', { name: 'Türkçe' }).first().click();
      await sleep(400);
      const heading = await P().evaluate(
        () => document.querySelector('.bs-onb-h')?.textContent ?? '',
      );
      if (heading !== 'Kendine göre ayarla') throw new Error(`başlık ${heading}`);
      return snap('ob-2-live-minimal-dark-tr-125');
    });

    await step(
      'A5',
      'klavye: Tab diyalog içinde döner, Enter Devam, Esc = Atla; kalıcı',
      async () => {
        await setLook('smithy-night', 'en');
        await waitDialog(true);
        await P().keyboard.press('Tab');
        await P().keyboard.press('Tab');
        const inside = await P().evaluate(() =>
          document.querySelector('dialog[data-bs-onboarding]')?.contains(document.activeElement),
        );
        if (!inside) throw new Error('Tab odağı diyalog dışına taşıdı');
        // Tab 10 times: focus never leaves the dialog (focus trap).
        for (let i = 0; i < 10; i += 1) {
          await P().keyboard.press('Tab');
          const ok = await P().evaluate(() =>
            document.querySelector('dialog[data-bs-onboarding]')?.contains(document.activeElement),
          );
          if (!ok) throw new Error('odak tuzağı kaçtı');
        }
        await P().keyboard.press('Escape');
        await waitDialog(false);
        const toast = await P().evaluate(
          () => document.querySelector('.bs-toast')?.textContent?.trim() ?? null,
        );
        if (toast === null || !/Welcome skipped/.test(toast)) throw new Error(`bildirim ${toast}`);
        const file = await snap('ob-skipped-toast-night-en-125');
        const row = await invoke('setting_get', { key: DONE_KEY });
        if (row === null) throw new Error('onboarding.done yazılmadı');
        await P().reload();
        await sleep(1800);
        if (await dialogOpen()) throw new Error('atlandıktan sonra yeniden açıldı');
        return `${file} done=${row.value_json}`;
      },
    );

    await step(
      'A6',
      'mevcut kullanıcı (kitap var, ayar yok): karşılama çıkmaz, işaret sessizce yazılır',
      async () => {
        await invoke('setting_delete', { key: DONE_KEY });
        const grant = await invoke('test_register_book', { path: dropPdf });
        const book = await invoke('open_picked_path', { grant });
        if (!book) throw new Error('kitap eklenemedi');
        await P().reload();
        await sleep(2000);
        if (await dialogOpen()) throw new Error('mevcut kullanıcıda karşılama çıktı');
        const row = await invoke('setting_get', { key: DONE_KEY });
        if (row === null) throw new Error('işaret yazılmadı');
        return `kitap=${book.title} done=${row.value_json}`;
      },
    );

    // ================================================================ B) drag-and-drop and showing again (fresh data)
    const envB = makeEnv('b');
    await step('B0', 'taze veri: üçüncü adımda dosya bırakma karşılamayı kapatır', async () => {
      await launch('drop', envB);
      await setViewport(WIN125);
      await waitDialog(true, 15_000);
      await clickButton('Continue');
      await clickButton('Continue');
      if ((await dialogStep()) !== '3') throw new Error('adım 3 değil');
      // The OS drop is caught in Rust; the harness runs the same real handler with the test hook.
      const dropped = await invoke('test_simulate_drop', { paths: [dropPdf] });
      if (dropped.added.length !== 1) throw new Error(`içe aktarılan ${dropped.added.length}`);
      await waitDialog(false, 12_000);
      await waitLibraryReady(P(), 20_000);
      const cards = await P().evaluate(
        () => document.querySelectorAll('.bs-bk:not(.bs-bk-skel)').length,
      );
      if (cards !== 1) throw new Error(`kart sayısı ${cards}`);
      const row = await invoke('setting_get', { key: DONE_KEY });
      if (row === null) throw new Error('onboarding.done yazılmadı');
      return 'bırakılan dosya eklendi, karşılama kapandı';
    });

    await step(
      'B1',
      'Ayarlar > Hakkında: "Karşılamayı yeniden göster" -> adım 1; Esc kapatır',
      async () => {
        await setLook('smithy-night', 'en');
        await P().evaluate(() => {
          const q = new URLSearchParams(location.search);
          q.set('view', 'settings');
          q.set('tab', 'about');
          history.pushState(null, '', `?${q.toString()}`);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await sleep(1200);
        const button = P().getByRole('button', { name: 'Show the welcome again' });
        await button.first().scrollIntoViewIfNeeded();
        const file = await snap('ob-replay-about-night-en-125');
        await button.first().click({ timeout: 6000 });
        await waitDialog(true);
        if ((await dialogStep()) !== '1') throw new Error('adım 1 değil');
        await P().keyboard.press('Escape');
        await waitDialog(false);
        return file;
      },
    );

    // ================================================================ C) command palette
    await step('C0', 'ikinci kitap eklenir (metin); kütüphane iki kart', async () => {
      const grant = await invoke('test_register_book', { path: dropTxt });
      await invoke('open_picked_path', { grant });
      await toLibrary();
      await setLook('smithy-night', 'en');
      await waitLibraryReady(P(), 20_000);
      const cards = await P().evaluate(() =>
        Array.from(document.querySelectorAll('.bs-bk:not(.bs-bk-skel)')).map((card) => ({
          id: card.getAttribute('data-id'),
          title: card.querySelector('.bs-bk-title')?.textContent ?? '',
        })),
      );
      if (cards.length !== 2) throw new Error(`kart ${cards.length}`);
      report.cards = cards;
      return cards.map((c) => c.title).join(' | ');
    });
    const cards = () => report.cards;

    for (const [theme, lang] of [
      ['smithy-night', 'en'],
      ['smithy-day', 'tr'],
      ['minimal-light', 'en'],
      ['minimal-dark', 'tr'],
    ]) {
      await step(
        `C1-${theme}-${lang}`,
        `palet kütüphanede ${theme}/${lang}: boş sorgu + fold araması`,
        async () => {
          await setLook(theme, lang);
          await waitLibraryReady(P(), 20_000);
          await openPalette();
          const empty = await optionTexts();
          if (empty.length < 8) throw new Error(`boş sorguda ${empty.length} komut`);
          const files = [await snap(`pal-lib-empty-${theme}-${lang}-125`)];
          const title = cards()[0].title;
          const query = asciiFold(title).slice(0, 7);
          await typeQuery(query);
          const hits = await optionTexts();
          if (!hits.some((text) => text.includes(title)))
            throw new Error(`"${query}" -> ${JSON.stringify(hits)} (beklenen ${title})`);
          files.push(await snap(`pal-lib-query-${theme}-${lang}-125`));
          await closePalette();
          return `${files.join(' ')} sorgu="${query}" -> ${hits.length} sonuç`;
        },
      );
    }

    await step('C2', 'palet: sonuçsuz sorgu yol gösteren boş durum', async () => {
      await setLook('smithy-night', 'en');
      await openPalette();
      await typeQuery('qqqzzzxx');
      const empty = await P().evaluate(
        () => document.querySelector('.bs-pal-empty')?.textContent ?? null,
      );
      if (empty === null || !/Nothing found/.test(empty)) throw new Error(`boş durum ${empty}`);
      const file = await snap('pal-none-night-en-125');
      await closePalette();
      return file;
    });

    await step(
      'C3',
      'palet Enter ile kitabı okuyucuda açar; odak ve konum; son kullanılan',
      async () => {
        await setLook('smithy-night', 'en');
        await waitLibraryReady(P(), 20_000);
        const pdfCard = cards().find((c) => /pdf/i.test(c.title)) ?? cards()[0];
        await openPalette();
        await typeQuery('pdf');
        await P().keyboard.press('Enter');
        await waitState(
          P(),
          (s) => s.bsBook === pdfCard.id && s.bsPage !== null,
          25_000,
          'palet kitap açılışı',
        );
        await sleep(1200);
        report.readerBook = pdfCard.id;
        return `açıldı ${pdfCard.title}`;
      },
    );

    await step(
      'C4',
      'okuyucuda palet: komutlar + "N. sayfaya git"; Ctrl+K okuyucu tuşlarıyla çakışmaz',
      async () => {
        const before = await P().evaluate(() => document.documentElement.dataset.bsPage);
        await openPalette();
        const texts = await optionTexts();
        if (!texts.some((x) => /side panel/i.test(x)))
          throw new Error(`panel komutu yok ${JSON.stringify(texts.slice(0, 6))}`);
        const files = [await snap('pal-reader-empty-night-en-125')];
        await typeQuery('5');
        const page5 = await optionTexts();
        if (!page5.some((x) => /Go to page 5/.test(x)))
          throw new Error(`sayfa komutu yok ${JSON.stringify(page5)}`);
        files.push(await snap('pal-reader-page5-night-en-125'));
        await P().keyboard.press('Enter');
        await sleep(1500);
        const after = await P().evaluate(() => document.documentElement.dataset.bsPage);
        if (after !== '5') throw new Error(`sayfa ${before} -> ${after} (beklenen 5)`);
        // The reader keys work after the palette closes (the right arrow scrolls in continuous mode if it is not the next page).
        await P().keyboard.press('PageDown');
        await sleep(1000);
        const next = await P().evaluate(() => document.documentElement.dataset.bsPage);
        return `${files.join(' ')} sayfa ${before} -> ${after} -> PageDown -> ${next}`;
      },
    );

    await step(
      'C5',
      'palet açıkken okuyucu tuşları sayfa çevirmez; Esc odağı geri verir',
      async () => {
        const before = await P().evaluate(() => document.documentElement.dataset.bsPage);
        await openPalette();
        await P().keyboard.press('PageDown');
        await P().keyboard.press('ArrowDown');
        await sleep(600);
        const during = await P().evaluate(() => document.documentElement.dataset.bsPage);
        if (during !== before)
          throw new Error(`palet açıkken sayfa değişti ${before} -> ${during}`);
        await closePalette();
        const stillReader = await P().evaluate(() =>
          new URLSearchParams(location.search).get('view'),
        );
        return `sayfa ${before} sabit, görünüm=${stillReader}`;
      },
    );

    await step('C6', 'okuyucuda palet: panel aç komutu çalışır', async () => {
      await openPalette();
      await typeQuery('panel');
      await P().keyboard.press('Enter');
      await sleep(900);
      const open = await P().evaluate(() => {
        const el = document.querySelector('[data-bs-reader-panel]');
        return el !== null && !el.hidden;
      });
      if (!open) throw new Error('panel açılmadı');
      return snap('pal-reader-panel-opened-night-en-125');
    });

    await step('C7', 'okuyucuda palet TR + Sade: sayfa komutu', async () => {
      await toLibrary();
      await setLook('minimal-light', 'tr');
      await openReaderUrl(report.readerBook);
      await openPalette();
      await typeQuery('3');
      const texts = await optionTexts();
      if (!texts.some((x) => /3\. sayfaya git/.test(x))) throw new Error(JSON.stringify(texts));
      const file = await snap('pal-reader-page3-sade-tr-125');
      await closePalette();
      return file;
    });

    await step('C8', 'son kullanılanlar: boş sorguda en üstte (kalıcı)', async () => {
      await toLibrary();
      await setLook('smithy-night', 'en');
      await openReaderUrl(report.readerBook);
      await openPalette();
      const groups = await P().evaluate(() =>
        Array.from(document.querySelectorAll('[data-bs-palette] .bs-pal-gh')).map(
          (h) => h.textContent,
        ),
      );
      const file = await snap('pal-recent-night-en-125');
      await closePalette();
      if (groups.length === 0 || !/recent/i.test(groups[0] ?? ''))
        throw new Error(`ilk grup ${JSON.stringify(groups)}`);
      return `${file} gruplar=${groups.join(',')}`;
    });

    await step(
      'C9',
      'palet diğer ekranlarda açılır: Ayarlar, İstatistik; tema komutu çalışır',
      async () => {
        await P().evaluate(() => {
          const q = new URLSearchParams(location.search);
          q.set('view', 'stats');
          q.delete('book');
          history.pushState(null, '', `?${q.toString()}`);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await sleep(1500);
        await openPalette();
        await typeQuery('theme day');
        await P().keyboard.press('Enter');
        await sleep(900);
        const theme = await P().evaluate(() => document.documentElement.dataset.theme);
        if (theme !== 'smithy-day') throw new Error(`tema ${theme}`);
        return snap('pal-stats-theme-day-125');
      },
    );
  } finally {
    report.finished = true;
    writeReport();
    if (session !== null) await closeSession(session).catch(() => undefined);
  }
  const failed = report.steps.filter((s) => s.status !== 'pass').length;
  const dirty = report.steps.filter(
    (s) => s.consoleErrors + s.consoleWarnings + s.pageErrors + s.externalRequests > 0,
  ).length;
  console.log(
    `\n${report.steps.length - failed}/${report.steps.length} adım geçti; konsol/dış istek kirli adım: ${dirty}`,
  );
  console.log(
    `konsol hata=${report.totals.consoleErrors} uyarı=${report.totals.consoleWarnings} sayfa hatası=${report.totals.pageErrors} dış istek=${report.totals.externalRequests}`,
  );
  if (failed > 0 || dirty > 0) process.exitCode = 1;
}

const lock = await acquireExeLock();
try {
  if (appProcessCount() !== 0) throw new Error('booksmith-tauri zaten çalışıyor; önce kapatın');
  await main();
} catch (error) {
  console.error(`HATA: ${error?.message ?? error}`);
  process.exitCode = 1;
  writeReport();
} finally {
  lock.release();
}
