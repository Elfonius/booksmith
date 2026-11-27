// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import type { SettingSummary } from '../../ipc';
import { fakeIpc } from '../../test/render';
import { ONBOARDING_SETTING, detectFirstRun, markOnboardingDone } from './firstRun';

function setting(key: string): SettingSummary {
  return { key, value_json: 'true', updated_at: '2026-11-13T10:00:00Z' };
}

/** An in-memory settings store + a fake Ipc with a book count. */
function world(options: { total: number; done?: boolean; failRead?: boolean }): {
  ipc: ReturnType<typeof fakeIpc>;
  writes: { key: string; valueJson: string }[];
} {
  const writes: { key: string; valueJson: string }[] = [];
  let done = options.done === true;
  const ipc = fakeIpc({
    setting_get: async ({ key }) => {
      if (options.failRead === true) throw new Error('boom');
      return key === ONBOARDING_SETTING && done ? setting(key) : null;
    },
    setting_set: async ({ key, valueJson }) => {
      writes.push({ key, valueJson });
      if (key === ONBOARDING_SETTING) done = true;
      return setting(key);
    },
    library_books: async () => ({ items: [], total: options.total }),
  });
  return { ipc, writes };
}

describe('detectFirstRun (P6.1)', () => {
  it('kitap yok ve onboarding.done yok: karşılama gösterilir', async () => {
    const { ipc, writes } = world({ total: 0 });
    expect(await detectFirstRun(ipc)).toBe('show');
    expect(writes).toEqual([]);
  });

  it('onboarding.done varsa kütüphane bile sorulmaz: gösterilmez', async () => {
    const { ipc } = world({ total: 0, done: true });
    expect(await detectFirstRun(ipc)).toBe('skip');
    expect(ipc.calls.library_books).toBeUndefined();
  });

  it('mevcut kullanıcı (kitap var, ayar yok): çıkmaz ve işaret sessizce yazılır', async () => {
    const { ipc, writes } = world({ total: 12 });
    expect(await detectFirstRun(ipc)).toBe('skip');
    expect(writes).toEqual([{ key: ONBOARDING_SETTING, valueJson: 'true' }]);
    // Even if all books are removed later it does not appear again.
    const again = world({ total: 0, done: true });
    expect(await detectFirstRun(again.ipc)).toBe('skip');
  });

  it('okuma hatasında rahatsız etmez: skip', async () => {
    const { ipc } = world({ total: 0, failRead: true });
    expect(await detectFirstRun(ipc)).toBe('skip');
  });
});

describe('markOnboardingDone', () => {
  it('kalıcılık: yazıldıktan sonra tespit skip verir', async () => {
    const { ipc, writes } = world({ total: 0 });
    expect(await detectFirstRun(ipc)).toBe('show');
    await markOnboardingDone(ipc);
    expect(writes).toEqual([{ key: ONBOARDING_SETTING, valueJson: 'true' }]);
    expect(await detectFirstRun(ipc)).toBe('skip');
  });

  it('yazma hatası dışarı atılmaz', async () => {
    const ipc = fakeIpc({
      setting_set: async () => {
        throw new Error('disk dolu');
      },
    });
    await expect(markOnboardingDone(ipc)).resolves.toBeUndefined();
  });
});
