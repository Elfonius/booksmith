// @vitest-environment jsdom
/**
 * Settings full screen: tabs, instantly applied theme/language/reading preferences,
 * reading preferences being written to the storage keys shared with the reader,
 * the data section and about.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../i18n';
import { createMockIpc, type CallArgs, type CallMap, type Ipc, type ProviderProfile } from '../ipc';
import { SlotProvider, useSlotTargets } from '../shell/slots';
import { ToastProvider } from '../shell/ui';
import { Settings, settingsTabFrom } from './Settings';

/** Style file source (no `@types/node`: built-in modules via `process.getBuiltinModule`, see Sidebar.test.tsx). */
function readStyle(name: string): string {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const fs = proc?.getBuiltinModule?.('node:fs') as
    { readFileSync(path: string, encoding: 'utf8'): string } | undefined;
  const url = proc?.getBuiltinModule?.('node:url') as
    { fileURLToPath(url: string): string } | undefined;
  const path = proc?.getBuiltinModule?.('node:path') as
    { dirname(path: string): string; join(...parts: string[]): string } | undefined;
  if (fs === undefined || url === undefined || path === undefined) {
    throw new Error('Node yerleşik modülleri okunamadı (Node >= 22.3 gerekir)');
  }
  return fs.readFileSync(
    path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..', 'styles', name),
    'utf8',
  );
}

function TopbarTarget(): ReactNode {
  const { setTopbar } = useSlotTargets();
  return <div ref={setTopbar} />;
}

function setup(overrides: Partial<Parameters<typeof Settings>[0]> = {}) {
  const ipc =
    overrides.ipc ??
    createMockIpc({
      appInfo: { name: 'BookSmith', version: '0.9.1', platform: 'windows' },
    });
  const props = {
    ipc,
    theme: 'smithy-day' as const,
    language: 'en' as const,
    reading: 'auto' as const,
    onTheme: vi.fn(),
    onLanguage: vi.fn(),
    onReading: vi.fn(),
    ...overrides,
  };
  const view = render(
    <SlotProvider>
      <ToastProvider>
        <TopbarTarget />
        <Settings {...props} />
      </ToastProvider>
    </SlotProvider>,
  );
  return { ...view, props };
}

/** A wrapper that rejects only one command with a synthetic IPC error. */
function failOn(ipc: Ipc, command: keyof CallMap, code: string): Ipc {
  return {
    ...ipc,
    async call<K extends keyof CallMap>(
      name: K,
      ...args: CallArgs<K>
    ): Promise<CallMap[K]['result']> {
      if (name === command) throw { code, message: 'synthetic failure' };
      return ipc.call(name, ...args);
    },
  };
}

const LOCAL_PROFILE: ProviderProfile = {
  id: 'local',
  label: 'Local model',
  family: 'openai_compatible',
  base_url: 'http://127.0.0.1:11434/v1',
  model: 'sample-model',
  timeout_secs: 30,
};

const SECRET = 'sk-synthetic-APP-1234abcd';

async function seedProvider(
  ipc: Ipc,
  profile: ProviderProfile,
  options: { key?: string; enabled?: boolean } = {},
): Promise<void> {
  await ipc.call('ai_provider_save', { profile });
  if (options.key !== undefined) {
    await ipc.call('ai_key_set', { providerId: profile.id, key: options.key });
  }
  if (options.enabled === true) {
    await ipc.call('ai_enabled_set', { enabled: true });
  }
}

function openCirak(overrides: Partial<Parameters<typeof Settings>[0]> = {}) {
  window.history.replaceState(null, '', '/?view=settings&tab=cirak');
  return setup(overrides);
}

function tab(name: string): HTMLElement {
  return screen.getByRole('tab', { name });
}

beforeEach(() => {
  setLanguage('en');
  window.localStorage.clear();
  window.history.replaceState(null, '', '/?view=settings');
});

afterEach(() => {
  cleanup();
  setLanguage('en');
});

describe('settingsTabFrom', () => {
  it('bilinmeyen sekme Görünüm olur', () => {
    expect(settingsTabFrom('data')).toBe('data');
    expect(settingsTabFrom('nope')).toBe('appearance');
    expect(settingsTabFrom(null)).toBe('appearance');
  });
});

describe('Settings', () => {
  it('altı sekme; seçilen sekme adrese yazılır ve ok tuşları gezinir', () => {
    setup();
    const names = screen.getAllByRole('tab').map((node) => node.textContent);
    expect(names).toEqual([
      'Appearance',
      'Language',
      'Reading',
      'Data & backup',
      'Apprentice',
      'About',
    ]);
    expect(tab('Appearance').getAttribute('aria-selected')).toBe('true');

    fireEvent.click(tab('Reading'));
    expect(tab('Reading').getAttribute('aria-selected')).toBe('true');
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('reading');

    fireEvent.keyDown(tab('Reading'), { key: 'ArrowDown' });
    expect(tab('Data & backup').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tab('Data & backup'), { key: 'End' });
    expect(tab('About').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tab('About'), { key: 'Home' });
    expect(tab('Appearance').getAttribute('aria-selected')).toBe('true');
  });

  it('adresteki ?tab= ile açılır', () => {
    window.history.replaceState(null, '', '/?view=settings&tab=language');
    setup();
    expect(tab('Language').getAttribute('aria-selected')).toBe('true');
  });

  it('tema ve okuma teması kartları anında seçilir', () => {
    const { props } = setup();
    const themes = within(screen.getByRole('radiogroup', { name: 'App theme' }));
    expect(themes.getAllByRole('radio')).toHaveLength(4);
    fireEvent.click(themes.getByRole('radio', { name: /Minimal · Dark/ }));
    expect(props.onTheme).toHaveBeenCalledWith('minimal-dark');

    const rts = within(screen.getByRole('radiogroup', { name: 'Reading theme' }));
    expect(rts.getAllByRole('radio')).toHaveLength(6);
    fireEvent.click(rts.getByRole('radio', { name: 'Sepia' }));
    expect(props.onReading).toHaveBeenCalledWith('sepia');
  });

  it('dil kartları anında seçilir; tarih ve sıralama örnekleri dile uyar', () => {
    window.history.replaceState(null, '', '/?view=settings&tab=language');
    const { props } = setup();
    fireEvent.click(screen.getByRole('radio', { name: 'Türkçe' }));
    expect(props.onLanguage).toHaveBeenCalledWith('tr');
    // Sample sort with Intl: does "Işık" come first in English? Only if all four words are visible.
    const sorted = screen.getByText('Sorted').nextElementSibling?.textContent ?? '';
    for (const word of ['Işık', 'Zeytin', 'Çay', 'Ağaç']) expect(sorted).toContain(word);
  });

  it('okuma sekmesi: sayfa düzeni, tekerlek ve sessiz okuma okuyucunun anahtarlarına yazılır', () => {
    window.history.replaceState(null, '', '/?view=settings&tab=reading');
    setup();

    // Defaults: continuous scroll, wheel scrolls, quiet reading off.
    const layout = within(screen.getByRole('radiogroup', { name: 'Page layout' }));
    expect(
      layout.getByRole('radio', { name: 'Continuous scroll' }).getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(layout.getByRole('radio', { name: 'Single page' }));
    expect(window.localStorage.getItem('bs.viewMode')).toBe('single');

    const wheel = within(screen.getByRole('radiogroup', { name: 'Mouse wheel' }));
    fireEvent.click(wheel.getByRole('radio', { name: 'Zoom' }));
    expect(window.localStorage.getItem('bs.wheelMode')).toBe('zoom');

    const quiet = screen.getByRole('switch', { name: 'Quiet reading' });
    const before = quiet.getAttribute('aria-checked');
    fireEvent.click(quiet);
    expect(quiet.getAttribute('aria-checked')).not.toBe(before);
    expect(window.localStorage.getItem('bs.quietReading')).toBe(before === 'true' ? 'off' : 'on');
  });

  it('okuma sekmesi: tek tuş kısayolları anahtarı (WCAG 2.1.4) okuyucunun anahtarına yazılır', () => {
    window.localStorage.removeItem('bs.reader.singleKeys');
    window.history.replaceState(null, '', '/?view=settings&tab=reading');
    setup();

    const singleKeys = screen.getByRole('switch', { name: 'Single-key shortcuts' });
    // Default on; when turned off the store the reader reads on every key becomes `off`.
    expect(singleKeys.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(singleKeys);
    expect(singleKeys.getAttribute('aria-checked')).toBe('false');
    expect(window.localStorage.getItem('bs.reader.singleKeys')).toBe('off');
    fireEvent.click(singleKeys);
    expect(window.localStorage.getItem('bs.reader.singleKeys')).toBe('on');
  });

  it('okuma sekmesi: metin düzeni hazır ayarları ve alanları Rust ayarına yazılır, önizleme anında döner (P-F)', async () => {
    window.history.replaceState(null, '', '/?view=settings&tab=reading');
    const ipc = createMockIpc();
    setup({ ipc });

    const presets = within(screen.getByRole('radiogroup', { name: 'Preset' }));
    expect(presets.getByRole('radio', { name: 'Balanced' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    const preview = (): HTMLElement =>
      document.querySelector('[data-bs-typo-preview] article') as HTMLElement;
    expect(preview().dataset.bsLines).toBe('normal');

    fireEvent.click(presets.getByRole('radio', { name: 'Relaxed' }));
    expect(preview().dataset.bsLines).toBe('relaxed');
    expect(preview().dataset.bsMeasure).toBe('narrow');
    expect(preview().dataset.bsMargin).toBe('wide');
    await waitFor(async () => {
      const row = await ipc.call('setting_get', { key: 'reader.typography.layout' });
      expect(JSON.parse(row?.value_json ?? '{}')).toMatchObject({
        preset: 'comfortable',
        lineSpacing: 'relaxed',
        measure: 'narrow',
        font: 'book',
        margin: 'wide',
      });
    });

    // When a single field changes the preset becomes "Custom" and the value is written.
    const fonts = within(screen.getByRole('radiogroup', { name: 'Typeface' }));
    // the book's own typeface is the default and its description is written when selected.
    expect(fonts.getAllByRole('radio')).toHaveLength(3);
    expect(fonts.getByRole('radio', { name: /Book.s own/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(preview().dataset.bsFont).toBe('book');
    expect(screen.getByText(/Uses the typeface the book itself carries/)).toBeTruthy();
    fireEvent.click(fonts.getByRole('radio', { name: 'Inter' }));
    expect(screen.queryByText(/Uses the typeface the book itself carries/)).toBeNull();
    expect(preview().dataset.bsFont).toBe('sans');
    expect(
      within(screen.getByRole('radiogroup', { name: 'Preset' }))
        .getByRole('radio', { name: 'Custom' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    await waitFor(async () => {
      const row = await ipc.call('setting_get', { key: 'reader.typography.layout' });
      expect(JSON.parse(row?.value_json ?? '{}')).toMatchObject({ preset: 'custom', font: 'sans' });
    });
    // The fixed-page hint is written.
    expect(screen.getByText(/PDF and comic pages keep their fixed layout/)).toBeTruthy();
  });

  it('veri sekmesi: dışa/içe aktarma ve yedek listesi bölümünü bağlar; veri klasörleri yazılıdır', async () => {
    window.history.replaceState(null, '', '/?view=settings&tab=data');
    setup();
    // In Smithy section headings (including the data section's own heading) are written in UPPERCASE in a single label language.
    expect(await screen.findByText('NOTES AND BACKUPS')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export notes…' })).toBeTruthy();
    expect(screen.getByText('WHERE YOUR DATA LIVES')).toBeTruthy();
    expect(screen.getByText('BookSmith makes no network requests by itself.')).toBeTruthy();
  });

  it('hakkında: sürüm app_info’dan, üç mühür, gerçek atıflar, nötr lisans cümlesi', async () => {
    window.history.replaceState(null, '', '/?view=settings&tab=about');
    setup();
    await waitFor(() => expect(screen.getByText('Version 0.9.1')).toBeTruthy());
    // License: BSL 1.1 summary (the old placeholder sentences are gone).
    expect(
      screen.getByText(/source-available under the Business Source License 1\.1/),
    ).toBeTruthy();
    expect(screen.queryByText('License: see the LICENSE file.')).toBeNull();
    expect(
      screen.queryByText('License information is in the LICENSE file in the repository.'),
    ).toBeNull();

    // Three seals: Local, Offline, Your data (sprite aria-hidden; text is readable).
    const seals = screen
      .getAllByRole('listitem')
      .filter((li) => li.classList.contains('bs-se-seal'));
    expect(
      seals.map((li) => li.querySelector('.bs-se-seal-img')?.getAttribute('data-seal')),
    ).toEqual(['local', 'offline', 'yours']);
    expect(screen.getByText('Local')).toBeTruthy();
    expect(screen.getByText('No network')).toBeTruthy();
    expect(screen.getByText('Your data')).toBeTruthy();

    // Credits: the real components in the repo and the typeface copyright lines.
    const table = screen.getByRole('table', { name: 'Built with' });
    for (const name of ['PDF.js', 'React', 'Tauri', 'SQLite', 'Inter', 'Source Serif 4', 'Tiny5']) {
      expect(within(table).getByRole('rowheader', { name })).toBeTruthy();
    }
    expect(within(table).getAllByText('SIL OFL 1.1')).toHaveLength(3);
    expect(within(table).getByText('© 2016 The Inter Project Authors')).toBeTruthy();
    // Generative AI art is honestly credited.
    expect(screen.getByText(/images made with an AI image tool/)).toBeTruthy();
  });

  it('hakkında: BSL tam metni uygulama içinde açılır, UnRAR bildirimi ve bileşenler çevrimdışı gömülü varlıktan görünür', async () => {
    window.history.replaceState(null, '', '/?view=settings&tab=about');
    setup();
    // The UnRAR notice is visible and the license text is included unmodified (the clause 2 paragraph).
    const unrar = await screen.findByRole('region', { name: 'UnRAR license text, scrollable' });
    expect(unrar.textContent).toContain('UnRAR source code may be used in any software to handle');
    expect(unrar.textContent).toContain('cannot be');
    expect(
      screen.getByText(/never to create them or to re-create the RAR compression algorithm/),
    ).toBeTruthy();

    // Component list: a scrollable, focusable region; the real components are listed.
    const list = screen.getByRole('region', { name: 'Components list, scrollable' });
    expect(list.getAttribute('tabindex')).toBe('0');
    for (const name of ['UnRAR', 'SQLite', 'react', 'pdfjs-dist', 'unrar_sys', 'Inter', 'Tiny5']) {
      expect(within(list).getByRole('rowheader', { name })).toBeTruthy();
    }
    expect(within(list).getByRole('columnheader', { name: 'Version' })).toBeTruthy();

    // License texts: a closed <details>; when opened the texts are built.
    const summary = screen.getByText(/^License texts \(/);
    expect(document.querySelectorAll('.bs-se-lic-t').length).toBe(0);
    const details = summary.closest('details');
    if (details === null) throw new Error('details yok');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await waitFor(() =>
      expect(document.querySelectorAll('.bs-se-lic-t').length).toBeGreaterThan(50),
    );

    // Full license text: in-app window, the text of the root LICENSE.
    const read = screen.getByRole('button', { name: 'Read the full license' });
    await waitFor(() => expect((read as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(read);
    const box = await screen.findByRole('region', { name: 'BookSmith license text, scrollable' });
    expect(box.textContent).toContain('Business Source License 1.1');
    expect(box.textContent).toContain('Licensor:');
    expect(box.textContent).toContain('Change License:       Apache License, Version 2.0');
    expect(box.getAttribute('lang')).toBe('en');
  });

  it('hakkında TR: mühürler, atıflar ve lisans cümlesi çevrilir', async () => {
    setLanguage('tr');
    window.history.replaceState(null, '', '/?view=settings&tab=about');
    setup({ language: 'tr' });
    await waitFor(() => expect(screen.getByText('Sürüm 0.9.1')).toBeTruthy());
    expect(screen.getByText(/Business Source License 1\.1 ile kaynağı açık/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tam lisans metnini oku' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'ÜÇÜNCÜ TARAF LİSANSLARI' })).toBeTruthy();
    expect(
      await screen.findByRole('region', { name: 'UnRAR lisans metni, kaydırılabilir' }),
    ).toBeTruthy();
    expect(screen.getByText('Ağsız')).toBeTruthy();
    expect(screen.getByText('Verin senin')).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Şunlarla yapıldı' })).toBeTruthy();
    setLanguage('en');
  });

  it('Türkçe arayüz: sekmeler çevrilir', () => {
    setLanguage('tr');
    setup({ language: 'tr' });
    expect(screen.getAllByRole('tab').map((node) => node.textContent)).toEqual([
      'Görünüm',
      'Dil',
      'Okuma',
      'Veri ve yedek',
      'Çırak',
      'Hakkında',
    ]);
    setLanguage('en');
  });

  it('Çırak sekmesi: defter sabit, anlam araması satırı yok (ADR-040), çırak gerçek anahtar', async () => {
    const { props } = openCirak();

    expect(screen.getByRole('heading', { name: 'SWITCHES' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'APPRENTICE' })).toBeNull();
    expect(screen.getAllByRole('heading', { name: 'Apprentice' })).toHaveLength(1);

    const notebook = await screen.findByRole('switch', { name: 'Notebook' });
    expect(notebook.getAttribute('aria-checked')).toBe('true');
    expect(notebook.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(notebook);
    expect(notebook.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/The notebook is the local memory/)).toBeTruthy();

    // an unimplemented feature is not shown; there is no "Local semantic search" row.
    expect(screen.queryByRole('switch', { name: /semantic/i })).toBeNull();
    expect(screen.queryByText(/Not in this version/)).toBeNull();

    const apprentice = screen.getByRole('switch', { name: 'Apprentice (AI)' });
    expect(apprentice.getAttribute('aria-checked')).toBe('false');
    expect(apprentice.getAttribute('aria-disabled')).toBeNull();
    expect(screen.getByText('While off, no network call is made.')).toBeTruthy();

    fireEvent.click(apprentice);
    await waitFor(() => expect(apprentice.getAttribute('aria-checked')).toBe('true'));
    expect(
      screen.getByText('Connects only to the provider you choose; nothing is sent automatically.'),
    ).toBeTruthy();
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a provider' })).toBeTruthy();
    expect(screen.queryByText('New provider')).toBeNull();

    const setting = await props.ipc.call('setting_get', { key: 'apprentice.enabled' });
    expect(setting?.value_json).toBe('true');

    expect(screen.getByText('The notebook stays on this computer.')).toBeTruthy();
    expect(screen.getByText('No network calls while the apprentice is off.')).toBeTruthy();
    expect(
      screen.getByText('Your key stays in Windows Credential Manager, on this computer.'),
    ).toBeTruthy();
    expect(screen.getByText('Nothing is sent automatically.')).toBeTruthy();
  });

  it('Çırak maskotu: kapalıyken uyur (açana kadar ağa istek gitmez), açıkken el sallar', async () => {
    const ipc = createMockIpc();
    const { container } = openCirak({ ipc });

    const apprentice = await screen.findByRole('switch', { name: 'Apprentice (AI)' });
    const card = (): HTMLElement => container.querySelector('.bs-mascot-card') as HTMLElement;
    expect(card().querySelector('.bs-mascot')?.getAttribute('data-pose')).toBe('sleeping');
    expect(card().querySelector('.bs-mascot')?.getAttribute('aria-hidden')).toBe('true');
    expect(
      screen.getByText(
        'The Apprentice is asleep. Nothing goes to the network until you turn it on.',
      ),
    ).toBeTruthy();

    fireEvent.click(apprentice);
    await waitFor(() =>
      expect(card().querySelector('.bs-mascot')?.getAttribute('data-pose')).toBe('waving'),
    );
    expect(screen.getByText(/awake and waiting for your call/)).toBeTruthy();
  });

  it('Çırak kapalıyken sağlayıcı bölümü ve formu gizlidir; açılınca liste görünür', async () => {
    const ipc = createMockIpc();
    await seedProvider(ipc, LOCAL_PROFILE, { key: SECRET });
    openCirak({ ipc });

    const apprentice = await screen.findByRole('switch', { name: 'Apprentice (AI)' });
    expect(screen.queryByRole('heading', { name: /providers/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a provider' })).toBeNull();

    fireEvent.click(apprentice);
    expect(await screen.findByRole('heading', { name: /providers/i })).toBeTruthy();
    expect(await screen.findByText('Local model')).toBeTruthy();
    // Turning it on does not open the provider form on its own.
    expect(screen.queryByText('New provider')).toBeNull();
  });

  it('Çırak kapalıyken "Modelleri getir" görünmez ve model listesi çağrısı yapılmaz', async () => {
    const base = createMockIpc();
    await seedProvider(base, LOCAL_PROFILE, { key: SECRET });
    let modelCalls = 0;
    const ipc: Ipc = {
      ...base,
      async call<K extends keyof CallMap>(
        name: K,
        ...args: CallArgs<K>
      ): Promise<CallMap[K]['result']> {
        if (name === 'ai_models_list') modelCalls += 1;
        return base.call(name, ...args);
      },
    };
    openCirak({ ipc });
    expect(await screen.findByText('While off, no network call is made.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Fetch models' })).toBeNull();
    expect(modelCalls).toBe(0);
  });

  it('sağlayıcı kartları ad, aile, adres/model, anahtar ve ağ sınıfı rozetini gösterir', async () => {
    const ipc = createMockIpc();
    await seedProvider(ipc, LOCAL_PROFILE, { key: SECRET, enabled: true });
    await seedProvider(
      ipc,
      {
        id: 'lan',
        label: 'Home server',
        family: 'anthropic',
        base_url: 'http://192.168.1.20:8000/v1',
        model: 'lan-model',
        timeout_secs: 30,
      },
      { enabled: true },
    );
    await seedProvider(
      ipc,
      {
        id: 'cloud',
        label: 'Cloud provider',
        family: 'gemini',
        base_url: '',
        model: 'cloud-model',
        timeout_secs: 30,
      },
      { enabled: true },
    );
    openCirak({ ipc });

    const list = await screen.findByRole('list', { name: 'Providers' });
    expect(within(list).getByText('Local model')).toBeTruthy();
    expect(within(list).getByText('OpenAI-compatible · sample-model')).toBeTruthy();
    expect(within(list).getByText('http://127.0.0.1:11434/v1')).toBeTruthy();
    expect(within(list).getByText('Key saved ••••abcd')).toBeTruthy();
    expect(within(list).getByText('Local')).toBeTruthy();

    expect(within(list).getByText('Home server')).toBeTruthy();
    expect(within(list).getByText('Anthropic · lan-model')).toBeTruthy();
    expect(within(list).getByText('http://192.168.1.20:8000/v1')).toBeTruthy();
    expect(within(list).getByText('Local network')).toBeTruthy();
    expect(within(list).getAllByText('No key')).toHaveLength(2);

    expect(within(list).getByText('Cloud provider')).toBeTruthy();
    expect(within(list).getByText('Google Gemini · cloud-model')).toBeTruthy();
    expect(within(list).getByText('https://generativelanguage.googleapis.com')).toBeTruthy();
    expect(within(list).getByText('Cloud')).toBeTruthy();
    expect(screen.queryByText(SECRET)).toBeNull();
  });

  it('Demirhane’de ikincil düğmeler çerçevesiz düz metin kalmaz: plaka biçimi (gerçek exe bulgusu)', async () => {
    const ipc = createMockIpc();
    await seedProvider(ipc, LOCAL_PROFILE, { key: SECRET, enabled: true });
    openCirak({ ipc });

    const edit = await screen.findByRole('button', { name: 'Edit' });
    expect(edit.classList.contains('bs-btn-plate')).toBe(true);
    const add = screen.getByRole('button', { name: 'Add a provider' });
    expect(add.classList.contains('bs-btn-plate')).toBe(true);

    fireEvent.click(edit);
    await screen.findByText('Edit provider');
    for (const name of ['Remove key', 'Test connection', 'Delete']) {
      const button = screen.getByRole('button', { name });
      expect(button.classList.contains('bs-btn-plate'), name).toBe(true);
    }
    // The red of the Delete button beats the `.bs-btn` color (double-class specificity).
    const css = readStyle('settings.css');
    expect(css).toContain('.bs-btn.bs-se-danger {');
    expect(screen.getByRole('button', { name: 'Delete' }).classList.contains('bs-se-danger')).toBe(
      true,
    );
    // The primary Save carries its own frame; Cancel is deliberately quiet.
    expect(screen.getByRole('button', { name: 'Save' }).classList.contains('bs-btn-primary')).toBe(
      true,
    );
    expect(screen.getByRole('button', { name: 'Cancel' }).classList.contains('bs-btn-quiet')).toBe(
      true,
    );
  });

  it('alan içindeki ikincil düğme alan genişliğine yayılmaz (Anahtarı kaldır ortalanmış görünüyordu)', () => {
    const css = readStyle('settings.css');
    const start = css.indexOf('.bs-se-field > .bs-btn {');
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).toContain('align-self: flex-start');
  });

  it('URL ilkesi hatasını anlaşılır metinle gösterir; ham gövde yok', async () => {
    const ipc = createMockIpc();
    await ipc.call('ai_enabled_set', { enabled: true });
    openCirak({ ipc });
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a provider' }));
    fireEvent.click(screen.getByRole('radio', { name: /Other/ }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Cloud draft' } });
    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'http://api.example.com/v1' },
    });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'sample-model' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'This address is not allowed. Use https, or a local or private-network address.',
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('The network gate blocked this request.');
  });

  it('form doğrular, kaydeder; anahtar maskelenir, alan temizlenir ve DOM’da geri görünmez', async () => {
    const ipc = createMockIpc();
    await ipc.call('ai_enabled_set', { enabled: true });
    const { props } = openCirak({ ipc });
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a provider' }));
    expect(await screen.findByText('Connect a provider')).toBeTruthy();
    // Until a preset is selected there is no Save/Try; only the cards and Cancel.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: /Other/ }));
    // The name fills from the preset; if emptied, with Advanced open an error appears and focus goes to the field.
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('My provider');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Give the provider a name.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Local model' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('An OpenAI-compatible provider needs a base URL.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'http://127.0.0.1:11434/v1' },
    });
    // On a local address the key field is hidden; it opens if needed.
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect(screen.getByText('A server on this computer needs no key.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'My server needs a key' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Type the model name.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'sample-model' } });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: SECRET } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Provider saved.')).toBeTruthy();
    expect(await screen.findByText('Key saved ••••abcd')).toBeTruthy();
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);

    const saved = await props.ipc.call('ai_provider_list');
    expect(saved).toHaveLength(1);
    expect(saved[0]?.key).toEqual({ present: true, masked: '••••abcd' });
    expect(JSON.stringify(saved)).not.toContain('synthetic');
  });

  it('ilk görünüm yalnız hazır ayar kartları + anahtar; ayrıntılar Gelişmiş içinde, bulut/yerel doğru dolar', async () => {
    const ipc = createMockIpc();
    await ipc.call('ai_enabled_set', { enabled: true });
    openCirak({ ipc });
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a provider' }));

    const group = screen.getByRole('radiogroup', { name: 'Which provider do you use?' });
    expect(
      within(group)
        .getAllByRole('radio')
        .map((node) => node.getAttribute('data-value')),
    ).toEqual([
      'openai',
      'anthropic',
      'gemini',
      'openrouter',
      'deepseek',
      'opencode-go',
      'ollama',
      'lmstudio',
      'custom',
    ]);
    // A preset does not go to the network on its own: no provider record exists at this point.
    expect(await ipc.call('ai_provider_list')).toHaveLength(0);

    // Cloud: the address and suggested model fill in, the key field is visible, Advanced is closed.
    fireEvent.click(within(group).getByRole('radio', { name: /^OpenAI/ }));
    const details = document.querySelector('details.bs-se-adv') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://api.openai.com/v1',
    );
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('gpt-4o-mini');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('OpenAI');

    // The Anthropic preset also suggests an editable current model name.
    fireEvent.click(within(group).getByRole('radio', { name: /^Anthropic/ }));
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('claude-haiku-5-5');
    fireEvent.click(within(group).getByRole('radio', { name: /^OpenAI/ }));

    expect(screen.getByLabelText('API key')).toBeTruthy();
    expect(screen.getByText(/Paste your key below/)).toBeTruthy();

    // Local: no key field, since the model is empty Advanced opens on its own.
    fireEvent.click(within(group).getByRole('radio', { name: /^Ollama/ }));
    expect(details.open).toBe(true);
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'http://127.0.0.1:11434/v1',
    );
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/It runs on your computer/)).toBeTruthy();

    // If a test is tried without a model it errors and focus goes to the model field.
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(screen.getByText('Type the model name.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Model')));
    expect(await ipc.call('ai_provider_list')).toHaveLength(0);

    // Arrow keys navigate between cards and select.
    const ollama = within(group).getByRole('radio', { name: /^Ollama/ });
    ollama.focus();
    fireEvent.keyDown(ollama, { key: 'ArrowRight' });
    expect(
      within(group)
        .getByRole('radio', { name: /^LM Studio/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('hazır ayar → anahtar → bağlantıyı dene: profil kaydedilir, anahtar alanı temizlenir ve gösterilmez', async () => {
    const ipc = createMockIpc();
    await ipc.call('ai_enabled_set', { enabled: true });
    openCirak({ ipc });
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a provider' }));
    fireEvent.click(screen.getByRole('radio', { name: /^DeepSeek/ }));
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: SECRET } });
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(
      await screen.findByText('Connected. deepseek-chat answered from a Cloud address.'),
    ).toBeTruthy();
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
    expect((await screen.findAllByText('Key saved ••••abcd')).length).toBeGreaterThan(0);
    const saved = await ipc.call('ai_provider_list');
    expect(saved).toHaveLength(1);
    expect(saved[0]?.profile).toMatchObject({
      label: 'DeepSeek',
      family: 'openai_compatible',
      base_url: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    });
    expect(saved[0]?.key).toEqual({ present: true, masked: '••••abcd' });
  });

  it('OpenCode Go ön ayarı doğru tabanı doldurur; modeller getirilir, aranır ve seçilir', async () => {
    const ipc = createMockIpc();
    await ipc.call('ai_enabled_set', { enabled: true });
    openCirak({ ipc });
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a provider' }));
    fireEvent.click(screen.getByRole('radio', { name: /^OpenCode Go/ }));

    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://opencode.ai/inference/go/v1',
    );
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('OpenCode Go');
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('deepseek-v4-pro');

    fireEvent.click(screen.getByRole('button', { name: 'Fetch models' }));
    expect(await screen.findByText('2 models loaded.')).toBeTruthy();
    const combobox = screen.getByRole('combobox', { name: 'Model' });
    fireEvent.focus(combobox);
    fireEvent.change(combobox, { target: { value: 'sample-model-b' } });
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    fireEvent.keyDown(combobox, { key: 'Enter' });
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('sample-model-b');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Provider saved.')).toBeTruthy();
    const saved = (await ipc.call('ai_provider_list'))[0];
    expect(saved?.profile).toMatchObject({
      label: 'OpenCode Go',
      family: 'openai_compatible',
      base_url: 'https://opencode.ai/inference/go/v1',
      model: 'sample-model-b',
    });
  });

  it('OpenCode Go ön ayarında kullanıcı Anthropic biçimini seçip kaydedebilir', async () => {
    const ipc = createMockIpc();
    await ipc.call('ai_enabled_set', { enabled: true });
    openCirak({ ipc });
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a provider' }));
    fireEvent.click(screen.getByRole('radio', { name: /^OpenCode Go/ }));

    const formatGroup = screen.getByRole('radiogroup', { name: 'API format' });
    expect(
      within(formatGroup)
        .getByRole('radio', { name: 'OpenAI-compatible' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(within(formatGroup).getByRole('radio', { name: 'Anthropic format' }));
    expect(
      within(formatGroup)
        .getByRole('radio', { name: 'Anthropic format' })
        .getAttribute('aria-checked'),
    ).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Provider saved.')).toBeTruthy();
    const saved = (await ipc.call('ai_provider_list'))[0];
    expect(saved?.profile).toMatchObject({
      label: 'OpenCode Go',
      family: 'anthropic',
      base_url: 'https://opencode.ai/inference/go/v1',
    });
  });

  it('model listesi hatası HTTP durumunu ve sağlayıcı metnini gösterir; anahtar sızmaz', async () => {
    const base = createMockIpc();
    await seedProvider(base, LOCAL_PROFILE, { key: SECRET, enabled: true });
    const ipc: Ipc = {
      ...base,
      async call<K extends keyof CallMap>(
        name: K,
        ...args: CallArgs<K>
      ): Promise<CallMap[K]['result']> {
        if (name === 'ai_models_list') {
          throw {
            code: 'ai-bad-request',
            message: 'synthetic failure',
            detail: 'HTTP 404: model not found',
          };
        }
        return base.call(name, ...args);
      },
    };
    openCirak({ ipc });
    expect(await screen.findByText('Local model')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByText('Edit provider')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fetch models' }));

    expect(
      await screen.findByText(
        'The provider did not accept the request. Check the model name and the address.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('HTTP 404: model not found')).toBeTruthy();
    expect(document.body.textContent).not.toContain('synthetic');
  });

  it('bağlantı testi hatası da HTTP durumu ve sağlayıcı metnini gösterir', async () => {
    const base = createMockIpc();
    await seedProvider(base, LOCAL_PROFILE, { key: SECRET, enabled: true });
    const ipc: Ipc = {
      ...base,
      async call<K extends keyof CallMap>(
        name: K,
        ...args: CallArgs<K>
      ): Promise<CallMap[K]['result']> {
        if (name === 'ai_test_connection') {
          throw {
            code: 'ai-bad-request',
            message: 'synthetic failure',
            detail: 'HTTP 400: Unsupported parameter: max_tokens',
          };
        }
        return base.call(name, ...args);
      },
    };
    openCirak({ ipc });
    expect(await screen.findByText('Local model')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByText('Edit provider')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(
      await screen.findByText(
        'The provider did not accept the request. Check the model name and the address.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('HTTP 400: Unsupported parameter: max_tokens')).toBeTruthy();
  });

  it('Çırak formu TR: hazır ayar soruları ve Gelişmiş çevrilir', async () => {
    setLanguage('tr');
    const ipc = createMockIpc();
    await ipc.call('ai_enabled_set', { enabled: true });
    openCirak({ ipc, language: 'tr' });
    expect(await screen.findByText('Çırağının bir sağlayıcıya ihtiyacı var.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sağlayıcı ekle' }));
    const group = screen.getByRole('radiogroup', { name: 'Hangi sağlayıcıyı kullanıyorsun?' });
    fireEvent.click(within(group).getByRole('radio', { name: /^Ollama/ }));
    expect(screen.getByText('Gelişmiş')).toBeTruthy();
    expect(screen.getByText('Bu bilgisayardaki bir sunucu anahtar gerektirmez.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sunucum anahtar istiyor' })).toBeTruthy();
    setLanguage('en');
  });

  it('bağlantı testi başarıyı sakin dille gösterir; yalnız tıklanınca çağrılır', async () => {
    const ipc = createMockIpc();
    await seedProvider(ipc, LOCAL_PROFILE, { key: SECRET, enabled: true });
    openCirak({ ipc });

    expect(await screen.findByText('Local model')).toBeTruthy();
    expect(screen.queryByText(/^Connected\./)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByText('Edit provider')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(
      await screen.findByText('Connected. sample-model answered from a Local address.'),
    ).toBeTruthy();
  });

  it('bağlantı testi anahtar reddini errorKey metniyle gösterir', async () => {
    const base = createMockIpc();
    await seedProvider(base, LOCAL_PROFILE, { key: SECRET, enabled: true });
    const ipc = failOn(base, 'ai_test_connection', 'ai-auth');
    openCirak({ ipc });

    expect(await screen.findByText('Local model')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByText('Edit provider')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(await screen.findByText('The provider did not accept the API key.')).toBeTruthy();
  });

  it('anahtarı kaldırır; maskeli durum kaybolur ve komut anahtarı siler', async () => {
    const ipc = createMockIpc();
    await seedProvider(ipc, LOCAL_PROFILE, { key: SECRET, enabled: true });
    openCirak({ ipc });

    expect(await screen.findByText('Local model')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByText('Edit provider')).toBeTruthy();
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));

    expect(await screen.findByText('Key removed.')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText('No key').length).toBeGreaterThan(0));
    expect(await ipc.call('ai_key_status', { providerId: 'local' })).toEqual({
      present: false,
      masked: null,
    });
  });

  it('silme onay ister; anahtarı da sildiğini söyler ve profili kaldırır', async () => {
    const ipc = createMockIpc();
    await seedProvider(ipc, LOCAL_PROFILE, { key: SECRET, enabled: true });
    openCirak({ ipc });

    expect(await screen.findByText('Local model')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByText('Edit provider')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/also deletes the saved key for Local model/)).toBeTruthy();
    // The destructive action uses the existing danger color, not the orange primary; the first focus is on Cancel.
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(confirm.classList.contains('bs-btn-primary')).toBe(false);
    expect(confirm.classList.contains('bs-se-danger')).toBe(true);
    // The dialog gives the first focus in its own requestAnimationFrame (ui.tsx); `findByRole` may
    // return before the frame, so focus is awaited (`body` was seen on slow CI).
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(confirm);

    await waitFor(async () => {
      expect(await ipc.call('ai_provider_list')).toHaveLength(0);
    });
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    await expect(ipc.call('ai_key_status', { providerId: 'local' })).rejects.toMatchObject({
      code: 'ai-no-provider',
    });
  });

  it('onaydan sonra diyalog kapanır ve ai_provider_delete bir kez çağrılır', async () => {
    const base = createMockIpc();
    await seedProvider(base, LOCAL_PROFILE, { key: SECRET, enabled: true });
    let deletes = 0;
    const ipc: Ipc = {
      ...base,
      async call<K extends keyof CallMap>(
        name: K,
        ...args: CallArgs<K>
      ): Promise<CallMap[K]['result']> {
        if (name === 'ai_provider_delete') deletes += 1;
        return base.call(name, ...args);
      },
    };
    openCirak({ ipc });

    expect(await screen.findByText('Local model')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByText('Edit provider')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(deletes).toBe(1);
    });
    expect(await screen.findByText('Your Apprentice needs a provider.')).toBeTruthy();
    // A close/delete race must not produce a second delete call.
    expect(deletes).toBe(1);
  });

  it('yükleme hatasında yeniden dene gösterir; yeniden denemek ayarları getirir', async () => {
    const base = createMockIpc();
    let failing = true;
    const ipc: Ipc = {
      ...base,
      async call<K extends keyof CallMap>(
        name: K,
        ...args: CallArgs<K>
      ): Promise<CallMap[K]['result']> {
        if (failing && name === 'setting_get') {
          throw { code: 'internal', message: 'synthetic failure' };
        }
        return base.call(name, ...args);
      },
    };
    openCirak({ ipc });

    expect(await screen.findByText('The Apprentice settings could not be loaded.')).toBeTruthy();
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('switch', { name: 'Notebook' })).toBeTruthy();
  });

  it('Çırak sekmesi TR: anahtarlar, sağlayıcı kartı, rozet ve gizlilik metni çevrilir', async () => {
    setLanguage('tr');
    const ipc = createMockIpc();
    await seedProvider(ipc, LOCAL_PROFILE, { key: SECRET, enabled: true });
    openCirak({ ipc, language: 'tr' });

    expect(await screen.findByRole('heading', { name: /SAĞLAYICILAR/ })).toBeTruthy();
    expect(screen.getByText('Local model')).toBeTruthy();
    expect(screen.getByText('Anahtar kayıtlı ••••abcd')).toBeTruthy();
    expect(screen.getByText('Yerel')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Düzenle' }));
    expect(await screen.findByText('Sağlayıcıyı düzenle')).toBeTruthy();
    expect(screen.getByText('Anahtarı kaldır')).toBeTruthy();
    expect(
      screen.getByText('Yalnız seçtiğin sağlayıcıya bağlanır; hiçbir şey otomatik gönderilmez.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Anahtarın Windows Kimlik Bilgisi Yöneticisi’nde, bu bilgisayarda kalır.'),
    ).toBeTruthy();
    expect(screen.getByText('Hiçbir şey otomatik gönderilmez.')).toBeTruthy();
    setLanguage('en');
  });
});

describe('Settings: hardware acceleration and diagnostics', () => {
  beforeEach(() => setLanguage('en'));
  afterEach(() => {
    cleanup();
    setLanguage('en');
  });

  it('hardware_acceleration_defaults_on_writes_the_setting_and_asks_for_a_restart', async () => {
    const ipc = createMockIpc();
    setup({ ipc });
    const toggle = await screen.findByRole('switch', { name: 'Use hardware acceleration' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText('Restart BookSmith to apply this change.')).toBeNull();
    fireEvent.click(toggle);
    await waitFor(async () =>
      expect((await ipc.call('setting_get', { key: 'app.hardwareAcceleration' }))?.value_json).toBe(
        'false',
      ),
    );
    expect(await screen.findByText('Restart BookSmith to apply this change.')).toBeTruthy();
    expect(
      screen
        .getByRole('switch', { name: 'Use hardware acceleration' })
        .getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('copy_diagnostics_puts_the_report_on_the_clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const ipc = createMockIpc();
    setup({ ipc });
    fireEvent.click(tab('About'));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0]?.[0]);
    expect(text).toContain('Hardware acceleration setting: on');
    expect(text).toContain('DPR:');
    expect(await screen.findByText('Diagnostics copied.')).toBeTruthy();
  });
});

describe('Ayarlar > Görünüm: Atölye hayatı ve ortam sesi (ADR-046)', () => {
  beforeEach(() => setLanguage('en'));
  afterEach(() => {
    cleanup();
    setLanguage('en');
  });

  it('workshop_life_defaults_on_and_the_switch_writes_workshop_enabled', async () => {
    const ipc = createMockIpc();
    setup({ ipc });
    const toggle = await screen.findByRole('switch', {
      name: 'Show quotes and the Forged section',
    });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(async () =>
      expect((await ipc.call('setting_get', { key: 'workshop.enabled' }))?.value_json).toBe(
        'false',
      ),
    );
    expect(
      screen
        .getByRole('switch', { name: 'Show quotes and the Forged section' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    fireEvent.click(screen.getByRole('switch', { name: 'Show quotes and the Forged section' }));
    await waitFor(async () =>
      expect((await ipc.call('setting_get', { key: 'workshop.enabled' }))?.value_json).toBe('true'),
    );
  });

  it('shows_the_saved_off_state_on_open', async () => {
    const ipc = createMockIpc();
    await ipc.call('setting_set', { key: 'workshop.enabled', valueJson: 'false' });
    setup({ ipc });
    await waitFor(() =>
      expect(
        screen
          .getByRole('switch', { name: 'Show quotes and the Forged section' })
          .getAttribute('aria-checked'),
      ).toBe('false'),
    );
  });

  it('a_failed_write_puts_the_switch_back', async () => {
    const real = createMockIpc();
    const ipc: Ipc = {
      ...real,
      call: (async (name: keyof CallMap, ...args: unknown[]) => {
        if (name === 'setting_set') throw new Error('disk full');
        return (real.call as (n: keyof CallMap, ...a: unknown[]) => Promise<unknown>)(
          name,
          ...args,
        );
      }) as Ipc['call'],
    };
    setup({ ipc });
    const toggle = await screen.findByRole('switch', {
      name: 'Show quotes and the Forged section',
    });
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        screen
          .getByRole('switch', { name: 'Show quotes and the Forged section' })
          .getAttribute('aria-checked'),
      ).toBe('true'),
    );
  });

  it('has_an_ambient_sound_switch_that_starts_off', async () => {
    setup();
    const sound = await screen.findByRole('switch', { name: 'Play the forge sound' });
    expect(sound.getAttribute('aria-checked')).toBe('false');
    expect(
      screen.getByText(
        'Plays only after you turn it on; the hearth and piano layers can be chosen separately. Made on this device, no network.',
      ),
    ).toBeTruthy();
  });

  it('speaks_turkish', async () => {
    setLanguage('tr');
    setup({ language: 'tr' });
    expect(
      await screen.findByRole('switch', { name: 'Alıntıları ve Dövüldü bölümünü göster' }),
    ).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Ocak sesini çal' })).toBeTruthy();
  });
});

describe('Ayarlar > Görünüm: yinelenen başlık yok (denetim A6, bug #109)', () => {
  afterEach(() => {
    cleanup();
    setLanguage('en');
  });

  it.each(['en', 'tr'] as const)(
    'no_row_label_repeats_its_section_heading_%s',
    async (language) => {
      setLanguage(language);
      setup({ language });
      await screen.findAllByRole('switch');
      const headings = new Set(
        screen
          .getAllByRole('heading', { level: 3 })
          .map((h) => h.textContent?.toLocaleLowerCase(language)),
      );
      for (const toggle of screen.getAllByRole('switch')) {
        const label = toggle.getAttribute('aria-labelledby');
        const text = label === null ? '' : (document.getElementById(label)?.textContent ?? '');
        expect(headings.has(text.toLocaleLowerCase(language)), text).toBe(false);
      }
    },
  );
});
