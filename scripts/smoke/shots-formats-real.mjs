#!/usr/bin/env node
// Real-exe "formats" run: CBR (RAR) and DOCX end to end (it only produces evidence).
// Scope: import (open_picked_path) -> library -> open -> highlight/bookmark -> progress -> close and reopen the app,
// the place left off; for DOCX the reading layout preset, search (fold), a malicious document (external requests 0,
// no script/macro/external link); for CBR RAR4/RAR5, selection by signature (a .cbr with ZIP bytes), error states
// (empty/encrypted/multi-part/corrupt archive; corrupt/encrypted/empty DOCX) in EN + TR and that the sha256 of the library file
// does not change. No personal files: the corpus is produced in this run with `generate-docx.mjs` / `generate-cbr.mjs`.
// Usage: node scripts/smoke/shots-formats-real.mjs   (pnpm shots:formats)
// Prerequisite: `pnpm build` + `pnpm tauri build --no-bundle` (target/release/booksmith-tauri.exe or BS_EXE).
// Output: BS_SHOT_OUT (default %TEMP%\bs-formats\out): PNGs and report.json. Data is isolated (APPDATA temporary).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EXPECTED_ERROR_CODES as CBR_ERRORS, generateCbr } from '../corpus/generate-cbr.mjs';
import { EXPECTED_ERROR_CODES as DOCX_ERRORS, generateDocx } from '../corpus/generate-docx.mjs';
import { createHelpers, ipcInvoke, refreshLibrary } from './helpers.mjs';
import { externalRequests, sleep } from './pure.mjs';
import { closeSession, findFreePort, launchSession, resolveExe, testEnv } from './session.mjs';
import { wakePointer } from './steps/_u-page.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = path.join(os.tmpdir(), 'bs-formats');
const OUT = process.env.BS_SHOT_OUT ?? path.join(ROOT, 'out');
const WORK = path.join(ROOT, `work-${Date.now()}`);
const CORPUS = path.join(WORK, 'corpus');
const REPORT_FILE = path.join(OUT, 'report.json');

/** The expected text (EN/TR) and code on the error screen; the texts are the same as in i18n. */
const MESSAGES = {
  'no-pages': { en: /no page images/i, tr: /sayfa görseli yok/i },
  'encrypted-archive': { en: /password protected/i, tr: /parolayla korunuyor/i },
  'multivolume-archive': { en: /split across several files/i, tr: /birkaç dosyaya bölünmüş/i },
  'invalid-archive': { en: /not a valid book archive/i, tr: /geçerli bir kitap arşivi değil/i },
  'invalid-document': { en: /not a valid Word/i, tr: /geçerli bir Word/i },
  'encrypted-document': { en: /password protected/i, tr: /parolayla korunuyor/i },
  'empty-text': { en: /text file is empty/i, tr: /metin dosyası boş/i },
};

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const report = { startedAt: new Date().toISOString(), steps: [], sessions: [], finished: false };

function writeReport() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

async function main() {
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe)) throw new Error(`release exe yok: ${exe}`);
  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (name.endsWith('.png') || name === 'report.json') fs.rmSync(path.join(OUT, name));
  }
  generateDocx({ outDir: CORPUS, profile: 'all' });
  generateCbr({ outDir: CORPUS, profile: 'all' });
  const file = (name) => path.join(CORPUS, name);
  const hashes = new Map(fs.readdirSync(CORPUS).map((name) => [name, sha(file(name))]));

  const appData = path.join(WORK, 'AppData', 'Roaming');
  const localAppData = path.join(WORK, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // The CBR/DOCX corpus is generated under `WORK/corpus`; it cannot leave the shared test root.
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { work: CORPUS },
    ),
  };
  const helpers = createHelpers({ shotDir: OUT, repo: REPO });
  const { mask, waitState, waitLibraryReady, libraryCards, shot, openCard, readState } = helpers;
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  let session = null;
  const P = () => session.page;
  const ids = {};

  const launch = async (label) => {
    const port = await findFreePort();
    session = await launchSession({ env, exe, rec, label, port, mask });
    report.sessions.push({ label, cdpPort: port });
    await waitLibraryReady(P(), 30_000);
  };
  const restart = async (label) => {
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
  const invoke = (cmd, args) => ipcInvoke(P(), cmd, args);
  const toLibrary = async () => {
    // If already in the library (no back button) just wait for it to be ready.
    if ((await P().locator('[data-bs-library]').count()) === 0) {
      await waitLibraryReady(P());
      return;
    }
    await wakePointer(P());
    await P().locator('[data-bs-library]').first().click({ timeout: 8000 });
    await waitLibraryReady(P());
  };
  const setLook = async (theme, lang) => {
    // If a step fails on an assert it may remain in the reader (the end-of-step cleanup
    // is skipped). In that case the reload below happens on `?view=reader` and
    // `waitLibraryReady` rightly fails; that is why we first return to the library.
    await toLibrary();
    await P().evaluate(
      ([th, lg]) => {
        localStorage.setItem('bs.theme', th);
        localStorage.setItem('bs.lang', lg);
      },
      [theme, lang],
    );
    // Reloading while an IPC call is in flight prints "Couldn't find callback id" to the console.
    await sleep(1500);
    await P().reload();
    await waitLibraryReady(P(), 30_000);
    await sleep(500);
  };
  const openBook = async (id, label) => {
    await openCard(P(), id);
    await waitState(P(), (s) => s.bsBook === id && s.bsPage !== null, 25_000, `açılış ${label}`);
    await sleep(1200);
    return readState(P());
  };
  const goToPage = async (n, { saved = true } = {}) => {
    await wakePointer(P());
    await P().locator('.bs-rd-pgin').fill(String(n));
    await P().keyboard.press('Enter');
    // `saved`: also wait for the progress to be written durably (the save may lag on the last page; not needed when navigating).
    await waitState(
      P(),
      (s) => (saved ? s.progressPage : s.bsPage) === String(n),
      15_000,
      `sayfa ${n}`,
    );
    await sleep(saved ? 1500 : 600);
    // If the page box keeps focus, shortcuts like `b` are typed into the box.
    await P().evaluate(() => document.activeElement?.blur?.());
  };
  const addFile = async (name) => {
    const grant = await invoke('test_register_book', { path: file(name) });
    const summary = await invoke('open_picked_path', { grant });
    if (summary === null) throw new Error(`eklenemedi: ${name}`);
    ids[name] = summary.id;
    return summary;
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

  /** A book that fails to open in the reader: the code and text of the error screen. */
  // For a book that cannot be opened only Back + title are in the toolbar; the card is error-specific (no "try again" for a permanent
  // error), a single action "Back to library", the technical code collapsed (<details>, in the DOM but not visible).
  const RETRY_HINT = /Try opening the file again|yeniden açmayı deneyin/;
  const openFailing = async (name, expectedCode, lang) => {
    await openCard(P(), ids[name]);
    await P().waitForSelector('[role="alert"] .bs-rd-error-details', { timeout: 20_000 });
    const veil = await P().evaluate(() => {
      const card = document.querySelector('[role="alert"]');
      const bar = document.querySelector('.bs-rd-bar');
      return {
        body: card?.querySelector('.bs-rd-state-body')?.textContent ?? '',
        text: card?.textContent ?? '',
        code: card?.querySelector('.bs-rd-state-code')?.textContent ?? '',
        kind: card?.getAttribute('data-bs-error-kind') ?? '',
        detailsOpen: card?.querySelector('details')?.open ?? null,
        codeVisible: (() => {
          const node = card?.querySelector('.bs-rd-state-code');
          if (!node) return false;
          return typeof node.checkVisibility === 'function'
            ? node.checkVisibility({
                contentVisibilityAuto: true,
                visibilityProperty: true,
                opacityProperty: true,
              })
            : node.getBoundingClientRect().height > 0;
        })(),
        back: card?.querySelector('[data-bs-error-back]')?.textContent ?? '',
        barButtons: bar ? bar.querySelectorAll('button').length : -1,
        barLinks: bar ? bar.querySelectorAll('a').length : -1,
        pageBox: document.querySelector('.bs-rd-pgin') !== null,
        slider: document.querySelector('[role="slider"]') !== null,
        footHidden: document.querySelector('.bs-rd-foot')?.hasAttribute('hidden') ?? null,
      };
    });
    if (!veil.code.includes(expectedCode))
      throw new Error(`kod ${JSON.stringify(veil.code)} (beklenen ${expectedCode})`);
    if (!MESSAGES[expectedCode][lang].test(veil.body))
      throw new Error(`${lang} metin beklenenle uyuşmuyor: ${JSON.stringify(veil.body)}`);
    if (/invalid-|encrypted-|multivolume-/.test(veil.body)) throw new Error('ham kod metne sızdı');
    if (veil.barButtons !== 0 || veil.barLinks !== 1 || veil.pageBox || veil.slider)
      throw new Error(`R1: çubukta yalnız Geri olmalı: ${JSON.stringify(veil)}`);
    if (veil.footHidden !== true) throw new Error('R1: alt ilerleme şeridi gizli olmalı');
    if (veil.detailsOpen !== false || veil.codeVisible)
      throw new Error('R1: teknik kod katlı olmalı');
    if (veil.kind === 'permanent' && RETRY_HINT.test(veil.text))
      throw new Error(`R1: kalıcı hatada "yeniden deneyin" yazıyor: ${JSON.stringify(veil.text)}`);
    if (!veil.back) throw new Error('R1: Kütüphaneye dön eylemi yok');
    return veil.body;
  };

  // In continuous mode several page articles can be in the DOM: all of them are collected.
  const articleFacts = () =>
    P().evaluate(() => {
      const articles = [...document.querySelectorAll('.bs-text-article')];
      if (articles.length === 0) return null;
      const count = (selector) =>
        articles.reduce((sum, node) => sum + node.querySelectorAll(selector).length, 0);
      const first = (selector) =>
        articles.map((node) => node.querySelector(selector)?.textContent ?? null).find(Boolean) ??
        null;
      return {
        articles: articles.length,
        text: articles.map((node) => node.textContent ?? '').join(' '),
        h1: first('h1'),
        h2: count('h2'),
        strong: first('strong'),
        em: first('em'),
        bullets: count('ul > li'),
        numbered: count('ol > li'),
        imageMarkers: count('.bs-text-image'),
        anchors: count('a, img, script, iframe, style, [onerror], [onclick]'),
        lines: articles[0].dataset.bsLines ?? null,
      };
    });
  const highlightMarks = () =>
    P().evaluate(() => document.querySelectorAll('[data-bs-text-highlights] > *').length);
  // Exit with the card's own "Back to library" action (the toolbar Back link is tested separately with `toLibrary`).
  const goBackAfterError = async () => {
    await P().locator('[data-bs-error-back]').first().click({ timeout: 8000 });
    await waitLibraryReady(P());
  };

  try {
    await step('00', 'exe açılışı (izole veri)', async () => {
      await launch('main');
      return 'ok';
    });

    // ---- 1) import
    await step(
      'F0',
      'DOCX + CBR dosyaları içe aktarılır; DOCX `text`, CBR `cbr` olarak kaydolur',
      async () => {
        const added = {};
        for (const name of fs.readdirSync(CORPUS)) {
          const summary = await addFile(name);
          added[name] = summary.format;
        }
        for (const [name, format] of Object.entries(added)) {
          const expected = name.endsWith('.docx') ? 'text' : 'cbr';
          if (format !== expected)
            throw new Error(`${name}: format=${format} (beklenen ${expected})`);
        }
        await refreshLibrary(P());
        await waitLibraryReady(P());
        const cards = await libraryCards(P());
        if (cards.length !== fs.readdirSync(CORPUS).length)
          throw new Error(`kart sayısı ${cards.length}`);
        return `${cards.length} kart; ${await snap('fmt-library-day-en')}`;
      },
    );

    await step('F1', 'Kayıtlı biçimler: CBR `cbr`, DOCX `text` (DB CHECK değişmedi)', async () => {
      const page = await invoke('library_books', { offset: 0, limit: 50 });
      const formats = page.items.map((b) => b.format);
      if (!formats.includes('cbr') || !formats.includes('text'))
        throw new Error(`kayıtlı biçimler ${JSON.stringify([...new Set(formats)])}`);
      return `cbr=${formats.filter((f) => f === 'cbr').length} text=${formats.filter((f) => f === 'text').length}`;
    });

    // ---- 2) DOCX reading
    await step(
      'D1',
      'DOCX açılır: başlık, kalın/italik, liste, tablo, görsel işareti, çok sayfa',
      async () => {
        const st = await openBook(ids['synthetic-docx-tr.docx'], 'docx');
        if (Number(st.bsPages) < 4) throw new Error(`sayfa sayısı ${st.bsPages}`);
        const facts = await articleFacts();
        if (facts === null) throw new Error('metin makalesi yok');
        if (facts.h1 !== 'Kızıl Haritacı') throw new Error(`h1=${facts.h1}`);
        if (facts.strong !== 'kalın başlangıç') throw new Error(`strong=${facts.strong}`);
        if (facts.em !== 'italik vurgu') throw new Error(`em=${facts.em}`);
        if (!facts.text.includes('Işık, İstanbul’un')) throw new Error('Türkçe metin yok');
        if (facts.anchors !== 0) throw new Error(`bağlantı/görsel/betik düğümü ${facts.anchors}`);
        return `${await snap('fmt-docx-open-day-en')} sayfa=${st.bsPage}/${st.bsPages} h2=${facts.h2}`;
      },
    );

    await step(
      'D1b',
      'DOCX sayfa 1: liste (3 madde, 2 numaralı), tablo satırı, görsel işareti, dipnot',
      async () => {
        // The first section (list/table/image) may not be on page 1: browse the pages and collect.
        const total = Number((await readState(P())).bsPages);
        const seen = { bullets: 0, numbered: 0, imageMarkers: 0, table: false, footnote: false };
        for (let n = 1; n <= total; n += 1) {
          if (n > 1) {
            await goToPage(n, { saved: false });
          }
          const facts = await articleFacts();
          seen.bullets = Math.max(seen.bullets, facts.bullets);
          seen.numbered = Math.max(seen.numbered, facts.numbered);
          seen.imageMarkers = Math.max(seen.imageMarkers, facts.imageMarkers);
          seen.table ||= facts.text.includes('Işıl | İzmir | 1999');
          seen.footnote ||= /\[1\] Dipnot/.test(facts.text);
          if (seen.bullets && seen.numbered && seen.imageMarkers && seen.table && seen.footnote)
            break;
        }
        if (seen.bullets < 3) throw new Error(`madde ${seen.bullets}`);
        if (seen.numbered < 2) throw new Error(`numaralı ${seen.numbered}`);
        if (seen.imageMarkers < 1)
          throw new Error('görsel işareti yok (atlanan görsel belli değil)');
        if (!seen.table) throw new Error('tablo satırı yok');
        if (!seen.footnote)
          throw new Error(
            `dipnot yok (makale=${(await articleFacts())?.articles}, son metin=${JSON.stringify(((await articleFacts())?.text ?? '').slice(-160))})`,
          );
        return JSON.stringify(seen);
      },
    );

    await step('D2', 'DOCX: metin seç -> Vurgula; highlight kaydı text locator taşır', async () => {
      await goToPage(1);
      const needle = 'dar sokaklarında';
      const found = await P().evaluate((text) => {
        const article = document.querySelector('.bs-text-article');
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
      if (!found) throw new Error('sayfa 1 metninde seçilecek sözcük yok');
      await P().waitForFunction(
        () => document.documentElement.dataset.bsSelection !== undefined,
        null,
        {
          timeout: 4000,
        },
      );
      await P()
        .locator('.bs-rd-sel button')
        .filter({ hasText: /Highlight|Vurgula/ })
        .first()
        .click({ timeout: 4000 });
      await sleep(900);
      const rows = await invoke('annotation_list', { bookId: ids['synthetic-docx-tr.docx'] });
      const highlight = rows.find((row) => row.kind === 'highlight');
      if (!highlight) throw new Error('highlight kaydı yok');
      const locator = JSON.parse(highlight.locator_json);
      if (locator.type !== 'text' || locator.page !== 1) throw new Error(highlight.locator_json);
      if (highlight.quote !== needle) throw new Error(`alıntı ${highlight.quote}`);
      const marks = await highlightMarks();
      if (marks < 1) throw new Error('highlight çizilmedi');
      return `${await snap('fmt-docx-highlight-day-en')} alıntı="${highlight.quote}" işaret=${marks}`;
    });

    await step('D3', 'DOCX arama: "istanbul" (küçük harf) İstanbul bulur (fold)', async () => {
      await wakePointer(P());
      await P().locator('[data-act="search"]').first().click({ timeout: 8000 });
      await P().waitForSelector('[data-bs-search-input]', { timeout: 6000 });
      await P().fill('[data-bs-search-input]', 'istanbul');
      await P().keyboard.press('Enter');
      await sleep(1200);
      const count = (await P().locator('[data-bs-search-count]').first().textContent()) ?? '';
      await P().keyboard.press('Escape');
      if (!/[1-9]/.test(count)) throw new Error(`sayaç ${JSON.stringify(count)}`);
      return `sayaç=${count.trim()}`;
    });

    await step(
      'D4',
      'DOCX okuma düzeni ön ayarı (ADR-050): Rahat -> satır aralığı uygulanır',
      async () => {
        await wakePointer(P());
        if ((await P().locator('#bs-rd-viewpop').count()) === 0)
          await P().locator('[data-act="look"]').first().click({ timeout: 8000 });
        await P().waitForSelector('[data-bs-typography]', { timeout: 6000 });
        await P().locator('[data-bs-typo-preset="comfortable"]').first().click({ timeout: 6000 });
        await sleep(1800);
        const facts = await articleFacts();
        const file1 = await snap('fmt-docx-preset-comfortable-day-en');
        await P().keyboard.press('Escape');
        await sleep(400);
        if (facts?.lines !== 'relaxed') throw new Error(`satır aralığı ${facts?.lines}`);
        return `${file1} lines=${facts.lines}`;
      },
    );

    await step(
      'D5',
      'DOCX ilerleme: sayfa 3; kapat-aç: aynı sayfada, highlight duruyor',
      async () => {
        await goToPage(3);
        await toLibrary();
        await restart('restart-docx');
        const st = await openBook(ids['synthetic-docx-tr.docx'], 'docx (yeniden açılış)');
        if (st.bsPage !== '3') throw new Error(`kaldığı sayfa ${st.bsPage} (beklenen 3)`);
        await goToPage(1);
        const marks = await highlightMarks();
        if (marks < 1) throw new Error('highlight yeniden açılışta çizilmedi');
        return `sayfa=${st.bsPage} işaret=${marks} ${await snap('fmt-docx-resumed-day-en')}`;
      },
    );

    await step(
      'D6',
      'Zararlı DOCX: dış bağlantı/alan/makro/altChunk/varlık metin değil; dış istek 0',
      async () => {
        await toLibrary();
        await openBook(ids['synthetic-docx-hostile.docx'], 'docx hostile');
        const facts = await articleFacts();
        if (!facts.text.includes('dış bağlantı metni ve alan sonucu'))
          throw new Error('bağlantı metni yok');
        if (!facts.text.includes('&b; &x; son')) throw new Error('varlıklar genişletilmemeli');
        for (const secret of ['evil', 'gizli', 'GIZLI', 'MAKRO', 'OLE-', 'ALTCHUNK', 'AAAA']) {
          if (facts.text.includes(secret)) throw new Error(`sızdı: ${secret}`);
        }
        if (facts.anchors !== 0) throw new Error(`etkin düğüm ${facts.anchors}`);
        return snap('fmt-docx-hostile-day-en');
      },
    );

    for (const [name, code] of Object.entries(DOCX_ERRORS).map(([id, c]) => [`${id}.docx`, c])) {
      for (const [theme, lang] of [
        ['smithy-day', 'en'],
        ['smithy-night', 'tr'],
      ]) {
        await step(
          `DE-${code}-${lang}`,
          `DOCX hata (${name}): ${lang.toUpperCase()} metin, kod ${code}`,
          async () => {
            await toLibrary();
            await setLook(theme, lang);
            try {
              const body = await openFailing(name, code, lang);
              const shotFile = await snap(`fmt-docx-error-${code}-${lang}`);
              await goBackAfterError();
              return `"${body}" ${shotFile}`;
            } catch (error) {
              // Even if an error-card claim fails we return to the library: so that the next step
              // does not stay in the error reader (a chain failure); the original error is kept.
              await goBackAfterError().catch(() => undefined);
              throw error;
            }
          },
        );
      }
    }

    // ---- 3) CBR reading
    await step('C1', 'CBR (RAR5, 12 sayfa) açılır: sayfa sayısı, görsel yüklenir', async () => {
      await setLook('smithy-day', 'en');
      const st = await openBook(ids['synthetic-cbr-12p.cbr'], 'cbr');
      if (st.bsPages !== '12') throw new Error(`sayfa sayısı ${st.bsPages}`);
      // The comic engine draws the page onto a canvas: the size and painted pixels are checked.
      const img = await P().evaluate(() => {
        const node = document.querySelector('canvas.bs-comic-canvas');
        if (node === null) return null;
        const data = node.getContext('2d')?.getImageData(0, 0, node.width, node.height).data;
        let painted = 0;
        for (let i = 3; data && i < data.length; i += 4) if (data[i] !== 0) painted += 1;
        return { w: node.width, h: node.height, painted };
      });
      if (img === null || img.w < 100 || img.painted < 1000)
        throw new Error(`görsel ${JSON.stringify(img)}`);
      return `${await snap('fmt-cbr-open-day-en')} sayfa=${st.bsPage}/${st.bsPages} görsel=${img.w}x${img.h}`;
    });

    await step('C2', 'CBR: sayfa 5, yer imi (B); kaydı comic locator taşır', async () => {
      await goToPage(5);
      await P().keyboard.press('b');
      await sleep(700);
      const rows = await invoke('annotation_list', { bookId: ids['synthetic-cbr-12p.cbr'] });
      const mark = rows.find((row) => row.kind === 'bookmark');
      if (!mark) throw new Error('yer imi kaydı yok');
      const locator = JSON.parse(mark.locator_json);
      if (locator.type !== 'comic' || locator.page !== 5) throw new Error(mark.locator_json);
      return `${await snap('fmt-cbr-bookmark-day-en')} locator=${mark.locator_json}`;
    });

    await step('C3', 'CBR kapat-aç: kaldığı sayfa 5, yer imi duruyor', async () => {
      await toLibrary();
      await restart('restart-cbr');
      const st = await openBook(ids['synthetic-cbr-12p.cbr'], 'cbr (yeniden açılış)');
      if (st.bsPage !== '5') throw new Error(`kaldığı sayfa ${st.bsPage} (beklenen 5)`);
      const rows = await invoke('annotation_list', { bookId: ids['synthetic-cbr-12p.cbr'] });
      if (!rows.some((row) => row.kind === 'bookmark')) throw new Error('yer imi kayboldu');
      return `sayfa=${st.bsPage} ${await snap('fmt-cbr-resumed-day-en')}`;
    });

    await step(
      'C4',
      'CBR (RAR4, iç içe): 6 sayfa doğal sırada, ComicInfo başlığı, güvensiz ad atlandı',
      async () => {
        await toLibrary();
        const info = await invoke('comic_info', { bookId: ids['synthetic-cbr-rar4-nested.cbr'] });
        if (info.page_count !== 6) throw new Error(`sayfa ${info.page_count}`);
        if (info.title !== 'Kızıl Haritacı #2') throw new Error(`başlık ${info.title}`);
        const st = await openBook(ids['synthetic-cbr-rar4-nested.cbr'], 'rar4');
        return `${await snap('fmt-cbr-rar4-day-en')} sayfa=${st.bsPages} yazar=${info.author}`;
      },
    );

    await step('C5', 'ZIP baytlı .cbr imzayla açılır (4 sayfa)', async () => {
      await toLibrary();
      const st = await openBook(ids['synthetic-cbr-actually-zip.cbr'], 'zip-as-cbr');
      if (st.bsPages !== '4') throw new Error(`sayfa ${st.bsPages}`);
      return snap('fmt-cbr-actually-zip-day-en');
    });

    for (const [id, code] of Object.entries(CBR_ERRORS)) {
      for (const [theme, lang] of [
        ['smithy-day', 'en'],
        ['smithy-night', 'tr'],
      ]) {
        await step(
          `CE-${code}-${lang}`,
          `CBR hata (${id}): ${lang.toUpperCase()} metin, kod ${code}`,
          async () => {
            await toLibrary();
            await setLook(theme, lang);
            try {
              const body = await openFailing(`${id}.cbr`, code, lang);
              const shotFile = await snap(`fmt-cbr-error-${code}-${lang}`);
              await goBackAfterError();
              return `"${body}" ${shotFile}`;
            } catch (error) {
              // Even if an error-card claim fails we return to the library: the H1 waits for the library
              // screen; the original error is kept.
              await goBackAfterError().catch(() => undefined);
              throw error;
            }
          },
        );
      }
    }

    // ---- 4) the library files did not change
    await step(
      'H1',
      'kütüphane dosyaları salt okunur: tüm korpus dosyalarının sha256 değeri aynı',
      async () => {
        const changed = [];
        for (const [name, hash] of hashes) if (sha(file(name)) !== hash) changed.push(name);
        if (changed.length > 0) throw new Error(`değişti: ${changed.join(', ')}`);
        return `${hashes.size} dosya aynı`;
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
