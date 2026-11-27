#!/usr/bin/env node
// Real-exe "first 60 seconds" run (it only produces evidence, it does not touch product code).
// Scope: empty library (drop area, no strip) 4 themes x EN/TR; the drag-and-drop path (Rust drop_import;
// the harness runs the real handler with the `test_simulate_drop` hook, no DOM imitation);
// the first-book hint strip (once, in front of the plaque); the "Continue" card (with real progress data, ABSENT without progress);
// remove -> toast -> Undo (progress is kept, the file does not change), it stays removed when the time runs out.
// Usage: node scripts/smoke/shots-firstminute-real.mjs
// Prerequisite: `pnpm build` + `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Input: BS_SHOT_CORPUS (the same synthetic files as shots-real.mjs; no personal files).
// Output: BS_SHOT_OUT (default %TEMP%\bs-firstminute\out): PNGs and report.json. Data is isolated (APPDATA temporary).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHelpers, ipcInvoke, refreshLibrary } from './helpers.mjs';
import { externalRequests, sleep } from './pure.mjs';
import { closeSession, findFreePort, launchSession, resolveExe, testEnv } from './session.mjs';
import { wakePointer } from './steps/_u-page.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = path.join(os.tmpdir(), 'bs-firstminute');
const CORPUS = path.resolve(
  process.env.BS_SHOT_CORPUS ?? path.join(os.tmpdir(), 'bs-real-shots', 'corpus'),
);
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const REPORT_FILE = path.join(OUT, 'report.json');
const PDF = 'synthetic-pdf-tr-10p.pdf';
const TXT = 'synthetic-text-tr.txt';
const HINT_KEY = 'library.hint.done';

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const report = { startedAt: new Date().toISOString(), steps: [], sessions: [], finished: false };

function writeReport() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe)) throw new Error(`release exe yok: ${exe}`);
  for (const file of [PDF, TXT]) {
    if (!fs.existsSync(path.join(CORPUS, file))) throw new Error(`korpus dosyası yok: ${file}`);
  }
  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (name.endsWith('.png') || name === 'report.json') fs.rmSync(path.join(OUT, name));
  }
  const appData = path.join(WORK, 'AppData', 'Roaming');
  const localAppData = path.join(WORK, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // Files to drop: synthetic book copies + an unsupported file + a folder (the source corpus is preserved).
  const dropDir = path.join(WORK, 'drop');
  fs.mkdirSync(path.join(dropDir, 'Klasor'), { recursive: true });
  const dropPdf = path.join(dropDir, PDF);
  const dropTxt = path.join(dropDir, TXT);
  fs.copyFileSync(path.join(CORPUS, PDF), dropPdf);
  fs.copyFileSync(path.join(CORPUS, TXT), dropTxt);
  const dropPng = path.join(dropDir, 'foto.png');
  fs.writeFileSync(dropPng, Buffer.from('not a book'));
  const pdfSha = sha(dropPdf);

  // The shared test root; the corpus and the drop folder (WORK/drop) must be under the root.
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
  const P = () => session.page;

  const snap = async (name) => {
    const file = await shot(P(), name);
    if (!file) throw new Error(`ekran görüntüsü alınamadı: ${name}`);
    return path.basename(file);
  };
  const invoke = (cmd, args) => ipcInvoke(P(), cmd, args);
  const emit = (event, payload) => invoke('plugin:event|emit', { event, payload });
  const setLook = async (theme, lang) => {
    await P().evaluate(
      ([th, lg]) => {
        localStorage.setItem('bs.theme', th);
        localStorage.setItem('bs.lang', lg);
      },
      [theme, lang],
    );
    // Reloading while an IPC call is in flight prints "Couldn't find callback id" to the console: let it settle first.
    await sleep(1500);
    await P().reload();
    await waitLibraryReady(P(), 30_000);
    await sleep(500);
  };
  const toast = () =>
    P().evaluate(() => document.querySelector('.bs-toast')?.textContent?.trim() ?? null);
  const waitToast = async (re, ms = 8000) => {
    const end = Date.now() + ms;
    let last = null;
    while (Date.now() < end) {
      last = await toast();
      if (last !== null && re.test(last)) return last;
      await sleep(80);
    }
    throw new Error(`toast beklenen metni vermedi: ${JSON.stringify(last)}`);
  };
  const count = (selector) => P().evaluate((s) => document.querySelectorAll(s).length, selector);
  const resumeInfo = () =>
    P().evaluate(() => {
      const card = document.querySelector('.bs-lib-resume');
      if (card === null) return null;
      return {
        title: card.querySelector('.bs-lr-title')?.textContent ?? null,
        meta: card.querySelector('.bs-lr-meta')?.textContent ?? null,
        hasButton: card.querySelector('a.bs-lr-go') !== null,
      };
    });

  const step = async (id, name, fn) => {
    const c0 = rec.console.length;
    const r0 = rec.requests.length;
    const p0 = rec.pageErrors.length;
    const entry = { id, name, status: 'fail', note: '' };
    try {
      entry.note = String((await fn()) ?? '');
      entry.status = 'pass';
    } catch (error) {
      entry.note = mask(error?.message ?? String(error)).slice(0, 500);
    }
    const span = rec.console.slice(c0);
    entry.consoleErrors = span.filter((e) => e.type === 'error').length;
    entry.consoleWarnings = span.filter((e) => e.type === 'warning').length;
    entry.consoleTexts = span.slice(0, 3).map((e) => mask(e.text).slice(0, 200));
    entry.pageErrors = rec.pageErrors.length - p0;
    entry.externalRequests = externalRequests(rec.requests.slice(r0)).length;
    report.steps.push(entry);
    console.log(
      `[${entry.status.toUpperCase()}] ${id} ${name}${entry.note ? ` — ${entry.note}` : ''}`,
    );
    writeReport();
  };

  try {
    await step('00', 'exe açılışı (izole veri)', async () => {
      const port = await findFreePort();
      session = await launchSession({ env, exe, rec, label: 'main', port, mask });
      report.sessions.push({ cdpPort: port });
      await waitLibraryReady(P(), 30_000);
      return 'ok';
    });

    // ---- 1) empty library: 4 themes x EN/TR; NO strip, drop area PRESENT, NO plaque/hint/card
    for (const [theme, lang, name] of [
      ['smithy-day', 'en', 'day-en'],
      ['smithy-night', 'en', 'night-en'],
      ['smithy-day', 'tr', 'day-tr'],
      ['smithy-night', 'tr', 'night-tr'],
      ['minimal-light', 'en', 'sade-light-en'],
      ['minimal-dark', 'tr', 'sade-dark-tr'],
    ]) {
      await step(`E-${name}`, `boş kütüphane ${name}: bırak alanı, şerit yok`, async () => {
        await setLook(theme, lang);
        const facts = await P().evaluate(() => {
          const vis = (e) => e !== null && e.getBoundingClientRect().width > 0;
          return {
            drop: vis(document.querySelector('.bs-lib-invite .bs-lib-drop')),
            add: vis(document.querySelector('.bs-lib-invite .bs-btn-primary')),
            forge: document.querySelector('.bs-lib-invite-art[data-art="forge"]') !== null,
            strips: document.querySelectorAll('.bs-wk-today, .bs-lib-hint, .bs-lib-resume').length,
            folderBtn: [...document.querySelectorAll('.bs-lib-invite .bs-btn')].length,
            plates: document.querySelectorAll('.bs-lib-invite .bs-btn-plate').length,
          };
        });
        if (!facts.drop || !facts.add)
          throw new Error(`bırak alanı/Kitap ekle görünmüyor ${JSON.stringify(facts)}`);
        if (facts.forge) throw new Error('ocak şeridi hâlâ var');
        if (facts.strips !== 0) throw new Error('boş kütüphanede şerit/kart çizildi');
        // In an empty library the primary "Add book" + a single secondary "Choose folder" plaque (two buttons, no others).
        if (facts.folderBtn !== 2 || facts.plates !== 1)
          throw new Error(
            `boş kütüphanede Kitap ekle + Klasör seç (2 düğme, 1 plaket) olmalı: ${facts.folderBtn}/${facts.plates}`,
          );
        return snap(`fm-empty-${name}`);
      });
    }

    // ---- 2) drag-and-drop
    await step(
      'D1',
      'sürüklerken örtü görünür, ayrılınca kalkar (tauri://drag-enter/leave)',
      async () => {
        await setLook('smithy-night', 'en');
        await emit('tauri://drag-enter', { paths: [dropPdf], position: { x: 10, y: 10 } });
        await sleep(300);
        if ((await count('.bs-lib-dropveil')) !== 1) throw new Error('örtü çizilmedi');
        const file = await snap('fm-drag-veil-night-en');
        await emit('tauri://drag-leave', null);
        await sleep(250);
        if ((await count('.bs-lib-dropveil')) !== 0) throw new Error('örtü kalkmadı');
        return file;
      },
    );

    await step(
      'D2',
      'desteklenmeyen dosya + klasör: sakin ileti; UNC: kanca kök dışını reddeder',
      async () => {
        // The real drop handler is run with the test hook (not a DOM imitation).
        await invoke('test_simulate_drop', { paths: [dropPng] });
        const png = await waitToast(/can.t be added|eklenemez/i);
        await snap('fm-drop-unsupported-night-en');
        await invoke('test_simulate_drop', { paths: [path.join(dropDir, 'Klasor')] });
        await waitToast(/can.t be added|eklenemez/i);
        // A UNC path is outside the test root: the hook rejects it, the product does not take a raw path from the renderer.
        let refused = null;
        try {
          await invoke('test_simulate_drop', {
            paths: ['\\\\sunucu\\paylasim\\kitap.pdf'],
          });
        } catch (error) {
          refused = String(error?.message ?? error);
        }
        if (refused === null || !/test-root-required/.test(refused))
          throw new Error(`UNC kancası reddetmedi: ${refused}`);
        const page = await invoke('library_books', { offset: 0, limit: 50 });
        if (page.total !== 0)
          throw new Error(`reddedilen dosyalar kütüphaneye girdi: ${page.total}`);
        return `png="${png}" unc=test-root-required`;
      },
    );

    await step(
      'D3',
      'geçerli iki dosya bırakılır: kütüphaneye girer, kaynak dosya değişmez',
      async () => {
        const dropped = await invoke('test_simulate_drop', { paths: [dropPdf, dropTxt] });
        if (dropped.added.length !== 2) throw new Error(`içe aktarılan ${dropped.added.length}`);
        await waitToast(/2 books added|2 kitap/i);
        await refreshLibrary(P());
        await waitLibraryReady(P());
        const cards = await libraryCards(P());
        if (cards.length !== 2) throw new Error(`kart sayısı ${cards.length}`);
        if (sha(dropPdf) !== pdfSha) throw new Error('kaynak dosya değişti');
        return `kart=2 ${await snap('fm-drop-added-night-en')}`;
      },
    );

    // ---- 3) first-book hint strip: once, in front of the plaque
    for (const [theme, lang, name] of [
      ['smithy-day', 'en', 'day-en'],
      ['smithy-night', 'tr', 'night-tr'],
      ['minimal-light', 'en', 'sade-light-en'],
    ]) {
      await step(`H-${name}`, `ipucu şeridi ${name}`, async () => {
        await setLook(theme, lang);
        await sleep(600);
        const facts = await P().evaluate(() => ({
          hint: document.querySelector('.bs-lib-hint')?.textContent ?? null,
          plaque: document.querySelectorAll('.bs-wk-today').length,
        }));
        if (facts.hint === null) throw new Error('ipucu şeridi yok');
        if (facts.plaque !== 0) throw new Error('plaket ipucuyla aynı anda çıktı');
        return `"${facts.hint.trim()}" ${await snap(`fm-hint-${name}`)}`;
      });
    }
    await step(
      'H2',
      '"Got it": ayar yazılır, yeniden yüklemede şerit bir daha çıkmaz',
      async () => {
        await setLook('smithy-day', 'en');
        await P().locator('.bs-lib-hint .bs-btn').first().click({ timeout: 8000 });
        await sleep(500);
        const row = await invoke('setting_get', { key: HINT_KEY });
        if (row === null) throw new Error('ayar yazılmadı');
        await P().reload();
        await waitLibraryReady(P(), 30_000);
        await sleep(600);
        if ((await count('.bs-lib-hint')) !== 0) throw new Error('şerit yeniden çıktı');
        return `ayar=${row.value_json}`;
      },
    );

    // ---- 4) Continue: ABSENT without progress; PRESENT after real reading
    await step('R0', 'ilerleme yokken "Devam et" kartı çizilmez', async () => {
      if ((await resumeInfo()) !== null) throw new Error('boş kart çizildi');
      return snap('fm-resume-none-day-en');
    });

    let bookId = null;
    await step(
      'R1',
      'PDF açılır, 4. sayfaya gidilir, kütüphaneye dönülür: kart çıkar',
      async () => {
        const cards = await libraryCards(P());
        bookId =
          (await P().evaluate(
            () =>
              [...document.querySelectorAll('.bs-bk')]
                .find((n) => /Synthetic|synthetic|Sentetik|PDF/i.test(n.textContent ?? ''))
                ?.getAttribute('data-id') ?? null,
          )) ?? cards[0].id;
        await openCard(P(), bookId);
        await waitState(P(), (s) => s.bsBook === bookId && s.bsPage !== null, 25_000, 'açılış');
        await sleep(1200);
        await P().locator('.bs-rd-pgin').fill('4');
        await P().keyboard.press('Enter');
        await waitState(P(), (s) => s.progressPage === '4', 15_000, 'ilerleme 4');
        await sleep(1500);
        await wakePointer(P());
        await P().locator('[data-bs-library]').first().click({ timeout: 8000 });
        await waitLibraryReady(P());
        await sleep(800);
        const info = await resumeInfo();
        if (info === null) throw new Error('kart çıkmadı');
        if (!info.hasButton) throw new Error('"Devam et" düğmesi yok');
        return `${JSON.stringify(info)} ${await snap('fm-resume-day-en')}`;
      },
    );

    for (const [theme, lang, name] of [
      ['smithy-night', 'tr', 'night-tr'],
      ['minimal-dark', 'en', 'sade-dark-en'],
    ]) {
      await step(`R-${name}`, `Devam et kartı ${name}`, async () => {
        await setLook(theme, lang);
        const info = await resumeInfo();
        if (info === null) throw new Error('kart yok');
        return `${JSON.stringify(info)} ${await snap(`fm-resume-${name}`)}`;
      });
    }
    await step('R2', '"Devam et" tek tıkla okuyucuyu o kitapta açar', async () => {
      await setLook('smithy-day', 'en');
      await P().locator('.bs-lib-resume a.bs-lr-go').first().click({ timeout: 8000 });
      await waitState(
        P(),
        (s) => s.bsBook === bookId && s.bsPage !== null,
        25_000,
        'devam açılışı',
      );
      const state = await P().evaluate(() => document.documentElement.dataset.bsPage);
      await wakePointer(P());
      await P().locator('[data-bs-library]').first().click({ timeout: 8000 });
      await waitLibraryReady(P());
      return `sayfa=${state}`;
    });

    // ---- 5) remove -> toast -> undo; it stays removed when the time runs out
    await step('U1', 'kaldır: onay yok, toast [Undo]; geri al: kart + ilerleme geri', async () => {
      const before = await resumeInfo();
      await P()
        .locator(`.bs-bk[data-id="${bookId}"] .bs-bk-link`)
        .first()
        .click({ button: 'right', timeout: 8000 });
      await P()
        .getByRole('menuitem', { name: /Remove from library/ })
        .click({ timeout: 8000 });
      if ((await count('dialog[open]')) !== 0) throw new Error('onay diyaloğu açıldı');
      await waitToast(/removed from the library/i);
      await sleep(300);
      if ((await count(`.bs-bk[data-id="${bookId}"]`)) !== 0)
        throw new Error('kart kalmadı sanılırken duruyor');
      if ((await resumeInfo()) !== null)
        throw new Error('kaldırılan kitap için Devam et kartı çizildi');
      const shotRemoved = await snap('fm-remove-toast-day-en');
      await P().getByRole('button', { name: 'Undo' }).click({ timeout: 8000 });
      await sleep(900);
      if ((await count(`.bs-bk[data-id="${bookId}"]`)) !== 1)
        throw new Error('geri al kartı döndürmedi');
      const after = await resumeInfo();
      if (JSON.stringify(after) !== JSON.stringify(before))
        throw new Error(`ilerleme değişti ${JSON.stringify({ before, after })}`);
      if (sha(dropPdf) !== pdfSha) throw new Error('kaynak dosya değişti');
      return `${shotRemoved} ${JSON.stringify(after)}`;
    });
    await step(
      'U2',
      'toast >= 8 sn kalır; süre dolunca kitap kaldırılmış kalır, yeniden ekleme geri getirir',
      async () => {
        await P()
          .locator(`.bs-bk[data-id="${bookId}"] .bs-bk-link`)
          .first()
          .click({ button: 'right', timeout: 8000 });
        await P()
          .getByRole('menuitem', { name: /Remove from library/ })
          .click({ timeout: 8000 });
        await waitToast(/removed from the library/i);
        // Mouse/focus pauses the toast (by design): move the cursor away.
        await P().mouse.move(4, 4);
        await P().evaluate(() => document.activeElement?.blur?.());
        const t0 = Date.now();
        await sleep(7000);
        if ((await P().getByRole('button', { name: 'Undo' }).count()) !== 1)
          throw new Error('toast 7 sn dolmadan kayboldu');
        for (;;) {
          if ((await P().getByRole('button', { name: 'Undo' }).count()) === 0) break;
          if (Date.now() - t0 > 14_000) throw new Error('toast hiç kapanmadı');
          await sleep(200);
        }
        const lived = Date.now() - t0;
        if (lived < 8000) throw new Error(`toast ${lived} ms yaşadı (< 8000)`);
        if ((await count(`.bs-bk[data-id="${bookId}"]`)) !== 0)
          throw new Error('süre dolunca kitap döndü');
        const page = await invoke('library_books', { offset: 0, limit: 50 });
        if (page.items.some((b) => b.id === bookId)) throw new Error('kaldırılmış kitap listede');
        // re-adding (picker/drop) brings the same book back with its progress
        await invoke('test_simulate_drop', { paths: [dropPdf] });
        await waitToast(/added to your library|eklendi/i);
        await refreshLibrary(P());
        await waitLibraryReady(P());
        const back = await invoke('library_books', { offset: 0, limit: 50 });
        const row = back.items.find((b) => b.id === bookId);
        if (!row || row.current_page !== 4)
          throw new Error(`geri gelen kitap ilerlemesi: ${JSON.stringify(row)}`);
        return `toast ${lived} ms; yeniden eklendi sayfa=${row.current_page}`;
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
  if (failed > 0 || dirty > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
