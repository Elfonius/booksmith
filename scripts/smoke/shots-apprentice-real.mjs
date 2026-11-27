#!/usr/bin/env node
// Real-exe Apprentice end-to-end run: the Notebook screen, the Settings > Apprentice provider setting, the Apprentice chat
// panel in the reader and the spoiler-bound feed. It only produces evidence; it does not touch product code.
// Usage: node scripts/smoke/shots-apprentice-real.mjs   (pnpm shots:apprentice)
// Prerequisite: `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Network: ONLY 127.0.0.1 (scripts/smoke/fake-provider.mjs, the fake server this script opens). No real key;
// the key is synthetic (`sk-synthetic-AAAA1111`) and is meaningful only to the fake server.
// Input: a synthetic TXT corpus (generate-text.mjs + a page-marked TXT written by this script). No personal files.
// Output: BS_SHOT_OUT (default %TEMP%\bs-apprentice-real\out): NN-*.png and report.json.
// Data is isolated (APPDATA/LOCALAPPDATA in a temporary directory); CDP only on 127.0.0.1. A failed step is skipped and the run
// continues; the exe is closed in every case. The Credential Manager entry (BookSmith/ai/<id>) is cleaned up at the end of the run.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startFakeProvider } from './fake-provider.mjs';
import { createHelpers, ipcInvoke, refreshLibrary } from './helpers.mjs';
import { countIpcRequestsSince, externalRequests, sleep } from './pure.mjs';
import {
  acquireExeLock,
  appProcessCount,
  closeSession,
  findFreePort,
  launchSession,
  resolveExe,
  testEnv,
} from './session.mjs';
import { wakePointer, withViewport } from './steps/_u-page.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = path.join(os.tmpdir(), 'bs-apprentice-real');
const CORPUS = path.resolve(process.env.BS_SHOT_CORPUS ?? path.join(ROOT, 'corpus'));
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const REPORT_FILE = path.join(OUT, 'report.json');

const SYNTH_KEY = 'sk-synthetic-AAAA1111';
const KEY_NEEDLE = 'AAAA1111';
const PAGES = 12;
const PAGE_FILE = 'synthetic-apprentice-pages.txt';
const TR_FILE = 'synthetic-text-tr.txt';

const sha256File = (file) =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sha4 = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 4);

/** A page-marked synthetic TXT: each paragraph ~1.7 thousand characters, the engine prints one paragraph per page. */
function pagedText() {
  const body = (k) => {
    const sentences = [];
    for (let i = 1; i <= 20; i += 1) {
      sentences.push(
        `Lantern ${k}-${i} burned beside the quiet harbour of chapter ${k}, and the keeper counted ${k * 10 + i} copper rings on the ${['north', 'south', 'east', 'west'][i % 4]} wall.`,
      );
    }
    return `ZQPAGE${k}ZQ ${sentences.join(' ')}`;
  };
  return `${Array.from({ length: PAGES }, (_, i) => body(i + 1)).join('\n\n')}\n`;
}

/** The `BookSmith/ai/` target names from `cmdkey /list` (target name only; the secret is not in the cmdkey output). */
function credentialTargets() {
  try {
    const out = execFileSync('cmdkey.exe', ['/list'], {
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out
      .split(/\r?\n/)
      .map((line) => /(BookSmith\/ai\/[A-Za-z0-9_-]+)/.exec(line)?.[1])
      .filter(Boolean);
  } catch (error) {
    throw new Error(`cmdkey okunamadı: ${String(error?.message ?? error).slice(0, 120)}`);
  }
}

/** Searches all files in a directory for `needles` (UTF-8 and UTF-16LE); returns only the path and the match count. */
function scanTree(dir, needles) {
  const patterns = needles.flatMap((n) => [Buffer.from(n, 'utf8'), Buffer.from(n, 'utf16le')]);
  const result = { files: 0, bytes: 0, unreadable: 0, hits: [] };
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      result.unreadable += 1;
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      try {
        const data = fs.readFileSync(full);
        result.files += 1;
        result.bytes += data.length;
        for (const p of patterns) {
          if (data.includes(p)) {
            result.hits.push(path.relative(dir, full));
            break;
          }
        }
      } catch {
        result.unreadable += 1;
      }
    }
  };
  walk(dir);
  return result;
}

const report = {
  startedAt: new Date().toISOString(),
  exe: null,
  exeBytes: null,
  exeSha256Prefix: null,
  steps: [],
  claims: {},
  fakeServerFinal: null,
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

function claim(condition, message) {
  if (!condition) throw new Error(`İDDİA BOZUK: ${message}`);
}

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe))
    throw new Error(`release exe yok: ${exe} (önce pnpm tauri build --no-bundle)`);
  report.exe = exe.replaceAll(REPO, '<repo>');
  report.exeBytes = fs.statSync(exe).size;
  report.exeSha256Prefix = sha256File(exe).slice(0, 16);

  // Synthetic corpus: Turkish TXT (generate-text.mjs) + page-marked TXT (this script).
  fs.mkdirSync(CORPUS, { recursive: true });
  if (!fs.existsSync(path.join(CORPUS, TR_FILE))) {
    execFileSync(
      process.execPath,
      [
        path.join(REPO, 'scripts', 'corpus', 'generate-text.mjs'),
        '--out',
        CORPUS,
        '--profile',
        TR_FILE,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 },
    );
  }
  fs.writeFileSync(path.join(CORPUS, PAGE_FILE), pagedText(), 'utf8');

  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (name.endsWith('.png') || name === 'report.json') fs.rmSync(path.join(OUT, name));
  }
  const appData = path.join(WORK, 'AppData', 'Roaming');
  const localAppData = path.join(WORK, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // The shared test root for the test hook (`test_register_book`).
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { corpus: CORPUS },
    ),
  };

  const fake = await startFakeProvider();
  const targetsBefore = new Set(credentialTargets());

  const helpers = createHelpers({ shotDir: OUT, repo: REPO });
  const { mask, waitState, waitLibraryReady, libraryCards, shot, openCard, readState } = helpers;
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

  // Side menu 4+1; Workshop/Statistics are tabs of Room, Notes/Bookmarks/Notebook pages are tabs of Notebook.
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
    await P().locator(`[data-nav="${navKey}"]`).first().click({ timeout: 8000 });
    if (tab !== null) {
      await P().locator(`[role="tab"][data-tab="${tab}"]`).first().click({ timeout: 8000 });
    }
    await P().waitForFunction((v) => location.search.includes(`view=${v}`), view, {
      timeout: 8000,
    });
    await sleep(700);
  };

  const toLibrary = async () => {
    await wakePointer(P());
    const back = P().locator('[data-bs-library]');
    if ((await back.count()) > 0) await back.first().click({ timeout: 8000 });
    else await P().locator('[data-nav="library"]').first().click({ timeout: 8000 });
    await waitLibraryReady(P());
  };

  const addFile = async (file) => {
    const before = new Set((await libraryCards(P())).map((c) => c.id));
    const grant = await ipcInvoke(P(), 'test_register_book', { path: path.join(CORPUS, file) });
    await ipcInvoke(P(), 'open_picked_path', { grant });
    await refreshLibrary(P());
    await waitLibraryReady(P());
    const fresh = (await libraryCards(P())).find((c) => !before.has(c.id));
    if (!fresh) throw new Error(`kitap eklenemedi: ${file}`);
    return fresh.id;
  };

  const setLook = async (theme, lang) => {
    // Reload is done in the library (so that it does not cut an in-flight IPC and produce a false warning).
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
    await sleep(400);
  };

  const openBook = async (id) => {
    await openCard(P(), id);
    await waitState(P(), (s) => s.bsBook === id && s.bsPage !== null, 25_000, 'kitap açılışı');
    await sleep(900);
  };

  const gotoPage = async (n) => {
    const input = P().locator('.bs-rd-pgin');
    await input.fill(String(n), { timeout: 8000 });
    await input.press('Enter');
    await waitState(P(), (s) => s.bsPage === String(n), 10_000, `sayfa ${n}`);
    await sleep(350);
  };

  /** Really reads consecutive pages and waits for the progress record to reach the target page. */
  const readUpTo = async (n) => {
    for (let p = 1; p <= n; p += 1) await gotoPage(p);
    await waitState(P(), (s) => s.progressPage === String(n), 15_000, `ilerleme ${n}`);
  };

  const openPanelTab = async () => {
    await wakePointer(P());
    const tab = P().locator('[role="tab"][data-tab="apprentice"]');
    if ((await tab.count()) === 0 || !(await tab.first().isVisible())) {
      await P().locator('[data-act="panel"]').first().click({ timeout: 8000 });
      await sleep(400);
    }
    await P().locator('[role="tab"][data-tab="apprentice"]').first().click({ timeout: 8000 });
    await P().locator('[data-bs-cirak-panel]').waitFor({ state: 'visible', timeout: 8000 });
    await sleep(500);
  };

  const ask = async (question) => {
    const box = P().locator('#bs-rd-cirak-input');
    await box.fill(question);
    await box.press('Enter');
  };

  const lastAnswer = () => P().locator('.bs-rd-cirak-msg[data-role="apprentice"]').last();

  /** Mascot pose: the `data-pose` value of the first `.bs-mascot` inside `scope`; `null` if none. */
  const mascotPose = async (scope) => {
    const node = P().locator(`${scope} .bs-mascot`).first();
    return (await node.count()) === 0 ? null : node.getAttribute('data-pose');
  };

  /** Is the mascot crisp? Whole-multiple scale (box device pixels / 64 is an integer), pixelated, decorative (aria-hidden, alt=""). */
  const mascotCrisp = async (scope) =>
    P()
      .locator(`${scope} .bs-mascot`)
      .first()
      .evaluate((box) => {
        const img = box.querySelector('img');
        const dpr = window.devicePixelRatio || 1;
        const device = img.getBoundingClientRect().width * dpr;
        const k = device / 64;
        return {
          k: Math.round(k * 1000) / 1000,
          integer: Math.abs(k - Math.round(k)) < 0.01 && Math.round(k) >= 1,
          pixelated: getComputedStyle(img).imageRendering === 'pixelated',
          decorative: box.getAttribute('aria-hidden') === 'true' && img.getAttribute('alt') === '',
          loaded: img.complete && img.naturalWidth === 64,
          dpr,
        };
      });

  const settingsTab = async (tab = 'cirak') => {
    // There is no sidebar in the reader: go back to the library first.
    if ((await P().locator('[data-bs-library]').count()) > 0) await toLibrary();
    // Settings opens from the sidebar's "Personalize" panel > "All settings" (there is no data-nav button).
    await wakePointer(P());
    await P().locator('.bs-pers').first().click({ timeout: 8000 });
    await P().locator('[data-bs-all-settings]').click({ timeout: 8000 });
    await P().waitForFunction(() => location.search.includes('view=settings'), null, {
      timeout: 8000,
    });
    await sleep(600);
    await wakePointer(P());
    await P().locator(`.bs-se-tab[data-tab="${tab}"]`).click({ timeout: 8000 });
    await P()
      .locator(`#bs-se-panel[aria-labelledby="bs-se-tab-${tab}"]`)
      .waitFor({ state: 'visible', timeout: 8000 });
    await sleep(600);
  };

  const apprenticeSwitch = () =>
    P()
      .locator('#bs-se-panel')
      .getByRole('switch', { name: /Apprentice \(AI\)|Çırak \(yapay zekâ\)/ });

  const setApprentice = async (want) => {
    const sw = apprenticeSwitch();
    await sw.waitFor({ state: 'visible', timeout: 8000 });
    const now = (await sw.getAttribute('aria-checked')) === 'true';
    if (now !== want) await sw.click({ timeout: 8000 });
    await P().waitForFunction(
      (w) =>
        Array.from(document.querySelectorAll('#bs-se-panel [role="switch"]')).some(
          (el) =>
            el.getAttribute('aria-checked') === String(w) &&
            !el.hasAttribute('disabled') &&
            el.getAttribute('aria-disabled') !== 'true',
        ),
      want,
      { timeout: 8000 },
    );
    await sleep(700);
  };

  /** Verifies that the key is not present in the DOM (HTML, text, form values). */
  const noKeyInDom = async (where) => {
    const dom = await P().evaluate((needle) => {
      const values = Array.from(document.querySelectorAll('input, textarea')).map((el) => el.value);
      return {
        html: document.documentElement.outerHTML.includes(needle),
        text: document.body.innerText.includes(needle),
        values: values.some((v) => String(v).includes(needle)),
        ls: Object.keys(localStorage).some((k) => (localStorage.getItem(k) ?? '').includes(needle)),
      };
    }, KEY_NEEDLE);
    claim(
      !dom.html && !dom.text && !dom.values && !dom.ls,
      `anahtar DOM'da görünüyor (${where}): ${JSON.stringify(dom)}`,
    );
  };

  const state = { bookId: null, trId: null, providerId: null, targetCreated: null };
  const stat = () => fake.stats();

  // BS_SHOT_ONLY=h (comma-separated prefixes): only these step ids run ('00' startup always); for a short evidence run.
  const only = (process.env.BS_SHOT_ONLY ?? '').split(',').filter(Boolean);
  const step = async (id, name, fn) => {
    if (only.length > 0 && id !== '00' && !only.some((prefix) => id.startsWith(prefix)))
      return null;
    const c0 = rec.console.length;
    const r0 = rec.requests.length;
    const p0 = rec.pageErrors.length;
    const entry = { id, name, status: 'fail', note: '' };
    try {
      entry.note = String((await fn()) ?? '');
      entry.status = 'pass';
    } catch (error) {
      entry.status = error?.skip ? 'skip' : 'fail';
      entry.note = mask(error?.message ?? String(error)).slice(0, 1200);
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
  const needBook = () => {
    if (state.bookId === null) throw new SkipStep('sayfa işaretli kitap yok (önceki adım)');
  };
  const needProvider = () => {
    if (state.providerId === null) throw new SkipStep('sağlayıcı yok (önceki adım)');
  };

  try {
    await step(
      '00',
      'exe açılışı (izole veri), smithy-day, EN; sahte sağlayıcı yalnız 127.0.0.1',
      async () => {
        await launch('main');
        await waitLibraryReady(P(), 30_000);
        await setLook('smithy-day', 'en');
        claim(fake.host === '127.0.0.1', 'sahte sunucu loopback değil');
        return `viewport ${await P().evaluate(() => `${innerWidth}x${innerHeight}`)}; sahte sunucu ${fake.url}`;
      },
    );

    // a) Notebook screen: empty; after a book is added there is still no book page; Settings > Apprentice off; 0 requests.
    await step('a1', 'Defter ekranı (kitapsız, boş durum)', async () => {
      await goNav('notebook', 'notebook');
      const invite = await P().locator('.bs-nb-invite').count();
      const items = await P().locator('.bs-nb-item').count();
      const article = await P().locator('.bs-nb-page').count();
      claim(
        invite > 0 && items === 0 && article === 0,
        `beklenen boş durum: invite=${invite} item=${items} page=${article}`,
      );
      return `${await snap('a1-notebook-empty')} invite=${invite}`;
    });
    await step(
      'a2',
      'Kütüphaneye TXT ekle (generate-text.mjs çıktısı) → Defter hâlâ boş',
      async () => {
        await toLibrary();
        state.trId = await addFile(TR_FILE);
        await goNav('notebook', 'notebook');
        const items = await P().locator('.bs-nb-item').count();
        const article = await P().locator('.bs-nb-page').count();
        claim(
          items === 0 && article === 0,
          `kitap eklemek Defter sayfası üretmemeli: item=${items} page=${article}`,
        );
        return `${await snap('a2-notebook-after-add')} item=${items}`;
      },
    );
    await step(
      'a3',
      'Ayarlar > Çırak: iki anahtar, Çırak KAPALI; KAPALIYKEN sahte sunucuya 0 istek',
      async () => {
        await settingsTab();
        // The "Local semantic search — Not available in this version." row was removed
        // from Settings > Apprentice (a feature that is not built is not shown).
        // The two remaining switches: Notebook (fixed, disabled) + Apprentice.
        const switches = await P().locator('#bs-se-panel [role="switch"]').count();
        const checked = await apprenticeSwitch().getAttribute('aria-checked');
        claim(switches === 2, `iki anahtar beklenir, ${switches}`);
        claim(checked === 'false', `Çırak başlangıçta kapalı olmalı: ${checked}`);
        claim(
          (await P().locator('.bs-se-prov-form, .bs-se-prov-card, .bs-se-prov-empty').count()) ===
            0,
          'kapalıyken sağlayıcı bölümü görünmemeli',
        );
        await sleep(1500);
        const s = stat();
        claim(s.total === 0, `kapalıyken sahte sunucuya istek geldi: ${s.total}`);
        return `${await snap('a3-settings-cirak-off')} switches=${switches} istek=${s.total}`;
      },
    );

    // b) Turn the Apprentice on, add a provider, save, test the connection.
    await step('b1', "Çırak'ı aç → boş sağlayıcı durumu", async () => {
      await setApprentice(true);
      claim(
        (await P().locator('.bs-se-prov-empty').count()) === 1,
        'sağlayıcı boş durumu görünmeli',
      );
      claim(stat().total === 0, 'açmak ağ isteği üretmemeli');
      return snap('b1-settings-cirak-on-empty');
    });
    await step(
      'b2',
      'Sağlayıcı ekle (OpenAI-uyumlu, 127.0.0.1, test-model, sentetik anahtar) + kaydet',
      async () => {
        const panel = P().locator('#bs-se-panel');
        await panel
          .getByRole('button', { name: /Add a provider|Sağlayıcı ekle/ })
          .first()
          .click({ timeout: 8000 });
        const form = panel.locator('form.bs-se-prov-form');
        await form.waitFor({ state: 'visible', timeout: 8000 });
        // First view: only the preset cards; without a preset selected there is no Save/Test.
        claim(
          (await form.getByRole('button', { name: /^(Save|Kaydet)$/ }).count()) === 0,
          'hazır ayar seçilmeden Kaydet görünmemeli',
        );
        claim(
          (await form.locator('.bs-se-preset').count()) === 9,
          'dokuz hazır ayar kartı beklenir (OpenCode Go dahil)',
        );
        await snap('b2a-provider-presets');
        // Cloud card: the key field is visible, Advanced is closed (for the screenshot); then continue with "Other".
        await form.locator('.bs-se-preset[data-value="openai"]').click({ timeout: 8000 });
        await sleep(300);
        claim(
          (await form.getByLabel(/^API key$|^API anahtarı$/).count()) === 1,
          'bulut kartında anahtar alanı görünmeli',
        );
        await snap('b2b-provider-preset-cloud');
        await form.getByRole('radio', { name: /^(Other|Diğer)/ }).click({ timeout: 8000 });
        await sleep(300);
        await form.getByLabel(/^(Name|Ad)$/).fill('Fake local');
        await form.getByLabel(/^(Base URL|Taban URL)$/).fill(fake.url);
        await form.getByLabel(/^Model$/).fill('test-model');
        // The fake server is on a local address: the key field comes hidden; for a local server with a key it is opened with a button.
        claim(
          (await form.getByLabel(/^API key$|^API anahtarı$/).count()) === 0,
          'yerel adreste anahtar alanı gizli olmalı',
        );
        await form
          .getByRole('button', { name: /My server needs a key|Sunucum anahtar istiyor/ })
          .click({ timeout: 8000 });
        await form.getByLabel(/^API key$|^API anahtarı$/).fill(SYNTH_KEY);
        await snap('b2-provider-form-filled');
        await form.getByRole('button', { name: /^(Save|Kaydet)$/ }).click({ timeout: 8000 });
        const card = panel.locator('.bs-se-prov-card').first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        await sleep(500);
        const keyText = (await card.locator('.bs-se-prov-key').innerText()).trim();
        claim(
          /1111/.test(keyText) && !keyText.includes('AAAA'),
          `maskeli son 4 beklenir: "${keyText}"`,
        );
        claim(
          (await card.locator('.bs-se-prov-key').getAttribute('data-present')) === 'true',
          'anahtar var işareti',
        );
        claim(
          (await card.locator('.bs-se-prov-badge').getAttribute('data-net')) === 'local',
          'ağ sınıfı local olmalı',
        );
        await noKeyInDom('kayıttan sonra');
        const list = await P().evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('ai_provider_list'),
        );
        claim(list.length === 1, `tek sağlayıcı beklenir: ${list.length}`);
        state.providerId = list[0].profile.id;
        const targets = credentialTargets().filter((t) => !targetsBefore.has(t));
        claim(
          targets.length === 1 && targets[0] === `BookSmith/ai/${state.providerId}`,
          `Credential Manager yeni girdisi: ${JSON.stringify(targets)}`,
        );
        state.targetCreated = targets[0];
        claim(stat().total === 0, 'kayıt ağ isteği üretmemeli');
        return `${await snap('b2-provider-card')} anahtar "${keyText}", CM girdisi ${targets[0]}`;
      },
    );
    await step('b3', "Bağlantıyı dene → başarılı; anahtar DOM'da yok", async () => {
      needProvider();
      const panel = P().locator('#bs-se-panel');
      await panel
        .locator('.bs-se-prov-card')
        .first()
        .getByRole('button', { name: /^(Edit|Düzenle)$/ })
        .click({ timeout: 8000 });
      const form = panel.locator('form.bs-se-prov-form');
      await form.waitFor({ state: 'visible', timeout: 8000 });
      await form
        .getByRole('button', { name: /^(Test connection|Bağlantıyı dene)$/ })
        .click({ timeout: 8000 });
      const note = form
        .locator('.bs-mi-note[role="status"]')
        .filter({ hasText: /Connected|Bağlandı/ })
        .first();
      await note.waitFor({ state: 'visible', timeout: 15_000 });
      const text = (await note.innerText()).trim();
      await noKeyInDom('bağlantı testinden sonra');
      const s = stat();
      const last = s.requests.at(-1);
      claim(
        s.total === 1 && s.test === 1,
        `bir test isteği beklenir: total=${s.total} test=${s.test}`,
      );
      claim(
        last.hasAuth && last.keyHash4 === sha4(SYNTH_KEY),
        'Authorization sentetik anahtarla gitmeli',
      );
      claim(
        last.path === '/v1/chat/completions' && last.model === 'test-model',
        `yol/model: ${last.path} ${last.model}`,
      );
      claim(last.bookChars === 0, 'bağlantı testi kitap metni taşımamalı');
      await note.scrollIntoViewIfNeeded();
      return `${await snap('b3-provider-tested')} not="${text}" istek: ${last.bodyBytes} B, auth=${last.hasAuth}`;
    });
    await step('b4', 'Formu kapat (İptal)', async () => {
      const form = P().locator('#bs-se-panel form.bs-se-prov-form');
      if ((await form.count()) > 0) {
        await form
          .getByRole('button', { name: /^(Cancel|Vazgeç|İptal)$/ })
          .click({ timeout: 8000 });
        await sleep(400);
      }
      return '';
    });

    // c) Page-marked book: read, panel, question, source chip, spoiler bound.
    await step('c1', 'Sentetik sayfa işaretli TXT ekle ve aç', async () => {
      await toLibrary();
      state.bookId = await addFile(PAGE_FILE);
      await openBook(state.bookId);
      const st = await readState(P());
      return `sayfa ${st.bsPage}/${st.bsPages}`;
    });
    await step(
      'c2',
      'Sayfa 1..5 oku (ilerleme kaydı), panel > Çırak sekmesi + bağlam önizleme satırı',
      async () => {
        needBook();
        const st0 = await readState(P());
        claim(Number(st0.bsPages) >= 8, `en az 8 sayfa beklenir: ${st0.bsPages}`);
        await readUpTo(5);
        await openPanelTab();
        const ctx = P().locator('[data-bs-cirak-context]');
        await ctx.waitFor({ state: 'visible', timeout: 10_000 });
        const line = (await ctx.innerText()).trim();
        claim(
          /5/.test(line) && /Fake local/.test(line),
          `bağlam satırı sayfa 5 + sağlayıcı adı: "${line}"`,
        );
        claim(
          (await mascotPose('.bs-mascot-greet')) === 'idle',
          'boş panelde selam yanında idle maskot beklenir',
        );
        return `${await snap('c2-panel-cirak-context')} bağlam: "${line}"; maskot idle`;
      },
    );
    await step(
      'c3',
      'Soru sor → kaynaklı cevap + kaynak çipi; gövdede sayfa 5 ±1, en ileri okunan sayfa (5) ötesi YOK (spoiler sınırı)',
      async () => {
        needBook();
        fake.reset();
        await ask('What do the keeper and the lanterns do?');
        await lastAnswer()
          .locator('.bs-rd-cirak-text')
          .first()
          .waitFor({ state: 'visible', timeout: 30_000 });
        claim(
          (await mascotPose('.bs-rd-cirak-who')) === 'speaking',
          `yanıt geldiğinde speaking maskot beklenir: ${await mascotPose('.bs-rd-cirak-who')}`,
        );
        const text = (await lastAnswer().locator('.bs-rd-cirak-text').first().innerText()).trim();
        const chips = await lastAnswer().locator('.bs-rd-cirak-cite').count();
        claim(chips >= 1, 'en az bir kaynak çipi');
        const s = stat();
        claim(s.chat === 1, `bir sohbet isteği beklenir: ${s.chat}`);
        const r = s.requests.find((x) => x.kind === 'chat');
        claim(
          JSON.stringify(r.pageMarkers) === '[4,5]',
          `gövdede sayfa 5 ±1 (4,5) olmalı; okunmamış sayfa 6 ve ötesi olmamalı (spoiler sınırı): ${JSON.stringify(r.pageMarkers)}`,
        );
        claim(
          r.positions.every((p) => /\b[45]\b/.test(p)),
          `her kaynak konumu 4 veya 5 sayfasını anmalı: ${JSON.stringify(r.positions)}`,
        );
        claim(r.hasAuth && r.keyHash4 === sha4(SYNTH_KEY), 'Authorization sentetik anahtar');
        claim(r.bookChars > 500 && r.bookChars < 12_000, `kitap metni boyutu: ${r.bookChars}`);
        await noKeyInDom('cevaptan sonra');
        return `${await snap('c3-answer-chip')} çip=${chips}, metin="${text.slice(0, 80)}", gövde ${r.bodyBytes} B, kitap ${r.bookChars} kar, işaretler ${JSON.stringify(r.pageMarkers)}`;
      },
    );
    await step('c4', "Çipe tıkla → sayfa 2'den alıntılanan kaynak sayfasına gider", async () => {
      needBook();
      await gotoPage(2);
      const before = (await readState(P())).bsPage;
      await wakePointer(P());
      const chip = lastAnswer().locator('.bs-rd-cirak-cite').first();
      const label = (await chip.locator('.bs-rd-cirak-cite-loc').innerText()).trim();
      const pageMatch = /(\d+)/.exec(label);
      claim(pageMatch !== null, `çip etiketinden sayfa numarası okunmalı: "${label}"`);
      const target = Number(pageMatch[1]);
      claim(
        target === 4 || target === 5,
        `çip hedefi 4 veya 5 olmalı: ${target} (etiket "${label}")`,
      );
      claim(target !== 2, `çip hedefi tıklandığı sayfa 2 olmamalı: ${target}`);
      await chip.click({ timeout: 8000 });
      await waitState(P(), (s) => s.bsPage === String(target), 10_000, 'çip sonrası sayfa');
      return `sayfa ${before} → ${target} (çip "${label}"); ${await snap('c4-after-chip-click')}`;
    });
    // The [n] markers are a superscript button; a single chip for the same source (panel layout).
    await step(
      'c4b',
      "[n] üst simgesi düğme; aynı kaynak tek çip; tıklayınca sayfa 2'den alıntılanan sayfaya gider",
      async () => {
        needBook();
        await gotoPage(2);
        const meta = await lastAnswer().evaluate((li) => {
          const marks = Array.from(
            li.querySelectorAll('sup.bs-rd-cirak-sup > button.bs-rd-cirak-mark'),
          );
          const chips = Array.from(li.querySelectorAll('.bs-rd-cirak-cite'));
          const rawBracket =
            (li.querySelector('.bs-rd-cirak-text')?.textContent ?? '').match(/\[\d+\]/g) ?? [];
          const firstMark = marks[0];
          const describedChip = firstMark
            ? chips.find((c) => c.id === firstMark.getAttribute('aria-describedby'))
            : undefined;
          return {
            marks: marks.length,
            markNums: marks.map((m) => m.textContent),
            chips: chips.length,
            describedByChip: marks.every((m) =>
              chips.some((c) => c.id === m.getAttribute('aria-describedby')),
            ),
            describedLocator:
              describedChip?.querySelector('.bs-rd-cirak-cite-loc')?.textContent ?? '',
            rawBracket: rawBracket.length,
          };
        });
        claim(meta.marks >= 1, `en az bir üst simge düğmesi: ${JSON.stringify(meta)}`);
        claim(meta.rawBracket === 0, `çözümlenmiş [n] düz metin kalmamalı: ${meta.rawBracket}`);
        claim(meta.chips === 1, `aynı kaynak için tek çip beklenir: ${meta.chips}`);
        claim(meta.describedByChip, 'üst simge aria-describedby çipe işaret etmeli');
        const pageMatch = /(\d+)/.exec(meta.describedLocator);
        claim(
          pageMatch !== null,
          `üst simgenin bağlı olduğu çip etiketinden sayfa numarası okunmalı: "${meta.describedLocator}"`,
        );
        const target = Number(pageMatch[1]);
        claim(
          target === 4 || target === 5,
          `üst simge hedefi 4 veya 5 olmalı: ${target} (etiket "${meta.describedLocator}")`,
        );
        claim(target !== 2, `üst simge hedefi tıklandığı sayfa 2 olmamalı: ${target}`);
        await wakePointer(P());
        const mark = lastAnswer().locator('button.bs-rd-cirak-mark').first();
        // The button box was collapsing to 9.9x0 px (sup `line-height: 0` was inherited); it must be a real click target.
        const hit = await mark.boundingBox();
        claim(
          hit !== null && hit.height >= 8 && hit.width >= 6,
          `üst simge tıklama alanı: ${JSON.stringify(hit)}`,
        );
        try {
          await mark.click({ timeout: 8000 });
        } catch (error) {
          const geo = await mark.evaluate((el) => {
            const b = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
            return {
              box: [b.left, b.top, b.width, b.height].map((n) => Math.round(n * 10) / 10),
              vis: s.visibility,
              disp: s.display,
              pe: s.pointerEvents,
              hit: hit ? `${hit.tagName}.${String(hit.className).slice(0, 40)}` : null,
              inView: document.contains(el),
            };
          });
          await snap('c4b-click-failed');
          throw new Error(
            `üst simge tıklanamadı ${JSON.stringify(geo)}: ${String(error?.message ?? error)
              .split('\n')
              .slice(0, 1)} ${String(error?.message ?? error).slice(-260)}`,
          );
        }
        await waitState(P(), (s) => s.bsPage === String(target), 10_000, 'üst simge sonrası sayfa');
        return `${await snap('c4b-after-sup-click')} üst simge=${meta.marks} (${meta.markNums.join(',')}), çip=${meta.chips}, hedef sayfa ${target} (etiket "${meta.describedLocator}"), tıklama alanı ${Math.round(hit.width * 10) / 10}×${Math.round(hit.height * 10) / 10} px`;
      },
    );
    await step(
      'c5',
      "Spoiler sınırı: sayfa 2'de sor: gövde sayfa 1–3 (okunmuş komşular), doğrudan ai_complete ord=11 reddi",
      async () => {
        needBook();
        await gotoPage(2);
        fake.reset();
        await ask('Which lantern is mentioned here?');
        for (let i = 0; i < 150 && stat().chat < 1; i += 1) await sleep(200);
        await sleep(1500);
        const s = stat();
        const r = s.requests.find((x) => x.kind === 'chat');
        claim(
          JSON.stringify(r.pageMarkers) === '[1,2,3]',
          `sayfa 2'de gövde okunmuş komşularla 1–3 olmalı (en ileri sayfa 5 ötesi YOK): ${JSON.stringify(r.pageMarkers)}`,
        );
        // A direct call that bypasses the frontend: ord=11 (page 12) is beyond furthest_read -> ai-spoiler-bound, no request goes out.
        const before = stat().total;
        const conversationId = crypto.randomUUID();
        const verdict = await P().evaluate(
          async ([bookId, providerId, conversation]) => {
            try {
              await window.__TAURI_INTERNALS__.invoke('ai_complete', {
                request: {
                  request_id: `probe-${Date.now()}`,
                  conversation_id: conversation,
                  provider_id: providerId,
                  system: null,
                  messages: [{ role: 'user', content: 'What is on the last page?' }],
                  context: [
                    {
                      book_id: bookId,
                      ord: 11,
                      locator: 'p. 12',
                      text: 'ZQPAGE12ZQ spoiler probe',
                    },
                  ],
                  max_tokens: null,
                  temperature: null,
                },
              });
              return { ok: true };
            } catch (e) {
              return { ok: false, code: e?.code ?? String(e) };
            }
          },
          [state.bookId, state.providerId, conversationId],
        );
        claim(
          verdict.ok === false && verdict.code === 'ai-spoiler-bound',
          `ai-spoiler-bound beklenir: ${JSON.stringify(verdict)}`,
        );
        claim(stat().total === before, 'reddedilen bağlam sahte sunucuya gitmemeli');
        return `${await snap('c5-page2-answer')} sayfa2 işaretleri ${JSON.stringify(r.pageMarkers)}; ord=11 → ${verdict.code}`;
      },
    );

    // d) 401 and a delayed answer + Stop.
    await step(
      'd1',
      '401 modu: sakin "anahtar reddedildi" iletisi; ham gövde/anahtar ekranda YOK',
      async () => {
        needBook();
        fake.setMode('unauthorized');
        await ask('What is the keeper counting?');
        const note = lastAnswer().locator('.bs-rd-cirak-note');
        await note.waitFor({ state: 'visible', timeout: 30_000 });
        const text = (await note.innerText()).trim();
        const full = await P().evaluate(
          () => document.body.innerText + document.documentElement.outerHTML,
        );
        claim(!full.includes('FAKE-RAW-BODY-MARKER'), 'ham sağlayıcı gövdesi ekranda');
        claim(!full.includes(KEY_NEEDLE) && !full.includes('sk-synthetic'), 'anahtar ekranda');
        claim(!/ai-auth|401/.test(text), `ham kod/durum görünmemeli: "${text}"`);
        claim(
          (await mascotPose('.bs-rd-cirak-who')) === 'idle',
          `hata durumunda nazik idle beklenir: ${await mascotPose('.bs-rd-cirak-who')}`,
        );
        claim(
          (await lastAnswer().locator('.bs-rd-cirak-link').count()) === 1,
          '"Ayarlar\'a git" bağlantısı beklenir',
        );
        return `${await snap('d1-unauthorized')} not="${text}"`;
      },
    );
    await step(
      'd2',
      'Geç cevap modu: Durdur → iptal; sunucu bağlantının koptuğunu görür; geç cevap yok sayılır',
      async () => {
        needBook();
        fake.setMode('slow', 25_000);
        const abortedBefore = stat().aborted;
        await ask('What is the harbour called?');
        await lastAnswer()
          .locator('.bs-rd-cirak-skelgroup')
          .waitFor({ state: 'attached', timeout: 10_000 });
        await sleep(400);
        // Is the waiting skeleton really visible? (box size; if 0 the loading state is invisible to the user)
        const skel = await lastAnswer()
          .locator('.bs-rd-cirak-skelgroup')
          .evaluate((el) => {
            const r = el.getBoundingClientRect();
            const bar = el.querySelector('.bs-rd-cirak-skel');
            const b = bar ? bar.getBoundingClientRect() : null;
            return {
              w: Math.round(r.width),
              h: Math.round(r.height),
              barW: b ? Math.round(b.width) : null,
            };
          });
        report.claims.pendingSkeleton = skel;
        claim(
          (await mascotPose('.bs-rd-cirak-who')) === 'thinking',
          `istek beklerken thinking maskot beklenir: ${await mascotPose('.bs-rd-cirak-who')}`,
        );
        await snap('d2-pending');
        const skelVisible = skel.w > 0 && skel.barW > 0;
        await sleep(800);
        await P()
          .getByRole('button', { name: /^(Stop|Durdur)$/ })
          .click({ timeout: 8000 });
        const note = lastAnswer().locator('.bs-rd-cirak-note');
        await note.waitFor({ state: 'visible', timeout: 8000 });
        const text = (await note.innerText()).trim();
        const end = Date.now() + 8000;
        while (Date.now() < end && stat().aborted === abortedBefore) await sleep(150);
        claim(
          stat().aborted === abortedBefore + 1,
          `sunucu bağlantı kopuşunu görmeli: ${abortedBefore} → ${stat().aborted}`,
        );
        await sleep(1500);
        claim(
          (await lastAnswer().locator('.bs-rd-cirak-text').count()) === 0,
          'iptal sonrası cevap metni görünmemeli',
        );
        const done = `${await snap('d2-cancelled')} not="${text}", sunucu iptali=${stat().aborted - abortedBefore}, iskelet=${JSON.stringify(skel)}`;
        // The skeleton claim is last: the cancel flow is tested even if the skeleton is not visible.
        claim(
          skelVisible,
          `bekleme iskeleti görünmüyor: ${JSON.stringify(skel)} (iptal akışı: ${done})`,
        );
        return done;
      },
    );
    await step(
      'd3',
      'Panel iptalden sonra toparlanır: ok modunda yeni soru cevaplanır',
      async () => {
        needBook();
        fake.setMode('ok');
        const n0 = await P()
          .locator('.bs-rd-cirak-msg[data-role="apprentice"] .bs-rd-cirak-text')
          .count();
        await ask('Name one lantern.');
        await P().waitForFunction(
          (n) =>
            document.querySelectorAll('.bs-rd-cirak-msg[data-role="apprentice"] .bs-rd-cirak-text')
              .length > n,
          n0,
          { timeout: 30_000 },
        );
        return snap('d3-recovered');
      },
    );

    // h) Chat mode: memory chip, labeled sections, Could not be verified, chat after NOT_FOUND, turning memory off.
    const CHAT_Q = 'Why does the keeper count the copper rings, do you think?';
    const memoryLine = () => P().locator('[data-bs-cirak-memory] .bs-rd-cirak-ctx').first();
    await step(
      'h1',
      'Hafıza tohumu (başka kitap: vurgu + sayfa 3 ilerleme; ötesinde vurgu) → bağlam satırında "Hafızadan / Diğer kitaplardan" sayaçları',
      async () => {
        needBook();
        claim(state.trId !== null, 'ikinci (diğer) kitap yok');
        const hash = async (id) => (await ipcInvoke(P(), 'book_get', { id })).quick_hash;
        const loc = (page, quote) =>
          JSON.stringify({
            v: 1,
            type: 'text',
            page,
            page_label: String(page),
            quote,
            prefix: '',
            suffix: '',
          });
        await ipcInvoke(P(), 'progress_save', {
          bookId: state.trId,
          locatorJson: JSON.stringify({ v: 1, type: 'text', page: 3 }),
          anchoredHash: await hash(state.trId),
          percent: 0.25,
          pageLabel: '3',
        });
        const make = async (bookId, page, quote, note) =>
          ipcInvoke(P(), 'annotation_create', {
            input: {
              book_id: bookId,
              kind: 'highlight',
              color: 'yellow',
              quote,
              note,
              locator_json: loc(page, quote),
              anchored_hash: await hash(bookId),
            },
          });
        await make(
          state.trId,
          2,
          'The keeper counts copper rings so the harbour never forgets who came home.',
          'Counting as a ritual of memory.',
        );
        await make(
          state.trId,
          8,
          'BEYOND-BOUND-SECRET the keeper copper rings were never counted.',
          null,
        );
        await make(
          state.bookId,
          3,
          'The keeper counted copper rings on the south wall.',
          'Is the counting a comfort or a burden?',
        );
        await toLibrary();
        await openBook(state.bookId);
        await gotoPage(5);
        await openPanelTab();
        const input = P().locator('#bs-rd-cirak-input');
        await input.fill('keeper copper rings');
        await P().waitForFunction(
          () =>
            /\d/.test(
              document.querySelector('[data-bs-cirak-memory] .bs-rd-cirak-ctx')?.textContent ?? '',
            ),
          null,
          { timeout: 10_000 },
        );
        const text = (await memoryLine().innerText()).trim();
        claim(/\d+/.test(text) && text.includes(':'), `hafıza sayaç satırı: "${text}"`);
        claim(
          /Diğer kitaplardan|From other books/.test(text),
          `diğer kitaplardan sayacı beklenir: "${text}"`,
        );
        claim(
          !(await P().locator('body').innerText()).includes('BEYOND-BOUND-SECRET'),
          'diğer kitabın okunmamış (sayfa 8) vurgusu arayüzde görünmemeli',
        );
        return `${await snap('h1-memory-counters')} satır="${text}"`;
      },
    );
    await step(
      'h2',
      'Ayrıntılar: gönderilecek hafıza parçaları kitap adıyla, tam metinle görünür',
      async () => {
        needBook();
        const summary = P()
          .locator('details.bs-rd-cirak-details')
          .filter({ has: P().locator('.bs-rd-cirak-memory-text') })
          .locator('summary');
        await summary.click({ timeout: 8000 });
        await sleep(400);
        const labels = await P()
          .locator('.bs-rd-cirak-memory-text')
          .evaluateAll((els) => els.length);
        claim(labels >= 2, `en az iki hafıza parçası beklenir: ${labels}`);
        const body = await P().locator('.bs-rd-cirak-editors').last().innerText();
        claim(!body.includes('BEYOND-BOUND-SECRET'), 'sınır ötesi parça önizlemede olmamalı');
        await P().locator('.bs-rd-cirak-compose').scrollIntoViewIfNeeded();
        const shot = await snap('h2-memory-details');
        await P()
          .locator('details.bs-rd-cirak-details')
          .filter({ has: P().locator('.bs-rd-cirak-memory-text') })
          .locator('summary')
          .click({ timeout: 8000 });
        await sleep(300);
        return `${shot} parça=${labels}`;
      },
    );
    await step(
      'h3',
      'Sohbet sorusu → etiketli bölümler (Metinden / Hafızadan / Yorum / Genel bilgi / Soru), Doğrulanamadı, hafıza çipi diğer kitabın adıyla ve tıklayınca o kitaba gider',
      async () => {
        needBook();
        fake.reset();
        fake.setMode('realistic');
        await ask(CHAT_Q);
        await lastAnswer()
          .locator('.bs-rd-cirak-seg')
          .first()
          .waitFor({ state: 'visible', timeout: 30_000 });
        await sleep(400);
        const kinds = await lastAnswer()
          .locator('.bs-rd-cirak-seg')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));
        claim(
          JSON.stringify(kinds) ===
            JSON.stringify(['text', 'memory', 'comment', 'background', 'question']),
          `bölüm sırası beklenir: ${JSON.stringify(kinds)}`,
        );
        const unverified = await lastAnswer().locator('.bs-rd-cirak-unv').count();
        claim(unverified === 1, `bir Doğrulanamadı rozeti beklenir: ${unverified}`);
        const tags = await lastAnswer()
          .locator('.bs-rd-cirak-tag')
          .evaluateAll((els) => els.map((e) => e.textContent));
        claim(
          tags.every((t) => typeof t === 'string' && t.length > 1 && !t.includes('cirak.')),
          `etiketler gerçek çeviri olmalı: ${JSON.stringify(tags)}`,
        );
        const s = stat();
        const r = s.requests.find((x) => x.kind === 'chat');
        claim(r !== undefined, 'sohbet isteği beklenir');
        claim(r.memoryBlocks >= 1, `hafıza blokları isteğe girmeli: ${r.memoryBlocks}`);
        claim(
          r.kinds.includes('other-book'),
          `diğer kitap bloğu beklenir: ${JSON.stringify(r.kinds)}`,
        );
        claim(
          !r.positions.includes('8') && !r.pageMarkers.includes(8),
          `diğer kitabın sınır ötesi parçası (8) gitmemeli: ${JSON.stringify(r.positions)}`,
        );
        claim(r.labels.length >= 1, `hafıza kitap adı isteğe girmeli: ${JSON.stringify(r.labels)}`);
        await lastAnswer().evaluate((li) => {
          const log = li.closest('.bs-rd-cirak-log');
          if (log) log.scrollTop = li.offsetTop - log.offsetTop;
        });
        await sleep(300);
        const shot = await snap('h3-chat-sections');
        const chip = lastAnswer().locator('.bs-rd-cirak-cite[data-source="other_book"]').first();
        claim((await chip.count()) === 1, 'diğer kitap çipi beklenir');
        const chipText = (await chip.innerText()).trim();
        claim(chipText.length > 3, `çip kitap adını taşımalı: "${chipText}"`);
        await wakePointer(P());
        await chip.click({ timeout: 8000 });
        await waitState(P(), (st) => st.bsBook === state.trId, 25_000, 'diğer kitaba geçiş');
        const st = await readState(P());
        // The matching highlight is on page 2; since the synthetic TXT is a single page the displayed page is 1 (the chip opens the book).
        claim(st.bsBook === state.trId, 'çip diğer kitabı açmalı');
        await sleep(600);
        const shot2 = await snap('h3b-other-book-opened');
        await toLibrary();
        await openBook(state.bookId);
        await gotoPage(5);
        return `${shot} ${shot2} bölümler=${JSON.stringify(kinds)} etiketler=${JSON.stringify(tags)} çip="${chipText}" istek: hafıza=${r.memoryBlocks} kitap=${JSON.stringify(r.labels)}`;
      },
    );
    await step(
      'h4',
      'NOT_FOUND sonrası sohbet sürer: duvar yok, "bulamadım" notu + yorum + soru',
      async () => {
        needBook();
        fake.setMode('notfound');
        await openPanelTab();
        await ask('What colour was the keeper’s coat?');
        await lastAnswer()
          .locator('.bs-rd-cirak-seg')
          .first()
          .waitFor({ state: 'visible', timeout: 30_000 });
        const note = await lastAnswer().locator('.bs-rd-cirak-note-inline').count();
        claim(note === 1, `satır içi bulamadım notu beklenir: ${note}`);
        const kinds = await lastAnswer()
          .locator('.bs-rd-cirak-seg')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));
        claim(
          kinds.includes('comment') && kinds.includes('question'),
          `yorum + soru bölümleri beklenir: ${JSON.stringify(kinds)}`,
        );
        claim(
          (await lastAnswer().locator('.bs-rd-cirak-note-actions').count()) === 0,
          'duvar eylemleri olmamalı',
        );
        fake.setMode('ok');
        return `${await snap('h4-notfound-continues')} bölümler=${JSON.stringify(kinds)}`;
      },
    );
    await step('h5', 'Hafızayı kapat: hafıza parçası gitmez; satır "Hafıza kapalı"', async () => {
      needBook();
      fake.reset();
      await P().locator('[data-bs-cirak-memory] .bs-rd-cirak-scope-btn').click({ timeout: 8000 });
      await sleep(300);
      const line = (await memoryLine().innerText()).trim();
      claim(/off|kapalı/i.test(line), `hafıza kapalı satırı: "${line}"`);
      await ask(CHAT_Q);
      await lastAnswer()
        .locator('.bs-rd-cirak-seg')
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 });
      const r = stat().requests.find((x) => x.kind === 'chat');
      claim(r.memoryBlocks === 0, `kapalıyken hafıza bloğu gitmemeli: ${r.memoryBlocks}`);
      claim(r.history >= 1, `önceki cevaplar geçmişte olmalı: ${r.history}`);
      await P().locator('[data-bs-cirak-memory] .bs-rd-cirak-scope-btn').click({ timeout: 8000 });
      return `${await snap('h5-memory-off')} satır="${line}" hafıza blokları=${r.memoryBlocks} geçmiş=${r.history}`;
    });

    // g) Theme/language: smithy-night/TR and minimal-light/EN; 125%.
    const looks = [
      ['smithy-night', 'tr', 'g1'],
      ['minimal-light', 'en', 'g2'],
    ];
    for (const [theme, lang, tag] of looks) {
      await step(tag, `${theme}/${lang}: Defter, Ayarlar > Çırak, sohbet paneli`, async () => {
        needBook();
        await setLook(theme, lang);
        await goNav('notebook', 'notebook');
        const f1 = await snap(`${tag}-notebook-${theme}-${lang}`);
        await settingsTab();
        const f2 = await snap(`${tag}-settings-cirak-${theme}-${lang}`);
        await toLibrary();
        await openBook(state.bookId);
        await gotoPage(4);
        await openPanelTab();
        // The chat-mode look (labeled sections + memory chip) is also proven in the theme/language matrix.
        fake.setMode('realistic');
        await ask(CHAT_Q);
        await lastAnswer()
          .locator('.bs-rd-cirak-seg')
          .first()
          .waitFor({ state: 'visible', timeout: 30_000 });
        await sleep(400);
        fake.setMode('ok');
        const f3 = await snap(`${tag}-panel-${theme}-${lang}`);
        return `${f1} ${f2} ${f3}`;
      });
    }
    await step(
      'g3',
      '%125 (CDP görüntü alanı taklidi): Ayarlar > Çırak sağlayıcı kartı ve sohbet paneli',
      async () => {
        needBook();
        let files = '';
        const result = await withViewport(
          P(),
          { width: 1536, height: 864, dsf: 1.25 },
          async () => {
            const f1 = await snap('g3-panel-125');
            await settingsTab();
            const f2 = await snap('g3-settings-cirak-125');
            await goNav('notebook', 'notebook');
            const f3 = await snap('g3-notebook-125');
            files = `${f1} ${f2} ${f3}`;
          },
        );
        if (!result.ok) throw new Error(`taklit başarısız: ${result.error}`);
        if (result.restoreError) throw new Error(`taklit geri alınamadı: ${result.restoreError}`);
        return files;
      },
    );

    // e) Turn the Apprentice OFF: no tab in the reader, the counter does not increase, ai_provider_list is not called.
    await step(
      'e1',
      "Çırak'ı KAPAT: okuyucuda Çırak sekmesi YOK; sunucu sayacı artmaz; ai_* çağrısı yok",
      async () => {
        needBook();
        await setLook('smithy-day', 'en');
        await settingsTab();
        await setApprentice(false);
        claim(
          (await P().locator('.bs-se-prov-card, .bs-se-prov-form').count()) === 0,
          'kapalıyken sağlayıcı bölümü görünmemeli',
        );
        await snap('e1-settings-off');
        const before = stat().total;
        const idx = rec.requests.length;
        await toLibrary();
        await openBook(state.bookId);
        await gotoPage(3);
        await wakePointer(P());
        await P().locator('[data-act="panel"]').first().click({ timeout: 8000 });
        await sleep(900);
        const tabs = await P()
          .locator('[role="tab"]')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-tab')));
        claim(!tabs.includes('apprentice'), `Çırak sekmesi olmamalı: ${JSON.stringify(tabs)}`);
        claim((await P().locator('[data-bs-cirak-panel]').count()) === 0, "panel DOM'da olmamalı");
        await sleep(1500);
        claim(stat().total === before, `sunucu sayacı arttı: ${before} → ${stat().total}`);
        const listCalls = countIpcRequestsSince(rec.requests, idx, 'ai_provider_list');
        const completeCalls = countIpcRequestsSince(rec.requests, idx, 'ai_complete');
        claim(
          listCalls === 0 && completeCalls === 0,
          `kapalıyken ai_* çağrısı: list=${listCalls} complete=${completeCalls}`,
        );
        return `${await snap('e1-reader-no-cirak-tab')} sekmeler=${JSON.stringify(tabs)} ai_provider_list=${listCalls} ai_complete=${completeCalls}`;
      },
    );

    // f) Privacy: turn the Apprentice on, delete the provider (the key is deleted from Credential Manager too), verify Credential Manager.
    await step(
      'f1',
      'Sağlayıcıyı sil: Credential Manager girdisi temizlenir (cmdkey ile doğrulanır)',
      async () => {
        needProvider();
        claim(
          credentialTargets().includes(state.targetCreated),
          'silmeden önce CM girdisi var olmalı',
        );
        await settingsTab();
        await setApprentice(true);
        const panel = P().locator('#bs-se-panel');
        await panel
          .locator('.bs-se-prov-card')
          .first()
          .getByRole('button', { name: /^(Edit|Düzenle)$/ })
          .click({ timeout: 8000 });
        const form = panel.locator('form.bs-se-prov-form');
        await form.waitFor({ state: 'visible', timeout: 8000 });
        await form.getByRole('button', { name: /^(Delete|Sil)$/ }).click({ timeout: 8000 });
        const dialog = P().getByRole('dialog', {
          name: /Delete provider\?|Sağlayıcı silinsin mi\?/,
        });
        await dialog.waitFor({ state: 'visible', timeout: 8000 });
        await snap('f1-delete-confirm');
        await dialog
          .getByRole('button', { name: /^(Delete|Sil)/ })
          .last()
          .click({ timeout: 8000 });
        await P().locator('.bs-se-prov-empty').waitFor({ state: 'visible', timeout: 8000 });
        const left = credentialTargets();
        claim(!left.includes(state.targetCreated), `CM girdisi hâlâ var: ${state.targetCreated}`);
        const after = left.filter((t) => !targetsBefore.has(t));
        claim(after.length === 0, `koşudan kalan CM girdisi: ${JSON.stringify(after)}`);
        return `${await snap('f1-provider-deleted')} CM ${state.targetCreated} silindi, kalan yeni girdi yok`;
      },
    );
    await step('f2', "Çırak'ı kapalı bırak (varsayılan durum)", async () => {
      await setApprentice(false);
      return '';
    });

    // m) Apprentice mascot: Settings > Apprentice (off = sleeping, on = waving) and Workshop (off = sleeping, on = reading);
    //    Smithy day/night + Minimal light/dark, 100%/125%/200%. Crisp: whole-multiple scale, pixelated, decorative.
    const mascotLooks = [
      ['m1', 'smithy-day', 'en', 1],
      ['m2', 'smithy-night', 'tr', 1.25],
      ['m3', 'minimal-light', 'en', 1],
      ['m4', 'minimal-dark', 'tr', 2],
    ];
    for (const [tag, theme, lang, dsf] of mascotLooks) {
      await step(
        tag,
        `maskot ${theme}/${lang} %${Math.round(dsf * 100)}: Ayarlar > Çırak ve Atölye`,
        async () => {
          await setLook(theme, lang);
          const files = [];
          const run = async () => {
            await settingsTab();
            await setApprentice(false);
            claim(
              (await mascotPose('.bs-mascot-card')) === 'sleeping',
              `Ayarlar kapalı: sleeping beklenir (${await mascotPose('.bs-mascot-card')})`,
            );
            const crisp = await mascotCrisp('.bs-mascot-card');
            claim(
              crisp.integer && crisp.pixelated && crisp.decorative && crisp.loaded,
              `maskot net değil: ${JSON.stringify(crisp)}`,
            );
            await P().locator('.bs-mascot-card').first().scrollIntoViewIfNeeded();
            files.push(await snap(`${tag}-settings-off`));
            await setApprentice(true);
            claim(
              (await mascotPose('.bs-mascot-card')) === 'waving',
              `Ayarlar açık: waving beklenir (${await mascotPose('.bs-mascot-card')})`,
            );
            await P().locator('.bs-mascot-card').first().scrollIntoViewIfNeeded();
            files.push(await snap(`${tag}-settings-on`));
            await goNav('workshop', 'workshop');
            await P()
              .locator('.bs-wk-apprentice .bs-mascot')
              .waitFor({ state: 'visible', timeout: 10_000 });
            claim(
              (await mascotPose('.bs-wk-apprentice')) === 'reading',
              `Atölye, Çırak açık: reading beklenir (${await mascotPose('.bs-wk-apprentice')})`,
            );
            await P().locator('.bs-wk-apprentice').first().scrollIntoViewIfNeeded();
            files.push(await snap(`${tag}-workshop-on`));
            await settingsTab();
            await setApprentice(false);
            await goNav('workshop', 'workshop');
            await P()
              .locator('.bs-wk-apprentice .bs-mascot')
              .waitFor({ state: 'visible', timeout: 10_000 });
            claim(
              (await mascotPose('.bs-wk-apprentice')) === 'sleeping',
              `Atölye, Çırak kapalı: sleeping beklenir (${await mascotPose('.bs-wk-apprentice')})`,
            );
            const wk = await mascotCrisp('.bs-wk-apprentice');
            claim(
              wk.integer && wk.pixelated && wk.decorative && wk.loaded,
              `Atölye maskotu net değil: ${JSON.stringify(wk)}`,
            );
            await P().locator('.bs-wk-apprentice').first().scrollIntoViewIfNeeded();
            files.push(await snap(`${tag}-workshop-off`));
            return `k=${wk.k} dpr=${wk.dpr}`;
          };
          let note = '';
          if (dsf === 1) note = await run();
          else {
            const result = await withViewport(
              P(),
              dsf === 2 ? { width: 720, height: 450, dsf } : { width: 1152, height: 720, dsf },
              async () => {
                note = await run();
              },
            );
            if (!result.ok) throw new Error(`taklit başarısız: ${result.error}`);
            if (result.restoreError)
              throw new Error(`taklit geri alınamadı: ${result.restoreError}`);
          }
          return `${files.join(' ')} ${note}`;
        },
      );
    }

    // h) About: the real exe version (app_info), three seal sprites, attributions, a neutral license sentence; Smithy day/night + Minimal.
    const abouts = [
      ['smithy-day', 'en'],
      ['smithy-night', 'en'],
      ['smithy-day', 'tr'],
      ['smithy-night', 'tr'],
      ['minimal-light', 'en'],
      ['minimal-dark', 'tr'],
    ];
    for (const [theme, lang] of abouts) {
      await step(
        `h-${theme}-${lang}`,
        `Hakkında ${theme}/${lang}: sürüm, mühürler, atıflar`,
        async () => {
          await setLook(theme, lang);
          await settingsTab('about');
          const info = await P().evaluate(() => {
            const seals = Array.from(document.querySelectorAll('.bs-se-seal-img'));
            const box = seals[0]?.getBoundingClientRect();
            return {
              version: document.querySelector('.bs-se-ab-v')?.textContent ?? '',
              seals: seals.length,
              images: seals.map((el) => getComputedStyle(el).backgroundImage.includes('seal-')),
              visible: seals.map((el) => el.getBoundingClientRect().width > 0),
              width: box ? Math.round(box.width) : 0,
              rows: document.querySelectorAll('table.bs-se-credits[aria-label] tbody tr').length,
              bsl: /Business Source License 1\.1/.test(
                document.querySelector('#bs-se-panel')?.textContent ?? '',
              ),
              unrar: /UnRAR source code may be used in any software/.test(
                document.querySelector('.bs-se-unrar')?.textContent ?? '',
              ),
              components: document.querySelectorAll('.bs-se-lic-tbl tbody tr').length,
              readEnabled: !document.querySelector('.bs-se-lic-act button')?.disabled,
              scrollable: Array.from(document.querySelectorAll('.bs-se-lic-box')).every(
                (el) => el.getAttribute('role') === 'region' && el.tabIndex === 0,
              ),
            };
          });
          claim(
            /\d+\.\d+\.\d+/.test(info.version) && !/mock/.test(info.version),
            `gerçek sürüm: "${info.version}"`,
          );
          claim(info.seals === 3, `üç mühür: ${info.seals}`);
          claim(info.rows === 8, `sekiz atıf satırı: ${info.rows}`);
          claim(info.bsl, 'BSL 1.1 lisans özeti görünür');
          claim(info.unrar, 'UnRAR bildirimi (madde 2 paragrafı) görünür');
          claim(info.components > 200, `bileşen listesi: ${info.components} satır`);
          claim(info.readEnabled, 'tam lisans metni düğmesi etkin (gömülü varlık yüklendi)');
          claim(info.scrollable, 'kaydırılabilir lisans bölgeleri odaklanabilir');
          if (theme.startsWith('smithy')) {
            claim(
              info.images.every(Boolean),
              `mühür sprite arka planı: ${JSON.stringify(info.images)}`,
            );
            claim(
              info.width >= 24 && info.width % 2 === 0,
              `mühür genişliği tam kat: ${info.width}`,
            );
          }
          const f1 = await snap(`h-about-${theme}-${lang}`);
          await P()
            .locator('#bs-se-panel')
            .evaluate((el) => {
              el.scrollTop = el.scrollHeight;
            });
          await sleep(300);
          const f2 = await snap(`h-about-b-${theme}-${lang}`);
          // Third-party licenses: the UnRAR notice + the component list; then the full license text window.
          await P()
            .locator('.bs-se-unrar')
            .evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await sleep(300);
          const f3 = await snap(`h-about-tp-${theme}-${lang}`);
          await P().locator('.bs-se-lic-act button').click({ timeout: 8000 });
          await P()
            .locator('dialog.bs-se-lic-dialog[open]')
            .waitFor({ state: 'visible', timeout: 8000 });
          await sleep(400);
          const dlg = await P().evaluate(() => {
            const box = document.querySelector('dialog.bs-se-lic-dialog .bs-se-lic-box');
            return {
              text: /Licensor:/.test(box?.textContent ?? ''),
              lang: box?.getAttribute('lang'),
              fits: box ? box.getBoundingClientRect().right <= window.innerWidth : false,
            };
          });
          claim(
            dlg.text && dlg.lang === 'en' && dlg.fits,
            `tam lisans penceresi: ${JSON.stringify(dlg)}`,
          );
          const f4 = await snap(`h-about-dlg-${theme}-${lang}`);
          await P().keyboard.press('Escape');
          await P()
            .locator('dialog.bs-se-lic-dialog')
            .waitFor({ state: 'detached', timeout: 8000 });
          return `${f1} ${f2} ${f3} ${f4} sürüm="${info.version}" mühür=${info.seals} atıf=${info.rows} bileşen=${info.components} genişlik=${info.width}`;
        },
      );
    }
  } finally {
    report.fakeServerFinal = (() => {
      const s = fake.stats();
      return {
        total: s.total,
        chat: s.chat,
        test: s.test,
        withAuth: s.withAuth,
        aborted: s.aborted,
        modeAtEnd: s.mode,
      };
    })();
    if (session) await closeSession(session).catch(() => undefined);
    session = null;
    await fake.close().catch(() => undefined);

    // f3) Privacy scan: with the exe closed, the key string is searched for in the isolated APPDATA/LOCALAPPDATA.
    try {
      const scan = scanTree(WORK, [KEY_NEEDLE, 'sk-synthetic']);
      const entry = {
        id: 'f3',
        name: 'gizlilik: izole APPDATA/LOCALAPPDATA altında sentetik anahtar dizesi aranır (bulunmamalı)',
        status: scan.hits.length === 0 ? 'pass' : 'fail',
        note: `${scan.files} dosya, ${(scan.bytes / 1048576).toFixed(1)} MB tarandı, okunamayan=${scan.unreadable}, eşleşme=${scan.hits.length}${scan.hits.length ? ` (${scan.hits.slice(0, 5).join(', ')})` : ''}`,
        consoleErrors: 0,
        consoleWarnings: 0,
        pageErrors: 0,
        externalRequests: 0,
      };
      report.steps.push(entry);
      console.log(`[${entry.status.toUpperCase()}] ${entry.id} ${entry.name} — ${entry.note}`);
      // Is there a leftover Credential Manager entry (a last safeguard).
      const leftover = credentialTargets().filter((t) => !targetsBefore.has(t));
      const leftoverFound = [...leftover];
      const cm = {
        id: 'f4',
        name: 'Credential Manager: koşudan kalan BookSmith/ai/* girdisi yok',
        status: leftover.length === 0 ? 'pass' : 'fail',
        note: leftover.length ? `kalan: ${leftover.join(', ')}` : 'kalan yok',
        consoleErrors: 0,
        consoleWarnings: 0,
        pageErrors: 0,
        externalRequests: 0,
      };
      report.steps.push(cm);
      console.log(`[${cm.status.toUpperCase()}] ${cm.id} ${cm.name} — ${cm.note}`);
      // Fallback cleanup: only the synthetic entry created by THIS run (not in the pre-run list) is deleted.
      for (const target of leftoverFound) {
        if (target !== state.targetCreated) continue;
        try {
          execFileSync('cmdkey.exe', [`/delete:LegacyGeneric:target=${target}`], {
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 15_000,
          });
          console.log(`yedek temizlik: ${target} cmdkey ile silindi`);
        } catch (error) {
          console.log(
            `yedek temizlik BAŞARISIZ: ${target}: ${String(error?.message ?? error).slice(0, 80)}`,
          );
        }
      }
    } catch (error) {
      console.log(`[FAIL] f3 tarama hatası: ${String(error?.message ?? error)}`);
      report.steps.push({
        id: 'f3',
        name: 'gizlilik taraması',
        status: 'fail',
        note: String(error?.message ?? error).slice(0, 300),
        consoleErrors: 0,
        consoleWarnings: 0,
        pageErrors: 0,
        externalRequests: 0,
      });
    }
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
  console.log(`exe süreci kaldı mı: ${appProcessCount()}`);
  if (failed.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`HATA: ${error?.message ?? error}`);
  process.exitCode = 1;
  writeReport();
} finally {
  lock.release();
}
