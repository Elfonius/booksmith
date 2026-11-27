// @vitest-environment jsdom
// Pixel sprites and the animation preference: decorative, whole-multiple, first frame when
// Animations is off, stops while the tab is hidden, file paths match the generated `public/art`.

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ANIMATIONS_STORAGE_KEY,
  applyAnimations,
  initAnimations,
  readAnimations,
  writeAnimations,
} from './animations';
import {
  EmptySprite,
  SPRITE_CYCLE_MS,
  SPRITE_FRAMES,
  SPRITE_SRC,
  SpriteAnim,
  type EmptySpriteName,
} from './sprites';

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.animations;
});

describe('Animasyonlar tercihi', () => {
  it('varsayılan açık; yalnız on/off geçerli', () => {
    expect(readAnimations()).toBe(true);
    window.localStorage.setItem(ANIMATIONS_STORAGE_KEY, 'bozuk');
    expect(readAnimations()).toBe(true);
    window.localStorage.setItem(ANIMATIONS_STORAGE_KEY, 'off');
    expect(readAnimations()).toBe(false);
    window.localStorage.setItem(ANIMATIONS_STORAGE_KEY, 'on');
    expect(readAnimations()).toBe(true);
  });

  it('yazma html özniteliğini ve depolamayı birlikte günceller', () => {
    writeAnimations(false);
    expect(document.documentElement.dataset.animations).toBe('off');
    expect(window.localStorage.getItem(ANIMATIONS_STORAGE_KEY)).toBe('off');
    writeAnimations(true);
    expect(document.documentElement.dataset.animations).toBe('on');
  });

  it('açılışta kayıtlı tercihi uygular', () => {
    window.localStorage.setItem(ANIMATIONS_STORAGE_KEY, 'off');
    initAnimations();
    expect(document.documentElement.dataset.animations).toBe('off');
    applyAnimations(true);
    expect(document.documentElement.dataset.animations).toBe('on');
  });
});

describe('boş durum sprite’ları', () => {
  const names: EmptySpriteName[] = ['notes', 'bookmarks', 'collections', 'stats'];

  it('her biri dekoratiftir ve üretilmiş dosyaya bağlanır', () => {
    for (const name of names) {
      const { container, unmount } = render(<EmptySprite name={name} />);
      const img = container.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('alt')).toBe('');
      expect(img?.getAttribute('aria-hidden')).toBe('true');
      const src = img?.getAttribute('src') ?? '';
      expect(src).toBe(`/art/common/empty/empty-${name}.png`);
      expect(existsSync(join(process.cwd(), 'public', src))).toBe(true);
      unmount();
    }
  });
});

describe('kare şeridi animasyonu', () => {
  it('her döngü için sabit süre ve dört kare; dosya yolu üretilmiş dizinde', () => {
    expect(SPRITE_FRAMES).toBe(4);
    for (const cycle of ['lantern', 'hearth', 'cat'] as const) {
      expect(SPRITE_CYCLE_MS[cycle]).toBeGreaterThan(0);
      const src = SPRITE_SRC[cycle];
      expect(src.startsWith('/art/common/anim/')).toBe(true);
      expect(existsSync(join(process.cwd(), 'public', src))).toBe(true);
    }
  });

  it('dekoratiftir, süreyi değişkene yazar ve sekme gizliyken duraklar', () => {
    const { container } = render(<SpriteAnim cycle="cat" />);
    const span = container.querySelector<HTMLElement>('.bs-sprite-anim');
    expect(span).not.toBeNull();
    expect(span?.getAttribute('aria-hidden')).toBe('true');
    expect(span?.style.getPropertyValue('--bs-sprite-cycle')).toBe(`${SPRITE_CYCLE_MS.cat}ms`);
    expect(span?.dataset.paused).toBe('false');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(span?.dataset.paused).toBe('true');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(span?.dataset.paused).toBe('false');
  });

  it('şeridin tek karesini gösterdiğini sanat işaretleriyle bildirir (matris art-visible/art-squash)', () => {
    const { container } = render(<SpriteAnim cycle="hearth" />);
    const span = container.querySelector<HTMLElement>('.bs-sprite-anim');
    expect(span?.getAttribute('data-art')).toBe('sprite-hearth');
    expect(span?.getAttribute('data-art-size')).toBe('48x48');
    expect(span?.getAttribute('data-art-window')).toBe('48x48');
  });
});
