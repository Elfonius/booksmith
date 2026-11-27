// @vitest-environment jsdom

/** "Leave a note for later" (Return): optional, single line, an empty save deletes, progress is emptied first. */

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../../i18n';
import type { CallMap, ResumeContext } from '../../ipc';
import { fakeIpc, renderWithIpc } from '../../test/render';
import { ResumeNoteDialog } from './ResumeNoteDialog';

function ctx(next: string | null): ResumeContext {
  return {
    book_id: 'b1',
    snippet: null,
    last_note: null,
    next_note: next,
    next_note_at: next === null ? null : '2026-11-17T10:00:00Z',
    last_read_at: null,
  };
}

beforeEach(() => setLanguage('tr'));
afterEach(() => setLanguage('en'));

function setup(existing: string | null, failWrite = false) {
  const order: string[] = [];
  const writes: CallMap['resume_next_note_set']['args'][] = [];
  const ipc = fakeIpc({
    resume_context: async () => ctx(existing),
    resume_next_note_set: async (args) => {
      order.push('set');
      writes.push(args);
      if (failWrite) throw new Error('boom');
      return ctx(args.text === null ? null : args.text);
    },
  });
  const flush = vi.fn(async () => {
    order.push('flush');
  });
  const onClose = vi.fn();
  renderWithIpc(
    <ResumeNoteDialog ipc={ipc} bookId="b1" flushProgress={flush} onClose={onClose} />,
    ipc,
  );
  return { writes, order, flush, onClose };
}

describe('ResumeNoteDialog', () => {
  it('yazılan notu önce ilerlemeyi boşaltıp kaydeder ve kapanır', async () => {
    const { writes, order, onClose } = setup(null);
    const input = (await screen.findByLabelText(
      'Döndüğünde seni karşılayacak tek satır',
    )) as HTMLInputElement;
    expect(input.maxLength).toBe(200);
    fireEvent.change(input, { target: { value: 'Mektubun sonunu yarın oku' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kaydet' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes).toEqual([{ bookId: 'b1', text: 'Mektubun sonunu yarın oku' }]);
    expect(order).toEqual(['flush', 'set']);
  });

  it('mevcut notu alana doldurur; Notu sil ve boş kayıt notu siler (null)', async () => {
    const first = setup('Eski sonraya not');
    const input = (await screen.findByLabelText(
      'Döndüğünde seni karşılayacak tek satır',
    )) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('Eski sonraya not'));
    fireEvent.click(screen.getByRole('button', { name: 'Notu sil' }));
    await waitFor(() => expect(first.onClose).toHaveBeenCalled());
    expect(first.writes).toEqual([{ bookId: 'b1', text: null }]);
  });

  it('Enter ile kaydeder; boşluktan oluşan metin silme sayılır', async () => {
    const { writes, onClose } = setup(null);
    const input = await screen.findByLabelText('Döndüğünde seni karşılayacak tek satır');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes).toEqual([{ bookId: 'b1', text: null }]);
  });

  it('yazım hatasında diyalog açık kalır ve nazik bildirim çıkar', async () => {
    const { onClose } = setup(null, true);
    const input = await screen.findByLabelText('Döndüğünde seni karşılayacak tek satır');
    fireEvent.change(input, { target: { value: 'not' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kaydet' }));
    await screen.findByText('Not kaydedilemedi. Tekrar dene.');
    expect(onClose).not.toHaveBeenCalled();
  });
});
