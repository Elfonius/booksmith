import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invoke } from '@tauri-apps/api/core';

import { BOOK_PICKER_EXTENSIONS, createTauriIpc } from './index';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

describe('dosya seçici (K5)', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(null);
  });

  it('picker_offers_only_readable_formats', async () => {
    // Only formats whose reader works; when a new format arrives this list widens.
    expect([...BOOK_PICKER_EXTENSIONS]).toEqual(['pdf', 'epub', 'cbz', 'cbr', 'txt', 'md', 'docx']);

    await createTauriIpc().pickBookFile({ title: 'Open a book', filterName: 'Books' });

    expect(invoke).toHaveBeenCalledTimes(1);
    const [command, payload] = vi.mocked(invoke).mock.calls[0] ?? [];
    // The picker is in Rust; the renderer only receives a token.
    expect(command).toBe('pick_book');
    expect(payload).toEqual({ title: 'Open a book', filterName: 'Books' });
  });

  it('save_dialog_uses_the_rust_save_command_and_the_requested_extension', async () => {
    await createTauriIpc().pickSaveFile({
      title: 'Export notes',
      filterName: 'JSON',
      extensions: ['json'],
      defaultPath: 'booksmith-notes.json',
    });

    expect(invoke).toHaveBeenCalledTimes(1);
    const [command, payload] = vi.mocked(invoke).mock.calls[0] ?? [];
    expect(command).toBe('pick_export_file');
    expect(payload).toEqual({
      format: 'json',
      title: 'Export notes',
      filterName: 'JSON',
      defaultName: 'booksmith-notes.json',
    });
  });
});
