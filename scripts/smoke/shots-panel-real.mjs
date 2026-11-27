#!/usr/bin/env node
// Real-exe side panel layout run (it only produces evidence, it does not touch product code).
// Question: the panel is the 3rd grid column in the flow; is the page redrawn according to the remaining space, is there clipping/overflow/jumping?
// Usage: node scripts/smoke/shots-panel-real.mjs
// Prerequisite: `pnpm build` + `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Input: BS_SHOT_CORPUS (default %TEMP%\bs-real-shots\corpus; the same synthetic files as shots-real.mjs; if there is no long TXT
//   it is produced with scripts/corpus/generate-text.mjs).
// Output: BS_SHOT_OUT (default %TEMP%\bs-panel-real\out): PNGs and report.json (measurements per cell).
// Data is isolated (APPDATA/LOCALAPPDATA in a temporary directory); CDP only on 127.0.0.1; the window size is emulated with CDP
// `Emulation.setDeviceMetricsOverride` (the Windows display/DPI setting and the real window are not touched).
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

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT_SHOTS = path.join(os.tmpdir(), 'bs-real-shots');
const ROOT = path.join(os.tmpdir(), 'bs-panel-real');
const CORPUS = path.resolve(process.env.BS_SHOT_CORPUS ?? path.join(ROOT_SHOTS, 'corpus'));
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const REPORT_FILE = path.join(OUT, 'report.json');
const LONG_TXT = 'synthetic-text-long.txt';

const WINDOWS = [
  { id: '1200', width: 1200, height: 800 },
  { id: '1100', width: 1100, height: 700 },
];
// Narrow window: when the panel opens the remaining area is smaller than the page column upper limit (594 px); the fit scale changes only here.
const NARROW = { id: '900', width: 900, height: 640 };

// Per engine: the file, the panel tab, the page to go to on open (for position jump measurement), the mode list.
// Mode: continuous | single (default fit) | single-fit-width (only engines that have a fit control).
const ENGINES = [
  {
    key: 'pdf',
    narrow: true,
    file: 'synthetic-pdf-500p-200mb.pdf',
    goto: 3,
    modes: ['continuous', 'single', 'single-fit-width'],
    extraTabs: ['thumbs'],
  },
  {
    key: 'cbz',
    file: 'synthetic-cbz-12p.cbz',
    goto: 3,
    modes: ['continuous', 'single', 'single-fit-width'],
    extraTabs: ['thumbs'],
  },
  {
    key: 'txt',
    narrow: true,
    file: LONG_TXT,
    goto: 4,
    modes: ['continuous', 'single'],
    extraTabs: [],
  },
  {
    key: 'md',
    file: 'synthetic-text-headings.md',
    goto: 1,
    modes: ['continuous', 'single'],
    extraTabs: ['toc'],
  },
  {
    key: 'epub',
    file: 'synthetic-epub3.epub',
    goto: 2,
    modes: ['continuous', 'single'],
    extraTabs: ['toc'],
  },
];

// Debugging: BS_PANEL_ONLY=<regex> runs only the matching step ids (00/00b always);
// BS_PANEL_TRACE=1 adds a scroll timeline to the cells (report.cells[].trace).
const ONLY = process.env.BS_PANEL_ONLY ? new RegExp(process.env.BS_PANEL_ONLY) : null;
const TRACE = process.env.BS_PANEL_TRACE === '1';

const sha256File = (file) =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const report = {
  startedAt: new Date().toISOString(),
  exe: null,
  exeBytes: null,
  exeSha256Prefix: null,
  steps: [],
  cells: [],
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

/** Runs in the page: page/canvas, scroll container, panel and position geometry (all in CSS px). */
const MEASURE = () => {
  const box = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height };
  };
  const rd = document.querySelector('.bs-rd');
  const cont = document.querySelector('.bs-rd-continuous');
  const single = document.querySelector('.bs-rd-page-host');
  const kind = cont ? 'continuous' : single ? 'single' : 'none';
  const scroller = cont ?? single;
  let pageEl = null;
  let pageIndex = null;
  if (cont) {
    const view = cont.getBoundingClientRect();
    let best = -1;
    for (const el of cont.querySelectorAll('.bs-rd-continuous-page')) {
      const b = el.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(b.bottom, view.bottom) - Math.max(b.top, view.top));
      if (overlap > best) {
        best = overlap;
        pageEl = el;
        pageIndex = el.getAttribute('data-bs-page-index');
      }
    }
  } else if (single) {
    const surface = single.querySelector('.bs-rd-zoom-surface');
    pageEl = surface?.firstElementChild ?? surface ?? null;
  }
  let client = null;
  if (scroller) {
    const b = scroller.getBoundingClientRect();
    const l = b.left + scroller.clientLeft;
    const t = b.top + scroller.clientTop;
    client = {
      l,
      r: l + scroller.clientWidth,
      t,
      b: t + scroller.clientHeight,
      w: scroller.clientWidth,
      h: scroller.clientHeight,
    };
  }
  const host = document.querySelector('[data-bs-reader-panel]');
  const panelBox = host && !host.hidden ? box(host.querySelector('.bs-rd-panel') ?? host) : null;
  const panelHost = host && !host.hidden ? box(host) : null;
  const d = document.documentElement.dataset;
  const pageBox = box(pageEl);
  return {
    vw: innerWidth,
    vh: innerHeight,
    dpr: devicePixelRatio,
    layout: d.layout ?? null,
    theme: d.theme ?? null,
    kind,
    panelOpen: rd?.getAttribute('data-panel-open') ?? null,
    quiet: rd?.getAttribute('data-quiet') ?? null,
    cols: rd ? getComputedStyle(rd).gridTemplateColumns : null,
    rd: box(rd),
    stage: box(document.querySelector('.bs-rd-stage')),
    client,
    scroll: scroller
      ? {
          top: scroller.scrollTop,
          left: scroller.scrollLeft,
          sw: scroller.scrollWidth,
          cw: scroller.clientWidth,
          sh: scroller.scrollHeight,
          ch: scroller.clientHeight,
        }
      : null,
    page: pageBox,
    pageIndex,
    pageFrac: pageBox && client && pageBox.h > 0 ? (client.t - pageBox.t) / pageBox.h : null,
    panel: panelBox,
    panelHost,
    docOverflow: document.documentElement.scrollWidth - innerWidth,
    zoomLabel: (document.querySelector('.bs-rd-zoom[data-bs-zoom]')?.textContent ?? '').trim(),
    bsPage: d.bsPage ?? null,
    pageInput: document.querySelector('.bs-rd-pgin')?.value ?? null,
  };
};

const round = (n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n);

/** Produces the violation list from three measurements (closed, open, closed again). An empty list = the claims hold. */
function judge({ m0, m1, m2, fit }) {
  const issues = [];
  const eps = 1.5;
  const states = [
    ['kapalı', m0],
    ['açık', m1],
    ['tekrar kapalı', m2],
  ];
  if (m1.panelOpen !== '1' || m1.panel === null) issues.push('panel açılmadı');
  if (m0.panel !== null) issues.push('başlangıçta panel açık');
  if (m2.panel !== null || m2.panelOpen !== '0') issues.push('panel kapanmadı');
  if (m1.panel !== null) {
    if (m1.stage && m1.stage.r > m1.panel.l + 0.5)
      issues.push(`sahne sağ ${round(m1.stage.r)} > panel sol ${round(m1.panel.l)}`);
    if (m1.page && m1.page.r > m1.panel.l + 0.5)
      issues.push(
        `sayfa sağ ${round(m1.page.r)} > panel sol ${round(m1.panel.l)} (panelin altına giriyor)`,
      );
    if (m1.client && m1.client.r > m1.panel.l + 0.5)
      issues.push(`kaydırma kabı sağ ${round(m1.client.r)} > panel sol ${round(m1.panel.l)}`);
  }
  for (const [name, m] of states) {
    if (m.docOverflow > 1) issues.push(`${name}: belge yatay taşma ${m.docOverflow}px`);
    if (!m.page || !m.client) {
      issues.push(`${name}: sayfa/kap bulunamadı (${m.kind})`);
      continue;
    }
    const hOverflow = m.scroll.sw - m.scroll.cw;
    const narrower = m.page.w <= m.client.w + eps;
    if (narrower && m.scroll.left === 0) {
      if (m.page.l < m.client.l - eps)
        issues.push(`${name}: sayfa solda kırpılıyor (${round(m.page.l)} < ${round(m.client.l)})`);
      if (m.page.r > m.client.r + eps)
        issues.push(`${name}: sayfa sağda kırpılıyor (${round(m.page.r)} > ${round(m.client.r)})`);
      const diff = m.page.l - m.client.l - (m.client.r - m.page.r);
      if (Math.abs(diff) > 2)
        issues.push(`${name}: sol/sağ boşluk farkı ${round(diff)}px (ortalı değil)`);
    } else if (!narrower && hOverflow <= 1) {
      issues.push(
        `${name}: sayfa kaptan geniş (${round(m.page.w)} > ${round(m.client.w)}) ama kaydırma yok`,
      );
    }
    if (hOverflow > 1 && fit)
      issues.push(`${name}: sığdırma kipinde yatay kaydırma ${round(hOverflow)}px`);
  }
  // Restore: the original position and scale.
  if (m0.page && m2.page) {
    if (Math.abs(m2.page.w - m0.page.w) > eps)
      issues.push(`kapanınca sayfa genişliği döndü mü: ${round(m0.page.w)} → ${round(m2.page.w)}`);
    if (Math.abs(m2.page.l - m0.page.l) > eps)
      issues.push(`kapanınca sayfa sol konumu: ${round(m0.page.l)} → ${round(m2.page.l)}`);
  }
  if (m2.zoomLabel !== m0.zoomLabel)
    issues.push(`yakınlaştırma etiketi: "${m0.zoomLabel}" → "${m2.zoomLabel}"`);
  // Reading position: the page number and the ratio within the page.
  if (m2.bsPage !== m0.bsPage) issues.push(`okuma sayfası zıpladı: ${m0.bsPage} → ${m2.bsPage}`);
  if (m1.bsPage !== m0.bsPage)
    issues.push(`panel açılınca okuma sayfası zıpladı: ${m0.bsPage} → ${m1.bsPage}`);
  if (m0.kind === 'continuous') {
    if (m2.pageIndex !== m0.pageIndex)
      issues.push(`kapanınca görünen sayfa: ${m0.pageIndex} → ${m2.pageIndex}`);
    if (m0.pageFrac !== null && m2.pageFrac !== null && Math.abs(m2.pageFrac - m0.pageFrac) > 0.03)
      issues.push(
        `kapanınca sayfa içi konum: ${round(m0.pageFrac * 100) / 100} → ${round(m2.pageFrac * 100) / 100}`,
      );
    if (m1.pageIndex !== m0.pageIndex)
      issues.push(`açılınca görünen sayfa: ${m0.pageIndex} → ${m1.pageIndex}`);
    if (m0.pageFrac !== null && m1.pageFrac !== null && Math.abs(m1.pageFrac - m0.pageFrac) > 0.05)
      issues.push(
        `açılınca sayfa içi konum: ${round(m0.pageFrac * 100) / 100} → ${round(m1.pageFrac * 100) / 100}`,
      );
  } else if (m0.scroll && m2.scroll && Math.abs(m2.scroll.top - m0.scroll.top) > 2) {
    issues.push(`kapanınca scrollTop: ${round(m0.scroll.top)} → ${round(m2.scroll.top)}`);
  }
  // Fit: the scale follows the remaining space; the fill ratio should be the same open/closed, the absolute width should have narrowed.
  if (fit === 'width' && m0.page && m1.page && m0.client && m1.client) {
    const fill0 = m0.page.w / m0.client.w;
    const fill1 = m1.page.w / m1.client.w;
    if (Math.abs(fill0 - fill1) > 0.04)
      issues.push(
        `genişliğe sığdır doluluğu: kapalı ${round(fill0 * 100) / 100} açık ${round(fill1 * 100) / 100}`,
      );
    if (m1.client.w < m0.client.w - 1 && m1.page.w > m0.page.w - 1)
      issues.push(
        `kap daraldı (${round(m0.client.w)}→${round(m1.client.w)}) ama sayfa daralmadı (${round(m0.page.w)}→${round(m1.page.w)})`,
      );
  }
  if (fit === 'page' && m1.page && m1.client) {
    if (m1.page.h > m1.client.h + eps)
      issues.push(
        `sayfaya sığdır: sayfa yüksekliği kaptan büyük (${round(m1.page.h)} > ${round(m1.client.h)})`,
      );
  }
  return issues;
}

const compact = (m) =>
  m === null || m.page === null
    ? null
    : {
        layout: m.layout,
        vw: m.vw,
        dpr: m.dpr,
        page: `${round(m.page.l)}..${round(m.page.r)} w=${round(m.page.w)} h=${round(m.page.h)}`,
        client: m.client
          ? `${round(m.client.l)}..${round(m.client.r)} w=${round(m.client.w)}`
          : null,
        panel: m.panel ? `${round(m.panel.l)}..${round(m.panel.r)}` : null,
        cols: m.cols,
        scrollTop: m.scroll ? round(m.scroll.top) : null,
        bsPage: m.bsPage,
        pageIndex: m.pageIndex,
        pageFrac: m.pageFrac === null ? null : Math.round(m.pageFrac * 1000) / 1000,
        zoom: m.zoomLabel,
      };

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe))
    throw new Error(`release exe yok: ${exe} (önce pnpm tauri build --no-bundle)`);
  report.exe = exe.replaceAll(REPO, '<repo>');
  report.exeBytes = fs.statSync(exe).size;
  report.exeSha256Prefix = sha256File(exe).slice(0, 16);

  fs.mkdirSync(CORPUS, { recursive: true });
  if (!fs.existsSync(path.join(CORPUS, LONG_TXT))) {
    execFileSync(
      process.execPath,
      [
        path.join(REPO, 'scripts', 'corpus', 'generate-text.mjs'),
        '--out',
        CORPUS,
        '--profile',
        LONG_TXT,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 },
    );
  }
  for (const { file } of ENGINES) {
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
  const { mask, waitState, waitLibraryReady, libraryCards, shot, openCard, readState } = helpers;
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

  // CDP viewport emulation: the DPR is the real window's DPR (if the machine is at 125% it stays 125%).
  let nativeDpr = 1;
  const setViewport = async (win) => {
    if (emu === null) emu = await P().context().newCDPSession(P());
    await emu.send('Emulation.setDeviceMetricsOverride', {
      width: win.width,
      height: win.height,
      deviceScaleFactor: nativeDpr,
      mobile: false,
    });
    await sleep(350);
  };
  const clearViewport = async () => {
    if (emu === null) return;
    await emu.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    await emu.detach().catch(() => undefined);
    emu = null;
    await sleep(300);
  };

  const measure = () => P().evaluate(MEASURE);
  /** Waits until two consecutive measurements are the same (ResizeObserver redraw + continuous-mode layout). */
  const settle = async (maxMs = 5000) => {
    const end = Date.now() + maxMs;
    let prev = null;
    let stable = 0;
    let last = await measure();
    for (;;) {
      const key = JSON.stringify([
        last.page,
        last.scroll,
        last.panel,
        last.zoomLabel,
        last.pageIndex,
      ]);
      if (key === prev) {
        stable += 1;
        if (stable >= 2) return last;
      } else {
        stable = 0;
        prev = key;
      }
      if (Date.now() > end) return last;
      await sleep(180);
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
    await sleep(1200);
  };
  const gotoPage = async (n) => {
    const input = P().locator('.bs-rd-pgin');
    await input.fill(String(n), { timeout: 8000 });
    await input.press('Enter');
    await waitState(P(), (s) => s.bsPage === String(n), 10_000, `sayfa ${n}`);
    await sleep(500);
  };
  const panelIsOpen = () =>
    P().evaluate(() => {
      const el = document.querySelector('[data-bs-reader-panel]');
      return el !== null && !el.hidden;
    });
  const setPanel = async (open, tab) => {
    if ((await panelIsOpen()) !== open) await clickTool('[data-act="panel"]');
    if (open && tab) {
      await P().locator(`[role="tab"][data-tab="${tab}"]`).first().click({ timeout: 6000 });
      await sleep(400);
    }
  };
  // View mode and fit; false if there is no element (if the engine does not support it).
  const lookChoose = async (value) => {
    await clickTool('[data-act="look"]');
    const item = P().locator(`[data-value="${value}"]`).first();
    const ok = (await item.count()) > 0;
    if (ok) await item.click({ timeout: 6000 });
    await P().keyboard.press('Escape');
    await sleep(700);
    return ok;
  };
  const setMode = async (mode) => {
    const wantKind = mode === 'continuous' ? 'continuous' : 'single';
    let m = await measure();
    if (m.kind !== wantKind) {
      if (!(await lookChoose(wantKind))) return { ok: false, why: `Görünüm'de ${wantKind} yok` };
      m = await settle();
      if (m.kind !== wantKind) return { ok: false, why: `kip ${m.kind}, istenen ${wantKind}` };
    }
    if (mode === 'single-fit-width') {
      if (!(await lookChoose('fit-width'))) return { ok: false, why: 'fit-width yok' };
      await settle();
    } else if (mode === 'single' && wantKind === 'single') {
      await lookChoose('fit-page'); // otherwise silently skipped (text engines)
      await settle();
    }
    return { ok: true };
  };

  const step = async (id, name, fn) => {
    if (ONLY !== null && id !== '00' && id !== '00b' && !ONLY.test(id)) return null;
    const c0 = rec.console.length;
    const r0 = rec.requests.length;
    const p0 = rec.pageErrors.length;
    const entry = { id, name, status: 'fail', note: '' };
    try {
      entry.note = String((await fn()) ?? '');
      entry.status = 'pass';
    } catch (error) {
      entry.status = error?.skip ? 'skip' : 'fail';
      entry.note = mask(error?.message ?? String(error)).slice(0, 600);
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

  const installTrace = () =>
    P().evaluate(() => {
      const host =
        document.querySelector('.bs-rd-continuous') ?? document.querySelector('.bs-rd-page-host');
      if (!host) return;
      window.__tl = [];
      const t0 = performance.now();
      const log = (k) =>
        window.__tl.push([
          Math.round(performance.now() - t0),
          k,
          Math.round(host.scrollTop * 10) / 10,
          host.clientWidth,
          host.clientHeight,
        ]);
      window.__mark = log;
      host.addEventListener('scroll', () => log('scroll'));
      new ResizeObserver(() => log('ro')).observe(host);
      window.addEventListener('resize', () => log('winresize'));
      log('start');
    });
  const mark = (k) => P().evaluate((key) => window.__mark?.(key), k);

  /** A cell: closed -> open (tab) -> closed again; measurement + claim + screenshot. */
  const cell = async ({ id, engine, win, mode, tab, tag }) => {
    const modeSet = await setMode(mode);
    if (!modeSet.ok) throw new SkipStep(modeSet.why);
    const fit =
      mode === 'single-fit-width' || (mode === 'continuous' && engine.fitCapable)
        ? 'width'
        : mode === 'single' && engine.fitCapable
          ? 'page'
          : null;
    await setPanel(false);
    if (TRACE) await installTrace();
    // Descend to the middle of the page: the position jump is measured at a point inside the page, not at the page start (ratio 0).
    await P().evaluate(() => {
      const s =
        document.querySelector('.bs-rd-continuous') ?? document.querySelector('.bs-rd-page-host');
      if (s && s.scrollHeight > s.clientHeight + 50) s.scrollTop += 300;
    });
    await sleep(500);
    const m0 = await settle();
    if (TRACE) await mark('m0');
    const f0 = await snap(`${id}-a-closed`);
    if (TRACE) await mark('open-click');
    await setPanel(true, tab);
    if (TRACE) await mark('opened');
    await sleep(500);
    const m1 = await settle();
    if (TRACE) await mark('m1');
    const f1 = await snap(`${id}-b-open-${tab}`);
    await setPanel(false);
    await sleep(300);
    const m2 = await settle();
    const issues = judge({ m0, m1, m2, fit });
    const trace = TRACE ? await P().evaluate(() => window.__tl ?? []) : undefined;
    let f2 = '';
    if (issues.length > 0) f2 = await snap(`${id}-c-closed-again`);
    report.cells.push({
      id,
      engine: engine.key,
      window: win.id,
      mode,
      tab,
      tag: tag ?? null,
      issues,
      closed: compact(m0),
      open: compact(m1),
      closedAgain: compact(m2),
      trace,
    });
    if (issues.length > 0) throw new Error(`${issues.join(' | ')} [${f0} ${f1} ${f2}]`);
    return `${f1} sayfa ${round(m0.page.w)}→${round(m1.page.w)} (kap ${round(m0.client.w)}→${round(m1.client.w)}), sol ${round(m0.page.l)}→${round(m1.page.l)}, p${m0.bsPage}→${m1.bsPage}→${m2.bsPage}, ${m0.layout}/${m1.layout}, "${m0.zoomLabel}"→"${m1.zoomLabel}"`;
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
      for (const { key, file } of ENGINES) {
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
      const missing = ENGINES.map((e) => e.key).filter((k) => !ids[k]);
      if (missing.length > 0)
        throw new Error(
          `eklenemedi: ${missing
            .map((key) => `${key}${failures[key] ? ` (${failures[key]})` : ''}`)
            .join(', ')}`,
        );
      return `${Object.keys(ids).length} kitap`;
    });

    // ---- Main matrix: engine x window x mode (panel closed -> open -> closed)
    for (const engine of ENGINES) {
      engine.fitCapable = engine.key === 'pdf' || engine.key === 'cbz';
      let opened = false;
      for (const win of engine.narrow ? [...WINDOWS, NARROW] : WINDOWS) {
        for (const mode of engine.modes) {
          const id = `${engine.key}-${win.id}-${mode === 'continuous' ? 'cont' : mode === 'single' ? 'single' : 'fitw'}`;
          await step(
            id,
            `${engine.key} ${win.width}x${win.height} ${mode}: panel kapalı→açık→kapalı`,
            async () => {
              if (!opened) {
                await toLibrary();
                await openBook(ids[engine.key], engine.key);
                if (engine.goto > 1) await gotoPage(engine.goto);
                opened = true;
              }
              await setViewport(win);
              return cell({ id, engine, win, mode, tab: 'notes' });
            },
          );
        }
      }
      // Extra tabs (the content differs): only 1200 continuous.
      for (const extra of engine.extraTabs) {
        const win = WINDOWS[0];
        const id = `${engine.key}-1200-cont-${extra}`;
        await step(id, `${engine.key} 1200x800 sürekli, sekme ${extra}`, async () => {
          await setViewport(win);
          return cell({ id, engine, win, mode: 'continuous', tab: extra, tag: extra });
        });
      }
      await clearViewport();
    }

    // ---- Quiet reading: opening the panel while the toolbar is hidden (PDF continuous, 1200x800)
    await step(
      'q1',
      'sessiz okuma: çubuk gizliyken panel aç/kapa (PDF sürekli, 1200x800)',
      async () => {
        const engine = ENGINES[0];
        await toLibrary();
        await openBook(ids.pdf, 'pdf (sessiz)');
        await gotoPage(engine.goto);
        await setViewport(WINDOWS[0]);
        const set = await setMode('continuous');
        if (!set.ok) throw new SkipStep(set.why);
        const quietWanted = await P().evaluate(() =>
          document.querySelector('.bs-rd')?.getAttribute('data-quiet'),
        );
        // Focus on the page input keeps the bar open (gotoPage leaves focus): release focus, then wait idle.
        await P().evaluate(() => document.activeElement?.blur?.());
        await P().mouse.move(600, 400);
        await P()
          .waitForFunction(() => document.querySelector('.bs-rd[data-quiet="1"]') !== null, null, {
            timeout: 9000,
          })
          .catch(() => undefined);
        await sleep(600);
        const hidden = await P().evaluate(() => {
          const bar = document.querySelector('.bs-rd-bar');
          const b = bar.getBoundingClientRect();
          const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return {
            quiet: document.querySelector('.bs-rd')?.getAttribute('data-quiet') ?? null,
            opacity: getComputedStyle(bar).opacity,
            pointer: getComputedStyle(bar).pointerEvents,
            hitInBar: hit !== null && bar.contains(hit),
            hitTag: hit ? `${hit.tagName}.${String(hit.className).slice(0, 30)}` : null,
          };
        });
        if (hidden.quiet !== '1')
          throw new SkipStep(
            `sessiz kip devreye girmedi (${JSON.stringify(hidden)}; önce ${quietWanted})`,
          );
        const m0 = await settle();
        const f0 = await snap('q1-a-quiet-closed');
        await setPanel(true, 'notes');
        await sleep(500);
        const m1 = await settle();
        const f1 = await snap('q1-b-quiet-open');
        await P().keyboard.press('Escape');
        await sleep(400);
        const m2 = await settle();
        const issues = judge({ m0, m1, m2, fit: 'width' });
        if (hidden.hitInBar) issues.push(`çubuk gizliyken tıklama yutuluyor: ${hidden.hitTag}`);
        report.cells.push({
          id: 'q1',
          issues,
          hidden,
          closed: compact(m0),
          open: compact(m1),
          closedAgain: compact(m2),
        });
        if (issues.length > 0) throw new Error(`${issues.join(' | ')} [${f0} ${f1}]`);
        return `${f1} çubuk gizli opacity=${hidden.opacity} pointer=${hidden.pointer} vuruş=${hidden.hitTag}; sayfa ${round(m0.page.w)}→${round(m1.page.w)}`;
      },
    );

    // ---- Full screen: the real window goes full screen (Fullscreen API); the emulation is turned off, it is always exited
    await step('q2', 'tam ekran: panel aç/kapa (PDF sürekli)', async () => {
      await clearViewport();
      await toLibrary();
      await openBook(ids.pdf, 'pdf (tam ekran)');
      await gotoPage(3);
      let wentFull = false;
      try {
        await clickTool('[data-act="full"]');
        wentFull = await P()
          .waitForFunction(() => document.fullscreenElement !== null, null, { timeout: 4000 })
          .then(
            () => true,
            () => false,
          );
        if (!wentFull) throw new SkipStep('tam ekran kurulamadı (document.fullscreenElement null)');
        await sleep(1500);
        await P().mouse.move(600, 400);
        await sleep(600);
        await setPanel(false);
        const m0 = await settle();
        const f0 = await snap('q2-a-full-closed');
        await setPanel(true, 'notes');
        await sleep(500);
        const m1 = await settle();
        const f1 = await snap('q2-b-full-open');
        await setPanel(false);
        await sleep(300);
        const m2 = await settle();
        const issues = judge({ m0, m1, m2, fit: 'width' });
        report.cells.push({
          id: 'q2',
          issues,
          closed: compact(m0),
          open: compact(m1),
          closedAgain: compact(m2),
        });
        if (issues.length > 0) throw new Error(`${issues.join(' | ')} [${f0} ${f1}]`);
        return `${f1} viewport ${m0.vw}x${m0.vh}; sayfa ${round(m0.page.w)}→${round(m1.page.w)}`;
      } finally {
        if (wentFull) {
          await P()
            .evaluate(() => document.exitFullscreen().catch(() => undefined))
            .catch(() => undefined);
          await sleep(800);
        }
      }
    });

    // ---- Without emulation: the real window's own size (TXT, single page, panel open)
    for (const key of ['txt', 'pdf']) {
      await step(
        `n-${key}-native`,
        `${key} gerçek pencere boyutu (taklitsiz), tek sayfa: panel kapalı→açık→kapalı`,
        async () => {
          await clearViewport();
          const engine = ENGINES.find((e) => e.key === key);
          await toLibrary();
          await openBook(ids[key], `${key} (gerçek pencere)`);
          if (engine.goto > 1) await gotoPage(engine.goto);
          const vp = await P().evaluate(() => `${innerWidth}x${innerHeight}@${devicePixelRatio}`);
          const out = await cell({
            id: `n-${key}-native`,
            engine,
            win: { id: 'native' },
            mode: 'single',
            tab: 'notes',
            tag: `native ${vp}`,
          });
          return `viewport ${vp}; ${out}`;
        },
      );
    }

    // ---- Theme/language sweep (1200x800; panel open/closed screenshots)
    const looks = [
      ['smithy-night', 'tr'],
      ['minimal-light', 'en'],
      ['minimal-dark', 'tr'],
    ];
    for (const [theme, lang] of looks) {
      await step(
        `t-${theme}-${lang}`,
        `tema ${theme}/${lang}: PDF sürekli + TXT tek sayfa, panel açık`,
        async () => {
          await clearViewport();
          await toLibrary();
          await P().evaluate(
            ([th, lg]) => {
              localStorage.setItem('bs.theme', th);
              localStorage.setItem('bs.lang', lg);
            },
            [theme, lang],
          );
          await P().reload();
          await waitLibraryReady(P(), 30_000);
          await sleep(500);
          await setViewport(WINDOWS[0]);
          const out = [];
          for (const [key, mode, tab] of [
            ['pdf', 'continuous', 'notes'],
            ['txt', 'single', 'notes'],
            ['epub', 'single', 'toc'],
          ]) {
            await toLibrary();
            await openBook(ids[key], `${key} ${theme}`);
            const engine = ENGINES.find((e) => e.key === key);
            if (engine.goto > 1) await gotoPage(engine.goto);
            await setViewport(WINDOWS[0]);
            const id = `t-${theme}-${lang}-${key}`;
            out.push(
              await cell({ id, engine, win: WINDOWS[0], mode, tab, tag: `${theme}/${lang}` }),
            );
          }
          return out.length > 0 ? `${out.length} hücre; ${out[0]}` : '';
        },
      );
    }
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
} catch (error) {
  console.error(`HATA: ${error?.message ?? error}`);
  process.exitCode = 1;
  writeReport();
} finally {
  lock.release();
}
