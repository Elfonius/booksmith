#!/usr/bin/env node
// Produces the schema v1 fixture **with the phase-A exe** (not written by hand).
//
//   BS_EXE=<booksmith-phaseA.exe> node scripts/smoke/make-v1-fixture.mjs [--out scripts/smoke/fixtures/v1]
//
// Everything a real v1 database has goes through the exe's own write paths: synthetic PDFs are added with
// `open_picked_path`, highlights/notes/page notes/bookmarks are written with `annotation_create` (the app fills the FTS
// rows), two notes are soft-deleted (tombstones), progress is saved with `progress_save`; the WAL checkpoint is taken by
// closing the window. The raw database stays in the OS temp directory; only the output of `scrub-v1-fixture.mjs` (paths
// rewritten to a synthetic root, scanned) and the expected values (`expected.json`: id, text,
// progress; no paths) enter the repo.
//
// Safety: `BS_EXE` is REQUIRED (a fixture produced with an exe that upgrades the schema to v2 would not be v1); isolated
// `APPDATA`/`LOCALAPPDATA`; only the synthetic corpus (`corpus/generate-smoke-set.mjs`); the exe lock
// (`%TEMP%\booksmith-exe.lock`) is held for the whole run; the user's real data and library are not touched. No network.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ipcInvoke } from './helpers.mjs';
import { CLOSE_PS1 } from './pure.mjs';
import {
  acquireExeLock,
  appProcessCount,
  closeSession,
  findFreePort,
  killTree,
  launchSession,
  requestClose,
  testEnv,
  waitExit,
} from './session.mjs';
import { scrubFixture } from './scrub-v1-fixture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_OUT = path.join(REPO, 'scripts', 'smoke', 'fixtures', 'v1');

/** Number of notes per book (42 in total; 2 are deleted: 40 live notes). */
const NOTES_PER_BOOK = [18, 14, 10];
/** Book index -> page for which a progress record is written. */
const PROGRESS_PAGES = [7, 4, 2, 9];
/** Deleted notes: (book index, note index within that book). */
const DELETED = [
  [0, 2],
  [1, 4],
];
const KINDS = ['highlight', 'highlight', 'page_note', 'highlight', 'highlight', 'bookmark'];
const COLORS = ['yellow', 'green', 'blue', 'pink'];
const QUOTES = [
  'Işık yayıldı ve gölgeler geri çekildi',
  'İstanbul’da kâğıt ve mürekkep',
  'ÖĞRENCİ okul yolunda yürüdü',
  'Şiirin ritmi nefesle başlar',
  'ğüşiöç denemesi: ılık süt',
];
const NOTES = ['Kâğıt notu', 'Sonra tekrar oku', 'İlginç bir fikir', null, 'Çok önemli'];

const argValue = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

function locatorFor(page, quote, row) {
  const y = Math.round((0.1 + (row % 8) * 0.09) * 1000) / 1000;
  return JSON.stringify({
    v: 1,
    type: 'pdf',
    page,
    page_label: String(page),
    page_size: { w: 612, h: 792 },
    rotation: 0,
    segments: [{ page, rects: [{ x: 0.1, y, w: 0.3, h: 0.02 }] }],
    quote,
    prefix: '',
    suffix: '',
  });
}

async function main() {
  const out = path.resolve(argValue('out') ?? DEFAULT_OUT);
  const exe = process.env.BS_EXE;
  if (!exe) throw new Error('BS_EXE is required: point it at the Phase A exe (schema v1)');
  if (!fs.existsSync(exe)) throw new Error('BS_EXE does not exist');

  const lock = await acquireExeLock({ script: 'make-v1-fixture.mjs' });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-v1-fixture-'));
  let session = null;
  try {
    const running = appProcessCount();
    if (running !== 0)
      throw new Error(`booksmith-tauri is already running (${running}); close it first`);

    const appData = path.join(work, 'AppData', 'Roaming');
    const localAppData = path.join(work, 'AppData', 'Local');
    fs.mkdirSync(appData, { recursive: true });
    fs.mkdirSync(localAppData, { recursive: true });
    // The fixture corpus lives under `work/corpus`; it cannot be outside the shared test root.
    const env = {
      vars: testEnv({ ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData }, { work }),
    };

    const { generateSmokeSet } = await import('../corpus/generate-smoke-set.mjs');
    console.log('corpus: 6 synthetic PDFs + rotate90');
    const corpus = await generateSmokeSet({ outDir: path.join(work, 'corpus'), count: 6 });

    const rec = { console: [], pageErrors: [], requests: [], probes: [] };
    // The fixture must not add a v1 settings row: the welcome marker is not written (`onboardingDone: false`).
    session = await launchSession({
      env,
      exe,
      rec,
      label: 'fixture',
      port: await findFreePort(),
      onboardingDone: false,
    });
    const page = session.page;
    const invoke = (cmd, args) => ipcInvoke(page, cmd, args);

    const books = [];
    for (const file of corpus.files) {
      const grant = await invoke('test_register_book', { path: file });
      const summary = await invoke('open_picked_path', { grant });
      if (!summary) throw new Error('open_picked_path returned null');
      books.push(summary);
    }
    // origin='opened' ("open with"): a row that does not show in the library grid is also part of the v1 data.
    const openedGrant = await invoke('test_register_book', { path: corpus.rotated });
    const opened = await invoke('open_path', { grant: openedGrant });
    books.push(opened);

    // Notes: Rust produces ids/times; the app fills the FTS.
    const created = [[], [], []];
    for (let b = 0; b < NOTES_PER_BOOK.length; b += 1) {
      for (let n = 0; n < NOTES_PER_BOOK[b]; n += 1) {
        const pageNo = (n % 9) + 1;
        const quote = `${QUOTES[(n + b) % QUOTES.length]} ${b + 1}.${n + 1}`;
        const note = NOTES[(n + 2 * b) % NOTES.length];
        const kind = KINDS[(n + b) % KINDS.length];
        const row = await invoke('annotation_create', {
          input: {
            book_id: books[b].id,
            kind,
            color: kind === 'bookmark' ? null : COLORS[n % COLORS.length],
            quote: kind === 'bookmark' ? null : quote,
            note: note === null ? null : `${note} ${b + 1}.${n + 1}`,
            locator_json: locatorFor(pageNo, quote, n),
            anchored_hash: books[b].quick_hash,
          },
        });
        created[b].push(row);
      }
    }
    for (const [b, n] of DELETED) await invoke('annotation_delete', { id: created[b][n].id });

    for (let b = 0; b < PROGRESS_PAGES.length; b += 1) {
      const pageNo = PROGRESS_PAGES[b];
      await invoke('progress_save', {
        bookId: books[b].id,
        locatorJson: JSON.stringify({ v: 1, type: 'pdf', page: pageNo }),
        anchoredHash: books[b].quick_hash,
        percent: pageNo / 10,
        pageLabel: String(pageNo),
      });
    }

    // Expected values (no paths): step 11 and the Rust test compare against this.
    const expected = { schema: 1, books: [] };
    let live = 0;
    for (const book of books) {
      const annotations = await invoke('annotation_list', { bookId: book.id });
      const progress = await invoke('progress_get', { bookId: book.id });
      live += annotations.length;
      expected.books.push({ id: book.id, title: book.title, annotations, progress });
    }
    expected.annotationCount = live;
    expected.deletedCount = DELETED.length;
    if (live !== 40) throw new Error(`expected 40 live notes, got ${live}`);

    // Close the window: WAL checkpoint. If it does not close it is killed hard (scrub also handles the -wal).
    const closeScript = path.join(work, 'close-window.ps1');
    fs.writeFileSync(closeScript, CLOSE_PS1, 'utf8');
    const child = session.child;
    await requestClose(closeScript, session.pid);
    const exit = await waitExit(child, 20_000);
    if (!exit.exited) {
      console.warn('window did not close in 20 s; killing (scrub checkpoints the -wal)');
      killTree(session.pid);
    }
    await closeSession(session).catch(() => undefined);
    session = null;

    const rawDb = path.join(appData, 'BookSmith', 'booksmith.db');
    if (!fs.existsSync(rawDb)) throw new Error('the exe did not create booksmith.db');
    const result = scrubFixture({ rawDb, outDb: path.join(out, 'booksmith.db') });

    fs.writeFileSync(
      path.join(out, 'expected.json'),
      `${JSON.stringify(expected, null, 2)}\n`,
      'utf8',
    );
    const exeBytes = fs.readFileSync(exe);
    const sha = crypto.createHash('sha256').update(exeBytes).digest('hex');
    fs.writeFileSync(
      path.join(out, 'PROVENANCE'),
      [
        'Synthetic data only. Schema v1 (PRAGMA user_version = 1) database written by the Phase A exe',
        `(${exeBytes.length} bytes, sha256 ${sha}) driven by scripts/smoke/make-v1-fixture.mjs over the`,
        'synthetic corpus of scripts/corpus/generate-smoke-set.mjs (6 PDFs + 1 opened file); 42 notes written, 2',
        'soft-deleted (40 live); 4 progress rows. Absolute paths rewritten to C:\\bs-fixture by',
        'scripts/smoke/scrub-v1-fixture.mjs (path_key recomputed with booksmith_import::path_key).',
        '',
      ].join('\n'),
      'utf8',
    );
    console.log(
      `fixture ready: ${path.relative(REPO, out)} (${result.bytes} bytes). ${result.rustSummary}`,
    );
  } finally {
    if (session) {
      killTree(session.pid);
      await closeSession(session).catch(() => undefined);
    }
    fs.rmSync(work, { recursive: true, force: true });
    lock.release();
  }
}

main().catch((error) => {
  console.error(`make-v1-fixture: ${error?.message ?? error}`);
  process.exitCode = 1;
});
