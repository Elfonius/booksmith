// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../i18n';
import { HubTabs } from './HubTabs';
import { HUBS, NOTEBOOK_HUB, ROOM_HUB, hubOf } from './hubs';
import { NAV } from './Sidebar';
import type { Navigate } from './types';

afterEach(() => {
  cleanup();
  setLanguage('en');
  window.history.replaceState(null, '', '/');
});

describe('sekmeli ekran tablosu (ADR-058)', () => {
  it('Oda: Atölye + İstatistik; Defter: Notlar + Yer imleri + Defter sayfaları', () => {
    expect(ROOM_HUB.tabs.map((tab) => tab.view)).toEqual(['workshop', 'stats']);
    expect(NOTEBOOK_HUB.tabs.map((tab) => tab.view)).toEqual(['notes', 'bookmarks', 'notebook']);
  });

  it('yan menü öğesinin sekmeleri sekme tablosuyla birebir aynıdır (tek kaynak, ayrışamaz)', () => {
    for (const hub of HUBS) {
      const item = NAV.find((entry) => entry.key === hub.key);
      expect(item, hub.key).toBeDefined();
      const views = [item?.view, ...(item?.also ?? [])];
      expect(views).toEqual(hub.tabs.map((tab) => tab.view));
    }
  });

  it('hubOf sekmeli olmayan görünümler için null döner', () => {
    expect(hubOf('stats')?.key).toBe('room');
    expect(hubOf('bookmarks')?.key).toBe('notebook');
    expect(hubOf('library')).toBeNull();
    expect(hubOf('settings')).toBeNull();
  });
});

describe('HubTabs', () => {
  it('seçili sekme aria-selected; sekme adresleri kendi görünümüdür ve mock/tema korunur', () => {
    window.history.replaceState(null, '', '/?view=stats&mock=1&type=hl&theme=minimal-dark');
    render(<HubTabs hub={ROOM_HUB} view="stats" navigate={vi.fn()} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    expect(tabs.map((tab) => tab.getAttribute('tabindex'))).toEqual(['-1', '0']);
    expect(screen.getByRole('tablist', { name: 'Room sections' })).toBeTruthy();
    const href = new URLSearchParams(tabs[0]?.getAttribute('href') ?? '');
    expect(href.get('view')).toBe('workshop');
    expect(href.get('mock')).toBe('1');
    expect(href.get('theme')).toBe('minimal-dark');
    expect(href.has('type')).toBe(false);
  });

  it('tıklama sekmeye gider; seçili sekme tekrar gezinmez; Ctrl+tık tarayıcıya bırakılır', () => {
    const navigate: Navigate = vi.fn();
    render(<HubTabs hub={NOTEBOOK_HUB} view="notes" navigate={navigate} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Bookmarks' }));
    expect(navigate).toHaveBeenCalledWith('bookmarks');
    fireEvent.click(screen.getByRole('tab', { name: 'Notes & highlights' }));
    expect(navigate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Notebook pages' }), { ctrlKey: true });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('klavye: Sağ/Sol sarar, Home/End uçlara gider', () => {
    const navigate: Navigate = vi.fn();
    render(<HubTabs hub={NOTEBOOK_HUB} view="notes" navigate={navigate} />);
    const first = screen.getByRole('tab', { name: 'Notes & highlights' });
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(navigate).toHaveBeenLastCalledWith('bookmarks');
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(navigate).toHaveBeenLastCalledWith('notebook');
    fireEvent.keyDown(first, { key: 'End' });
    expect(navigate).toHaveBeenLastCalledWith('notebook');
    fireEvent.keyDown(first, { key: 'Home' });
    expect(navigate).toHaveBeenLastCalledWith('notes');
  });

  it('TR etiketleri gerçek çeviridir', () => {
    setLanguage('tr');
    render(<HubTabs hub={NOTEBOOK_HUB} view="notes" navigate={vi.fn()} />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Notlar ve vurgular',
      'Yer imleri',
      'Defter sayfaları',
    ]);
    expect(screen.getByRole('tablist', { name: 'Defter bölümleri' })).toBeTruthy();
  });
});
