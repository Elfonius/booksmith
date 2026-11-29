import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Reads the Rust source as a string: the test fails if the TS constant and the Rust constant diverge.
import rustIpcSource from '../../crates/booksmith-core/src/ipc.rs?raw';
import rustLibrarySource from '../../src-tauri/src/library.rs?raw';
import rustLibSource from '../../src-tauri/src/lib.rs?raw';
import contractSource from './contract.ts?raw';
import generatedCompletionRequest from './generated/CompletionRequest.ts?raw';
import generatedCompletionResult from './generated/CompletionResult.ts?raw';
import generatedKeyStatus from './generated/KeyStatus.ts?raw';
import generatedProviderEntry from './generated/ProviderEntry.ts?raw';
import generatedProviderProfile from './generated/ProviderProfile.ts?raw';
import {
  EVENTS,
  LIBRARY_PAGE_MAX,
  createMockIpc,
  createTauriIpc,
  isIpcError,
  pickedPathFrom,
} from './index';
import type {
  AnnotationSummary,
  BookDetail,
  BookPreferencesInput,
  BookSummary,
  ExportDoc,
  OpenFileEvent,
} from './index';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

describe('mock adaptör', () => {
  it('call("app_info") AppInfo biçimini döner', async () => {
    const ipc = createMockIpc();
    const info = await ipc.call('app_info');
    expect(info.name).toBe('BookSmith');
    expect(typeof info.version).toBe('string');
    expect(info.version.length).toBeGreaterThan(0);
    expect(typeof info.platform).toBe('string');
  });

  it('seed verilen AppInfo aynen döner', async () => {
    const seeded = { name: 'BookSmith', version: '9.9.9', platform: 'test' };
    const ipc = createMockIpc({ appInfo: seeded });
    await expect(ipc.call('app_info')).resolves.toEqual(seeded);
  });

  it('on("app:ready") geri çağrıyı kaydeder, emitForTest iletir, abonelik iptali durdurur', async () => {
    const ipc = createMockIpc();
    const received: unknown[] = [];
    const unsubscribe = await ipc.on(EVENTS.appReady, (payload) => received.push(payload));
    ipc.emitForTest(EVENTS.appReady, { version: '0.1.0' });
    expect(received).toEqual([{ version: '0.1.0' }]);
    unsubscribe();
    ipc.emitForTest(EVENTS.appReady, { version: '0.1.0' });
    expect(received).toHaveLength(1);
  });
});

describe('mock hafıza (P5.5)', () => {
  it('sayfa/satır oluşturur, fold ile arar ve yalnız kabulde yazar', async () => {
    const ipc = createMockIpc();
    const page = await ipc.call('mem_page_create', {
      input: {
        kind: 'concept',
        title: 'Ahab',
        subkind: null,
        book_id: null,
        aliases: [],
      },
    });
    expect(page.sync_state).toBe('in_sync');
    const line = await ipc.call('mem_line_add', {
      input: { page_id: page.id, text: 'IŞIK peşinde', citations: [] },
    });
    expect(line.author).toBe('user');
    expect((await ipc.call('mem_search', { query: 'isik' }))[0]?.page_id).toBe(page.id);

    const suggestion = await ipc.call('mem_suggestion_create', {
      input: {
        kind: 'create_page',
        page_id: null,
        base_rev: null,
        ops_json: JSON.stringify({
          op: 'create_page',
          page_id: 'mp_mock_taslak',
          kind: 'concept',
          title: 'Taslak',
          lines: [],
        }),
        diff_md: null,
        manifest_json: '{}',
        produced_by_json: '{}',
      },
    });
    expect((await ipc.call('mem_page_list', { kind: null })).length).toBe(1);
    expect((await ipc.call('mem_suggestion_list'))[0]?.id).toBe(suggestion.id);
    const accepted = await ipc.call('mem_suggestion_accept', { suggestionId: suggestion.id });
    expect(accepted.title).toBe('Taslak');
    expect((await ipc.call('mem_page_list', { kind: null })).length).toBe(2);

    const receipt = await ipc.call('mem_forget', { pageId: page.id, lineId: null });
    expect(receipt.file_removed).toBe(true);
    await expect(ipc.call('mem_page_get', { id: page.id })).rejects.toMatchObject({
      code: 'not-found',
    });
  });
});

describe('mock Çırak sağlayıcı katmanı (P5.11-P5.16)', () => {
  const profile = {
    id: 'local',
    label: 'Local model',
    family: 'openai_compatible' as const,
    base_url: 'http://127.0.0.1:11434/v1',
    model: 'sample-model',
    timeout_secs: 30,
  };
  const request = {
    request_id: 'req-1',
    conversation_id: '0f5c8f1e-6d0d-4b2e-9b1a-7c3f2d4e5a6b',
    provider_id: 'local',
    system: null,
    messages: [{ role: 'user' as const, content: 'Who hunts the whale?' }],
    context: [{ book_id: 'b1', ord: 3, locator: 'p. 3', text: 'Captain Ahab hunts the whale.' }],
    memory: [],
    max_tokens: null,
    temperature: null,
  };

  it('profil ve anahtar akışı yalnız var/yok ile maskeli son dört haneyi gösterir', async () => {
    const ipc = createMockIpc();
    const saved = await ipc.call('ai_provider_save', { profile });
    expect(saved.network_class).toBe('local');
    expect(saved.key).toEqual({ present: false, masked: null });

    const status = await ipc.call('ai_key_set', {
      providerId: 'local',
      key: 'sk-synthetic-1234567890abcd',
    });
    expect(status).toEqual({ present: true, masked: '••••abcd' });
    expect(JSON.stringify(await ipc.call('ai_provider_list'))).not.toContain('synthetic');
    expect((await ipc.call('ai_key_clear', { providerId: 'local' })).present).toBe(false);
    await ipc.call('ai_provider_delete', { providerId: 'local' });
    await expect(ipc.call('ai_key_status', { providerId: 'local' })).rejects.toMatchObject({
      code: 'ai-no-provider',
    });
  });

  it('boş taban yalnız Anthropic/Gemini için aile varsayılanına düşer', async () => {
    const ipc = createMockIpc();
    const anthropic = await ipc.call('ai_provider_save', {
      profile: { ...profile, id: 'anthropic', family: 'anthropic', base_url: '' },
    });
    expect(anthropic.profile.base_url).toBe('');
    expect(anthropic.network_class).toBe('cloud');
    const gemini = await ipc.call('ai_provider_save', {
      profile: { ...profile, id: 'gemini', family: 'gemini', base_url: '  ' },
    });
    expect(gemini.network_class).toBe('cloud');
    await expect(
      ipc.call('ai_provider_save', {
        profile: { ...profile, id: 'openai', family: 'openai_compatible', base_url: '' },
      }),
    ).rejects.toMatchObject({ code: 'ai-policy-blocked' });
  });

  it('profil kaydı Rust ilkesini yansıtır: bulutta HTTP, kullanıcı bilgisi ve kısa anahtar reddedilir', async () => {
    const ipc = createMockIpc();
    await expect(
      ipc.call('ai_provider_save', {
        profile: { ...profile, base_url: 'http://api.example.com/v1' },
      }),
    ).rejects.toMatchObject({ code: 'ai-policy-blocked' });
    await expect(
      ipc.call('ai_provider_save', {
        profile: { ...profile, base_url: 'https://user:pass@api.example.com/v1' },
      }),
    ).rejects.toMatchObject({ code: 'ai-policy-blocked' });
    await ipc.call('ai_provider_save', { profile });
    await expect(
      ipc.call('ai_key_set', { providerId: 'local', key: 'short' }),
    ).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });

  it('varsayılan kapalı: ayar yokken test, model listesi ve cevap ağa çıkmadan ai-disabled döner', async () => {
    const ipc = createMockIpc({ furthestRead: { b1: 10 } });
    await ipc.call('ai_provider_save', { profile });
    await expect(ipc.call('ai_test_connection', { providerId: 'local' })).rejects.toMatchObject({
      code: 'ai-disabled',
    });
    await expect(
      ipc.call('ai_models_list', { providerId: 'local', refresh: true }),
    ).rejects.toMatchObject({ code: 'ai-disabled' });
    await expect(ipc.call('ai_complete', { request })).rejects.toMatchObject({
      code: 'ai-disabled',
    });
    await ipc.call('ai_enabled_set', { enabled: false });
    await expect(ipc.call('ai_complete', { request })).rejects.toMatchObject({
      code: 'ai-disabled',
    });
  });

  it('model listesi yalnız açıkken ve yalnız kullanıcı isteğiyle çekilir; son liste önbellekte kalır', async () => {
    const ipc = createMockIpc({ aiModels: { local: ['deepseek-v4-pro', 'kimi-k3'] } });
    await ipc.call('ai_provider_save', { profile });
    await ipc.call('ai_enabled_set', { enabled: true });
    expect(await ipc.call('ai_models_list', { providerId: 'local', refresh: false })).toEqual({
      models: [],
      fetched_at: null,
    });
    const fetched = await ipc.call('ai_models_list', { providerId: 'local', refresh: true });
    expect(fetched.models).toEqual(['deepseek-v4-pro', 'kimi-k3']);
    expect(fetched.fetched_at).not.toBeNull();
    expect(await ipc.call('ai_models_list', { providerId: 'local', refresh: false })).toEqual(
      fetched,
    );
  });

  it('açıkken: test sonucu sınıf taşır, cevap spoiler sınırını ve atıf zorunluluğunu uygular', async () => {
    const ipc = createMockIpc({ furthestRead: { b1: 3 } });
    await ipc.call('ai_provider_save', { profile });
    await ipc.call('ai_enabled_set', { enabled: true });
    expect(await ipc.call('ai_test_connection', { providerId: 'local' })).toMatchObject({
      network_class: 'local',
    });

    const answer = await ipc.call('ai_complete', { request });
    expect(answer.not_found).toBe(false);
    expect(answer.citations[0]).toMatchObject({ book_id: 'b1', ord: 3, locator: 'p. 3' });
    // Chat mode: the answer comes with labeled sections (text + comment + question).
    expect(answer.segments.map((segment) => segment.kind)).toEqual(['text', 'comment', 'question']);
    expect(answer.unverified_sentences).toBe(0);

    const chunk = request.context[0]!;
    const ahead = { ...request, context: [{ ...chunk, ord: 4 }] };
    await expect(ipc.call('ai_complete', { request: ahead })).rejects.toMatchObject({
      code: 'ai-spoiler-bound',
    });
    const unknownBook = { ...request, context: [{ ...chunk, book_id: 'other' }] };
    await expect(ipc.call('ai_complete', { request: unknownBook })).rejects.toMatchObject({
      code: 'ai-spoiler-bound',
    });
    const sourceless = { ...request, context: [] };
    await expect(ipc.call('ai_complete', { request: sourceless })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(ipc.call('ai_cancel', { requestId: 'req-1' })).resolves.toBeNull();
  });

  it('hafıza: diğer kitaptan parça kendi kitabının sınırını aşarsa ai_complete reddeder, bağlam yalnız sınır içini verir', async () => {
    const memory = [
      {
        kind: 'other_book' as const,
        book_id: 'b2',
        ord: 2,
        locator: '3',
        label: 'Othello',
        ref_id: 'ann-1',
        text: 'Jealousy poisons the mind.',
      },
      {
        kind: 'other_book' as const,
        book_id: 'b2',
        ord: 9,
        locator: '10',
        label: 'Othello',
        ref_id: 'ann-2',
        text: 'Past the bound.',
      },
    ];
    const ipc = createMockIpc({ furthestRead: { b1: 3, b2: 4 }, aiMemory: memory });
    await ipc.call('ai_provider_save', { profile });
    await expect(
      ipc.call('ai_memory_context', { bookId: 'b1', question: 'jealousy' }),
    ).rejects.toMatchObject({ code: 'ai-disabled' });
    await ipc.call('ai_enabled_set', { enabled: true });
    const context = await ipc.call('ai_memory_context', { bookId: 'b1', question: 'jealousy' });
    expect(context.chunks).toHaveLength(1);
    expect(context.other_book_parts).toBe(1);

    const withMemory = { ...request, memory: [memory[0]!] };
    await expect(ipc.call('ai_complete', { request: withMemory })).resolves.toMatchObject({
      not_found: false,
    });
    const past = { ...request, memory: [memory[1]!] };
    await expect(ipc.call('ai_complete', { request: past })).rejects.toMatchObject({
      code: 'ai-spoiler-bound',
    });
  });

  it('üretilmiş yük tipleri anahtar taşıyan alan içermez', () => {
    // The key is only an argument of `ai_key_set` (`key`); it is in no result/setting type.
    for (const source of [
      generatedKeyStatus,
      generatedProviderEntry,
      generatedProviderProfile,
      generatedCompletionRequest,
      generatedCompletionResult,
    ]) {
      expect(source).not.toMatch(/\b(api_?key|secret|token|authorization|password)\b/i);
    }
    expect(generatedKeyStatus).toContain('present: boolean');
    expect(generatedKeyStatus).toContain('masked: string | null');
  });
});

describe('kütüphane komutları (S5a)', () => {
  it('open_path argümansız çağrılamaz (TS düzeyi)', async () => {
    const ipc = createMockIpc();
    // @ts-expect-error: `open_path` requires an argument (CallArgs); the call is rejected by the type check.
    await expect(ipc.call('open_path')).rejects.toMatchObject({ code: 'mock/no-book' });
  });

  it('mock recent_books seed listesini döndürür', async () => {
    const seeded: BookSummary[] = [
      {
        id: 'b1',
        title: 'Kitap',
        format: 'pdf',
        file_size: 4096,
        quick_hash: 'q:b1',
        last_opened_at: null,
        added_at: '2026-10-01T10:00:00Z',
        author: null,
        page_count: null,
        current_page: null,
        progress: null,
        missing: false,
      },
      {
        id: 'b2',
        title: 'Diğer',
        format: 'epub',
        file_size: 1024,
        quick_hash: 'q:b2',
        last_opened_at: null,
        added_at: '2026-10-01T10:00:00Z',
        author: null,
        page_count: null,
        current_page: null,
        progress: null,
        missing: false,
      },
    ];
    const ipc = createMockIpc({ books: seeded });
    await expect(ipc.call('recent_books')).resolves.toEqual(seeded);
  });

  it('mock library_books offset/limit ile sayfalar ve total sayfadan bağımsızdır', async () => {
    const seeded: BookSummary[] = Array.from({ length: 25 }, (_, index) => ({
      id: `b${index}`,
      title: `Kitap ${index}`,
      format: 'pdf',
      file_size: 1,
      quick_hash: `q:b${index}`,
      last_opened_at: null,
      // Descending added time: server order (added_at DESC) = array order.
      added_at: `2026-10-01T10:00:${String(59 - index).padStart(2, '0')}Z`,
      author: null,
      page_count: null,
      current_page: null,
      progress: null,
      missing: false,
    }));
    const ipc = createMockIpc({ books: seeded });

    const first = await ipc.call('library_books', { offset: 0, limit: 20 });
    expect(first.total).toBe(25);
    expect(first.items.map((book) => book.id)).toEqual(seeded.slice(0, 20).map((book) => book.id));
    const second = await ipc.call('library_books', { offset: 20, limit: 20 });
    expect(second.total).toBe(25);
    expect(second.items).toEqual(seeded.slice(20));
    await expect(ipc.call('library_books', { offset: 25, limit: 20 })).resolves.toEqual({
      items: [],
      total: 25,
    });

    // Rust twin: the limit is clamped; a copy is returned (not written to the seed).
    expect(LIBRARY_PAGE_MAX).toBe(500);
    first.items[0]!.file_size = 999;
    const again = await ipc.call('library_books', { offset: 0, limit: 1 });
    expect(again.items[0]?.file_size).toBe(1);
  });

  it('mock library_books yalnız library kitaplarını last_opened_at DESC NULLS LAST, added_at DESC sırasıyla verir', async () => {
    const make = (id: string, last: string | null, added: string): BookSummary => ({
      id,
      title: id,
      format: 'pdf',
      file_size: 1,
      quick_hash: `q:${id}`,
      last_opened_at: last,
      added_at: added,
      author: null,
      page_count: null,
      current_page: null,
      progress: null,
      missing: false,
    });
    const ipc = createMockIpc({
      books: [
        make('never-old', null, '2026-10-01T10:00:00Z'),
        make('opened-old', '2026-10-05T10:00:00Z', '2026-10-01T10:00:00Z'),
        make('never-new', null, '2026-10-03T10:00:00Z'),
        make('opened-new', '2026-10-09T10:00:00Z', '2026-10-02T10:00:00Z'),
      ],
      openedBooks: [make('cli-only', '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')],
    });
    const page = await ipc.call('library_books', { offset: 0, limit: 50 });
    expect(page.total).toBe(4);
    expect(page.items.map((book) => book.id)).toEqual([
      'opened-new',
      'opened-old',
      'never-new',
      'never-old',
    ]);
    // The 'opened' book is not in the library but book_get knows it.
    await expect(ipc.call('book_get', { id: 'cli-only' })).resolves.toMatchObject({
      id: 'cli-only',
    });
  });

  it('mock library_books negatif ya da kesirli argümanı Rust u32 gibi reddeder', async () => {
    const ipc = createMockIpc();
    for (const args of [
      { offset: -1, limit: 10 },
      { offset: 0, limit: -5 },
      { offset: 0.5, limit: 10 },
    ]) {
      await expect(ipc.call('library_books', args)).rejects.toMatchObject({
        code: 'invalid-argument',
      });
    }
  });

  it('mock library_books limit 500 üstünde kırpar ve TS sabiti Rust LIBRARY_PAGE_MAX ile aynıdır', async () => {
    const seeded: BookSummary[] = Array.from({ length: 501 }, (_, index) => ({
      id: `b${String(index).padStart(4, '0')}`,
      title: 'k',
      format: 'pdf',
      file_size: 1,
      quick_hash: 'q:x',
      last_opened_at: null,
      added_at: '2026-10-01T10:00:00Z',
      author: null,
      page_count: null,
      current_page: null,
      progress: null,
      missing: false,
    }));
    const ipc = createMockIpc({ books: seeded });
    const page = await ipc.call('library_books', { offset: 0, limit: 10_000 });
    expect(page.items).toHaveLength(LIBRARY_PAGE_MAX);
    expect(page.total).toBe(501);
    // Single-source cross-check: the Rust constant and the TS constant cannot diverge.
    const match = /pub const LIBRARY_PAGE_MAX: u32 = (\d+);/.exec(rustLibrarySource);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBe(LIBRARY_PAGE_MAX);
  });

  it('library_books Tauri komutuna offset ve limit ile gider', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ items: [], total: 0 });
    const ipc = createTauriIpc();
    await expect(ipc.call('library_books', { offset: 500, limit: 500 })).resolves.toEqual({
      items: [],
      total: 0,
    });
    expect(invoke).toHaveBeenCalledWith('library_books', { offset: 500, limit: 500 });
  });

  it('open_path/open_picked_path sözleşmesi ham yol alanı taşımaz (G-01)', () => {
    type OpenArgs = import('./contract').CallMap['open_path']['args'];
    type PickedArgs = import('./contract').CallMap['open_picked_path']['args'];
    // @ts-expect-error there is no raw `path` field: the renderer sends only a token.
    const rawOpen: OpenArgs = { path: 'C:\\a.pdf' };
    // @ts-expect-error there is no raw `picked` field: the renderer sends only a token.
    const rawPicked: PickedArgs = { picked: 'C:\\a.pdf' };
    expect(rawOpen).toBeDefined();
    expect(rawPicked).toBeDefined();
  });

  it('mock open_path eşleşmeyen yolda IpcError döndürür', async () => {
    const ipc = createMockIpc();
    const thrown: unknown = await ipc.call('open_path', { grant: 'C:\\yok\\kitap.pdf' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isIpcError(thrown)).toBe(true);
    if (isIpcError(thrown)) {
      expect(thrown.code).toBe('mock/no-book');
      expect(typeof thrown.message).toBe('string');
    }

    // If a path mapping is given a summary is returned.
    const summary: BookSummary = {
      id: 'b1',
      title: 'Kitap',
      format: 'pdf',
      file_size: 10,
      quick_hash: 'q:b1',
      last_opened_at: null,
      added_at: '2026-10-01T10:00:00Z',
      author: null,
      page_count: null,
      current_page: null,
      progress: null,
      missing: false,
    };
    const seeded = createMockIpc({ booksByPath: { 'C:\\kitap.pdf': summary } });
    await expect(seeded.call('open_path', { grant: 'C:\\kitap.pdf' })).resolves.toEqual(summary);
  });
});

describe('not ve ilerleme komutları (S7)', () => {
  const book: BookSummary = {
    id: 'b1',
    title: 'Kitap',
    format: 'pdf',
    file_size: 4096,
    quick_hash: 'q:b1',
    last_opened_at: null,
    added_at: '2026-10-01T10:00:00Z',
    author: null,
    page_count: null,
    current_page: null,
    progress: null,
    missing: false,
  };
  const locator = {
    v: 1,
    type: 'pdf',
    page: 3,
    page_label: '1',
    page_size: { w: 612, h: 792 },
    rotation: 0,
    segments: [{ page: 3, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }] }],
    quote: 'Işık',
    prefix: '',
    suffix: '',
  };

  it('annotation_list argümansız çağrılamaz (TS düzeyi)', async () => {
    const ipc = createMockIpc({ books: [book] });
    // @ts-expect-error: `annotation_list` requires a `bookId` argument.
    await expect(ipc.call('annotation_list')).resolves.toEqual([]);
  });

  it('annotation_create → annotation_list → annotation_delete akışı', async () => {
    const ipc = createMockIpc({ books: [book] });
    const created = await ipc.call('annotation_create', {
      input: {
        book_id: 'b1',
        kind: 'highlight',
        color: 'yellow',
        quote: 'Işık',
        note: null,
        locator_json: JSON.stringify(locator),
        anchored_hash: 'q:b1',
      },
    });
    expect(created.book_id).toBe('b1');
    expect(created.kind).toBe('highlight');
    expect(created.color).toBe('yellow');
    expect(created.anchored_hash).toBe('q:b1');
    expect(created.id.length).toBeGreaterThan(0);

    await expect(ipc.call('annotation_list', { bookId: 'b1' })).resolves.toEqual([created]);
    await expect(ipc.call('annotation_list', { bookId: 'b2' })).resolves.toEqual([]);

    await expect(ipc.call('annotation_delete', { id: created.id })).resolves.toBeNull();
    await expect(ipc.call('annotation_list', { bookId: 'b1' })).resolves.toEqual([]);
  });

  it('annotation_list_all kütüphane kitaplarının notlarını döner; delete + restore geri getirir (P3.1)', async () => {
    const other = { ...book, id: 'b0' };
    const ipc = createMockIpc({ books: [book, other] });
    const make = (bookId: string, quote: string) =>
      ipc.call('annotation_create', {
        input: {
          book_id: bookId,
          kind: 'highlight',
          color: 'yellow',
          quote,
          note: null,
          locator_json: JSON.stringify(locator),
          anchored_hash: `q:${bookId}`,
        },
      });
    const first = await make('b1', 'Işık');
    await make('b0', 'Sıra');
    const all = await ipc.call('annotation_list_all');
    expect(all.map((row) => row.book_id)).toEqual(['b0', 'b1']);

    await ipc.call('annotation_delete', { id: first.id });
    await expect(ipc.call('annotation_list_all')).resolves.toHaveLength(1);
    await expect(ipc.call('annotation_restore', { id: first.id })).resolves.toEqual(first);
    await expect(ipc.call('annotation_list_all')).resolves.toHaveLength(2);
    // A non-deleted id cannot be restored.
    await expect(ipc.call('annotation_restore', { id: first.id })).rejects.toMatchObject({
      code: 'not-found',
    });

    // A removed book's notes are not returned.
    await ipc.call('book_remove', { bookId: 'b0' });
    await expect(ipc.call('annotation_list_all')).resolves.toHaveLength(1);
  });

  it('annotation_update yalnız not metnini değiştirir; çapa, renk ve locator aynı kalır (UD4)', async () => {
    const ipc = createMockIpc({ books: [book] });
    const pageOnly = JSON.stringify({ v: 1, type: 'pdf', page: 5 });
    const created = await ipc.call('annotation_create', {
      input: {
        book_id: 'b1',
        kind: 'page_note',
        color: null,
        quote: null,
        note: 'ilk',
        locator_json: pageOnly,
        anchored_hash: 'q:b1',
      },
    });

    const updated = await ipc.call('annotation_update', { id: created.id, note: 'yeni' });
    expect(updated).toEqual({ ...created, note: 'yeni' });
    await expect(ipc.call('annotation_list', { bookId: 'b1' })).resolves.toEqual([updated]);

    // null clears the note; whitespace only also means "no note" (Rust twin).
    const cleared = await ipc.call('annotation_update', { id: created.id, note: '  ' });
    expect(cleared.note).toBeNull();
  });

  it('annotation_update bilinmeyen kimlikte not-found, aşırı uzun notta invalid-argument verir (UD4)', async () => {
    const ipc = createMockIpc({ books: [book] });
    const unknown: unknown = await ipc.call('annotation_update', { id: 'nope', note: 'x' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isIpcError(unknown) && unknown.code).toBe('not-found');

    const created = await ipc.call('annotation_create', {
      input: {
        book_id: 'b1',
        kind: 'highlight',
        color: 'yellow',
        quote: 'Işık',
        note: null,
        locator_json: JSON.stringify(locator),
        anchored_hash: 'q:b1',
      },
    });
    const tooLong: unknown = await ipc
      .call('annotation_update', { id: created.id, note: 'a'.repeat(100 * 1024 + 1) })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(tooLong) && tooLong.code).toBe('invalid-argument');
    await expect(
      ipc.call('annotation_update', { id: created.id, note: 'a'.repeat(100 * 1024) }),
    ).resolves.toMatchObject({ id: created.id });
  });

  it('mock: sayfa notu seçim taşıyan locator ile reddedilir (UD4)', async () => {
    const ipc = createMockIpc({ books: [book] });
    const rejected: unknown = await ipc
      .call('annotation_create', {
        input: {
          book_id: 'b1',
          kind: 'page_note',
          color: null,
          quote: null,
          note: 'n',
          locator_json: JSON.stringify(locator),
          anchored_hash: 'q:b1',
        },
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(rejected) && rejected.code).toBe('invalid-locator');
  });

  it('mock: sayfa başına tek canlı sayfa notu; ikincisi conflict, silinen sayılmaz (UD4 düzeltme 1)', async () => {
    const ipc = createMockIpc({ books: [book] });
    const pageNote = (page: number, extra: Record<string, unknown> = {}) => ({
      input: {
        book_id: 'b1',
        kind: 'page_note',
        color: null,
        quote: null,
        note: 'n',
        locator_json: JSON.stringify({ v: 1, type: 'pdf', page, ...extra }),
        anchored_hash: 'q:b1',
      },
    });
    const first = await ipc.call('annotation_create', pageNote(5));
    const second: unknown = await ipc.call('annotation_create', pageNote(5)).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isIpcError(second) && second.code).toBe('conflict');
    await expect(ipc.call('annotation_list', { bookId: 'b1' })).resolves.toHaveLength(1);

    await expect(ipc.call('annotation_create', pageNote(6))).resolves.toMatchObject({
      kind: 'page_note',
    });
    await ipc.call('annotation_delete', { id: first.id });
    await expect(ipc.call('annotation_create', pageNote(5))).resolves.toMatchObject({
      kind: 'page_note',
    });

    // Allow-list: a locator carrying selection fields does not go into a page note.
    for (const extra of [{ quote: 'Işık' }, { prefix: 'a' }, { rects: [] }, { anything: 1 }]) {
      const rejected: unknown = await ipc.call('annotation_create', pageNote(9, extra)).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(isIpcError(rejected) && rejected.code).toBe('invalid-locator');
    }
  });

  it('mock: create ve update boş/uzun notu aynı işler; U+FEFF kırpılmaz (UD4 düzeltme 1)', async () => {
    const ipc = createMockIpc({ books: [book] });
    const create = (note: string | null) =>
      ipc.call('annotation_create', {
        input: {
          book_id: 'b1',
          kind: 'highlight',
          color: 'yellow',
          quote: 'Işık',
          note,
          locator_json: JSON.stringify(locator),
          anchored_hash: 'q:b1',
        },
      });
    const code = async (promise: Promise<unknown>): Promise<string | undefined> => {
      const error: unknown = await promise.then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      return isIpcError(error) ? error.code : undefined;
    };

    expect((await create('  \t\n ')).note).toBeNull();
    expect(await code(create('ü'.repeat(51200 + 1)))).toBe('invalid-argument');
    await expect(create('ü'.repeat(51200))).resolves.toMatchObject({ kind: 'highlight' });

    const created = await create('x');
    const spaces = ' '.repeat(100 * 1024 + 1);
    expect((await create(spaces)).note).toBeNull();
    const cleared = await ipc.call('annotation_update', { id: created.id, note: spaces });
    expect(cleared.note).toBeNull();

    // JS trim() strips U+FEFF, Rust trim() does not: the mock follows the Rust definition.
    const kept = await ipc.call('annotation_update', { id: created.id, note: '\uFEFF' });
    expect(kept.note).toBe('\uFEFF');
  });

  it('bilinmeyen kitap ve bozuk locator tipli hataya düşer', async () => {
    const ipc = createMockIpc({ books: [book] });
    const unknownBook: unknown = await ipc
      .call('annotation_create', {
        input: {
          book_id: 'ghost',
          kind: 'highlight',
          color: null,
          quote: null,
          note: null,
          locator_json: JSON.stringify(locator),
          anchored_hash: 'q:ghost',
        },
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(unknownBook)).toBe(true);
    if (isIpcError(unknownBook)) expect(unknownBook.code).toBe('mock/no-book');

    const badLocator: unknown = await ipc
      .call('annotation_create', {
        input: {
          book_id: 'b1',
          kind: 'highlight',
          color: null,
          quote: null,
          note: null,
          locator_json: '{}',
          anchored_hash: 'q:b1',
        },
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(badLocator) && badLocator.code).toBe('invalid-locator');

    const unknownId: unknown = await ipc.call('annotation_delete', { id: 'nope' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isIpcError(unknownId) && unknownId.code).toBe('not-found');
  });

  it('progress_save → progress_get çalışır, üzerine yazar, bilinmeyen kitap hata verir', async () => {
    const ipc = createMockIpc({ books: [book] });
    await expect(ipc.call('progress_get', { bookId: 'b1' })).resolves.toBeNull();

    await expect(
      ipc.call('progress_save', {
        bookId: 'b1',
        locatorJson: JSON.stringify({ v: 1, type: 'pdf', page: 3 }),
        anchoredHash: 'q:b1',
        percent: 0.3,
        pageLabel: '1',
      }),
    ).resolves.toBeNull();

    const first = await ipc.call('progress_get', { bookId: 'b1' });
    expect(first?.book_id).toBe('b1');
    expect(first?.percent).toBe(0.3);
    expect(first?.page_label).toBe('1');
    // The persistent spoiler bound comes back as a 0-based ord.
    expect(first?.furthest_ord).toBe(2);

    await ipc.call('progress_save', {
      bookId: 'b1',
      locatorJson: JSON.stringify({ v: 1, type: 'pdf', page: 7 }),
      anchoredHash: 'q:b1',
      percent: 0.7,
      pageLabel: null,
    });
    const second = await ipc.call('progress_get', { bookId: 'b1' });
    expect(second?.locator_json).toBe('{"v":1,"type":"pdf","page":7}');
    expect(second?.percent).toBe(0.7);
    expect(second?.furthest_ord).toBe(6);

    // Jumping back does not lower the persistent bound; `progress_get` still returns the furthest.
    await ipc.call('progress_save', {
      bookId: 'b1',
      locatorJson: JSON.stringify({ v: 1, type: 'pdf', page: 2 }),
      anchoredHash: 'q:b1',
      percent: 0.2,
      pageLabel: null,
    });
    const backward = await ipc.call('progress_get', { bookId: 'b1' });
    expect(backward?.locator_json).toBe('{"v":1,"type":"pdf","page":2}');
    expect(backward?.furthest_ord).toBe(6);

    const unknownBook: unknown = await ipc
      .call('progress_save', {
        bookId: 'ghost',
        locatorJson: JSON.stringify({ v: 1, type: 'pdf', page: 1 }),
        anchoredHash: 'q:ghost',
        percent: 0.1,
        pageLabel: null,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(unknownBook) && unknownBook.code).toBe('mock/no-book');

    const badPercent: unknown = await ipc
      .call('progress_save', {
        bookId: 'b1',
        locatorJson: JSON.stringify({ v: 1, type: 'pdf', page: 1 }),
        anchoredHash: 'q:b1',
        percent: 2,
        pageLabel: null,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(badPercent) && badPercent.code).toBe('invalid-argument');
    await expect(ipc.call('progress_get', { bookId: 'ghost' })).resolves.toBeNull();
  });
});

describe('Dönüş komutları (ADR-056)', () => {
  const book: BookSummary = {
    id: 'b1',
    title: 'Kitap',
    format: 'pdf',
    file_size: 1,
    quick_hash: 'q:b1',
    last_opened_at: null,
    added_at: '2026-11-01T10:00:00Z',
    author: null,
    page_count: 10,
    current_page: null,
    progress: null,
    missing: false,
  };
  const save = (ipc: ReturnType<typeof createMockIpc>, page: number): Promise<null> =>
    ipc.call('progress_save', {
      bookId: 'b1',
      locatorJson: JSON.stringify({ v: 1, type: 'pdf', page }),
      anchoredHash: 'q:b1',
      percent: 0.3,
      pageLabel: null,
    });

  it('boş bağlam hata vermez; ilerleme yokken cümle atlanır, sonraya not not-found verir', async () => {
    const ipc = createMockIpc({ books: [book] });
    const empty = await ipc.call('resume_context', { bookId: 'b1' });
    expect(empty).toEqual({
      book_id: 'b1',
      snippet: null,
      last_note: null,
      next_note: null,
      next_note_at: null,
      last_read_at: null,
    });
    await expect(ipc.call('resume_snippet_save', { bookId: 'b1', snippet: 'erken' })).resolves.toBe(
      false,
    );
    const refused: unknown = await ipc
      .call('resume_next_note_set', { bookId: 'b1', text: 'erken' })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(refused) && refused.code).toBe('not-found');
    const invalid: unknown = await ipc.call('resume_context', { bookId: '' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isIpcError(invalid) && invalid.code).toBe('invalid-argument');
  });

  it('cümle temizlenir ve 160 karakterle sınırlanır; konum değişince bayat cümle düşer', async () => {
    const ipc = createMockIpc({ books: [book] });
    await save(ipc, 3);
    await expect(
      ipc.call('resume_snippet_save', { bookId: 'b1', snippet: '  Işık \n söndü​. ' }),
    ).resolves.toBe(true);
    expect((await ipc.call('resume_context', { bookId: 'b1' })).snippet).toBe('Işık söndü.');
    await ipc.call('resume_snippet_save', { bookId: 'b1', snippet: 'ğ'.repeat(400) });
    const long = (await ipc.call('resume_context', { bookId: 'b1' })).snippet ?? '';
    expect([...long]).toHaveLength(160);
    expect(long.endsWith('…')).toBe(true);

    await save(ipc, 3); // open record: same position, sentence stays
    expect((await ipc.call('resume_context', { bookId: 'b1' })).snippet).not.toBeNull();
    await save(ipc, 4); // position advanced
    const moved = await ipc.call('resume_context', { bookId: 'b1' });
    expect(moved.snippet).toBeNull();
    expect(moved.last_read_at).not.toBeNull();
  });

  it('sonraya not: yaz, değiştir, boşla sil; kitap kaldırılınca cümle gider, not kalır', async () => {
    const ipc = createMockIpc({ books: [book] });
    await save(ipc, 3);
    await ipc.call('resume_snippet_save', { bookId: 'b1', snippet: 'Cümle' });
    const set = await ipc.call('resume_next_note_set', { bookId: 'b1', text: ' Yarın  oku ' });
    expect(set.next_note).toBe('Yarın oku');
    expect(set.next_note_at).not.toBeNull();
    await ipc.call('book_remove', { bookId: 'b1' });
    const afterRemove = await ipc.call('resume_context', { bookId: 'b1' });
    expect(afterRemove.snippet).toBeNull();
    expect(afterRemove.next_note).toBe('Yarın oku');
    const cleared = await ipc.call('resume_next_note_set', { bookId: 'b1', text: '   ' });
    expect([cleared.next_note, cleared.next_note_at]).toEqual([null, null]);
  });

  it('sonraya not dışa aktarmaya girer (v2) ve temiz kütüphanede geri gelir; cümle girmez', async () => {
    const source = createMockIpc({ books: [book] });
    await save(source, 3);
    await source.call('resume_snippet_save', { bookId: 'b1', snippet: 'Kitaptan bir cümle.' });
    await source.call('resume_next_note_set', { bookId: 'b1', text: 'Üçüncü bölümden başla' });
    const json = await source.call('export_annotations', { format: 'json', bookId: null });
    const doc = JSON.parse(json) as ExportDoc;
    expect(doc.version).toBe(2);
    expect(doc.progress.at(0)?.next_note).toBe('Üçüncü bölümden başla');
    expect(doc.progress.at(0)?.next_note_at).not.toBeNull();
    expect(json).not.toContain('Kitaptan bir cümle');

    const target = createMockIpc({ books: [book] });
    await target.call('import_annotations', { json });
    const context = await target.call('resume_context', { bookId: 'b1' });
    expect(context.next_note).toBe('Üçüncü bölümden başla');
    expect(context.snippet).toBeNull();

    // A v1 file (without the field) is still imported and does not delete the local note.
    const v1 = JSON.stringify({
      ...doc,
      version: 1,
      progress: doc.progress.map((row) => ({
        ...row,
        next_note: undefined,
        next_note_at: undefined,
      })),
    });
    await expect(target.call('import_annotations', { json: v1 })).resolves.toBeDefined();
    expect((await target.call('resume_context', { bookId: 'b1' })).next_note).toBe(
      'Üçüncü bölümden başla',
    );
  });

  it('son not: yer imi ve notsuz vurgu sayılmaz, silinen not düşer', async () => {
    const note = (
      id: string,
      kind: string,
      text: string | null,
      at: string,
    ): AnnotationSummary => ({
      id,
      book_id: 'b1',
      kind,
      color: null,
      quote: 'alıntı',
      note: text,
      locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 198 }),
      anchored_hash: 'q:b1',
      created_at: at,
    });
    const ipc = createMockIpc({
      books: [book],
      annotations: [
        note('a1', 'highlight', 'Eski not', '2026-11-10T10:00:00Z'),
        note('a2', 'highlight', null, '2026-11-11T10:00:00Z'),
        note('a3', 'bookmark', 'etiket', '2026-11-12T10:00:00Z'),
        note('a4', 'page_note', 'Mektubu neden saklıyor?', '2026-11-12T11:00:00Z'),
      ],
    });
    const first = await ipc.call('resume_context', { bookId: 'b1' });
    expect(first.last_note).toEqual({ text: 'Mektubu neden saklıyor?', page: 198 });
    await ipc.call('annotation_delete', { id: 'a4' });
    const second = await ipc.call('resume_context', { bookId: 'b1' });
    expect(second.last_note?.text).toBe('Eski not');
  });
});

describe('dışa aktarma ve içe aktarma komutları (S8b)', () => {
  const book: BookSummary = {
    id: 'b1',
    title: 'Kitap',
    format: 'pdf',
    file_size: 4096,
    quick_hash: 'q:b1',
    last_opened_at: null,
    added_at: '2026-10-01T10:00:00Z',
    author: null,
    page_count: null,
    current_page: null,
    progress: null,
    missing: false,
  };
  const annotation: AnnotationSummary = {
    id: 'a1',
    book_id: 'b1',
    kind: 'highlight',
    color: 'yellow',
    quote: 'Işık',
    note: 'Not',
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 3, segments: [] }),
    anchored_hash: 'q:b1',
    created_at: '2026-10-29T12:00:00Z',
  };

  it('export_annotations argümansız çağrılamaz (TS düzeyi)', async () => {
    const ipc = createMockIpc({ books: [book] });
    // @ts-expect-error: `export_annotations` format ve bookId ister.
    await expect(ipc.call('export_annotations')).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });

  it('json dışa aktarma kanonik belge döner (nesne locator, mezar taşı alanı)', async () => {
    const ipc = createMockIpc({ books: [book], annotations: [annotation] });
    const json = await ipc.call('export_annotations', { format: 'json', bookId: null });
    const doc = JSON.parse(json) as ExportDoc;

    expect(doc.schema).toBe('booksmith.export');
    expect(doc.version).toBe(2);
    expect(doc.books).toHaveLength(1);
    expect(doc.books.at(0)).toMatchObject({ quick_hash: 'q:b1' });
    expect(doc.annotations).toHaveLength(1);
    const exported = doc.annotations.at(0);
    expect(exported?.locator).toMatchObject({ v: 1, type: 'pdf', page: 3 });
    expect(exported).toHaveProperty('deleted_at', null);
    expect(typeof exported?.locator).toBe('object');
  });

  it('markdown tek kitap ister ve geri bağlantıyı yazar', async () => {
    const ipc = createMockIpc({ books: [book], annotations: [annotation] });
    const missing: unknown = await ipc
      .call('export_annotations', { format: 'markdown', bookId: null })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(missing) && missing.code).toBe('invalid-argument');

    const markdown = await ipc.call('export_annotations', { format: 'markdown', bookId: 'b1' });
    expect(markdown.startsWith('---\ntitle: "Kitap"')).toBe(true);
    expect(markdown).toContain('### Sayfa 3');
    expect(markdown).toContain('> Işık');
    expect(markdown).toContain('[BookSmith](booksmith://open?book=q%3Aq%3Ab1&loc=');

    const unknownBook: unknown = await ipc
      .call('export_annotations', { format: 'markdown', bookId: 'ghost' })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isIpcError(unknownBook) && unknownBook.code).toBe('not-found');
  });

  it('import_annotations idempotenttir ve bilinmeyen kitabı raporlar', async () => {
    const source = createMockIpc({ books: [book], annotations: [annotation] });
    const json = await source.call('export_annotations', { format: 'json', bookId: null });

    const first = await source.call('import_annotations', { json });
    expect(first.annotations_added).toBe(0);
    expect(first.annotations_skipped).toBe(1);

    const target = createMockIpc({ books: [book] });
    const added = await target.call('import_annotations', { json });
    expect(added.annotations_added).toBe(1);
    await expect(target.call('annotation_list', { bookId: 'b1' })).resolves.toHaveLength(1);

    const unknown = createMockIpc();
    const report = await unknown.call('import_annotations', { json });
    expect(report.books_skipped).toBe(1);
    expect(report.annotations_skipped).toBe(1);
    expect(report.annotations_added).toBe(0);
  });

  it('dışa → içe → dışa notları birebir korur', async () => {
    const source = createMockIpc({ books: [book], annotations: [annotation] });
    const json = await source.call('export_annotations', { format: 'json', bookId: null });
    const target = createMockIpc({ books: [book] });
    await expect(target.call('import_annotations', { json })).resolves.toMatchObject({
      annotations_added: 1,
    });

    const again = await target.call('export_annotations', { format: 'json', bookId: null });
    const before = JSON.parse(json) as ExportDoc;
    const after = JSON.parse(again) as ExportDoc;
    expect(after.books).toEqual(before.books);
    expect(after.annotations).toEqual(before.annotations);
  });

  it('bozuk belge tipli hata verir', async () => {
    const ipc = createMockIpc({ books: [book] });
    for (const json of [
      'not json',
      '{"schema":"other","version":1}',
      '{"schema":"booksmith.export","version":3}',
      '{"schema":"booksmith.export","version":0}',
    ]) {
      const thrown: unknown = await ipc.call('import_annotations', { json }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(isIpcError(thrown) && thrown.code).toBe('invalid-argument');
    }
  });
});

describe('kitap açma komutları (S10b)', () => {
  const book: BookSummary = {
    id: 'b1',
    title: 'Kitap',
    format: 'pdf',
    file_size: 4096,
    quick_hash: 'q:b1',
    last_opened_at: null,
    added_at: '2026-10-01T10:00:00Z',
    author: null,
    page_count: null,
    current_page: null,
    progress: null,
    missing: false,
  };
  const detail: BookDetail = {
    id: book.id,
    title: book.title,
    format: book.format,
    file_size: book.file_size,
    quick_hash: book.quick_hash,
    author: null,
  };

  it('mock book_get ayrıntıyı döndürür; bilinmeyen kimlik not-found', async () => {
    const ipc = createMockIpc({ books: [book] });
    await expect(ipc.call('book_get', { id: 'b1' })).resolves.toEqual(detail);

    const unknown: unknown = await ipc.call('book_get', { id: 'ghost' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isIpcError(unknown) && unknown.code).toBe('not-found');

    // Conditional-argument rule: `book_get` cannot be called without an id (TS level).
    // @ts-expect-error: `book_get` requires an `id` argument.
    await expect(ipc.call('book_get')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('mock pickBookFile opak belirteç ya da iptalde null döner', async () => {
    const options = { title: 'Kitap aç', filterName: 'Kitaplar' };
    await expect(createMockIpc().pickBookFile(options)).resolves.toBeNull();
    const grant = await createMockIpc({ pickedPath: 'C:\\kitaplar\\kitap.pdf' }).pickBookFile(
      options,
    );
    expect(grant).toMatch(/^mock-grant-/);
  });

  it('seçici yanıtı tek yola indirgenir (string/array/null)', () => {
    expect(pickedPathFrom('C:\\a.pdf')).toBe('C:\\a.pdf');
    expect(pickedPathFrom(['C:\\a.pdf', 'C:\\b.pdf'])).toBe('C:\\a.pdf');
    expect(pickedPathFrom(null)).toBeNull();
    expect(pickedPathFrom('')).toBeNull();
    expect(pickedPathFrom([])).toBeNull();
    expect(pickedPathFrom(42)).toBeNull();
  });

  it('open_picked_path belirteçle özet; eşleşmeyen yolda tipli hata', async () => {
    const ipc = createMockIpc({ booksByPath: { 'C:\\kitap.pdf': book } });
    await expect(ipc.call('open_picked_path', { grant: 'C:\\kitap.pdf' })).resolves.toEqual(book);

    const unknown: unknown = await ipc.call('open_picked_path', { grant: 'C:\\yok.pdf' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isIpcError(unknown) && unknown.code).toBe('mock/no-book');
  });

  it('take_pending_events kuyruğu bir kez boşaltır', async () => {
    const events: OpenFileEvent[] = [
      { status: 'opened', book, code: null },
      { status: 'rejected', book: null, code: 'network-path' },
    ];
    const ipc = createMockIpc({ pendingEvents: events });
    await expect(ipc.call('take_pending_events')).resolves.toEqual(events);
    await expect(ipc.call('take_pending_events')).resolves.toEqual([]);
  });
});

describe('tauri adaptörü hata yolu', () => {
  it('IpcError olmayan reddi { code: "unknown" } yapar', async () => {
    vi.mocked(invoke).mockRejectedValueOnce('boom');
    const ipc = createTauriIpc();
    await expect(ipc.call('app_info')).rejects.toEqual({
      code: 'unknown',
      message: 'boom',
    });
  });

  it('IpcError biçimli reddi olduğu gibi geçirir', async () => {
    vi.mocked(invoke).mockRejectedValueOnce({ code: 'busy', message: 'try later' });
    const ipc = createTauriIpc();
    await expect(ipc.call('app_info')).rejects.toEqual({
      code: 'busy',
      message: 'try later',
    });
  });
});

describe('IpcError daraltması sınır durumları', () => {
  it('rejects null, primitives and plain arrays', () => {
    for (const value of [null, undefined, 0, 'busy', true, [], ['code', 'message']]) {
      expect(isIpcError(value), String(value)).toBe(false);
    }
  });

  it('rejects objects with a missing or non-string field', () => {
    expect(isIpcError({})).toBe(false);
    expect(isIpcError({ code: 'busy' })).toBe(false);
    expect(isIpcError({ message: 'try later' })).toBe(false);
    expect(isIpcError({ code: 7, message: 'try later' })).toBe(false);
    expect(isIpcError({ code: 'busy', message: null })).toBe(false);
  });

  it('accepts extra fields and prototype-less objects', () => {
    expect(isIpcError({ code: 'busy', message: 'try later', detail: { retry: 2 } })).toBe(true);
    const bare: Record<string, unknown> = Object.create(null);
    bare.code = 'not-found';
    bare.message = 'missing';
    expect(isIpcError(bare)).toBe(true);
  });

  it('accepts fields reached through a prototype chain', () => {
    class BusyError {
      code = 'busy';
      message = 'try later';
    }
    expect(isIpcError(new BusyError())).toBe(true);
  });
});

/**
 * Reads the `generate_handler![...]` list (src-tauri/src/lib.rs) as text;
 * module prefixes (`library::open_path`) are dropped, line comments are removed.
 */
function registeredCommands(source: string): string[] {
  const opener = 'generate_handler![';
  const start = source.indexOf(opener);
  expect(start, 'generate_handler![ bulunamadı').toBeGreaterThanOrEqual(0);
  const end = source.indexOf(']', start);
  const body = source.slice(start + opener.length, end).replace(/\/\/.*$/gm, '');
  return body
    .split(',')
    .map((entry) => entry.trim().split('::').pop() ?? '')
    .filter((name) => name.length > 0);
}

/**
 * Reads the keys in the `export interface CallMap` body. Only two-space-indented
 * lines are counted: JSDoc lines and nested `args`/`result` fields do not match.
 */
function callMapKeys(source: string): string[] {
  const start = source.indexOf('export interface CallMap {');
  expect(start, 'export interface CallMap bulunamadı').toBeGreaterThanOrEqual(0);
  const end = source.indexOf('\n}', start);
  return [...source.slice(start, end).matchAll(/^ {2}([a-z_][a-z0-9_]*):/gm)].map(
    (match) => match[1] ?? '',
  );
}

describe('komut sözleşmesi (A11)', () => {
  it('ipc_command_names_match_call_map', () => {
    const rust = registeredCommands(rustLibSource);
    const ts = callMapKeys(contractSource);
    expect(rust.length, 'Rust komut listesi boş okundu').toBeGreaterThan(0);
    expect(ts.length, 'CallMap boş okundu').toBeGreaterThan(0);

    const onlyInRust = rust.filter((name) => !ts.includes(name));
    const onlyInCallMap = ts.filter((name) => !rust.includes(name));
    expect({ onlyInRust, onlyInCallMap }).toEqual({ onlyInRust: [], onlyInCallMap: [] });

    // Handler count history: 17 base commands; +1 `annotation_update` (18); +21 in the command layer (note search,
    // metadata, 8 shelves, 5 sessions, 4 settings, 2 book prefs) (39); +3 file export/import
    // and backup list (42); `annotation_list_all` + `annotation_restore` (44);
    // `comic_info` (comic open info) (45); `text_info` + `text_page`
    // (TXT/MD open info and page text) (47); `epub_info` + `epub_chapter`
    // (49); +18 Apprentice notebook commands (67); the Apprentice provider layer
    // (`ai_provider_list/save/delete`, `ai_key_set/clear/status`, `ai_test_connection`,
    // `ai_complete`, `ai_cancel`) +10 (77, including `ai_models_list`); Workshop `workshop_state` (78); book details
    // edit (`book_details_get/set/reset`) +3 (81); Return (`resume_context`, `resume_snippet_save`, `resume_next_note_set`) +3 (84); Notebook (`notebook_book_pages/book_page/journal/echoes/echo_dismiss/mirror_status/mirror_set`) +7 (91); portable room (`roots_*` 7, `library_relink_candidates/apply`, `backup_restore_preview/backup_restore`) +11 (102); series (`series_list`, `book_series_set`, `series_rename`) +3 (105); counted separately from the `generate_handler!` list in `lib.rs` and from CallMap.
    // 6 Rust pickers/test hooks + `ai_enabled_set` give 112.
    // The drag-and-drop test hook (`test_simulate_drop`) gives 113.
    // The Apprentice chat memory (`ai_memory_context`) gives 114.
    // The diagnostic commands (`diag_*`) add 4, giving 118.
    expect(rust, 'Rust komut sayısı').toHaveLength(118);
    expect(ts, 'CallMap komut sayısı').toHaveLength(118);

    expect(new Set(rust).size, 'Rust listesinde yinelenen komut').toBe(rust.length);
    expect(new Set(ts).size, 'CallMap içinde yinelenen anahtar').toBe(ts.length);
  });
});

describe('kayma koruması', () => {
  it('TS olay adı Rust EVENT_APP_READY sabitiyle aynı', () => {
    expect(rustIpcSource).toContain('EVENT_APP_READY: &str = "app:ready"');
    expect(EVENTS.appReady).toBe('app:ready');
  });

  it('TS olay adı Rust EVENT_OPEN_BOOK sabitiyle aynı', () => {
    expect(rustIpcSource).toContain('EVENT_OPEN_BOOK: &str = "open-book"');
    expect(EVENTS.openBook).toBe('open-book');
  });

  it('TS olay adı Rust EVENT_FLUSH_BEFORE_CLOSE sabitiyle aynı (A13)', () => {
    expect(rustIpcSource).toContain('EVENT_FLUSH_BEFORE_CLOSE: &str = "bs://flush-before-close"');
    expect(EVENTS.flushBeforeClose).toBe('bs://flush-before-close');
  });

  it('mock book_remove/book_restore: kaldırılan kitap listeden düşer, geri alınca döner (UD2)', async () => {
    const book = {
      id: 'b1',
      title: 'B1',
      format: 'pdf',
      file_size: 1,
      quick_hash: 'q:1',
      last_opened_at: null,
      added_at: '2026-11-05T10:00:00Z',
      author: null,
      page_count: null,
      current_page: null,
      progress: null,
      missing: false,
    };
    const ipc = createMockIpc({ books: [book] });
    const removed = await ipc.call('book_remove', { bookId: 'b1' });
    expect(removed).toEqual({ book_id: 'b1', removed_from_status: 'ok', already_removed: false });
    expect((await ipc.call('library_books', { offset: 0, limit: 10 })).total).toBe(0);
    expect(await ipc.call('recent_books')).toEqual([]);
    expect((await ipc.call('book_remove', { bookId: 'b1' })).already_removed).toBe(true);
    await expect(ipc.call('book_restore', { bookId: 'b1' })).resolves.toBeNull();
    expect((await ipc.call('library_books', { offset: 0, limit: 10 })).total).toBe(1);
    await expect(ipc.call('book_remove', { bookId: 'ghost' })).rejects.toMatchObject({
      code: 'not-found',
    });
  });

  it('mock open_path/open_picked_path kaldırılmış kitabı Rust gibi geri getirir (UD2 F6)', async () => {
    const book = {
      id: 'b1',
      title: 'B1',
      format: 'pdf',
      file_size: 1,
      quick_hash: 'q:1',
      last_opened_at: null,
      added_at: '2026-11-05T10:00:00Z',
      author: null,
      page_count: null,
      current_page: null,
      progress: null,
      missing: false,
    };
    const path = 'C:\books\b1.pdf';
    const ipc = createMockIpc({ books: [book], booksByPath: { [path]: book } });
    await ipc.call('book_remove', { bookId: 'b1' });
    expect((await ipc.call('library_books', { offset: 0, limit: 10 })).total).toBe(0);
    await expect(ipc.call('open_path', { grant: path })).resolves.toMatchObject({ id: 'b1' });
    expect((await ipc.call('library_books', { offset: 0, limit: 10 })).total).toBe(1);
    expect(await ipc.call('recent_books')).toHaveLength(1);

    await ipc.call('book_remove', { bookId: 'b1' });
    await expect(ipc.call('open_picked_path', { grant: path })).resolves.toMatchObject({
      id: 'b1',
    });
    expect((await ipc.call('library_books', { offset: 0, limit: 10 })).total).toBe(1);
    // A removed book that was never opened does not stay in the list (previous behavior kept).
    await ipc.call('book_remove', { bookId: 'b1' });
    expect(await ipc.call('recent_books')).toEqual([]);
  });

  it('mock close_ready no-op: null döner, hata vermez (A13)', async () => {
    await expect(createMockIpc().call('close_ready')).resolves.toBeNull();
  });
});

/** Code of the typed error the mock threw (`null` if no error). */
async function failureCode(promise: Promise<unknown>): Promise<string | null> {
  const thrown: unknown = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  return isIpcError(thrown) ? thrown.code : null;
}

const v3Book = (id: string, extra: Partial<BookSummary> = {}): BookSummary => ({
  id,
  title: `Kitap ${id}`,
  format: 'pdf',
  file_size: 1,
  quick_hash: `q:${id}`,
  last_opened_at: null,
  added_at: '2026-11-01T10:00:00Z',
  author: null,
  page_count: null,
  current_page: null,
  progress: null,
  missing: false,
  ...extra,
});

describe('kart alanları ve metadata (P2.2-P2.4)', () => {
  it('library_books ve recent_books kayıtlı ilerlemeyi ve seed alanlarını (yazar, sayfa, missing) taşır', async () => {
    const ipc = createMockIpc({
      books: [
        v3Book('b1', { author: 'Yazar', page_count: 10, missing: true }),
        v3Book('b2', { last_opened_at: '2026-11-02T10:00:00Z' }),
      ],
    });
    const before = await ipc.call('library_books', { offset: 0, limit: 10 });
    expect(before.items.find((book) => book.id === 'b1')).toMatchObject({
      author: 'Yazar',
      page_count: 10,
      missing: true,
      progress: null,
    });

    await ipc.call('progress_save', {
      bookId: 'b1',
      locatorJson: '{"v":1,"type":"pdf","page":4}',
      anchoredHash: 'q:b1',
      percent: 0.4,
      pageLabel: null,
    });
    const after = await ipc.call('library_books', { offset: 0, limit: 10 });
    expect(after.items.find((book) => book.id === 'b1')).toMatchObject({
      progress: 0.4,
      current_page: 4,
    });
    expect((await ipc.call('recent_books')).find((book) => book.id === 'b1')?.progress).toBe(0.4);
  });

  it('book_update_metadata temizler, sınırlar ve kalıcı yazar; hatalar Rust kodlarıyla aynı', async () => {
    const ipc = createMockIpc({ books: [v3Book('b1')] });
    const updated = await ipc.call('book_update_metadata', {
      bookId: 'b1',
      title: '  Yeni\n Başlık\u0000 ',
      author: '\t Yazar\u0007 Ad ',
      pageCount: 214,
    });
    expect(updated).toMatchObject({
      title: 'Yeni Başlık',
      author: 'Yazar Ad',
      page_count: 214,
    });
    // The next listing gives the same metadata.
    const page = await ipc.call('library_books', { offset: 0, limit: 5 });
    expect(page.items[0]).toMatchObject({ title: 'Yeni Başlık', author: 'Yazar Ad' });

    // A `null` field is unchanged; an empty author clears; an empty title leaves it unchanged.
    const partial = await ipc.call('book_update_metadata', {
      bookId: 'b1',
      title: ' ',
      author: '',
      pageCount: null,
    });
    expect(partial).toMatchObject({ title: 'Yeni Başlık', author: null, page_count: 214 });

    // Length limit (code points): 300 / 200.
    const long = await ipc.call('book_update_metadata', {
      bookId: 'b1',
      title: 'ş'.repeat(400),
      author: 'ı'.repeat(250),
      pageCount: null,
    });
    expect(Array.from(long.title)).toHaveLength(300);
    expect(Array.from(long.author ?? '')).toHaveLength(200);

    for (const pageCount of [0, 1_000_001, 1.5]) {
      expect(
        await failureCode(
          ipc.call('book_update_metadata', { bookId: 'b1', title: null, author: null, pageCount }),
        ),
      ).toBe('invalid-argument');
    }
    expect(
      await failureCode(
        ipc.call('book_update_metadata', {
          bookId: 'ghost',
          title: null,
          author: null,
          pageCount: null,
        }),
      ),
    ).toBe('not-found');
    expect(
      await failureCode(
        ipc.call('book_update_metadata', {
          bookId: 'BAD ID',
          title: null,
          author: null,
          pageCount: null,
        }),
      ),
    ).toBe('invalid-argument');
  });

  it('book_details_* düzenler, özgüne döner ve otomatik okuma elle düzenlemeyi ezmez (P-F)', async () => {
    const ipc = createMockIpc({ books: [v3Book('b1')] });
    await ipc.call('book_update_metadata', {
      bookId: 'b1',
      title: 'Dosyadaki Ad',
      author: 'Dosya Yazarı',
      pageCount: 10,
    });
    const before = await ipc.call('book_details_get', { bookId: 'b1' });
    expect(before).toMatchObject({ title: 'Dosyadaki Ad', edited: false, series: null });

    const edited = await ipc.call('book_details_set', {
      bookId: 'b1',
      title: '  İstanbul\n Anıları\u0000 ',
      author: '',
      series: ' Seri\tA ',
    });
    expect(edited).toMatchObject({
      title: 'İstanbul Anıları',
      author: null,
      series: 'Seri A',
      edited: true,
      original_title: 'Dosyadaki Ad',
      original_author: 'Dosya Yazarı',
    });
    const page = await ipc.call('library_books', { offset: 0, limit: 5 });
    expect(page.items[0]).toMatchObject({ title: 'İstanbul Anıları', author: null });
    // Automatic metadata reading does not override a manual edit; the page count is still written.
    const auto = await ipc.call('book_update_metadata', {
      bookId: 'b1',
      title: 'PDF.js',
      author: 'PDF.js Yazar',
      pageCount: 12,
    });
    expect(auto).toMatchObject({ title: 'İstanbul Anıları', author: null, page_count: 12 });

    const reset = await ipc.call('book_details_reset', { bookId: 'b1' });
    expect(reset).toMatchObject({
      title: 'Dosyadaki Ad',
      author: 'Dosya Yazarı',
      series: null,
      edited: false,
    });
    // Reset on an unedited book changes nothing.
    expect(await ipc.call('book_details_reset', { bookId: 'b1' })).toEqual(reset);

    // An empty title falls back to the file name (mock: the id); bounds and error codes match the Rust twin.
    const blank = await ipc.call('book_details_set', {
      bookId: 'b1',
      title: ' ',
      author: null,
      series: null,
    });
    expect(blank.title).toBe('b1');
    await expect(
      ipc.call('book_details_set', {
        bookId: 'b1',
        title: 'x'.repeat(64 * 1024 + 1),
        author: null,
        series: null,
      }),
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(ipc.call('book_details_get', { bookId: 'yok' })).rejects.toMatchObject({
      code: 'not-found',
    });
    await expect(ipc.call('book_details_reset', { bookId: 'yok' })).rejects.toMatchObject({
      code: 'not-found',
    });
  });

  it('tauri adaptörü book_details_* argümanlarını camelCase gönderir', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(null);
    const args = { bookId: 'b1', title: 'A', author: null, series: 'S' };
    await createTauriIpc().call('book_details_set', args);
    expect(invoke).toHaveBeenCalledWith('book_details_set', args);
  });

  it('tauri adaptörü book_update_metadata argümanlarını camelCase gönderir', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(v3Book('b1'));
    const args = { bookId: 'b1', title: 'T', author: null, pageCount: 12 };
    await createTauriIpc().call('book_update_metadata', args);
    expect(invoke).toHaveBeenCalledWith('book_update_metadata', args);
  });
});

describe('seri (ADR-062)', () => {
  it('mock yalnız elle yazılan adla gruplar; seriden çıkar, otomatiğe dön, yeniden adlandır, doğrulama', async () => {
    const ipc = createMockIpc({ books: [v3Book('b1'), v3Book('b2'), v3Book('b3')] });
    expect(await ipc.call('series_list')).toEqual([]);
    await ipc.call('book_series_set', {
      bookId: 'b1',
      mode: 'name',
      name: ' Kızıl  Haritacı ',
      volume: '2',
    });
    expect(await ipc.call('series_list')).toEqual([]); // a series with a single member is not a stack
    const groups = await ipc.call('book_series_set', {
      bookId: 'b2',
      mode: 'name',
      name: 'KIZIL HARİTACI',
      volume: '1',
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((m) => [m.book_id, m.volume])).toEqual([
      ['b2', 1],
      ['b1', 2],
    ]);
    expect(await ipc.call('book_series_set', { bookId: 'b2', mode: 'off' })).toEqual([]);
    expect(
      (await ipc.call('book_series_set', { bookId: 'b3', mode: 'name', name: 'Kızıl Haritacı' }))
        .length,
    ).toBe(1);
    const renamed = await ipc.call('series_rename', { key: groups[0]?.key ?? '', name: 'Yeni Ad' });
    expect(renamed[0]?.key).toBe('yeni ad');
    expect(await failureCode(ipc.call('series_rename', { key: 'yok', name: 'Ad' }))).toBe(
      'not-found',
    );
    expect(await failureCode(ipc.call('series_rename', { key: 'yeni ad', name: ' ' }))).toBe(
      'invalid-argument',
    );
    expect(
      await failureCode(
        ipc.call('book_series_set', { bookId: 'b1', mode: 'name', name: 'A', volume: 'x' }),
      ),
    ).toBe('invalid-argument');
    expect(
      await failureCode(ipc.call('book_series_set', { bookId: 'b1', mode: 'name', name: ' ' })),
    ).toBe('invalid-argument');
    expect(await failureCode(ipc.call('book_series_set', { bookId: 'ghost', mode: 'off' }))).toBe(
      'not-found',
    );
  });
});

describe('raflar (P3.4)', () => {
  it('oluştur, yeniden adlandır, kitap ekle/çıkar, sil; İ/ı katlamasıyla çakışma', async () => {
    const ipc = createMockIpc({ books: [v3Book('b1'), v3Book('b2')] });
    const first = await ipc.call('shelf_create', { name: '  İstanbul\n Notlar ' });
    expect(first).toMatchObject({ name: 'İstanbul Notlar', kind: 'manual', book_count: 0 });
    const second = await ipc.call('shelf_create', { name: 'Okunacaklar' });
    expect(second.sort_order).toBeGreaterThan(first.sort_order);

    expect(await failureCode(ipc.call('shelf_create', { name: 'ISTANBUL NOTLAR' }))).toBe(
      'conflict',
    );
    expect(await failureCode(ipc.call('shelf_create', { name: ' \t ' }))).toBe('invalid-argument');
    expect(
      await failureCode(ipc.call('shelf_rename', { shelfId: second.id, name: 'istanbul notlar' })),
    ).toBe('conflict');
    expect(await failureCode(ipc.call('shelf_rename', { shelfId: 'yok', name: 'X' }))).toBe(
      'not-found',
    );

    const renamed = await ipc.call('shelf_rename', { shelfId: second.id, name: 'Sonra' });
    expect(renamed.name).toBe('Sonra');
    expect(
      (await ipc.call('shelf_list'))
        .filter((shelf) => shelf.kind === 'manual')
        .map((shelf) => shelf.id),
    ).toEqual([first.id, second.id]);

    await ipc.call('shelf_add_book', { shelfId: first.id, bookId: 'b1' });
    await ipc.call('shelf_add_book', { shelfId: first.id, bookId: 'b1' });
    await ipc.call('shelf_add_book', { shelfId: first.id, bookId: 'b2' });
    expect(
      await failureCode(ipc.call('shelf_add_book', { shelfId: first.id, bookId: 'ghost' })),
    ).toBe('not-found');
    expect((await ipc.call('shelf_books', { shelfId: first.id })).map((book) => book.id)).toEqual([
      'b1',
      'b2',
    ]);
    expect(
      (await ipc.call('shelves_for_book', { bookId: 'b1' }))
        .filter((shelf) => shelf.kind === 'manual')
        .map((shelf) => shelf.id),
    ).toEqual([first.id]);
    expect((await ipc.call('shelf_list')).find((shelf) => shelf.id === first.id)?.book_count).toBe(
      2,
    );

    // A removed book drops out of the shelf view and returns on undo.
    await ipc.call('book_remove', { bookId: 'b1' });
    expect((await ipc.call('shelf_books', { shelfId: first.id })).map((book) => book.id)).toEqual([
      'b2',
    ]);
    await ipc.call('book_restore', { bookId: 'b1' });
    expect(await ipc.call('shelf_books', { shelfId: first.id })).toHaveLength(2);

    await ipc.call('shelf_remove_book', { shelfId: first.id, bookId: 'b1' });
    expect(
      await failureCode(ipc.call('shelf_remove_book', { shelfId: first.id, bookId: 'b1' })),
    ).toBe('not-found');
    await ipc.call('shelf_delete', { shelfId: first.id });
    expect(await failureCode(ipc.call('shelf_delete', { shelfId: first.id }))).toBe('not-found');
    expect(await failureCode(ipc.call('shelf_books', { shelfId: first.id }))).toBe('not-found');
    expect((await ipc.call('shelf_list')).filter((shelf) => shelf.kind === 'manual')).toHaveLength(
      1,
    );
  });

  it('rejects removing format-matched built-in shelf membership and reserved EN+TR shelf names with conflict', async () => {
    const ipc = createMockIpc({ books: [v3Book('b1')] });

    expect(
      await failureCode(ipc.call('shelf_remove_book', { shelfId: 'sys-books', bookId: 'b1' })),
    ).toBe('conflict');

    await ipc.call('shelf_add_book', { shelfId: 'sys-comics', bookId: 'b1' });
    await ipc.call('shelf_remove_book', { shelfId: 'sys-comics', bookId: 'b1' });
    expect(await ipc.call('shelf_books', { shelfId: 'sys-comics' })).toHaveLength(0);

    for (const reserved of [
      'Books',
      'Comics',
      'Articles',
      'Kitap',
      'KİTAP',
      'Çizgiroman',
      'cizgiroman',
      'Makale',
    ]) {
      expect(await failureCode(ipc.call('shelf_create', { name: reserved }))).toBe('conflict');
    }
  });
});

describe('okuma oturumları (P3.5)', () => {
  it('başlat, nabız, bitir; günlük özet ve kitap toplamı yalnız kütüphane kitaplarını sayar', async () => {
    const opened = v3Book('o1');
    const ipc = createMockIpc({ books: [v3Book('b1')], openedBooks: [opened] });
    const session = await ipc.call('session_start', { bookId: 'b1' });
    expect(session).toMatchObject({ book_id: 'b1', ended_at: null, duration_seconds: 0 });

    const locator = '{"v":1,"type":"pdf","page":12}';
    await ipc.call('session_heartbeat', {
      sessionId: session.id,
      durationSeconds: 60,
      pagesRead: 2,
      endLocatorJson: locator,
    });
    // A late small heartbeat does not undo the data.
    await ipc.call('session_heartbeat', {
      sessionId: session.id,
      durationSeconds: 30,
      pagesRead: 1,
      endLocatorJson: null,
    });
    await ipc.call('session_finish', {
      sessionId: session.id,
      durationSeconds: 125,
      pagesRead: 5,
      endLocatorJson: locator,
    });
    expect(
      await failureCode(
        ipc.call('session_heartbeat', {
          sessionId: session.id,
          durationSeconds: 200,
          pagesRead: 6,
          endLocatorJson: null,
        }),
      ),
    ).toBe('not-found');

    // The "Open with" book's session is excluded from stats.
    const other = await ipc.call('session_start', { bookId: 'o1' });
    await ipc.call('session_finish', {
      sessionId: other.id,
      durationSeconds: 999,
      pagesRead: 9,
      endLocatorJson: null,
    });

    const day = session.started_at.slice(0, 10);
    expect(
      await ipc.call('sessions_summary', { fromDay: day, toDay: day, utcOffsetMinutes: 0 }),
    ).toEqual([{ day, total_seconds: 125, total_pages: 5, sessions: 1 }]);
    expect(await ipc.call('book_totals')).toEqual([
      {
        book_id: 'b1',
        total_seconds: 125,
        total_pages: 5,
        sessions: 1,
        last_started_at: session.started_at,
      },
    ]);
    expect(
      await ipc.call('sessions_summary', {
        fromDay: '2026-12-31',
        toDay: '2026-01-01',
        utcOffsetMinutes: 0,
      }),
    ).toEqual([]);
  });

  it('geçersiz kimlik, sayı, locator ve gün Rust kodlarıyla reddedilir', async () => {
    const ipc = createMockIpc({ books: [v3Book('b1')] });
    const session = await ipc.call('session_start', { bookId: 'b1' });
    const beat = (durationSeconds: number, pagesRead: number, endLocatorJson: string | null) =>
      ipc.call('session_heartbeat', {
        sessionId: session.id,
        durationSeconds,
        pagesRead,
        endLocatorJson,
      });
    expect(await failureCode(beat(-1, 0, null))).toBe('invalid-argument');
    expect(await failureCode(beat(0, -1, null))).toBe('invalid-argument');
    expect(await failureCode(beat(7 * 24 * 3600 + 1, 0, null))).toBe('invalid-argument');
    expect(await failureCode(beat(1, 1, '{"v":1,"type":"pdf","page":0}'))).toBe('invalid-locator');
    expect(await failureCode(ipc.call('session_start', { bookId: 'ghost' }))).toBe('not-found');
    expect(await failureCode(ipc.call('session_start', { bookId: 'BAD ID' }))).toBe(
      'invalid-argument',
    );
    expect(
      await failureCode(
        ipc.call('sessions_summary', {
          fromDay: '2026-1-1',
          toDay: '2026-12-31',
          utcOffsetMinutes: 0,
        }),
      ),
    ).toBe('invalid-argument');
    // A new session closes the previous one.
    await ipc.call('session_start', { bookId: 'b1' });
    expect(await failureCode(beat(5, 0, null))).toBe('not-found');
  });
});

describe('ayarlar ve kitap tercihleri (P3.6, P3.7)', () => {
  it('setting_get/set/delete/list: JSON zorunlu, anahtar ve boyut sınırlı', async () => {
    const ipc = createMockIpc();
    expect(await ipc.call('setting_get', { key: 'ui.language' })).toBeNull();
    const saved = await ipc.call('setting_set', { key: 'ui.language', valueJson: '"tr"' });
    expect(saved.value_json).toBe('"tr"');
    await ipc.call('setting_set', { key: 'reader.zoom', valueJson: '1.25' });
    await ipc.call('setting_set', { key: 'ui.language', valueJson: '"en"' });
    expect((await ipc.call('setting_list')).map((row) => row.key)).toEqual([
      'reader.zoom',
      'ui.language',
    ]);
    expect((await ipc.call('setting_get', { key: 'ui.language' }))?.value_json).toBe('"en"');

    for (const key of ['', 'has space', 'slash/key', 'türkçe', 'k'.repeat(129)]) {
      expect(await failureCode(ipc.call('setting_set', { key, valueJson: '1' }))).toBe(
        'invalid-argument',
      );
    }
    expect(await failureCode(ipc.call('setting_set', { key: 'k', valueJson: '{not json' }))).toBe(
      'invalid-argument',
    );
    expect(
      await failureCode(ipc.call('setting_set', { key: 'k', valueJson: `"${'x'.repeat(65536)}"` })),
    ).toBe('invalid-argument');

    await ipc.call('setting_delete', { key: 'reader.zoom' });
    expect(await failureCode(ipc.call('setting_delete', { key: 'reader.zoom' }))).toBe('not-found');
    expect(await ipc.call('setting_list')).toHaveLength(1);
  });

  it('book_prefs_set kısmi yazar; clear alanı temizler; geçersiz girdi hiçbir şey yazmaz', async () => {
    const ipc = createMockIpc({ books: [v3Book('b1')] });
    const empty: BookPreferencesInput = {
      reading_theme_id: null,
      font_scale: null,
      line_height: null,
      margins_json: null,
      reading_mode: null,
      view_mode: null,
      zoom: null,
      fit: null,
      clear: [],
    };
    expect(await ipc.call('book_prefs_get', { bookId: 'b1' })).toBeNull();

    const first = await ipc.call('book_prefs_set', {
      bookId: 'b1',
      input: {
        ...empty,
        view_mode: 'continuous',
        zoom: 1.5,
        fit: 'width',
        reading_theme_id: 'smithy-day',
      },
    });
    expect(first).toMatchObject({ view_mode: 'continuous', zoom: 1.5, fit: 'width' });

    const second = await ipc.call('book_prefs_set', {
      bookId: 'b1',
      input: { ...empty, zoom: 2, clear: ['fit'] },
    });
    expect(second).toMatchObject({
      view_mode: 'continuous',
      zoom: 2,
      fit: null,
      reading_theme_id: 'smithy-day',
    });
    expect(await ipc.call('book_prefs_get', { bookId: 'b1' })).toEqual(second);

    const bad = (input: Partial<BookPreferencesInput>) =>
      failureCode(ipc.call('book_prefs_set', { bookId: 'b1', input: { ...empty, ...input } }));
    expect(await bad({ zoom: 1, clear: ['zoom'] })).toBe('invalid-argument');
    expect(await bad({ clear: ['book_id'] })).toBe('invalid-argument');
    expect(await bad({ zoom: 0 })).toBe('invalid-argument');
    expect(await bad({ zoom: 1e300 })).toBe('invalid-argument');
    expect(await bad({ view_mode: 'Two Pages' })).toBe('invalid-argument');
    expect(await bad({ reading_theme_id: '../x' })).toBe('invalid-argument');
    expect(await bad({ margins_json: '{' })).toBe('invalid-argument');
    expect(await failureCode(ipc.call('book_prefs_set', { bookId: 'ghost', input: empty }))).toBe(
      'not-found',
    );
    expect(await ipc.call('book_prefs_get', { bookId: 'b1' })).toEqual(second);
  });
});

describe('not/vurgu arama (P3.1)', () => {
  it('search_annotations Rust fold() gibi İ/ı katlar, önek arar ve sınırlar', async () => {
    const ipc = createMockIpc({ books: [v3Book('b1')] });
    const locator = '{"v":1,"type":"pdf","page":3}';
    for (const quote of ["İstanbul'da bir ışık", 'ISPARTA gülleri', 'alakasız']) {
      await ipc.call('annotation_create', {
        input: {
          book_id: 'b1',
          kind: 'highlight',
          color: 'yellow',
          quote,
          note: null,
          locator_json: locator,
          anchored_hash: 'q:b1',
        },
      });
    }
    for (const query of ['istanbul', 'İSTANBUL', 'ISTANBUL', '  İstan ']) {
      const hits = await ipc.call('search_annotations', { query });
      expect(hits, query).toHaveLength(1);
      expect(hits[0]?.quote).toBe("İstanbul'da bir ışık");
    }
    expect(await ipc.call('search_annotations', { query: 'ışı' })).toHaveLength(1);
    expect(await ipc.call('search_annotations', { query: 'isparta gül' })).toHaveLength(1);
    expect(await ipc.call('search_annotations', { query: 'isparta istanbul' })).toHaveLength(0);
    expect(await ipc.call('search_annotations', { query: '   ' })).toEqual([]);
    expect(await ipc.call('search_annotations', { query: '"' })).toEqual([]);
    expect(await failureCode(ipc.call('search_annotations', { query: 'a'.repeat(513) }))).toBe(
      'invalid-argument',
    );
  });
});
