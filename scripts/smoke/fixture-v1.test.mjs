// Can the synthetic schema-v1 fixture (scripts/smoke/fixtures/v1) enter the repo? A path leak turns red on a single match.
// Rust counterpart: crates/booksmith-store/tests/v1_fixture.rs (same name). No network or exe needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { machineUserNames, scanFixtureBytes } from './scrub-v1-fixture.mjs';
import step11, {
  latestSchemaVersion,
  migrationBackups,
  userVersionOfSqliteFile,
  userVersionViaSqlite,
  verifyOverIpc,
} from './steps/11-v1-db-migrates.mjs';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'v1');
const utf16 = (text) => Buffer.from(text, 'utf16le');

test('fixture_contains_no_user_profile_path', () => {
  for (const name of ['booksmith.db', 'expected.json', 'PROVENANCE']) {
    const hits = scanFixtureBytes(fs.readFileSync(path.join(FIXTURE, name)));
    assert.deepEqual(
      hits,
      [],
      `${name} matches forbidden user-profile patterns (re-run scripts/smoke/scrub-v1-fixture.mjs)`,
    );
  }
});

test('scanner reports every promised pattern in UTF-8 and UTF-16LE (no silent green)', () => {
  assert.deepEqual(scanFixtureBytes(Buffer.from('plain synthetic text'), { extraNames: [] }), []);
  for (const bad of [
    'C:\\Users\\someone\\x',
    'd:/users/someone',
    'AppData',
    'x\\Temp\\y',
    'Users/',
  ]) {
    assert.notDeepEqual(scanFixtureBytes(Buffer.from(bad), { extraNames: [] }), [], `utf-8 ${bad}`);
    assert.notDeepEqual(scanFixtureBytes(utf16(bad), { extraNames: [] }), [], `utf-16le ${bad}`);
  }
  assert.notDeepEqual(
    scanFixtureBytes(Buffer.from('xada-testy'), { extraNames: ['ada-test'] }),
    [],
    'the machine user name is matched',
  );
  const names = machineUserNames({ USERNAME: 'ab', USER: 'someone' }, null);
  assert.deepEqual(names, ['someone'], 'names shorter than 3 are ignored (false positives)');
});

test('fixture directory carries the provenance line and the expected values', () => {
  const provenance = fs.readFileSync(path.join(FIXTURE, 'PROVENANCE'), 'utf8');
  assert.match(provenance, /Synthetic data only/);
  assert.match(provenance, /Schema v1/);
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'expected.json'), 'utf8'));
  assert.equal(expected.annotationCount, 40);
  assert.equal(expected.books.length, 7);
  // The expected values have no file path field.
  assert.ok(!JSON.stringify(expected).includes('file_path'));
});

// ---- Pure helpers of step 11 (no exe needed) ----
const expectedValues = () =>
  JSON.parse(fs.readFileSync(path.join(FIXTURE, 'expected.json'), 'utf8'));

/** Builds a "live app" imitation from the expected values. */
function fakeInvoke(expected, tweak = (x) => x) {
  return async (cmd, args) => {
    const book = expected.books.find((entry) => entry.id === args.bookId);
    if (cmd === 'annotation_list') return tweak(structuredClone(book.annotations), 'notes', book);
    if (cmd === 'progress_get') return tweak(structuredClone(book.progress), 'progress', book);
    throw new Error(`unexpected command ${cmd}`);
  };
}

test('step 11 is registered as a U1 exe-only step with the v1 fixture', () => {
  assert.equal(step11.id, '11');
  assert.equal(step11.needs, 'exe');
  assert.equal(step11.since, 'U1');
  assert.equal(step11.phase, 'U');
  assert.equal(step11.fixture, 'v1-db');
});

test('verifyOverIpc: identical data passes, every kind of loss is reported', async () => {
  const expected = expectedValues();
  const same = await verifyOverIpc(fakeInvoke(expected), expected);
  assert.deepEqual(same.problems, []);
  assert.equal(same.notes, 40);
  assert.equal(same.progressRows, 4);

  const lostNote = await verifyOverIpc(
    fakeInvoke(expected, (value, kind, book) =>
      kind === 'notes' && book.id === expected.books[0].id ? value.slice(1) : value,
    ),
    expected,
  );
  assert.equal(lostNote.ok, false);
  assert.ok(lostNote.problems.some((p) => /notes, expected/.test(p)));

  const changedNote = await verifyOverIpc(
    fakeInvoke(expected, (value, kind) => {
      if (kind === 'notes' && value.length > 0) value[0].note = 'değişti';
      return value;
    }),
    expected,
  );
  assert.equal(changedNote.ok, false);

  const lostProgress = await verifyOverIpc(
    fakeInvoke(expected, (value, kind) => (kind === 'progress' ? null : value)),
    expected,
  );
  assert.equal(lostProgress.ok, false);
  assert.ok(lostProgress.problems.some((p) => /progress row is gone/.test(p)));
});

test('userVersionOfSqliteFile and migrationBackups read real SQLite headers', () => {
  const fixtureDb = path.join(FIXTURE, 'booksmith.db');
  assert.equal(userVersionOfSqliteFile(fixtureDb), 1, 'the committed fixture is schema v1');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-step11-test-'));
  try {
    assert.deepEqual(migrationBackups(path.join(dir, 'missing')), []);
    fs.copyFileSync(fixtureDb, path.join(dir, 'booksmith-premigrate-v1-20261105-101530.db'));
    fs.writeFileSync(
      path.join(dir, 'booksmith-20261105-101530.db'),
      'daily class, not a migration backup',
    );
    fs.writeFileSync(path.join(dir, 'booksmith-premigrate-v1-20261105-101530.db.tmp'), 'half');
    const found = migrationBackups(dir);
    assert.equal(found.length, 1);
    assert.equal(found[0].fromVersion, 1);
    assert.equal(found[0].userVersion, 1);
    assert.ok(found[0].bytes > 0);
    fs.writeFileSync(path.join(dir, 'not-a-db'), 'short');
    assert.equal(userVersionOfSqliteFile(path.join(dir, 'not-a-db')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- The schema version must be read independently of the WAL checkpoint ----
test('userVersionViaSqlite sees a schema bump that still lives only in the -wal', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-step11-wal-'));
  const file = path.join(dir, 'booksmith.db');
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA user_version = 1; CREATE TABLE t (x);');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.exec('PRAGMA user_version = 2;'); // only in -wal (no checkpoint)
    assert.equal(
      userVersionOfSqliteFile(file),
      1,
      'the raw header lags behind: this is the false-red trap',
    );
    assert.ok(fs.statSync(`${file}-wal`).size > 0, 'the change lives in the -wal');
    assert.equal(await userVersionViaSqlite(file), 2);
    assert.equal(userVersionOfSqliteFile(file), 1, 'reading must not checkpoint the original');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('userVersionViaSqlite returns null for a file that is not a database', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-step11-nodb-'));
  try {
    fs.writeFileSync(path.join(dir, 'x.db'), 'not sqlite at all, just text');
    assert.equal(await userVersionViaSqlite(path.join(dir, 'x.db')), null);
    assert.equal(await userVersionViaSqlite(path.join(dir, 'missing.db')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('latestSchemaVersion is read from store.rs, not hard-coded (schema v2 is stale)', () => {
  // Real repo: the current version is not hard-coded; store.rs is the single source.
  const current = latestSchemaVersion();
  assert.ok(Number.isInteger(current) && current >= 1, `unexpected version ${current}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-step11-version-'));
  try {
    const file = path.join(dir, 'store.rs');
    fs.writeFileSync(file, 'pub const LATEST_SCHEMA_VERSION: u32 = 7;\n');
    assert.equal(latestSchemaVersion(file), 7);
    fs.writeFileSync(file, '// no constant here\n');
    assert.throws(() => latestSchemaVersion(file), /LATEST_SCHEMA_VERSION not found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
