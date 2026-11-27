#!/usr/bin/env node
// Real-exe screenshot run: reader, formats and menu screens (it only produces evidence, it does not touch product code).
// Usage: node scripts/smoke/shots-real.mjs
// Prerequisite: `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Input: BS_SHOT_CORPUS (default %TEMP%\bs-real-shots\corpus; synthetic files, no personal files).
// Output: BS_SHOT_OUT (default %TEMP%\bs-real-shots\out): NN-*.png and report.json.
// Data is isolated (APPDATA/LOCALAPPDATA in a temporary directory); CDP only on 127.0.0.1. The console errors/warnings and
// external request count of each step are written to report.json. A failed step is skipped and the run continues; the exe is closed in every case.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
import { solidPng, zipBuffer } from '../corpus/generate-cbz.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = path.join(os.tmpdir(), 'bs-real-shots');
const CORPUS = path.resolve(process.env.BS_SHOT_CORPUS ?? path.join(ROOT, 'corpus'));
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const REPORT_FILE = path.join(OUT, 'report.json');

// Files to add to the library. pdf10: a 10-page PDF with a table of contents (outline); the 500-page PDF has no
// table of contents, so a second PDF is needed for the contents/thumbnail/bookmark steps.
const CORPUS_FILES = [
  { key: 'pdf', file: 'synthetic-pdf-500p-200mb.pdf' },
  { key: 'pdf10', file: 'synthetic-pdf-tr-10p.pdf' },
  { key: 'cbz', file: 'synthetic-cbz-12p.cbz' },
  { key: 'txt', file: 'synthetic-text-tr.txt' },
  { key: 'md', file: 'synthetic-text-headings.md' },
  { key: 'epub3', file: 'synthetic-epub3.epub' },
  { key: 'epub2', file: 'synthetic-epub2.epub' },
  { key: 'hostile', file: 'synthetic-epub-hostile.epub' },
];

const sha256File = (file) =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const report = {
  startedAt: new Date().toISOString(),
  exe: null,
  exeBytes: null,
  exeSha256Prefix: null,
  corpus: CORPUS_FILES.map(({ key, file }) => ({
    key,
    file,
    exists: fs.existsSync(path.join(CORPUS, file)),
  })),
  steps: [],
  totals: { consoleErrors: 0, consoleWarnings: 0, pageErrors: 0, externalRequests: 0 },
  sessions: [],
  finished: false,
};

function writeReport() {
  const totals = report.steps.reduce(
    (acc, s) => ({
      consoleErrors: acc.consoleErrors + s.consoleErrors,
      consoleWarnings: acc.consoleWarnings + s.consoleWarnings,
      pageErrors: acc.pageErrors + s.pageErrors,
      externalRequests: acc.externalRequests + s.externalRequests,
    }),
    { consoleErrors: 0, consoleWarnings: 0, pageErrors: 0, externalRequests: 0 },
  );
  report.totals = totals;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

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
  for (const { file } of CORPUS_FILES) {
    if (!fs.existsSync(path.join(CORPUS, file))) throw new Error(`korpus dosyası yok: ${file}`);
  }
  report.exe = exe.replaceAll(REPO, '<repo>');
  report.exeBytes = fs.statSync(exe).size;
  report.exeSha256Prefix = sha256File(exe).slice(0, 16);

  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (name.endsWith('.png') || name === 'report.json') fs.rmSync(path.join(OUT, name));
  }
  const appData = path.join(WORK, 'AppData', 'Roaming');
  const localAppData = path.join(WORK, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // The shared test root for the test hook (default `target/`, `BS_TEST_ROOT` overrides).
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { corpus: CORPUS, work: WORK },
    ),
  };

  const helpers = createHelpers({ shotDir: OUT, repo: REPO });
  const {
    mask,
    waitState,
    waitLibraryReady,
    libraryCards,
    shot,
    openCard,
    backToLibrary,
    readState,
  } = helpers;
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  let session = null;
  const P = () => session.page;

  const launch = async (label) => {
    const port = await findFreePort();
    session = await launchSession({ env, exe, rec, label, port, mask });
    report.sessions.push({
      label,
      cdpPort: port,
      consoleProbe: session.consoleProbe === true,
      attachedAfterLoad: session.attachedAfterLoad,
      observedFromStart: session.observedFromStart,
    });
    return session.page;
  };

  const snap = async (name) => {
    const file = await shot(P(), name);
    if (!file) throw new Error(`ekran görüntüsü alınamadı: ${name}`);
    return path.basename(file);
  };

  const clickTool = async (selector) => {
    await wakePointer(P());
    await P().locator(selector).first().click({ timeout: 8000 });
    await sleep(400);
  };

  // Collections live inside the library: the "Shelves" picker in the filter row + the shelf strip (no item in the side menu).
  const openShelvesMenu = async () => {
    await wakePointer(P());
    await P().locator('.bs-lib-shelves-btn').first().click({ timeout: 8000 });
    await sleep(450);
  };
  const pickShelf = async (label) => {
    await openShelvesMenu();
    await P()
      .locator('[role="menuitemradio"]', { hasText: label })
      .first()
      .click({ timeout: 8000 });
    await P()
      .locator('[data-bs-shelf-strip]')
      .first()
      .waitFor({ state: 'attached', timeout: 8000 });
    await sleep(800);
  };
  const clearShelf = async () => {
    const strip = P().locator('[data-bs-shelf-strip] .bs-lib-strip-back');
    if ((await strip.count()) > 0) {
      await strip.first().click({ timeout: 8000 });
      await sleep(600);
    }
  };
  // Side menu Library · Room · Notebook (+ the bottom button Settings); Reading is contextual. Workshop/Statistics are tabs of Room,
  // Notes/Bookmarks/Notebook pages are tabs of Notebook: the old keys (workshop, stats, notes, bookmarks) first click the
  // menu item, then the tab if needed; the address `view=<name>` stays as is.
  const HUB_NAV = {
    workshop: ['room', null],
    stats: ['room', 'stats'],
    notes: ['notebook', null],
    bookmarks: ['notebook', 'bookmarks'],
    notebook: ['notebook', 'notebook'],
  };
  const goNav = async (key, view) => {
    const [navKey, tab] = HUB_NAV[key] ?? [key, null];
    await wakePointer(P());
    if (key === 'stats') {
      // The Room menu item lands on the Workshop tab and consumes the day's greeting (product behavior; the "first open of the day" is
      // a precondition of the Workshop steps). The Statistics steps go directly to its address without opening the Workshop.
      await P().evaluate(() => {
        window.location.assign(`${window.location.pathname}?view=stats`);
      });
      await P().waitForFunction(() => location.search.includes('view=stats'), undefined, {
        timeout: 8000,
      });
      await sleep(1500);
      return;
    }
    await P().locator(`[data-nav="${navKey}"]`).first().click({ timeout: 8000 });
    if (tab !== null) {
      await P().locator(`[role="tab"][data-tab="${tab}"]`).first().click({ timeout: 8000 });
    }
    await P().waitForFunction((v) => location.search.includes(`view=${v}`), view, {
      timeout: 8000,
    });
    await sleep(700);
  };

  // Return to the library: the back button in the reader, the sidebar on other screens.
  const toLibrary = async () => {
    await wakePointer(P());
    const back = P().locator('[data-bs-library]');
    if ((await back.count()) > 0) await back.first().click({ timeout: 8000 });
    else await P().locator('[data-nav="library"]').first().click({ timeout: 8000 });
    await waitLibraryReady(P());
  };

  const openBook = async (id, label) => {
    await openCard(P(), id);
    await waitState(P(), (s) => s.bsBook === id && s.bsPage !== null, 25_000, `açılış ${label}`);
    await sleep(1200);
    return readState(P());
  };

  // Main window size (Win32; only this app's window, the display/DPI setting is not touched). The previous size
  // is returned as "left,top,client_width,client_height,maximized" and used for restoring.
  const psRun = (script) =>
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  const WIN_PRELUDE = `Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class BsWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
}
"@
$p = Get-Process -Name booksmith-tauri -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
$h = $p.MainWindowHandle
$wr = New-Object BsWin+RECT
$cr = New-Object BsWin+RECT
[BsWin]::GetWindowRect($h, [ref]$wr) | Out-Null
[BsWin]::GetClientRect($h, [ref]$cr) | Out-Null
$dw = ($wr.Right - $wr.Left) - $cr.Right
$dh = ($wr.Bottom - $wr.Top) - $cr.Bottom
`;
  const resizeMainWindow = (width, height) =>
    psRun(`${WIN_PRELUDE}$zoomed = [BsWin]::IsZoomed($h)
$before = "$($wr.Left),$($wr.Top),$($cr.Right),$($cr.Bottom),$zoomed"
if ($zoomed) { [BsWin]::ShowWindow($h, 9) | Out-Null }
[BsWin]::SetWindowPos($h, [IntPtr]::Zero, $wr.Left, $wr.Top, ${width} + $dw, ${height} + $dh, 0x0004) | Out-Null
$after = New-Object BsWin+RECT
[BsWin]::GetClientRect($h, [ref]$after) | Out-Null
"$before|$($after.Right)x$($after.Bottom)"`);
  const restoreMainWindow = (before) => {
    const [left, top, cw, ch, zoomed] = before.split(',');
    const action =
      zoomed === 'True'
        ? '[BsWin]::ShowWindow($h, 3) | Out-Null'
        : `[BsWin]::SetWindowPos($h, [IntPtr]::Zero, ${left}, ${top}, ${cw} + $dw, ${ch} + $dh, 0x0004) | Out-Null`;
    psRun(`${WIN_PRELUDE}${action}`);
  };

  const addIds = {};
  const addErrors = {};
  // Debugging: BS_STEPS=23,RG1 runs only these steps (and the setup steps 00, 00b); it is not full-run evidence.
  const onlySteps = process.env.BS_STEPS
    ? new Set(['00', '00b', ...process.env.BS_STEPS.split(',').map((id) => id.trim())])
    : null;
  const step = async (id, name, fn) => {
    if (onlySteps !== null && !onlySteps.has(id)) return { id, status: 'skip', note: '' };
    const c0 = rec.console.length;
    const r0 = rec.requests.length;
    const p0 = rec.pageErrors.length;
    const entry = { id, name, status: 'fail', note: '' };
    try {
      entry.note = String((await fn()) ?? '');
      entry.status = 'pass';
    } catch (error) {
      entry.status = error?.skip ? 'skip' : 'fail';
      entry.note = mask(error?.message ?? String(error)).slice(0, 400);
    }
    const span = rec.console.slice(c0);
    const errors = span.filter((e) => e.type === 'error');
    entry.consoleErrors = errors.length;
    entry.consoleWarnings = span.filter((e) => e.type === 'warning').length;
    entry.consoleErrorTexts = errors.slice(0, 3).map((e) => mask(e.text).slice(0, 200));
    entry.consoleWarningTexts = span
      .filter((e) => e.type === 'warning')
      .slice(0, 3)
      .map((e) => mask(e.text).slice(0, 200));
    entry.pageErrors = rec.pageErrors.length - p0;
    entry.externalRequests = externalRequests(rec.requests.slice(r0)).length;
    report.steps.push(entry);
    console.log(
      `[${entry.status.toUpperCase()}] ${id} ${name}${entry.note ? ` — ${entry.note}` : ''}`,
    );
    writeReport();
    return entry;
  };

  try {
    await step('00', 'exe açılışı (izole veri), tema smithy-day, dil EN', async () => {
      await launch('main');
      await waitLibraryReady(P(), 30_000);
      await P().evaluate(() => {
        localStorage.setItem('bs.theme', 'smithy-day');
        localStorage.setItem('bs.lang', 'en');
      });
      await refreshLibrary(P());
      await waitLibraryReady(P(), 30_000);
      const vp = await P().evaluate(() => `${innerWidth}x${innerHeight}`);
      return `viewport ${vp}`;
    });

    await step('00a', 'kütüphane boş durum (kitap eklemeden önce)', async () =>
      snap('00a-library-empty'),
    );

    // Empty states: before a book is added (Notes/Bookmarks/Collections/Statistics while the library is empty).
    await step('16e', 'Notlar boş durumu (kitap yokken)', async () => {
      await goNav('notes', 'notes');
      return snap('16e-notes-empty');
    });
    await step('17e', 'Yer imleri boş durumu (kitap yokken)', async () => {
      await goNav('bookmarks', 'bookmarks');
      return snap('17e-bookmarks-empty');
    });
    await step(
      '18e',
      'Raflar seçici: raf yok, kütüphane boş (Tüm kitaplar + Yeni raf)',
      async () => {
        await toLibrary();
        await openShelvesMenu();
        const items = await P().evaluate(() =>
          Array.from(document.querySelectorAll('[role="menuitemradio"], [role="menuitem"]')).map(
            (el) => (el.textContent ?? '').trim(),
          ),
        );
        if (items.length !== 2)
          throw new Error(`raf yokken menü 2 satır olmalı: ${JSON.stringify(items)}`);
        const file = await snap('18e-shelves-menu-empty');
        await P().keyboard.press('Escape');
        return `${file} ${JSON.stringify(items)}`;
      },
    );
    await step('19e', 'İstatistik boş durumu (kitap yok)', async () => {
      await goNav('stats', 'stats');
      return snap('19e-stats-empty');
    });

    await step('00b', 'korpus dosyalarını kütüphaneye ekle (IPC open_picked_path)', async () => {
      await toLibrary();
      for (const { key, file } of CORPUS_FILES) {
        const before = new Set((await libraryCards(P())).map((c) => c.id));
        try {
          const grant = await ipcInvoke(P(), 'test_register_book', {
            path: path.join(CORPUS, file),
          });
          await ipcInvoke(P(), 'open_picked_path', { grant });
        } catch (error) {
          addErrors[key] = String(error?.message ?? error).slice(0, 160);
        }
        await refreshLibrary(P());
        await waitLibraryReady(P());
        const fresh = (await libraryCards(P())).find((c) => !before.has(c.id));
        if (fresh) addIds[key] = fresh.id;
      }
      const missing = CORPUS_FILES.map((c) => c.key).filter((k) => !addIds[k]);
      if (missing.length > 0) {
        throw new Error(
          `eklenemedi: ${missing.map((k) => `${k}${addErrors[k] ? ` (${addErrors[k]})` : ''}`).join(', ')}`,
        );
      }
      return `${Object.keys(addIds).length} kitap eklendi`;
    });

    await step('01', 'kütüphane (kartlar; smithy-day, EN)', async () => {
      await waitLibraryReady(P());
      await sleep(400);
      const cards = await libraryCards(P());
      return `${await snap('01-library')} kart=${cards.length}`;
    });

    await step(
      '01b',
      'kütüphane ızgara görünümü (yeni kapaklar, biçime göre aileler)',
      async () => {
        // URL ?mode= takes precedence over the stored preference: change the mode in the address bar, then return to the default.
        const setMode = (mode) =>
          P().evaluate((m) => {
            const u = new URL(location.href);
            u.searchParams.set('mode', m);
            history.replaceState(null, '', u.toString());
          }, mode);
        await setMode('grid');
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        const file = await snap('01b-library-grid');
        await setMode('shelf');
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        return file;
      },
    );

    // Cover binding overlay: shelf + grid, Smithy night EN, day TR and Minimal (no overlay); then return to day EN.
    const coverLook = async (theme, lang, mode) => {
      await P().evaluate(
        ([th, ln, m]) => {
          localStorage.setItem('bs.theme', th);
          localStorage.setItem('bs.lang', ln);
          const u = new URL(location.href);
          u.searchParams.set('mode', m);
          history.replaceState(null, '', u.toString());
        },
        [theme, lang, mode],
      );
      await refreshLibrary(P());
      await waitLibraryReady(P(), 30_000);
      await sleep(500);
    };
    await step('K1', 'kapak cilt kaplaması: smithy-night + EN, raf ve ızgara', async () => {
      await coverLook('smithy-night', 'en', 'shelf');
      const shelf = await snap('K1a-cover-skin-night-en-shelf');
      await coverLook('smithy-night', 'en', 'grid');
      return `${shelf}; ${await snap('K1b-cover-skin-night-en-grid')}`;
    });
    await step('K2', 'kapak cilt kaplaması: smithy-day + TR, raf ve ızgara', async () => {
      await coverLook('smithy-day', 'tr', 'shelf');
      const shelf = await snap('K2a-cover-skin-day-tr-shelf');
      await coverLook('smithy-day', 'tr', 'grid');
      return `${shelf}; ${await snap('K2b-cover-skin-day-tr-grid')}`;
    });
    await step('K3', 'kapak cilt kaplaması: Sade açık + EN (kaplama yok), ızgara', async () => {
      await coverLook('minimal-light', 'en', 'grid');
      const file = await snap('K3-cover-skin-minimal-en-grid');
      await coverLook('smithy-day', 'en', 'shelf');
      return file;
    });

    await step('02', 'PDF açık, sürekli kaydırma (varsayılan)', async () => {
      const st = await openBook(addIds.pdf, 'pdf');
      return `${await snap('02-pdf-open')} sayfa=${st.bsPage}/${st.bsPages}`;
    });

    await step(
      '02b',
      'PDF okuyucu, pencere 1440×900 (araç çubuğu etiketleri; sonra eski boyut)',
      async () => {
        const before = resizeMainWindow(1440, 900);
        try {
          await P()
            .waitForFunction(() => innerWidth >= 1400, null, { timeout: 6000 })
            .catch(() => undefined);
          await sleep(1200);
          const vp = await P().evaluate(() => {
            const labels = Array.from(document.querySelectorAll('.bs-rd-tb-l'))
              .filter((el) => getComputedStyle(el).display !== 'none')
              .map((el) => (el.textContent ?? '').trim());
            return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, labels };
          });
          const file = await snap('02b-pdf-1440');
          return `${file} viewport ${vp.w}x${vp.h} dpr=${vp.dpr} etiket=${vp.labels.length} (${vp.labels.join(', ')}); pencere önce=${before.split('|')[0]} sonra=${before.split('|')[1]}`;
        } finally {
          restoreMainWindow(before.split('|')[0]);
          await sleep(800);
        }
      },
    );

    await step('03', 'PDF üç ekran aşağı (fare tekerleği) + araç çubuğu durumu', async () => {
      const before = await readState(P());
      const vp = await P().evaluate(() => ({ w: innerWidth, h: innerHeight }));
      await P().mouse.move(vp.w / 2, vp.h / 2);
      for (let i = 0; i < 3; i += 1) {
        await P().mouse.wheel(0, Math.round(vp.h * 0.9));
        await sleep(450);
      }
      await sleep(600);
      const after = await readState(P());
      const tb = await P().evaluate(() => {
        const el = document.querySelector('.bs-rd-tb');
        if (!el) return 'yok';
        const s = getComputedStyle(el);
        return `opacity=${s.opacity} pointer=${s.pointerEvents}`;
      });
      return `${await snap('03-pdf-scrolled')} sayfa ${before.bsPage}→${after.bsPage}; araç çubuğu ${tb}`;
    });

    // Quiet reading (the scroll container in continuous mode is .bs-rd-view): the bar is .bs-rd-bar, hiding is .bs-rd[data-quiet].
    // The top bar (.bs-rd-bar) and the bottom progress strip (.bs-rd-foot) hide/return together.
    const barState = () =>
      P().evaluate(() => {
        const bar = document.querySelector('.bs-rd-bar');
        const foot = document.querySelector('.bs-rd-foot');
        const root = document.querySelector('.bs-rd');
        return {
          opacity: bar ? getComputedStyle(bar).opacity : 'yok',
          pointer: bar ? getComputedStyle(bar).pointerEvents : 'yok',
          footOpacity: foot ? getComputedStyle(foot).opacity : 'yok',
          footPointer: foot ? getComputedStyle(foot).pointerEvents : 'yok',
          quiet: root?.getAttribute('data-quiet') ?? '-',
        };
      });
    const fmtBar = (s) =>
      `üst opacity=${s.opacity} pointer=${s.pointer}; alt opacity=${s.footOpacity} pointer=${s.footPointer}; data-quiet=${s.quiet}`;

    await step('03b', 'PDF sürekli: 3,5 sn boşta (fare ortada) → çubuk gizli mi', async () => {
      const vp = await P().evaluate(() => ({ w: innerWidth, h: innerHeight }));
      await P().mouse.move(vp.w / 2, vp.h / 2);
      await sleep(3500);
      const s = await barState();
      return `${await snap('03b-quiet-hidden')} ${fmtBar(s)}`;
    });

    await step(
      '03c',
      'PDF sürekli: bir adım yukarı kaydır → 300 ms sonra çubuk geri mi',
      async () => {
        const vp = await P().evaluate(() => ({ w: innerWidth, h: innerHeight }));
        await P().mouse.move(vp.w / 2, vp.h / 2);
        await P().mouse.wheel(0, -Math.round(vp.h * 0.9));
        await sleep(300);
        const s = await barState();
        return `${await snap('03c-quiet-back')} ${fmtBar(s)}`;
      },
    );

    await step(
      '03d',
      'PDF sürekli: yeniden gizlen, imleci alt kenara götür → alt şerit ve üst çubuk geri mi',
      async () => {
        const vp = await P().evaluate(() => ({ w: innerWidth, h: innerHeight }));
        await P().mouse.move(vp.w / 2, vp.h / 2);
        await sleep(3500);
        const hidden = await barState();
        await P().mouse.move(vp.w / 2, vp.h - 4, { steps: 6 });
        await sleep(400);
        const back = await barState();
        return `${await snap('03d-quiet-bottom-back')} gizliyken: ${fmtBar(hidden)} | alt kenarda: ${fmtBar(back)}`;
      },
    );

    await step('04', 'Görünüm penceresi açık', async () => {
      await clickTool('[data-act="look"]');
      return snap('04-view-popover');
    });

    await step('05', 'tek sayfa kipi', async () => {
      await clickTool('[data-value="single"]');
      const mode = await P().evaluate(
        () => document.querySelector('[data-bs-view]')?.getAttribute('data-bs-view') ?? 'belirsiz',
      );
      await P().keyboard.press('Escape');
      await sleep(600);
      // Touch-up: a single page at "Fit page" must have no overflow and no visible scrollbar (the number of containers whose visible gutter width is > 0).
      const scrollbars = await P().evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll('.bs-rd *')) {
          if (!/(auto|scroll)/.test(getComputedStyle(el).overflowY)) continue;
          const gutter = el.offsetWidth - el.clientWidth;
          if (gutter > 0 && el.offsetParent !== null)
            out.push(`${String(el.className).slice(0, 24) || el.tagName}:${gutter}px`);
        }
        return out;
      });
      return `${await snap('05-single-page')} kip=${mode} görünür-kaydırma-çubuğu=${scrollbars.length}${scrollbars.length ? ` (${scrollbars.slice(0, 4).join(', ')})` : ''}`;
    });

    await step('06', 'yan panel İçindekiler (10 sayfalı PDF, outline)', async () => {
      await toLibrary();
      await openBook(addIds.pdf10, 'pdf10');
      await clickTool('[data-act="panel"]');
      const tabs = P().locator('[role="tab"]');
      const count = await tabs.count();
      if (count < 4) throw new SkipStep(`içindekiler sekmesi yok (sekme sayısı ${count})`);
      await tabs.nth(0).click();
      await sleep(500);
      return snap('06-panel-toc');
    });

    await step('07', 'yan panel Küçük resimler', async () => {
      const tabs = P().locator('[role="tab"]');
      const count = await tabs.count();
      await tabs.nth(count === 4 ? 2 : 1).click();
      await sleep(900);
      return snap('07-panel-thumbs');
    });

    await step('08', 'yer imi ekle (B) ve Yer imleri sekmesi', async () => {
      await P().keyboard.press('b');
      await sleep(500);
      const tabs = P().locator('[role="tab"]');
      const count = await tabs.count();
      await tabs.nth(count === 4 ? 1 : 0).click();
      await sleep(600);
      const items = await P().locator('.bs-rd-pnl-item').count();
      return `${await snap('08-bookmarks-tab')} öğe=${items}`;
    });

    await step('09', 'metin seç → Vurgula', async () => {
      await P().locator('.bs-text-layer span').first().waitFor({ timeout: 10_000 });
      const needle = await P().evaluate(() => {
        const span = Array.from(document.querySelectorAll('.bs-text-layer span')).find(
          (el) => (el.textContent ?? '').trim().length >= 20,
        );
        return (span?.textContent ?? '').trim().slice(0, 14);
      });
      if (!needle) throw new SkipStep('metin katmanında seçilecek satır yok');
      const sel = await helpers.selectAndMeasure(P(), needle);
      // The button text in the bubble (TR/EN): "Vurgula" / "Highlight".
      const hl = P()
        .locator('.bs-rd-sel button')
        .filter({ hasText: /Highlight|Vurgula/ })
        .first();
      const clicked = await hl.click({ timeout: 4000 }).then(
        () => true,
        () => false,
      );
      await sleep(800);
      return `${await snap('09-highlight')} seçim=${sel.selected} kilit=${sel.info.hasLocator} vurgu=${clicked}`;
    });

    // Search: Esc first closes only the result list, a second Esc closes the bar; the steps close the bar this way.
    const closeSearchBar = async () => {
      for (let i = 0; i < 3; i += 1) {
        if ((await P().locator('[data-bs-search-bar]').count()) === 0) break;
        await P().keyboard.press('Escape');
        await sleep(300);
      }
    };

    await step('10', 'arama çubuğu, bir sonuç', async () => {
      await clickTool('[data-act="search"]');
      await P().waitForSelector('[data-bs-search-input]', { timeout: 6000 });
      const word = await P().evaluate(() => {
        const text = Array.from(document.querySelectorAll('.bs-text-layer span'))
          .map((el) => el.textContent ?? '')
          .join(' ');
        return (text.match(/\p{L}{6,}/u) ?? ['metin'])[0];
      });
      await P().fill('[data-bs-search-input]', word);
      await P().keyboard.press('Enter');
      await sleep(1000);
      const count = await P().locator('[data-bs-search-count]').first().textContent();
      return `${await snap('10-search')} sözcük="${word}" sayaç=${(count ?? '').trim()}`;
    });

    await step('11', '? kısayol yardımı', async () => {
      await closeSearchBar();
      await P().keyboard.type('?');
      await P().waitForSelector('dialog[open].bs-rd-helpdlg', { timeout: 6000 });
      await sleep(400);
      const file = await snap('11-shortcut-help');
      await P().keyboard.press('Escape');
      await sleep(300);
      return file;
    });

    // ---- history, full screen, colored highlight, progress line. The PDF is still open.
    const progressNow = () =>
      P().evaluate(() =>
        Number(
          document.querySelector('[data-bs-progress-track]')?.getAttribute('aria-valuenow') ?? 0,
        ),
      );
    const untilPage = async (want, label, ms = 8000) => {
      const end = Date.now() + ms;
      let last = -1;
      while (Date.now() < end) {
        last = await progressNow();
        if (last === want) return;
        await sleep(150);
      }
      throw new Error(`${label}: sayfa ${last} (beklenen ${want})`);
    };

    await step('R4a', 'Alt+← / Alt+→: sayfa kutusu atlamasından sonra geri ve ileri', async () => {
      await P().keyboard.press('Escape');
      await sleep(300);
      const total = await P().evaluate(() =>
        Number(
          document.querySelector('[data-bs-progress-track]')?.getAttribute('aria-valuemax') ?? 0,
        ),
      );
      const origin = await progressNow();
      const target = total >= 7 && origin !== 7 ? 7 : Math.min(total, origin + 3);
      if (target === origin) throw new SkipStep('atlanacak sayfa yok');
      await wakePointer(P());
      await P().locator('.bs-rd-pgin').fill(String(target));
      await P().keyboard.press('Enter');
      await untilPage(target, 'sayfa kutusu atlaması');
      // Shortcuts do not work in a text input: first move focus out of the field.
      await P().evaluate(() => document.activeElement?.blur?.());
      await P().keyboard.press('Alt+ArrowLeft');
      await untilPage(origin, 'Alt+←');
      const back = await snap('R4a-history-back');
      await P().keyboard.press('Alt+ArrowRight');
      await untilPage(target, 'Alt+→');
      return `${back} ${origin} → ${target} → ${origin} → ${target}`;
    });

    await step('R4b', 'F11: tam ekran aç/kapat', async () => {
      await P().evaluate(() => document.activeElement?.blur?.());
      await P().keyboard.press('F11');
      await sleep(1000);
      const on = await P().evaluate(() => document.fullscreenElement !== null);
      const file = await snap('R4b-fullscreen');
      await P().keyboard.press('F11');
      await sleep(1000);
      const off = await P().evaluate(() => document.fullscreenElement === null);
      if (!on || !off) throw new Error(`F11 tam ekran: açıkken=${on} kapanınca=${off}`);
      return `${file} açık=${on} kapalı=${off}`;
    });

    await step('R4c', 'metin seçiliyken 3 tuşu: mavi (Tanım) vurgu', async () => {
      await P().keyboard.press('Escape');
      await sleep(300);
      await P().locator('.bs-text-layer span').first().waitFor({ timeout: 10_000 });
      const needle = await P().evaluate(() => {
        const spans = Array.from(document.querySelectorAll('.bs-text-layer span')).filter(
          (el) => (el.textContent ?? '').trim().length >= 20,
        );
        const span = spans[1] ?? spans[0];
        return (span?.textContent ?? '').trim().slice(0, 14);
      });
      if (!needle) throw new SkipStep('metin katmanında seçilecek satır yok');
      const before = await P().locator('.bs-highlight').count();
      const sel = await helpers.selectAndMeasure(P(), needle);
      if (!sel.selected) throw new Error('metin seçilemedi');
      await P().keyboard.press('3');
      await sleep(1200);
      const after = await P().locator('.bs-highlight').count();
      const barGone = (await P().locator('.bs-rd-sel').count()) === 0;
      const file = await snap('R4c-digit-highlight');
      if (after <= before) throw new Error(`vurgu yazılmadı: ${before} → ${after}`);
      return `${file} vurgu düğümü ${before} → ${after}, seçim çubuğu kapandı=${barGone}`;
    });

    await step(
      'R5',
      'ilerleme çizgisi: dinlenirken ince, üzerine gelince plaket ve ayrıntı',
      async () => {
        const measure = () =>
          P().evaluate(() => {
            const px = parseFloat(
              getComputedStyle(document.documentElement).getPropertyValue('--bs-px'),
            );
            const foot = document.querySelector('.bs-rd-foot');
            const trough = document.querySelector('.bs-progress-trough');
            const rect = foot?.getBoundingClientRect();
            return {
              px,
              footH: rect ? rect.height : 0,
              footX: rect ? rect.x + rect.width / 2 : 0,
              footY: rect ? rect.y + rect.height / 2 : 0,
              line: trough ? trough.getBoundingClientRect().height : 0,
              info: foot ? getComputedStyle(foot.querySelector('.bs-rd-info')).opacity : '',
              plate: foot ? getComputedStyle(foot, '::before').opacity : '',
              knob: getComputedStyle(document.querySelector('.bs-progress-knob')).opacity,
            };
          });
        await P().keyboard.press('Escape');
        await sleep(200);
        await wakePointer(P());
        await P().mouse.move(700, 300);
        await sleep(500);
        const rest = await measure();
        const restFile = await snap('R5a-progress-rest');
        await P().mouse.move(rest.footX, rest.footY);
        await sleep(500);
        const hover = await measure();
        const hoverFile = await snap('R5b-progress-hover');
        const near = (a, b) => Math.abs(a - b) < 1.2;
        // At rest: the line <= 2 art pixels (+ edge line allowance), no plaque/details/handle; on hover 4, all visible.
        if (!(
          rest.line <= 2 * rest.px + 2.5 &&
          rest.info === '0' &&
          rest.plate === '0' &&
          rest.knob === '0'
        ))
          throw new Error(`dinlenme beklenenden farklı: ${JSON.stringify(rest)}`);
        if (
          !(near(hover.line, 4 * hover.px) || hover.line > rest.line) ||
          hover.info !== '1' ||
          hover.plate !== '1'
        )
          throw new Error(`üzerine gelince beklenenden farklı: ${JSON.stringify(hover)}`);
        if (rest.footH < 24) throw new Error(`vuruş alanı ${rest.footH} css px < 24`);
        return `${restFile} ${hoverFile} dinlenme çizgi=${rest.line.toFixed(1)}px (art px ${rest.px}) → üzerinde ${hover.line.toFixed(1)}px; şerit ${rest.footH.toFixed(0)}px`;
      },
    );

    await step('12', 'CBZ açık (sürekli)', async () => {
      await toLibrary();
      const st = await openBook(addIds.cbz, 'cbz');
      return `${await snap('12-cbz-continuous')} sayfa=${st.bsPage}/${st.bsPages}`;
    });

    await step('12b', 'CBZ Görünüm: Genişliğe sığdır seçili', async () => {
      await clickTool('[data-act="look"]');
      await clickTool('[data-value="fit-width"]');
      const probe = () =>
        P().evaluate(
          () =>
            document.querySelector('[data-value="fit-width"]')?.getAttribute('aria-pressed') ??
            'yok',
        );
      let pressed = await probe();
      if (pressed === 'yok') {
        await clickTool('[data-act="look"]');
        pressed = await probe();
      }
      const file = await snap('12b-cbz-fit-width');
      await P().keyboard.press('Escape');
      await sleep(300);
      return `${file} fit-width aria-pressed=${pressed}`;
    });

    // Step 12 opens the CBZ in single-page mode (the default); the continuous-mode screenshot is taken separately here, then it returns to single page.
    await step(
      '12c',
      'CBZ sürekli kip (Görünüm > Sürekli kaydırma), genişliğe sığdır',
      async () => {
        await clickTool('[data-act="look"]');
        await clickTool('[data-value="continuous"]');
        await P().keyboard.press('Escape');
        await sleep(900);
        const mode = await P().evaluate(
          () =>
            document.querySelector('[data-bs-view]')?.getAttribute('data-bs-view') ?? 'belirsiz',
        );
        const file = await snap('12c-cbz-continuous');
        await clickTool('[data-act="look"]');
        await clickTool('[data-value="single"]');
        await P().keyboard.press('Escape');
        await sleep(400);
        return `${file} kip=${mode}`;
      },
    );

    await step('13', 'CBZ Görünüm penceresi (okuma yönü)', async () => {
      await clickTool('[data-act="look"]');
      const dir = await P().locator('[data-bs-direction]').count();
      const file = await snap('13-cbz-view-popover');
      await P().keyboard.press('Escape');
      await sleep(300);
      return `${file} yön-denetimi=${dir}`;
    });

    // The CBZ/CBR bookmark ribbon is attached to the corner of the page box (the combined box of both pages in a double page).
    const ribbonFacts = () =>
      P().evaluate(() => {
        const rb = document.querySelector('.bs-rd-bmtab')?.getBoundingClientRect();
        const sheet = document.querySelector('.bs-rd-sheet')?.getBoundingClientRect();
        const pages = Array.from(document.querySelectorAll('.bs-rd-sheet .bs-page'))
          .map((node) => node.getBoundingClientRect())
          .filter(
            (r) =>
              r.width > 0 &&
              r.height > 0 &&
              sheet &&
              r.right > sheet.left &&
              r.left < sheet.right &&
              r.bottom > sheet.top &&
              r.top < sheet.bottom,
          );
        if (!rb || !sheet || pages.length === 0) return null;
        const px = parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue('--bs-px'),
        );
        return {
          px,
          n: pages.length,
          ribRight: rb.right,
          ribTop: rb.top,
          pageRight: Math.max(...pages.map((r) => Math.min(r.right, sheet.right))),
          pageTop: Math.min(...pages.map((r) => Math.max(r.top, sheet.top))),
          sheetRight: sheet.right,
        };
      });
    const checkRibbon = (facts, label) => {
      if (!facts) throw new Error(`${label}: kurdele ya da sayfa kutusu ölçülemedi`);
      const insideX =
        facts.ribRight <= facts.pageRight + 1 && facts.ribRight >= facts.pageRight - 18 * facts.px;
      const nearTop =
        facts.ribTop >= facts.pageTop - 6 * facts.px &&
        facts.ribTop <= facts.pageTop + 2 * facts.px;
      const offCorner = facts.pageRight < facts.sheetRight - 20 * facts.px;
      if (!insideX || !nearTop)
        throw new Error(`${label}: kurdele sayfa köşesinde değil ${JSON.stringify(facts)}`);
      return `${label}: kurdele sayfa sağ kenarına ${(facts.pageRight - facts.ribRight).toFixed(0)}px, üstüne ${(facts.ribTop - facts.pageTop).toFixed(0)}px (sahne köşesi ${offCorner ? 'sayfadan uzakta' : 'sayfaya yakın'})`;
    };
    await step(
      'R7',
      'CBZ yer imi kurdelesi: tek sayfa ve çift sayfa kutusunun köşesinde',
      async () => {
        await P().keyboard.press('Escape');
        await sleep(300);
        await wakePointer(P());
        const single = await ribbonFacts();
        const singleNote = checkRibbon(single, 'tek sayfa');
        const singleFile = await snap('R7a-cbz-ribbon-single');
        await clickTool('[data-act="look"]');
        const hasSpread = (await P().locator('[data-value="spread"]').count()) > 0;
        let doubleNote = 'çift sayfa seçeneği yok (dar pencere)';
        let doubleFile = '';
        if (hasSpread) {
          const beforeMode = await P().evaluate(() => {
            const stored = localStorage.getItem('bs.viewMode');
            return stored === 'continuous' || stored === 'spread' ? stored : 'single';
          });
          await P().keyboard.press('Escape');
          await sleep(300);
          // Double page needs a window wide enough for two pages: a wide size,
          // only for this step; it returns to the old size on exit.
          const before = resizeMainWindow(2200, 1100);
          let failure = null;
          try {
            // Threshold: two pages x 367 CSS px + gutter (src/readers/spread.ts);
            // a 2200 CSS width is far above it.
            await P()
              .waitForFunction(() => innerWidth >= 800, null, { timeout: 6000 })
              .catch(() => undefined);
            await sleep(900);
            // The cover (page 1) is drawn alone in a double page (src/readers/spread.ts):
            // to measure the two-page box, go to page 2 with the product's page box.
            await wakePointer(P());
            const pageInput = P().locator('.bs-rd-pgin').first();
            await pageInput.fill('2', { timeout: 8000 });
            await pageInput.press('Enter');
            await P().evaluate(() => document.activeElement?.blur?.());
            await P().waitForFunction(() => document.documentElement.dataset.bsPage === '2', null, {
              timeout: 10_000,
            });
            await sleep(500);
            // Select the double-page mode with the product's own View setting.
            await clickTool('[data-act="look"]');
            await clickTool('[data-value="spread"]');
            await P().keyboard.press('Escape');
            // Before the ribbon is measured the DOM must report two visible pages (was the double page really drawn?).
            await P().waitForFunction(
              () => {
                if (document.documentElement.dataset.bsSpread !== '1') return false;
                const pages = Array.from(
                  document.querySelectorAll('.bs-rd-spread .bs-page'),
                ).filter((node) => {
                  const rect = node.getBoundingClientRect();
                  return rect.width > 0 && rect.height > 0;
                });
                return pages.length >= 2;
              },
              null,
              { timeout: 10_000 },
            );
            await sleep(300);
            await wakePointer(P());
            const spread = await ribbonFacts();
            if (spread && spread.n >= 2) {
              doubleNote = checkRibbon(spread, 'çift sayfa');
              doubleFile = await snap('R7b-cbz-ribbon-spread');
            } else {
              doubleNote = `çift sayfa çizilmedi (n=${spread?.n ?? 0})`;
              throw new Error(`R7: ${doubleNote}`);
            }
          } catch (error) {
            failure = error;
          }
          try {
            // Return the setting to its previous state (so that later steps are not affected).
            await P()
              .keyboard.press('Escape')
              .catch(() => undefined);
            await sleep(200);
            await clickTool('[data-act="look"]');
            await clickTool(`[data-value="${beforeMode}"]`);
          } catch (error) {
            if (failure === null) failure = error;
          } finally {
            await P()
              .keyboard.press('Escape')
              .catch(() => undefined);
            try {
              restoreMainWindow(before.split('|')[0]);
            } catch (error) {
              if (failure === null) failure = error;
            }
            await sleep(800);
          }
          if (failure !== null) throw failure;
        }
        await P().keyboard.press('Escape');
        await sleep(400);
        return `${singleFile} ${doubleFile} ${singleNote}; ${doubleNote}`;
      },
    );

    await step('14', 'TXT açık', async () => {
      await toLibrary();
      const st = await openBook(addIds.txt, 'txt');
      return `${await snap('14-txt')} sayfa=${st.bsPage}/${st.bsPages}`;
    });

    await step('15', 'MD açık (başlıklar ve biçim)', async () => {
      await toLibrary();
      const st = await openBook(addIds.md, 'md');
      return `${await snap('15-md')} sayfa=${st.bsPage}/${st.bsPages}`;
    });

    await step('15b', 'MD yan panel İçindekiler (başlık çıkarımı)', async () => {
      const toc = () =>
        P()
          .locator('[role="tab"]')
          .filter({ hasText: /İçindekiler|Contents/ });
      if ((await toc().count()) === 0) await clickTool('[data-act="panel"]');
      if ((await toc().count()) === 0) throw new SkipStep('MD için İçindekiler sekmesi yok');
      await toc().first().click({ timeout: 6000 });
      await sleep(600);
      return snap('15b-md-toc');
    });

    // ---- EPUB: open, contents, internal links, selection/highlight, search, view, malicious book, close-open ----
    const setPanel = async (open) => {
      const isOpen = await P().evaluate(() => {
        const panel = document.querySelector('[data-bs-reader-panel]');
        return panel !== null && !panel.hidden;
      });
      if (isOpen !== open) await clickTool('[data-act="panel"]');
    };
    const tocItem = (text) =>
      P().locator('.bs-rd-pnl-item[data-k^="toc-"]').filter({ hasText: text }).first();
    const clickEpubLink = async (text) => {
      await P()
        .locator('.bs-epub-article a')
        .filter({ hasText: text })
        .first()
        .click({ timeout: 8000 });
      await sleep(900);
      return readState(P());
    };

    await step('24', 'EPUB3 açık (nav, 5 bölüm, görsel; panel kapalı)', async () => {
      await toLibrary();
      const st = await openBook(addIds.epub3, 'epub3');
      await setPanel(false);
      await sleep(600);
      const meta = await P().evaluate(() => {
        const article = document.querySelector('.bs-epub-article');
        const anchors = Array.from(article?.querySelectorAll('a[href]') ?? []);
        return {
          external: anchors.filter((a) => /^https?:/i.test(a.getAttribute('href') ?? '')).length,
          images: article?.querySelectorAll('img').length ?? 0,
          lang: article?.lang ?? '',
        };
      });
      return `${await snap('24-epub-open')} bölüm=${st.bsPage}/${st.bsPages} dış-bağlantı=${meta.external} görsel=${meta.images} dil=${meta.lang}`;
    });

    await step('24b', 'EPUB yan panel İçindekiler (nav, iç içe girdi)', async () => {
      await setPanel(true);
      await P().locator('[data-tab="toc"]').first().click({ timeout: 6000 });
      await sleep(600);
      const items = await P().locator('.bs-rd-pnl-item[data-k^="toc-"]').count();
      return `${await snap('24b-epub-toc')} girdi=${items}`;
    });

    await step('24c', 'EPUB İçindekiler: İkinci bölüm → iç bağlantı "Geri" ile dönüş', async () => {
      const before = await readState(P());
      await tocItem('İkinci bölüm').click({ timeout: 6000 });
      const onCh2 = await waitState(
        P(),
        (s) => s.bsPage !== before.bsPage,
        10_000,
        'toc → bölüm 2',
      );
      await sleep(600);
      const file = await snap('24c-epub-ch2');
      const back = await clickEpubLink('Geri');
      const ok =
        back.bsPage === before.bsPage
          ? 'geri: doğru bölüm'
          : `geri: beklenmeyen sayfa ${back.bsPage}`;
      return `${file} sayfa ${before.bsPage}→${onCh2.bsPage}; ${ok} (${back.bsPage})`;
    });

    await step('24d', 'EPUB metin seç → Vurgula (bölüm 1)', async () => {
      const needle = 'dar sokaklarında';
      const found = await P().evaluate((text) => {
        const article = document.querySelector('.bs-epub-article');
        if (!article) return false;
        const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = (node.textContent ?? '').indexOf(text);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + text.length);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          return true;
        }
        return false;
      }, needle);
      if (!found) throw new SkipStep('bölüm 1 metninde seçilecek sözcük yok');
      await P().waitForFunction(
        () => document.documentElement.dataset.bsSelection !== undefined,
        null,
        {
          timeout: 4000,
        },
      );
      const selection = await P().evaluate(() =>
        JSON.parse(document.documentElement.dataset.bsSelection ?? 'null'),
      );
      const hl = P()
        .locator('.bs-rd-sel button')
        .filter({ hasText: /Highlight|Vurgula/ })
        .first();
      await hl.click({ timeout: 4000 });
      await sleep(900);
      const marks = await P().evaluate(
        () => document.querySelectorAll('[data-bs-epub-highlights] > *').length,
      );
      return `${await snap('24d-epub-highlight')} seçim="${String(selection?.text ?? '').slice(0, 30)}" kilit=${selection?.hasLocator} vurgu-öğesi=${marks}`;
    });

    await step('24e', 'EPUB arama: "istanbul" (küçük harf; metinde İstanbul)', async () => {
      await P().keyboard.press('Escape');
      await sleep(300);
      await clickTool('[data-act="search"]');
      await P().waitForSelector('[data-bs-search-input]', { timeout: 6000 });
      await P().fill('[data-bs-search-input]', 'istanbul');
      await P().keyboard.press('Enter');
      await sleep(1000);
      const count = await P().locator('[data-bs-search-count]').first().textContent();
      return `${await snap('24e-epub-search')} sayaç=${(count ?? '').trim()}`;
    });

    // Search result list. In EPUB3 "bölüm" (folded: bolum) appears in the 4th and 5th chapters; real input (keyboard).
    const searchListCheck = async (tag) => {
      await P().keyboard.press('Escape');
      await sleep(300);
      if ((await P().locator('[data-bs-search-bar]').count()) > 0) {
        await P().locator('[data-bs-search-close]').first().click({ timeout: 6000 });
        await sleep(300);
      }
      await clickTool('[data-act="search"]');
      await P().waitForSelector('[data-bs-search-input]', { timeout: 6000 });
      await P().fill('[data-bs-search-input]', 'bölüm');
      await P().waitForSelector('[data-bs-search-results] [role="option"]', { timeout: 10_000 });
      const rows = await P().locator('[data-bs-search-results] [role="option"]').count();
      if (rows < 2) throw new Error(`sonuç satırı ${rows}; en az 2 bekleniyor`);
      const info = await P().evaluate(() => {
        const box = document.querySelector('[data-bs-search-results]');
        const bar = document.querySelector('[data-bs-search-bar]');
        const input = document.querySelector('[data-bs-search-input]');
        const r = box.getBoundingClientRect();
        const b = bar.getBoundingClientRect();
        const first = box.querySelector('[role="option"]');
        return {
          role: input.getAttribute('role'),
          expanded: input.getAttribute('aria-expanded'),
          count: box.querySelector('[data-bs-search-results-count]')?.textContent ?? '',
          first: (first?.textContent ?? '').slice(0, 70),
          marks: box.querySelectorAll('[role="option"] mark').length,
          below: r.top >= b.bottom - 1,
          inView: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          heightShare: Number((r.height / innerHeight).toFixed(2)),
          active: document.documentElement.dataset.bsSearchActive ?? '',
        };
      });
      if (info.role !== 'combobox' || info.expanded !== 'true') {
        throw new Error(`ARIA combobox beklenen değil: ${JSON.stringify(info)}`);
      }
      if (info.marks < 2 || !info.below || !info.inView || info.heightShare > 0.52) {
        throw new Error(`liste yerleşimi/<mark> hatalı: ${JSON.stringify(info)}`);
      }
      const listFile = await snap(`${tag}-search-list`);
      // Quiet reading: the toolbar is not hidden while the list is open (2.5 s idle + allowance).
      await sleep(3600);
      const hidden = await P().evaluate(() => document.querySelector('.bs-rd-quiet') !== null);
      if (hidden) throw new Error('liste açıkken araç çubuğu gizlendi');
      const before = await readState(P());
      // In continuous scroll mode the reading position can shift without the chapter number changing: the scroll total is measured too.
      const scrollSum = () =>
        P().evaluate(() =>
          Array.from(document.querySelectorAll('*')).reduce((sum, el) => sum + el.scrollTop, 0),
        );
      const scrollBefore = await scrollSum();
      // Down twice: the first two hits may be in the same chapter; the third is in another chapter (the position changes).
      await P().keyboard.press('ArrowDown');
      await sleep(120);
      await P().keyboard.press('ArrowDown');
      await sleep(200);
      const picked = await P().evaluate(() =>
        document
          .getElementById(
            document
              .querySelector('[data-bs-search-input]')
              .getAttribute('aria-activedescendant') ?? '',
          )
          ?.getAttribute('data-bs-search-result'),
      );
      // The active hit is nearest to the chapter being read on open; each Down moves to the next one (wraps to the start at the end).
      const nextIndex = (Number(info.active) + 1) % rows;
      if (picked !== String(nextIndex)) {
        throw new Error(`2×↓ sonrası vurgulu satır ${picked}; ${nextIndex} bekleniyor`);
      }
      await P().keyboard.press('Enter');
      await sleep(1000);
      const after = await readState(P());
      const aft = await P().evaluate(() => ({
        active: document.documentElement.dataset.bsSearchActive ?? '',
        listOpen: document.querySelector('[data-bs-search-results]') !== null,
        barOpen: document.querySelector('[data-bs-search-bar]') !== null,
        value: document.querySelector('[data-bs-search-input]')?.value ?? null,
      }));
      if (aft.active !== String(nextIndex + 1)) {
        throw new Error(`Enter sonrası etkin sonuç ${aft.active}; ${nextIndex + 1} bekleniyor`);
      }
      if (aft.listOpen || !aft.barOpen || aft.value !== 'bölüm') {
        throw new Error(`Enter sonrası liste/çubuk durumu hatalı: ${JSON.stringify(aft)}`);
      }
      const scrollAfter = await scrollSum();
      if (after.bsPage === before.bsPage && Math.abs(scrollAfter - scrollBefore) < 8) {
        const diag = await P().evaluate(() => ({
          activePage: document.documentElement.dataset.bsSearchActivePage ?? '',
          hits: document.documentElement.dataset.bsSearchHits ?? '',
        }));
        await snap(`${tag}-search-went-FAIL`);
        throw new Error(
          `konum değişmedi: bölüm ${before.bsPage} -> ${after.bsPage}; etkin=${aft.active}/${rows} seçilen=${picked} isabet-bölümü=${diag.activePage} ilk-etkin=${info.active}`,
        );
      }
      const wentFile = await snap(`${tag}-search-went`);
      // Esc: Down reopens the list, the first Esc closes only the list, the second closes the search.
      await P().keyboard.press('ArrowDown');
      await sleep(200);
      const reopened = await P().locator('[data-bs-search-results]').count();
      await P().keyboard.press('Escape');
      await sleep(250);
      const afterEsc1 = await P().evaluate(() => ({
        list: document.querySelector('[data-bs-search-results]') !== null,
        bar: document.querySelector('[data-bs-search-bar]') !== null,
      }));
      if (reopened !== 1 || afterEsc1.list || !afterEsc1.bar) {
        throw new Error(
          `Esc listeyi tek başına kapatmadı: ${JSON.stringify({ reopened, afterEsc1 })}`,
        );
      }
      // Return the reading position to the start (Alt+Left: a search jump is a single history entry); later steps start in the same chapter.
      await closeSearchBar();
      await P().keyboard.press('Alt+ArrowLeft');
      await sleep(900);
      const restored = await readState(P());
      return `${listFile} ${wentFile} geri=${restored.bsPage} kaydırma=${scrollBefore}->${scrollAfter} satır=${rows} sayı="${info.count.trim()}" ilk="${info.first}" yükseklik=%${Math.round(info.heightShare * 100)} bölüm ${before.bsPage}->${after.bsPage}`;
    };

    await step('S1a', 'arama sonuç listesi (EPUB3, "bölüm"; Demirhane gündüz + EN)', async () => {
      return searchListCheck('S1a-dg-en');
    });

    await step('24f', 'EPUB Görünüm penceresi (yazı boyutu denetimi)', async () => {
      await closeSearchBar();
      await clickTool('[data-act="look"]');
      const zoom = await P().locator('[data-bs-font-zoom]').count();
      const file = await snap('24f-epub-view');
      await P().keyboard.press('Escape');
      await sleep(300);
      return `${file} yazı-boyutu-denetimi=${zoom}`;
    });

    await step('24g', 'EPUB iç bağlantı: "İkinci bölüme git" (bölüm 1 → 2)', async () => {
      const before = await readState(P());
      const after = await clickEpubLink('İkinci bölüme git');
      return `sayfa ${before.bsPage}→${after.bsPage}${after.bsPage !== before.bsPage ? ' (hedef bölüme gitti)' : ' (değişmedi)'}`;
    });

    await step('25', 'EPUB2 (toc.ncx) açık', async () => {
      await toLibrary();
      const st = await openBook(addIds.epub2, 'epub2');
      return `${await snap('25-epub2')} bölüm=${st.bsPage}/${st.bsPages}`;
    });

    await step(
      '26',
      'zararlı EPUB: script/iframe/style/on*/javascript/dış görsel/dialog',
      async () => {
        await toLibrary();
        let dialogs = 0;
        const onDialog = (dialog) => {
          dialogs += 1;
          dialog.dismiss().catch(() => undefined);
        };
        P().on('dialog', onDialog);
        try {
          const st = await openBook(addIds.hostile, 'hostile');
          await sleep(1200);
          const m = await P().evaluate(() => {
            const roots = Array.from(document.querySelectorAll('.bs-page-epub'));
            const count = (sel) => roots.reduce((n, r) => n + r.querySelectorAll(sel).length, 0);
            let onAttr = 0;
            let styleAttr = 0;
            let jsHref = 0;
            for (const r of roots) {
              for (const el of Array.from(r.querySelectorAll('*'))) {
                for (const attr of Array.from(el.attributes)) {
                  if (/^on/i.test(attr.name)) onAttr += 1;
                  if (attr.name === 'style') styleAttr += 1;
                  if (
                    /^(href|src|xlink:href)$/i.test(attr.name) &&
                    /^\s*javascript:/i.test(attr.value)
                  )
                    jsHref += 1;
                }
              }
            }
            return {
              pages: roots.length,
              script: count('script'),
              iframe: count('iframe'),
              style: count('style'),
              onAttr,
              styleAttr,
              jsHref,
              extImg: count('img[src^="http"], img[src^="//"]'),
              docIframes: document.querySelectorAll('iframe').length,
              pwned: typeof window.__pwned,
              textOk: (document.querySelector('.bs-epub-article')?.textContent ?? '').includes(
                'Metin gövdesi',
              ),
            };
          });
          const file = await snap('26-epub-hostile');
          const zero = [
            m.script,
            m.iframe,
            m.style,
            m.onAttr,
            m.jsHref,
            m.extImg,
            m.docIframes,
          ].every((v) => v === 0);
          const verdict = zero && m.pwned === 'undefined' && dialogs === 0 ? 'TEMİZ' : 'KUSUR';
          return `${file} açılış=${st.bsPage}/${st.bsPages} sayfa=${m.pages} script=${m.script} iframe=${m.iframe} style=${m.style} on*=${m.onAttr} style-öznitelik=${m.styleAttr} js-href=${m.jsHref} dış-görsel=${m.extImg} belge-iframe=${m.docIframes} __pwned=${m.pwned} diyalog=${dialogs} metin-gövdesi=${m.textOk} → ${verdict}`;
        } finally {
          P().off('dialog', onDialog);
        }
      },
    );

    await step('27', 'EPUB kapat-aç: kaldığı bölüm (üçüncü bölüm)', async () => {
      await toLibrary();
      await openBook(addIds.epub3, 'epub3 (ilerleme)');
      await setPanel(true);
      await P().locator('[data-tab="toc"]').first().click({ timeout: 6000 });
      const before = await readState(P());
      await tocItem('Üçüncü bölüm').click({ timeout: 6000 });
      await waitState(P(), (s) => s.bsPage !== before.bsPage, 10_000, 'toc → bölüm 3');
      await sleep(2500);
      const saved = await readState(P());
      await toLibrary();
      await closeSession(session);
      session = null;
      // The WebView2 user data folder is not released right after close (0x800700AA): wait briefly.
      await sleep(5000);
      await launch('restart-epub');
      await waitLibraryReady(P(), 30_000);
      await sleep(600);
      const st = await openBook(addIds.epub3, 'epub3 (yeniden açılış)');
      const resumed =
        st.bsPage === saved.bsPage
          ? 'kaldığı bölümde'
          : `bölüm ${st.bsPage} (kaydedilen ${saved.bsPage})`;
      return `${await snap('27-epub-resumed')} ${resumed}`;
    });

    await step('16', 'Notlar ekranı', async () => {
      await toLibrary();
      await goNav('notes', 'notes');
      return snap('16-notes');
    });

    await step('17', 'Yer imleri ekranı', async () => {
      await goNav('bookmarks', 'bookmarks');
      return snap('17-bookmarks');
    });

    await step('18', 'Raflar seçici (raf yok, kitaplar var)', async () => {
      await toLibrary();
      await openShelvesMenu();
      const file = await snap('18-shelves-menu');
      await P().keyboard.press('Escape');
      return file;
    });

    await step('19', 'İstatistik', async () => {
      await goNav('stats', 'stats');
      return snap('19-stats');
    });

    await step('20', 'Ayarlar > Veri ve yedek', async () => {
      // On the button under the Settings sidebar (.bs-pers): the panel opens, "all settings" takes you to the screen.
      await clickTool('.bs-pers');
      await clickTool('[data-bs-all-settings]');
      await P().waitForFunction(() => location.search.includes('view=settings'), null, {
        timeout: 8000,
      });
      await sleep(700);
      // The Settings tab "Data and backup" (data-tab="data").
      await clickTool('[data-tab="data"]');
      // A screenshot is taken even if the heading does not match or is not visible (what shows is for review).
      const heading = P().getByText(/yedek|backup/i);
      const matches = await heading.count();
      if (matches > 0)
        await heading
          .first()
          .scrollIntoViewIfNeeded({ timeout: 3000 })
          .catch(() => undefined);
      await sleep(400);
      return `${await snap('20-settings-data')} "yedek" eşleşme=${matches}`;
    });

    await step('21', 'uygulamayı kapat-aç: kütüphane ilerlemesi ve PDF kaldığı sayfa', async () => {
      await toLibrary();
      await openBook(addIds.pdf, 'pdf (ilerleme)');
      await P().mouse.move(400, 400);
      for (let i = 0; i < 2; i += 1) {
        await P().mouse.wheel(0, 2400);
        await sleep(450);
      }
      await sleep(500);
      const saved = await readState(P());
      await toLibrary();
      await closeSession(session);
      session = null;
      // The WebView2 user data folder is not released right after close (0x800700AA): wait briefly.
      await sleep(5000);
      await launch('restart');
      await waitLibraryReady(P(), 30_000);
      await sleep(600);
      const libFile = await snap('21a-library-after-restart');
      const st = await openBook(addIds.pdf, 'pdf (yeniden açılış)');
      const resumed =
        st.bsPage === saved.bsPage
          ? 'kaldığı sayfada'
          : `sayfa ${st.bsPage} (kaydedilen ${saved.bsPage})`;
      return `${libFile}; ${await snap('21b-pdf-resumed')} ${resumed}`;
    });

    await step('22', 'kütüphane, tema smithy-night + dil TR', async () => {
      await toLibrary();
      await P().evaluate(() => {
        localStorage.setItem('bs.theme', 'smithy-night');
        localStorage.setItem('bs.lang', 'tr');
      });
      await refreshLibrary(P());
      await waitLibraryReady(P(), 30_000);
      await sleep(500);
      return snap('22-library-night-tr');
    });

    await step('23', 'PDF okuyucu, tema smithy-night + dil TR', async () => {
      const st = await openBook(addIds.pdf, 'pdf (gece/TR)');
      return `${await snap('23-pdf-night-tr')} sayfa=${st.bsPage}`;
    });

    // Region note. On a CBZ and a PDF page: a region + note with the keyboard (R, arrows, Shift+arrows, Enter, Ctrl+Enter),
    // the crop row in Notes, clicking the row opens the reader on that page with the region highlighted. First Smithy night + TR
    // (the theme left from the previous step), then Smithy day + EN.
    await step(
      'RG1',
      'bölge notu: CBZ + PDF klavyeyle bölge + not, Notlar kırpımı, tıkla → sayfaya dön (DN TR, sonra DG EN)',
      async () => {
        const note = (lang) =>
          lang === 'tr' ? 'Bölge notu: ışık kaynağı' : 'Region note: light source';
        const makeRegion = async (id, label, lang) => {
          await toLibrary();
          await openBook(id, label);
          await P().keyboard.press('r');
          await sleep(300);
          const frame = await P().locator('[data-bs-region-frame]').count();
          await P().keyboard.press('ArrowRight');
          await P().keyboard.press('ArrowDown');
          await P().keyboard.press('Shift+ArrowRight');
          await P().keyboard.press('Shift+ArrowDown');
          const framed = await snap(`RG1-frame-${label.replace(/\W+/g, '-')}-${lang}`);
          await P().keyboard.press('Enter');
          await P().locator('[data-bs-region-box] textarea').first().waitFor({ timeout: 8000 });
          await P().locator('[data-bs-region-box] textarea').first().fill(note(lang));
          await P().keyboard.press('Control+Enter');
          await sleep(900);
          const regions = await P().locator('[data-bs-region-id]').count();
          const saved = await snap(`RG1-saved-${label.replace(/\W+/g, '-')}-${lang}`);
          return { frame, regions, framed, saved };
        };
        const round = async (lang) => {
          const cbz = await makeRegion(addIds.cbz, 'cbz', lang);
          const pdf = await makeRegion(addIds.pdf, 'pdf', lang);
          await toLibrary();
          await goNav('notes', 'notes');
          await sleep(1200);
          const cards = await P().locator('.bs-nt-card[data-kind="region"]').count();
          const thumbs = await P().locator('[data-bs-region-thumb]').count();
          const notesShot = await snap(`RG1-notes-${lang}`);
          await P()
            .locator('.bs-nt-card[data-kind="region"] a.bs-nt-src')
            .first()
            .click({ timeout: 8000 });
          await P().waitForSelector('[data-bs-region-id]', { timeout: 20_000 });
          await sleep(500);
          const flashed = await P().locator('[data-bs-region-id][data-flash]').count();
          const back = await snap(`RG1-back-to-region-${lang}`);
          return `${lang}: cbz çerçeve=${cbz.frame} bölge=${cbz.regions}; pdf çerçeve=${pdf.frame} bölge=${pdf.regions}; Notlar kart=${cards} kırpım=${thumbs}; tıkla→bölge vurgulu=${flashed} (${cbz.saved} ${pdf.saved} ${notesShot} ${back})`;
        };
        const night = await round('tr');
        await toLibrary(); // click -> the region ends up in the reader: go back to the library before reloading
        await P().evaluate(() => {
          localStorage.setItem('bs.theme', 'smithy-day');
          localStorage.setItem('bs.lang', 'en');
        });
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        const day = await round('en');
        await toLibrary();
        // Later steps expect Smithy night + TR: the theme and language are restored.
        await P().evaluate(() => {
          localStorage.setItem('bs.theme', 'smithy-night');
          localStorage.setItem('bs.lang', 'tr');
        });
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        return `${night} | ${day}`;
      },
    );

    // PDF edge trim. In the View dialog Trim edges > Auto: the page content is fitted to the trimmed
    // box (the text grows), the full-page container slides inside the window; the region note position (full-page fraction)
    // is not affected by trimming; the setting is stored per book (it stays after close-open). First Smithy night + TR (the theme
    // left from the previous step), then Smithy day + EN. At the end trimming is set to Off (so it does not affect later steps).
    await step(
      'CR1',
      'PDF kenar kırpma: Otomatik, metin büyür, bölge konumu aynı, kapat-aç sonrası durur (DN TR, sonra DG EN)',
      async () => {
        const measure = () =>
          P().evaluate(() => {
            const page = document.querySelector('.bs-page');
            const win = page?.closest('.bs-page-crop') ?? page;
            const span = document.querySelector('.bs-text-layer span');
            const region = document.querySelector('[data-bs-region-id]');
            const pageRect = page?.getBoundingClientRect() ?? null;
            const regionRect = region?.getBoundingClientRect() ?? null;
            return {
              crop: document.querySelectorAll('.bs-page-crop').length,
              full: pageRect ? [Math.round(pageRect.width), Math.round(pageRect.height)] : null,
              window: win
                ? [
                    Math.round(win.getBoundingClientRect().width),
                    Math.round(win.getBoundingClientRect().height),
                  ]
                : null,
              text: span ? span.getBoundingClientRect().height : 0,
              regionFrac:
                pageRect && regionRect
                  ? [
                      (regionRect.left - pageRect.left) / pageRect.width,
                      (regionRect.top - pageRect.top) / pageRect.height,
                    ]
                  : null,
            };
          });
        const pickMode = async (mode, timingKey = 'cropAuto10p') => {
          await clickTool('[data-act="look"]');
          const tMeasure = Date.now();
          await P().locator(`[data-bs-crop-mode="${mode}"]`).first().click({ timeout: 8000 });
          if (mode === 'auto') {
            // "Measuring" is seen first (on a short measurement the first frame may miss it: the timeout is silent), then it finishes.
            await P()
              .waitForFunction(
                () =>
                  document
                    .querySelector('[data-bs-crop-hint]')
                    ?.getAttribute('data-bs-crop-hint') === 'measuring',
                null,
                { timeout: 2000, polling: 16 },
              )
              .catch(() => undefined);
            await P().waitForFunction(
              () =>
                document.querySelector('[data-bs-crop-hint]')?.getAttribute('data-bs-crop-hint') !==
                'measuring',
              null,
              { timeout: 30_000 },
            );
            // Auto trim measurement time (a 500-page synthetic PDF; from the trim click until the hint leaves "measuring").
            report.timings = {
              ...(report.timings ?? {}),
              [timingKey]: [...(report.timings?.[timingKey] ?? []), Date.now() - tMeasure],
            };
          }
          await sleep(1500);
        };
        const round = async (lang) => {
          await toLibrary();
          await openBook(addIds.pdf10, `pdf10 (kırpma ${lang})`);
          await sleep(800);
          const before = await measure();
          await clickTool('[data-act="look"]');
          await P().locator('[data-bs-crop-section]').first().waitFor({ timeout: 8000 });
          const offShot = await snap(`CR1-off-${lang}`);
          await P().keyboard.press('Escape');
          await pickMode('auto');
          const hint = await P().evaluate(
            () =>
              document.querySelector('[data-bs-crop-hint]')?.getAttribute('data-bs-crop-hint') ??
              'yok',
          );
          const autoShot = await snap(`CR1-auto-${lang}`);
          const after = await measure();
          await P().keyboard.press('Escape');
          if (hint === 'none')
            throw new Error(
              `${lang}: otomatik ölçüm boş kenar bulamadı (${JSON.stringify(after)})`,
            );
          if (after.crop < 1)
            throw new Error(`${lang}: kırpma penceresi yok (${JSON.stringify(after)})`);
          if (!(after.text > before.text * 1.02))
            throw new Error(`${lang}: metin büyümedi (${before.text} -> ${after.text})`);
          if (
            before.regionFrac &&
            after.regionFrac &&
            (Math.abs(before.regionFrac[0] - after.regionFrac[0]) > 0.005 ||
              Math.abs(before.regionFrac[1] - after.regionFrac[1]) > 0.005)
          )
            throw new Error(
              `${lang}: bölge konumu değişti (${before.regionFrac} -> ${after.regionFrac})`,
            );
          // Close-open: was the setting stored per book (the write has an 800 ms debounce).
          await sleep(1200);
          await toLibrary();
          await openBook(addIds.pdf10, `pdf10 (kırpma ${lang}, yeniden)`);
          await sleep(1200);
          const reopened = await measure();
          if (reopened.crop < 1)
            throw new Error(
              `${lang}: kapat-aç sonrası kırpma durmadı (${JSON.stringify(reopened)})`,
            );
          await pickMode('off');
          const offAgain = await measure();
          await P().keyboard.press('Escape');
          if (offAgain.crop !== 0)
            throw new Error(
              `${lang}: Kapalı kırpma penceresini kaldırmadı (${JSON.stringify(offAgain)})`,
            );
          await sleep(1200);
          return `${lang}: pencere ${before.window} -> ${after.window}, tam sayfa ${before.full} -> ${after.full}, metin ${before.text.toFixed(1)} -> ${after.text.toFixed(1)}px, bölge ${before.regionFrac === null ? 'görünmüyor' : `${before.regionFrac.map((v) => v.toFixed(3))} -> ${after.regionFrac?.map((v) => v.toFixed(3))}`}, kapat-aç sonrası pencere=${reopened.crop} (${offShot} ${autoShot})`;
        };
        // Measurement time: a 500-page synthetic PDF (full-page noise texture: no edges, no trimming is applied; only for the measurement
        // cost). Verification (the text grows, the region is the same, close-open) is done on a 10-page PDF with margins.
        await toLibrary();
        await openBook(addIds.pdf, 'pdf 500 sayfa (kırpma ölçüm süresi)');
        await sleep(800);
        await pickMode('auto', 'cropAuto500p');
        await P().keyboard.press('Escape');
        await sleep(400);
        await pickMode('off', 'cropOff500p');
        await P().keyboard.press('Escape');
        // That a region note is not affected by trimming (a full-page fraction) is tested on the real exe: a region note is written
        // on page 1 of the 10-page PDF.
        await P().evaluate(
          async ({ id }) => {
            await window.__TAURI_INTERNALS__.invoke('annotation_create', {
              input: {
                book_id: id,
                kind: 'region',
                color: 'green',
                quote: null,
                note: 'CR1 bölge',
                locator_json: JSON.stringify({
                  v: 1,
                  type: 'pdf',
                  page: 1,
                  region: { x: 0.3, y: 0.4, w: 0.25, h: 0.12 },
                }),
                anchored_hash: 'cr1',
              },
            });
          },
          { id: addIds.pdf10 },
        );
        const night = await round('tr');
        await toLibrary();
        await P().evaluate(() => {
          localStorage.setItem('bs.theme', 'smithy-day');
          localStorage.setItem('bs.lang', 'en');
        });
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        const day = await round('en');
        await toLibrary();
        await P().evaluate(() => {
          localStorage.setItem('bs.theme', 'smithy-night');
          localStorage.setItem('bs.lang', 'tr');
        });
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        return `${night} | ${day}`;
      },
    );

    // Free zoom: the reader is an infinite desk. In a PDF with Ctrl+wheel from 100% -> 250%: the page point under the cursor
    // does not move (both axes), the text is redrawn sharply (canvas/CSS ratio >= dpr), horizontal pan works; at 50% the page sits small
    // in the middle of the desk; the same in a comic. Then scroll frame time is measured at 300% on the 500-page PDF.
    // First Smithy night + TR (the theme left from the previous step), then Smithy day + EN; at the end night + TR is restored.
    await step(
      'Z1',
      'serbest yakınlaştırma: PDF %100->%250 odak sabit + yatay pan + %50 ortada, çizgiroman %200, 500 sayfada %300 kaydırma (DN TR, sonra DG EN)',
      async () => {
        // If the saved mode is continuous `data-bs-page` (the single-page path) is never written: the open is awaited with the book id and the scale check.
        const openZ1 = async (id, name) => {
          await openCard(P(), id);
          await waitState(P(), (st) => st.bsBook === id, 25_000, `açılış ${name}`);
          await P().locator('#bs-rd-zoom-preset').first().waitFor({ timeout: 15_000 });
          await sleep(1500);
        };
        const label = () =>
          P().evaluate(
            () =>
              document.querySelector('#bs-rd-zoom-preset .bs-select-v')?.textContent?.trim() ?? '',
          );
        const percentOf = async () => {
          const match = /(\d+)/.exec(await label());
          return match === null ? null : Number(match[1]);
        };
        // Ctrl+wheel (a real key + a real CDP wheel), up to the target percent; returns the final percent.
        const wheelTo = async (point, target, direction, trace) => {
          await P().mouse.move(point.x, point.y);
          for (let i = 0; i < 80; i += 1) {
            const now = await percentOf();
            if (now !== null && (direction > 0 ? now >= target : now <= target)) return now;
            await P().keyboard.down('Control');
            await P().mouse.wheel(0, direction > 0 ? -100 : 100);
            await P().keyboard.up('Control');
            await sleep(trace ? 250 : 70);
            if (trace) trace.push(await probe(point));
          }
          return percentOf();
        };
        // The page box (continuous: [data-bs-page-index]; single page: .bs-page) and the fraction under the point.
        const probe = (point) =>
          P().evaluate((pt) => {
            const host = document.querySelector('.bs-rd-continuous, .bs-rd-page-host');
            const under = document.elementFromPoint(pt.x, pt.y);
            const box =
              under?.closest('[data-bs-page-index]') ?? under?.closest('.bs-page') ?? null;
            const rect = box?.getBoundingClientRect() ?? null;
            const canvas =
              box?.querySelector('canvas') ?? document.querySelector('.bs-page canvas');
            const cr = canvas?.getBoundingClientRect() ?? null;
            return {
              page: box?.getAttribute('data-bs-page-index') ?? 'tek',
              fx: rect ? (pt.x - rect.left) / rect.width : null,
              fy: rect ? (pt.y - rect.top) / rect.height : null,
              width: rect ? rect.width : 0,
              height: rect ? rect.height : 0,
              overflows:
                !!host &&
                host.scrollWidth > host.clientWidth + 1 &&
                host.scrollHeight > host.clientHeight + 1,
              sharp: canvas && cr && cr.width > 0 ? canvas.width / cr.width : null,
              dpr: window.devicePixelRatio,
              scrollLeft: host?.scrollLeft ?? 0,
              scrollWidth: host?.scrollWidth ?? 0,
              clientWidth: host?.clientWidth ?? 0,
              left: rect ? rect.left : 0,
              right: rect ? rect.right : 0,
              hostLeft: host?.getBoundingClientRect().left ?? 0,
              hostRight: host?.getBoundingClientRect().right ?? 0,
            };
          }, point);
        const settle = async () => sleep(900);
        const setMode = async (mode) => {
          await clickTool('[data-act="look"]');
          await clickTool(`[data-value="${mode}"]`);
          await P().keyboard.press('Escape');
          await sleep(900);
        };
        const doc = async (id, name, lang, wantPct, wantSmall, mode) => {
          await toLibrary();
          await openZ1(id, name);
          await P().locator('#bs-rd-zoom-preset').first().waitFor({ timeout: 8000 });
          await setMode(mode);
          const vp = await P().evaluate(() => ({ w: innerWidth, h: innerHeight }));
          const point = {
            x: Math.round(vp.w * 0.5),
            y: Math.round(vp.h * (name === 'cbz' ? 0.45 : 0.22)),
          };
          // 100%: the actual-size preset is selected from the list (ThemedSelect).
          await P().locator('#bs-rd-zoom-preset').first().click({ timeout: 8000 });
          await P()
            .locator('[role="option"]', { hasText: new RegExp(`^\\D*100\\D*$`) })
            .first()
            .click({ timeout: 8000 });
          await settle();
          const startPct = await percentOf();
          const before = await probe(point);
          const trace = [];
          // Comic: first 200% (the image), then until the page exceeds the window (for focus and pan measurement).
          let midShot = '';
          if (name === 'cbz') {
            const mid = await wheelTo(point, 200, 1);
            await settle();
            midShot = await snap(`Z1-${name}-${mid}-${lang}`);
          }
          const reached = await wheelTo(point, wantPct, 1, trace);
          await settle();
          const after = await probe(point);
          // When the page is smaller than the window (not overflowing on either axis) it is centered: the point cannot stay in place (the same as the
          // single-page mode, expected behavior). From the second step after overflow begins the point shift must be zero.
          const baseIndex = trace.findIndex(
            (t, i) => i > 0 && t.overflows && trace[i - 1].overflows,
          );
          const base = baseIndex >= 0 ? trace[baseIndex] : before;
          const px = (t, key, size) => (((t[key] ?? 0) - (base[key] ?? 0)) * t[size]).toFixed(1);
          const drift = trace
            .map(
              (t, i) =>
                `${i === baseIndex ? '*' : ''}${px(t, 'fx', 'width')}/${px(t, 'fy', 'height')}@${t.width.toFixed(0)}${t.overflows ? '' : 'o'}`,
            )
            .join(' ');
          const measurable = baseIndex >= 0;
          const dyn = measurable ? Math.abs((after.fy ?? 0) - (base.fy ?? 0)) * after.height : 0;
          const dxn = measurable ? Math.abs((after.fx ?? 0) - (base.fx ?? 0)) * after.width : 0;
          if (!measurable)
            throw new Error(
              `sayfa pencereyi hiç aşmadı, odak ölçülemedi (genişlikler ${trace.map((t) => t.width.toFixed(0)).join(',')})`,
            );
          const shotBig = await snap(`Z1-${name}-${reached}-${lang}`);
          // Horizontal pan: if the page is wider than the window it scrolls horizontally with the wheel (Shift).
          let pan = 'taşmıyor';
          if (after.scrollWidth > after.clientWidth + 1) {
            await P().keyboard.down('Shift');
            await P().mouse.wheel(0, 240);
            await P().keyboard.up('Shift');
            await sleep(400);
            const moved = await probe(point);
            pan = `${after.scrollLeft.toFixed(0)}->${moved.scrollLeft.toFixed(0)}`;
            if (!(moved.scrollLeft > after.scrollLeft))
              throw new Error(`yatay pan çalışmadı: ${pan}`);
          }
          if (dyn > 3 || dxn > 3)
            throw new Error(
              `odak kaydı ${dyn.toFixed(1)}/${dxn.toFixed(1)} px (sayfa ${before.page}->${after.page}); adım adım dx/dy@genişlik: ${drift}`,
            );
          if (after.sharp !== null && after.sharp < after.dpr * 0.9)
            throw new Error(`bulanık: tuval/CSS ${after.sharp.toFixed(2)} < dpr ${after.dpr}`);
          let small = '';
          if (wantSmall) {
            const low = await wheelTo(point, 50, -1);
            await settle();
            const tiny = await probe(point);
            const gapL = tiny.left - tiny.hostLeft;
            const gapR = tiny.hostRight - tiny.right;
            const shotSmall = await snap(`Z1-${name}-${low}-${lang}`);
            if (Math.abs(gapL - gapR) > 24)
              throw new Error(
                `%${low}'de sayfa ortada değil: sol ${gapL.toFixed(0)} sağ ${gapR.toFixed(0)}`,
              );
            small = ` | %${low}: sayfa ortada (sol ${gapL.toFixed(0)}/sağ ${gapR.toFixed(0)}) ${shotSmall}`;
          }
          return `${name} ${lang}: %${startPct}->%${reached} odak kayması dy=${dyn.toFixed(1)} dx=${dxn.toFixed(1)} px, keskinlik ${after.sharp === null ? '-' : after.sharp.toFixed(2)}x (dpr ${after.dpr}), pan ${pan} genişlikler=${trace.map((t) => t.width.toFixed(0)).join(',')} ana=${after.clientWidth}x${after.scrollWidth} ${midShot} ${shotBig}${small}`;
        };
        const round = async (lang) => {
          const pdf = await doc(addIds.pdf10, 'pdf', lang, 250, true, 'continuous');
          const single = await doc(addIds.pdf10, 'pdf-tek', lang, 250, true, 'single');
          const cbz = await doc(addIds.cbz, 'cbz', lang, 600, false, 'continuous');
          return `${pdf}; ${single}; ${cbz}`;
        };
        const viewModeBefore = await P().evaluate(() => localStorage.getItem('bs.viewMode'));
        const night = await round('tr');
        // 300% on the 500-page PDF: scroll frame time (requestAnimationFrame differences).
        await toLibrary();
        await openZ1(addIds.pdf, 'pdf500');
        const vp500 = await P().evaluate(() => ({ w: innerWidth, h: innerHeight }));
        const pt500 = { x: Math.round(vp500.w * 0.55), y: Math.round(vp500.h * 0.45) };
        await setMode('continuous');
        const pct500 = await wheelTo(pt500, 300, 1);
        await sleep(1200);
        await P().evaluate(() => {
          window.__bsFrames = [];
          let last = performance.now();
          const tick = (now) => {
            window.__bsFrames.push(now - last);
            last = now;
            if (window.__bsFramesOn) requestAnimationFrame(tick);
          };
          window.__bsFramesOn = true;
          requestAnimationFrame(tick);
        });
        for (let i = 0; i < 60; i += 1) {
          await P().mouse.wheel(0, 160);
          await sleep(25);
        }
        await sleep(300);
        const frames = await P().evaluate(() => {
          window.__bsFramesOn = false;
          return window.__bsFrames.slice(1);
        });
        const sorted = [...frames].sort((a, b) => a - b);
        const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
        const slow = frames.filter((f) => f > 33.4).length;
        const perf = `500 sayfa %${pct500}: ${frames.length} kare, p50 ${at(0.5).toFixed(1)} p95 ${at(0.95).toFixed(1)} p99 ${at(0.99).toFixed(1)} max ${Math.max(...frames).toFixed(1)} ms, >33 ms: ${slow}`;
        await toLibrary();
        await P().evaluate(() => {
          localStorage.setItem('bs.theme', 'smithy-day');
          localStorage.setItem('bs.lang', 'en');
        });
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        const day = await round('en');
        await toLibrary();
        await P().evaluate((mode) => {
          localStorage.setItem('bs.theme', 'smithy-night');
          localStorage.setItem('bs.lang', 'tr');
          if (mode === null) localStorage.removeItem('bs.viewMode');
          else localStorage.setItem('bs.viewMode', mode);
        }, viewModeBefore);
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        return `${night} | ${perf} | ${day}`;
      },
    );

    await step('S1b', 'arama sonuç listesi (EPUB3; Demirhane gece + TR)', async () => {
      await toLibrary();
      await openBook(addIds.epub3, 'epub3 (gece/TR)');
      return searchListCheck('S1b-dn-tr');
    });

    // ---------------------------------------------------------------- Workshop
    // Real exe: the main-menu screen "Workshop", the plaque of the day, the seal, the Workshop life switch. The ids are W* (they do not collide with other runs).
    const setSetting = (key, valueJson) =>
      P().evaluate(
        ([k, v]) => window.__TAURI_INTERNALS__.invoke('setting_set', { key: k, valueJson: v }),
        [key, valueJson],
      );
    const setLook = async (theme, lang) => {
      await toLibrary();
      await P().evaluate(
        ([th, ln]) => {
          localStorage.setItem('bs.theme', th);
          localStorage.setItem('bs.lang', ln);
        },
        [theme, lang],
      );
      await refreshLibrary(P());
      await waitLibraryReady(P(), 30_000);
      await sleep(500);
    };
    // Scene size and surfaces (read only): measured from the DOM, the claims are in the steps.
    const workshopProbe = () =>
      P().evaluate(() => {
        const box = (sel) => {
          const node = document.querySelector(sel);
          if (node === null) return null;
          const b = node.getBoundingClientRect();
          return { x: b.x, y: b.y, w: b.width, h: b.height };
        };
        const ws = document.querySelector('.bs-ws');
        const unit =
          ws === null ? 0 : parseFloat(getComputedStyle(ws).getPropertyValue('--bs-ws-u'));
        return {
          dpr: window.devicePixelRatio,
          vw: window.innerWidth,
          vh: window.innerHeight,
          scene: box('.bs-ws .bs-lib-scene'),
          unitDevice: unit * window.devicePixelRatio,
          board: box('.bs-wk-board'),
          hello: document.querySelector('.bs-wk-greet')?.textContent ?? null,
          // There is no title and no item shelf; this counter must stay 0.
          retired: document.querySelectorAll('.bs-wk-rank, .bs-wk-prop, .bs-wk-props, .bs-wk-shelf')
            .length,
          forged: document.querySelectorAll('.bs-wk-book').length,
          stamps: document.querySelectorAll('.bs-bk-stamp').length,
          plaque: document.querySelector('.bs-wk-today-t')?.textContent ?? null,
          snow: document.querySelector('.bs-ws-snow') !== null,
          soundBar: document.querySelector('[data-bs-ambient-bar]') !== null,
          mode: document.querySelector('.bs-wk-layout')?.getAttribute('data-mode') ?? null,
          pixelScene: document.querySelector('[data-bs-scene]') !== null,
        };
      });
    const assertScene = (m, label) => {
      if (m.scene === null) throw new Error(`${label}: sahne yok`);
      if (!(m.scene.w >= 300))
        throw new Error(`${label}: sahne çok dar (${Math.round(m.scene.w)})`);
      if (m.scene.x < 0 || m.scene.x + m.scene.w > m.vw + 0.5)
        throw new Error(
          `${label}: sahne yatay kırpılıyor (x=${m.scene.x} w=${m.scene.w} vw=${m.vw})`,
        );
      if (Math.abs(m.unitDevice - Math.round(m.unitDevice)) > 1e-6 || m.unitDevice < 1)
        throw new Error(`${label}: sahne ölçeği tam sayı cihaz pikseli değil (${m.unitDevice})`);
      if (!m.snow) throw new Error(`${label}: kar canvas'ı yok`);
    };

    let stampCount = 0;
    await step(
      'W1',
      'Atölye öncesi: bir kitap bitirilir (ilerleme 1), kütüphanede mühür + günün plaketi',
      async () => {
        const bookId = addIds.pdf10;
        const detail = await P().evaluate(
          (id) => window.__TAURI_INTERNALS__.invoke('book_get', { id }),
          bookId,
        );
        await P().evaluate(
          ([id, hash]) =>
            window.__TAURI_INTERNALS__.invoke('progress_save', {
              bookId: id,
              locatorJson: '{"v":1,"type":"pdf","page":10}',
              anchoredHash: hash,
              percent: 1,
              pageLabel: null,
            }),
          [bookId, detail.quick_hash],
        );
        await toLibrary();
        // Band policy: in the narrow/medium layout the "Continue reading" strip is in front of the plaque; the plaque
        // is visible only in the wide layout (the Continue card in the right column). So it is tested in a wide window.
        const before = resizeMainWindow(2200, 1100);
        await sleep(1400);
        try {
          await refreshLibrary(P());
          await waitLibraryReady(P());
          await sleep(800);
          const m = await workshopProbe();
          if (m.plaque === null)
            throw new Error('günün plaketi yok (günün ilk açılışı, geniş pencere)');
          // Earlier steps may have read other corpus books to the end too: at least 1 seal, and on the finished book's card.
          const onFinished = await P().locator(`.bs-bk[data-id="${bookId}"] .bs-bk-stamp`).count();
          if (m.stamps < 1 || onFinished !== 1)
            throw new Error(`mühür sayısı ${m.stamps}, bitirilen kitapta ${onFinished}`);
          stampCount = m.stamps;
          return `${await snap('W1-library-plaque-seal-night-tr')} plaket="${m.plaque}" mühür=${m.stamps}`;
        } finally {
          restoreMainWindow(before.split('|')[0]);
          await sleep(900);
        }
      },
    );

    await step(
      'W2',
      'Atölye ekranı: Demirhane gece + TR (kenar çubuğu girişi, tam pencere sahne, günün ilk açılışı: hoş geldin)',
      async () => {
        await goNav('workshop', 'workshop');
        await sleep(900);
        const m = await workshopProbe();
        assertScene(m, 'W2');
        if (!m.pixelScene) throw new Error('pixel sahne çizilmedi');
        if (m.hello === null || !/Atölyene hoş geldin/.test(m.hello))
          throw new Error(`günün ilk açılışında hoş geldin beklenirdi: ${m.hello}`);
        // The "Usta" form of address was removed; the greeting must be one of the wk.greet.* values.
        if (/Usta/.test(m.hello))
          throw new Error(`TR hitap "Usta" kaldırıldı (ADR-058): ${m.hello}`);
        if (
          !/^(?:Atölyene hoş geldin|Günaydın|İyi günler|İyi akşamlar|Sakin bir gece)\.$/.test(
            m.hello,
          )
        )
          throw new Error(`TR selam wk.greet.* değerlerinden biri olmalı: ${m.hello}`);
        if (m.retired !== 0) throw new Error(`kalkan unvan/eşya yüzeyi çizildi (${m.retired})`);
        return `${await snap('W2-workshop-night-tr')} sahne=${Math.round(m.scene.w)}x${Math.round(m.scene.h)} k=${m.unitDevice} mod=${m.mode} vw=${m.vw}x${m.vh}@${m.dpr} selam="${m.hello}"`;
      },
    );

    await step(
      'W3',
      'ikinci ziyaret: selam saate göre, kütüphanede plaket yok (Atölye günü tüketti)',
      async () => {
        await toLibrary();
        await sleep(700);
        if ((await P().locator('.bs-wk-today').count()) !== 0)
          throw new Error('Atölye ziyaretinden sonra plaket hâlâ çıkıyor');
        await goNav('workshop', 'workshop');
        await sleep(800);
        const m = await workshopProbe();
        if (m.hello !== null && /hoş geldin/.test(m.hello))
          throw new Error(`ikinci ziyarette hâlâ hoş geldin: ${m.hello}`);
        return `selam="${m.hello}"`;
      },
    );

    await step(
      'W4',
      'yeni gün simülasyonu: plaket çıkar, [kapat] günü tüketir ve yeniden yüklemede geri gelmez',
      async () => {
        await toLibrary();
        // The plaque is visible only in the wide layout (band policy, see the Workshop steps).
        const before = resizeMainWindow(2200, 1100);
        await sleep(1400);
        try {
          await P().evaluate(() =>
            window.__TAURI_INTERNALS__.invoke('setting_delete', { key: 'workshop.greeted_on' }),
          );
          await refreshLibrary(P());
          await waitLibraryReady(P(), 30_000);
          await sleep(900);
          const shown = await workshopProbe();
          if (shown.plaque === null) throw new Error('yeni günde plaket çıkmadı');
          await wakePointer(P());
          await P().locator('.bs-wk-today-x').first().click({ timeout: 8000 });
          await sleep(600);
          if ((await P().locator('.bs-wk-today').count()) !== 0)
            throw new Error('plaket kapanmadı');
          await refreshLibrary(P());
          await waitLibraryReady(P(), 30_000);
          await sleep(900);
          if ((await P().locator('.bs-wk-today').count()) !== 0)
            throw new Error('yeniden yüklemede plaket geri geldi (kapatma kalıcı değil)');
          return 'çıktı, kapatıldı, geri gelmedi';
        } finally {
          restoreMainWindow(before.split('|')[0]);
          await sleep(900);
        }
      },
    );

    await step('W5', 'Atölye ekranı: Demirhane gündüz + EN', async () => {
      await setLook('smithy-day', 'en');
      await goNav('workshop', 'workshop');
      await sleep(900);
      const m = await workshopProbe();
      assertScene(m, 'W5');
      return `${await snap('W5-workshop-day-en')} sahne=${Math.round(m.scene.w)}x${Math.round(m.scene.h)} k=${m.unitDevice} mod=${m.mode} selam="${m.hello}"`;
    });

    await step(
      'W6',
      'Atölye ekranı: Sade açık + EN (pixel sahne yok; aynı içerik, ses kullanılabilir)',
      async () => {
        await setLook('minimal-light', 'en');
        await goNav('workshop', 'workshop');
        await sleep(900);
        const m = await workshopProbe();
        if (m.pixelScene || m.snow) throw new Error('Sade temada pixel sahne çizildi');
        if (m.hello === null) throw new Error('Sade sayfada selam yok');
        if (!m.soundBar) throw new Error('Sade temada ses denetimi yok');
        return `${await snap('W6-workshop-sade-en')} selam="${m.hello}" dövüldü=${m.forged}`;
      },
    );

    await step(
      'W7',
      'dar pencere (900x700): sahne yatay kırpılmadan küçük tam kat ölçekle görünür',
      async () => {
        await setLook('smithy-night', 'en');
        await goNav('workshop', 'workshop');
        const before = resizeMainWindow(900, 700);
        try {
          await sleep(1200);
          const m = await workshopProbe();
          assertScene(m, 'W7');
          return `${await snap('W7-workshop-narrow-night-en')} sahne=${Math.round(m.scene.w)}x${Math.round(m.scene.h)} k=${m.unitDevice} mod=${m.mode} vw=${m.vw}x${m.vh}@${m.dpr}`;
        } finally {
          restoreMainWindow(before.split('|')[0]);
          await sleep(800);
        }
      },
    );

    await step(
      'W8',
      'Atölye hayatı kapalı: Atölye yalnız sahne + ses; selam, alıntı, Dövüldü rafı, mühür, plaket yok',
      async () => {
        await toLibrary();
        await setSetting('workshop.enabled', 'false');
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        await sleep(700);
        const lib = await workshopProbe();
        if (lib.stamps !== 0 || lib.plaque !== null)
          throw new Error(`kütüphanede oyunlaştırma yüzeyi var (mühür=${lib.stamps})`);
        await goNav('workshop', 'workshop');
        await sleep(900);
        const m = await workshopProbe();
        assertScene(m, 'W8');
        if (m.board !== null || m.hello !== null || m.retired !== 0 || m.forged !== 0)
          throw new Error('kapalıyken tabela çizildi');
        return `${await snap('W8-workshop-life-off-night-en')} yalnız sahne + ses (sahne=${Math.round(m.scene.w)}x${Math.round(m.scene.h)})`;
      },
    );

    await step(
      'W9',
      'Atölye hayatı yeniden açılır: hiçbir şey kaybolmadı (Dövüldü rafı ve mühür geri)',
      async () => {
        await toLibrary();
        await setSetting('workshop.enabled', 'true');
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        await sleep(600);
        const lib = await workshopProbe();
        if (lib.stamps !== stampCount)
          throw new Error(`mühür sayısı ${lib.stamps} (kapatmadan önce ${stampCount})`);
        await goNav('workshop', 'workshop');
        await sleep(900);
        const m = await workshopProbe();
        if (m.forged < 1) throw new Error('Dövüldü rafı geri gelmedi');
        if (m.retired !== 0) throw new Error(`kalkan unvan/eşya yüzeyi çizildi (${m.retired})`);
        return `${await snap('W9-workshop-life-on-night-en')} dövüldü=${m.forged} mühür=${lib.stamps}`;
      },
    );

    // ---- Lamps pack: shelf lanterns + warm light + sidebar lantern, night and day, compact and wide ----
    const lampProbe = () =>
      P().evaluate(() => {
        const root = document.documentElement;
        const seen = (el) => {
          if (el === null) return null;
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
        };
        const side = document.querySelector('.bs-side');
        const decor = document.querySelector('.bs-decor');
        return {
          theme: root.dataset.theme,
          layout: root.dataset.layout,
          height: root.dataset.height,
          vw: innerWidth,
          vh: innerHeight,
          dpr: devicePixelRatio,
          lampL: seen(document.querySelector('.bs-lib-lamp.l')),
          lampR: seen(document.querySelector('.bs-lib-lamp.r')),
          glowL: seen(document.querySelector('.bs-lib-glow.l')),
          glowR: seen(document.querySelector('.bs-lib-glow.r')),
          decor: side?.dataset.decor ?? null,
          decorShown: seen(decor),
        };
      });
    const lampStep = async (id, theme, size, file) => {
      await toLibrary();
      await coverLook(theme, 'en', 'shelf');
      let before = null;
      try {
        if (size !== null) {
          before = resizeMainWindow(size[0], size[1]);
          await sleep(1400);
        }
        const m = await lampProbe();
        if (m.lampL !== true || m.lampR !== true)
          throw new Error(`raf fenerleri görünmüyor (${id}): ${JSON.stringify(m)}`);
        if (m.glowL !== true || m.glowR !== true)
          throw new Error(`fener ışığı görünmüyor (${id}): ${JSON.stringify(m)}`);
        // Ambient sound only in Room > Workshop and the reader "..." menu; there is no sound bar under the library scene.
        const soundBars = await P().evaluate(
          () => document.querySelectorAll('[data-bs-ambient-bar]').length,
        );
        if (soundBars !== 0)
          throw new Error(`kütüphanede ses çubuğu çizildi (${id}): ${soundBars}`);
        return `${await snap(file)} layout=${m.layout}/${m.height} ${m.vw}x${m.vh}@${m.dpr} raf-fener=2 ışık=2 kenar-çubuğu=${m.decor}/${m.decorShown} ses-çubuğu=0`;
      } finally {
        if (before !== null) {
          restoreMainWindow(before.split('|')[0]);
          await sleep(900);
        }
      }
    };
    await step('L1', 'raf fenerleri + ışık: Demirhane gece, varsayılan pencere (compact)', () =>
      lampStep('L1', 'smithy-night', null, 'L1-lamps-night-compact'),
    );
    await step('L2', 'raf fenerleri + ışık: Demirhane gündüz, varsayılan pencere (compact)', () =>
      lampStep('L2', 'smithy-day', null, 'L2-lamps-day-compact'),
    );
    await step('L3', 'raf fenerleri + ışık + kenar çubuğu feneri: gece, geniş pencere', () =>
      lampStep('L3', 'smithy-night', [2200, 1100], 'L3-lamps-night-wide'),
    );
    await step('L4', 'raf fenerleri + ışık + kenar çubuğu feneri: gündüz, geniş pencere', () =>
      lampStep('L4', 'smithy-day', [2200, 1100], 'L4-lamps-day-wide'),
    );

    // ---- Notes / Bookmarks / Collections / List language (Smithy day+night EN/TR, Minimal light) ----
    await step(
      'P0',
      'koleksiyon kur: uzun adlı raf + iki kitap (IPC shelf_create / shelf_add_book)',
      async () => {
        const made = await P().evaluate(async (ids) => {
          const call = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
          const shelf = await call('shelf_create', { name: 'Denizler ve yolculuklar' });
          for (const bookId of ids) await call('shelf_add_book', { shelfId: shelf.id, bookId });
          return shelf.id;
        }, [addIds.epub3, addIds.txt].filter(Boolean));
        return `raf=${made}`;
      },
    );
    const looks = [
      ['night', 'smithy-night', 'en'],
      ['night', 'smithy-night', 'tr'],
      ['day', 'smithy-day', 'en'],
      ['day', 'smithy-day', 'tr'],
      ['minl', 'minimal-light', 'en'],
    ];
    const surfaceHead = () =>
      P().evaluate(() => {
        const head = document.querySelector('.bs-pagehead');
        const title = head?.querySelector('.bs-pagehead-title');
        const r = head?.getBoundingClientRect();
        const ts = title === null || title === undefined ? null : getComputedStyle(title);
        return {
          head: r === undefined ? null : `${Math.round(r.width)}x${Math.round(r.height)}`,
          title: title?.textContent ?? null,
          titleFont: ts?.fontFamily.slice(0, 24) ?? null,
        };
      });
    for (const [key, theme, lang] of looks) {
      await step(
        `P-${key}-${lang}`,
        `Notlar, Yer imleri, Koleksiyonlar ve Liste: ${theme} + ${lang}`,
        async () => {
          await setLook(theme, lang);
          const files = [];
          await goNav('notes', 'notes');
          await sleep(500);
          const nh = await surfaceHead();
          if (nh.title === null) throw new Error('Notlar: sayfa başlığı levhası yok');
          files.push(await snap(`P1-notes-${key}-${lang}`));
          await goNav('bookmarks', 'bookmarks');
          await sleep(500);
          const bh = await surfaceHead();
          if (bh.title === null) throw new Error('Yer imleri: sayfa başlığı levhası yok');
          files.push(await snap(`P2-bookmarks-${key}-${lang}`));
          await toLibrary();
          await pickShelf('Denizler ve yolculuklar');
          files.push(await snap(`P3-shelf-${key}-${lang}`));
          await clearShelf();
          await P().evaluate(() => {
            const u = new URL(location.href);
            u.searchParams.set('mode', 'list');
            history.replaceState(null, '', u.toString());
          });
          await refreshLibrary(P());
          await waitLibraryReady(P(), 30_000);
          await sleep(500);
          files.push(await snap(`P4-list-${key}-${lang}`));
          await P().evaluate(() => {
            const u = new URL(location.href);
            u.searchParams.set('mode', 'shelf');
            history.replaceState(null, '', u.toString());
          });
          return `${files.length} görüntü; başlık notlar="${nh.title}" ${nh.head} yer imleri="${bh.title}" ${bh.head} yazı=${nh.titleFont}`;
        },
      );
    }
    await step('P5', 'Raf şeridi dar pencere (900x700): ad sarar, düğmeler etiketli', async () => {
      await setLook('smithy-night', 'en');
      await pickShelf('Denizler ve yolculuklar');
      const before = resizeMainWindow(900, 700);
      try {
        await sleep(1400);
        const probe = await P().evaluate(() => {
          const name = document.querySelector('.bs-lib-strip-name');
          const add = Array.from(document.querySelectorAll('.bs-lib-strip-a .bs-btn')).map((b) => ({
            text: (b.textContent ?? '').trim(),
            w: Math.round(b.getBoundingClientRect().width),
          }));
          return {
            clipped: name === null ? null : name.scrollWidth > name.clientWidth + 1,
            name: name?.textContent ?? null,
            buttons: add,
            vw: innerWidth,
          };
        });
        if (probe.clipped === true)
          throw new Error(`koleksiyon adı yatay kırpılıyor: ${JSON.stringify(probe)}`);
        if (probe.buttons.some((b) => b.text === ''))
          throw new Error(`etiketsiz düğme: ${JSON.stringify(probe)}`);
        return `${await snap('P5-shelf-narrow-night-en')} ${JSON.stringify(probe)}`;
      } finally {
        restoreMainWindow(before.split('|')[0]);
        await sleep(800);
        await clearShelf();
      }
    });
    await step(
      'P6',
      'Boş raf: "Bu raf boş" davet kartı + şeritte Kitap ekle (gece EN)',
      async () => {
        await setLook('smithy-night', 'en');
        await P().evaluate(async () => {
          await window.__TAURI_INTERNALS__.invoke('shelf_create', { name: 'Boş raf' });
        });
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        await pickShelf('Boş raf');
        const heading = await P().evaluate(
          () => document.querySelector('.bs-lib-invite h2')?.textContent ?? null,
        );
        if (heading !== 'This shelf is empty') throw new Error(`boş raf başlığı: ${heading}`);
        const file = await snap('P6-shelf-empty-night-en');
        await clearShelf();
        return file;
      },
    );

    // ---- Collections in the library: Shelves picker + shelf strip; side menu 4 items; the old address redirects ----
    await step(
      'CO1',
      'raflar kütüphanede: seçici menüsü + raf şeridi (DN TR, DG EN), yan menü 4 öğe, ?view=collections yönlenir',
      async () => {
        const files = [];
        const navProbe = () =>
          P().evaluate(() => ({
            items: Array.from(document.querySelectorAll('.bs-navlist [data-nav]')).map((a) =>
              a.getAttribute('data-nav'),
            ),
            footer: document.querySelectorAll('.bs-side .bs-pers').length,
          }));
        await setLook('smithy-night', 'tr');
        await openShelvesMenu();
        files.push(await snap('CO1a-shelves-menu-night-tr'));
        await P().keyboard.press('Escape');
        await pickShelf('Denizler ve yolculuklar');
        const strip = await P().evaluate(() => ({
          name: document.querySelector('.bs-lib-strip-name')?.textContent ?? null,
          cards: document.querySelectorAll('.bs-bk[data-id]').length,
          actions: Array.from(document.querySelectorAll('.bs-lib-strip-a .bs-btn')).map((b) =>
            (b.textContent ?? '').trim(),
          ),
        }));
        if (
          strip.name !== 'Denizler ve yolculuklar' ||
          strip.cards < 1 ||
          strip.actions.length !== 3
        )
          throw new Error(`raf şeridi beklenmedik: ${JSON.stringify(strip)}`);
        files.push(await snap('CO1b-shelf-night-tr'));
        const nav = await navProbe();
        if (nav.items.includes('collections') || nav.footer !== 1)
          throw new Error(`yan menü: ${JSON.stringify(nav)}`);
        files.push(await snap('CO1c-sidebar-night-tr'));
        await clearShelf();
        await setLook('smithy-day', 'tr');
        files.push(await snap('CO1d-sidebar-day-tr'));
        await setLook('minimal-light', 'en');
        files.push(await snap('CO1e-sidebar-minimal-light-en'));
        // Old address: redirects to the first shelf in the library.
        await P().evaluate(() => {
          window.location.assign(`${window.location.pathname}?view=collections`);
        });
        await P()
          .locator('[data-bs-shelf-strip]')
          .first()
          .waitFor({ state: 'attached', timeout: 15_000 });
        const redirected = await P().evaluate(() => ({
          view: new URLSearchParams(location.search).get('view'),
          collection: new URLSearchParams(location.search).get('collection'),
        }));
        if (
          redirected.view !== 'library' ||
          !redirected.collection ||
          redirected.collection === 'first'
        )
          throw new Error(`eski adres yönlenmedi: ${JSON.stringify(redirected)}`);
        await clearShelf();
        return `${files.join(' ')} menü=${nav.items.join(',')} şerit=${strip.name}(${strip.cards})`;
      },
    );

    // ---- Notebook pages: a derived book page + Similar marks strip + journal (Apprentice off) ----
    // Seed: through IPC annotation_create, highlights in two books that share Turkish words (light/shadow/window) and an unrelated
    // highlight. Smithy night + TR and Smithy day + EN. Verification: two book pages, book order, a strip of 1-3 rows,
    // no strip on the unrelated mark, no pressure wording in the journal, console/network clean (end-of-step report).
    await step(
      'NB1',
      'Defter sayfaları: kitap sayfası + benzer işaretler + günlük (Demirhane gece TR, gündüz EN)',
      async () => {
        const bookA = addIds.pdf10;
        const bookB = addIds.pdf;
        if (!bookA || !bookB) throw new Error('NB1: iki PDF kitabı gerekli');
        const marks = await P().evaluate(
          async ([a, b]) => {
            const call = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
            const loc = (page, quote) =>
              JSON.stringify({
                v: 1,
                type: 'pdf',
                page,
                page_label: String(page),
                page_size: { w: 612, h: 792 },
                rotation: 0,
                segments: [{ page, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }] }],
                quote,
                prefix: '',
                suffix: '',
              });
            const make = async (book, page, quote, note) => {
              const row = await call('annotation_create', {
                input: {
                  book_id: book,
                  kind: 'highlight',
                  color: 'yellow',
                  quote,
                  note,
                  locator_json: loc(page, quote),
                  anchored_hash: 'nb1',
                },
              });
              return row.id;
            };
            const first = await make(
              a,
              4,
              'Işık gölge oyununu pencerenin kenarında sabaha kadar sürdürdü.',
              null,
            );
            await make(
              a,
              2,
              'Kitabın ikinci sayfasında başka bir konu anlatılıyordu.',
              'Sonra dön.',
            );
            await make(
              b,
              9,
              'IŞIK ve GÖLGE pencere kenarında dans etti; lamba söndü.',
              'Gece okuması.',
            );
            await make(b, 30, 'Dişli çarklar saatin içinde yavaşça döndü.', null);
            return { first };
          },
          [bookA, bookB],
        );
        const files = [];
        for (const [theme, lang] of [
          ['smithy-night', 'tr'],
          ['smithy-day', 'en'],
        ]) {
          await setLook(theme, lang);
          await goNav('notebook', 'notebook');
          await sleep(900);
          const tOpen = Date.now();
          await P().locator(`[data-book="${bookA}"]`).first().click({ timeout: 8000 });
          await P().waitForSelector('.bs-nbd-mark-btn', { timeout: 8000 });
          const openMs = Date.now() - tOpen;
          const ipcMs = await P().evaluate(async (id) => {
            const runs = [];
            for (let i = 0; i < 5; i += 1) {
              const t = performance.now();
              await window.__TAURI_INTERNALS__.invoke('notebook_book_page', { bookId: id });
              runs.push(performance.now() - t);
            }
            return runs.sort((x, y) => x - y)[2];
          }, bookA);
          report.timings = {
            ...(report.timings ?? {}),
            notebookBookPage: {
              ...(report.timings?.notebookBookPage ?? {}),
              [`${theme}-${lang}`]: { uiOpenMs: openMs, ipcMedianMs: Math.round(ipcMs * 10) / 10 },
            },
          };
          await sleep(500);
          const pick = P().locator('.bs-nbd-mark-btn', { hasText: 'pencerenin kenarında' }).first();
          await pick.click({ timeout: 8000 });
          await P().waitForSelector('[data-bs-echo]', { timeout: 8000 });
          const probe = await P().evaluate(() => ({
            pages: document.querySelectorAll('[data-book]').length,
            groups: Array.from(document.querySelectorAll('.bs-nbd-gh')).map((n) => n.textContent),
            echoes: document.querySelectorAll('[data-bs-echo-row]').length,
            echoTitle: document.querySelector('.bs-echo-h')?.textContent ?? null,
          }));
          if (probe.pages < 2)
            throw new Error(`kitap sayfası sayısı ${probe.pages} (>= 2 beklenir)`);
          if (probe.echoes < 1 || probe.echoes > 3) {
            throw new Error(`benzer işaret sayısı ${probe.echoes} (1-3 beklenir)`);
          }
          const sorted = probe.groups.every((text, index, all) => {
            const num = (value) => Number((value ?? '').replace(/\D+/g, ''));
            return index === 0 || num(all[index - 1]) <= num(text);
          });
          if (!sorted)
            throw new Error(`gruplar kitap sırasında değil: ${probe.groups.join(' | ')}`);
          // The Similar marks strip may be below the scroll area: make it visible in the evidence frame.
          await P()
            .locator('[data-bs-echo]')
            .first()
            .scrollIntoViewIfNeeded({ timeout: 3000 })
            .catch(() => undefined);
          await sleep(300);
          files.push(await snap(`NB1-book-page-${theme}-${lang}`));
          // No strip is drawn under the unrelated mark.
          await P()
            .locator('.bs-nbd-mark-btn', { hasText: 'başka bir konu' })
            .first()
            .click({ timeout: 8000 });
          await sleep(700);
          const none = await P().evaluate(() => document.querySelectorAll('[data-bs-echo]').length);
          if (none !== 0) throw new Error('ilgisiz işaretin altında benzer işaret şeridi çizildi');
          await P().locator('[data-section="journal"]').first().click({ timeout: 8000 });
          await sleep(900);
          const journal = await P().evaluate(() => ({
            text: document.body.innerText,
            days: document.querySelectorAll('.bs-nbj-day').length,
          }));
          if (journal.days < 1) throw new Error('günlükte gün yok (işaretler bugün konuldu)');
          if (/goal|streak|percent|hedef|seri\b|yüzde|%/i.test(journal.text.replace(/%\d+/g, ''))) {
            throw new Error('günlükte hedef/seri/yüzde ifadesi var');
          }
          files.push(await snap(`NB1-journal-${theme}-${lang}`));
          // The same Similar marks strip under the focused card in the Notes screen.
          await goNav('notes', 'notes');
          await sleep(900);
          const card = P().locator('.bs-nt-card', { hasText: 'pencerenin kenarında' }).first();
          await card.focus({ timeout: 8000 });
          await P().waitForSelector('.bs-nt-card [data-bs-echo]', { timeout: 8000 });
          await P()
            .locator('.bs-nt-card [data-bs-echo]')
            .first()
            .scrollIntoViewIfNeeded({ timeout: 3000 })
            .catch(() => undefined);
          await sleep(300);
          files.push(await snap(`NB1-notes-echo-${theme}-${lang}`));
        }
        return `${files.join(', ')} (ilk işaret ${marks.first})`;
      },
    );

    // ---- Missing-file tag: when the added book's file is deleted the card says "File not found" ----
    await step(
      'M1',
      'kayıp dosya künyesi: raf (gece TR) ve ızgara (gündüz EN); uyarı rozeti, künye taşmaz',
      async () => {
        const dir = path.join(WORK, 'lost');
        fs.mkdirSync(dir, { recursive: true });
        const lost = path.join(dir, 'kayip-kitap-uzun-bir-baslik-icin-sinama.txt');
        fs.writeFileSync(
          lost,
          'Kayıp dosya sınaması.\n\nBu dosya eklendikten sonra silinir.\n',
          'utf8',
        );
        await toLibrary();
        const before = new Set((await libraryCards(P())).map((c) => c.id));
        const grant = await ipcInvoke(P(), 'test_register_book', { path: lost });
        await ipcInvoke(P(), 'open_picked_path', { grant });
        await refreshLibrary(P());
        await waitLibraryReady(P());
        const fresh = (await libraryCards(P())).find((c) => !before.has(c.id));
        if (!fresh) throw new Error('kayıp dosya sınaması kitabı eklenemedi');
        fs.rmSync(lost, { force: true });
        await coverLook('smithy-night', 'tr', 'shelf');
        const card = `.bs-bk[data-id="${fresh.id}"]`;
        const flagged = await P().locator(`${card}[data-missing]`).count();
        if (flagged !== 1) throw new Error('kayıp dosya kartı (data-missing) işaretlenmedi');
        const measure = () =>
          P().evaluate((sel) => {
            const root = document.querySelector(sel);
            const title = root?.querySelector('.bs-bk-title')?.getBoundingClientRect();
            const link = root?.querySelector('.bs-bk-relink')?.getBoundingClientRect() ?? null;
            const plate = root?.querySelector('.bs-bk-plate')?.getBoundingClientRect();
            return { title, link, plate };
          }, card);
        const shelf = await snap('M1a-lost-file-night-tr-shelf');
        await coverLook('smithy-day', 'en', 'grid');
        const grid = await measure();
        if (grid.title && grid.link && grid.link.top < grid.title.bottom - 1)
          throw new Error(`yeniden bağla başlığın üstüne biniyor: ${JSON.stringify(grid)}`);
        const gridShot = await snap('M1b-lost-file-day-en-grid');
        return `${shelf} ${gridShot}`;
      },
    );

    // Relinking. The added book's file is deleted, the SAME content is found in another folder (moved); when the folder
    // is added as a library folder the dialog in the missing tag suggests "Found: ... — Link"; it is linked on confirmation, the book
    // id stays the same. First Smithy night + TR (the suggestion), then it is linked. Corpus: synthetic, no personal files.
    await step(
      'RL1',
      'Yeniden bağlama: kayıp künyesi, aynı içerikli dosya önerisi, onayla bağla (DN TR, DG EN)',
      async () => {
        const invoke = (cmd, args) => ipcInvoke(P(), cmd, args);
        const dir = path.join(WORK, 'rl1');
        const moved = path.join(WORK, 'rl1-tasindi');
        fs.rmSync(moved, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        fs.mkdirSync(moved, { recursive: true });
        const body = `Yeniden bağlama sınaması ${Date.now()}.

${'Aynı içerik başka klasörde. '.repeat(60)}
`;
        const original = path.join(dir, 'tasinan-kitap.txt');
        fs.writeFileSync(original, body, 'utf8');
        await toLibrary();
        const before = new Set((await libraryCards(P())).map((c) => c.id));
        const grant = await invoke('test_register_book', { path: original });
        await invoke('open_picked_path', { grant });
        await refreshLibrary(P());
        await waitLibraryReady(P());
        const fresh = (await libraryCards(P())).find((c) => !before.has(c.id));
        if (!fresh) throw new Error('RL1: kitap eklenemedi');
        fs.rmSync(original, { force: true });
        fs.writeFileSync(path.join(moved, 'yeni-yerinde.txt'), body, 'utf8');

        const total = async () => (await invoke('library_books', { offset: 0, limit: 1 })).total;
        const poll = async (jobId, phases) => {
          for (let i = 0; i < 240; i += 1) {
            const status = await invoke('roots_job_status', { jobId });
            if (phases.includes(status.phase)) return status;
            await sleep(250);
          }
          throw new Error(`RL1: iş ${phases.join('/')} aşamasına gelmedi`);
        };
        const count = await total();
        const folderGrant = await invoke('test_register_folder', { path: moved });
        const started = await invoke('roots_scan_start', { grant: folderGrant, rootId: null });
        const ready = await poll(started.job_id, ['ready', 'failed']);
        if (ready.phase !== 'ready') throw new Error(`RL1: tarama düştü ${ready.error_code}`);
        if (ready.summary.new !== 0 || ready.summary.moved !== 1)
          throw new Error(`RL1: taşınmış 1 / yeni 0 beklenirdi: ${JSON.stringify(ready.summary)}`);
        await invoke('roots_scan_import', { jobId: started.job_id });
        const done = await poll(started.job_id, ['done', 'cancelled', 'failed']);
        if (done.phase !== 'done') throw new Error(`RL1: içe aktarma ${done.phase}`);
        if ((await total()) !== count) throw new Error('RL1: taşınmış dosya yeni kitap oldu');

        const shots = [];
        for (const [theme, lang, mode] of [
          ['smithy-night', 'tr', 'shelf'],
          ['smithy-day', 'en', 'grid'],
        ]) {
          await coverLook(theme, lang, mode);
          const card = `.bs-bk[data-id="${fresh.id}"]`;
          if ((await P().locator(`${card}[data-missing]`).count()) !== 1)
            throw new Error('RL1: kayıp künyesi işaretli değil');
          await P().locator(`${card} .bs-bk-relink`).first().click({ timeout: 8000 });
          await P().waitForSelector('.bs-relink-found', { timeout: 15_000 });
          await sleep(400);
          shots.push(await snap(`RL1-relink-found-${theme}-${lang}`));
          if (theme === 'smithy-day') {
            await P().locator('.bs-relink-found .bs-btn-primary').first().click({ timeout: 8000 });
            await P().waitForFunction(
              (sel) => document.querySelector(`${sel}[data-missing]`) === null,
              card,
              { timeout: 15_000 },
            );
          } else {
            await P().keyboard.press('Escape');
            await sleep(500);
          }
        }
        const after = await invoke('library_books', { offset: 0, limit: 1 });
        if (after.total !== count) throw new Error('RL1: bağlama kitap sayısını değiştirdi');
        // Later steps assume there is no registered folder: watching ends, the books stay.
        await invoke('roots_remove', { rootId: done.root_id });
        return `${shots.join(' ')}; taşınmış 1, yeni 0; bağlandı, kitap kimliği aynı (${fresh.id.slice(0, 8)})`;
      },
    );

    // The Return card. In the 500-page PDF (the 10-page PDF is finished by an earlier step, the TXT is short: a finished book does not become a card; the first sentence of the EPUB3 is a link text) advance a few screens, return to the library: the card shows the sentence you left off at and a neutral date
    // (no "days"). "Leave a note for later" (IPC) then open the book: the receipt appears and fades after about 5 s; it does not
    // swallow clicks. First Smithy night + TR, then Smithy day + EN. Notes are not added in this step; the note for later is cleaned up.
    await step(
      'RT1',
      'Dönüş kartı: kaldığın cümle + tarih, sonraya not + okuyucu fişi (DN TR, sonra DG EN)',
      async () => {
        const setLook = async (theme, lang) => {
          await P().evaluate(
            ({ theme: th, lang: lg }) => {
              localStorage.setItem('bs.theme', th);
              localStorage.setItem('bs.lang', lg);
            },
            { theme, lang },
          );
          await refreshLibrary(P());
          await waitLibraryReady(P(), 30_000);
          await sleep(500);
        };
        const cardState = () =>
          P().evaluate(() => {
            const card = document.querySelector('.bs-lib-resume');
            const text = (sel) => card?.querySelector(sel)?.textContent ?? null;
            return {
              present: card !== null,
              snippet: text('.bs-lr-snip'),
              note: text('.bs-lr-note'),
              noteKind: card?.querySelector('.bs-lr-note')?.getAttribute('data-note') ?? null,
              when: text('.bs-lr-when'),
              title: text('.bs-lr-title'),
            };
          });
        const invoke = (cmd, args) =>
          P().evaluate(({ cmd: c, args: a }) => window.__TAURI_INTERNALS__.invoke(c, a), {
            cmd,
            args,
          });

        // If, when opening from where you left off, the first position report differs from the target page, `data-bs-page` is not written; the open
        // is recognized when the page input fills.
        const reopen = async (label) => {
          await openCard(P(), addIds.pdf);
          await waitState(
            P(),
            (st) => st.bsBook === addIds.pdf && (st.bsPage !== null || st.pageInput !== null),
            25_000,
            `açılış ${label}`,
          );
          await sleep(800);
        };
        await toLibrary();
        await setLook('smithy-night', 'tr');
        await openBook(addIds.pdf, 'pdf500 (dönüş)');
        await P().mouse.move(400, 400);
        for (let i = 0; i < 3; i += 1) {
          await P().mouse.wheel(0, 900);
          await sleep(450);
        }
        await sleep(1500); // 500 ms debounce + sentence write
        await toLibrary();
        // The card context (resume_context) arrives asynchronously after the library loads: the card and the sentence are awaited.
        await P()
          .waitForSelector('.bs-lib-resume .bs-lr-snip', { timeout: 8000 })
          .catch(() => undefined);
        await sleep(300);
        const first = await cardState();
        if (!first.present) throw new Error('Dönüş kartı çizilmedi');
        if (first.snippet === null || first.snippet.length < 4)
          throw new Error(`kartta kaldığın cümle yok: ${JSON.stringify(first)}`);
        if (first.when === null) throw new Error('kartta tarih yok');
        if (/gündür|days/i.test(`${first.when} ${first.note ?? ''}`))
          throw new Error(`süre-yargı ifadesi: ${first.when}`);
        const cardTr = await snap('RT1a-return-card-night-tr');

        // A note for later (IPC; the user path, the "..." menu/Ctrl+K dialog, calls the same command) + the receipt.
        await invoke('resume_next_note_set', {
          bookId: addIds.pdf,
          text: 'Yarın bu bölümü baştan oku',
        });
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        await P()
          .waitForSelector('.bs-lib-resume .bs-lr-note[data-note="next"]', { timeout: 8000 })
          .catch(() => undefined);
        await sleep(300);
        const withNext = await cardState();
        if (withNext.noteKind !== 'next' || !withNext.note?.includes('Yarın bu bölümü')) {
          const ctx = await invoke('resume_context', { bookId: addIds.pdf });
          throw new Error(
            `sonraya not kartta yok: ${JSON.stringify(withNext)} bağlam=${JSON.stringify(ctx)}`,
          );
        }
        await reopen('pdf500 (fiş)');
        await P().waitForSelector('[data-bs-resume-slip]', { timeout: 6000 });
        const slip = await P().evaluate(() => {
          const el = document.querySelector('[data-bs-resume-slip]');
          const cs = el ? getComputedStyle(el) : null;
          return {
            role: el?.getAttribute('role') ?? null,
            text: el?.textContent ?? '',
            pointerEvents: cs?.pointerEvents ?? null,
          };
        });
        if (slip.role !== 'status' || slip.pointerEvents !== 'none')
          throw new Error(`fiş sözleşmesi bozuk: ${JSON.stringify(slip)}`);
        const slipTr = await snap('RT1b-return-slip-night-tr');
        await P().waitForFunction(() => !document.querySelector('[data-bs-resume-slip]'), null, {
          timeout: 9000,
        });

        // Smithy day + EN: the same card and receipt.
        await toLibrary();
        await setLook('smithy-day', 'en');
        const cardEn = await snap('RT1c-return-card-day-en');
        await reopen('pdf500 (fiş EN)');
        await P().waitForSelector('[data-bs-resume-slip]', { timeout: 6000 });
        const slipEn = await snap('RT1d-return-slip-day-en');
        await P().waitForFunction(() => !document.querySelector('[data-bs-resume-slip]'), null, {
          timeout: 9000,
        });

        // Cleanup: delete the note for later; the card returns to the last note / the no-note state.
        await invoke('resume_next_note_set', { bookId: addIds.pdf, text: null });
        await toLibrary();
        await setLook('smithy-night', 'tr');
        return `${cardTr} ${slipTr} ${cardEn} ${slipEn}; cümle="${first.snippet}"; tarih="${first.when}"`;
      },
    );

    // "Add folder". The real folder picker is a native dialog and cannot be
    // driven by automation: the folder is given through IPC (`roots_scan_start`); the summary window is opened from the real UI with the registered folder's
    // "Rescan" button. Corpus: NO PERSONAL FILES; the synthetic folder is produced in this step (2 new, 1 copy,
    // 1 corrupt, 1 unsupported). Smithy day + EN, then Smithy night + TR.
    await step(
      'FD1',
      'Klasör ekle: özet (yeni/kopya/bozuk), onay, Kütüphane klasörleri (DG EN, sonra DN TR)',
      async () => {
        const call = (cmd, args) => ipcInvoke(P(), cmd, args);
        // An IPC error is a plain object (`{ code, message }`): Playwright mangles an object thrown outside as "Object";
        // that is why the capture is done in the page and a JSON text is returned.
        const failure = async (cmd, args) =>
          P().evaluate(
            async ({ cmd: c, args: a }) => {
              try {
                await window.__TAURI_INTERNALS__.invoke(c, a);
                return null;
              } catch (error) {
                return typeof error === 'string' ? error : JSON.stringify(error);
              }
            },
            { cmd, args },
          );
        const poll = async (jobId, phases) => {
          for (let i = 0; i < 240; i += 1) {
            const status = await call('roots_job_status', { jobId });
            if (phases.includes(status.phase)) return status;
            await sleep(250);
          }
          throw new Error(`iş ${phases.join('/')} aşamasına gelmedi`);
        };
        const total = async () => (await call('library_books', { offset: 0, limit: 1 })).total;
        const look = async (theme, lang) => {
          await P().evaluate(
            ({ th, lg }) => {
              localStorage.setItem('bs.theme', th);
              localStorage.setItem('bs.lang', lg);
            },
            { th: theme, lg: lang },
          );
          await P().evaluate(() => {
            window.location.assign(`${window.location.pathname}?view=settings&tab=data`);
          });
          await P().waitForSelector('.bs-roots-sec', { timeout: 15_000 });
          await sleep(900);
          await P()
            .locator('.bs-roots-sec')
            .first()
            .scrollIntoViewIfNeeded({ timeout: 3000 })
            .catch(() => undefined);
          await sleep(300);
        };

        const dir = path.join(CORPUS, 'fd1-klasor');
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(path.join(dir, 'alt'), { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'yeni-metin.txt'),
          `Sentetik metin ${Date.now()}\n\nbir iki uc`,
        );
        fs.writeFileSync(path.join(dir, 'alt', 'yeni-not.md'), `# Sentetik\n\nmetin ${Date.now()}`);
        fs.copyFileSync(
          path.join(CORPUS, 'synthetic-pdf-tr-10p.pdf'),
          path.join(dir, 'kopya-pdf.pdf'),
        );
        fs.writeFileSync(path.join(dir, 'bozuk.epub'), 'epub degil');
        fs.writeFileSync(path.join(dir, 'muzik.mp3'), 'x');

        // A network path is rejected before I/O (the server name is not resolved). With `BOOKSMITH_TEST_ROOT`
        // set this path is OUTSIDE the test root, so the product may also return `test-root-required`
        // instead of the path gate code; both count as "rejected". Acceptance NEVER happens:
        // no token must be produced (refused null -> fail) and the folder list must stay empty.
        const refused = await failure('test_register_folder', {
          path: '\\\\sunucu\\paylasim\\kitaplar',
          rootId: null,
        });
        const refusedCode = refused !== null && /network-path|test-root-required/.test(refused);
        if (!refusedCode) {
          throw new Error(`ağ yolu reddedilmedi: ${refused}`);
        }
        if ((await call('roots_list')).length !== 0) {
          throw new Error('ağ yolu klasör olarak kaydedildi');
        }

        const before = await total();
        const folderGrant = await call('test_register_folder', { path: dir });
        const started = await call('roots_scan_start', { grant: folderGrant, rootId: null });
        const ready = await poll(started.job_id, ['ready', 'failed']);
        if (ready.phase !== 'ready') throw new Error(`tarama düştü: ${ready.error_code}`);
        const s = ready.summary;
        const counts = `found=${s.found} new=${s.new} dup=${s.duplicates} corrupt=${s.corrupt} unsupported=${s.unsupported}`;
        if (s.new !== 2 || s.duplicates !== 1 || s.corrupt !== 1 || s.unsupported !== 1) {
          throw new Error(`özet beklenenden farklı: ${counts}`);
        }
        if ((await total()) !== before) throw new Error('özet onaylanmadan kitap eklendi');
        if ((await call('roots_list')).length !== 0) throw new Error('klasör onaysız kaydedildi');
        await call('roots_scan_import', { jobId: started.job_id });
        const done = await poll(started.job_id, ['done', 'cancelled', 'failed']);
        if (done.phase !== 'done' || done.added !== 2) {
          throw new Error(`içe aktarma beklenenden farklı: ${done.phase} added=${done.added}`);
        }
        if ((await total()) !== before + 2) throw new Error('kitap sayısı +2 olmadı');
        const rootId = done.root_id;

        // The real UI: the Library folders list + the summary window with "Rescan".
        fs.writeFileSync(
          path.join(dir, 'ikinci-yeni.txt'),
          `Ikinci sentetik ${Date.now()}\n\nuc dort bes`,
        );
        await look('smithy-day', 'en');
        const listDay = await snap('FD1a-folders-list-day-en');
        await P().locator('.bs-roots-item .bs-roots-act .bs-btn').first().click({ timeout: 8000 });
        await P().waitForSelector('.bs-roots-dlg .bs-roots-sum', { timeout: 20_000 });
        await sleep(400);
        const summaryDay = await snap('FD1b-folder-summary-day-en');
        const newOnRescan = await P().evaluate(
          () => document.querySelector('.bs-roots-dlg .bs-roots-sum .bs-roots-row dd')?.textContent,
        );
        if (newOnRescan !== '1')
          throw new Error(`yeniden taramada 1 yeni bekleniyordu: ${newOnRescan}`);
        // Cancel: nothing is added.
        await P()
          .locator('.bs-roots-dlg .bs-dialog-a .bs-btn-plate')
          .first()
          .click({ timeout: 8000 });
        await sleep(500);
        if ((await total()) !== before + 2) throw new Error('vazgeçince kitap eklendi');

        await look('smithy-night', 'tr');
        await P().locator('.bs-roots-item .bs-roots-act .bs-btn').first().click({ timeout: 8000 });
        await P().waitForSelector('.bs-roots-dlg .bs-roots-sum', { timeout: 20_000 });
        await sleep(400);
        const summaryNight = await snap('FD1c-folder-summary-night-tr');
        await P()
          .locator('.bs-roots-dlg .bs-dialog-a .bs-btn-primary')
          .first()
          .click({ timeout: 8000 });
        await P().waitForFunction(
          () => document.querySelector('.bs-roots-dlg [role="status"]')?.textContent?.includes('1'),
          null,
          { timeout: 20_000 },
        );
        await sleep(600);
        const doneNight = await snap('FD1d-folder-done-night-tr');
        await P().keyboard.press('Escape');
        await sleep(400);
        if ((await total()) !== before + 3)
          throw new Error('onaylı yeniden tarama kitabı eklemedi');

        // Remove: only watching ends; the books stay.
        await call('roots_remove', { rootId });
        if ((await total()) !== before + 3)
          throw new Error('klasör kaldırınca kitap sayısı değişti');
        return `${counts}; ${listDay} ${summaryDay} ${summaryNight} ${doneNight}; ağ yolu reddedildi; kitap ${before}→${before + 3}`;
      },
    );

    // Measurement: the time to add a 50-file synthetic folder (target < 60 s). The files are produced in this step
    // (25 TXT + 25 MD, each with unique content; no personal files); the scan (classification + full hash) and the import
    // are timed separately. The times are written under `report.timings.folder50`. At the end the folder is removed.
    await step(
      'FD2',
      '50 dosyalık klasör ekleme süresi (tarama + içe aktarma, hedef < 60 sn)',
      async () => {
        const call = (cmd, args) => ipcInvoke(P(), cmd, args);
        const poll = async (jobId, phases) => {
          for (let i = 0; i < 480; i += 1) {
            const status = await call('roots_job_status', { jobId });
            if (phases.includes(status.phase)) return status;
            await sleep(100);
          }
          throw new Error(`iş ${phases.join('/')} aşamasına gelmedi`);
        };
        const dir = path.join(CORPUS, 'fd2-klasor50');
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(path.join(dir, 'alt'), { recursive: true });
        const stamp = Date.now();
        for (let i = 0; i < 50; i += 1) {
          const body = `Sentetik kitap ${i} ${stamp}

${'bir iki uc dort bes alti '.repeat(400 + i)}`;
          const file =
            i % 2 === 0 ? path.join(dir, `kitap-${i}.txt`) : path.join(dir, 'alt', `kitap-${i}.md`);
          fs.writeFileSync(
            file,
            i % 2 === 0
              ? body
              : `# Sentetik ${i}

${body}`,
          );
        }
        const before = (await call('library_books', { offset: 0, limit: 1 })).total;
        const t0 = Date.now();
        const folderGrant = await call('test_register_folder', { path: dir });
        const started = await call('roots_scan_start', { grant: folderGrant, rootId: null });
        const ready = await poll(started.job_id, ['ready', 'failed']);
        const scanMs = Date.now() - t0;
        if (ready.phase !== 'ready') throw new Error(`tarama düştü: ${ready.error_code}`);
        if (ready.summary.new !== 50) throw new Error(`50 yeni bekleniyordu: ${ready.summary.new}`);
        const t1 = Date.now();
        await call('roots_scan_import', { jobId: started.job_id });
        const done = await poll(started.job_id, ['done', 'cancelled', 'failed']);
        const importMs = Date.now() - t1;
        if (done.phase !== 'done' || done.added !== 50)
          throw new Error(`içe aktarma: ${done.phase} added=${done.added}`);
        const after = (await call('library_books', { offset: 0, limit: 1 })).total;
        if (after !== before + 50) throw new Error(`kitap sayısı ${before} -> ${after}`);
        const totalMs = Date.now() - t0;
        report.timings = { ...(report.timings ?? {}), folder50: { scanMs, importMs, totalMs } };
        await call('roots_remove', { rootId: done.root_id });
        if (totalMs > 60_000) throw new Error(`50 dosyalık klasör ${totalMs} ms (hedef < 60 sn)`);
        return `50 dosya: tarama ${scanMs} ms, içe aktarma ${importMs} ms, toplam ${totalMs} ms`;
      },
    );

    // Restore from backup, real exe + real database. The startup backup was taken when the app started (before books
    // were added): going back to it undoes the books; then going back to the safety backup ("Before restore") restores
    // everything (book count, notes) exactly = a round trip. First Smithy day + EN, then night + TR.
    await step(
      'RS1',
      'Yedekten geri yükle: önizleme, geri yükleme, güvenlik yedeğiyle geri alma (DG EN, DN TR)',
      async () => {
        const call = (cmd, args) => ipcInvoke(P(), cmd, args);
        const state = async () => ({
          books: (await call('library_books', { offset: 0, limit: 1 })).total,
          notes: (await call('annotation_list_all')).length,
        });
        const gotoData = async (theme, lang) => {
          await P().evaluate(
            ({ th, lg }) => {
              localStorage.setItem('bs.theme', th);
              localStorage.setItem('bs.lang', lg);
            },
            { th: theme, lg: lang },
          );
          await P().evaluate(() => {
            window.location.assign(`${window.location.pathname}?view=settings&tab=data`);
          });
          await P().waitForSelector('.bs-data-backup', { timeout: 20_000 });
          await sleep(900);
        };
        const restoreRow = async (rowName) => {
          const row = P().locator('li.bs-data-backup', { hasText: rowName }).first();
          await row.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined);
          await row.locator('.bs-data-backup-act').click({ timeout: 8000 });
          await P().waitForSelector('.bs-roots-dlg .bs-roots-sum', { timeout: 15_000 });
          await sleep(500);
        };
        const confirmRestore = async () => {
          await P()
            .locator('.bs-roots-dlg .bs-dialog-a .bs-btn-primary')
            .first()
            .click({ timeout: 8000 });
          // The frontend reloads itself: the window context is reset.
          await sleep(1500);
          await P().waitForSelector('.bs-data-backup', { timeout: 30_000 });
          await sleep(900);
          // The startup backup restores an empty library and settings without `onboarding.done`: the welcome
          // correctly opens again and covers the rows beneath it; Esc = skip.
          if ((await P().locator('.bs-onb-steps').count()) > 0) {
            await P().keyboard.press('Escape');
            await sleep(500);
          }
        };

        const original = await state();
        const backups = await call('backups_list');
        const daily = backups.filter((b) => b.kind === 'daily').at(-1);
        if (!daily) throw new Error('açılış yedeği yok');

        await gotoData('smithy-day', 'en');
        await restoreRow(daily.name);
        const dialogDay = await snap('RS1a-restore-dialog-day-en');
        const previewText = await P().evaluate(
          () => document.querySelector('.bs-roots-dlg .bs-roots-sum')?.textContent ?? '',
        );
        // Cancel: nothing changes.
        await P()
          .locator('.bs-roots-dlg .bs-dialog-a .bs-btn-plate')
          .first()
          .click({ timeout: 8000 });
        await sleep(400);
        const afterCancel = await state();
        if (afterCancel.books !== original.books || afterCancel.notes !== original.notes) {
          throw new Error('vazgeçince durum değişti');
        }

        await restoreRow(daily.name);
        await confirmRestore();
        const restored = await state();
        const toastDay = await snap('RS1b-restored-day-en');
        if (restored.books >= original.books && original.books > 0) {
          throw new Error(`geri yükleme etkisiz: ${original.books} → ${restored.books}`);
        }
        const after = await call('backups_list');
        const safety = after.filter((b) => b.kind === 'prerestore').at(-1);
        if (!safety) throw new Error('güvenlik yedeği listede yok');

        // Undo: go back to the safety backup (night + TR); the state comes back exactly.
        await gotoData('smithy-night', 'tr');
        await restoreRow(safety.name);
        const dialogNight = await snap('RS1c-undo-dialog-night-tr');
        await confirmRestore();
        const back = await state();
        const undoneShot = await snap('RS1d-undone-night-tr');
        if (back.books !== original.books || back.notes !== original.notes) {
          throw new Error(
            `round-trip tutmadı: kitap ${original.books}→${back.books}, not ${original.notes}→${back.notes}`,
          );
        }
        return `${dialogDay} ${toastDay} ${dialogNight} ${undoneShot}; önizleme="${previewText.replace(/\s+/g, ' ').slice(0, 120)}"; kitap ${original.books}→${restored.books}→${back.books}, not ${original.notes}→${restored.notes}→${back.notes}`;
      },
    );

    // ---- Comic series stack + Next volume (a synthetic 3-volume CBZ series, no personal files) ----
    await step(
      'SR1',
      'seri yığını + seri açık + Sıradaki cilt + elle seriden çıkar/geri al (DN TR, DG EN; sentetik 3 cilt)',
      async () => {
        const dir = path.join(WORK, 'series');
        fs.mkdirSync(dir, { recursive: true });
        const names = [1, 2, 3].map((n) => `Fener Bekçisi Cilt ${n}.cbz`);
        names.forEach((file, index) => {
          const pages = Array.from({ length: 6 }, (_, i) => ({
            name: `${String(i + 1).padStart(3, '0')}.png`,
            data: solidPng(240, 360, (index * 70 + i * 20) & 0xff),
          }));
          fs.writeFileSync(path.join(dir, file), zipBuffer(pages));
        });
        const call = (cmd, args) => ipcInvoke(P(), cmd, args);
        const ids = [];
        for (const file of names) {
          const grant = await call('test_register_book', { path: path.join(dir, file) });
          const book = await call('open_picked_path', { grant });
          ids.push(book.id);
        }
        // Volume 1 finished (progress 1): Next volume = Volume 2.
        const detail = await call('book_get', { id: ids[0] });
        await call('progress_save', {
          bookId: ids[0],
          locatorJson: '{"v":1,"type":"comic","page":6}',
          anchoredHash: detail.quick_hash,
          percent: 1,
          pageLabel: null,
        });
        const groups = await call('series_list', undefined);
        const group = groups.find((g) => g.name === 'Fener Bekçisi');
        if (
          !group ||
          group.members.length !== 3 ||
          group.finished !== 1 ||
          group.next_book_id !== ids[1]
        )
          throw new Error(`series_list beklenmedik: ${JSON.stringify(groups)}`);
        const files = [];
        const probe = () =>
          P().evaluate(() => ({
            stacks: Array.from(document.querySelectorAll('.bs-bk[data-stack]')).map((el) => ({
              title: el.querySelector('.bs-bk-title')?.textContent ?? '',
              count: el.querySelector('.bs-bk-count')?.textContent ?? '',
              unders: el.querySelectorAll('.bs-bk-under').length,
            })),
            next: document.querySelector('.bs-lib-nextvol .bs-lr-title')?.textContent ?? null,
            nextHead: document.querySelector('.bs-lib-nextvol .bs-lib-card-h')?.textContent ?? null,
          }));
        const wide = resizeMainWindow(2200, 1100);
        try {
          await sleep(1400);
          await setLook('smithy-night', 'tr');
          await refreshLibrary(P());
          await waitLibraryReady(P(), 30_000);
          await sleep(900);
          const night = await probe();
          if (
            night.stacks.length !== 1 ||
            night.stacks[0].count !== '3' ||
            night.stacks[0].unders !== 2
          )
            throw new Error(`yığın beklenmedik: ${JSON.stringify(night)}`);
          if (night.next !== 'Fener Bekçisi Cilt 2')
            throw new Error(`Sıradaki cilt kartı beklenmedik: ${JSON.stringify(night)}`);
          files.push(await snap('SR1a-series-stack-next-night-tr'));
          await P().locator('.bs-bk[data-stack] .bs-bk-link').first().click({ timeout: 8000 });
          await P()
            .locator('[data-bs-series-strip]')
            .first()
            .waitFor({ state: 'attached', timeout: 8000 });
          await sleep(800);
          const vols = await P().evaluate(() =>
            Array.from(document.querySelectorAll('.bs-bk .bs-bk-vol')).map((el) => el.textContent),
          );
          if (vols.join(',') !== '1,2,3')
            throw new Error(`cilt sırası beklenmedik: ${vols.join(',')}`);
          files.push(await snap('SR1b-series-open-night-tr'));
          await P()
            .locator('[data-bs-series-strip] .bs-lib-strip-back')
            .first()
            .click({ timeout: 8000 });
          await sleep(500);
          await setLook('smithy-day', 'en');
          await refreshLibrary(P());
          await waitLibraryReady(P(), 30_000);
          await sleep(900);
          const day = await probe();
          if (day.stacks.length !== 1 || !/next volume/i.test(day.nextHead ?? ''))
            throw new Error(`DG EN beklenmedik: ${JSON.stringify(day)}`);
          files.push(await snap('SR1c-series-stack-next-day-en'));
        } finally {
          restoreMainWindow(wide.split('|')[0]);
          await sleep(900);
        }
        // Manual correction: remove Volume 3 from the series (the stack stays at 2 volumes, Volume 3 is a plain card), then return to automatic grouping.
        const openSeriesDialog = async (bookId) => {
          await wakePointer(P());
          await P()
            .locator(`.bs-bk[data-id="${bookId}"] .bs-bk-link`)
            .first()
            .hover({ timeout: 8000 });
          await sleep(250);
          await P()
            .locator(`.bs-bk[data-id="${bookId}"] .bs-bk-more`)
            .first()
            .click({ timeout: 8000 });
          await sleep(300);
          await P().getByRole('menuitem', { name: 'Series…' }).first().click({ timeout: 8000 });
          await sleep(400);
        };
        await refreshLibrary(P());
        await waitLibraryReady(P(), 30_000);
        await P().locator('.bs-bk[data-stack] .bs-bk-link').first().click({ timeout: 8000 });
        await P()
          .locator('[data-bs-series-strip]')
          .first()
          .waitFor({ state: 'attached', timeout: 8000 });
        await sleep(600);
        await openSeriesDialog(ids[2]);
        await P()
          .getByRole('button', { name: 'Remove from series' })
          .first()
          .click({ timeout: 8000 });
        await sleep(900);
        const afterOff = await call('series_list', undefined);
        const g2 = afterOff.find((g) => g.name === 'Fener Bekçisi');
        if (!g2 || g2.members.length !== 2)
          throw new Error(`seriden çıkar etkisiz: ${JSON.stringify(afterOff)}`);
        await P()
          .locator('[data-bs-series-strip] .bs-lib-strip-back')
          .first()
          .click({ timeout: 8000 });
        await sleep(700);
        const loneCard = await P().locator(`.bs-bk[data-id="${ids[2]}"]:not([data-stack])`).count();
        if (loneCard !== 1) throw new Error('Cilt 3 düz kart olarak görünmedi');
        files.push(await snap('SR1d-series-volume-removed-day-en'));
        await openSeriesDialog(ids[2]);
        await P()
          .getByRole('button', { name: 'Group automatically' })
          .first()
          .click({ timeout: 8000 });
        await sleep(900);
        const back = (await call('series_list', undefined)).find((g) => g.name === 'Fener Bekçisi');
        if (!back || back.members.length !== 3)
          throw new Error('kendiliğinden gruplama geri gelmedi');
        return `${files.join(' ')} sıradaki=${group.next_book_id === ids[1]} grup=3→2→3`;
      },
    );
  } finally {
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
  console.log(
    `bitti: ${report.steps.length} adım, başarısız: ${failed.length ? failed.join(', ') : 'yok'}`,
  );
  console.log(
    `konsol hata=${report.totals.consoleErrors} uyarı=${report.totals.consoleWarnings} sayfa hatası=${report.totals.pageErrors} dış istek=${report.totals.externalRequests}`,
  );
} catch (error) {
  console.error(`HATA: ${error?.message ?? error}`);
  process.exitCode = 1;
  writeReport();
} finally {
  lock.release();
}
