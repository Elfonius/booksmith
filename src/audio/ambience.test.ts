import { afterEach, describe, expect, it, vi } from 'vitest';

import { en } from '../i18n/en';
import { tr } from '../i18n/tr';
import ambienceSource from './ambience.ts?raw';
import {
  DEFAULT_VOLUME,
  FADE_IN_MS,
  MAX_MASTER_GAIN,
  RESUME_TIMEOUT_MS,
  buildGraph,
  createAmbience,
  errorKeyFor,
  scheduleFadeIn,
  seededRandom,
} from './ambience';
import type { AmbienceErrorCode, AmbienceSound } from './ambience';

// ------------------------------------------------------------------------------------------ fake Web Audio

type Call = { method: string; args: number[] };

class FakeParam {
  value: number;
  calls: Call[] = [];
  constructor(value = 1) {
    this.value = value;
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push({ method: 'setValueAtTime', args: [v, t] });
    return this;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push({ method: 'linearRampToValueAtTime', args: [v, t] });
    return this;
  }
  setTargetAtTime(v: number, t: number, c: number) {
    this.calls.push({ method: 'setTargetAtTime', args: [v, t, c] });
    this.value = v;
    return this;
  }
  cancelScheduledValues(t: number) {
    this.calls.push({ method: 'cancelScheduledValues', args: [t] });
    return this;
  }
}

class FakeNode {
  connections: unknown[] = [];
  disconnected = false;
  connect(dest: unknown) {
    this.connections.push(dest);
    return dest;
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam(1);
}

class FakeFilter extends FakeNode {
  type = 'lowpass';
  frequency = new FakeParam(350);
  Q = new FakeParam(1);
}

class FakeSource extends FakeNode {
  buffer: { duration: number } | null = null;
  loop = false;
  frequency = new FakeParam(440);
  startArgs: number[] | null = null;
  stopWhen: number | null = null;
  onended: (() => void) | null = null;
  start(...args: number[]) {
    this.startArgs = args;
  }
  stop(when: number) {
    this.stopWhen = when;
  }
  fireEnded() {
    this.onended?.();
  }
}

interface FakeOptions {
  initialState?: string;
  /** resume() resolves but the context stays suspended (autoplay policy). */
  resumeStaysSuspended?: boolean;
  resumeRejects?: boolean;
  /** resume() returns a promise that never settles (a deadlocked autoplay policy). */
  resumeNeverSettles?: boolean;
  /** createBuffer throws while the graph is being built. */
  createBufferThrows?: boolean;
}

class FakeContext {
  static instances: FakeContext[] = [];
  static options: FakeOptions = {};
  /** The next context constructions throw: the system cannot create another context. */
  static throwOnConstruct = false;
  state: string;
  currentTime = 0;
  sampleRate = 8000;
  destination = new FakeNode();
  gains: FakeGain[] = [];
  sources: FakeSource[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  ctorArgs: unknown[];
  private listeners = new Set<() => void>();
  opts: FakeOptions;

  constructor(...args: unknown[]) {
    if (FakeContext.throwOnConstruct) throw new Error('NotSupportedError');
    this.ctorArgs = args;
    this.opts = { ...FakeContext.options };
    this.state = this.opts.initialState ?? 'suspended';
    FakeContext.instances.push(this);
  }
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createBiquadFilter() {
    return new FakeFilter();
  }
  createBufferSource() {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createOscillator() {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    if (this.opts.createBufferThrows) throw new Error('NoBuffers');
    const data = new Float32Array(length);
    return { length, sampleRate, duration: length / sampleRate, getChannelData: () => data };
  }
  resume() {
    this.resumeCalls += 1;
    if (this.opts.resumeRejects) return Promise.reject(new Error('NotAllowedError'));
    if (this.opts.resumeNeverSettles) return new Promise<void>(() => {});
    if (!this.opts.resumeStaysSuspended) this.state = 'running';
    return Promise.resolve();
  }
  close() {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  }
  suspend() {
    this.suspendCalls += 1;
    this.state = 'suspended';
    return Promise.resolve();
  }
  addEventListener(_type: string, fn: () => void) {
    this.listeners.add(fn);
  }
  removeEventListener(_type: string, fn: () => void) {
    this.listeners.delete(fn);
  }
  /** Simulates the browser changing the context state (sleep, wake). */
  emitState(next: string) {
    this.state = next;
    for (const fn of [...this.listeners]) fn();
  }
}

const Ctor = FakeContext as unknown as typeof AudioContext;

function fresh(options: FakeOptions = {}) {
  FakeContext.instances = [];
  FakeContext.options = options;
  FakeContext.throwOnConstruct = false;
  const engine = createAmbience({ AudioContextCtor: Ctor });
  return {
    engine,
    ctx: () => {
      const c = FakeContext.instances[0];
      if (!c) throw new Error('no context was created');
      return c;
    },
  };
}

/** The per-start fade gain is the gain connected to the master; the master is the first gain the engine makes. */
function gainsOf(ctx: FakeContext) {
  const [master, fade] = ctx.gains;
  if (!master || !fade) throw new Error('graph gains missing');
  return { master, fade };
}

/** Every per-start fade gain: the gains wired straight into the master gain. */
function fadesOf(ctx: FakeContext) {
  const master = ctx.gains[0];
  return ctx.gains.filter((g) => master !== undefined && g.connections.includes(master));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ------------------------------------------------------------------------------------------ no-network scan

interface SourceParts {
  /** Comments and string/template contents blanked to spaces (newlines kept): only code survives. */
  code: string;
  /** Raw contents of every string and template literal, separated by newlines. */
  text: string;
}

type ScanMode = 'code' | 'single' | 'double' | 'template' | 'line-comment' | 'block-comment';

/**
 * Splits TypeScript source into code and quoted text WITHOUT being fooled by quotes inside comments or by
 * comment openers inside strings (`const s = '/*';` must not hide everything after it). Template interpolations
 * (`${...}`) are emitted as code, so a call hidden in one is still scanned.
 */
export function splitSource(source: string): SourceParts {
  const code: string[] = [];
  let text = '';
  /** Brace depth of each open `${ ... }`; an empty stack means plain code. */
  const interpolations: number[] = [];
  let mode: ScanMode = 'code';
  const blank = (ch: string | undefined): void => {
    code.push(ch === '\n' ? '\n' : ' ');
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] as string;
    const next = source[i + 1];
    if (mode === 'line-comment') {
      if (ch === '\n') {
        mode = 'code';
        code.push('\n');
      }
      continue;
    }
    if (mode === 'block-comment') {
      if (ch === '*' && next === '/') {
        mode = 'code';
        i += 1;
      } else if (ch === '\n') {
        code.push('\n');
      }
      continue;
    }
    if (mode === 'single' || mode === 'double') {
      blank(ch);
      if (ch === '\\') {
        text += ch + (next ?? '');
        blank(next);
        i += 1;
        continue;
      }
      if (ch === (mode === 'single' ? "'" : '"')) {
        mode = 'code';
        text += '\n';
      } else {
        text += ch;
      }
      continue;
    }
    if (mode === 'template') {
      if (ch === '\\') {
        text += ch + (next ?? '');
        blank(ch);
        blank(next);
        i += 1;
        continue;
      }
      if (ch === '`') {
        mode = 'code';
        blank(ch);
        text += '\n';
        continue;
      }
      if (ch === '$' && next === '{') {
        interpolations.push(0);
        mode = 'code';
        blank(ch);
        blank(next);
        i += 1;
        continue;
      }
      text += ch;
      blank(ch);
      continue;
    }
    // Plain code.
    if (ch === '/' && next === '/') {
      mode = 'line-comment';
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      mode = 'block-comment';
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      mode = ch === "'" ? 'single' : ch === '"' ? 'double' : 'template';
      blank(ch);
      continue;
    }
    if (interpolations.length > 0) {
      const top = interpolations.length - 1;
      if (ch === '{') {
        interpolations[top] = (interpolations[top] as number) + 1;
        code.push(ch);
        continue;
      }
      if (ch === '}') {
        if (interpolations[top] === 0) {
          interpolations.pop();
          mode = 'template';
          blank(ch);
        } else {
          interpolations[top] = (interpolations[top] as number) - 1;
          code.push(ch);
        }
        continue;
      }
    }
    code.push(ch);
  }
  return { code: code.join(''), text };
}

interface SourceViolation {
  /** Stable rule name for tests. */
  rule: string;
  /** The fragment that triggered the rule. */
  sample: string;
}

/** Calls that would reach the network, run code or leave the audio clock. Checked against code only. */
const CODE_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['fetch', /\bfetch\s*\(/],
  ['XMLHttpRequest', /XMLHttpRequest/],
  ['new Audio', /\bnew\s+Audio\b/],
  ['AudioWorklet', /AudioWorklet/],
  ['audioWorklet', /audioWorklet/],
  ['addModule', /\baddModule\s*\(/],
  ['importScripts', /\bimportScripts\s*\(/],
  ['new Worker', /\bnew\s+Worker\b/],
  ['new SharedWorker', /\bnew\s+SharedWorker\b/],
  ['WebSocket', /WebSocket/],
  ['EventSource', /EventSource/],
  ['sendBeacon', /\b(?:navigator\s*\.\s*)?sendBeacon\s*\(/],
  ['createObjectURL', /createObjectURL/],
  ['dynamic import', /\bimport\s*\(/],
];

/** Literal contents that must not appear at all: blob URLs and any network URL. Checked against strings only. */
const TEXT_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['blob URL', /\bblob:/],
  ['URL literal', /\b(?:https?|wss?|ftp):\/\//],
];

const TIMER_PATTERN = /\b(?:setTimeout|setInterval|requestAnimationFrame)\b/g;

/**
 * Scans source for network/code-loading calls and timers. `allowTimers` permits that many timer calls (the
 * engine allows exactly one: the resume watchdog; see ambience.ts). Comments and quoted text never trigger the
 * code rules, and quoted text is scanned separately for URLs, so comments may name the forbidden APIs.
 */
export function scanSource(
  source: string,
  options: { allowTimers?: number } = {},
): { violations: SourceViolation[]; timerCalls: number } {
  const { code, text } = splitSource(source);
  const violations: SourceViolation[] = [];
  for (const [rule, pattern] of CODE_RULES) {
    const match = pattern.exec(code);
    if (match) violations.push({ rule, sample: match[0] });
  }
  for (const [rule, pattern] of TEXT_RULES) {
    const match = pattern.exec(text);
    if (match) violations.push({ rule, sample: match[0] });
  }
  const timerCalls = (code.match(TIMER_PATTERN) ?? []).length;
  if (timerCalls > (options.allowTimers ?? 0)) {
    violations.push({ rule: 'timer', sample: `${timerCalls} timer call(s)` });
  }
  return { violations, timerCalls };
}

// ------------------------------------------------------------------------------------------ engine tests

describe('ambience engine', () => {
  it('start_creates_graph_and_sets_state_running', async () => {
    const { engine, ctx } = fresh();
    const done = engine.start('forge');
    expect(engine.state).toBe('starting');
    await done;
    expect(engine.state).toBe('running');
    expect(engine.error).toBeNull();
    const c = ctx();
    expect(c.ctorArgs).toEqual([{ latencyHint: 'playback' }]);
    expect(c.resumeCalls).toBe(1);
    expect(c.sources.length).toBeGreaterThan(0);
    expect(c.sources.every((s) => s.startArgs !== null)).toBe(true);
    const { master, fade } = gainsOf(c);
    expect(master.connections).toContain(c.destination);
    expect(fade.connections).toContain(master);
  });

  it('start_ramps_gain_from_zero_over_600ms_on_audio_clock', async () => {
    vi.useFakeTimers();
    FakeContext.instances = [];
    FakeContext.options = { initialState: 'running' };
    const engine = createAmbience({ AudioContextCtor: Ctor });
    // The clock only exists once the context does, so start it at 0 and read the recorded times.
    await engine.start('rain');
    const c = FakeContext.instances[0] as FakeContext;
    const { fade } = gainsOf(c);
    const t0 = c.currentTime;
    expect(fade.gain.calls).toEqual([
      { method: 'cancelScheduledValues', args: [t0] },
      { method: 'setValueAtTime', args: [0, t0] },
      { method: 'linearRampToValueAtTime', args: [1, t0 + 0.6] },
    ]);
    expect(FADE_IN_MS).toBe(600);
    // No JavaScript timer is involved in the fade.
    expect(vi.getTimerCount()).toBe(0);

    // A later start uses the then-current audio time, not wall-clock time.
    c.currentTime = 12.5;
    await engine.start('quiet');
    const ramps = fadesOf(c).map((g) =>
      g.gain.calls.find(
        (x) =>
          x.method === 'linearRampToValueAtTime' && Math.abs((x.args[1] as number) - 13.1) < 1e-9,
      ),
    );
    expect(ramps.filter(Boolean).length).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop_fades_and_disconnects', async () => {
    vi.useFakeTimers();
    const { engine, ctx } = fresh();
    await engine.start('forge');
    const c = ctx();
    const { fade } = gainsOf(c);
    const playing = [...c.sources];
    c.currentTime = 5;
    engine.stop();
    expect(engine.state).toBe('off');
    const ramp = fade.gain.calls.filter((x) => x.method === 'linearRampToValueAtTime').at(-1);
    expect(ramp?.args[0]).toBe(0);
    expect(ramp?.args[1]).toBeCloseTo(5.4, 10);
    for (const s of playing) expect(s.stopWhen).toBeCloseTo(5.4, 10);
    // Still connected until the sources have actually ended on the audio clock.
    expect(fade.disconnected).toBe(false);
    for (const s of playing) s.fireEnded();
    expect(fade.disconnected).toBe(true);
    expect(playing.every((s) => s.disconnected)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    // A custom fade length is honoured.
    await engine.start('rain');
    c.currentTime = 20;
    engine.stop(1000);
    const lastFade = fadesOf(c).at(-1) as FakeGain;
    const lastRamp = lastFade.gain.calls
      .filter((x) => x.method === 'linearRampToValueAtTime')
      .at(-1);
    expect(lastRamp?.args[1]).toBeCloseTo(21, 10);
  });

  it('default_volume_is_0_18_and_capped_at_0_5', async () => {
    const { engine, ctx } = fresh();
    expect(DEFAULT_VOLUME).toBe(0.18);
    expect(MAX_MASTER_GAIN).toBe(0.5);
    expect(engine.volume).toBe(0.18);
    // The slider value (0..1) maps LINEARLY onto the master gain (0..0.5): half the slider is half the gain,
    // so the top half of the slider is not dead. The getter keeps reporting the slider value, not the gain.
    engine.setVolume(0.4);
    expect(engine.volume).toBe(0.4);
    await engine.start('forge');
    const { master } = gainsOf(ctx());
    expect(master.gain.value).toBeCloseTo(0.2, 12);
    engine.setVolume(1);
    expect(engine.volume).toBe(1);
    expect(master.gain.value).toBe(0.5);
    engine.setVolume(0.5);
    expect(engine.volume).toBe(0.5);
    expect(master.gain.value).toBeCloseTo(0.25, 12);
    engine.setVolume(0.25);
    expect(engine.volume).toBe(0.25);
    expect(master.gain.value).toBeCloseTo(0.125, 12);
    engine.setVolume(0.1);
    expect(master.gain.value).toBeCloseTo(0.05, 12);
    engine.setVolume(7);
    expect(engine.volume).toBe(1);
    expect(master.gain.value).toBe(0.5);
    engine.setVolume(-3);
    expect(engine.volume).toBe(0);
    expect(master.gain.value).toBe(0);
    engine.setVolume(Number.NaN);
    expect(engine.volume).toBe(0);
    expect(master.gain.value).toBe(0);
    // Smoothed on the audio clock.
    expect(master.gain.calls.every((x) => x.method === 'setTargetAtTime')).toBe(true);

    // The default slider value 0.18 is applied as gain 0.09 when the master gain is created.
    const second = fresh();
    await second.engine.start('quiet');
    expect(gainsOf(second.ctx()).master.gain.value).toBeCloseTo(0.09, 12);
  });

  it('createAmbience hands the injected random source to the graph builder', async () => {
    FakeContext.instances = [];
    FakeContext.options = { initialState: 'running' };
    // The offline render check needs the real start() path and still wants a repeatable render.
    const random = vi.fn(() => 0.5);
    const engine = createAmbience({ AudioContextCtor: Ctor, random });
    await engine.start('forge');
    expect(random).toHaveBeenCalled();
  });

  it('start_twice_replaces_graph_without_leak', async () => {
    const { engine, ctx } = fresh({ initialState: 'running' });
    await engine.start('forge');
    const c = ctx();
    const firstSources = [...c.sources];
    const firstFade = gainsOf(c).fade;
    c.currentTime = 3;
    await engine.start('rain');
    expect(engine.state).toBe('running');
    expect(FakeContext.instances.length).toBe(1);
    const secondSources = c.sources.filter((s) => !firstSources.includes(s));
    expect(secondSources.length).toBeGreaterThan(0);
    // Old graph is scheduled to stop, the new one keeps playing.
    for (const s of firstSources) expect(s.stopWhen).toBeCloseTo(3.15, 10);
    for (const s of secondSources) expect(s.stopWhen).toBeNull();
    for (const s of firstSources) s.fireEnded();
    expect(firstFade.disconnected).toBe(true);
    expect(firstSources.every((s) => s.disconnected)).toBe(true);
    expect(secondSources.some((s) => s.disconnected)).toBe(false);
    // Only one master gain, one context, one live graph.
    engine.stop();
    for (const s of secondSources) expect(s.stopWhen).not.toBeNull();
  });

  it('suspended_context_sets_suspended_state_and_resume_from_gesture_recovers', async () => {
    FakeContext.instances = [];
    FakeContext.options = { resumeStaysSuspended: true };
    const engine = createAmbience({ AudioContextCtor: Ctor });
    const seen: string[] = [];
    engine.subscribe(() => seen.push(engine.state));
    await engine.start('forge');
    const c = FakeContext.instances[0] as FakeContext;
    expect(engine.state).toBe('suspended');
    expect(c.sources.length).toBeGreaterThan(0);

    // The user taps the "Sound paused" chip: the next resume() works.
    const resumeBefore = c.resumeCalls;
    c.opts.resumeStaysSuspended = false;
    await engine.resumeFromGesture();
    expect(c.resumeCalls).toBe(resumeBefore + 1);
    expect(engine.state).toBe('running');

    // Sleep/wake: the browser suspends the context, the engine reports it and never auto-resumes.
    const afterGesture = c.resumeCalls;
    c.emitState('suspended');
    expect(engine.state).toBe('suspended');
    expect(c.resumeCalls).toBe(afterGesture);
    c.emitState('running');
    expect(engine.state).toBe('running');
    expect(seen).toEqual(['starting', 'suspended', 'running', 'suspended', 'running']);

    // resumeFromGesture is a no-op unless suspended.
    await engine.resumeFromGesture();
    expect(c.resumeCalls).toBe(afterGesture);
  });

  it('resume_rejected_sets_error_state', async () => {
    const { engine, ctx } = fresh({ resumeRejects: true });
    await expect(engine.start('forge')).resolves.toBeUndefined();
    expect(engine.state).toBe('error');
    expect(engine.error?.code).toBe('resume_rejected');
    // The engine carries an i18n key, never user text; the raw cause stays diagnostics-only.
    expect(engine.error?.key).toBe('reader.ambience.error.resume_rejected');
    expect(engine.error?.errorDetail).toContain('NotAllowedError');
    expect(engine.error).not.toHaveProperty('message');
    // The graph that was built is retired, not left running.
    expect(ctx().sources.every((s) => s.stopWhen !== null)).toBe(true);
    engine.stop();
    expect(engine.state).toBe('off');
    expect(engine.error).toBeNull();
  });

  it('resume_that_never_settles_times_out_into_error_state', async () => {
    vi.useFakeTimers();
    FakeContext.instances = [];
    FakeContext.options = { resumeNeverSettles: true };
    const engine = createAmbience({ AudioContextCtor: Ctor });
    const pending = engine.start('forge');
    expect(engine.state).toBe('starting');
    // A deadlocked resume() must not leave the engine 'starting' forever: the watchdog is the only timer.
    await vi.advanceTimersByTimeAsync(RESUME_TIMEOUT_MS - 1);
    expect(engine.state).toBe('starting');
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(engine.state).toBe('error');
    expect(engine.error?.code).toBe('resume_rejected');
    expect(engine.error?.key).toBe('reader.ambience.error.resume_rejected');
    expect(engine.error?.errorDetail).toMatch(/did not settle/);
    const c = FakeContext.instances[0] as FakeContext;
    expect(c.sources.length).toBeGreaterThan(0);
    expect(c.sources.every((s) => s.stopWhen !== null)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    // resumeFromGesture uses the same watchdog.
    const second = fresh({ resumeStaysSuspended: true });
    await second.engine.start('quiet');
    expect(second.engine.state).toBe('suspended');
    second.ctx().opts.resumeNeverSettles = true;
    const resumed = second.engine.resumeFromGesture();
    await vi.advanceTimersByTimeAsync(RESUME_TIMEOUT_MS);
    await resumed;
    expect(second.engine.state).toBe('error');
    expect(second.engine.error?.code).toBe('resume_rejected');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('no_audio_context_sets_error_state_without_throw', async () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    const engine = createAmbience();
    await expect(engine.start('rain')).resolves.toBeUndefined();
    expect(engine.state).toBe('error');
    expect(engine.error?.code).toBe('unsupported');
    expect(engine.error?.key).toBe('reader.ambience.error.unsupported');
    // No cause exists for a missing constructor: the diagnostics field stays absent.
    expect(engine.error?.errorDetail).toBeUndefined();
    expect(() => engine.stop()).not.toThrow();
    expect(() => engine.setVolume(0.3)).not.toThrow();
    await expect(engine.resumeFromGesture()).resolves.toBeUndefined();
    expect(() => engine.dispose()).not.toThrow();

    // A constructor that throws is its own code: the environment exists, initialisation failed.
    class Throwing {
      constructor() {
        throw new Error('NotSupportedError');
      }
    }
    const broken = createAmbience({ AudioContextCtor: Throwing as unknown as typeof AudioContext });
    await expect(broken.start('forge')).resolves.toBeUndefined();
    expect(broken.state).toBe('error');
    expect(broken.error?.code).toBe('init_failed');
    expect(broken.error?.key).toBe('reader.ambience.error.init_failed');
    expect(broken.error?.errorDetail).toContain('NotSupportedError');
  });

  it('dispose_closes_context', async () => {
    const { engine, ctx } = fresh();
    await engine.start('quiet');
    const c = ctx();
    const sources = [...c.sources];
    const listener = vi.fn();
    engine.subscribe(listener);
    engine.dispose();
    expect(c.closeCalls).toBe(1);
    expect(engine.state).toBe('off');
    expect(sources.every((s) => s.stopWhen !== null)).toBe(true);
    // Listeners are cleared; the engine can still be used again with a new context.
    listener.mockClear();
    await engine.start('forge');
    expect(listener).not.toHaveBeenCalled();
    expect(FakeContext.instances.length).toBe(2);
    expect(engine.state).toBe('running');
  });

  it('a_failed_context_creation_after_a_closed_context_is_init_failed_not_graph_failed', async () => {
    // The system closed the context behind the engine's back (audio device lost). The next start tries a fresh
    // context; a constructor failure there is 'init_failed'. It must not be derived from the stale closed ctx.
    const { engine, ctx } = fresh({ initialState: 'running' });
    await engine.start('forge');
    ctx().state = 'closed';
    FakeContext.throwOnConstruct = true;
    await expect(engine.start('rain')).resolves.toBeUndefined();
    FakeContext.throwOnConstruct = false;
    expect(engine.state).toBe('error');
    expect(engine.error?.code).toBe('init_failed');
    expect(engine.error?.key).toBe('reader.ambience.error.init_failed');

    // Same rule after dispose(): the engine is 'error'/'init_failed', never stuck in 'starting' or silently 'off'.
    const second = fresh({ initialState: 'running' });
    await second.engine.start('quiet');
    second.engine.dispose();
    FakeContext.throwOnConstruct = true;
    await expect(second.engine.start('forge')).resolves.toBeUndefined();
    FakeContext.throwOnConstruct = false;
    expect(second.engine.state).toBe('error');
    expect(second.engine.error?.code).toBe('init_failed');
  });

  it('graph_failure_sets_error_state_with_graph_failed_key', async () => {
    const { engine } = fresh({ initialState: 'running', createBufferThrows: true });
    await expect(engine.start('forge')).resolves.toBeUndefined();
    expect(engine.state).toBe('error');
    expect(engine.error?.code).toBe('graph_failed');
    expect(engine.error?.key).toBe('reader.ambience.error.graph_failed');
    expect(engine.error?.errorDetail).toContain('NoBuffers');
  });

  it('error_key_mapping_is_pure_and_named_per_code', () => {
    const expected: Record<AmbienceErrorCode, string> = {
      unsupported: 'reader.ambience.error.unsupported',
      init_failed: 'reader.ambience.error.init_failed',
      resume_rejected: 'reader.ambience.error.resume_rejected',
      graph_failed: 'reader.ambience.error.graph_failed',
    };
    for (const [code, key] of Object.entries(expected) as Array<[AmbienceErrorCode, string]>) {
      expect(errorKeyFor(code), code).toBe(key);
      expect(key.startsWith('reader.ambience.error.')).toBe(true);
    }
  });

  it('every_error_key_exists_in_both_dictionaries', () => {
    const codes: AmbienceErrorCode[] = [
      'unsupported',
      'init_failed',
      'resume_rejected',
      'graph_failed',
    ];
    const enCatalogue: Readonly<Record<string, string>> = en;
    const trCatalogue: Readonly<Record<string, string>> = tr;
    for (const code of codes) {
      const key = errorKeyFor(code);
      // A dictionary entry renamed or deleted in both languages is caught here.
      expect(Object.hasOwn(enCatalogue, key), `${code} in en`).toBe(true);
      expect(Object.hasOwn(trCatalogue, key), `${code} in tr`).toBe(true);
      const enText = enCatalogue[key];
      const trText = trCatalogue[key];
      expect(enText, `${code} en text`).toBeTruthy();
      expect(trText, `${code} tr text`).toBeTruthy();
      // The reader voice is a real translation, never an English copy.
      expect(trText, `${code} en/tr differ`).not.toBe(enText);
    }
  });

  it('stop_during_start_wins_over_late_resume', async () => {
    const { engine } = fresh();
    const pending = engine.start('forge');
    engine.stop();
    await pending;
    expect(engine.state).toBe('off');
  });

  it('ambience_has_no_network_calls', () => {
    // Comments may mention the forbidden APIs ("no AudioWorklet"), so the scan strips comments; strings may
    // contain message text. One timer is allowed: the resume watchdog. It runs only while a resume() is
    // stuck, never during playback: fades and every other schedule stay on the audio clock.
    const { violations, timerCalls } = scanSource(ambienceSource, { allowTimers: 1 });
    expect(violations).toEqual([]);
    expect(timerCalls).toBe(1);
    // The only imports are none: the module is self-contained.
    expect(splitSource(ambienceSource).code).not.toMatch(/^\s*import\s/m);
  });

  it('no_network_scan_flags_each_forbidden_api_in_a_fixture', () => {
    const fixture = [
      // A block-comment opener inside a string must not hide the code after it.
      "const opener = '/*';",
      "fetch('https://example.test/a');",
      'const xhr = new XMLHttpRequest();',
      "const audio = new Audio('a.mp3');",
      "const node = new AudioWorkletNode(ctx, 'x');",
      "ctx.audioWorklet.addModule('x.js');",
      "const blob = 'blob:https://example.test/x';",
      'const url = URL.createObjectURL(new Blob([]));',
      "importScripts('x.js');",
      "const worker = new Worker('w.js');",
      "const shared = new SharedWorker('w.js');",
      "navigator.sendBeacon('/x');",
      "const events = new EventSource('/x');",
      "const socket = new WebSocket('wss://example.test/x');",
      "const mod = import('./x.js');",
      'setTimeout(() => {}, 1);',
      'setInterval(() => {}, 1);',
      'requestAnimationFrame(() => {});',
      // A call hidden inside a template interpolation is still code.
      "const hidden = `x ${fetch('y')}`;",
    ].join('\n');
    const { violations, timerCalls } = scanSource(fixture);
    const rules = violations.map((v) => v.rule);
    for (const rule of [
      'fetch',
      'XMLHttpRequest',
      'new Audio',
      'AudioWorklet',
      'audioWorklet',
      'addModule',
      'importScripts',
      'new Worker',
      'new SharedWorker',
      'WebSocket',
      'EventSource',
      'sendBeacon',
      'createObjectURL',
      'dynamic import',
      'blob URL',
      'URL literal',
      'timer',
    ]) {
      expect(rules, rule).toContain(rule);
    }
    expect(timerCalls).toBe(3);

    // A `'/*'` inside a string does not hide the code after it (the original blind-spot).
    expect(scanSource("const s = '/*'; fetch('x');").violations.map((v) => v.rule)).toContain(
      'fetch',
    );
    // Comments never trigger the scan, whatever they mention.
    expect(
      scanSource(
        "// fetch('x') and new Worker('w')\n/* XMLHttpRequest, importScripts, blob:, https:// */",
      ).violations,
    ).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------ graph tests

describe('winter sound and one-at-a-time', () => {
  it('winter wires a drifting band-pass (LFO on the filter frequency) and a breathing level (LFO on gain)', () => {
    const c = new FakeContext();
    buildGraph(c as unknown as BaseAudioContext, 'winter', { random: seededRandom(5) });
    const oscillators = c.sources.filter((s) => !s.buffer);
    expect(oscillators).toHaveLength(2);
    expect(oscillators.map((o) => o.frequency.value).sort()).toEqual([0.05, 0.07]);
    // 2 LFOs + wind + hearth bed + 2 crackle loops.
    expect(c.sources).toHaveLength(6);
  });

  it('piano builds one looping baked buffer through a lowpass, no timer', () => {
    const c = new FakeContext();
    buildGraph(c as unknown as BaseAudioContext, 'piano', { random: seededRandom(9) });
    const buffers = c.sources.filter((s) => s.buffer);
    expect(buffers).toHaveLength(1);
    expect(buffers[0]?.loop).toBe(true);
    expect(buffers[0]?.buffer?.duration).toBeCloseTo(27.43, 1);
    expect(c.sources).toHaveLength(1);
  });

  it('winter-piano layers hearth and jazz without doubling the engine', () => {
    const c = new FakeContext();
    buildGraph(c as unknown as BaseAudioContext, 'winter-piano', { random: seededRandom(3) });
    expect(c.sources).toHaveLength(7);
    const oscillators = c.sources.filter((s) => !s.buffer);
    expect(oscillators.map((o) => o.frequency.value).sort()).toEqual([0.05, 0.07]);
    expect(c.sources.filter((s) => s.buffer)).toHaveLength(5);
  });

  it('piano is deterministic for a seed and its loop seam stays quiet', () => {
    const render = (seed: number) => {
      const c = new FakeContext();
      const created: Float32Array[] = [];
      const original = c.createBuffer.bind(c);
      c.createBuffer = (...args: [number, number, number]) => {
        const b = original(...args);
        created.push(b.getChannelData());
        return b;
      };
      buildGraph(c as unknown as BaseAudioContext, 'piano', { random: seededRandom(seed) });
      return created[0] as Float32Array;
    };
    const a = render(11);
    const b = render(11);
    expect(Array.from(a.subarray(0, 4000))).toEqual(Array.from(b.subarray(0, 4000)));
    let step = 0;
    for (let i = 1; i < 4000; i += 1) step += Math.abs((a[i] ?? 0) - (a[i - 1] ?? 0));
    const typical = step / 3999;
    expect(Math.abs((a[0] ?? 0) - (a[a.length - 1] ?? 0))).toBeLessThan(typical * 6 + 0.01);
  });

  it('a hidden tab suspends the context and a visible tab resumes only our own suspend', async () => {
    const { engine, ctx } = fresh();
    await engine.start('piano');
    expect(engine.state).toBe('running');
    engine.suspendForVisibility();
    expect(ctx().suspendCalls).toBe(1);
    expect(engine.state).toBe('suspended');
    // A manual/system suspend is not silently resumed by the visibility path.
    const second = fresh();
    await second.engine.start('piano');
    second.ctx().emitState('suspended');
    await second.engine.resumeFromVisibility();
    expect(second.engine.state).toBe('suspended');
  });

  it('no AudioContext exists until start() is called (silent by default)', () => {
    const { engine } = fresh();
    expect(FakeContext.instances).toHaveLength(0);
    engine.setVolume(0.7);
    expect(FakeContext.instances).toHaveLength(0);
    expect(engine.state).toBe('off');
  });

  it('start() silences another playing engine: two sounds never layer', async () => {
    const a = fresh();
    await a.engine.start('forge');
    expect(a.engine.state).toBe('running');
    const b = createAmbience({ AudioContextCtor: Ctor });
    await b.start('winter');
    expect(b.state).toBe('running');
    expect(a.engine.state).toBe('off');
    b.dispose();
    a.engine.dispose();
  });

  it('a disposed engine is no longer touched by later starts', async () => {
    const a = fresh();
    await a.engine.start('quiet');
    a.engine.dispose();
    const b = createAmbience({ AudioContextCtor: Ctor });
    await b.start('rain');
    expect(a.engine.state).toBe('off');
    expect(b.state).toBe('running');
    b.dispose();
  });
});

describe('buildGraph', () => {
  const kinds: AmbienceSound[] = ['forge', 'rain', 'quiet', 'winter'];

  it.each(kinds)('%s builds, starts every source, and stop() ends and disconnects them', (kind) => {
    const c = new FakeContext();
    const graph = buildGraph(c as unknown as BaseAudioContext, kind, { random: seededRandom(1) });
    expect(c.sources.length).toBeGreaterThan(0);
    for (const s of c.sources) expect(s.startArgs).not.toBeNull();
    // Loop starts are offset into the buffer, never beyond its end.
    for (const s of c.sources.filter((x) => x.buffer)) {
      expect(s.loop).toBe(true);
      expect(s.startArgs?.[1]).toBeGreaterThanOrEqual(0);
      expect(s.startArgs?.[1]).toBeLessThan(s.buffer?.duration ?? 0);
    }
    const done = vi.fn();
    graph.stop(2, done);
    graph.stop(3, done); // idempotent
    for (const s of c.sources) expect(s.stopWhen).toBe(2);
    expect(done).not.toHaveBeenCalled();
    for (const s of c.sources) s.fireEnded();
    expect(done).toHaveBeenCalledTimes(1);
    expect((graph.output as unknown as FakeNode).disconnected).toBe(true);
  });

  it('is deterministic for a seeded random source and finite everywhere', () => {
    const bufferOf = (seed: number) => {
      const c = new FakeContext();
      const created: Float32Array[] = [];
      const original = c.createBuffer.bind(c);
      c.createBuffer = (...args: [number, number, number]) => {
        const b = original(...args);
        created.push(b.getChannelData());
        return b;
      };
      buildGraph(c as unknown as BaseAudioContext, 'forge', { random: seededRandom(seed) });
      return created;
    };
    const a = bufferOf(7);
    const b = bufferOf(7);
    const other = bufferOf(8);
    expect(a.length).toBe(3);
    a.forEach((data, i) => {
      expect(Array.from(data.subarray(0, 4000))).toEqual(
        Array.from((b[i] as Float32Array).subarray(0, 4000)),
      );
      expect(data.every(Number.isFinite)).toBe(true);
    });
    expect(Array.from((a[0] as Float32Array).subarray(0, 50))).not.toEqual(
      Array.from((other[0] as Float32Array).subarray(0, 50)),
    );
  });

  it('noise loops do not click at the seam', () => {
    const c = new FakeContext();
    let noise: Float32Array | undefined;
    const original = c.createBuffer.bind(c);
    c.createBuffer = (...args: [number, number, number]) => {
      const b = original(...args);
      noise ??= b.getChannelData();
      return b;
    };
    buildGraph(c as unknown as BaseAudioContext, 'quiet', { random: seededRandom(3) });
    const data = noise as Float32Array;
    let sum = 0;
    for (const v of data) sum += v * v;
    const rms = Math.sqrt(sum / data.length);
    // Brown noise moves slowly: the step across the loop boundary stays within a few typical steps.
    let stepSum = 0;
    for (let i = 1; i < 2000; i += 1)
      stepSum += Math.abs((data[i] as number) - (data[i - 1] as number));
    const typicalStep = stepSum / 1999;
    const seamStep = Math.abs((data[0] as number) - (data[data.length - 1] as number));
    expect(rms).toBeCloseTo(0.14, 2);
    expect(seamStep).toBeLessThan(typicalStep * 8);
  });

  it('scheduleFadeIn ramps 0 -> 1 over the given time on the clock', () => {
    const p = new FakeParam(1);
    scheduleFadeIn(p as unknown as AudioParam, 2, 600);
    expect(p.calls.map((x) => x.method)).toEqual([
      'cancelScheduledValues',
      'setValueAtTime',
      'linearRampToValueAtTime',
    ]);
    expect(p.calls[2]?.args).toEqual([1, 2.6]);
  });
});
