// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import type { AnnotationSummary } from '../../ipc';
import { RegionLayer, RegionPageOverlay } from './RegionLayer';
import { useRegionNotes } from './useRegionNotes';

afterEach(cleanup);

const COMIC_LOCATOR = '{"v":1,"type":"comic","page":2,"region":{"x":0.1,"y":0.2,"w":0.4,"h":0.3}}';

function annotation(overrides: Partial<AnnotationSummary> = {}): AnnotationSummary {
  return {
    id: 'r1',
    book_id: 'b1',
    kind: 'region',
    color: 'green',
    quote: null,
    note: 'Panel notu',
    locator_json: COMIC_LOCATOR,
    anchored_hash: 'q1',
    created_at: '2026-11-17T10:00:00Z',
    ...overrides,
  };
}

function setup(
  rows: AnnotationSummary[] = [],
  kind: 'comic' | 'pdf' = 'comic',
  crop: { l: number; t: number; r: number; b: number } | null = null,
) {
  const call = vi.fn((command: string, args?: unknown) => {
    if (command === 'annotation_create') {
      const input = (args as { input: Record<string, unknown> }).input;
      return Promise.resolve({ ...annotation(), id: 'new', ...input });
    }
    return Promise.resolve(null);
  });
  const reload = vi.fn(() => Promise.resolve());
  const toast = vi.fn();
  function Harness(): React.ReactNode {
    const api = useRegionNotes({
      ipc: { call } as never,
      bookId: 'b1',
      bookHash: 'q1',
      kind,
      annotations: rows,
      currentPage: 2,
      geometryOf: () => ({ pageSize: { w: 900, h: 1350 } }),
      reload,
      toast,
      crop,
    });
    return (
      <div>
        <button type="button" onClick={api.toggle}>
          toggle
        </button>
        <div data-testid="page" style={{ position: 'relative' }}>
          <RegionPageOverlay api={api} page={2} />
        </div>
        <RegionLayer api={api} hosts={[]} continuous />
      </div>
    );
  }
  render(<Harness />);
  return { call, reload, toast };
}

describe('region notes: keyboard path (WCAG 2.1.1)', () => {
  it('R tool places a 25 percent frame; arrows move, Shift+arrows resize, Enter opens the editor, save writes a region note', async () => {
    const { call, reload } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    const frame = await screen.findByRole('group', { name: t('region.frame.label', { page: 2 }) });
    expect(frame.style.left).toBe('37.5%');
    expect(frame.style.width).toBe('25%');

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(frame.style.left).toBe('39.5%'));
    expect(frame.style.height).toBe('27%');
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        t('region.kbd.pos', { x: 40, y: 38, w: 25, h: 27 }),
      ),
    );

    fireEvent.keyDown(window, { key: 'Enter' });
    const editor = await screen.findByRole('dialog', { name: t('region.editor.label') });
    // A mark without a note is also valid: Save is enabled.
    const save = within(editor).getByRole('button', { name: t('reader.note.save') });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: 'Kapak notu' } });
    fireEvent.click(save);

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    const created = call.mock.calls.find(([command]) => command === 'annotation_create');
    const input = (created?.[1] as { input: Record<string, unknown> }).input;
    expect(input.kind).toBe('region');
    expect(input.quote).toBeNull();
    expect(input.note).toBe('Kapak notu');
    expect(input.anchored_hash).toBe('q1');
    const locator = JSON.parse(input.locator_json as string) as Record<string, unknown>;
    expect(locator.type).toBe('comic');
    expect(locator.page).toBe(2);
    expect(locator.region).toEqual({ x: 0.395, y: 0.375, w: 0.25, h: 0.27 });
    expect(locator.page_size).toEqual({ w: 1200, h: 1800 });
  });

  it('with PDF edge crop on, R opens the frame in the middle of the visible window (ADR-061)', async () => {
    setup([], 'pdf', { l: 0.2, t: 0.1, r: 0, b: 0.3 });
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    const frame = await screen.findByRole('group', { name: t('region.frame.label', { page: 2 }) });
    // Window x 0.2..1, y 0.1..0.7: frame 25% -> left 47.5%, top 27.5%.
    expect(frame.style.left).toBe('47.5%');
    expect(frame.style.top).toBe('27.5%');
    expect(frame.style.width).toBe('25%');
  });

  it('Escape cancels the frame and writes nothing', async () => {
    const { call } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    await screen.findByRole('group', { name: t('region.frame.label', { page: 2 }) });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: t('region.frame.label', { page: 2 }) }),
      ).toBeNull(),
    );
    expect(call).not.toHaveBeenCalled();
  });

  it('arrow keys are consumed while the frame is open (no page turning)', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    await screen.findByRole('group', { name: t('region.frame.label', { page: 2 }) });
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    document.removeEventListener('keydown', seen);
    expect(seen).not.toHaveBeenCalled();
  });
});

describe('region notes: pointer drawing', () => {
  it('a drag on the active surface becomes a normalized region and opens the editor', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    const surface = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-bs-region-capture]');
      if (node === null) throw new Error('no surface');
      return node;
    });
    surface.getBoundingClientRect = () =>
      ({ left: 100, top: 100, width: 200, height: 400, right: 300, bottom: 500 }) as DOMRect;
    fireEvent.pointerDown(surface, { button: 0, clientX: 120, clientY: 140, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 220, clientY: 300, pointerId: 1 });
    expect(document.querySelector('[data-bs-region-draft]')).not.toBeNull();
    fireEvent.pointerUp(surface, { clientX: 220, clientY: 300, pointerId: 1 });
    await screen.findByRole('dialog', { name: t('region.editor.label') });
    expect(screen.getByText(t('region.editor.title', { page: 2 }))).toBeTruthy();
  });

  it('a click without a real drag does not create a region', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    const surface = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-bs-region-capture]');
      if (node === null) throw new Error('no surface');
      return node;
    });
    surface.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 400, right: 200, bottom: 400 }) as DOMRect;
    fireEvent.pointerDown(surface, { button: 0, clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerUp(surface, { clientX: 51, clientY: 51, pointerId: 1 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('tool off: the layer holds no pointer surface, so text selection keeps working', () => {
    setup([annotation()]);
    expect(document.querySelector('[data-bs-region-capture]')).toBeNull();
  });
});

describe('region notes: existing regions', () => {
  it('draws the rect bound to the page box in percent, with a name, a note marker and a focus target', () => {
    setup([annotation()]);
    const region = document.querySelector<HTMLElement>('[data-bs-region-id="r1"]');
    expect(region).not.toBeNull();
    expect(region?.style.left).toBe('10%');
    expect(region?.style.top).toBe('20%');
    expect(region?.style.width).toBe('40%');
    expect(region?.style.height).toBe('30%');
    expect(region?.getAttribute('aria-label')).toContain('Panel notu');
    expect(region?.getAttribute('data-note')).toBe('1');
    expect(region?.getAttribute('data-stale')).toBeNull();
  });

  it('marks a note whose file changed (hash differs) instead of hiding or moving it', () => {
    setup([annotation({ anchored_hash: 'old' })]);
    const region = document.querySelector<HTMLElement>('[data-bs-region-id="r1"]');
    expect(region?.getAttribute('data-stale')).toBe('1');
    expect(region?.getAttribute('aria-label')).toContain(t('region.stale'));
  });

  it('ignores a region row with a broken rect (note stays in the list, no box is drawn)', () => {
    setup([annotation({ locator_json: '{"v":1,"type":"comic","page":2}' })]);
    expect(document.querySelector('[data-bs-region-id]')).toBeNull();
  });

  it('click opens the editor; delete removes with an undo toast; editing updates only the note', async () => {
    const { call, toast, reload } = setup([annotation()]);
    fireEvent.click(document.querySelector('[data-bs-region-id="r1"]') as HTMLElement);
    const editor = await screen.findByRole('dialog', { name: t('region.editor.label') });
    expect((within(editor).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Panel notu');
    // There is no color picker on an existing region (the color does not change after writing).
    expect(within(editor).queryByRole('group', { name: t('reader.hlColor') })).toBeNull();

    fireEvent.change(within(editor).getByRole('textbox'), { target: { value: 'Güncel' } });
    fireEvent.click(within(editor).getByRole('button', { name: t('reader.note.save') }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('annotation_update', { id: 'r1', note: 'Güncel' }),
    );

    await waitFor(() => expect(reload).toHaveBeenCalled());
    fireEvent.click(document.querySelector('[data-bs-region-id="r1"]') as HTMLElement);
    const again = await screen.findByRole('dialog', { name: t('region.editor.label') });
    fireEvent.click(within(again).getByRole('button', { name: t('reader.note.delete') }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('annotation_delete', { id: 'r1' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(t('region.deleted'), expect.anything()));
    const action = toast.mock.calls.at(-1)?.[1] as { onAction(): void };
    action.onAction();
    await waitFor(() => expect(call).toHaveBeenCalledWith('annotation_restore', { id: 'r1' }));
  });
});
