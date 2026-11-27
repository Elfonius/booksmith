// Analysis maths of the ambience render check (pure, no browser) plus one real offline render in headless
// Chromium (skipped when playwright-core / the headless shell are unavailable; BS_REQUIRE_DEPS=1 makes that a failure).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  KINDS,
  LIMITS,
  SATURATION_LEVEL,
  SATURATION_RUN,
  SAMPLE_RATE,
  evaluate,
  fft,
  loadAmbienceModuleSource,
  measure,
  renderCheckAvailable,
  runRenderCheck,
  separation,
  spectrum,
} from './audio-render-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const SR = SAMPLE_RATE;

function sine(hz, seconds = 3, amp = 0.2) {
  const out = new Float32Array(SR * seconds);
  for (let i = 0; i < out.length; i += 1) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return out;
}

/** A fade-in: linear ramp over `rampS` seconds applied to a sine. */
function fadedSine(hz, rampS) {
  const out = sine(hz);
  for (let i = 0; i < out.length; i += 1) out[i] *= Math.min(1, i / SR / rampS);
  return out;
}

test('measure reports rms, peak and the first-100ms / last-second peak ratio', () => {
  const m = measure(fadedSine(200, 0.6), SR);
  assert.ok(Math.abs(m.rms - 0.2 / Math.SQRT2) < 0.01, `rms ${m.rms}`);
  assert.ok(m.peak <= 0.2 + 1e-6 && m.peak > 0.19);
  assert.equal(m.nanCount, 0);
  // Linear 0.6 s ramp: the first 100 ms reach at most 1/6 of full scale.
  assert.ok(m.fadeRatio < 0.2, `fadeRatio ${m.fadeRatio}`);
  assert.ok(m.fadeRatio > 0.1, `fadeRatio ${m.fadeRatio}`);
});

test('measure counts NaN and Infinity instead of hiding them', () => {
  const data = sine(200);
  data[10] = Number.NaN;
  data[11] = Number.POSITIVE_INFINITY;
  const m = measure(data, SR);
  assert.equal(m.nanCount, 2);
  assert.ok(Number.isFinite(m.rms) && Number.isFinite(m.peak));
});

test('measure reports the longest saturation run and breaks it on a non-finite sample', () => {
  assert.equal(SATURATION_LEVEL, 0.999);
  assert.equal(SATURATION_RUN, 3);
  const clean = measure(sine(200, 3, 0.2), SR);
  assert.equal(clean.saturationRun, 0);
  // Two consecutive near-full-scale samples are not a saturation run; three are.
  const two = new Float32Array(1000);
  two[10] = 0.9995;
  two[11] = -0.9992;
  assert.equal(measure(two, SR).saturationRun, 2);
  const three = new Float32Array(1000);
  three[10] = 0.9995;
  three[11] = -0.9992;
  three[12] = 0.9999;
  assert.equal(measure(three, SR).saturationRun, 3);
  // A NaN interrupts a run instead of extending it.
  const broken = new Float32Array(1000);
  broken[10] = 1;
  broken[11] = Number.NaN;
  broken[12] = 1;
  broken[13] = 1;
  assert.equal(measure(broken, SR).saturationRun, 2);
});

test('fft puts a pure tone in the right bin', () => {
  const n = 1024;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i += 1) re[i] = Math.sin((2 * Math.PI * 64 * i) / n);
  fft(re, im);
  let best = 1;
  for (let k = 1; k < n / 2; k += 1) {
    if (re[k] ** 2 + im[k] ** 2 > re[best] ** 2 + im[best] ** 2) best = k;
  }
  assert.equal(best, 64);
});

test('spectrum assigns tones to the expected band and centroid', () => {
  const low = spectrum(sine(50), SR);
  const mid = spectrum(sine(200), SR);
  const high = spectrum(sine(5000), SR);
  assert.ok(low.bandShares[0] > 0.9, JSON.stringify(low.bandShares));
  assert.ok(mid.bandShares[1] > 0.9, JSON.stringify(mid.bandShares));
  assert.ok(high.bandShares[4] > 0.9, JSON.stringify(high.bandShares));
  assert.ok(Math.abs(mid.centroidHz - 200) < 25, `centroid ${mid.centroidHz}`);
  assert.ok(Math.abs(high.centroidHz - 5000) < 100, `centroid ${high.centroidHz}`);
  assert.ok(Math.abs(mid.bandShares.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test('separation is 0 for identical and 1 for disjoint share vectors', () => {
  assert.equal(separation([0.5, 0.5, 0], [0.5, 0.5, 0]), 0);
  assert.equal(separation([1, 0, 0], [0, 0, 1]), 1);
});

function good(overrides = {}) {
  return {
    rms: 0.1,
    peak: 0.4,
    nanCount: 0,
    saturationRun: 0,
    fadeRatio: 0.1,
    bandShares: [1, 0, 0, 0, 0],
    ...overrides,
  };
}

test('evaluate passes three healthy, spectrally distinct kinds', () => {
  const verdict = evaluate({
    forge: good({ bandShares: [0.4, 0.5, 0.1, 0, 0] }),
    rain: good({ bandShares: [0, 0, 0.3, 0.3, 0.4] }),
    quiet: good({ bandShares: [0.8, 0.2, 0, 0, 0] }),
  });
  assert.equal(verdict.ok, true, verdict.failures.join('; '));
  assert.equal(Object.keys(verdict.separations).length, 3);
});

test('evaluate fails silence, clipping, NaN, a hard start and identical spectra, each for its own reason', () => {
  const base = {
    forge: good({ bandShares: [0.4, 0.5, 0.1, 0, 0] }),
    rain: good({ bandShares: [0, 0, 0.3, 0.3, 0.4] }),
    quiet: good({ bandShares: [0.8, 0.2, 0, 0, 0] }),
  };
  const failing = (kind, patch) => evaluate({ ...base, [kind]: { ...base[kind], ...patch } });
  assert.match(failing('forge', { rms: 0.0005 }).failures.join(), /forge: RMS/);
  assert.match(failing('forge', { rms: 0.6 }).failures.join(), /forge: RMS/);
  assert.match(failing('rain', { peak: 1.2 }).failures.join(), /rain: peak/);
  assert.match(failing('quiet', { nanCount: 1 }).failures.join(), /quiet: 1 NaN/);
  assert.match(failing('quiet', { fadeRatio: 0.9 }).failures.join(), /quiet: first-100ms/);
  const same = evaluate({ ...base, quiet: { ...base.forge } });
  assert.equal(same.ok, false);
  assert.match(same.failures.join(), /forge vs quiet: spectral separation/);
  assert.match(evaluate({}).failures.join(), /forge: no result/);
  assert.equal(LIMITS.fadeRatioMax, 0.3);
});

test('evaluate requires peak strictly below 1 and fails a saturation run of 3+ samples', () => {
  const base = {
    forge: good({ bandShares: [0.4, 0.5, 0.1, 0, 0] }),
    rain: good({ bandShares: [0, 0, 0.3, 0.3, 0.4] }),
    quiet: good({ bandShares: [0.8, 0.2, 0, 0, 0] }),
  };
  const failing = (kind, patch) => evaluate({ ...base, [kind]: { ...base[kind], ...patch } });
  // Exactly full scale is clipping: <= 1 is not good enough.
  assert.match(failing('forge', { peak: 1 }).failures.join(), /forge: peak/);
  assert.match(failing('forge', { saturationRun: 3 }).failures.join(), /saturation/);
  assert.match(failing('rain', { saturationRun: 12 }).failures.join(), /12 consecutive/);
  // A high peak that never saturates for 3 samples in a row is accepted.
  const healthy = evaluate({ ...base, forge: { ...base.forge, peak: 0.999, saturationRun: 2 } });
  assert.equal(healthy.ok, true, healthy.failures.join('; '));
});

test('evaluate fails the quiet kind when its 170 Hz lowpass is missing (power above 1 kHz)', () => {
  const base = {
    forge: good({ bandShares: [0.4, 0.5, 0.1, 0, 0] }),
    rain: good({ bandShares: [0, 0, 0.3, 0.3, 0.4] }),
    quiet: good({ bandShares: [0.8, 0.2, 0, 0, 0] }),
  };
  assert.ok(LIMITS.quietHighShareMax > 0);
  // A broadband "quiet" (lowpass removed) keeps the same loudness but loses the spectral guarantee.
  const verdict = evaluate({
    ...base,
    quiet: { ...base.quiet, bandShares: [0.15, 0.15, 0.3, 0.2, 0.2] },
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.failures.join(), /quiet: .*above 1 kHz/);
  // The healthy quiet kind stays accepted.
  const healthy = evaluate({
    ...base,
    quiet: { ...base.quiet, bandShares: [0.6, 0.3, 0.09, 0.01, 0] },
  });
  assert.equal(healthy.ok, true, healthy.failures.join('; '));
});

test('the render page drives the engine through createAmbience, not a duplicated fade chain', () => {
  const source = readFileSync(join(HERE, 'audio-render-check.mjs'), 'utf8');
  // The harness must call the real engine (start() owns the graph and the 600 ms fade wiring).
  assert.match(source, /mod\.createAmbience\(/);
  assert.match(source, /engine\.start\(kind\)/);
  assert.match(source, /OfflineAudioContext/);
  // It must not rebuild the chain itself.
  assert.doesNotMatch(source, /scheduleFadeIn/);
});

test('the product module loads as plain JavaScript after type stripping and exports the render hooks', async () => {
  const source = loadAmbienceModuleSource();
  assert.doesNotMatch(source, /\binterface\s+Ambience/);
  const url = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  const mod = await import(url);
  for (const name of ['buildGraph', 'scheduleFadeIn', 'seededRandom', 'createAmbience']) {
    assert.equal(typeof mod[name], 'function', name);
  }
});

test('real offline render in headless Chromium passes the UA1 limits for forge, rain and quiet', async (t) => {
  if (!(await renderCheckAvailable())) {
    if (process.env.BS_REQUIRE_DEPS === '1') throw new Error('headless Chromium unavailable');
    t.skip('playwright-core / headless Chromium unavailable');
    return;
  }
  const { perKind, verdict } = await runRenderCheck();
  assert.deepEqual(Object.keys(perKind).sort(), [...KINDS].sort());
  assert.equal(verdict.ok, true, verdict.failures.join('; '));
  // The signal is genuinely there and not just "below the limit": every kind is audible and distinct from silence.
  for (const kind of KINDS) {
    assert.ok(perKind[kind].rms > 0.01, `${kind} rms ${perKind[kind].rms}`);
    assert.ok(perKind[kind].peak < LIMITS.peakMax, `${kind} peak ${perKind[kind].peak}`);
    assert.equal(perKind[kind].saturationRun, 0, `${kind} saturation run`);
  }
  // The quiet kind's lowpass is actually in the rendered signal, not only in the source.
  const quietHighShare = perKind.quiet.bandShares[3] + perKind.quiet.bandShares[4];
  assert.ok(quietHighShare < LIMITS.quietHighShareMax, `quiet above 1 kHz: ${quietHighShare}`);
});
