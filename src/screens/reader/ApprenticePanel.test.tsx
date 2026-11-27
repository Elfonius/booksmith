// @vitest-environment jsdom
// Apprentice chat panel: consent, context editing, cancel, error
// classes, source chips and raw HTML never being written to the DOM.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import {
  type CallMap,
  type Citation,
  type CompletionRequest,
  type CompletionResult,
  type Ipc,
  type MemoryChunk,
  type ProviderEntry,
} from '../../ipc';
import { errorKeyOf } from '../../ipc/errorKey';
import { ApprenticePanel, type ApprenticePanelProps } from './ApprenticePanel';

/** Style file source (no `@types/node`: built-in modules via `process.getBuiltinModule`, see Sidebar.test.tsx). */
function readStyle(name: string): string {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const fs = proc?.getBuiltinModule?.('node:fs') as
    { readFileSync(path: string, encoding: 'utf8'): string } | undefined;
  const url = proc?.getBuiltinModule?.('node:url') as
    { fileURLToPath(url: string): string } | undefined;
  const path = proc?.getBuiltinModule?.('node:path') as
    { dirname(path: string): string; join(...parts: string[]): string } | undefined;
  if (fs === undefined || url === undefined || path === undefined) {
    throw new Error('Node yerleşik modülleri okunamadı (Node >= 22.3 gerekir)');
  }
  return fs.readFileSync(
    path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..', 'styles', name),
    'utf8',
  );
}

afterEach(() => {
  cleanup();
});

const PROVIDER: ProviderEntry = {
  profile: {
    id: 'local',
    label: 'Local test',
    family: 'openai_compatible',
    base_url: 'http://127.0.0.1:11434/v1',
    model: 'sample',
    timeout_secs: 30,
  },
  key: { present: false, masked: null },
  network_class: 'local',
  key_reset: false,
};

interface RecordedCall {
  name: keyof CallMap;
  args: unknown;
}

type Handler = (name: keyof CallMap, args: unknown) => Promise<unknown>;

function makeIpc(handler: Handler): { ipc: Ipc; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const ipc = {
    async call(name: keyof CallMap, ...args: unknown[]): Promise<unknown> {
      const value = args[0];
      calls.push({ name, args: value });
      return handler(name, value);
    },
    async on() {
      return () => undefined;
    },
    async pickBookFile() {
      return null;
    },
    async pickOpenFile() {
      return null;
    },
    async pickSaveFile() {
      return null;
    },
  } as unknown as Ipc;
  return { ipc, calls };
}

/** Shortcut for the book text source (`source: 'book_text'`). */
function bookCitation(
  marker: number,
  quote: string | null,
  over: Partial<Citation> = {},
): Citation {
  return {
    marker,
    book_id: 'b1',
    ord: 4,
    locator: 'p. 5',
    quote,
    source: 'book_text',
    label: null,
    ref_id: null,
    ...over,
  };
}

function answer(over: Partial<CompletionResult> = {}): CompletionResult {
  const text = over.text ?? 'The forge is quiet [1].';
  return {
    text,
    segments: text === '' ? [] : [{ kind: 'text', text, verified: true }],
    citations: [bookCitation(1, 'quiet forge')],
    unverified_sentences: 0,
    not_found: false,
    not_found_reason: null,
    model: 'sample',
    usage: null,
    ...over,
  };
}

function defaultIpc(): Ipc {
  return makeIpc(async (name) => {
    if (name === 'ai_complete') return answer();
    if (name === 'ai_cancel') return null;
    throw new Error(`unexpected ${name}`);
  }).ipc;
}

function renderPanel(over: Partial<ApprenticePanelProps> = {}): ReturnType<typeof render> {
  const props: ApprenticePanelProps = {
    ipc: defaultIpc(),
    bookId: 'b1',
    bookTitle: 'The Forge',
    provider: PROVIDER,
    kind: 'pdf',
    page: 5,
    selectionText: 'quiet forge',
    readPageText: async () => 'The forge is quiet.',
    onBeforeSend: async () => undefined,
    onGoToPage: vi.fn(),
    onOpenSettings: vi.fn(),
    ...over,
  };
  return render(<ApprenticePanel {...props} />);
}

async function ask(question: string): Promise<HTMLTextAreaElement> {
  await screen.findAllByText(t('cirak.context.details'));
  const input = screen.getByLabelText(t('cirak.input.label')) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: question } });
  fireEvent.keyDown(input, { key: 'Enter' });
  return input;
}

/** Answer body: since `[1]` is turned into a superscript, textContent becomes "quiet 1.". */
function answerText(): HTMLElement {
  const node = document.querySelector<HTMLElement>(
    '.bs-rd-cirak-msg[data-role="apprentice"] .bs-rd-cirak-text',
  );
  if (node === null) throw new Error('The answer body is missing.');
  return node;
}

async function expectAnswer(text = 'The forge is quiet 1.'): Promise<void> {
  await waitFor(() => expect(answerText().textContent).toBe(text));
}

describe('Çırak sohbeti', () => {
  it('bağlamı görünür önizler, önce ilerlemeyi boşaltır, sonra gönderir', async () => {
    const events: string[] = [];
    const captured: { request: CompletionRequest | null } = { request: null };
    const { ipc } = makeIpc(async (name, args) => {
      if (name === 'ai_complete') {
        events.push('complete');
        captured.request = (args as { request: CompletionRequest }).request;
        return answer();
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    const onBeforeSend = vi.fn(async () => {
      events.push('flush');
    });
    renderPanel({ ipc, onBeforeSend });

    await ask('What is quiet?');
    await expectAnswer();

    const line = document.querySelector('[data-bs-cirak-context]');
    expect(line?.textContent).toContain('p. 4–5');
    expect(line?.textContent).toContain(t('cirak.context.parts.both'));
    expect(line?.textContent).toContain('Local test');
    expect(line?.textContent).toContain(t('settings.cirak.net.local'));
    expect(onBeforeSend).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['flush', 'complete']);
    expect(screen.getByText('What is quiet?')).toBeTruthy();
    expect(captured.request).not.toBeNull();
    const sent = captured.request as CompletionRequest;
    expect(sent.provider_id).toBe('local');
    expect(sent.request_id).toMatch(/^[A-Za-z0-9_-]+$/);
    // We are on page 5 and the furthest read is ord=4: selection + neighbor page 4 + page 5 (page 6 is NEVER included).
    expect(sent.context).toHaveLength(3);
    expect(sent.context.map((chunk) => [chunk.ord, chunk.locator, chunk.text])).toEqual([
      [4, 'p. 5', 'quiet forge'],
      [3, 'p. 4', 'The forge is quiet.'],
      [4, 'p. 5', 'The forge is quiet.'],
    ]);
    for (const chunk of sent.context) {
      expect(chunk.book_id).toBe('b1');
      expect(chunk.ord).toBeLessThanOrEqual(4);
    }
  });

  it('konuşma kimliği aynı sohbette sabit, yeni sohbette yeni UUIDv4 olur', async () => {
    const conversations: string[] = [];
    const { ipc } = makeIpc(async (name, args) => {
      if (name === 'ai_complete') {
        conversations.push((args as { request: CompletionRequest }).request.conversation_id);
        return answer();
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc });

    await ask('First?');
    await expectAnswer();
    await ask('Second?');
    await waitFor(() => expect(conversations).toHaveLength(2));
    expect(conversations[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(conversations[1]).toBe(conversations[0]);

    fireEvent.click(screen.getByRole('button', { name: t('cirak.newChat') }));
    await ask('Third?');
    await waitFor(() => expect(conversations).toHaveLength(3));
    expect(conversations[2]).not.toBe(conversations[0]);
    expect(conversations[2]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('bağlam metni düzenlenebilir ve parça çıkarılabilir; gönderilen onaylanandır', async () => {
    const captured: { request: CompletionRequest | null } = { request: null };
    const { ipc } = makeIpc(async (name, args) => {
      if (name === 'ai_complete') {
        captured.request = (args as { request: CompletionRequest }).request;
        return answer();
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({
      ipc,
      page: 1,
      selectionText: 'Selected words',
      readPageText: async () => 'Original page',
    });
    await screen.findAllByText(t('cirak.context.details'));

    fireEvent.click(screen.getByText(t('cirak.context.details')));
    const pageEditor = await screen.findByLabelText(
      t('cirak.context.editorLabel', { part: t('cirak.context.pageNote') }),
    );
    fireEvent.change(pageEditor, { target: { value: 'Edited page' } });
    fireEvent.click(
      screen.getByRole('button', {
        name: t('cirak.context.remove', { part: t('cirak.context.selectionNote') }),
      }),
    );

    const line = document.querySelector('[data-bs-cirak-context]');
    await waitFor(() => {
      expect(line?.textContent).toContain(t('cirak.context.parts.page'));
      expect(line?.textContent).toContain('~11 characters');
    });

    const input = screen.getByLabelText(t('cirak.input.label')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'What now?' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await expectAnswer();

    expect(captured.request).not.toBeNull();
    const sent = captured.request as CompletionRequest;
    expect(sent.context).toHaveLength(1);
    expect(sent.context[0]?.text).toBe('Edited page');
    expect(sent.context[0]?.ord).toBe(0);
    expect(sent.context[0]?.locator).toBe('p. 1');
  });

  it('Shift+Enter göndermez; Durdur iptal eder ve iskelet satırı yerini duruma bırakır', async () => {
    const gate: { resolve: ((value: CompletionResult) => void) | null } = { resolve: null };
    const { ipc, calls } = makeIpc(async (name) => {
      if (name === 'ai_complete') {
        return new Promise<CompletionResult>((resolve) => {
          gate.resolve = resolve;
        });
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc });
    await screen.findAllByText(t('cirak.context.details'));
    const input = screen.getByLabelText(t('cirak.input.label')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'What is quiet?' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(calls.some((call) => call.name === 'ai_complete')).toBe(false);
    expect(document.querySelector('.bs-rd-cirak-text')).toBeNull();

    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText(t('cirak.thinking'));
    fireEvent.click(screen.getByRole('button', { name: t('cirak.stop') }));

    const cancel = calls.find((call) => call.name === 'ai_cancel');
    expect(cancel?.args).toMatchObject({ requestId: expect.any(String) });
    expect(screen.getByText(t('cirak.cancelled'))).toBeTruthy();
    expect(calls.filter((call) => call.name === 'ai_complete')).toHaveLength(1);

    gate.resolve?.(answer());
    await waitFor(() => {
      expect(
        document.querySelector('.bs-rd-cirak-msg[data-role="apprentice"] .bs-rd-cirak-text'),
      ).toBeNull();
    });
  });

  it('Yeni sohbet ve Durdur plaka biçimli (Demirhane’de çerçevesiz düz metin görünüyordu)', async () => {
    const gate: { resolve: ((value: CompletionResult) => void) | null } = { resolve: null };
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') {
        return new Promise<CompletionResult>((resolve) => {
          gate.resolve = resolve;
        });
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc });
    const fresh = screen.getByRole('button', { name: t('cirak.newChat') });
    expect(fresh.classList.contains('bs-btn-plate')).toBe(true);
    await ask('What is quiet?');
    const stop = await screen.findByRole('button', { name: t('cirak.stop') });
    expect(stop.classList.contains('bs-btn-plate')).toBe(true);
    gate.resolve?.(answer());
  });

  it('bekleme iskeleti sabit genişlikli gruptadır: baloncuk daraldığında yüzde çubuklar 0’a çökmez', () => {
    const css = readStyle('cirak.css');
    const start = css.indexOf('.bs-rd-cirak-skelgroup {');
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = css.slice(start, css.indexOf('}', start));
    // The bubble narrows to its content (align-items: flex-start): for percent-width bars
    // the group's own fixed (art-pixel multiple) width is needed.
    expect(rule).toMatch(/width:\s*calc\(var\(--bs-px\) \* \d+\)/);
    expect(rule).toContain('max-width: 100%');
  });

  it('gönderim özeti tek satırdır (kısalır, tam metin ipucunda) ve "Ayrıntılar" aynı satırdaki özette durur (denetim Q7)', async () => {
    renderPanel();
    await screen.findAllByText(t('cirak.context.details'));
    const summary = document.querySelector('.bs-rd-cirak-details > summary');
    const line = summary?.querySelector<HTMLElement>('[data-bs-cirak-context]');
    expect(line).not.toBeNull();
    expect(line?.getAttribute('title')).toBe(line?.textContent);
    expect(summary?.querySelector('.bs-rd-cirak-more')?.textContent).toBe(
      t('cirak.context.details'),
    );
    expect(t('cirak.context.details')).not.toBe(t('cirak.context.details.aria'));
    expect(t('cirak.context.details.aria')).toContain(t('cirak.context.details'));
    const css = readStyle('cirak.css');
    const start = css.indexOf('.bs-rd-cirak-ctx-line {');
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).toContain('white-space: normal');
    expect(rule).toContain('overflow-wrap: anywhere');
  });

  it('atıf üst simgesi önceki sözcükle bölünmez: cite-wrap sarmalayıcısı nowrap taşır', async () => {
    renderPanel();
    await ask('Where is it quiet?');
    await expectAnswer();
    const wrap = document.querySelector('.bs-rd-cirak-cite-wrap');
    expect(wrap).not.toBeNull();
    expect(wrap?.querySelector('.bs-rd-cirak-sup')).not.toBeNull();
    const css = readStyle('cirak.css');
    const start = css.indexOf('.bs-rd-cirak-cite-wrap {');
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).toContain('white-space: nowrap');
  });

  it('Demirhane etiket ikonları 16x16 pixel sprite olur, Sade çizgi SVG kalır (denetim A7)', () => {
    renderPanel();
    const tiles = Array.from(document.querySelectorAll<HTMLElement>('.bs-rd-cirak-author-tile'));
    for (const tile of tiles) expect(['you', 'apprentice']).toContain(tile.dataset.px);
    const css = readStyle('cirak.css');
    expect(css).toContain('var(--bs-art-icon-you)');
    expect(css).toContain('var(--bs-art-icon-apprentice)');
  });

  it('üst simge düğmesi sıfır yüksekliğe çökmez: satır yüksekliği 0 olan sup içinde kendi satır yüksekliğini taşır', () => {
    // Real exe measurement: when sup inherits `line-height: 0` and the button `font: inherit`,
    // the button box became 9.9×0 px; Playwright said "not visible", the real click area was zero.
    const css = readStyle('cirak.css');
    const sup = css.slice(
      css.indexOf('.bs-rd-cirak-sup {'),
      css.indexOf('}', css.indexOf('.bs-rd-cirak-sup {')),
    );
    expect(sup).toMatch(/\/\s*0\s/);
    const start = css.indexOf('.bs-rd-cirak-mark {');
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = css.slice(start, css.indexOf('}', start));
    const lineHeight = /line-height:\s*([^;]+);/.exec(rule)?.[1]?.trim() ?? '';
    expect(lineHeight).not.toBe('');
    expect(lineHeight).not.toMatch(/^0(\.0+)?$/);
    expect(lineHeight).not.toBe('inherit');
    // The button does not disturb line spacing with its growing box: vertical negative margin.
    expect(rule).toMatch(/margin-block:\s*calc\(var\(--bs-px\) \* -\d+\)/);
    // `font: inherit` resets line height; `line-height` must come AFTER it.
    expect(rule.indexOf('line-height')).toBeGreaterThan(rule.indexOf('font: inherit'));
  });

  it('kaynak çipi kitabı ve konumu taşır, tıklayınca okuyucuyu o sayfaya götürür', async () => {
    const onGoToPage = vi.fn();
    renderPanel({ onGoToPage });
    await ask('Where is it quiet?');
    await expectAnswer();
    const chip = document.querySelector<HTMLElement>('.bs-rd-cirak-cite');
    if (chip === null) throw new Error('The citation chip is missing.');
    expect(chip.textContent).toContain('p. 5');
    expect(chip.textContent).toContain('quiet forge');
    fireEvent.click(chip);
    expect(onGoToPage).toHaveBeenCalledWith(5);
  });

  it('kaynaksız cevabı göstermez, sakin "bulamadım" durumuna döner', async () => {
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') return answer({ text: '', citations: [], not_found: true });
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc });
    await ask('Missing?');
    expect(await screen.findByText(t('cirak.notFound'))).toBeTruthy();
    expect(
      document.querySelector('.bs-rd-cirak-msg[data-role="apprentice"] .bs-rd-cirak-text'),
    ).toBeNull();
  });

  it('cevap metnini ham HTML olarak DOM’a yazmaz', async () => {
    const text = '<img src=x onerror="alert(1)">safe [1]';
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') return answer({ text });
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    const { container } = renderPanel({ ipc });
    await ask('Show it');
    await expectAnswer('<img src=x onerror="alert(1)">safe 1');
    expect(container.querySelector('.bs-rd-cirak-bubble img')).toBeNull();
    expect(answerText().querySelectorAll('img')).toHaveLength(0);
  });

  it('cevap metnindeki [n] işaretlerini üst simgeye çevirir ve kaynak çipine bağlar', async () => {
    const onGoToPage = vi.fn();
    renderPanel({ onGoToPage });
    await ask('Where is it quiet?');
    await expectAnswer();

    const body = answerText();
    const marker = body.querySelector<HTMLElement>('[data-bs-cite-marker="1"]');
    if (marker === null) throw new Error('The citation marker is missing.');
    expect(marker.closest('sup')).not.toBeNull();
    expect(marker.textContent).toBe('1');
    expect(body.textContent).not.toContain('[1]');

    const chip = document.querySelector<HTMLElement>('.bs-rd-cirak-cite');
    if (chip === null) throw new Error('The citation chip is missing.');
    expect(marker.getAttribute('aria-describedby')).toBe(chip.id);

    fireEvent.click(marker);
    expect(onGoToPage).toHaveBeenCalledWith(5);
  });

  it('aynı kitap+konum için yinelenen kaynak çiplerini tekilleştirir', async () => {
    const onGoToPage = vi.fn();
    const duplicate = answer({
      text: 'The forge is quiet [1]. It also supports the second point [2].',
      citations: [bookCitation(1, 'quiet forge'), bookCitation(2, null)],
    });
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') return duplicate;
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc, onGoToPage });
    await ask('Where is it quiet?');
    await expectAnswer('The forge is quiet 1. It also supports the second point 2.');

    const chips =
      answerText().closest('.bs-rd-cirak-bubble')?.querySelectorAll('.bs-rd-cirak-cite') ?? [];
    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toContain('quiet forge');

    const markers = answerText().querySelectorAll<HTMLElement>('[data-bs-cite-marker]');
    expect(markers).toHaveLength(2);
    fireEvent.click(markers[1] as HTMLElement);
    expect(onGoToPage).toHaveBeenCalledWith(5);
  });

  it('yeni sohbet geçmişi temizler', async () => {
    renderPanel();
    await ask('What is quiet?');
    await expectAnswer();
    fireEvent.click(screen.getByRole('button', { name: t('cirak.newChat') }));
    expect(screen.queryByText('What is quiet?')).toBeNull();
    expect(screen.getByText(t('cirak.empty'))).toBeTruthy();
  });

  it('EPUB bölümü 8000 karakteri aşınca parçalara bölünür ve Gönder kilitlenmez', async () => {
    const captured: { request: CompletionRequest | null } = { request: null };
    const { ipc } = makeIpc(async (name, args) => {
      if (name === 'ai_complete') {
        captured.request = (args as { request: CompletionRequest }).request;
        return answer();
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({
      ipc,
      kind: 'epub',
      page: 1,
      readPageText: async () => `${'a'.repeat(5_000)}\n\n${'b'.repeat(5_000)}`,
      selectionText: null,
    });
    await ask('Summarize this chapter');
    await expectAnswer();
    expect(captured.request).not.toBeNull();
    const sent = captured.request as CompletionRequest;
    expect(sent.context.length).toBe(2);
    for (const chunk of sent.context) {
      expect(chunk.text.length).toBeLessThanOrEqual(8_000);
      expect(chunk.locator).toBe('ch. 1');
    }
  });

  it('elle düzenlenen parça 8000 karakteri aşarsa göndermez ve sakin uyarır', async () => {
    const { ipc, calls } = makeIpc(async (name) => {
      if (name === 'ai_complete') return answer();
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({
      ipc,
      page: 1,
      readPageText: async () => 'Short page',
      selectionText: null,
    });
    await screen.findAllByText(t('cirak.context.details'));
    fireEvent.click(screen.getByText(t('cirak.context.details')));
    const pageEditor = await screen.findByLabelText(
      t('cirak.context.editorLabel', { part: t('cirak.context.pageNote') }),
    );
    fireEvent.change(pageEditor, { target: { value: 'x'.repeat(8_001) } });
    await screen.findByText(t('cirak.error.context'));
    const input = screen.getByLabelText(t('cirak.input.label')) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Anything?' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(calls.some((call) => call.name === 'ai_complete')).toBe(false);
  });

  it('not_found_reason=model aranan kapsamı ve "Okuduğum yere kadar ara" düğmesini sunar', async () => {
    const sentRequests: CompletionRequest[] = [];
    const { ipc } = makeIpc(async (name, args) => {
      if (name === 'ai_complete') {
        sentRequests.push((args as { request: CompletionRequest }).request);
        if (sentRequests.length === 1) {
          return answer({
            text: '',
            citations: [],
            not_found: true,
            not_found_reason: 'model',
          });
        }
        return answer({ text: 'Found on page 1 [1].' });
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    const pages: Record<number, string> = {
      1: 'First page mentions the brass lantern.',
      2: 'Second page is about rain.',
      3: 'Third page is about wind.',
      4: 'Fourth page is quiet.',
      5: 'Fifth page is silent.',
      6: 'SPOILER brass lantern on page 6.',
    };
    renderPanel({
      ipc,
      page: 5,
      furthestOrd: 4,
      selectionText: null,
      readPageText: async (p) => pages[p] ?? '',
    });
    await ask('Where is the brass lantern?');
    expect(await screen.findByText(t('cirak.notFound'))).toBeTruthy();
    expect(screen.getByText(t('cirak.notFound.searched', { range: 'p. 4–5' }))).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: t('cirak.notFound.searchAll') }));
    await expectAnswer('Found on page 1 1.');
    expect(sentRequests).toHaveLength(2);
    const second = sentRequests[1] as CompletionRequest;
    expect(second.context.some((chunk) => chunk.ord === 0)).toBe(true);
    expect(second.context.every((chunk) => chunk.ord <= 4)).toBe(true);
  });

  it('furthestOrd prop ile oturum içi izleme maksimumunu kullanır (spoiler sınırı genişlemez)', async () => {
    const sentRequests: CompletionRequest[] = [];
    const { ipc } = makeIpc(async (name, args) => {
      if (name === 'ai_complete') {
        sentRequests.push((args as { request: CompletionRequest }).request);
        return answer({ text: 'Found on page 1 [1].' });
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    const pages: Record<number, string> = {
      1: 'First page.',
      2: 'Second page.',
      3: 'Third page.',
      4: 'Fourth page about the lantern.',
      5: 'Fifth page about the lantern.',
      6: 'SPOILER on page 6.',
    };
    // The prop (2 → ord 2) is behind the page (5 → ord 4): the panel uses the furthest
    // page it tracked, but NEVER adds page 6 (ord 5) to the context.
    renderPanel({
      ipc,
      page: 5,
      furthestOrd: 2,
      selectionText: null,
      readPageText: async (p) => pages[p] ?? '',
    });
    await ask('Where is the lantern?');
    await expectAnswer('Found on page 1 1.');
    expect(sentRequests).toHaveLength(1);
    const sent = sentRequests[0] as CompletionRequest;
    expect(sent.context.some((chunk) => chunk.ord === 4)).toBe(true);
    expect(sent.context.every((chunk) => chunk.ord <= 4)).toBe(true);
    expect(sent.context.some((chunk) => chunk.ord === 5)).toBe(false);
  });

  it('furthestOrd prop oturum izlemesinden ileriyse prop sınırını kullanır', async () => {
    const sentRequests: CompletionRequest[] = [];
    const { ipc } = makeIpc(async (name, args) => {
      if (name === 'ai_complete') {
        sentRequests.push((args as { request: CompletionRequest }).request);
        return answer({ text: 'Found on page 1 [1].' });
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    const pages: Record<number, string> = {
      1: 'First page.',
      2: 'Second page.',
      3: 'Third page.',
      4: 'Fourth page.',
      5: 'SPOILER on page 5.',
    };
    // We are on page 2 (tracked ord 1); if the prop is 4 the context opens up to ord 4.
    renderPanel({
      ipc,
      page: 2,
      furthestOrd: 4,
      selectionText: null,
      readPageText: async (p) => pages[p] ?? '',
    });
    await ask('What is on page 3?');
    await expectAnswer('Found on page 1 1.');
    const sent = sentRequests[0] as CompletionRequest;
    expect(sent.context.some((chunk) => chunk.ord === 2)).toBe(true);
    expect(sent.context.every((chunk) => chunk.ord <= 4)).toBe(true);
  });

  it('model boş yanıt verirse nedene özel ileti ve "tekrar dene" sunar', async () => {
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') {
        return answer({ text: '', citations: [], not_found: true, not_found_reason: 'empty' });
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc, page: 1, selectionText: null });
    await ask('Second?');
    expect(await screen.findByText(t('cirak.notFound.empty'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('cirak.notFound.retry') })).toBeTruthy();
  });
});

describe('Çırak sohbet modu (ADR-069)', () => {
  const OTHER: MemoryChunk = {
    kind: 'other_book',
    book_id: 'b2',
    ord: 4,
    locator: '5',
    label: 'Othello',
    ref_id: 'ann-1',
    text: 'Jealousy poisons the mind.',
  };
  const NOTE: MemoryChunk = {
    kind: 'notebook',
    book_id: 'b1',
    ord: 0,
    locator: '1',
    label: 'The Forge',
    ref_id: 'mp_notebook01',
    text: 'I find the forge calming.',
  };

  function chatAnswer(): CompletionResult {
    return answer({
      text: 'x',
      segments: [
        { kind: 'text', text: 'The forge is quiet [1].', verified: true },
        { kind: 'text', text: 'It never rests.', verified: false },
        {
          kind: 'memory',
          text: 'In Othello you marked jealousy [2]. You find the forge calming [3].',
          verified: true,
        },
        { kind: 'comment', text: 'I think the silence is a kind of pride.', verified: true },
        { kind: 'background', text: 'Forges were central to village life.', verified: true },
        { kind: 'question', text: 'Do you read it as pride or peace?', verified: true },
      ],
      citations: [
        bookCitation(1, null),
        bookCitation(2, null, {
          book_id: 'b2',
          ord: 4,
          locator: '5',
          source: 'other_book',
          label: 'Othello',
          ref_id: 'ann-1',
        }),
        bookCitation(3, null, {
          ord: 0,
          locator: '1',
          source: 'notebook',
          label: 'The Forge',
          ref_id: 'mp_notebook01',
        }),
      ],
      unverified_sentences: 1,
    });
  }

  function chatIpc(sent: CompletionRequest[] = []): Ipc {
    return makeIpc(async (name, args) => {
      if (name === 'ai_complete') {
        sent.push((args as { request: CompletionRequest }).request);
        return chatAnswer();
      }
      if (name === 'ai_memory_context') {
        return {
          chunks: [OTHER, NOTE],
          notebook_lines: 1,
          highlights: 0,
          other_book_parts: 1,
        };
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    }).ipc;
  }

  it('bölümleri açık etiketlerle ayırır, doğrulanamayanı silmez ve işaretler', async () => {
    renderPanel({ ipc: chatIpc() });
    await ask('Why is it quiet, do you think?');
    await waitFor(() => expect(document.querySelectorAll('.bs-rd-cirak-seg')).toHaveLength(5));
    const kinds = [...document.querySelectorAll('.bs-rd-cirak-seg')].map((node) =>
      node.getAttribute('data-kind'),
    );
    expect(kinds).toEqual(['text', 'memory', 'comment', 'background', 'question']);
    for (const key of [
      'cirak.kind.text',
      'cirak.kind.memory',
      'cirak.kind.comment',
      'cirak.kind.background',
      'cirak.kind.question',
    ] as const) {
      expect(screen.getByRole('group', { name: t(key) })).toBeTruthy();
    }
    // Two consecutive chunks of the same type are under a single label; the one that cannot be verified stays visible.
    const unverified = document.querySelectorAll('.bs-rd-cirak-unv');
    expect(unverified).toHaveLength(1);
    expect(unverified[0]?.textContent).toBe(t('cirak.unverified'));
    expect(screen.getByText(/It never rests\./)).toBeTruthy();
  });

  it('hafıza çipleri kitap adıyla görünür ve tıklayınca o kitaba ya da Defter sayfasına gider', async () => {
    const onOpenSource = vi.fn();
    const onGoToPage = vi.fn();
    renderPanel({ ipc: chatIpc(), onOpenSource, onGoToPage });
    await ask('Why?');
    await screen.findAllByRole('button', {
      name: t('cirak.cite.go.book', {
        title: 'Othello',
        locator: t('cirak.locator', { page: '5' }),
      }),
    });
    const other = document.querySelector<HTMLElement>(
      '.bs-rd-cirak-cite[data-source="other_book"]',
    );
    if (other === null) throw new Error('The memory chip is missing.');
    expect(other.textContent).toContain('Othello');
    fireEvent.click(other);
    expect(onOpenSource).toHaveBeenLastCalledWith({ view: 'reader', bookId: 'b2', page: 5 });

    const note = document.querySelector<HTMLElement>('.bs-rd-cirak-cite[data-source="notebook"]');
    if (note === null) throw new Error('The notebook chip is missing.');
    fireEvent.click(note);
    expect(onOpenSource).toHaveBeenLastCalledWith({
      view: 'notebook',
      bookId: 'b1',
      page: null,
    });
    expect(onGoToPage).not.toHaveBeenCalled();
  });

  it('bölümler varken NOT_FOUND notu çıkar ama sohbet kalır (duvar yok)', async () => {
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') {
        return answer({
          text: 'x',
          segments: [
            {
              kind: 'comment',
              text: 'I suspect pride, though the text is silent.',
              verified: true,
            },
            { kind: 'question', text: 'What do you think?', verified: true },
          ],
          citations: [],
          not_found: true,
          not_found_reason: 'model',
        });
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc });
    await ask('Why does he wait?');
    expect(await screen.findByText(t('cirak.notFound.inline'))).toBeTruthy();
    expect(screen.getByText('I suspect pride, though the text is silent.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('cirak.notFound.searchAll') })).toBeNull();
  });

  it('hafızayı yerelde seçtirir, sayaçları gösterir, onaylananı gönderir ve parça çıkarılabilir', async () => {
    const sent: CompletionRequest[] = [];
    const ipc = chatIpc(sent);
    renderPanel({ ipc });
    const line = await waitFor(() => {
      const node = document.querySelector('[data-bs-cirak-memory] .bs-rd-cirak-ctx');
      expect(node?.textContent).toContain(t('cirak.memory.notebook', { count: 1 }));
      return node as Element;
    });
    expect(line.textContent).toContain(t('cirak.memory.fromBooks', { count: 1 }));

    // Details: the full text is visible; remove the Othello chunk.
    const removeOther = screen.getByRole('button', {
      name: t('cirak.context.remove', {
        part: t('cirak.memory.part.book', {
          title: 'Othello',
          locator: t('cirak.locator', { page: '5' }),
        }),
      }),
    });
    fireEvent.click(removeOther);
    await ask('Why?');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.memory.map((chunk) => chunk.kind)).toEqual(['notebook']);
    expect(sent[0]?.memory[0]?.text).toBe('I find the forge calming.');
  });

  it('hafıza kapatılınca hiçbir hafıza parçası gönderilmez', async () => {
    const sent: CompletionRequest[] = [];
    renderPanel({ ipc: chatIpc(sent) });
    await waitFor(() =>
      expect(
        document.querySelector('[data-bs-cirak-memory] .bs-rd-cirak-ctx')?.textContent,
      ).toContain(t('cirak.memory.fromBooks', { count: 1 })),
    );
    fireEvent.click(screen.getByRole('button', { name: t('cirak.memory.toggle') }));
    expect(screen.getByText(t('cirak.memory.off'))).toBeTruthy();
    await ask('Why?');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.memory).toEqual([]);
  });

  it('sonraki soruda önceki cevap etiketli biçimde geçmişe girer (numara Rust tarafında atılır)', async () => {
    const sent: CompletionRequest[] = [];
    renderPanel({ ipc: chatIpc(sent) });
    await ask('First?');
    await waitFor(() => expect(sent).toHaveLength(1));
    await screen.findByText(t('cirak.unverified'));
    await ask('And then?');
    await waitFor(() => expect(sent).toHaveLength(2));
    const history = sent[1]?.messages ?? [];
    expect(history.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    const previous = history[1]?.content ?? '';
    const wrap = (tag: string, body: string): string => `<${tag}>${body}</${tag}>`;
    expect(previous).toContain(wrap('view', 'I think the silence is a kind of pride.'));
    expect(previous).toContain(wrap('ask', 'Do you read it as pride or peace?'));
  });
});

const SETTINGS_CODES = new Set([
  'ai-disabled',
  'ai-no-provider',
  'ai-no-key',
  'ai-auth',
  'ai-bad-request',
  'ai-policy-blocked',
]);

describe('Çırak hata sınıfları', () => {
  it.each([
    'ai-network',
    'ai-auth',
    'ai-rate-limit',
    'ai-timeout',
    'ai-quota',
    'ai-disabled',
    'ai-no-provider',
    'ai-no-key',
    'ai-server',
    'invalid-argument',
  ])('%s sakin metin gösterir, ham gövdeyi sızdırmaz', async (code) => {
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') throw { code, message: 'RAW-BODY sk-secret' };
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    const onOpenSettings = vi.fn();
    renderPanel({ ipc, onOpenSettings });
    await ask('Question?');

    const expected = code === 'invalid-argument' ? t('cirak.error.context') : t(errorKeyOf(code));
    expect(await screen.findByText(expected)).toBeTruthy();
    expect(screen.queryByText(/RAW-BODY/)).toBeNull();
    expect(screen.queryByText(/sk-secret/)).toBeNull();

    const settings = screen.queryByRole('button', { name: t('cirak.settings') });
    if (SETTINGS_CODES.has(code)) {
      expect(settings).toBeTruthy();
      fireEvent.click(settings as HTMLElement);
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    } else {
      expect(settings).toBeNull();
    }
  });

  it('ai-spoiler-bound için yol gösterici metin kullanır', async () => {
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') {
        throw { code: 'ai-spoiler-bound', message: 'raw spoiler body' };
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc });
    await ask('What is ahead?');
    expect(await screen.findByText(t('cirak.error.spoiler'))).toBeTruthy();
    expect(screen.queryByText(/raw spoiler body/)).toBeNull();
    expect(screen.queryByRole('button', { name: t('cirak.settings') })).toBeNull();
  });
});

describe('Çırak maskotu (ADR-052)', () => {
  function poses(): string[] {
    return Array.from(document.querySelectorAll<HTMLElement>('.bs-mascot')).map(
      (node) => node.dataset.pose ?? '',
    );
  }

  it('boş durumda idle maskot selamla birlikte durur; dekoratiftir', () => {
    renderPanel();
    expect(poses()).toEqual(['idle']);
    const mascot = document.querySelector<HTMLElement>('.bs-mascot');
    expect(mascot?.getAttribute('aria-hidden')).toBe('true');
    expect(mascot?.querySelector('img')?.getAttribute('alt')).toBe('');
    expect(screen.getByText(t('cirak.empty'))).toBeTruthy();
  });

  it('istek beklerken thinking, yanıt gelince speaking, sonra idle; spinner yok', async () => {
    const gate: { resolve: ((value: CompletionResult) => void) | null } = { resolve: null };
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') {
        return new Promise<CompletionResult>((resolve) => {
          gate.resolve = resolve;
        });
      }
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc });
    await ask('What is quiet?');
    await screen.findByText(t('cirak.thinking'));
    expect(poses()).toEqual(['thinking']);
    expect(document.querySelector('[class*="spinner"]')).toBeNull();

    gate.resolve?.(answer());
    await expectAnswer();
    expect(poses()).toEqual(['speaking']);
    await waitFor(() => expect(poses()).toEqual(['idle']), { timeout: 7000 });
  }, 12_000);

  it('hata durumunda nazik idle kalır', async () => {
    const { ipc } = makeIpc(async (name) => {
      if (name === 'ai_complete') throw { code: 'ai-network', message: 'x' };
      if (name === 'ai_cancel') return null;
      throw new Error(`unexpected ${name}`);
    });
    renderPanel({ ipc });
    await ask('Question?');
    expect(await screen.findByText(t(errorKeyOf('ai-network')))).toBeTruthy();
    expect(poses()).toEqual(['idle']);
  });
});
