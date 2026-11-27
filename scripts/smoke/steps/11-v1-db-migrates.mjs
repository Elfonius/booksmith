// Step 11 (the v1 migration gate): an exe opened with a schema v1 database moves to v2; notes and progress stay THE SAME,
// a pre-migration backup is created. The fixture is synthetic (produced with the phase-A exe, paths scrubbed:
// scripts/smoke/fixtures/v1, see make-v1-fixture.mjs); there are no book files, so the step opens NO book at all:
// only `annotation_list` / `progress_get` and the backup file are checked.
//
// Real evidence is obtained only with a build that knows the v2 migration; if it runs with the phase-A exe no migration
// happens and the backup cannot be found -> FAIL (red for the right reason). It does not run on a mock target (`needs: 'exe'`).
//
// Session: the user data directories are changed only for this step (`ctx.env.vars.APPDATA/LOCALAPPDATA`),
// a new session is opened with `ctx.relaunch`; at the end of the step the original directories are put back and the session is restarted
// (later steps find a live session, their 25-book libraries are not disturbed).
// Therefore the step isolates ITS OWN profile: `requires.data: 'any'` — whether the caller's library is empty/full
// is not a precondition of this step (the rule would SKIP `data:'empty'` on a full run; this step needs no data).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CLOSE_PS1 } from '../pure.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';
import { requestClose, waitExit } from '../session.mjs';

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'v1');
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const STORE_RS = path.join(REPO, 'crates', 'booksmith-store', 'src', 'store.rs');
const NAME =
  'v1 database migrates to the current schema; notes, progress and the pre-migration backup are intact';
/** Pre-migration backup name (store.rs `migration_backup_name`): `booksmith-premigrate-v<N>-YYYYMMDD-HHMMSS.db`. */
const MIGRATION_BACKUP_RE = /^booksmith-premigrate-v(\d+)-\d{8}-\d{6}\.db$/;

/**
 * The current schema version in the store (single source: `store.rs` `LATEST_SCHEMA_VERSION`).
 * It is not hard-coded: as the schema grows the step's expectation updates by itself.
 */
export function latestSchemaVersion(file = STORE_RS) {
  const source = fs.readFileSync(file, 'utf8');
  const match = /pub\s+const\s+LATEST_SCHEMA_VERSION\s*:\s*u32\s*=\s*(\d+)\s*;/.exec(source);
  if (match === null) {
    throw new Error(`LATEST_SCHEMA_VERSION not found in ${file}`);
  }
  return Number(match[1]);
}

/** `user_version` in the SQLite header (offset 60, 4 bytes big-endian); `null` if the header cannot be read. */
export function userVersionOfSqliteFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(100);
    const read = fs.readSync(fd, header, 0, 100, 0);
    if (read < 100 || header.toString('latin1', 0, 15) !== 'SQLite format 3') return null;
    return header.readUInt32BE(60);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Reads `user_version` with SQLite itself: if the app exits without closing its last connection the v2 pages
 * may still be in `-wal` and the main file header shows the old version (a false `not-migrated`). The original files
 * are not touched: `.db`, `-wal` and `-shm` are copied to a temporary directory and opened there (with WAL recovery).
 * `null` if the file is missing, is not a database or `node:sqlite` is unavailable.
 */
export async function userVersionViaSqlite(file) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return null;
  }
  if (!fs.existsSync(file)) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-uv-'));
  try {
    const copy = path.join(dir, 'copy.db');
    fs.copyFileSync(file, copy);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(file + suffix)) fs.copyFileSync(file + suffix, copy + suffix);
    }
    const db = new DatabaseSync(copy);
    try {
      return Number(db.prepare('PRAGMA user_version').get().user_version);
    } finally {
      db.close();
    }
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The migration backups in `dir`: `[{ name, fromVersion, bytes, userVersion }]`; empty if the directory is missing. */
export function migrationBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((name) => ({ name, match: MIGRATION_BACKUP_RE.exec(name) }))
    .filter((entry) => entry.match !== null)
    .map(({ name, match }) => {
      const file = path.join(dir, name);
      return {
        name,
        fromVersion: Number(match[1]),
        bytes: fs.statSync(file).size,
        userVersion: userVersionOfSqliteFile(file),
      };
    });
}

const NOTE_FIELDS = [
  'id',
  'kind',
  'color',
  'quote',
  'note',
  'locator_json',
  'anchored_hash',
  'created_at',
];
const PROGRESS_FIELDS = ['locator_json', 'anchored_hash', 'percent', 'page_label', 'updated_at'];

/**
 * Compares the live app against the expected values (`expected.json`) over IPC. `invoke(cmd, args)` returns a
 * Promise (can be fake in a test). Returns: `{ ok, notes, progressRows, problems }`; `problems` carries ids,
 * no text/values.
 */
export async function verifyOverIpc(invoke, expected) {
  const problems = [];
  let notes = 0;
  let progressRows = 0;
  for (const book of expected.books) {
    const rows = await invoke('annotation_list', { bookId: book.id });
    notes += rows.length;
    if (rows.length !== book.annotations.length) {
      problems.push(`book ${book.id}: ${rows.length} notes, expected ${book.annotations.length}`);
    }
    book.annotations.forEach((want, index) => {
      const got = rows[index];
      if (!got) return;
      for (const field of NOTE_FIELDS) {
        if (got[field] !== want[field]) problems.push(`note ${want.id}: field ${field} differs`);
      }
    });
    const progress = await invoke('progress_get', { bookId: book.id });
    if (book.progress === null) {
      if (progress !== null) problems.push(`book ${book.id}: unexpected progress row`);
    } else if (progress === null) {
      problems.push(`book ${book.id}: progress row is gone`);
    } else {
      progressRows += 1;
      for (const field of PROGRESS_FIELDS) {
        if (progress[field] !== book.progress[field]) {
          problems.push(`book ${book.id}: progress field ${field} differs`);
        }
      }
    }
  }
  if (notes !== expected.annotationCount) {
    problems.push(`${notes} live notes in total, expected ${expected.annotationCount}`);
  }
  return { ok: problems.length === 0, notes, progressRows, problems };
}

export default defineStep({
  id: '11',
  name: NAME,
  requires: { data: 'any', screen: 'any' },
  leaves: { screen: 'library' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  fixture: 'v1-db',
  async run(ctx) {
    const latest = latestSchemaVersion();
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'expected.json'), 'utf8'));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-step11-'));
    const roaming = path.join(root, 'AppData', 'Roaming');
    const local = path.join(root, 'AppData', 'Local');
    const dataDir = path.join(roaming, 'BookSmith');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(local, { recursive: true });
    // Main file only: no WAL/SHM (the fixture is a single file that went through a TRUNCATE checkpoint).
    fs.copyFileSync(path.join(FIXTURE_DIR, 'booksmith.db'), path.join(dataDir, 'booksmith.db'));
    const fixtureVersionBefore = userVersionOfSqliteFile(path.join(dataDir, 'booksmith.db'));

    const vars = ctx.env.vars;
    const original = { APPDATA: vars.APPDATA, LOCALAPPDATA: vars.LOCALAPPDATA };
    let verified = { ok: false, notes: 0, progressRows: 0, problems: ['not reached'] };
    let backups = [];
    let versionAfterClose = null;
    let closedCleanly = false;
    let failure = null;
    try {
      vars.APPDATA = roaming;
      vars.LOCALAPPDATA = local;
      await ctx.relaunch({ how: 'close', label: 'S-v1-fixture' });
      const page = ctx.page;
      const invoke = (cmd, args) =>
        page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args ?? {}]);
      verified = await verifyOverIpc(invoke, expected);
      backups = migrationBackups(path.join(dataDir, 'backups'));
      // Close the window (WAL checkpoint): the header of the main file must show v2.
      const closeScript = path.join(root, 'close-window.ps1');
      fs.writeFileSync(closeScript, CLOSE_PS1, 'utf8');
      const { child, pid } = ctx.session;
      await requestClose(closeScript, pid);
      closedCleanly = (await waitExit(child, 15_000)).exited;
      if (closedCleanly)
        versionAfterClose = await userVersionViaSqlite(path.join(dataDir, 'booksmith.db'));
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      vars.APPDATA = original.APPDATA;
      vars.LOCALAPPDATA = original.LOCALAPPDATA;
      // Return to the original (25-book) session: later steps find a live session.
      await ctx.relaunch({ how: 'close', label: 'S-after-11' });
      ctx.state.screen = 'library';
    }

    const backup = backups.find((entry) => entry.fromVersion === 1);
    // Each problem is `{ sig, msg }`: `sig` is a stable signature (the first problem's signature is written to the result), `msg` is human readable.
    const found = verified.problems.map((msg) => ({ sig: 'ipc-mismatch', msg }));
    if (fixtureVersionBefore !== 1) {
      found.push({
        sig: 'fixture-not-v1',
        msg: `fixture is schema v${fixtureVersionBefore}, expected v1`,
      });
    }
    if (backup === undefined) {
      found.push({
        sig: 'no-migration-backup',
        msg: 'no booksmith-premigrate-v1-*.db backup was created',
      });
    } else {
      if (backup.bytes <= 0)
        found.push({ sig: 'empty-migration-backup', msg: 'the backup is empty' });
      if (backup.userVersion !== 1) {
        found.push({
          sig: 'backup-not-v1',
          msg: `the backup is schema v${backup.userVersion}, expected v1`,
        });
      }
    }
    if (!closedCleanly) {
      found.push({
        sig: 'close-timeout',
        msg: 'the window did not close within 15 s; schema version unverified',
      });
    } else if (versionAfterClose === null) {
      found.push({
        sig: 'version-unreadable',
        msg: 'could not read user_version through SQLite (node:sqlite)',
      });
    } else if (versionAfterClose !== latest) {
      found.push({
        sig: 'not-migrated',
        msg: `database is schema v${versionAfterClose} after the run, expected v${latest}`,
      });
    }
    if (failure !== null) found.push({ sig: 'step-error', msg: `step error: ${failure}` });
    const problems = found.map((entry) => entry.msg);

    return stepResult('11', NAME, problems.length === 0, {
      notes: verified.notes,
      expectedNotes: expected.annotationCount,
      progressRows: verified.progressRows,
      backups: backups.map(({ name, fromVersion, bytes, userVersion }) => ({
        name,
        fromVersion,
        bytes,
        userVersion,
      })),
      schemaBefore: fixtureVersionBefore,
      schemaAfter: versionAfterClose,
      schemaExpected: latest,
      problems,
      signature: found[0]?.sig ?? null,
      examined: verified.notes + verified.progressRows,
      note:
        problems.length === 0
          ? `${verified.notes} notes, ${verified.progressRows} progress rows, backup ${backup?.name}`
          : problems[0],
    });
  },
});
