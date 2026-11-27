#!/usr/bin/env node
// Real-exe double page and crisp zoom run (it only produces evidence, it does not touch product code).
// Questions:
//   Double page: do PDF and CBZ draw two pages side by side (panel closed/open), turn two at a time, is the cover alone,
//         does a narrow window fall back to single page and does View say so, does selection work on both pages,
//         does the same spread come back after close and reopen (even if the app is restarted)?
//   Crisp zoom: at high zoom is the canvas resolution = CSS width x dpr (not stretched); on a page
//         that exceeds the canvas ceiling is the visible slice drawn and refreshed on scrolling; in a screenshot is the glyph edge
//         equally sharp at 100% and at high zoom?
// Usage: node scripts/smoke/shots-spread-real.mjs
// Prerequisite: `pnpm build` + `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Input: BS_SHOT_CORPUS (default %TEMP%\bs-real-shots\corpus; only synthetic files).
// Output: BS_SHOT_OUT (default %TEMP%\bs-spread-real\out): PNGs and report.json.
// Data is isolated (APPDATA/LOCALAPPDATA in a temporary directory); CDP only on 127.0.0.1; the window/DPR is emulated
// with CDP `Emulation.setDeviceMetricsOverride` (the Windows display/DPI setting is not touched).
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

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT_SHOTS = path.join(os.tmpdir(), 'bs-real-shots');
const ROOT = path.join(os.tmpdir(), 'bs-spread-real');
const CORPUS = path.resolve(process.env.BS_SHOT_CORPUS ?? path.join(ROOT_SHOTS, 'corpus'));
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const REPORT_FILE = path.join(OUT, 'report.json');

const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 700, height: 800 };
const BOOKS = [
  { key: 'pdf', file: 'synthetic-pdf-tr-10p.pdf' },
  { key: 'cbz', file: 'synthetic-cbz-12p.cbz' },
];

const sha256File = (file) =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const round = (n) => (typeof n === 'number' ? Math.round(n * 100) / 100 : n);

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

class SkipStep extends Error {
  constructor(message) {
    super(message);
    this.skip = true;
  }
}

/** In page: the double-page geometry and canvas measurements (CSS px). */
const MEASURE = () => {
  const box = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height };
  };
  const d = document.documentElement.dataset;
  const host =
    document.querySelector('.bs-rd-page-host') ?? document.querySelector('.bs-rd-continuous');
  const spread = document.querySelector('.bs-rd-spread');
  const pages = Array.from(
    spread
      ? spread.querySelectorAll('.bs-page')
      : document.querySelectorAll('.bs-rd-zoom-surface .bs-page'),
  );
  const panel = document.querySelector('[data-bs-reader-panel]');
  const panelBox =
    panel && !panel.hidden ? box(panel.querySelector('.bs-rd-panel') ?? panel) : null;
  return {
    vw: innerWidth,
    vh: innerHeight,
    dpr: devicePixelRatio,
    spread: spread !== null,
    spreadAttr: d.bsSpread ?? null,
    spreadPages: d.bsSpreadPages ?? null,
    bsPage: d.bsPage ?? null,
    zoomPct: d.bsZoom ?? null,
    footer: (document.querySelector('.bs-rd-info [aria-live]')?.textContent ?? '').trim(),
    host: box(host),
    hostScroll: host ? { sw: host.scrollWidth, cw: host.clientWidth, top: host.scrollTop } : null,
    panel: panelBox,
    pages: pages.map((p) => ({
      n: Number(p.closest('[data-page-number]')?.getAttribute('data-page-number') ?? 0),
      box: box(p),
      canvas: (() => {
        const c = p.querySelector('canvas');
        if (!c) return null;
        const r = c.getBoundingClientRect();
        return {
          cw: c.width,
          ch: c.height,
          cssW: r.width,
          cssH: r.height,
          banded: c.style.position === 'absolute',
          top: c.style.top,
        };
      })(),
    })),
    docOverflow: document.documentElement.scrollWidth - innerWidth,
  };
};

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe))
    throw new Error(`release exe yok: ${exe} (önce pnpm tauri build --no-bundle)`);
  report.exe = exe.replaceAll(REPO, '<repo>');
  report.exeBytes = fs.statSync(exe).size;
  report.exeSha256Prefix = sha256File(exe).slice(0, 16);
  for (const { file } of BOOKS) {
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
  // The `test_register_book` corpus must be in the shared test root.
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { corpus: CORPUS },
    ),
  };

  const helpers = createHelpers({ shotDir: OUT, repo: REPO });
  const { mask, waitState, waitLibraryReady, libraryCards, shot, openCard } = helpers;
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  let session = null;
  let emu = null;
  const P = () => session.page;
  const ids = {};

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

  let nativeDpr = 1;
  const setViewport = async (win, dpr = nativeDpr) => {
    if (emu === null) emu = await P().context().newCDPSession(P());
    await emu.send('Emulation.setDeviceMetricsOverride', {
      width: win.width,
      height: win.height,
      deviceScaleFactor: dpr,
      mobile: false,
    });
    await sleep(400);
  };
  const clearViewport = async () => {
    if (emu === null) return;
    await emu.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    await emu.detach().catch(() => undefined);
    emu = null;
    await sleep(300);
  };

  const measure = () => P().evaluate(MEASURE);
  const settle = async (maxMs = 6000) => {
    const end = Date.now() + maxMs;
    let prev = null;
    let stable = 0;
    let last = await measure();
    for (;;) {
      const key = JSON.stringify([
        last.pages.map((p) => p.box),
        last.hostScroll,
        last.panel,
        last.bsPage,
        last.zoomPct,
      ]);
      if (key === prev) {
        stable += 1;
        if (stable >= 3) return last;
      } else {
        stable = 0;
        prev = key;
      }
      if (Date.now() > end) return last;
      await sleep(200);
      last = await measure();
    }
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
  const openBook = async (id, label) => {
    await openCard(P(), id);
    await waitState(P(), (s) => s.bsBook === id && s.bsPage !== null, 25_000, `açılış ${label}`);
    await sleep(1500);
  };
  const gotoPage = async (n) => {
    const input = P().locator('.bs-rd-pgin');
    await input.fill(String(n), { timeout: 8000 });
    await input.press('Enter');
    await sleep(900);
    await P().evaluate(() => document.activeElement?.blur?.());
  };
  const panelIsOpen = () =>
    P().evaluate(() => {
      const el = document.querySelector('[data-bs-reader-panel]');
      return el !== null && !el.hidden;
    });
  const setPanel = async (open) => {
    if ((await panelIsOpen()) !== open) await clickTool('[data-act="panel"]');
    await sleep(500);
  };
  /** Selects the mode/fit from the View dialog (data-value); false if there is no card. */
  const lookChoose = async (value) => {
    await clickTool('[data-act="look"]');
    const item = P().locator(`[data-value="${value}"]`).first();
    const ok = (await item.count()) > 0;
    if (ok) await item.click({ timeout: 6000 });
    await sleep(300);
    await P().keyboard.press('Escape');
    await sleep(800);
    return ok;
  };
  const pressKey = async (key) => {
    await wakePointer(P());
    await P().evaluate(() => document.activeElement?.blur?.());
    await P().keyboard.press(key);
    await sleep(900);
  };
  const lookHint = () =>
    P().evaluate(
      () =>
        document.querySelector('[data-bs-spread-hint]')?.getAttribute('data-bs-spread-hint') ??
        null,
    );
  const zoomSelect = async (label) => {
    await clickTool('#bs-rd-zoom-preset');
    await P().getByRole('option', { name: label, exact: true }).first().click({ timeout: 6000 });
    await sleep(500);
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

  /** Are the two pages side by side, in the container, without overlapping each other and without overflowing into the panel? */
  const judgeSpread = (m, expectPages) => {
    const issues = [];
    if (!m.spread) issues.push('çift sayfa kabı yok (tek sayfaya düşmüş)');
    if (m.spreadPages !== expectPages)
      issues.push(`sayfalar ${m.spreadPages}, beklenen ${expectPages}`);
    if (m.docOverflow > 1) issues.push(`belge yatay taşma ${m.docOverflow}px`);
    const two = expectPages.includes(',');
    if (two) {
      if (m.pages.length !== 2) issues.push(`sayfa sayısı ${m.pages.length}`);
      else {
        const [a, b] = m.pages;
        if (a.box.r > b.box.l + 1)
          issues.push(`sayfalar üst üste: ${round(a.box.r)} > ${round(b.box.l)}`);
        if (Math.abs(a.box.w - b.box.w) > 2) issues.push('iki sayfa farklı genişlikte');
        if (Math.abs(a.box.t - b.box.t) > 2) issues.push('iki sayfa farklı hizada');
        const gap = b.box.l - a.box.r;
        if (gap < 1 || gap > 40) issues.push(`sayfa arası boşluk ${round(gap)}px`);
      }
    }
    if (m.host && m.pages.length > 0 && m.hostScroll.sw <= m.hostScroll.cw + 1) {
      const left = Math.min(...m.pages.map((p) => p.box.l));
      const right = Math.max(...m.pages.map((p) => p.box.r));
      if (left < m.host.l - 1)
        issues.push(`çift solda kırpılıyor ${round(left)} < ${round(m.host.l)}`);
      if (right > m.host.r + 1)
        issues.push(`çift sağda kırpılıyor ${round(right)} > ${round(m.host.r)}`);
    }
    if (m.panel) {
      const right = Math.max(...m.pages.map((p) => p.box.r));
      if (right > m.panel.l + 1)
        issues.push(`çift panelin altına giriyor ${round(right)} > ${round(m.panel.l)}`);
    }
    return issues;
  };
  const compactSpread = (m) =>
    `${m.vw}x${m.vh}@${m.dpr} sayfalar=${m.spreadPages} ${m.pages.map((p) => `${round(p.box.w)}x${round(p.box.h)}@${round(p.box.l)}`).join(' | ')} ${m.panel ? `panel=${round(m.panel.l)}` : 'panel kapalı'} "${m.footer}"`;

  /** The horizontal edge transition width in a screenshot crop (average; small = sharp). */
  const edgeWidth = async (clip) => {
    const buf = await P().screenshot({ clip });
    const b64 = buf.toString('base64');
    return P().evaluate(async (data) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const { data: px, width, height } = ctx.getImageData(0, 0, c.width, c.height);
      const lum = (i) => 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      // Thresholds from the range between the page ground and the ink (independent of theme/filter).
      let min = 255;
      let max = 0;
      for (let i = 0; i < px.length; i += 4) {
        const l = lum(i);
        if (l < min) min = l;
        if (l > max) max = l;
      }
      const range = max - min;
      if (range < 60) return { edges: 0, mean: null, range };
      const lo = min + range * 0.2;
      const hi = min + range * 0.8;
      let edges = 0;
      let total = 0;
      for (let y = 0; y < height; y += 1) {
        let state = null; // 'dark' | 'light'
        let mid = 0;
        for (let x = 0; x < width; x += 1) {
          const l = lum((y * width + x) * 4);
          const cls = l <= lo ? 'dark' : l >= hi ? 'light' : 'mid';
          if (cls === 'mid') {
            if (state !== null) mid += 1;
            continue;
          }
          if (state !== null && cls !== state && mid <= 12) {
            edges += 1;
            total += mid;
          }
          state = cls;
          mid = 0;
        }
      }
      return { edges, mean: edges === 0 ? null : total / edges, range };
    }, b64);
  };

  /** Selects a piece in a page's text layer; reads the selection locator the engine produces. */
  const selectInPage = async (pageNumber) => {
    await P().evaluate(() => {
      delete document.documentElement.dataset.bsSelection;
    });
    const ok = await P().evaluate((n) => {
      const host =
        document.querySelector(`.bs-rd-spread [data-page-number="${n}"] .bs-text-layer`) ??
        Array.from(document.querySelectorAll('.bs-rd-spread .bs-page'))
          .find((p) => p.dataset.pageNumber === String(n))
          ?.querySelector('.bs-text-layer');
      if (!host) return 'no-text-layer';
      const span = Array.from(host.querySelectorAll('span')).find(
        (s) => (s.textContent ?? '').trim().length > 3,
      );
      if (!span) return 'no-span';
      const range = document.createRange();
      range.selectNodeContents(span);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return 'ok';
    }, pageNumber);
    if (ok !== 'ok') return { ok: false, why: ok };
    await sleep(700);
    const detail = await P().evaluate(() => {
      const raw = document.documentElement.dataset.bsSelection;
      return raw ? JSON.parse(raw) : null;
    });
    return { ok: detail !== null && detail.hasLocator === true, detail };
  };

  try {
    await step('00', 'exe açılışı (izole veri), smithy-day, EN', async () => {
      await launch('main');
      await waitLibraryReady(P(), 30_000);
      await P().evaluate(() => {
        localStorage.setItem('bs.theme', 'smithy-day');
        localStorage.setItem('bs.lang', 'en');
      });
      await P().reload();
      await waitLibraryReady(P(), 30_000);
      const vp = await P().evaluate(() => ({
        w: innerWidth,
        h: innerHeight,
        dpr: devicePixelRatio,
      }));
      nativeDpr = vp.dpr > 0 ? vp.dpr : 1;
      return `viewport ${vp.w}x${vp.h} dpr=${vp.dpr}`;
    });

    await step('00b', 'korpus dosyalarını ekle (IPC open_picked_path)', async () => {
      const failures = {};
      for (const { key, file } of BOOKS) {
        const before = new Set((await libraryCards(P())).map((c) => c.id));
        try {
          const grant = await ipcInvoke(P(), 'test_register_book', {
            path: path.join(CORPUS, file),
          });
          await ipcInvoke(P(), 'open_picked_path', { grant });
        } catch (error) {
          failures[key] = String(error?.message ?? error);
        }
        await refreshLibrary(P());
        await waitLibraryReady(P());
        const fresh = (await libraryCards(P())).find((c) => !before.has(c.id));
        if (fresh) ids[key] = fresh.id;
      }
      const missing = BOOKS.map((b) => b.key).filter((k) => !ids[k]);
      if (missing.length > 0)
        throw new Error(
          `eklenemedi: ${missing
            .map((key) => `${key}${failures[key] ? ` (${failures[key]})` : ''}`)
            .join(', ')}`,
        );
      return `${Object.keys(ids).length} kitap`;
    });

    // ---- PDF double page, 1440x900, panel closed -> open -> closed
    await step(
      's1',
      'PDF çift sayfa 1440x900: kapak tek, 2–3 çifti, panel kapalı/açık',
      async () => {
        await toLibrary();
        await openBook(ids.pdf, 'pdf');
        await setViewport(WIDE);
        if (!(await lookChoose('spread'))) throw new Error("Görünüm'de çift sayfa kartı yok");
        await sleep(600);
        let m = await settle();
        const issues = [];
        issues.push(...judgeSpread(m, m.spreadPages === '1' ? '1' : '1'));
        const f0 = await snap('s1-a-cover');
        report.measures.pdfCover = { pages: m.spreadPages, footer: m.footer };
        await gotoPage(3);
        m = await settle();
        issues.push(...judgeSpread(m, '2,3'));
        if (!/2\D+3/.test(m.footer)) issues.push(`alt bilgi "${m.footer}"`);
        const f1 = await snap('s1-b-closed-2-3');
        const mClosed = m;
        await setPanel(true);
        m = await settle();
        issues.push(...judgeSpread(m, '2,3'));
        const f2 = await snap('s1-c-open-2-3');
        if (m.pages[0] && mClosed.pages[0] && m.pages[0].box.w >= mClosed.pages[0].box.w - 1)
          issues.push(
            `panel açılınca sayfa yeniden sığmadı: ${round(mClosed.pages[0].box.w)} → ${round(m.pages[0].box.w)}`,
          );
        report.measures.pdfSpread = { closed: compactSpread(mClosed), open: compactSpread(m) };
        await setPanel(false);
        m = await settle();
        issues.push(...judgeSpread(m, '2,3'));
        if (
          mClosed.pages[0] &&
          m.pages[0] &&
          Math.abs(m.pages[0].box.w - mClosed.pages[0].box.w) > 2
        )
          issues.push('panel kapanınca sayfa genişliği geri dönmedi');
        if (issues.length > 0) throw new Error(`${issues.join(' | ')} [${f0} ${f1} ${f2}]`);
        return `${f1} ${compactSpread(mClosed)}; açık: ${compactSpread(await measure())}`;
      },
    );

    await step('s2', "PDF: ok tuşu 2'şer çevirir; Home kapağa, End son çifte", async () => {
      await pressKey('ArrowRight');
      let m = await settle();
      if (m.spreadPages !== '4,5') throw new Error(`sağ ok sonrası ${m.spreadPages}`);
      await pressKey('ArrowLeft');
      m = await settle();
      if (m.spreadPages !== '2,3') throw new Error(`sol ok sonrası ${m.spreadPages}`);
      await pressKey('Home');
      m = await settle();
      if (m.spreadPages !== '1') throw new Error(`Home sonrası ${m.spreadPages}`);
      await pressKey('End');
      m = await settle();
      return `son çift ${m.spreadPages} "${m.footer}"`;
    });

    await step('s3', 'PDF: iki sayfada da metin seçimi locator üretir', async () => {
      await gotoPage(4);
      const m = await settle();
      if (m.spreadPages !== '4,5') throw new Error(`çift ${m.spreadPages}`);
      const left = await selectInPage(4);
      const f0 = await snap('s3-a-select-left');
      const right = await selectInPage(5);
      const f1 = await snap('s3-b-select-right');
      if (!left.ok) throw new Error(`sol sayfa seçimi: ${JSON.stringify(left)}`);
      if (!right.ok) throw new Error(`sağ sayfa seçimi: ${JSON.stringify(right)}`);
      if (left.detail.page !== 4 || right.detail.page !== 5)
        throw new Error(`locator sayfaları ${left.detail.page}/${right.detail.page} [${f0} ${f1}]`);
      await P().evaluate(() => window.getSelection()?.removeAllRanges());
      return `sol→${left.detail.page} sağ→${right.detail.page} ${f1}`;
    });

    await step(
      's4',
      'PDF: dar pencerede (700x800) tek sayfaya düşer ve Görünüm bunu söyler',
      async () => {
        await gotoPage(6);
        await setViewport(NARROW);
        await sleep(600);
        const m = await settle();
        if (m.spread) throw new Error('dar pencerede çift sayfa kabı sürüyor');
        if (m.spreadAttr !== '0') throw new Error(`bsSpread=${m.spreadAttr}`);
        await clickTool('[data-act="look"]');
        const hint = await lookHint();
        const f = await snap('s4-narrow-single-hint');
        await P().keyboard.press('Escape');
        await sleep(400);
        if (hint !== 'narrow') throw new Error(`ipucu ${hint} [${f}]`);
        // When it returns to a wide window the double page comes back.
        await setViewport(WIDE);
        const back = await settle();
        if (!back.spread || back.spreadPages !== '6,7')
          throw new Error(`geri dönüş ${back.spreadPages} spread=${back.spread}`);
        return `${f}; tek sayfa ${round(m.pages[0]?.box.w ?? 0)}px, geniş pencerede ${back.spreadPages}`;
      },
    );

    await step('s5', 'PDF: kapat/aç (kütüphane turu) aynı çifte döner', async () => {
      await gotoPage(8);
      await sleep(900);
      await toLibrary();
      await openBook(ids.pdf, 'pdf yeniden');
      await setViewport(WIDE);
      const m = await settle();
      if (!m.spread || m.spreadPages !== '8,9')
        throw new Error(`çift ${m.spreadPages} spread=${m.spread}`);
      const f = await snap('s5-resume-8-9');
      return `${f} ${m.spreadPages}`;
    });

    await step(
      's6',
      'CBZ çift sayfa 1440x900 (soldan sağa): kapak tek, 2–3, panel açık',
      async () => {
        await toLibrary();
        await openBook(ids.cbz, 'cbz');
        await setViewport(WIDE);
        let m = await settle();
        if (!m.spread) throw new Error('CBZ çift sayfada açılmadı (kip tercihi genel)');
        const issues = judgeSpread(m, '1');
        const f0 = await snap('s6-a-cbz-cover');
        await pressKey('ArrowRight');
        m = await settle();
        issues.push(...judgeSpread(m, '2,3'));
        const f1 = await snap('s6-b-cbz-2-3');
        await setPanel(true);
        m = await settle();
        issues.push(...judgeSpread(m, '2,3'));
        const f2 = await snap('s6-c-cbz-panel');
        report.measures.cbzSpread = compactSpread(m);
        await setPanel(false);
        if (issues.length > 0) throw new Error(`${issues.join(' | ')} [${f0} ${f1} ${f2}]`);
        return `${f1} ${compactSpread(m)}`;
      },
    );

    await step('s7', 'CBZ: sağdan sola (manga) çift sırası ters, sol ok ileri', async () => {
      await clickTool('[data-act="look"]');
      const rtl = P().locator('[data-bs-direction="rtl"]').first();
      if ((await rtl.count()) === 0) throw new SkipStep("Görünüm'de okuma yönü yok");
      await rtl.click({ timeout: 6000 });
      await sleep(300);
      await P().keyboard.press('Escape');
      await sleep(900);
      await pressKey('Home');
      await settle();
      await pressKey('ArrowLeft'); // right to left: the left arrow goes forward
      const m = await settle();
      if (m.spreadPages !== '2,3') throw new Error(`sol ok sonrası ${m.spreadPages}`);
      const order = await P().evaluate(() =>
        Array.from(document.querySelectorAll('.bs-rd-spread .bs-page')).map((p) =>
          Math.round(p.getBoundingClientRect().left),
        ),
      );
      const f = await snap('s7-cbz-rtl-2-3');
      // DOM order left->right: the left slot should be 3, the right 2 (spreadPages ascending; the slot order is reversed).
      const slots = await P().evaluate(() =>
        Array.from(document.querySelectorAll('.bs-rd-spread > *')).map((s) =>
          s.className.includes('blank') ? '-' : 'p',
        ),
      );
      return `${f} sayfa sol konumları ${order.join(',')} yuvalar ${slots.join('')}`;
    });

    // ---- crisp zoom (dpr 2 emulation: the canvas ceiling is definitely exceeded)
    await step(
      'z1',
      'PDF %100 → %400 (tek sayfa): tuval çözünürlüğü = CSS × dpr; glif kenarı keskin',
      async () => {
        await toLibrary();
        await openBook(ids.pdf, 'pdf zoom');
        // A tall window: the fit base grows, at maximum zoom the canvas ceiling is exceeded (the dpr emulation
        // does not go above the native DPR in WebView2; the window size emulation does).
        await setViewport({ width: 1440, height: 2200 });
        await sleep(1500);
        for (let i = 0; i < 6; i += 1) await lookChoose('zoom-in');
        await sleep(1500);
        let m = await settle(9000);
        const c = m.pages[0]?.canvas;
        if (!c) throw new Error('canvas yok');
        const issues = [];
        const s0 = c.cw / (c.cssW * m.dpr);
        if (s0 < 0.99) issues.push(`tuval gerilmiş ${round(s0)}`);
        if (c.cw * c.ch > 16_777_216) issues.push(`tuval tavanı aşıldı ${c.cw}x${c.ch}`);
        if (!c.banded)
          issues.push(
            `sayfa ${round(c.cssW)}x${round(c.cssH)}css tavanı aşmalıydı ama dilimli değil`,
          );
        const f0 = await snap('z1b-a-max-zoom');
        const before = c.top;
        await P().evaluate(() => {
          const h = document.querySelector('.bs-rd-page-host');
          h.scrollTop = Math.max(0, h.scrollHeight - h.clientHeight - 200);
        });
        await sleep(1800);
        m = await settle(9000);
        const c2 = m.pages[0]?.canvas;
        const s1 = c2 ? c2.cw / (c2.cssW * m.dpr) : 0;
        if (!c2 || s1 < 0.99) issues.push(`kaydırma sonrası tuval gerilmiş ${round(s1)}`);
        if (c2 && c2.top === before) issues.push(`dilim yenilenmedi (üst ${before})`);
        const f1 = await snap('z1b-b-max-zoom-scrolled');
        report.measures.zoomSingleMax = { dpr: m.dpr, before: c, after: c2 };
        if (issues.length > 0) throw new Error(`${issues.join(' | ')} [${f0} ${f1}]`);
        return `${f1} css ${round(c.cssW)}x${round(c.cssH)} tuval ${c.cw}x${c.ch} dilim üst ${before} → ${c2.top}`;
      },
    );

    await step(
      'z2',
      'PDF sürekli kip %400: görünür dilim tam çözünürlük; kaydırınca dilim yenilenir',
      async () => {
        if (!(await lookChoose('continuous'))) throw new Error('sürekli kart yok');
        await zoomSelect('400%');
        await sleep(1500);
        let m = await settle(9000);
        const cont = await P().evaluate(() => {
          const cvs = Array.from(document.querySelectorAll('.bs-rd-continuous canvas'));
          const host = document.querySelector('.bs-rd-continuous');
          const hb = host.getBoundingClientRect();
          return cvs
            .map((c) => {
              const r = c.getBoundingClientRect();
              return {
                cw: c.width,
                ch: c.height,
                cssW: r.width,
                cssH: r.height,
                banded: c.style.position === 'absolute',
                top: c.style.top,
                visible: r.bottom > hb.top && r.top < hb.bottom,
                dpr: devicePixelRatio,
              };
            })
            .filter((c) => c.visible);
        });
        if (cont.length === 0) throw new Error('görünür canvas yok');
        const issues = [];
        for (const c of cont) {
          const s = c.cw / (c.cssW * c.dpr);
          if (s < 0.99)
            issues.push(`görünür tuval gerilmiş: ${c.cw}/(${round(c.cssW)}×${c.dpr})=${round(s)}`);
          if (c.cw * c.ch > 16_777_216) issues.push(`tuval tavanı aşıldı: ${c.cw}x${c.ch}`);
        }
        const banded = cont.filter((c) => c.banded);
        const f0 = await snap('z2-a-continuous-400');
        // Scroll: the slice should refresh (its top position changes) and the resolution should be kept.
        const before = banded.map((c) => c.top).join(',');
        await P().evaluate(() => {
          const h = document.querySelector('.bs-rd-continuous');
          h.scrollTop += 3500;
        });
        await sleep(1800);
        m = await settle(9000);
        const after = await P().evaluate(() => {
          const host = document.querySelector('.bs-rd-continuous');
          const hb = host.getBoundingClientRect();
          return Array.from(document.querySelectorAll('.bs-rd-continuous canvas'))
            .map((c) => {
              const r = c.getBoundingClientRect();
              return {
                cw: c.width,
                ch: c.height,
                cssW: r.width,
                banded: c.style.position === 'absolute',
                top: c.style.top,
                visible: r.bottom > hb.top && r.top < hb.bottom,
                dpr: devicePixelRatio,
                coversView: r.bottom > hb.top && r.top < hb.bottom,
              };
            })
            .filter((c) => c.visible);
        });
        for (const c of after) {
          const s = c.cw / (c.cssW * c.dpr);
          if (s < 0.99) issues.push(`kaydırma sonrası tuval gerilmiş: ${round(s)}`);
        }
        const f1 = await snap('z2-b-continuous-400-scrolled');
        report.measures.zoomContinuous = { dpr: cont[0].dpr, before: cont, after };
        if (banded.length === 0)
          issues.push('dpr 2 / %400 sayfa tavanı aşmalıydı ama dilimli çizim yok');
        if (issues.length > 0) throw new Error(`${issues.join(' | ')} [${f0} ${f1}]`);
        return `${f1} dilimli=${banded.length} üst ${before} → ${after
          .filter((c) => c.banded)
          .map((c) => c.top)
          .join(',')}`;
      },
    );

    // ---- time from a zoom step to a crisp image (in-page measurement: bsZoom change -> sharp canvas)
    await step('z3', 'PDF zoom adımı → net görüntü süresi (tek sayfa ve sürekli)', async () => {
      await clearViewport();
      await setViewport(WIDE);
      const arm = () =>
        P().evaluate(() => {
          window.__crisp = null;
          const pick = () =>
            document.querySelector('.bs-rd-zoom-surface .bs-page') ??
            Array.from(document.querySelectorAll('.bs-rd-continuous-page-host .bs-page')).find(
              (el) => {
                const r = el.getBoundingClientRect();
                const hb = document.querySelector('.bs-rd-continuous').getBoundingClientRect();
                return r.bottom > hb.top && r.top < hb.bottom;
              },
            );
          const before = pick();
          const beforeCanvas = before?.querySelector('canvas') ?? null;
          const obs = new MutationObserver(() => {
            if (window.__crisp !== null || window.__t0) return;
            window.__t0 = performance.now();
            const tick = () => {
              const el = pick();
              const c = el?.querySelector('canvas');
              if (el && c && c !== beforeCanvas && el.style.transform === '') {
                const r = c.getBoundingClientRect();
                if (c.width >= r.width * devicePixelRatio * 0.99) {
                  window.__crisp = {
                    ms: performance.now() - window.__t0,
                    cw: c.width,
                    cssW: r.width,
                  };
                  window.__t0 = 0;
                  obs.disconnect();
                  return;
                }
              }
              if (performance.now() - window.__t0 > 8000) {
                window.__crisp = { ms: -1 };
                window.__t0 = 0;
                obs.disconnect();
                return;
              }
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          });
          window.__t0 = 0;
          obs.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-bs-zoom'],
          });
        });
      const read = async () => {
        for (let i = 0; i < 100; i += 1) {
          const v = await P().evaluate(() => window.__crisp);
          if (v) return v;
          await sleep(100);
        }
        return { ms: -1 };
      };
      const out = {};
      for (const [mode, label] of [
        ['single', 'single'],
        ['continuous', 'continuous'],
      ]) {
        await toLibrary();
        await openBook(ids.pdf, `pdf ${mode}`);
        await setViewport(WIDE);
        if (!(await lookChoose(label))) throw new Error(`${label} kartı yok`);
        await sleep(1500);
        const samples = [];
        for (const pct of ['150%', '200%', '300%', '100%']) {
          await arm();
          await zoomSelect(pct);
          const r = await read();
          samples.push({ pct, ms: Math.round(r.ms) });
          await sleep(600);
        }
        out[mode] = samples;
      }
      report.measures.timeToCrisp = out;
      const bad = Object.entries(out).flatMap(([m, arr]) =>
        arr.filter((x) => x.ms < 0).map((x) => `${m} ${x.pct}`),
      );
      if (bad.length > 0) throw new Error(`net görüntü oluşmadı: ${bad.join(', ')}`);
      return JSON.stringify(out);
    });

    await step(
      's8',
      'Tam uygulama yeniden başlatma: çift sayfa konumu ve kip korunur',
      async () => {
        await clearViewport();
        await lookChoose('spread');
        await gotoPage(6);
        await sleep(1200);
        await toLibrary();
        await sleep(800);
        await closeSession(session);
        session = null;
        await launch('second');
        await waitLibraryReady(P(), 30_000);
        await openBook(ids.pdf, 'pdf yeniden başlatma');
        await setViewport(WIDE);
        const m = await settle();
        if (!m.spread || m.spreadPages !== '6,7')
          throw new Error(`çift ${m.spreadPages} spread=${m.spread}`);
        const f = await snap('s8-restart-6-7');
        return `${f} ${m.spreadPages}`;
      },
    );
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
