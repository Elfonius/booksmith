#!/usr/bin/env node
// Real-exe "the book's own fonts" run (it only produces evidence, it does not touch product code).
// Questions:
//   EPUB: are the @font-face fonts in the book's archive (OFL; public/fonts) loaded and applied by default
//     (the book-specific `bsb<N>-` name of the computed family, FontFace status `loaded`, italic/alignment/indent/upper case);
//     does malicious publisher CSS (external @import/@font-face, data:, ../ escape, position:fixed, display:none, ::before,
//     @media) NOT leak into the app UI and the external network (external requests 0); when the "Font" choice switches to Inter
//     is the publisher family dropped and does the book's font come back on return; do selection/locator work in both modes;
//     does the setting come back from the Rust `settings` (after the app is closed and reopened).
//   DOCX: is the document font (docDefaults, Georgia) applied as a local system font. TXT: no font -> an
//     explained fallback (Source Serif 4). PDF: the controls are disabled, there is no "The book's own" explanation.
//   Views: Smithy day EN / night TR, Minimal light EN; 125% and 200% (CDP emulation; the Windows setting is not touched).
// Usage: node scripts/smoke/shots-fonts-real.mjs   (pnpm shots:fonts)
// Prerequisite: `pnpm build` + `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Input: only synthetic files (the script produces its own EPUB/DOCX/TXT; BS_SHOT_CORPUS for the PDF, skipped if absent).
// Output: BS_SHOT_OUT (default %TEMP%\bs-fonts-real\out): PNGs and report.json. Data is isolated (APPDATA temporary).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { generateDocx } from '../corpus/generate-docx.mjs';
import { generateEpub } from '../corpus/generate-epub.mjs';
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
const ROOT = path.join(os.tmpdir(), 'bs-fonts-real');
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const CORPUS = path.join(WORK, 'corpus');
const SHOT_CORPUS = path.resolve(
  process.env.BS_SHOT_CORPUS ?? path.join(os.tmpdir(), 'bs-real-shots', 'corpus'),
);
const REPORT_FILE = path.join(OUT, 'report.json');

const COMBOS = [
  { key: 'day-en', theme: 'smithy-day', lang: 'en' },
  { key: 'night-tr', theme: 'smithy-night', lang: 'tr' },
  { key: 'light-en', theme: 'minimal-light', lang: 'en' },
];
const BOOK_LABEL = { en: /Book.s own/, tr: /Kitabın kendi/ };

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const report = {
  startedAt: new Date().toISOString(),
  exe: null,
  steps: [],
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

/** In page: the computed font/format measurements of the EPUB section and the loaded publisher fonts. */
const PROBE_EPUB = () => {
  const article = document.querySelector('.bs-epub-article');
  const root = article?.querySelector('.bs-epub-chapter') ?? null;
  const paragraphs = root ? [...root.querySelectorAll('p')] : [];
  const h1 = root?.querySelector('h1') ?? null;
  const small = root?.querySelector('.bsx-kucuk') ?? null;
  const style = (node) => (node ? getComputedStyle(node) : null);
  const faces = [...document.fonts]
    .filter((face) => /^"?bsb\d+-/.test(face.family))
    .map((face) => ({ family: face.family.replaceAll('"', ''), status: face.status }));
  return {
    font: article?.dataset.bsFont ?? null,
    css: root?.getAttribute('data-bs-css') ?? null,
    h1Family: style(h1)?.fontFamily ?? null,
    pFamily: style(paragraphs[0])?.fontFamily ?? null,
    pStyle: style(paragraphs[0])?.fontStyle ?? null,
    pAlign: style(paragraphs[0])?.textAlign ?? null,
    pIndent: style(paragraphs[1])?.textIndent ?? null,
    h1Transform: style(h1)?.textTransform ?? null,
    h1Position: style(h1)?.position ?? null,
    smallVariant: style(small)?.fontVariantCaps ?? null,
    pDisplay: style(paragraphs[0])?.display ?? null,
    pColor: style(paragraphs[0])?.color ?? null,
    inlineAlign: style(root?.querySelector('p[style]'))?.textAlign ?? null,
    inlinePosition: style(root?.querySelector('p[style]'))?.position ?? null,
    bodyFamily: style(document.body)?.fontFamily ?? null,
    bodyBefore: getComputedStyle(document.body, '::before').content,
    uiHidden: [...document.querySelectorAll('button')].filter(
      (button) => getComputedStyle(button).display === 'none',
    ).length,
    faces,
    text: (root?.textContent ?? '').slice(0, 60),
  };
};

/** In page: the font measurements of the text (DOCX/TXT/MD) article. */
const PROBE_TEXT = () => {
  const article = document.querySelector('.bs-text-article');
  if (!article) return null;
  const style = getComputedStyle(article);
  return {
    font: article.dataset.bsFont ?? null,
    bookFont: article.hasAttribute('data-bs-book-font'),
    variable: article.style.getPropertyValue('--bs-text-book-font'),
    family: style.fontFamily,
  };
};

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe))
    throw new Error(`release exe yok: ${exe} (önce pnpm tauri build --no-bundle)`);
  report.exe = exe.replaceAll(REPO, '<repo>');
  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (name.endsWith('.png') || name === 'report.json') fs.rmSync(path.join(OUT, name));
  }
  generateEpub({ outDir: CORPUS, profile: 'synthetic-epub-fonts.epub' });
  generateEpub({ outDir: CORPUS, profile: 'synthetic-epub3.epub' });
  generateDocx({ outDir: CORPUS, profile: 'synthetic-docx-tr' });
  const txt = path.join(CORPUS, 'sakin-metin.txt');
  fs.writeFileSync(
    txt,
    Array.from(
      { length: 30 },
      (_, i) => `Paragraf ${i + 1}. Işık, İstanbul’un dar sokaklarında ılık bir akşam bıraktı.`,
    ).join('\n\n'),
    'utf8',
  );
  const pdfPath = path.join(SHOT_CORPUS, 'synthetic-pdf-tr-10p.pdf');
  const files = {
    fonts: path.join(CORPUS, 'synthetic-epub-fonts.epub'),
    plain: path.join(CORPUS, 'synthetic-epub3.epub'),
    docx: path.join(CORPUS, 'synthetic-docx-tr.docx'),
    txt,
    ...(fs.existsSync(pdfPath) ? { pdf: pdfPath } : {}),
  };
  const shaBefore = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, sha(f)]));

  const appData = path.join(WORK, 'AppData', 'Roaming');
  const localAppData = path.join(WORK, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // The generated corpus is under `WORK/corpus`, the optional PDF in `BS_SHOT_CORPUS`;
  // both must be in the shared test root (a clear error if outside).
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { corpus: SHOT_CORPUS, work: CORPUS },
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

  const launch = async (label) => {
    const port = await findFreePort();
    session = await launchSession({ env, exe, rec, label, port, mask });
    report.sessions.push({ label, cdpPort: port });
    await waitLibraryReady(P(), 30_000);
  };
  const restart = async (label) => {
    await clearViewport();
    await closeSession(session);
    session = null;
    // The WebView2 user data folder is not released right after close (0x800700AA): wait briefly.
    await sleep(5000);
    await launch(label);
  };
  const snap = async (name) => {
    const out = await shot(P(), name);
    if (!out) throw new Error(`ekran görüntüsü alınamadı: ${name}`);
    return path.basename(out);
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
  async function clearViewport() {
    if (emu === null) return;
    await emu.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    await emu.detach().catch(() => undefined);
    emu = null;
    await sleep(300);
  }
  const clickTool = async (selector) => {
    await wakePointer(P());
    await P().locator(selector).first().click({ timeout: 8000 });
    await sleep(350);
  };
  const toLibrary = async () => {
    if ((await P().locator('[data-bs-library]').count()) === 0) {
      await waitLibraryReady(P());
      return;
    }
    await wakePointer(P());
    await P().locator('[data-bs-library]').first().click({ timeout: 8000 });
    await waitLibraryReady(P());
  };
  const setLook = async (next) => {
    combo = next;
    // After a previous step that stayed open in the reader a reload returns to the reader: go to the library first.
    await toLibrary();
    await P().evaluate(({ theme, lang }) => {
      localStorage.setItem('bs.theme', theme);
      localStorage.setItem('bs.lang', lang);
    }, next);
    // Reloading while an IPC call is in flight prints "Couldn't find callback id" to the console.
    await sleep(1500);
    await P().reload();
    await waitLibraryReady(P(), 30_000);
    await sleep(500);
  };
  const openBook = async (id, label) => {
    await openCard(P(), id);
    await waitState(P(), (s) => s.bsBook === id && s.bsPage !== null, 25_000, `açılış ${label}`);
    await sleep(1600);
  };
  const invoke = (cmd, args) => ipcInvoke(P(), cmd, args);
  /** Waits until the publisher fonts are loaded (FontFace status `loaded`); a timeout is an error if they are not. */
  const waitFacesLoaded = async () => {
    await P().waitForFunction(
      () => {
        const faces = [...document.fonts].filter((face) => /^"?bsb\d+-/.test(face.family));
        return faces.length >= 2 && faces.every((face) => face.status === 'loaded');
      },
      null,
      { timeout: 15_000 },
    );
    await sleep(400);
  };
  const lookOpen = async ({ typography = true } = {}) => {
    if ((await P().locator('#bs-rd-viewpop').count()) === 0) await clickTool('[data-act="look"]');
    // The Text layout section is not drawn in a PDF: the window itself is awaited.
    await P().waitForSelector(typography ? '[data-bs-typography]' : '#bs-rd-viewpop', {
      timeout: 6000,
    });
    await sleep(300);
  };
  const lookClose = async () => {
    await P().keyboard.press('Escape');
    await sleep(500);
  };
  const chooseFont = async (value) => {
    await lookOpen();
    await P()
      .locator(`[data-bs-typo-field="font"][data-value="${value}"]`)
      .first()
      .click({ timeout: 6000 });
    await sleep(1800);
  };
  const savedFont = async () => {
    const row = await invoke('setting_get', { key: 'reader.typography.layout' });
    return row ? JSON.parse(row.value_json).font : null;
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
    entry.consoleErrorTexts = errors
      .slice(0, 3)
      .map((e) => `${mask(e.text).slice(0, 120)} @${e.where ?? ''}`);
    entry.pageErrors = rec.pageErrors.length - p0;
    entry.externalRequests = externalRequests(rec.requests.slice(r0)).length;
    report.steps.push(entry);
    console.log(
      `[${entry.status.toUpperCase()}] ${id} ${name}${entry.note ? ` — ${entry.note}` : ''}`,
    );
    writeReport();
  };

  const need = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  try {
    await step('00', 'exe açılışı (izole veri), Demirhane gündüz, EN', async () => {
      await launch('main');
      await setLook(COMBOS[0]);
      const vp = await P().evaluate(() => ({
        w: innerWidth,
        h: innerHeight,
        dpr: devicePixelRatio,
      }));
      nativeDpr = vp.dpr > 0 ? vp.dpr : 1;
      return `viewport ${vp.w}x${vp.h} dpr=${vp.dpr}`;
    });

    await step('00b', 'sentetik dosyaları ekle (open_picked_path)', async () => {
      const failures = {};
      for (const [key, file] of Object.entries(files)) {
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
      const missing = Object.keys(files).filter((key) => !ids[key]);
      need(
        missing.length === 0,
        `eklenemedi: ${missing
          .map((key) => `${key}${failures[key] ? ` (${failures[key]})` : ''}`)
          .join(', ')}`,
      );
      return Object.keys(ids).join(', ');
    });

    // ---- 1) EPUB: default = the book's own fonts
    await step(
      'E1',
      'EPUB varsayılan: kitabın @font-face yazı tipleri yüklenir ve uygulanır',
      async () => {
        const uiBefore = await P().evaluate(() => getComputedStyle(document.body).fontFamily);
        await P().evaluate(() => {
          window.__csp = [];
          document.addEventListener('securitypolicyviolation', (e) =>
            window.__csp.push(
              `${e.violatedDirective}|${e.sourceFile}:${e.lineNumber}|${e.sample}|${e.blockedURI}`,
            ),
          );
        });
        await openBook(ids.fonts, 'epub-fonts');
        const csp = await P().evaluate(() => window.__csp);
        need(csp.length === 0, `CSP ihlali: ${JSON.stringify(csp)}`);
        await waitFacesLoaded();
        const m = await P().evaluate(PROBE_EPUB);
        need(m.font === 'book', `yazı tipi ayarı ${m.font} (beklenen book; varsayılan)`);
        need(/-b-/.test(m.css ?? ''), `stil anahtarı ${m.css}`);
        need(/^"?bsb\d+-/.test(m.h1Family ?? ''), `başlık ailesi ${m.h1Family}`);
        need(/^"?bsb\d+-/.test(m.pFamily ?? ''), `gövde ailesi ${m.pFamily}`);
        need(m.pStyle === 'italic', `gövde font-style ${m.pStyle}`);
        need(m.pAlign === 'justify', `hizalama ${m.pAlign}`);
        need(m.h1Transform === 'uppercase', `başlık text-transform ${m.h1Transform}`);
        need(
          /^(1\.5em|2\d(\.\d+)?px|3\d(\.\d+)?px)$/.test(m.pIndent ?? ''),
          `girinti ${m.pIndent}`,
        );
        need(m.smallVariant === 'small-caps', `font-variant-caps ${m.smallVariant}`);
        need(
          m.faces.length >= 2 && m.faces.every((f) => f.status === 'loaded'),
          `yazı tipleri ${JSON.stringify(m.faces)}`,
        );
        // The publisher font does not change the app's UI or fonts.
        need(m.bodyFamily === uiBefore, `arayüz yazı tipi değişti: ${uiBefore} -> ${m.bodyFamily}`);
        return `${await snap('fonts-epub-book-day-en')} h1=${m.h1Family.slice(0, 18)} faces=${m.faces.length}`;
      },
    );

    await step(
      'E2',
      'EPUB zararlı yayıncı CSS: arayüze/ağa sızmaz, güvenli alt küme uygulanır',
      async () => {
        const m = await P().evaluate(PROBE_EPUB);
        need(m.h1Position !== 'fixed', `başlık position ${m.h1Position} (CSS position atılmalı)`);
        need(m.pDisplay !== 'none', 'gövde display:none uygulandı');
        need(m.bodyBefore === 'none' || m.bodyBefore === 'normal', `body::before ${m.bodyBefore}`);
        need(m.uiHidden === 0, `${m.uiHidden} arayüz düğmesi gizlendi`);
        need(m.inlineAlign === 'center', `satır içi hizalama ${m.inlineAlign}`);
        need(m.inlinePosition !== 'fixed', `satır içi position ${m.inlinePosition}`);
        need(m.pColor !== 'rgb(255, 0, 0)', 'yayıncı rengi uygulandı (okuma teması ezilmemeli)');
        // No external request from the linked stylesheet and @font-face: `step` requires the external request count to be 0 (report).
        return `ok; inline=${m.inlineAlign}`;
      },
    );

    await step(
      'E3',
      'Aa paneli: Yazı tipi üç seçenek, "Kitabın kendi" seçili ve açıklamalı',
      async () => {
        await lookOpen();
        const info = await P().evaluate(() => {
          const radios = [...document.querySelectorAll('[data-bs-typo-field="font"]')];
          return {
            values: radios.map((r) => r.getAttribute('data-value')),
            checked:
              radios
                .find((r) => r.getAttribute('aria-checked') === 'true')
                ?.getAttribute('data-value') ?? null,
            label: radios.find((r) => r.getAttribute('data-value') === 'book')?.textContent ?? '',
            hint:
              document
                .querySelector('[data-bs-typography-font-hint]')
                ?.getAttribute('data-bs-typography-font-hint') ?? null,
          };
        });
        need(info.values.join() === 'book,serif,sans', `seçenekler ${info.values}`);
        need(info.checked === 'book', `seçili ${info.checked}`);
        need(BOOK_LABEL[combo.lang].test(info.label), `etiket ${info.label}`);
        need(info.hint === 'carried', `açıklama ${info.hint}`);
        const file = await snap('fonts-panel-book-day-en');
        await lookClose();
        return file;
      },
    );

    await step('E4', 'Seçim kitabın yazı tipinde de locator üretir', async () => {
      const found = await P().evaluate((needle) => {
        const root = document.querySelector('.bs-epub-chapter');
        if (!root) return false;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = (node.textContent ?? '').indexOf(needle);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          return true;
        }
        return false;
      }, 'Işık');
      need(found, 'seçilecek sözcük yok');
      await P().waitForFunction(
        () => document.documentElement.dataset.bsSelection !== undefined,
        null,
        {
          timeout: 4000,
        },
      );
      return 'seçim ok';
    });

    await step(
      'E5',
      'Yazı tipi = Inter: yayıncı ailesi bırakılır, biçim kalır; Kitabın kendi geri getirir',
      async () => {
        await chooseFont('sans');
        await lookClose();
        const app = await P().evaluate(PROBE_EPUB);
        need(app.font === 'sans', `ayar ${app.font}`);
        need(/-a-/.test(app.css ?? ''), `stil anahtarı ${app.css}`);
        need(
          !/bsb\d+-/.test(`${app.h1Family} ${app.pFamily}`),
          `yayıncı ailesi sürüyor: ${app.h1Family}`,
        );
        need(/inter/i.test(app.pFamily ?? ''), `gövde ailesi ${app.pFamily}`);
        need(
          app.pStyle === 'italic' && app.pAlign === 'justify',
          'yayıncı biçimi (italik/hizalama) kayboldu',
        );
        const saved = await savedFont();
        need(saved === 'sans', `Rust ayarı ${saved}`);
        const file = await snap('fonts-epub-app-inter-day-en');
        await chooseFont('book');
        await lookClose();
        await waitFacesLoaded();
        const back = await P().evaluate(PROBE_EPUB);
        need(
          back.font === 'book' && /^"?bsb\d+-/.test(back.h1Family ?? ''),
          `geri dönüş ${back.h1Family}`,
        );
        return `${file} aile=${app.pFamily?.slice(0, 20)}`;
      },
    );

    // ---- 2) An EPUB with no fonts in the book (the publisher CSS is only malicious): the reading font
    await step(
      'E6',
      'Zararlı style.css (display:none, renk): metin görünür, okuma teması kalır',
      async () => {
        await toLibrary();
        await openBook(ids.plain, 'epub3');
        const m = await P().evaluate(PROBE_EPUB);
        need(m.pDisplay !== 'none', 'display:none uygulandı');
        need(m.text.length > 5, 'metin görünmüyor');
        need(!/bsb\d+-/.test(`${m.h1Family} ${m.pFamily}`), 'yayıncı ailesi uygulandı');
        return `${await snap('fonts-epub-plain-day-en')} metin="${m.text.slice(0, 24)}"`;
      },
    );

    // ---- 3) DOCX: the document font
    await step(
      'D1',
      'DOCX: belge yazı tipi (Georgia) yerel font olarak uygulanır; Inter ile bırakılır',
      async () => {
        await toLibrary();
        await openBook(ids.docx, 'docx');
        const m = await P().evaluate(PROBE_TEXT);
        need(m !== null, 'metin yüzeyi yok');
        need(m.font === 'book' && m.bookFont, `öznitelikler ${JSON.stringify(m)}`);
        need(/Georgia/.test(m.variable), `değişken ${m.variable}`);
        need(/^"?Georgia/.test(m.family), `aile ${m.family}`);
        await lookOpen();
        const hint = await P().evaluate(
          () =>
            document
              .querySelector('[data-bs-typography-font-hint]')
              ?.getAttribute('data-bs-typography-font-hint') ?? null,
        );
        need(hint === 'carried', `açıklama ${hint}`);
        const file = await snap('fonts-docx-book-day-en');
        await lookClose();
        await chooseFont('sans');
        await lookClose();
        const app = await P().evaluate(PROBE_TEXT);
        need(/inter/i.test(app.family) && !/Georgia/.test(app.family), `Inter aile ${app.family}`);
        await chooseFont('book');
        await lookClose();
        return `${file} aile=${m.family.slice(0, 30)}`;
      },
    );

    // ---- 4) TXT: no font -> an explained fallback
    await step(
      'T1',
      'TXT: kitabın yazı tipi yok; açıklama okuma yazı tipine düştüğünü söyler',
      async () => {
        await toLibrary();
        await openBook(ids.txt, 'txt');
        const m = await P().evaluate(PROBE_TEXT);
        need(m !== null && m.font === 'book' && !m.bookFont, `öznitelikler ${JSON.stringify(m)}`);
        need(/source serif/i.test(m.family), `aile ${m.family}`);
        await lookOpen();
        const hint = await P().evaluate(
          () =>
            document
              .querySelector('[data-bs-typography-font-hint]')
              ?.getAttribute('data-bs-typography-font-hint') ?? null,
        );
        need(hint === 'fallback', `açıklama ${hint}`);
        const file = await snap('fonts-txt-fallback-day-en');
        await lookClose();
        return file;
      },
    );

    // ---- 5) PDF: behavior does not change
    await step(
      'P1',
      'PDF: Metin düzeni bölümü hiç çizilmez (ADR-058: çalışmayan denetim gösterilmez)',
      async () => {
        if (!ids.pdf) throw new SkipStep('PDF korpusu yok (BS_SHOT_CORPUS)');
        await toLibrary();
        await openBook(ids.pdf, 'pdf');
        await lookOpen({ typography: false });
        const info = await P().evaluate(() => ({
          section: document.querySelector('[data-bs-typography]') !== null,
          fields: document.querySelectorAll('[data-bs-typo-field]').length,
          hint: document.querySelector('[data-bs-typography-font-hint]') !== null,
          crop: document.querySelector('[data-bs-crop-section]') !== null,
        }));
        // The window is open and the edge-trim section (PDF-specific) is present; the text layout section/fields and the hint are absent.
        need(
          !info.section && info.fields === 0 && !info.hint && info.crop,
          `PDF ${JSON.stringify(info)}`,
        );
        const file = await snap('fonts-pdf-disabled-day-en');
        await lookClose();
        return file;
      },
    );

    // ---- 6) Settings > Reading + persistence
    await step(
      'S1',
      'Ayarlar > Okuma: yazı tipi seçimi Rust ayarına yazılır, kapat-aç sonrası geri gelir',
      async () => {
        await toLibrary();
        await clickTool('.bs-pers');
        await clickTool('[data-bs-all-settings]');
        await P().waitForFunction(() => location.search.includes('view=settings'), null, {
          timeout: 8000,
        });
        await clickTool('[data-tab="reading"]');
        await P().waitForSelector('[data-bs-typo-preview]', { timeout: 6000 });
        const options = await P().evaluate(() =>
          [...document.querySelectorAll('[role="radiogroup"]')]
            .map((g) => [...g.querySelectorAll('[role="radio"]')].map((r) => r.textContent ?? ''))
            .find((labels) => labels.some((l) => /Book.s own|Kitabın kendi/.test(l))),
        );
        need(options && options.length === 3, `Ayarlar seçenekleri ${JSON.stringify(options)}`);
        const file = await snap('fonts-settings-book-day-en');
        await P()
          .getByRole('radio', { name: 'Inter', exact: true })
          .first()
          .click({ timeout: 6000 });
        await sleep(1200);
        need((await savedFont()) === 'sans', 'Rust ayarı sans değil');
        await restart('restart');
        need((await savedFont()) === 'sans', 'yeniden başlatınca ayar geri gelmedi');
        // Return to the default: "The book's own".
        await invoke('setting_set', {
          key: 'reader.typography.layout',
          valueJson: JSON.stringify({
            preset: 'balanced',
            lineSpacing: 'normal',
            measure: 'medium',
            font: 'book',
            margin: 'medium',
          }),
        });
        return `${file} kalıcı`;
      },
    );

    // ---- 7) Smithy night TR, Minimal light EN; 125% / 200%
    for (const next of COMBOS.slice(1)) {
      await step(`V-${next.key}`, `EPUB kitabın yazı tipi + panel: ${next.key}`, async () => {
        await setLook(next);
        await openBook(ids.fonts, 'epub-fonts');
        await waitFacesLoaded();
        const m = await P().evaluate(PROBE_EPUB);
        need(m.font === 'book' && /^"?bsb\d+-/.test(m.h1Family ?? ''), `ailelere ${m.h1Family}`);
        const a = await snap(`fonts-epub-book-${next.key}`);
        await lookOpen();
        const label = await P().evaluate(
          () =>
            document.querySelector('[data-bs-typo-field="font"][data-value="book"]')?.textContent ??
            '',
        );
        need(BOOK_LABEL[next.lang].test(label), `etiket ${label}`);
        const b = await snap(`fonts-panel-book-${next.key}`);
        await lookClose();
        return `${a} ${b}`;
      });
    }

    for (const dpr of [1.25, 2]) {
      await step(
        `Z-${dpr}`,
        `%${dpr * 100}: EPUB kitabın yazı tipi (Demirhane gündüz EN)`,
        async () => {
          await setLook(COMBOS[0]);
          const size = await P().evaluate(() => ({ width: innerWidth, height: innerHeight }));
          await setViewport(size, dpr);
          await openBook(ids.fonts, 'epub-fonts');
          await waitFacesLoaded();
          const m = await P().evaluate(PROBE_EPUB);
          need(/^"?bsb\d+-/.test(m.h1Family ?? ''), `başlık ailesi ${m.h1Family}`);
          const file = await snap(`fonts-epub-book-dpr${String(dpr).replace('.', '')}`);
          await clearViewport();
          return file;
        },
      );
    }

    await step('Z-end', 'kitap dosyalarının baytları değişmedi (SHA-256)', async () => {
      for (const [key, file] of Object.entries(files)) {
        need(sha(file) === shaBefore[key], `${key} dosyası değişti`);
      }
      return `${Object.keys(files).length} dosya aynı`;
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
  if (failed.length > 0 || report.totals.externalRequests > 0) process.exitCode = 1;
} catch (error) {
  console.error(`HATA: ${error?.message ?? error}`);
  process.exitCode = 1;
  writeReport();
} finally {
  lock.release();
}
