// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import type { SettingSummary } from '../../ipc';
import { fakeIpc, type FakeIpc } from '../../test/render';
import { ADD_FOLDER_EVENT, ADD_FOLDER_PARAM } from '../../screens/roots/events';
import { ADD_BOOK_EVENT, ADD_BOOK_PARAM, SHOW_ONBOARDING_EVENT } from '../appEvents';
import { ToastProvider } from '../ui';
import { ONBOARDING_SETTING } from './firstRun';
import { OnboardingHost } from './Onboarding';

interface World {
  ipc: FakeIpc;
  writes: { key: string; valueJson: string }[];
  navigate: ReturnType<typeof vi.fn>;
  onTheme: ReturnType<typeof vi.fn>;
  onLanguage: ReturnType<typeof vi.fn>;
  /** The test emitting events to `ipc.on` subscriptions (twin of the real Rust event). */
  emit: (event: string, payload: unknown) => void;
  /** Changes the `library_books` total (import after a drop). */
  setTotal: (total: number) => void;
}

function mountHost(options: {
  total: number;
  done?: boolean;
  view?: 'library' | 'settings';
  mock?: boolean;
}): World {
  const writes: { key: string; valueJson: string }[] = [];
  let done = options.done === true;
  let total = options.total;
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const ipc = fakeIpc({
    setting_get: async ({ key }) =>
      key === ONBOARDING_SETTING && done
        ? ({ key, value_json: 'true', updated_at: 'x' } satisfies SettingSummary)
        : null,
    setting_set: async ({ key, valueJson }) => {
      writes.push({ key, valueJson });
      if (key === ONBOARDING_SETTING) done = true;
      return { key, value_json: valueJson, updated_at: 'x' };
    },
    library_books: async () => ({ items: [], total }),
  });
  ipc.on = async (event, callback) => {
    const set = listeners.get(event) ?? new Set();
    set.add(callback);
    listeners.set(event, set);
    return () => set.delete(callback);
  };
  const emit = (event: string, payload: unknown): void => {
    for (const callback of [...(listeners.get(event) ?? [])]) callback(payload);
  };
  const navigate = vi.fn();
  const onTheme = vi.fn();
  const onLanguage = vi.fn();
  render(
    <ToastProvider>
      <OnboardingHost
        ipc={ipc}
        mock={options.mock === true}
        view={options.view ?? 'library'}
        navigate={navigate}
        theme="smithy-night"
        language="en"
        onTheme={onTheme}
        onLanguage={onLanguage}
      />
    </ToastProvider>,
  );
  return {
    ipc,
    writes,
    navigate,
    onTheme,
    onLanguage,
    emit,
    setTotal: (next) => {
      total = next;
    },
  };
}

const dialog = (): HTMLElement | null => document.querySelector('dialog[data-bs-onboarding]');

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('karşılama (P6.1): ilk çalıştırma tespiti', () => {
  it('kitap yok ve onboarding.done yok: açılır, role=dialog + aria-modal', async () => {
    mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    const node = screen.getByRole('dialog');
    expect(node.getAttribute('aria-modal')).toBe('true');
    expect(within(node).getByRole('heading', { name: t('onb.s1.h') })).toBeTruthy();
  });

  it('mevcut kullanıcı (kitap var): açılmaz', async () => {
    const { ipc } = mountHost({ total: 7 });
    await waitFor(() => expect(ipc.calls.library_books).toBe(1));
    await act(async () => Promise.resolve());
    expect(dialog()).toBeNull();
  });

  it('onboarding.done varsa açılmaz', async () => {
    const { ipc } = mountHost({ total: 0, done: true });
    await waitFor(() => expect(ipc.calls.setting_get).toBe(1));
    await act(async () => Promise.resolve());
    expect(dialog()).toBeNull();
  });

  it('tasarım önizlemesinde (mock) yalnız ?onboarding=1 ile açılır; adım ?step ile seçilir', async () => {
    mountHost({ total: 0, mock: true });
    await act(async () => Promise.resolve());
    expect(dialog()).toBeNull();
    cleanup();
    window.history.replaceState(null, '', '/?onboarding=1&step=2');
    mountHost({ total: 0, mock: true });
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()?.getAttribute('data-step')).toBe('2');
  });
});

describe('karşılama (P6.1): adımlar ve kalıcılık', () => {
  it('Devam/Geri ile üç adım gezilir; adım göstergesi aria-current taşır; başlık odak alır', async () => {
    mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    // Focus is given to the heading in a passive effect; it cannot be read as soon as the dialog enters the DOM.
    await waitFor(() => expect(document.activeElement?.textContent).toBe(t('onb.s1.h')));
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    expect(dialog()?.getAttribute('data-step')).toBe('2');
    await waitFor(() => expect(document.activeElement?.textContent).toBe(t('onb.s2.h')));
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain(t('onb.step.2'));
    // Theme (4) + language (2) radios; the Personalize component is reused.
    expect(screen.getAllByRole('radio').length).toBe(6);
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    expect(dialog()?.getAttribute('data-step')).toBe('3');
    expect(screen.getByRole('button', { name: t('onb.add') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('onb.next') })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: t('onb.back') }));
    expect(dialog()?.getAttribute('data-step')).toBe('2');
  });

  it('adım 2: tema ve dil seçimi anında uygulanır', async () => {
    const { onTheme, onLanguage } = mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('radio', { name: /Minimal · Light/ }));
    expect(onTheme).toHaveBeenCalledWith('minimal-light');
    await userEvent.click(screen.getByRole('radio', { name: 'Türkçe' }));
    expect(onLanguage).toHaveBeenCalledWith('tr');
  });

  it('Atla her adımda: kalıcılık yazılır, diyalog kapanır, sakin bildirim çıkar', async () => {
    for (const step of [1, 2, 3]) {
      cleanup();
      const { writes } = mountHost({ total: 0 });
      await waitFor(() => expect(dialog()).not.toBeNull());
      for (let i = 1; i < step; i += 1) {
        await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
      }
      await userEvent.click(screen.getByRole('button', { name: t('onb.skip') }));
      await waitFor(() => expect(dialog()).toBeNull());
      expect(writes).toEqual([{ key: ONBOARDING_SETTING, valueJson: 'true' }]);
      expect(await screen.findByText(t('onb.skipped'))).toBeTruthy();
    }
  });

  it('Esc = atla: kalıcılık yazılır', async () => {
    const { writes } = mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog()).toBeNull());
    expect(writes).toEqual([{ key: ONBOARDING_SETTING, valueJson: 'true' }]);
  });

  it('bitti/atla sonrası bir daha çıkmaz: yeni açılışta tespit skip verir', async () => {
    const first = mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(first.writes.length).toBe(1));
    cleanup();
    // Reopen with the same ipc (persisted setting): it does not appear.
    render(
      <ToastProvider>
        <OnboardingHost
          ipc={first.ipc}
          mock={false}
          view="library"
          navigate={vi.fn()}
          theme="smithy-night"
          language="en"
          onTheme={vi.fn()}
          onLanguage={vi.fn()}
        />
      </ToastProvider>,
    );
    await waitFor(() => expect(first.ipc.calls.setting_get).toBe(2));
    await act(async () => Promise.resolve());
    expect(dialog()).toBeNull();
  });

  it('Kitap ekle (adım 3): kalıcılık yazılır ve Kütüphane "Kitap ekle" isteğini alır', async () => {
    const onAdd = vi.fn();
    window.addEventListener(ADD_BOOK_EVENT, onAdd);
    const { writes } = mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    expect(screen.getByText(t('onb.s3.drop'))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: t('onb.add') }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect(writes).toEqual([{ key: ONBOARDING_SETTING, valueJson: 'true' }]);
    expect(dialog()).toBeNull();
    window.removeEventListener(ADD_BOOK_EVENT, onAdd);
  });

  it('adım 3: Rust bırakma sonucu (dropImported) kitap geldiyse karşılamayı kapatır; ham DOM drop kapatmaz', async () => {
    const { emit, setTotal, writes } = mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    // The renderer does not handle the raw drop path; this event alone must not close it.
    act(() => {
      emit('tauri://drag-drop', { paths: ['C:\\x\\a.pdf'] });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(dialog()).not.toBeNull();
    // Rust's real result: book added → the welcome closes and the marker is written.
    act(() => {
      setTotal(1);
      emit('booksmith://drop-imported', {
        added: [{ id: 'b1' }],
        failed: 0,
        unsupported: 0,
      });
    });
    await waitFor(() => expect(dialog()).toBeNull(), { timeout: 3000 });
    expect(writes).toEqual([{ key: ONBOARDING_SETTING, valueJson: 'true' }]);
  });

  it('Kitap ekle başka ekrandayken kütüphaneye ?add=1 ile gider', async () => {
    const { navigate } = mountHost({ total: 0, view: 'settings' });
    await waitFor(() => expect(dialog()).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('button', { name: t('onb.add') }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('library', { [ADD_BOOK_PARAM]: '1' }),
    );
  });

  it('Klasör seç (adım 3): kalıcılık yazılır ve Kütüphane klasör ekleme isteğini alır (ADR-059)', async () => {
    const onAdd = vi.fn();
    window.addEventListener(ADD_FOLDER_EVENT, onAdd);
    const { writes } = mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    expect(screen.getByText(t('onb.s3.folder'))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: t('onb.folder') }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect(writes).toEqual([{ key: ONBOARDING_SETTING, valueJson: 'true' }]);
    expect(dialog()).toBeNull();
    window.removeEventListener(ADD_FOLDER_EVENT, onAdd);
  });

  it('Klasör seç başka ekrandayken kütüphaneye ?addFolder=1 ile gider', async () => {
    const { navigate } = mountHost({ total: 0, view: 'settings' });
    await waitFor(() => expect(dialog()).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('button', { name: t('onb.folder') }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('library', { [ADD_FOLDER_PARAM]: '1' }),
    );
  });

  it('Hakkında/palet olayıyla yeniden gösterilir (onboarding.done olsa da)', async () => {
    mountHost({ total: 3, done: true });
    await act(async () => Promise.resolve());
    expect(dialog()).toBeNull();
    act(() => {
      window.dispatchEvent(new Event(SHOW_ONBOARDING_EVENT));
    });
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()?.getAttribute('data-step')).toBe('1');
  });

  it('odak tuzağı: son denetimde Tab başa, ilk denetimde Shift+Tab sona sarar', async () => {
    mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    const next = screen.getByRole('button', { name: t('onb.next') });
    const skip = screen.getByRole('button', { name: t('onb.skip') });
    next.focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(skip);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(next);
  });

  it('klavye: Tab odağı dialog içinde gezdirir ve Enter ile Devam eder', async () => {
    mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    // Keyboard navigation: Tab goes to the first control (Skip), Enter activates.
    await userEvent.tab();
    expect(dialog()?.contains(document.activeElement)).toBe(true);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: t('onb.next') })).toBe(document.activeElement);
    await userEvent.keyboard('{Enter}');
    expect(dialog()?.getAttribute('data-step')).toBe('2');
  });

  it('1. adım: Demirhane temasında sahne ahşap+demir çerçeve (.bs-onb-frame) içinde, Sade temada yok', async () => {
    const originalStyle = document.documentElement.dataset.style;
    try {
      document.documentElement.dataset.style = 'smithy';
      mountHost({ total: 0 });
      await waitFor(() => expect(dialog()).not.toBeNull());
      const sceneBox = dialog()?.querySelector('.bs-onb-scene');
      expect(sceneBox).not.toBeNull();
      // Even when clientWidth is 0 in jsdom the class structure is ready; with width > 0 the frame + scene are drawn
      Object.defineProperty(sceneBox!, 'clientWidth', { value: 480, configurable: true });
      window.dispatchEvent(new Event('resize'));
      await waitFor(() => expect(dialog()?.querySelector('.bs-onb-frame .bs-ws')).not.toBeNull());

      cleanup();
      document.documentElement.dataset.style = 'minimal';
      mountHost({ total: 0 });
      await waitFor(() => expect(dialog()).not.toBeNull());
      expect(dialog()?.querySelector('.bs-onb-frame')).toBeNull();
      expect(dialog()?.querySelector('.bs-onb-mark')).not.toBeNull();
    } finally {
      if (originalStyle === undefined) delete document.documentElement.dataset.style;
      else document.documentElement.dataset.style = originalStyle;
    }
  });

  it('eylem çubuğu kayan gövdenin dışındadır (V-01); 3. adımda düğmeler yan yana ve Geri soldadır (V-21)', async () => {
    mountHost({ total: 0 });
    await waitFor(() => expect(dialog()).not.toBeNull());
    const root = dialog()!;
    const body = root.querySelector('.bs-onb-body');
    const acts = root.querySelector('.bs-onb-acts');
    expect(body).not.toBeNull();
    expect(acts).not.toBeNull();
    expect(body!.contains(acts)).toBe(false);

    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    await userEvent.click(screen.getByRole('button', { name: t('onb.next') }));
    expect(root.getAttribute('data-step')).toBe('3');
    const btnsRow = root.querySelector('.bs-onb-add-btns');
    expect(btnsRow?.contains(screen.getByRole('button', { name: t('onb.add') }))).toBe(true);
    expect(btnsRow?.contains(screen.getByRole('button', { name: t('onb.folder') }))).toBe(true);
    const leftActs = root.querySelector('.bs-onb-acts-l');
    expect(leftActs?.contains(screen.getByRole('button', { name: t('onb.back') }))).toBe(true);
    expect(root.querySelector('.bs-onb-acts-r')).toBeNull();
  });
});
