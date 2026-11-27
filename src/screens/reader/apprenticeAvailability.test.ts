import { describe, expect, it } from 'vitest';

import { createMockIpc, type CallMap, type ProviderProfile } from '../../ipc';
import { apprenticeTabVisible, loadApprenticeAvailability } from './apprenticeAvailability';

const PROFILE: ProviderProfile = {
  id: 'local',
  label: 'Local test',
  family: 'openai_compatible',
  base_url: 'http://127.0.0.1:11434/v1',
  model: 'sample',
  timeout_secs: 30,
};

const AI_COMMANDS: readonly (keyof CallMap)[] = [
  'ai_provider_list',
  'ai_provider_save',
  'ai_provider_delete',
  'ai_key_set',
  'ai_key_clear',
  'ai_key_status',
  'ai_test_connection',
  'ai_complete',
  'ai_cancel',
];

describe('Çırak sekmesi görünürlüğü', () => {
  it('dört koşul birlikte doğruyken görünür', () => {
    expect(
      apprenticeTabVisible({
        enabled: true,
        providerCount: 1,
        pageTextSupported: true,
        kind: 'pdf',
      }),
    ).toBe(true);
    expect(
      apprenticeTabVisible({
        enabled: true,
        providerCount: 2,
        pageTextSupported: true,
        kind: 'epub',
      }),
    ).toBe(true);
  });

  it('ayar kapalıyken görünmez', () => {
    expect(
      apprenticeTabVisible({
        enabled: false,
        providerCount: 1,
        pageTextSupported: true,
        kind: 'pdf',
      }),
    ).toBe(false);
  });

  it('sağlayıcı yokken görünmez', () => {
    expect(
      apprenticeTabVisible({
        enabled: true,
        providerCount: 0,
        pageTextSupported: true,
        kind: 'pdf',
      }),
    ).toBe(false);
  });

  it('motor pageText sunmuyorsa ya da çizgiromansa görünmez', () => {
    expect(
      apprenticeTabVisible({
        enabled: true,
        providerCount: 1,
        pageTextSupported: false,
        kind: 'comic',
      }),
    ).toBe(false);
    expect(
      apprenticeTabVisible({
        enabled: true,
        providerCount: 1,
        pageTextSupported: true,
        kind: 'comic',
      }),
    ).toBe(false);
  });
});

describe('Çırak kaynak yüklemesi', () => {
  it('kapalıyken sağlayıcıları sormaz ve hiçbir ai_* çağrısı yapmaz', async () => {
    const ipc = createMockIpc();
    await expect(loadApprenticeAvailability(ipc)).resolves.toEqual({
      enabled: false,
      providers: [],
    });
    expect(ipc.callCount('setting_get')).toBe(1);
    for (const name of AI_COMMANDS) expect(ipc.callCount(name)).toBe(0);
  });

  it('açık ama sağlayıcı yokken sekmeyi gizler', async () => {
    const ipc = createMockIpc();
    await ipc.call('ai_enabled_set', { enabled: true });
    await expect(loadApprenticeAvailability(ipc)).resolves.toEqual({
      enabled: false,
      providers: [],
    });
    expect(ipc.callCount('ai_provider_list')).toBe(1);
  });

  it('açık ve sağlayıcı varken listeyi döner', async () => {
    const ipc = createMockIpc();
    await ipc.call('ai_provider_save', { profile: PROFILE });
    await ipc.call('ai_enabled_set', { enabled: true });
    const availability = await loadApprenticeAvailability(ipc);
    expect(availability.enabled).toBe(true);
    expect(availability.providers).toHaveLength(1);
    expect(availability.providers[0]?.profile.id).toBe('local');
    expect(ipc.callCount('ai_complete')).toBe(0);
  });
});
