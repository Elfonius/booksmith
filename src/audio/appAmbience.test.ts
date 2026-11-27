// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AMBIENT_CONTROL_ATTR,
  AMBIENT_SETTING_ENABLED,
  AMBIENT_SETTING_HEARTH,
  AMBIENT_SETTING_PIANO,
  AMBIENT_SETTING_VOLUME,
  VOLUME_SAVE_DELAY_MS,
  appKindFor,
  createAppAmbience,
  type SettingsIpc,
} from './appAmbience';
import type { AmbienceEngine, AmbienceSound, AmbienceState } from './ambience';

/** Engine double: records calls, flips state like the real one. */
function fakeEngine() {
  let state: AmbienceState = 'off';
  const listeners = new Set<() => void>();
  const set = (next: AmbienceState): void => {
    state = next;
    for (const l of [...listeners]) l();
  };
  const engine = {
    starts: [] as AmbienceSound[],
    stops: 0,
    resumes: 0,
    visibilitySuspends: 0,
    visibilityResumes: 0,
    volumes: [] as number[],
    get state() {
      return state;
    },
    error: null,
    volume: 0.25,
    start(kind: AmbienceSound) {
      engine.starts.push(kind);
      set('running');
      return Promise.resolve();
    },
    stop() {
      engine.stops += 1;
      set('off');
    },
    setVolume(v: number) {
      engine.volumes.push(v);
    },
    resumeFromGesture() {
      engine.resumes += 1;
      set('running');
      return Promise.resolve();
    },
    suspendForVisibility() {
      engine.visibilitySuspends += 1;
      set('suspended');
    },
    resumeFromVisibility() {
      engine.visibilityResumes += 1;
      set('running');
      return Promise.resolve();
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    dispose() {},
    force: set,
  };
  return engine;
}

/** Event target double that keeps listeners so tests can fire gestures. */
function fakeTarget() {
  const handlers = new Map<string, Set<(e: Event) => void>>();
  return {
    addEventListener(type: string, fn: (e: Event) => void) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type)?.add(fn);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      handlers.get(type)?.delete(fn);
    },
    count: () => [...handlers.values()].reduce((n, s) => n + s.size, 0),
    fire(type: string, event: { key?: string; inControl?: boolean }) {
      const e = {
        type,
        key: event.key,
        target: {
          closest: (sel: string) =>
            event.inControl === true && sel === `[${AMBIENT_CONTROL_ATTR}]` ? {} : null,
        },
      } as unknown as Event;
      for (const fn of [...(handlers.get(type) ?? [])]) fn(e);
    },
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

function setup(saved: Record<string, unknown> = {}) {
  const engine = fakeEngine();
  const target = fakeTarget();
  const { ipc, writes } = fakeIpc(saved);
  const app = createAppAmbience({
    engine: engine as unknown as AmbienceEngine,
    target: target as unknown as EventTarget,
  });
  return { engine, target, ipc, writes, app };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('app ambience controller', () => {
  it('appKindFor maps the two stems to one engine sound and both off to silence', () => {
    expect(appKindFor(true, true)).toBe('winter-piano');
    expect(appKindFor(true, false)).toBe('winter');
    expect(appKindFor(false, true)).toBe('piano');
    expect(appKindFor(false, false)).toBeNull();
  });

  it('is armed (ready) by default at quiet volume when no setting is saved, and starts on first gesture', async () => {
    const { engine, target, app, ipc } = setup();
    app.setActive(true);
    app.bind(ipc);
    await flush();
    expect(engine.starts).toEqual([]);
    expect(app.getSnapshot().status).toBe('ready');
    expect(app.getSnapshot().volume).toBe(0.18);
    expect(target.count()).toBe(2);
    target.fire('pointerdown', {});
    expect(engine.starts).toEqual(['winter-piano']);
    expect(engine.volumes.at(-1)).toBe(0.18);
    expect(app.getSnapshot().status).toBe('on');
    expect(target.count()).toBe(0);
  });

  it('stays off when saved enabled=false (does not overwrite user preference)', async () => {
    const { engine, target, writes, app, ipc } = setup({
      [AMBIENT_SETTING_ENABLED]: false,
    });
    app.setActive(true);
    app.bind(ipc);
    await flush();
    expect(engine.starts).toEqual([]);
    expect(target.count()).toBe(0);
    expect(app.getSnapshot().status).toBe('off');
    expect(writes).toEqual([]);
  });

  it('a click on the control starts the default winter+piano mix and persists enabled=true', async () => {
    const { engine, writes, app, ipc } = setup();
    app.setActive(true);
    app.bind(ipc);
    await flush();
    app.toggle();
    expect(engine.starts).toEqual(['winter-piano']);
    expect(app.getSnapshot()).toMatchObject({ status: 'on', hearth: true, piano: true });
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_ENABLED, value: true });
    app.toggle();
    expect(engine.stops).toBe(1);
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_ENABLED, value: false });
    expect(app.getSnapshot().status).toBe('off');
  });

  it('was on last session: ready, never starts by itself, resumes on the first click or key', async () => {
    const { engine, target, app, ipc } = setup({
      [AMBIENT_SETTING_ENABLED]: true,
      [AMBIENT_SETTING_VOLUME]: 0.6,
    });
    app.setActive(true);
    app.bind(ipc);
    await flush();
    expect(app.getSnapshot().status).toBe('ready');
    expect(app.getSnapshot().volume).toBe(0.6);
    expect(engine.starts).toEqual([]);
    target.fire('keydown', { key: 'Shift' });
    expect(engine.starts).toEqual([]);
    target.fire('pointerdown', {});
    expect(engine.starts).toEqual(['winter-piano']);
    expect(engine.volumes.at(-1)).toBe(0.6);
    expect(app.getSnapshot().status).toBe('on');
    expect(target.count()).toBe(0);
  });

  it('a first click ON the control starts instead of toggling off', async () => {
    const { engine, target, app, ipc } = setup({ [AMBIENT_SETTING_ENABLED]: true });
    app.setActive(true);
    app.bind(ipc);
    await flush();
    target.fire('pointerdown', { inControl: true });
    expect(engine.starts).toEqual([]);
    app.toggle();
    expect(engine.starts).toEqual(['winter-piano']);
    expect(engine.stops).toBe(0);
  });

  it('the Sade theme (active=false) stops the sound and keeps the saved setting', async () => {
    const { engine, writes, app, ipc } = setup({ [AMBIENT_SETTING_ENABLED]: true });
    app.setActive(true);
    app.bind(ipc);
    await flush();
    app.toggle();
    expect(app.getSnapshot().status).toBe('on');
    app.setActive(false);
    expect(engine.stops).toBe(1);
    expect(app.getSnapshot()).toMatchObject({ status: 'off', active: false });
    expect(writes.filter((w) => w.value === false)).toEqual([]);
    app.toggle();
    expect(engine.starts).toHaveLength(1);
  });

  it('hearth/piano switches are one state: persisted separately and remix the live loop', async () => {
    const { engine, writes, app, ipc } = setup();
    app.setActive(true);
    app.bind(ipc);
    await flush();
    app.toggle();
    expect(engine.starts).toEqual(['winter-piano']);
    app.setStem('hearth', false);
    expect(engine.starts).toEqual(['winter-piano', 'piano']);
    expect(app.getSnapshot()).toMatchObject({ hearth: false, piano: true, kind: 'piano' });
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_HEARTH, value: false });
    app.setStem('piano', false);
    expect(engine.stops).toBe(1);
    expect(app.getSnapshot()).toMatchObject({ status: 'off', hearth: false, piano: false });
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_PIANO, value: false });
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_ENABLED, value: false });
  });

  it('a saved single layer starts that layer only (same state as Settings)', async () => {
    const { engine, app, ipc } = setup({
      [AMBIENT_SETTING_ENABLED]: true,
      [AMBIENT_SETTING_HEARTH]: false,
      [AMBIENT_SETTING_PIANO]: true,
    });
    app.setActive(true);
    app.bind(ipc);
    await flush();
    app.toggle();
    expect(engine.starts).toEqual(['piano']);
  });

  it('two layers off cannot start and never creates another sound', async () => {
    const { engine, writes, app, ipc } = setup({
      [AMBIENT_SETTING_HEARTH]: false,
      [AMBIENT_SETTING_PIANO]: false,
    });
    app.setActive(true);
    app.bind(ipc);
    await flush();
    app.toggle();
    expect(engine.starts).toEqual([]);
    expect(app.getSnapshot().status).toBe('off');
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_ENABLED, value: false });
  });

  it('a hidden tab suspends and a visible tab resumes only after our own suspend', async () => {
    const { engine, app, ipc } = setup({ [AMBIENT_SETTING_ENABLED]: true });
    app.setActive(true);
    app.bind(ipc);
    await flush();
    app.toggle();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(engine.visibilitySuspends).toBe(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(engine.visibilityResumes).toBe(1);
    hidden.mockRestore();
  });

  it('volume writes are coalesced to the last value', async () => {
    vi.useFakeTimers();
    const { engine, writes, app, ipc } = setup();
    app.setActive(true);
    app.bind(ipc);
    await vi.advanceTimersByTimeAsync(0);
    app.setVolume(0.3);
    app.setVolume(0.4);
    app.setVolume(0.9);
    expect(engine.volumes).toEqual([0.3, 0.4, 0.9]);
    expect(writes.filter((w) => w.key === AMBIENT_SETTING_VOLUME)).toEqual([]);
    await vi.advanceTimersByTimeAsync(VOLUME_SAVE_DELAY_MS);
    expect(writes.filter((w) => w.key === AMBIENT_SETTING_VOLUME)).toEqual([
      { key: AMBIENT_SETTING_VOLUME, value: 0.9 },
    ]);
  });

  it('unreadable settings keep it silent', async () => {
    const engine = fakeEngine();
    const target = fakeTarget();
    const app = createAppAmbience({
      engine: engine as unknown as AmbienceEngine,
      target: target as unknown as EventTarget,
    });
    app.setActive(true);
    app.bind({ call: () => Promise.reject(new Error('no ipc')) } as unknown as SettingsIpc);
    await flush();
    expect(app.getSnapshot().status).toBe('off');
    expect(engine.starts).toEqual([]);
  });

  it('a paused (suspended) engine resumes on click', async () => {
    const { engine, app, ipc } = setup();
    app.setActive(true);
    app.bind(ipc);
    await flush();
    app.toggle();
    engine.force('suspended');
    expect(app.getSnapshot().status).toBe('paused');
    app.toggle();
    expect(engine.resumes).toBe(1);
  });

  it('stop clears playback and the saved flag but keeps the layer choice', async () => {
    const { engine, writes, app, ipc } = setup({
      [AMBIENT_SETTING_HEARTH]: false,
      [AMBIENT_SETTING_PIANO]: true,
    });
    app.setActive(true);
    app.bind(ipc);
    await flush();
    app.toggle();
    expect(engine.starts).toEqual(['piano']);
    app.stop(1000);
    expect(engine.stops).toBe(1);
    expect(app.getSnapshot()).toMatchObject({ status: 'off', hearth: false, piano: true });
    expect(writes).toContainEqual({ key: AMBIENT_SETTING_ENABLED, value: false });
  });
});
