// @vitest-environment jsdom
// Note editor: only view and keyboard: Ctrl+Enter saves, Esc closes, while the text is empty
// Save is disabled (calm hint), the color picker reports the selection to the caller, the quote line is shown.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import type { HighlightColor } from './highlightColors';
import { NOTE_EMPTY_HINT_ID, NoteEditor } from './NoteEditor';

afterEach(() => {
  cleanup();
});

interface HostProps {
  initial?: string;
  quote?: string;
  enterSaves?: boolean;
  withColors?: boolean;
  onSave?: (text: string, color: HighlightColor) => void;
  onCancel?: () => void;
}

function Host({
  initial = '',
  quote,
  enterSaves = false,
  withColors = false,
  onSave = () => undefined,
  onCancel = () => undefined,
}: HostProps) {
  const [text, setText] = useState(initial);
  const [color, setColor] = useState<HighlightColor>('yellow');
  return (
    <NoteEditor
      className="bs-rd-note"
      role="group"
      label={t('reader.noteEditor')}
      title={t('reader.noteEditor')}
      quote={quote}
      icon="quill"
      text={text}
      onText={setText}
      autoFocus
      enterSaves={enterSaves}
      color={withColors ? color : undefined}
      onColor={withColors ? setColor : undefined}
      onSave={() => onSave(text, color)}
      onCancel={onCancel}
    />
  );
}

function field(): HTMLTextAreaElement {
  return screen.getByLabelText(t('reader.noteField')) as HTMLTextAreaElement;
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: t('reader.note.save') }) as HTMLButtonElement;
}

describe('Not düzenleyici', () => {
  it('opens with focus in the text field', () => {
    render(<Host />);
    expect(document.activeElement).toBe(field());
  });

  it('blank_note_disables_save_and_shows_a_calm_hint', () => {
    const onSave = vi.fn();
    render(<Host onSave={onSave} />);
    expect(saveButton().disabled).toBe(true);
    expect(saveButton().getAttribute('aria-describedby')).toBe(NOTE_EMPTY_HINT_ID);
    expect(document.getElementById(NOTE_EMPTY_HINT_ID)?.textContent).toBe(
      t('reader.note.emptyHint'),
    );
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    fireEvent.click(saveButton());
    expect(onSave).not.toHaveBeenCalled();
    // Whitespace-only text is also empty.
    fireEvent.change(field(), { target: { value: '   ' } });
    expect(saveButton().disabled).toBe(true);
  });

  it('ctrl_enter_saves_and_plain_enter_does_not_in_page_mode', () => {
    const onSave = vi.fn();
    render(<Host initial="Bir not" onSave={onSave} />);
    expect(saveButton().disabled).toBe(false);
    expect(screen.getByText(t('reader.note.keysCtrl'))).toBeTruthy();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('Bir not', 'yellow');
  });

  it('cmd_enter_saves_too', () => {
    const onSave = vi.fn();
    render(<Host initial="Mac" onSave={onSave} />);
    fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('formats Ctrl as ⌘ in the save hint on macOS', () => {
    const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    try {
      render(<Host initial="Mac" />);
      const hint = document.querySelector('[data-bs-keys-hint]');
      expect(hint?.textContent).toContain('⌘');
      expect(hint?.textContent).not.toContain('Ctrl');
    } finally {
      spy.mockRestore();
    }
  });

  it('enter_saves_in_selection_mode_but_shift_enter_does_not', () => {
    const onSave = vi.fn();
    render(<Host initial="Kısa" enterSaves onSave={onSave} />);
    expect(screen.getByText(t('reader.note.keysEnter'))).toBeTruthy();
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('escape_cancels', () => {
    const onCancel = vi.fn();
    render(<Host initial="Taslak" onCancel={onCancel} />);
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('cancel_button_cancels_and_never_blocks', () => {
    const onCancel = vi.fn();
    render(<Host onCancel={onCancel} />);
    const cancel = screen.getByRole('button', { name: t('reader.note.cancel') });
    expect((cancel as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('shows_the_quote_line_and_the_colour_picker_in_selection_mode', () => {
    const onSave = vi.fn();
    render(
      <Host initial="Not" quote="  Bütün yollar Roma'ya çıkar.  " withColors onSave={onSave} />,
    );
    const quote = document.querySelector('[data-bs-note-quote]');
    expect(quote?.textContent).toBe("Bütün yollar Roma'ya çıkar.");
    const group = screen.getByRole('group', { name: t('reader.hlColor') });
    expect(group.querySelectorAll('button')).toHaveLength(5);
    const blue = screen.getByRole('button', { name: t('lib.hl.blue') });
    expect(blue.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(blue);
    expect(blue.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('.bs-rd-nedit')?.getAttribute('data-note-color')).toBe('blue');
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    expect(onSave).toHaveBeenCalledWith('Not', 'blue');
  });

  it('has_no_colour_picker_in_page_mode', () => {
    render(<Host />);
    expect(screen.queryByRole('group', { name: t('reader.hlColor') })).toBeNull();
  });
});
