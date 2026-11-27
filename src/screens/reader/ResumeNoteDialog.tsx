/**
 * "Leave a note for later" (Return): a single-line, optional note. Nothing is asked
 * when leaving the reader; the user opens it from the ⋯ menu or Ctrl+K. The note is a single
 * line per book (≤ 200 characters, enforced by Rust), a new note replaces the old one, an empty save deletes;
 * on the library card it sits at the top as "Note you left for later".
 * Prototype: `docs/design/north-star/views/reader-return.js` `RD.leaveNote`.
 */

import { useEffect, useState, type ReactNode } from 'react';

import { t } from '../../i18n';
import type { Ipc } from '../../ipc';
import { Dialog, useToast } from '../../shell/ui';

/** Text field limit: same as Rust `NEXT_NOTE_MAX_CHARS` (Rust also truncates). */
const NEXT_NOTE_MAX = 200;

export interface ResumeNoteDialogProps {
  ipc: Ipc;
  bookId: string;
  /** Flushes the pending progress write: the note is written when a progress row exists. */
  flushProgress: () => Promise<void> | void;
  onClose: () => void;
}

export function ResumeNoteDialog({
  ipc,
  bookId,
  flushProgress,
  onClose,
}: ResumeNoteDialogProps): ReactNode {
  const toast = useToast();
  const [text, setText] = useState('');
  const [existing, setExisting] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    ipc
      .call('resume_context', { bookId })
      .then((context) => {
        if (!active || context.next_note === null) return;
        setText(context.next_note);
        setExisting(true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [ipc, bookId]);

  const write = async (value: string | null): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await flushProgress();
      const context = await ipc.call('resume_next_note_set', { bookId, text: value });
      toast(t(context.next_note === null ? 'resume.leave.cleared' : 'resume.leave.saved'));
      onClose();
    } catch {
      setBusy(false);
      toast(t('resume.leave.failed'));
    }
  };

  return (
    <Dialog
      title={t('resume.leave.title')}
      className="bs-rd-next-dlg"
      onClose={onClose}
      body={
        <div className="bs-rd-next">
          <label className="bs-rd-next-l">
            {t('resume.leave.label')}
            <input
              className="bs-rd-next-in"
              type="text"
              maxLength={NEXT_NOTE_MAX}
              value={text}
              placeholder={t('resume.leave.ph')}
              data-bs-next-note=""
              autoFocus
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void write(text.trim() === '' ? null : text);
                }
              }}
            />
          </label>
          <p className="bs-rd-next-h">{t('resume.leave.hint')}</p>
        </div>
      }
      actions={[
        { label: t('resume.leave.cancel') },
        ...(existing
          ? [
              {
                label: t('resume.leave.clear'),
                keepOpen: true,
                disabled: busy,
                onClick: () => void write(null),
              },
            ]
          : []),
        {
          label: t('resume.leave.save'),
          primary: true,
          keepOpen: true,
          disabled: busy,
          onClick: () => void write(text.trim() === '' ? null : text),
        },
      ]}
    />
  );
}
