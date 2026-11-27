// Surface and behavior tests of the real-smoke.mjs modules. No exe, browser or network is needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import * as hooks from './hooks.mjs';
import * as pure from './pure.mjs';
import * as realSmoke from '../real-smoke.mjs';
import * as result from './result.mjs';
import * as session from './session.mjs';

test('pure.mjs exposes the helpers real-smoke.test.mjs relies on', () => {
  for (const name of [
    'externalRequests',
    'ipcCommandCounts',
    'countIpcRequests',
    'parseErrorCodes',
    'toastLooksLikeRawCode',
    'firstIs',
    'distanceToRect',
    'rectGap',
    'findToast',
    'isAppPageUrl',
    'parseCloseOutput',
    'closeVerdict',
  ])
    assert.equal(typeof pure[name], 'function', name);
  assert.equal(pure.CLOSE_LIMIT_MS, 3000);
  assert.equal(pure.MAIN_WINDOW_CLASS, 'Tauri Window');
  assert.match(pure.CLOSE_PS1, /Tauri Window/);
});

test('real-smoke.mjs re-exports the moved names by identity', () => {
  assert.equal(realSmoke.externalRequests, pure.externalRequests);
  assert.equal(realSmoke.stepResult, result.stepResult);
  assert.equal(realSmoke.summarizeSteps, result.summarizeSteps);
});

test('session.mjs exposes the process helpers; hooks.mjs exposes INIT_SCRIPT', () => {
  for (const name of [
    'resolveExe',
    'appProcessCount',
    'killTree',
    'requestClose',
    'waitExit',
    'launchSession',
    'closeSession',
    'testEnv',
    'testRoot',
    'assertUnderTestRoot',
  ])
    assert.equal(typeof session[name], 'function', name);
  assert.equal(typeof hooks.INIT_SCRIPT, 'string');
});

test('AUDIO_TRACKER_SCRIPT wraps AudioContext once, records start/stop and survives a missing AudioContext', () => {
  assert.equal(typeof hooks.AUDIO_TRACKER_SCRIPT, 'string');
  class FakeCtx {
    createBufferSource() {
      return { start() {}, stop() {} };
    }
    close() {
      return Promise.resolve();
    }
    suspend() {
      return Promise.resolve();
    }
  }
  const win = { AudioContext: FakeCtx };
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(hooks.AUDIO_TRACKER_SCRIPT, ctx);
  const Wrapped = win.AudioContext;
  assert.notEqual(Wrapped, FakeCtx, 'the constructor is wrapped');
  vm.runInContext(hooks.AUDIO_TRACKER_SCRIPT, ctx); // idempotent
  assert.equal(win.AudioContext, Wrapped, 'a second evaluation does not wrap again');
  const audio = new win.AudioContext();
  const node = audio.createBufferSource();
  node.start();
  node.stop();
  audio.close();
  assert.equal(win.__u64Audio.available, true);
  assert.equal(win.__u64Audio.tracked.length, 1);
  assert.deepEqual(
    { ...win.__u64Audio.tracked[0].__u64 },
    { starts: 1, stops: 1, closed: true, suspended: false },
  );
  const bare = {};
  bare.window = bare;
  vm.runInContext(hooks.AUDIO_TRACKER_SCRIPT, vm.createContext(bare));
  assert.equal(bare.__u64Audio.available, false);
});

/** Writes a fake exe as a real file and sets its mtime to the given second. */
function fakeExe(targetDir, mtimeSec) {
  const file = path.join(targetDir, 'release', 'booksmith-tauri.exe');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'not a real exe');
  fs.utimesSync(file, mtimeSec, mtimeSec);
  return file;
}

test('behaviour is preserved: resolveExe returns the newer of the CARGO_TARGET_DIR and repo target exes', () => {
  const cargoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-b01-cargo-'));
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-b01-repo-'));
  try {
    const cargoExe = fakeExe(path.join(cargoRoot, 'target'), 1_900_000_000);
    const repoExe = fakeExe(path.join(repoRoot, 'target'), 2_000_000_000);
    // The repo exe is newer: the repo path must be returned.
    assert.equal(
      session.resolveExe({ CARGO_TARGET_DIR: path.join(cargoRoot, 'target') }, repoRoot),
      repoExe,
    );
    // When the CARGO_TARGET_DIR exe is newer, that one must be returned.
    fs.utimesSync(cargoExe, 2_100_000_000, 2_100_000_000);
    assert.equal(
      session.resolveExe({ CARGO_TARGET_DIR: path.join(cargoRoot, 'target') }, repoRoot),
      cargoExe,
    );
    // If CARGO_TARGET_DIR is undefined only the repo path is a candidate.
    assert.equal(session.resolveExe({}, repoRoot), repoExe);
  } finally {
    fs.rmSync(cargoRoot, { recursive: true, force: true });
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});
