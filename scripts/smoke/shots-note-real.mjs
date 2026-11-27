#!/usr/bin/env node
// Real-exe note writing flow: select text in a synthetic PDF -> Note -> write -> Ctrl+Enter -> did it land in the panel Notes.
// Three variants: Smithy day EN, Smithy night TR, Minimal light EN. Screenshots go to BS_SHOT_OUT (default
// %TEMP%\bs-note-real\out). Prerequisite: `pnpm build` + `pnpm tauri build --no-bundle` (can also be given with BS_EXE).
// Input: BS_SHOT_CORPUS (default %TEMP%\bs-real-shots\corpus; synthetic-pdf-tr-10p.pdf, synthetic). Data is isolated.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHelpers, ipcInvoke, refreshLibrary } from './helpers.mjs';
import { sleep } from './pure.mjs';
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
const ROOT = path.join(os.tmpdir(), 'bs-note-real');
const CORPUS = path.resolve(
  process.env.BS_SHOT_CORPUS ?? path.join(os.tmpdir(), 'bs-real-shots', 'corpus'),
);
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const FILE = 'synthetic-pdf-tr-10p.pdf';
const VARIANTS = [
  {
    id: 'dd-en',
    theme: 'smithy-day',
    lang: 'en',
    text: 'Remember this passage for the next chapter.',
  },
  {
    id: 'dn-tr',
    theme: 'smithy-night',
    lang: 'tr',
    text: 'Bu pasajı bir sonraki bölüm için hatırla.',
  },
  {
    id: 'sl-en',
    theme: 'minimal-light',
    lang: 'en',
    text: 'Plain and quiet, still saved with Ctrl+Enter.',
  },
];

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${extra ? ` ${extra}` : ''}`);
};

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe)) throw new Error(`release exe yok: ${exe}`);
  if (!fs.existsSync(path.join(CORPUS, FILE))) throw new Error(`korpus dosyası yok: ${FILE}`);
  fs.mkdirSync(OUT, { recursive: true });
  const appData = path.join(WORK, 'AppData', 'Roaming');
  const localAppData = path.join(WORK, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // The shared test root for `test_register_book`; a clear error if the corpus is outside it.
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { corpus: CORPUS },
    ),
  };
  const helpers = createHelpers({ shotDir: OUT, repo: REPO });
  const { mask, waitState, waitLibraryReady, libraryCards, shot, openCard } = helpers;
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  const port = await findFreePort();
  const session = await launchSession({ env, exe, rec, label: 'note', port, mask });
  const P = session.page;
  try {
    await waitLibraryReady(P, 30_000);
    let addError = null;
    try {
      const grant = await ipcInvoke(P, 'test_register_book', { path: path.join(CORPUS, FILE) });
      await ipcInvoke(P, 'open_picked_path', { grant });
    } catch (error) {
      addError = String(error?.message ?? error);
    }
    await refreshLibrary(P);
    await waitLibraryReady(P);
    const cards = await libraryCards(P);
    const id = cards[0]?.id;
    if (!id) throw new Error(`kitap eklenemedi${addError ? `: ${addError}` : ''}`);

    for (const v of VARIANTS) {
      await P.evaluate(({ theme, lang }) => {
        localStorage.setItem('bs.theme', theme);
        localStorage.setItem('bs.lang', lang);
      }, v);
      // A URL that stays in the reader opens the reader on reload: go back to the library address first.
      await P.evaluate(() => {
        const url = new URL(location.href);
        url.search = '';
        location.replace(url.toString());
      });
      await waitLibraryReady(P, 30_000);
      await openCard(P, id);
      await waitState(P, (s) => s.bsBook === id && s.bsPage !== null, 25_000, 'açılış');
      await P.waitForSelector('.bs-text-layer span', { timeout: 20_000 });
      await sleep(1000);
      // Select text: drag the mouse between the two ends of a line.
      const span = P.locator('.bs-text-layer span').nth(3);
      const box = await span.boundingBox();
      if (!box) throw new Error('metin katmanı kutusu yok');
      await P.mouse.move(box.x + 2, box.y + box.height / 2);
      await P.mouse.down();
      await P.mouse.move(box.x + Math.min(box.width - 2, 220), box.y + box.height / 2, {
        steps: 8,
      });
      await P.mouse.up();
      await P.waitForSelector('.bs-rd-sel', { timeout: 8000 });
      await sleep(300);
      await shot(P, `${v.id}-1-selection`);
      // Note in the selection bar (the second button).
      await P.locator('.bs-rd-sel .bs-rd-cbtn').nth(1).click();
      await P.waitForSelector('.bs-rd-note .bs-rd-note-input', { timeout: 5000 });
      const focused = await P.evaluate(
        () => document.activeElement === document.querySelector('.bs-rd-note-input'),
      );
      check(`${v.id}: açılınca odak metin alanında`, focused);
      const saveDisabled = await P.evaluate(
        () => document.querySelector('.bs-rd-note [data-bs-note-save]')?.disabled === true,
      );
      check(`${v.id}: boşken Kaydet devre dışı`, saveDisabled);
      const geo = await P.evaluate(() => {
        const r = document.querySelector('.bs-rd-note').getBoundingClientRect();
        return {
          w: r.width,
          h: r.height,
          l: r.left,
          t: r.top,
          r: r.right,
          b: r.bottom,
          vw: innerWidth,
          vh: innerHeight,
        };
      });
      check(
        `${v.id}: kutu >=280x160 ve görünür alanda`,
        geo.w >= 280 &&
          geo.h >= 160 &&
          geo.l >= 0 &&
          geo.r <= geo.vw &&
          geo.t >= 0 &&
          geo.b <= geo.vh,
        JSON.stringify({ w: Math.round(geo.w), h: Math.round(geo.h) }),
      );
      await shot(P, `${v.id}-2-editor-empty`);
      await P.keyboard.type(v.text);
      await sleep(250);
      await shot(P, `${v.id}-3-editor-typed`);
      await P.keyboard.press('Control+Enter');
      await P.waitForSelector('.bs-rd-note', { state: 'detached', timeout: 8000 });
      check(`${v.id}: Ctrl+Enter kaydetti, düzenleyici kapandı`, true);
      // Panel > Notes: did the note land there.
      await sleep(600);
      await P.locator('[data-act="panel"]').first().click();
      await sleep(500);
      const tab = P.locator('[data-bs-reader-panel] [data-tab="notes"]').first();
      if ((await tab.count()) > 0) await tab.click();
      await sleep(600);
      const inPanel = await P.evaluate(
        (text) =>
          (document.querySelector('[data-bs-reader-panel]')?.textContent ?? '').includes(text),
        v.text,
      );
      check(`${v.id}: not panel Notlar'da görünüyor`, inPanel);
      await shot(P, `${v.id}-4-panel-notes`);
      await P.locator('[data-act="panel"]').first().click();
      // So that the next variant starts clean: return to the library.
      await sleep(300);
    }
  } finally {
    await closeSession(session).catch(() => undefined);
  }
  const ext = rec.requests.filter(
    (r) =>
      !/^(http:\/\/(tauri|ipc|127\.0\.0\.1|localhost)|https?:\/\/(tauri|ipc|bsasset)\.localhost|data:|blob:|asset:)/.test(
        String(r.url ?? r),
      ),
  );
  check('dış istek 0', ext.length === 0, ext.length ? JSON.stringify(ext.slice(0, 3)) : '');
  check(
    'sayfa hatası 0',
    rec.pageErrors.length === 0,
    rec.pageErrors.length ? JSON.stringify(rec.pageErrors.slice(0, 2)) : '',
  );
}

const lock = await acquireExeLock();
try {
  if (appProcessCount() !== 0) throw new Error('booksmith-tauri zaten çalışıyor; önce kapatın');
  await main();
  const failed = results.filter((r) => !r.ok);
  console.log(`bitti: ${results.length} kontrol, başarısız ${failed.length}; çıktı ${OUT}`);
  if (failed.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`HATA: ${error?.message ?? error}`);
  process.exitCode = 1;
} finally {
  lock.release();
}
