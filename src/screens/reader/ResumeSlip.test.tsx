// @vitest-environment jsdom

/**
 * Return slip: only after a gap of ≥ 3 days or when a note for later exists, once at open,
 * goes away on its own after ≈ 5 s; closes with Esc/Close; role=status polite; does not swallow clicks.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../../i18n';
import type { ResumeContext } from '../../ipc';
import { fakeIpc } from '../../test/render';
import { ResumeSlip, SLIP_VISIBLE_MS, slipDue } from './ResumeSlip';

const resumeCss = readFileSync(resolve(process.cwd(), 'src/styles/resume.css'), 'utf8');

const NOW = new Date('2026-11-17T12:00:00Z');
const DAY = 86_400_000;
const ago = (days: number): string => new Date(NOW.getTime() - days * DAY).toISOString();

function context(patch: Partial<ResumeContext> = {}): ResumeContext {
  return {
    book_id: 'b1',
    snippet: null,
    last_note: { text: 'Mektubu neden saklıyor?', page: 198 },
    next_note: null,
    next_note_at: null,
    last_read_at: null,
    ...patch,
  };
}

function mountSlip(ctx: ResumeContext, lastReadAt: string | null) {
  const ipc = fakeIpc({ resume_context: async () => ctx });
  return {
    ipc,
    ...render(<ResumeSlip ipc={ipc} bookId="b1" lastReadAt={lastReadAt} now={() => NOW} />),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  setLanguage('tr');
});
afterEach(() => {
  vi.useRealTimers();
  setLanguage('en');
});

describe('slipDue', () => {
  it('3 gün ve üstü ya da sonraya not varken; ilk açılışta asla', () => {
    expect(slipDue(ago(2.9), false, NOW)).toBe(false);
    expect(slipDue(ago(3), false, NOW)).toBe(true);
    expect(slipDue(ago(0.1), true, NOW)).toBe(true);
    expect(slipDue(null, true, NOW)).toBe(false);
    expect(slipDue('geçersiz', false, NOW)).toBe(false);
  });
});

describe('ResumeSlip', () => {
  it('6 gün sonra son notu taşıyan fişi gösterir (role=status, polite) ve ≈ 5 sn sonra kaldırır', async () => {
    mountSlip(context(), ago(6));
    const slip = await screen.findByRole('status');
    expect(slip.getAttribute('aria-live')).toBe('polite');
    expect(slip.textContent).toContain('Burada kalmıştın');
    expect(slip.textContent).toContain('“Mektubu neden saklıyor?”');
    expect(slip.textContent).not.toMatch(/gündür|days/i);
    act(() => {
      vi.advanceTimersByTime(SLIP_VISIBLE_MS + 50);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('sonraya not son notun önüne geçer ve 1 günlük aradan sonra da çıkar', async () => {
    mountSlip(context({ next_note: 'Yarın sonunu oku' }), ago(1));
    const slip = await screen.findByRole('status');
    expect(slip.textContent).toContain('Yarın sonunu oku');
    expect(slip.textContent).not.toContain('Mektubu neden');
  });

  it('3 günden kısa aradan sonra ve notsuz fiş çıkmaz; ilk açılışta (damga yok) çıkmaz', async () => {
    const short = mountSlip(context({ next_note: null }), ago(1));
    await vi.waitFor(() => expect(short.ipc.calls.resume_context).toBe(1));
    expect(screen.queryByRole('status')).toBeNull();
    short.unmount();
    const first = mountSlip(context({ next_note: 'x' }), null);
    expect(first.ipc.calls.resume_context ?? 0).toBe(0);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('Esc ve Kapat düğmesi fişi kapatır', async () => {
    const first = mountSlip(context(), ago(6));
    await screen.findByRole('status');
    await act(async () => undefined); // transient effects (the Esc listener) settle
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('status')).toBeNull();
    first.unmount();
    mountSlip(context(), ago(6));
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Kapat' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('tıklamayı yutmaz: fiş pointer-events none, yalnız Kapat düğmesi tıklanır; reduced-motion animasyonsuz', () => {
    const slipRule = /\.bs-rd-slip \{[^}]*\}/.exec(resumeCss)?.[0] ?? '';
    expect(slipRule).toContain('pointer-events: none');
    expect(slipRule).toContain('position: absolute');
    expect(/\.bs-rd-slip-x \{[^}]*\}/.exec(resumeCss)?.[0]).toContain('pointer-events: auto');
    expect(resumeCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.bs-rd-slip \{\s*animation: none;/,
    );
  });

  it('IPC hatasında fiş çıkmaz ve hata yayılmaz', async () => {
    const ipc = fakeIpc({
      resume_context: async () => {
        throw new Error('boom');
      },
    });
    render(<ResumeSlip ipc={ipc} bookId="b1" lastReadAt={ago(9)} now={() => NOW} />);
    await vi.waitFor(() => expect(ipc.calls.resume_context).toBe(1));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
