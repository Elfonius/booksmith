// the mock `annotation_create` mirrors the Rust `validate_region_locator` rule (the mock behaves like the real command).
import { describe, expect, it } from 'vitest';

import { createMockIpc, type MockIpcSeed } from './index';

const book = {
  id: 'b1',
  quick_hash: 'q:b1',
  title: 'Seri',
  format: 'cbz',
} as unknown as NonNullable<MockIpcSeed['books']>[number];

const input = (kind: string, locator: unknown) => ({
  input: {
    book_id: 'b1',
    kind,
    color: 'green',
    quote: null,
    note: 'n',
    locator_json: JSON.stringify(locator),
    anchored_hash: 'q:b1',
  },
});

const REGION = { x: 0.1, y: 0.2, w: 0.4, h: 0.3 };

describe('mock region notes', () => {
  it('stores comic and pdf region notes and lists them back', async () => {
    const ipc = createMockIpc({ books: [book] });
    await ipc.call(
      'annotation_create',
      input('region', { v: 1, type: 'comic', page: 2, region: REGION }),
    );
    await ipc.call(
      'annotation_create',
      input('region', { v: 1, type: 'pdf', page: 5, region: REGION }),
    );
    const rows = await ipc.call('annotation_list', { bookId: 'b1' });
    expect(rows.map((row) => row.kind)).toEqual(['region', 'region']);
  });

  it('rejects a region note without a valid rect, with a selection, or on a text locator', async () => {
    const ipc = createMockIpc({ books: [book] });
    for (const locator of [
      { v: 1, type: 'comic', page: 2 },
      { v: 1, type: 'comic', page: 2, region: { x: 0.8, y: 0.1, w: 0.4, h: 0.2 } },
      { v: 1, type: 'comic', page: 2, region: { x: 0.1, y: 0.1, w: 0, h: 0.2 } },
      { v: 1, type: 'pdf', page: 2, quote: 'x', region: REGION },
      { v: 1, type: 'text', page: 2, region: REGION },
    ]) {
      await expect(ipc.call('annotation_create', input('region', locator))).rejects.toMatchObject({
        code: 'invalid-locator',
      });
    }
  });

  it('only a region note may carry a rect', async () => {
    const ipc = createMockIpc({ books: [book] });
    for (const kind of ['highlight', 'bookmark', 'page_note']) {
      await expect(
        ipc.call('annotation_create', input(kind, { v: 1, type: 'pdf', page: 2, region: REGION })),
      ).rejects.toMatchObject({ code: 'invalid-locator' });
    }
  });
});
