// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SafeModeOffer } from './App';
import type { Ipc } from './ipc';
import { ToastProvider } from './shell/ui';
import { fakeIpc } from './test/render';

function renderOffer(ipc: Ipc): void {
  render(
    <ToastProvider>
      <SafeModeOffer ipc={ipc} />
    </ToastProvider>,
  );
}

afterEach(() => vi.clearAllMocks());

describe('safe-mode offer', () => {
  it('is shown once with an action after an unclean session, and the action disables acceleration', async () => {
    const setting_set = vi.fn(async () => ({ key: 'k', value_json: 'false', updated_at: 't' }));
    const ipc = fakeIpc({
      diag_safe_mode_hint: async () => true,
      setting_get: async () => null,
      setting_set,
    });
    renderOffer(ipc);
    expect(await screen.findByText(/did not close cleanly/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }));
    await waitFor(() =>
      expect(setting_set).toHaveBeenCalledWith({
        key: 'app.hardwareAcceleration',
        valueJson: 'false',
      }),
    );
    expect(await screen.findByText(/Restart BookSmith to apply this/)).toBeTruthy();
  });

  it('shows nothing and changes no setting after a clean session or when acceleration is already off', async () => {
    const setting_set = vi.fn();
    renderOffer(fakeIpc({ diag_safe_mode_hint: async () => false, setting_set }));
    renderOffer(
      fakeIpc({
        diag_safe_mode_hint: async () => true,
        setting_get: async () => ({ key: 'k', value_json: 'false', updated_at: 't' }),
        setting_set,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/did not close cleanly/)).toBeNull();
    expect(setting_set).not.toHaveBeenCalled();
  });
});
