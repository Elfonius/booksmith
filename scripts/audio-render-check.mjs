// Render check: renders each ambience kind offline (OfflineAudioContext) in headless Chromium through the real
// engine (createAmbience + start()) and proves the signal exists, does not clip or saturate, contains no NaN, starts
// softly with the engine's own 600 ms fade, keeps the quiet kind's lowpass, and that the three kinds differ.
// What it cannot prove (headless, nothing is heard): timbre, pleasantness and loudness. Those are accepted by ear
// in a listening test.
//
//   node scripts/audio-render-check.mjs [--json]
//
// The page imports src/audio/ambience.ts after Node strips its types, so the check exercises the product code, not
// a copy. playwright-core is loaded only through ./lib/browser.mjs.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { findHeadlessShell, launchHeadless } from './lib/browser.mjs';
import { optionalImport } from './lib/optional-dep.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const KINDS = ['forge', 'rain', 'quiet'];
export const SAMPLE_RATE = 44100;
export const SECONDS = 3;
export const FADE_IN_MS = 600;
export const SEED = 20261105;

/** A sample at or above this magnitude counts as saturating. */
export const SATURATION_LEVEL = 0.999;
/** A run of this many consecutive saturating samples is clipping, even when peak never reaches 1. */
export const SATURATION_RUN = 3;

/** Pass criteria. */
export const LIMITS = {
  rmsMin: 0.001,
  rmsMax: 0.5,
  /** Peak must be STRICTLY below full scale. */
  peakMax: 1,
  /** A saturation run of this length (or longer) fails the kind. */
  saturationRunMax: SATURATION_RUN,
  /** Peak of the first 100 ms must be at most this share of the peak of the last second (fade-in proof). */
  fadeRatioMax: 0.3,
  /** Total-variation distance between two kinds' band-energy shares (0 identical .. 1 disjoint). */
  separationMin: 0.1,
  /** Quiet keeps its 170 Hz lowpass: at most this share of its power may sit above 1 kHz. */
  quietHighShareMax: 0.02,
};

/** Band edges in Hz; the last band runs to Nyquist. */
export const BAND_EDGES = [0, 100, 300, 1000, 3000];

// ------------------------------------------------------------------------------------------- analysis

/**
 * @param {ArrayLike<number>} samples mono samples
 * @param {number} sampleRate
 */
export function measure(samples, sampleRate) {
  let sumSquares = 0;
  let peak = 0;
  let nanCount = 0;
  let saturationRun = 0;
  let run = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    if (!Number.isFinite(v)) {
      nanCount += 1;
      run = 0;
      continue;
    }
    sumSquares += v * v;
    const magnitude = Math.abs(v);
    peak = Math.max(peak, magnitude);
    run = magnitude >= SATURATION_LEVEL ? run + 1 : 0;
    saturationRun = Math.max(saturationRun, run);
  }
  const first = Math.round(sampleRate * 0.1);
  const lastStart = Math.max(0, samples.length - sampleRate);
  const peakOf = (from, to) => {
    let p = 0;
    for (let i = from; i < to; i += 1) p = Math.max(p, Math.abs(samples[i]) || 0);
    return p;
  };
  const peakFirst100ms = peakOf(0, first);
  const peakLastSecond = peakOf(lastStart, samples.length);
  return {
    rms: Math.sqrt(sumSquares / Math.max(1, samples.length - nanCount)),
    peak,
    nanCount,
    saturationRun,
    peakFirst100ms,
    peakLastSecond,
    fadeRatio: peakLastSecond > 0 ? peakFirst100ms / peakLastSecond : Number.POSITIVE_INFINITY,
  };
}

/** In-place iterative radix-2 FFT. */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k += 1) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

/**
 * Average power spectrum of the last second (Hann window, 4096-point frames, 50% overlap), reduced to the share of
 * power per band in BAND_EDGES and the spectral centroid in Hz.
 * @param {ArrayLike<number>} samples
 * @param {number} sampleRate
 */
export function spectrum(samples, sampleRate) {
  const size = 4096;
  const start = Math.max(0, samples.length - sampleRate);
  const power = new Float64Array(size / 2);
  let frames = 0;
  for (let at = start; at + size <= samples.length; at += size / 2) {
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    for (let i = 0; i < size; i += 1) {
      re[i] = (samples[at + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
    }
    fft(re, im);
    for (let k = 1; k < size / 2; k += 1) power[k] += re[k] * re[k] + im[k] * im[k];
    frames += 1;
  }
  const binHz = sampleRate / size;
  const shares = new Array(BAND_EDGES.length).fill(0);
  let total = 0;
  let weighted = 0;
  for (let k = 1; k < size / 2; k += 1) {
    const hz = k * binHz;
    let band = BAND_EDGES.length - 1;
    while (band > 0 && hz < BAND_EDGES[band]) band -= 1;
    shares[band] += power[k];
    total += power[k];
    weighted += power[k] * hz;
  }
  return {
    frames,
    bandShares: shares.map((s) => (total > 0 ? s / total : 0)),
    centroidHz: total > 0 ? weighted / total : 0,
  };
}

/** Total-variation distance between two share vectors. */
export function separation(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / 2;
}

/**
 * @param {Record<string, { rms: number; peak: number; nanCount: number; saturationRun: number; fadeRatio: number; bandShares: number[] }>} perKind
 * @returns {{ ok: boolean; failures: string[]; separations: Record<string, number> }}
 */
export function evaluate(perKind) {
  const failures = [];
  for (const kind of KINDS) {
    const m = perKind[kind];
    if (!m) {
      failures.push(`${kind}: no result`);
      continue;
    }
    if (m.nanCount > 0) failures.push(`${kind}: ${m.nanCount} NaN/Infinity samples`);
    if (!(m.rms > LIMITS.rmsMin && m.rms < LIMITS.rmsMax)) {
      failures.push(
        `${kind}: RMS ${m.rms.toFixed(4)} outside (${LIMITS.rmsMin}, ${LIMITS.rmsMax})`,
      );
    }
    if (!(m.peak < LIMITS.peakMax)) {
      failures.push(
        `${kind}: peak ${m.peak.toFixed(3)} is not strictly below ${LIMITS.peakMax} (clipping)`,
      );
    }
    if (m.saturationRun >= LIMITS.saturationRunMax) {
      failures.push(
        `${kind}: ${m.saturationRun} consecutive samples at |x| >= ${SATURATION_LEVEL} (saturation)`,
      );
    }
    if (!(m.fadeRatio <= LIMITS.fadeRatioMax)) {
      failures.push(
        `${kind}: first-100ms peak is ${(m.fadeRatio * 100).toFixed(1)}% of the last second's peak (limit ${LIMITS.fadeRatioMax * 100}%)`,
      );
    }
    if (kind === 'quiet') {
      // The 170 Hz lowpass is the quiet kind's identity: a broadband substitute would keep the loudness and lose
      // the timbre, which the coarse loudness/separation limits alone would not notice.
      const highShare = (m.bandShares?.[3] ?? 0) + (m.bandShares?.[4] ?? 0);
      if (!(highShare < LIMITS.quietHighShareMax)) {
        failures.push(
          `quiet: ${(highShare * 100).toFixed(1)}% of the power is above 1 kHz (limit ${(LIMITS.quietHighShareMax * 100).toFixed(0)}%); the 170 Hz lowpass is missing`,
        );
      }
    }
  }
  const separations = {};
  for (let i = 0; i < KINDS.length; i += 1) {
    for (let j = i + 1; j < KINDS.length; j += 1) {
      const a = perKind[KINDS[i]];
      const b = perKind[KINDS[j]];
      if (!a || !b) continue;
      const d = separation(a.bandShares, b.bandShares);
      separations[`${KINDS[i]}-${KINDS[j]}`] = d;
      if (!(d >= LIMITS.separationMin)) {
        failures.push(
          `${KINDS[i]} vs ${KINDS[j]}: spectral separation ${d.toFixed(3)} below ${LIMITS.separationMin}`,
        );
      }
    }
  }
  return { ok: failures.length === 0, failures, separations };
}

// ------------------------------------------------------------------------------------------- browser

/** The product module as plain JavaScript (types stripped), ready for a module <script>/import. */
export function loadAmbienceModuleSource() {
  const ts = readFileSync(join(ROOT, 'src', 'audio', 'ambience.ts'), 'utf8');
  return stripTypeScriptTypes(ts);
}

/**
 * Runs inside the page: renders every kind through the REAL engine (createAmbience + start) offline and returns
 * plain sample arrays. The engine owns the graph, the 600 ms fade-in and the master gain; the harness adds nothing.
 */
export async function renderAllInPage({ source, kinds, sampleRate, seconds, seed, fadeInMs }) {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const mod = await import(url);
  URL.revokeObjectURL(url);
  if (mod.FADE_IN_MS !== fadeInMs) {
    throw new Error(
      `engine fade-in ${mod.FADE_IN_MS} ms does not match the check's ${fadeInMs} ms`,
    );
  }
  const out = {};
  for (const kind of kinds) {
    let context = null;
    // OfflineAudioContext refuses resume() before startRendering() (InvalidStateError), so the wrapper resolves
    // it. Everything else is the engine's real start() path: same graph build, same fade wiring, same master gain.
    class OfflineEngineContext extends OfflineAudioContext {
      constructor() {
        super(1, Math.round(sampleRate * seconds), sampleRate);
        context = this;
      }
      resume() {
        return Promise.resolve();
      }
    }
    const engine = mod.createAmbience({
      AudioContextCtor: OfflineEngineContext,
      random: mod.seededRandom(seed),
    });
    // Slider at maximum -> master gain 0.5: the loudest the product can ever be, the worst case for clipping.
    engine.setVolume(1);
    await engine.start(kind);
    if (!context) throw new Error('the engine did not create an OfflineAudioContext');
    if (engine.state === 'error') {
      throw new Error(
        `engine error: ${engine.error?.code}: ${engine.error?.errorDetail ?? engine.error?.code}`,
      );
    }
    const rendered = await context.startRendering();
    out[kind] = Array.from(rendered.getChannelData(0));
    engine.dispose();
  }
  return out;
}

/**
 * Renders all kinds in headless Chromium and evaluates them.
 * @returns {Promise<{ perKind: Record<string, object>; verdict: ReturnType<typeof evaluate> }>}
 */
export async function runRenderCheck() {
  const browser = await launchHeadless({ scrollbars: 'hide' });
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
    );
    const rendered = await page.evaluate(renderAllInPage, {
      source: loadAmbienceModuleSource(),
      kinds: KINDS,
      sampleRate: SAMPLE_RATE,
      seconds: SECONDS,
      seed: SEED,
      fadeInMs: FADE_IN_MS,
    });
    const perKind = {};
    for (const kind of KINDS) {
      perKind[kind] = {
        ...measure(rendered[kind], SAMPLE_RATE),
        ...spectrum(rendered[kind], SAMPLE_RATE),
      };
    }
    return { perKind, verdict: evaluate(perKind) };
  } finally {
    await browser.close();
  }
}

export async function renderCheckAvailable() {
  return (await optionalImport('playwright-core')) !== null && findHeadlessShell() !== null;
}

function format(perKind, verdict) {
  const lines = [
    `ambience offline render: ${SECONDS} s @ ${SAMPLE_RATE} Hz, seed ${SEED}, engine start() 600 ms fade-in, slider 1.0 (master gain 0.5)`,
  ];
  for (const kind of KINDS) {
    const m = perKind[kind];
    lines.push(
      `${kind.padEnd(6)} rms ${m.rms.toFixed(4)}  peak ${m.peak.toFixed(3)}  nan ${m.nanCount}  sat-run ${m.saturationRun}  ` +
        `fade-in ${(m.fadeRatio * 100).toFixed(1)}% (first100ms ${m.peakFirst100ms.toFixed(4)} / last1s ${m.peakLastSecond.toFixed(4)})  ` +
        `centroid ${m.centroidHz.toFixed(0)} Hz  bands[${BAND_EDGES.join('/')}+] ${m.bandShares.map((s) => s.toFixed(3)).join(' ')}`,
    );
  }
  for (const [pair, d] of Object.entries(verdict.separations))
    lines.push(`separation ${pair}: ${d.toFixed(3)}`);
  lines.push(verdict.ok ? 'RESULT: PASS' : `RESULT: FAIL\n  - ${verdict.failures.join('\n  - ')}`);
  return lines.join('\n');
}

async function main() {
  if (!(await renderCheckAvailable())) {
    console.error(
      'audio-render-check: playwright-core or headless Chromium is unavailable (see scripts/lib/browser.mjs).',
    );
    process.exit(2);
  }
  const { perKind, verdict } = await runRenderCheck();
  if (process.argv.includes('--json')) console.log(JSON.stringify({ perKind, verdict }, null, 2));
  else console.log(format(perKind, verdict));
  process.exit(verdict.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
