// Matrix seed (synthetic populated content): the pure plan and the IPC executor. No network, browser or exe needed.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CONTENT_BOOK_INDEXES,
  contentPlan,
  SESSIONS,
  SHELVES,
  seedContent,
} from './matrix-content.mjs';

const books = Array.from({ length: 12 }, (_, i) => ({ id: `book-${i}`, quick_hash: `hash-${i}` }));

test('plan leaves the first book clean (reader views open it) and writes to books 2-4', () => {
  const plan = contentPlan(books);
  const used = new Set(plan.annotations.map((a) => a.book_id));
  assert.equal(used.has('book-0'), false);
  assert.deepEqual([...used].sort(), CONTENT_BOOK_INDEXES.map((i) => `book-${i}`).sort());
  for (const a of plan.annotations) {
    assert.equal(a.anchored_hash, `hash-${a.book_id.split('-')[1]}`);
  }
});

test('plan has highlights, notes, page notes, bookmarks, two shelves and sessions', () => {
  const plan = contentPlan(books);
  const kinds = plan.annotations.map((a) => a.kind);
  assert.ok(kinds.filter((k) => k === 'highlight').length >= 6);
  assert.ok(kinds.filter((k) => k === 'bookmark').length >= 4);
  assert.ok(kinds.filter((k) => k === 'page_note').length >= 3);
  assert.ok(plan.annotations.filter((a) => a.kind === 'highlight' && a.note !== null).length >= 3);
  assert.equal(plan.shelves.length, 2);
  assert.ok(plan.shelves.every((s) => s.bookIds.length >= 2));
  assert.equal(plan.sessions.length, SESSIONS.length);
  assert.ok(plan.sessions.every((s) => s.seconds > 0 && s.pages > 0));
});

test('locators are valid JSON with the pdf envelope; bookmarks and page notes are page-only, one per page per book', () => {
  const plan = contentPlan(books);
  const seen = new Set();
  for (const a of plan.annotations) {
    const locator = JSON.parse(a.locator_json);
    assert.equal(locator.v, 1);
    assert.equal(locator.type, 'pdf');
    assert.ok(Number.isInteger(locator.page) && locator.page >= 1 && locator.page <= 3);
    if (a.kind === 'highlight') {
      assert.ok(locator.segments.length === 1 && locator.segments[0].rects.length === 1);
      assert.equal(typeof a.color, 'string');
      assert.ok(a.quote !== null && a.quote.length > 0);
    } else {
      assert.equal(a.color, null);
      assert.equal(a.quote, null);
      // One page note / one bookmark per page (the Rust conflict rule): there must be no duplicate keys.
      const key = `${a.book_id}|${a.kind}|${locator.page}`;
      assert.equal(seen.has(key), false, key);
      seen.add(key);
    }
  }
});

test('no personal data: every text is a fixed synthetic literal and the plan is deterministic', () => {
  assert.deepEqual(contentPlan(books), contentPlan(books));
  const text = JSON.stringify(contentPlan(books));
  assert.doesNotMatch(text, /[A-Za-z]:[\/]|Users|@/);
  for (const shelf of SHELVES) assert.ok(shelf.name.length > 0);
});

test('plan tolerates a short library (only the books present are used)', () => {
  const plan = contentPlan(books.slice(0, 2));
  assert.ok(plan.annotations.every((a) => a.book_id === 'book-1'));
});

test('seedContent drives the product IPC commands in order and reports counts', async () => {
  const calls = [];
  let n = 0;
  const invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    n += 1;
    return { id: `${cmd}-${n}` };
  };
  const summary = await seedContent(invoke, books);
  const names = calls.map(([c]) => c);
  assert.ok(names.includes('annotation_create'));
  assert.equal(names.filter((c) => c === 'shelf_create').length, 2);
  assert.ok(names.filter((c) => c === 'shelf_add_book').length >= 4);
  // Every session is opened and closed (a started session is not left open).
  assert.equal(names.filter((c) => c === 'session_start').length, SESSIONS.length);
  assert.equal(names.filter((c) => c === 'session_finish').length, SESSIONS.length);
  const finish = calls.find(([c]) => c === 'session_finish')[1];
  assert.match(finish.sessionId, /^session_start-/);
  assert.equal(finish.endLocatorJson, null);
  const add = calls.find(([c]) => c === 'shelf_add_book')[1];
  assert.match(add.shelfId, /^shelf_create-/);
  assert.equal(summary.shelves, 2);
  assert.equal(summary.sessions, SESSIONS.length);
  assert.ok(summary.annotations > 10);
});

test('seedContent fails loudly (no silent partial seed) when an IPC call rejects', async () => {
  await assert.rejects(
    () =>
      seedContent(async () => {
        throw new Error('invalid-argument');
      }, books),
    /invalid-argument/,
  );
});
