// @vitest-environment jsdom

/**
 * Reader ambient-sound popover.
 *
 * The reader no longer builds its own engine: the popover uses the SAME `AppAmbience` controller as the
 * `AmbientSoundBar` in Room. The contract pinned here:
 * - If there is no setting the default ON is requested and it becomes `ready` (waits for the first gesture); a saved `false` stays off.
 * - The on/off, forge/piano switches and level from the reader change the same snapshot in Room.
 * - Both surfaces use a single controller/single engine: a single `AudioContext`.
 * - The suspend chip, the error message, no network.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AMBIENT_SETTING_ENABLED,
  AMBIENT_SETTING_HEARTH,
  AMBIENT_SETTING_PIANO,
  AMBIENT_SETTING_VOLUME,
  createAppAmbience,
  type AppAmbience,
  type SettingsIpc,
} from '../../audio/appAmbience';
import {
  DEFAULT_VOLUME,
  errorKeyFor,
  type AmbienceEngine,
  type AmbienceError,
  type AmbienceSound,
  type AmbienceState,
} from '../../audio/ambience';
import { t } from '../../i18n';
import { AmbientSoundBar } from '../../shell/AmbientSound';
import { AmbiencePopover } from './AmbiencePopover';

const controllers: AppAmbience[] = [];

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  for (const controller of controllers.splice(0)) controller.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  window.localStorage.clear();
});

interface FakeEngine {
  state: AmbienceState;
  error: AmbienceError | null;
  volume: number;
  starts: AmbienceSound[];
  stops: number;
  resumes: number;
  volumes: number[];
  start: (kind: AmbienceSound) => Promise<void>;
  stop: () => void;
  setVolume: (value: number) => void;
  resumeFromGesture: () => Promise<void>;
  subscribe: (listener: () => void) => () => void;
  dispose: () => void;
  force: (state: AmbienceState) => void;
}

function fakeEngine(): FakeEngine {
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const engine: FakeEngine = {
    state: 'off',
    error: null,
    volume: DEFAULT_VOLUME,
    starts: [],
    stops: 0,
    resumes: 0,
    volumes: [],
    start(kind) {
      engine.starts.push(kind);
      engine.state = 'running';
      engine.error = null;
      emit();
      return Promise.resolve();
    },
    stop() {
      engine.stops += 1;
      engine.state = 'off';
      emit();
    },
    setVolume(value) {
      engine.volume = value;
      engine.volumes.push(value);
    },
    resumeFromGesture() {
      engine.resumes += 1;
      engine.state = 'running';
      emit();
      return Promise.resolve();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      engine.state = 'off';
      listeners.clear();
    },
    force(state) {
      engine.state = state;
      emit();
    },
  };
  return engine;
}

/** Event target double: so the controller's first-gesture listener is not bound to document in the test. */
function fakeTarget() {
  return {
    addEventListener() {},
    removeEventListener() {},
  };
}

function fakeIpc(saved: Record<string, unknown> = {}) {
  const writes: Array<{ key: string; value: unknown }> = [];
  const ipc = {
    call: vi.fn((name: string, args: { key: string; valueJson?: string }) => {
      if (name === 'setting_get') {
        return Promise.resolve(
          args.key in saved
            ? { key: args.key, value_json: JSON.stringify(saved[args.key]), updated_at: '' }
            : null,
        );
      }
      if (name === 'setting_set') {
        writes.push({ key: args.key, value: JSON.parse(args.valueJson ?? 'null') });
        return Promise.resolve({ key: args.key, value_json: args.valueJson, updated_at: '' });
      }
      return Promise.reject(new Error(name));
    }),
  };
  return { ipc: ipc as unknown as SettingsIpc, writes };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

async function setup(saved: Record<string, unknown> = {}) {
  const engine = fakeEngine();
  const target = fakeTarget();
  const { ipc, writes } = fakeIpc(saved);
  const app = createAppAmbience({
    engine: engine as unknown as AmbienceEngine,
    target: target as unknown as EventTarget,
    visibilityTarget: target as unknown as EventTarget,
  });
  controllers.push(app);
  app.setActive(true);
  app.bind(ipc);
  await flush();
  return { app, engine, writes };
}

function renderPopover(app: AppAmbience) {
  const anchor = document.createElement('button');
  anchor.type = 'button';
  document.body.appendChild(anchor);
  const onClose = vi.fn();
  const view = render(<AmbiencePopover anchor={anchor} controller={app} onClose={onClose} />);
  return { ...view, anchor, onClose };
}

function renderBoth(app: AppAmbience) {
  const anchor = document.createElement('button');
  anchor.type = 'button';
  document.body.appendChild(anchor);
  const view = render(
    <>
      <AmbiencePopover anchor={anchor} controller={app} onClose={vi.fn()} />
      <AmbientSoundBar controller={app} />
    </>,
  );
  const popover = document.querySelector<HTMLElement>('[data-bs-amb-panel]');
  const room = view.container.querySelector<HTMLElement>('[data-bs-ambient-bar]');
  if (popover === null || room === null) throw new Error('ses yüzeyleri çizilmedi');
  return { ...view, anchor, popover, room };
}

describe('AmbiencePopover (UR9, ADR-066)', () => {
  it('ambience_default_armed_not_autoplay', async () => {
    const { app, engine } = await setup();
    renderPopover(controllers[0] as AppAmbience);

    // New default: if there is no setting sound is requested; it waits `ready` until the first gesture arrives.
    expect(app.getSnapshot().status).toBe('ready');
    expect(engine.starts).toEqual([]);
    expect(document.querySelector('[data-bs-amb-chip]')).toBeNull();
    expect(
      screen.getByRole('switch', { name: t('reader.amb.switch') }).getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('kayıtlı "açıktı" ready olur, kendiliğinden başlamaz; ilk tıklama çalar', async () => {
    const { app, engine } = await setup({
      [AMBIENT_SETTING_ENABLED]: true,
      [AMBIENT_SETTING_HEARTH]: true,
      [AMBIENT_SETTING_PIANO]: true,
    });
    renderPopover(app);
    expect(app.getSnapshot().status).toBe('ready');
    expect(engine.starts).toEqual([]);
    expect(
      screen.getByRole('switch', { name: t('reader.amb.switch') }).getAttribute('aria-checked'),
    ).toBe('false');

    fireEvent.click(screen.getByRole('switch', { name: t('reader.amb.switch') }));
    expect(engine.starts).toEqual(['winter-piano']);
    expect(
      screen.getByText(t('reader.amb.playing', { kind: t('ambient.kind.winter-piano') })),
    ).toBeTruthy();
  });

  it('ses açılınca kısa onay görünür, 3 sn sonra kendiliğinden ve × ile kapanır', async () => {
    vi.useFakeTimers();
    const { app, engine } = await setup();
    renderPopover(app);
    const toggle = screen.getByRole('switch', { name: t('reader.amb.switch') });
    const confirmation = (): HTMLElement => screen.getByRole('status');
    const expected = t('reader.amb.playing', { kind: t('ambient.kind.winter-piano') });

    fireEvent.click(toggle);
    expect(engine.starts).toEqual(['winter-piano']);
    expect(confirmation().textContent).toContain(expected);
    // NO persistent, non-dismissable outside chip; the confirmation is only inside the popover.
    expect(document.querySelector('[data-bs-amb-chip]')).toBeNull();
    expect(document.querySelector('[data-bs-amb-panel]')?.contains(confirmation())).toBe(true);

    // It fades on its own after 3 s.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByRole('status')).toBeNull();

    // Reopen, close immediately with ×.
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(confirmation()).not.toBeNull();
    fireEvent.click(within(confirmation()).getByRole('button', { name: t('pers.close') }));
    expect(screen.queryByRole('status')).toBeNull();

    // Esc closes only the confirmation: the popover stays open.
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(confirmation()).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('[data-bs-amb-panel]')).not.toBeNull();
  });

  it('okuyucu ve Oda aynı durumu paylaşır: aç/kapa iki yönde görünür', async () => {
    const { app, engine } = await setup();
    const view = renderBoth(app);
    const readerToggle = within(view.popover).getByRole('switch', {
      name: t('reader.amb.switch'),
    });

    fireEvent.click(readerToggle);
    expect(engine.starts).toEqual(['winter-piano']);
    expect(view.room.getAttribute('data-status')).toBe('on');
    expect(
      within(view.room)
        .getByRole('switch', { name: t('ambient.switch') })
        .getAttribute('aria-checked'),
    ).toBe('true');

    // Close from Room: the reader switch and the chip close at the same time.
    fireEvent.click(within(view.room).getByRole('switch', { name: t('ambient.switch') }));
    expect(engine.stops).toBe(1);
    expect(view.room.getAttribute('data-status')).toBe('off');
    expect(readerToggle.getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('[data-bs-amb-chip]')).toBeNull();
  });

  it('ocak/piyano anahtarları iki yüzeyde tek seçimi değiştirir', async () => {
    const { app, writes } = await setup();
    const view = renderBoth(app);

    fireEvent.click(within(view.popover).getByRole('switch', { name: t('ambient.stem.hearth') }));
    expect(view.room.getAttribute('data-hearth')).toBe('off');
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_HEARTH, value: false });

    fireEvent.click(within(view.room).getByRole('switch', { name: t('ambient.stem.piano') }));
    expect(view.room.getAttribute('data-piano')).toBe('off');
    expect(
      within(view.popover)
        .getByRole('switch', { name: t('ambient.stem.piano') })
        .getAttribute('aria-checked'),
    ).toBe('false');
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_PIANO, value: false });
  });

  it('ses düzeyi iki yüzeyde aynı değeri gösterir', async () => {
    const { app, engine, writes } = await setup();
    const view = renderBoth(app);
    const readerSlider = within(view.popover).getByRole('slider', { name: t('reader.amb.volume') });
    fireEvent.keyDown(readerSlider, { key: 'ArrowRight' });

    expect(engine.volumes).toContain(0.25);
    expect(
      (within(view.room).getByRole('slider', { name: t('ambient.volume') }) as HTMLInputElement)
        .value,
    ).toBe('0.25');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_VOLUME, value: 0.25 });
  });

  it('suspended_state_shows_resume_chip', async () => {
    const { app, engine } = await setup();
    renderPopover(app);
    fireEvent.click(screen.getByRole('switch', { name: t('reader.amb.switch') }));
    act(() => engine.force('suspended'));

    const chip = screen.getByRole('button', { name: t('reader.amb.suspended') });
    expect(chip.getAttribute('data-bs-amb-chip')).not.toBeNull();
    expect(chip.closest('[aria-live]')?.getAttribute('aria-live')).toBe('polite');
    fireEvent.click(chip);
    expect(engine.resumes).toBe(1);
  });

  it('error_state_shows_message_not_crash', async () => {
    const { app, engine } = await setup();
    // The default `ready` masks the error state: the user starts the sound first, then the engine errors.
    act(() => app.toggle());
    engine.error = { code: 'init_failed', key: errorKeyFor('init_failed') };
    act(() => engine.force('error'));
    renderPopover(app);
    expect(screen.getByRole('alert').textContent).toBe(t('reader.ambience.error.init_failed'));
  });

  it('K5: volume uses the shared themed slider and keyboard arrows', async () => {
    const { app, engine } = await setup();
    renderPopover(app);
    const slider = screen.getByRole('slider', { name: t('reader.amb.volume') });
    expect(slider).toBeInstanceOf(HTMLInputElement);
    expect((slider as HTMLInputElement).type).toBe('range');
    expect(slider.getAttribute('aria-valuetext')).toBe(
      t('reader.fontSize.percent', { percent: 18 }),
    );
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(engine.volumes).toContain(0.25);
    expect(
      (screen.getByRole('slider', { name: t('reader.amb.volume') }) as HTMLInputElement).value,
    ).toBe('0.25');
  });

  it('no_network_requests_when_ambience_on', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const beaconSpy = vi.fn();
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beaconSpy });
    const openSpy = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const { app, engine } = await setup();
    renderPopover(app);
    fireEvent.click(screen.getByRole('switch', { name: t('reader.amb.switch') }));

    expect(engine.starts).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
    expect(beaconSpy).not.toHaveBeenCalled();
    expect(document.querySelector('audio, source[src], [src^="http"]')).toBeNull();
  });

  it('tek AudioContext: okuyucu ile Oda aynı denetleyiciyi kullanır', async () => {
    const created: unknown[] = [];
    class CountingContext {
      constructor() {
        created.push(this);
        throw new Error('stop here: only construction is counted');
      }
    }
    vi.stubGlobal('AudioContext', CountingContext);
    const app = createAppAmbience();
    controllers.push(app);
    app.setActive(true);
    const view = renderBoth(app);

    expect(created).toHaveLength(0);
    await act(async () => {
      fireEvent.click(within(view.popover).getByRole('switch', { name: t('reader.amb.switch') }));
      await Promise.resolve();
    });
    expect(created).toHaveLength(1);
    expect(view.room.getAttribute('data-status')).toBe('error');
  });
});
