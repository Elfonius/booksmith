// Ambience sound engine: forge, rain, a quiet workshop and the winter smithy, synthesized with the Web Audio API.
//
// Sound rules:
// - Pure synthesis: no sound files, no network, no AudioWorklet, no blob: URLs. Noise is baked once per start
//   into short looping buffers and shaped with biquad filters; crackles and ticks are baked into the loops, so
//   nothing needs a JavaScript timer while playing.
// - Never starts by itself: `start()` must be called inside a user gesture (it creates and resumes the context
//   synchronously, before its first await).
// - The user-facing level is a 0..1 slider (default 0.18) that maps linearly onto the master gain 0..0.5, so
//   every part of the slider moves the sound: 0.18 -> gain 0.09, 0.5 -> 0.25, 1 -> 0.5 (the ceiling). The
//   `volume` getter reports the slider value, not the gain. A 600 ms fade-in and a fade-out on stop are both
//   scheduled on the audio clock (AudioParam ramps against `ctx.currentTime`).
// - The one exception to the audio-clock rule is a resume() watchdog (RESUME_TIMEOUT_MS): a browser may leave
//   resume() pending forever when autoplay is refused, and the engine must not stay 'starting' forever. The
//   timer runs once per start/resume attempt and is cleared as soon as resume() settles; it never runs during
//   playback, where every fade and schedule stays on the audio clock.
// - One sound at a time (app level): every engine registers itself, and `start()` stops any other engine that is
//   still playing (the reader popover and the app-level control share the sound, never layer two).
// - A context that stays `suspended` (sleep, autoplay policy) is reported as state 'suspended'; playback only
//   continues through `resumeFromGesture()`. A missing context or a rejected/timed-out resume() is state 'error',
//   never a throw.

/** The reader popover's sounds. */
export type AmbienceKind = 'forge' | 'rain' | 'quiet';
/** Every sound the engine can synthesize: the reader's three plus the app-level winter night, piano and both. */
export type AmbienceSound = AmbienceKind | 'winter' | 'piano' | 'winter-piano';
export type AmbienceState = 'off' | 'starting' | 'running' | 'suspended' | 'error';
export type AmbienceErrorCode = 'unsupported' | 'init_failed' | 'resume_rejected' | 'graph_failed';

export interface AmbienceError {
  readonly code: AmbienceErrorCode;
  /** i18n key (EN + TR in src/i18n) the reader resolves; the engine never carries user text. */
  readonly key: string;
  /** Raw cause text for logs and tests only: never rendered to the reader. */
  readonly errorDetail?: string;
}

/**
 * Error code to i18n key. Pure and total: the visible wording lives in `src/i18n/{en,tr}.ts`
 * (`reader.ambience.error.*`), so the engine owns no user-facing string and needs no import.
 */
const ERROR_KEYS: Readonly<Record<AmbienceErrorCode, string>> = {
  unsupported: 'reader.ambience.error.unsupported',
  init_failed: 'reader.ambience.error.init_failed',
  resume_rejected: 'reader.ambience.error.resume_rejected',
  graph_failed: 'reader.ambience.error.graph_failed',
};

/** The i18n key for an error code. The raw cause is reported separately as `AmbienceError.errorDetail`. */
export function errorKeyFor(code: AmbienceErrorCode): string {
  return ERROR_KEYS[code];
}

export interface AmbienceEngine {
  /** Call inside a user gesture. Never rejects: failures end in state 'error'. */
  start(kind: AmbienceSound): Promise<void>;
  /** Fades out on the audio clock (default 400 ms) and releases the graph. */
  stop(fadeMs?: number): void;
  /** Slider value 0..1; it maps linearly onto the master gain 0..0.5 (v=1 -> 0.5). Default 0.18. */
  setVolume(v: number): void;
  /** Continue from a user gesture when the context is 'suspended'. */
  resumeFromGesture(): Promise<void>;
  /** Hide the tab/window: suspend playback without forgetting the selected mix. */
  suspendForVisibility(): void;
  /** Show the tab/window: resume only if the suspension came from `suspendForVisibility`. */
  resumeFromVisibility(): Promise<void>;
  readonly state: AmbienceState;
  readonly error: AmbienceError | null;
  /** The slider value set through `setVolume` (0..1), not the mapped master gain. */
  readonly volume: number;
  /** Called after every state change. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Closes the context and cuts the sound immediately: the app-quit path, deliberately without a fade. */
  dispose(): void;
}

export interface BuiltGraph {
  output: AudioNode;
  /** Stops every source at the audio-clock time `when` (default: now), then disconnects the graph and calls `onDone`. */
  stop(when?: number, onDone?: () => void): void;
}

export interface BuildGraphOptions {
  /** Random source in [0, 1). Defaults to Math.random; the render check passes a seeded one. */
  random?: () => number;
}

export const FADE_IN_MS = 600;
export const FADE_OUT_MS = 400;
/** User-facing slider value (0..1). The mapped master gain at this level is 0.09. */
export const DEFAULT_VOLUME = 0.18;
export const MAX_MASTER_GAIN = 0.5;
/** A resume() that has not settled after this long is treated as rejected (see the header note). */
export const RESUME_TIMEOUT_MS = 1000;
/** Old graph fades out this long while its replacement fades in. */
const REPLACE_FADE_MS = 150;
const VOLUME_SMOOTHING_S = 0.05;

/** Small deterministic PRNG (mulberry32) for repeatable renders and tests. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Schedules the 0 -> 1 fade-in ramp on the audio clock. `now` is the context's `currentTime`. */
export function scheduleFadeIn(param: AudioParam, now: number, ms: number = FADE_IN_MS): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(0, now);
  param.linearRampToValueAtTime(1, now + ms / 1000);
}

/** Schedules a ramp from the current value to 0 on the audio clock. */
export function scheduleFadeOut(param: AudioParam, now: number, ms: number): void {
  const seconds = Number.isFinite(ms) ? Math.max(0, ms) / 1000 : FADE_OUT_MS / 1000;
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(0, now + seconds);
}

/** Slider 0..1 maps LINEARLY onto master gain 0..MAX_MASTER_GAIN (0.25 -> 0.125, 1 -> 0.5). */
function masterGainFor(volume: number): number {
  return Math.min(Math.max(volume, 0), 1) * MAX_MASTER_GAIN;
}

const TIMED_OUT: unique symbol = Symbol('timed-out');

/**
 * Resolves with the promise's value, or TIMED_OUT after `ms`. This watchdog is the engine's only non-audio-clock
 * timer: a resume() refused by the autoplay policy can stay pending forever, and no browser event reports that.
 * The timer is cleared as soon as the promise settles, so no timer exists during normal playback.
 */
function settleWithin<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  return new Promise<T | typeof TIMED_OUT>((resolve, reject) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause) => {
        clearTimeout(timer);
        reject(cause);
      },
    );
  });
}

// ---------------------------------------------------------------------------------------------- baking

type Random = () => number;
type NoiseKind = 'brown' | 'pink' | 'white';

function bake(
  ctx: BaseAudioContext,
  seconds: number,
  fill: (data: Float32Array, sampleRate: number) => void,
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(2, Math.round(sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  fill(buffer.getChannelData(0), sampleRate);
  return buffer;
}

function scaleToRms(data: Float32Array, targetRms: number): void {
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) sum += (data[i] ?? 0) ** 2;
  const rms = Math.sqrt(sum / data.length);
  if (rms === 0) return;
  const k = targetRms / rms;
  for (let i = 0; i < data.length; i += 1) data[i] = (data[i] ?? 0) * k;
}

/** Looping noise. The loop seam is cross-faded with the signal's own continuation, so it does not click. */
function fillNoise(
  data: Float32Array,
  sampleRate: number,
  type: NoiseKind,
  random: Random,
  targetRms: number,
): void {
  const n = data.length;
  const seam = Math.min(Math.floor(n / 4), Math.round(sampleRate * 0.05));
  const raw = new Float32Array(n + seam);
  let brown = 0;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const w = random() * 2 - 1;
    if (type === 'brown') {
      brown = (brown + 0.02 * w) / 1.02;
      raw[i] = brown;
    } else if (type === 'pink') {
      // Paul Kellet's economy pink-noise filter (public-domain DSP recipe).
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      raw[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    } else {
      raw[i] = w;
    }
  }
  for (let i = 0; i < n; i += 1) {
    if (i < seam) {
      const t = i / seam;
      data[i] = (raw[i] ?? 0) * t + (raw[n + i] ?? 0) * (1 - t);
    } else {
      data[i] = raw[i] ?? 0;
    }
  }
  scaleToRms(data, targetRms);
}

interface CrackleSpec {
  minGapS: number;
  maxGapS: number;
  bigChance: number;
}

/** Sparse decaying noise bursts: small pops and the occasional larger crack. */
function fillCrackles(data: Float32Array, sampleRate: number, random: Random, spec: CrackleSpec) {
  const n = data.length;
  let at = random() * spec.maxGapS;
  for (;;) {
    const big = random() < spec.bigChance;
    const burst = Math.round(sampleRate * (big ? 0.03 : 0.012));
    const start = Math.round(at * sampleRate);
    if (start + burst >= n) break;
    const amp = big ? 0.5 + random() * 0.3 : 0.12 + random() * 0.25;
    for (let i = 0; i < burst; i += 1) {
      const env = (1 - i / burst) ** 3;
      data[start + i] = (data[start + i] ?? 0) + (random() * 2 - 1) * amp * env;
    }
    at += spec.minGapS + random() * (spec.maxGapS - spec.minGapS);
  }
}

/** Soft sine "tick" every 6-16 s: 10 ms linear attack to 0.05, then exponential decay to 0.0008 by 350 ms. */
function fillTicks(data: Float32Array, sampleRate: number, random: Random): void {
  const n = data.length;
  const peak = 0.05;
  const floor = 0.0008;
  const attackS = 0.01;
  const decayS = 0.34;
  const total = Math.round(sampleRate * (attackS + decayS + 0.05));
  let at = 2 + random() * 3;
  for (;;) {
    const start = Math.round(at * sampleRate);
    if (start + total >= n) break;
    const freq = 700 + random() * 500;
    for (let i = 0; i < total; i += 1) {
      const t = i / sampleRate;
      const env =
        t < attackS
          ? (peak * t) / attackS
          : peak * (floor / peak) ** (Math.min(t - attackS, decayS) / decayS);
      data[start + i] = (data[start + i] ?? 0) + Math.sin(2 * Math.PI * freq * t) * env;
    }
    at += 6 + random() * 10;
  }
}

// ---------------------------------------------------------------------------------------------- jazz piano

/**
 * Room > Workshop jazz piano: 8 bars, 70 BPM, a ii-V-I line. The sound is baked once and played as a
 * loop; there is no timer while playing. Chords/walking line are original; no copyrighted melody is used.
 * Seeded randomness changes the inversions and the placement of the sparse pentatonic melody; the same seed produces the same
 * bytes.
 */
export const JAZZ_BPM = 70;
export const JAZZ_BARS = 8;
/** 16 kHz: enough for a warm/lo-fi Rhodes (above 6 kHz is lowpassed anyway); the 8-bar loop memory stays small. */
export const JAZZ_SAMPLE_RATE = 16000;
/** Beats per bar (4/4) and loop length in seconds. */
export const JAZZ_BEATS_PER_BAR = 4;
export const JAZZ_SECONDS = (JAZZ_BARS * JAZZ_BEATS_PER_BAR * 60) / JAZZ_BPM;

interface JazzChord {
  readonly root: number;
  readonly notes: readonly number[];
}

/** Two ii-V-I bars of four: Dm9 G13 Cmaj9 A7b9 | Fmaj7 Em7 Dm7 G7sus. */
const JAZZ_CHORDS: readonly JazzChord[] = [
  { root: 38, notes: [53, 57, 60, 64] }, // Dm9
  { root: 43, notes: [59, 64, 65, 69] }, // G13
  { root: 48, notes: [52, 55, 59, 62] }, // Cmaj9
  { root: 45, notes: [55, 61, 65, 70] }, // A7b9
  { root: 41, notes: [52, 57, 60, 64] }, // Fmaj7
  { root: 40, notes: [55, 59, 62, 66] }, // Em7(9)
  { root: 38, notes: [53, 57, 60, 64] }, // Dm7(9)
  { root: 43, notes: [55, 60, 62, 65] }, // G7sus
];

/** D minor pentatonic: the sparse melody comes only from this scale and from random gaps. */
const JAZZ_PENTATONIC = [62, 65, 67, 69, 72, 74, 77, 79, 81] as const;

function midiHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** 4096-sample sine table: linear lookup instead of Math.sin calls for 112 notes x 5 harmonics. */
const SINE_SIZE = 4096;
const SINE_TABLE = (() => {
  const table = new Float32Array(SINE_SIZE + 1);
  for (let i = 0; i <= SINE_SIZE; i += 1) table[i] = Math.sin((2 * Math.PI * i) / SINE_SIZE);
  return table;
})();

/** Phase is 0..1 turns; linear interpolation in the table. */
function sineAt(turn: number): number {
  const x = (turn - Math.floor(turn)) * SINE_SIZE;
  const i = x | 0;
  const f = x - i;
  return (SINE_TABLE[i] ?? 0) * (1 - f) + (SINE_TABLE[i + 1] ?? 0) * f;
}

/** Adds a note to the looping buffer; 5 ms attack, soft exponential decay and a short release. */
function addJazzNote(
  data: Float32Array,
  sampleRate: number,
  startSeconds: number,
  durationSeconds: number,
  midi: number,
  velocity: number,
  phase: number,
): void {
  const n = data.length;
  const start = Math.round(startSeconds * sampleRate);
  const duration = Math.max(0.08, durationSeconds);
  const total = Math.min(n, Math.round(duration * sampleRate));
  const freq = midiHz(midi);
  const attackSamples = Math.max(1, Math.round(0.005 * sampleRate));
  const decay = 1.15 + Math.max(0, 70 - midi) * 0.025;
  const release = Math.min(0.28, duration * 0.3);
  const releaseStart = duration - release;
  // Rhodes/piano harmonics: fundamental + second/third body + a short "tine" ring.
  const ratios = [1, 2.002, 3.004, 4.01, 6.02] as const;
  const amps = [1, 0.36, 0.16, 0.07, 0.026] as const;
  const phases = ratios.map((ratio) => (phase / (2 * Math.PI) + ratio * 0.11) % 1);
  const incs = ratios.map((ratio) => (freq * ratio) / sampleRate);
  const bellInc = (freq * 8.01) / sampleRate;
  let bellPhase = phase / (2 * Math.PI);
  let decayEnv = 1;
  const decayMul = Math.exp(-1 / (sampleRate * decay));
  let bellEnv = 0.045;
  const bellMul = Math.exp(-1 / (sampleRate * 0.065));
  for (let i = 0; i < total; i += 1) {
    const t = i / sampleRate;
    let env = decayEnv;
    if (i < attackSamples) env *= i / attackSamples;
    if (t > releaseStart) env *= Math.max(0, (duration - t) / release);
    if (env <= 0) {
      decayEnv *= decayMul;
      bellEnv *= bellMul;
    } else {
      let sample = 0;
      for (let k = 0; k < ratios.length; k += 1) {
        sample += sineAt(phases[k] ?? 0) * (amps[k] ?? 0);
        phases[k] = ((phases[k] ?? 0) + (incs[k] ?? 0)) % 1;
      }
      sample += sineAt(bellPhase) * bellEnv;
      bellPhase = (bellPhase + bellInc) % 1;
      const idx = (start + i) % n;
      data[idx] = (data[idx] ?? 0) + sample * env * velocity * 0.085;
      decayEnv *= decayMul;
      bellEnv *= bellMul;
    }
  }
}

/** Bakes the 8-bar jazz piano loop into a mono Float32Array; notes wrap around to the start for a seamless loop. */
export function bakeJazzPiano(random: () => number): { data: Float32Array; sampleRate: number } {
  const sampleRate = JAZZ_SAMPLE_RATE;
  const length = Math.round(JAZZ_SECONDS * sampleRate);
  const data = new Float32Array(length);
  const beat = 60 / JAZZ_BPM;
  const bar = beat * JAZZ_BEATS_PER_BAR;
  const swing = 0.64;
  const melodySlots = [0, 0.64, 1.28, 2.64, 3.28, 3.64];
  let melodyCount = 0;
  for (let b = 0; b < JAZZ_BARS; b += 1) {
    const chord = JAZZ_CHORDS[b % JAZZ_CHORDS.length];
    if (chord === undefined) continue;
    const start = b * bar;
    const rotate = Math.floor(random() * chord.notes.length);
    const voicing = [...chord.notes.slice(rotate), ...chord.notes.slice(0, rotate)];
    // Left hand: root, on beats 1 and 3; right hand: soft comping on the swing eighths of 2 and 4.
    addJazzNote(data, sampleRate, start, 2.6, chord.root, 0.55, 0.2);
    addJazzNote(data, sampleRate, start + 2 * beat, 2.2, chord.root, 0.42, 1.4);
    const compAt = [0.0, beat * 2 + beat * swing, beat * 3];
    compAt.forEach((offset, i) => {
      const velocity = i === 0 ? 0.5 : 0.34;
      voicing.forEach((note, j) => {
        addJazzNote(
          data,
          sampleRate,
          start + offset + j * 0.012,
          1.45 + random() * 0.35,
          note,
          velocity * (0.82 + random() * 0.18),
          random() * Math.PI * 2,
        );
      });
    });
    // Sparse melody: 45% of bars are skipped; when played, 1-2 short notes. The source scale is an original pentatonic.
    if (random() < 0.55 && melodyCount < 14) {
      const count = random() < 0.28 ? 2 : 1;
      for (let m = 0; m < count; m += 1) {
        const slot = melodySlots[Math.floor(random() * melodySlots.length)] ?? 0;
        const note =
          JAZZ_PENTATONIC[Math.floor(random() * JAZZ_PENTATONIC.length)] ?? JAZZ_PENTATONIC[0];
        addJazzNote(
          data,
          sampleRate,
          start + slot + m * beat * 0.5,
          0.9 + random() * 0.8,
          note,
          0.3 + random() * 0.18,
          random() * Math.PI * 2,
        );
        melodyCount += 1;
      }
    }
  }
  // Light chorus: a second copy delayed 9-13 ms by a 0.17 Hz LFO that completes a whole number of turns per loop.
  const chorusCycles = Math.max(1, Math.round(0.17 * JAZZ_SECONDS));
  const chorusHz = chorusCycles / JAZZ_SECONDS;
  const baseDelay = Math.round(0.011 * sampleRate);
  const depth = Math.round(0.002 * sampleRate);
  const wet = data.slice();
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const delay = baseDelay + Math.round(depth * Math.sin(2 * Math.PI * chorusHz * t));
    const j = (i - delay + length) % length;
    data[i] = (data[i] ?? 0) * 0.78 + (wet[j] ?? 0) * 0.22;
  }
  // Very light tremolo; again a whole number of turns per loop (no jump at the seam).
  const tremoloCycles = Math.max(1, Math.round(4.2 * JAZZ_SECONDS));
  const tremoloHz = tremoloCycles / JAZZ_SECONDS;
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const gain = 0.965 + 0.035 * Math.sin(2 * Math.PI * tremoloHz * t);
    data[i] = (data[i] ?? 0) * gain;
  }
  // Small-room feel: muffled, rounded copies delayed 23/41 ms.
  const room = data.slice();
  for (const [delayMs, mix] of [
    [23, 0.09],
    [41, 0.055],
  ] as const) {
    const delay = Math.round((delayMs / 1000) * sampleRate);
    for (let i = 0; i < length; i += 1) {
      const j = (i - delay + length) % length;
      data[i] = (data[i] ?? 0) + (room[j] ?? 0) * mix;
    }
  }
  let peak = 0;
  for (const v of data) peak = Math.max(peak, Math.abs(v));
  if (peak > 0) {
    const k = 0.82 / peak;
    for (let i = 0; i < length; i += 1) data[i] = (data[i] ?? 0) * k;
  }
  return { data, sampleRate };
}

/** Wires the jazz piano into the graph: loop source + low-pass + muffled output. */
function addJazzPiano(
  ctx: BaseAudioContext,
  output: AudioNode,
  random: () => number,
  nodes: AudioNode[],
  sources: AudioScheduledSourceNode[],
  filter: (type: BiquadFilterType, frequency: number, q?: number) => BiquadFilterNode,
  gain: (value: number, destination: AudioNode) => GainNode,
): void {
  const baked = bakeJazzPiano(random);
  const buffer = ctx.createBuffer(1, baked.data.length, baked.sampleRate);
  buffer.getChannelData(0).set(baked.data);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  const tone = filter('lowpass', 2600, 0.4);
  source.connect(tone);
  tone.connect(gain(0.42, output));
  source.start(0);
  sources.push(source);
  nodes.push(source);
}

// ---------------------------------------------------------------------------------------------- graph

/**
 * Builds the synthesis graph for one ambience kind. `output` is a gain node already mixed to a safe level
 * (peak well below 1 at unity); the caller adds fade and master gain after it.
 */
export function buildGraph(
  ctx: BaseAudioContext,
  kind: AmbienceSound,
  options: BuildGraphOptions = {},
): BuiltGraph {
  const random = options.random ?? Math.random;
  const nodes: AudioNode[] = [];
  const sources: AudioScheduledSourceNode[] = [];

  const output = ctx.createGain();
  nodes.push(output);

  const gain = (value: number, destination: AudioNode): GainNode => {
    const g = ctx.createGain();
    g.gain.value = value;
    g.connect(destination);
    nodes.push(g);
    return g;
  };

  const filter = (type: BiquadFilterType, frequency: number, q?: number): BiquadFilterNode => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    if (q !== undefined) f.Q.value = q;
    nodes.push(f);
    return f;
  };

  /** buffer -> filters... -> destination; the source starts at a random loop offset. */
  const layer = (
    buffer: AudioBuffer,
    filters: BiquadFilterNode[],
    destination: AudioNode,
  ): void => {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    let tail: AudioNode = source;
    for (const f of filters) {
      tail.connect(f);
      tail = f;
    }
    tail.connect(destination);
    source.start(0, random() * buffer.duration);
    sources.push(source);
    nodes.push(source);
  };

  /** Winter ambience: muffled wind outside (slow band sweep), a hearth bed inside + sparse crackles. */
  const addWinterBed = (): void => {
    // Muffled wind outside: brown noise through a band-pass whose centre drifts slowly (0.07 Hz LFO) and whose
    // level breathes (0.05 Hz), so the gusts never repeat audibly. Inside: a low hearth bed and sparse crackles
    // from the forge recipe at a lower level. No wood creaks: the loops stay free of one-shot events.
    const windBody = gain(0.8, output);
    const windBand = filter('bandpass', 320, 0.55);
    layer(
      bake(ctx, 24, (d, sr) => fillNoise(d, sr, 'brown', random, 0.2)),
      [windBand, filter('lowpass', 900)],
      windBody,
    );
    const sweep = ctx.createOscillator();
    sweep.frequency.value = 0.07;
    const sweepDepth = ctx.createGain();
    sweepDepth.gain.value = 140;
    sweep.connect(sweepDepth);
    sweepDepth.connect(windBand.frequency);
    sweep.start(0);
    const breath = ctx.createOscillator();
    breath.frequency.value = 0.05;
    const breathDepth = ctx.createGain();
    breathDepth.gain.value = 0.3;
    breath.connect(breathDepth);
    breathDepth.connect(windBody.gain);
    breath.start(0);
    sources.push(sweep, breath);
    nodes.push(sweep, sweepDepth, breath, breathDepth);
    layer(
      bake(ctx, 20, (d, sr) => fillNoise(d, sr, 'brown', random, 0.1)),
      [filter('lowpass', 380)],
      gain(0.45, output),
    );
    for (const [centre, spec] of [
      [1800, { minGapS: 0.18, maxGapS: 1.4, bigChance: 0.12 }],
      [3600, { minGapS: 0.25, maxGapS: 1.8, bigChance: 0.1 }],
    ] as const) {
      layer(
        bake(ctx, 20, (d, sr) => fillCrackles(d, sr, random, spec)),
        [filter('bandpass', centre, 0.9)],
        gain(0.3, output),
      );
    }
  };

  if (kind === 'forge') {
    const bed = gain(0.9, output);
    layer(
      bake(ctx, 20, (d, sr) => fillNoise(d, sr, 'brown', random, 0.12)),
      [filter('lowpass', 420)],
      bed,
    );
    for (const [centre, spec] of [
      [1800, { minGapS: 0.08, maxGapS: 0.8, bigChance: 0.12 }],
      [3600, { minGapS: 0.12, maxGapS: 0.9, bigChance: 0.1 }],
    ] as const) {
      layer(
        bake(ctx, 20, (d, sr) => fillCrackles(d, sr, random, spec)),
        [filter('bandpass', centre, 0.9)],
        gain(0.5, output),
      );
    }
  } else if (kind === 'rain') {
    const body = gain(0.55, output);
    layer(
      bake(ctx, 10, (d, sr) => fillNoise(d, sr, 'pink', random, 0.3)),
      [filter('highpass', 500), filter('lowpass', 6500)],
      body,
    );
    layer(
      bake(ctx, 10, (d, sr) => fillNoise(d, sr, 'white', random, 0.2)),
      [filter('bandpass', 2800, 0.7)],
      gain(0.22, output),
    );
    // Slow swell: a 0.11 Hz oscillator breathes on the body gain.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.11;
    const depth = ctx.createGain();
    depth.gain.value = 0.12;
    lfo.connect(depth);
    depth.connect(body.gain);
    lfo.start(0);
    sources.push(lfo);
    nodes.push(lfo, depth);
  } else if (kind === 'winter') {
    addWinterBed();
  } else if (kind === 'piano') {
    addJazzPiano(ctx, output, random, nodes, sources, filter, gain);
  } else if (kind === 'winter-piano') {
    addWinterBed();
    addJazzPiano(ctx, output, random, nodes, sources, filter, gain);
  } else {
    layer(
      bake(ctx, 20, (d, sr) => fillNoise(d, sr, 'brown', random, 0.14)),
      [filter('lowpass', 170)],
      gain(0.7, output),
    );
    layer(
      bake(ctx, 36, (d, sr) => fillTicks(d, sr, random)),
      [],
      gain(1, output),
    );
  }

  let stopped = false;
  return {
    output,
    stop(when = 0, onDone) {
      if (stopped) return;
      stopped = true;
      let pending = sources.length;
      const finish = (): void => {
        for (const node of nodes) safeDisconnect(node);
        onDone?.();
      };
      if (pending === 0) {
        finish();
        return;
      }
      for (const source of sources) {
        source.onended = () => {
          pending -= 1;
          if (pending === 0) finish();
        };
        try {
          source.stop(when);
        } catch {
          // Source never started or already stopped: nothing left to wait for.
          pending -= 1;
        }
      }
      if (pending <= 0) finish();
    },
  };
}

function safeDisconnect(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // Already disconnected.
  }
}

// ---------------------------------------------------------------------------------------------- engine

interface ActiveGraph {
  graph: BuiltGraph;
  fade: GainNode;
}

type AudioContextCtor = typeof AudioContext;

function resolveCtor(explicit: AudioContextCtor | undefined): AudioContextCtor | undefined {
  if (explicit) return explicit;
  const g = globalThis as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return g.AudioContext ?? g.webkitAudioContext;
}

function describe(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

export interface AmbienceDeps {
  AudioContextCtor?: typeof AudioContext;
  /** Random source for the synthesis (default Math.random); the offline render check passes a seeded one. */
  random?: () => number;
}

/** Every live engine (never disposed): `start()` silences the others so two sounds never layer. */
const registry = new Set<AmbienceEngine>();

function isPlayingState(state: AmbienceState): boolean {
  return state === 'starting' || state === 'running' || state === 'suspended';
}

export function createAmbience(deps: AmbienceDeps = {}): AmbienceEngine {
  let state: AmbienceState = 'off';
  let error: AmbienceError | null = null;
  let volume = DEFAULT_VOLUME;
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let active: ActiveGraph | null = null;
  /** True only when this engine suspended the context because the tab/window became hidden. */
  let hiddenSuspend = false;
  /** Bumped by every start/stop/dispose so late async results of an older call are ignored. */
  let token = 0;
  const listeners = new Set<() => void>();

  const setState = (next: AmbienceState, err: AmbienceError | null = null): void => {
    if (state === next && error === err) return;
    state = next;
    error = err;
    for (const listener of [...listeners]) listener();
  };

  const retire = (a: ActiveGraph, fadeMs: number): void => {
    if (!ctx) return;
    const now = ctx.currentTime;
    scheduleFadeOut(a.fade.gain, now, fadeMs);
    const seconds = Number.isFinite(fadeMs) ? Math.max(0, fadeMs) / 1000 : FADE_OUT_MS / 1000;
    a.graph.stop(now + seconds, () => safeDisconnect(a.fade));
  };

  const onContextStateChange = (): void => {
    if (!ctx || !active) return;
    if (state !== 'running' && state !== 'suspended') return;
    const contextState = String(ctx.state);
    if (contextState === 'running') setState('running');
    else if (contextState === 'suspended' || contextState === 'interrupted') setState('suspended');
  };

  const ensureContext = (Ctor: AudioContextCtor): AudioContext => {
    if (ctx && String(ctx.state) !== 'closed') return ctx;
    const created = new Ctor({ latencyHint: 'playback' });
    const gainNode = created.createGain();
    gainNode.gain.value = masterGainFor(volume);
    gainNode.connect(created.destination);
    created.addEventListener('statechange', onContextStateChange);
    ctx = created;
    master = gainNode;
    return created;
  };

  const fail = (code: AmbienceErrorCode, cause?: unknown): void => {
    if (active) {
      retire(active, 0);
      active = null;
    }
    const key = errorKeyFor(code);
    const errorDetail = cause === undefined ? undefined : describe(cause);
    setState('error', errorDetail === undefined ? { code, key } : { code, key, errorDetail });
  };

  const engine: AmbienceEngine = {
    get state() {
      return state;
    },
    get error() {
      return error;
    },
    get volume() {
      return volume;
    },

    async start(kind) {
      const mine = ++token;
      hiddenSuspend = false;
      for (const other of registry) {
        if (other !== engine && isPlayingState(other.state)) other.stop();
      }
      const Ctor = resolveCtor(deps.AudioContextCtor);
      if (!Ctor) {
        fail('unsupported', undefined);
        return;
      }
      setState('starting');
      // The failing stage decides the error code. Never derive it from `ctx`: a context the browser left closed
      // would misreport a constructor failure as 'graph_failed'.
      let stage: 'context' | 'resume' | 'graph' = 'context';
      let resumed: Promise<void>;
      try {
        // Created and resumed synchronously: this is what keeps the call inside the user gesture.
        const context = ensureContext(Ctor);
        stage = 'resume';
        resumed = String(context.state) === 'running' ? Promise.resolve() : context.resume();
        stage = 'graph';
        if (active) retire(active, REPLACE_FADE_MS);
        const fade = context.createGain();
        scheduleFadeIn(fade.gain, context.currentTime);
        const graph = buildGraph(context, kind, { random: deps.random });
        graph.output.connect(fade);
        fade.connect(master as GainNode);
        active = { graph, fade };
      } catch (cause) {
        if (mine === token) {
          const code =
            stage === 'context'
              ? 'init_failed'
              : stage === 'resume'
                ? 'resume_rejected'
                : 'graph_failed';
          fail(code, cause);
        }
        return;
      }
      try {
        const outcome = await settleWithin(resumed, RESUME_TIMEOUT_MS);
        if (outcome === TIMED_OUT) {
          if (mine === token) {
            fail(
              'resume_rejected',
              new Error(`resume() did not settle within ${RESUME_TIMEOUT_MS} ms`),
            );
          }
          return;
        }
      } catch (cause) {
        if (mine === token) fail('resume_rejected', cause);
        return;
      }
      if (mine !== token) return;
      setState(ctx && String(ctx.state) === 'running' ? 'running' : 'suspended');
    },

    stop(fadeMs = FADE_OUT_MS) {
      token += 1;
      hiddenSuspend = false;
      if (active) {
        retire(active, fadeMs);
        active = null;
      }
      setState('off');
    },

    setVolume(v) {
      if (!Number.isFinite(v)) return;
      volume = Math.min(Math.max(v, 0), 1);
      if (ctx && master) {
        master.gain.setTargetAtTime(masterGainFor(volume), ctx.currentTime, VOLUME_SMOOTHING_S);
      }
    },

    async resumeFromGesture() {
      if (!ctx || !active || state !== 'suspended') return;
      hiddenSuspend = false;
      const mine = token;
      const context = ctx;
      try {
        const outcome = await settleWithin(context.resume(), RESUME_TIMEOUT_MS);
        if (outcome === TIMED_OUT) {
          if (mine === token) {
            fail(
              'resume_rejected',
              new Error(`resume() did not settle within ${RESUME_TIMEOUT_MS} ms`),
            );
          }
          return;
        }
      } catch (cause) {
        if (mine === token) fail('resume_rejected', cause);
        return;
      }
      if (mine !== token) return;
      setState(String(context.state) === 'running' ? 'running' : 'suspended');
    },

    suspendForVisibility() {
      if (!ctx || !active || state !== 'running') return;
      hiddenSuspend = true;
      try {
        void Promise.resolve(ctx.suspend()).catch(() => undefined);
        setState('suspended');
      } catch {
        hiddenSuspend = false;
      }
    },

    async resumeFromVisibility() {
      if (!hiddenSuspend || !ctx || !active || state !== 'suspended') return;
      hiddenSuspend = false;
      const mine = token;
      const context = ctx;
      try {
        await context.resume();
      } catch {
        return;
      }
      if (mine !== token) return;
      setState(String(context.state) === 'running' ? 'running' : 'suspended');
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose() {
      // Deliberately an abrupt cut, without a fade: dispose() runs on app quit, where a fade would need a timer
      // whose callback may never run because the window is closing. Closing the context stops every source at
      // once; buildGraph.stop still disconnects the nodes where the browser delivers onended.
      token += 1;
      hiddenSuspend = false;
      const context = ctx;
      if (active) {
        active.graph.stop(0);
        safeDisconnect(active.fade);
        active = null;
      }
      ctx = null;
      master = null;
      if (context) {
        context.removeEventListener('statechange', onContextStateChange);
        try {
          void Promise.resolve(context.close()).catch(() => undefined);
        } catch {
          // Already closed.
        }
      }
      setState('off');
      listeners.clear();
      registry.delete(engine);
    },
  };
  registry.add(engine);
  return engine;
}
