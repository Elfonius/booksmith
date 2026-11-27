/**
 * "You were here" slip (Return): a small single line at reader open that fades
 * on its own. It appears once at open, only after a gap of ≥ 3 days or when a note left for "later" exists.
 * It does not affect the quiet-reading bar, does not push the flow (absolute position), does not swallow clicks
 * (only the Close button is clickable), `role="status"` polite, closes with Esc or Close, goes away after ≈ 5 s;
 * under `prefers-reduced-motion` it appears and goes away without animation (CSS `resume.css`).
 * No duration-judging language like "you haven't read in days": the slip carries only the note text.
 * Prototype: `docs/design/north-star/views/reader-return.js` `RD.returnSlip`.
 */

import { useEffect, useState, type ReactNode } from 'react';

import { t } from '../../i18n';
import type { Ipc } from '../../ipc';
import { Icon } from '../../shell/icons';

/** The slip goes away on its own after this time. */
export const SLIP_VISIBLE_MS = 5000;
/** The shortest gap required for the slip (days). */
export const SLIP_GAP_DAYS = 3;

export interface ResumeSlipProps {
  ipc: Ipc;
  bookId: string;
  /**
   * The book's last progress stamp BEFORE opening (`progress_get.updated_at`); because the reader's first
   * save refreshes the stamp, it comes from the value read at open, not from context. `null` = first open.
   */
  lastReadAt: string | null;
  now?: () => Date;
}

/** Should the slip be shown: after a gap of ≥ 3 days or when a note is left for later. */
export function slipDue(lastReadAt: string | null, hasNextNote: boolean, now: Date): boolean {
  if (lastReadAt === null) return false;
  if (hasNextNote) return true;
  const last = new Date(lastReadAt).getTime();
  if (Number.isNaN(last)) return false;
  return now.getTime() - last >= SLIP_GAP_DAYS * 86_400_000;
}

export function ResumeSlip({ ipc, bookId, lastReadAt, now }: ResumeSlipProps): ReactNode {
  const [slip, setSlip] = useState<{ text: string | null } | null>(null);

  useEffect(() => {
    if (lastReadAt === null) return undefined;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    ipc
      .call('resume_context', { bookId })
      .then((context) => {
        if (!active) return;
        const text = context.next_note ?? context.last_note?.text ?? null;
        if (!slipDue(lastReadAt, context.next_note !== null, (now ?? (() => new Date()))())) return;
        setSlip({ text });
        timer = setTimeout(() => setSlip(null), SLIP_VISIBLE_MS);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [ipc, bookId, lastReadAt, now]);

  useEffect(() => {
    if (slip === null) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSlip(null);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [slip]);

  if (slip === null) return null;
  return (
    <div className="bs-rd-slip bs-plate" role="status" aria-live="polite" data-bs-resume-slip="">
      <span className="bs-rd-slip-h">{t('resume.slip.h')}</span>
      {slip.text === null ? null : <span className="bs-rd-slip-t">“{slip.text}”</span>}
      <button
        type="button"
        className="bs-rd-slip-x"
        aria-label={t('resume.slip.close')}
        onClick={() => setSlip(null)}
      >
        <Icon name="x" />
      </button>
    </div>
  );
}
