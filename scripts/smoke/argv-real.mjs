#!/usr/bin/env node
// "Open with" and the command-line path, an optional smoke run with the real exe.
//
// Prerequisite: the release exe from `pnpm tauri build --no-bundle` (or BS_EXE). This script does NOT build the exe.
// Input: two synthetic book files. Default: BS_SHOT_CORPUS/synthetic-text-tr.txt and
// BS_SHOT_CORPUS/synthetic-cbz-12p.cbz; they can also be given with BS_ARGV_FIRST / BS_ARGV_SECOND.
// Verifies: (1) when the exe is opened with argv, the reader is on that book; (2) with the app open, the second argv
// goes to the existing window and the second book opens; (3) the second process exits, a single app process remains;
// (4) an unsupported file produces a gentle notification, the app does not crash, the reader stays on the second book;
// (5) console errors, page errors and external requests are 0.
// No personal file is used; data is isolated under %TEMP%. Full paths are not written to the console.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHelpers } from './helpers.mjs';
import { externalRequests, sleep } from './pure.mjs';
import {
  acquireExeLock,
  appProcessCount,
  closeSession,
  findFreePort,
  launchSession,
  resolveExe,
  testEnv,
  trackChild,
  untrackChild,
  waitExit,
} from './session.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = path.join(os.tmpdir(), 'bs-argv-real');
const CORPUS = path.resolve(
  process.env.BS_SHOT_CORPUS ?? path.join(os.tmpdir(), 'bs-real-shots', 'corpus'),
);
const FIRST = path.resolve(process.env.BS_ARGV_FIRST ?? path.join(CORPUS, 'synthetic-text-tr.txt'));
const SECOND = path.resolve(
  process.env.BS_ARGV_SECOND ?? path.join(CORPUS, 'synthetic-cbz-12p.cbz'),
);
const WORK = path.join(ROOT, `work-${Date.now()}`);

const titleOf = (file) => path.basename(file, path.extname(file));

async function main() {
  for (const [label, file] of [
    ['first', FIRST],
    ['second', SECOND],
  ]) {
    if (!fs.existsSync(file)) throw new Error(`argv smoke: ${label} corpus file is missing`);
  }
  if (path.resolve(FIRST) === path.resolve(SECOND)) {
    throw new Error('argv smoke: first and second files must differ');
  }

  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe)) throw new Error('argv smoke: release exe is missing');

  const appData = path.join(WORK, 'AppData', 'Roaming');
  const localAppData = path.join(WORK, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // A single shared test root (files opened via argv are already trusted on the Rust side;
  // the test hook is not used but the child process should still see the same root).
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { corpus: CORPUS },
    ),
  };
  const { waitState, shot } = createHelpers({ shotDir: path.join(ROOT, 'out'), repo: REPO });
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  let session = null;

  const ensureOnboardingClosed = async (page) => {
    if ((await page.locator('[data-bs-onboarding]').count()) > 0) {
      await page.keyboard.press('Escape').catch(() => undefined);
      await sleep(300);
    }
  };

  const waitReader = async (page, predicate, label) => {
    try {
      return await waitState(page, predicate, 30_000, label);
    } catch (error) {
      // If there is a welcome layer on first launch, the reader is ready behind it; close it and look once more.
      await ensureOnboardingClosed(page);
      return waitState(page, predicate, 10_000, label).catch(() => {
        throw error;
      });
    }
  };

  const detailOf = (page, id) =>
    page.evaluate((bookId) => window.__TAURI_INTERNALS__.invoke('book_get', { id: bookId }), id);

  try {
    const port = await findFreePort();
    session = await launchSession({
      env,
      exe,
      rec,
      label: 'argv-first',
      port,
      args: [FIRST],
      observeInitial: true,
    });
    const first = await waitReader(
      session.page,
      (state) => state.bsBook !== null && state.bsPage !== null,
      'first argv book',
    );
    const firstDetail = await detailOf(session.page, first.bsBook);
    if (firstDetail.title !== titleOf(FIRST)) {
      throw new Error(`first argv opened the wrong book: ${firstDetail.title}`);
    }
    await ensureOnboardingClosed(session.page);
    const firstShot = await shot(session.page, 'F1a-argv-first-book');

    const secondChild = spawn(exe, [SECOND], {
      env: env.vars,
      stdio: 'ignore',
      windowsHide: true,
    });
    trackChild(secondChild.pid);
    const secondExit = await waitExit(secondChild, 15_000);
    untrackChild(secondChild.pid);
    if (!secondExit.exited) throw new Error('second instance did not exit');

    const second = await waitReader(
      session.page,
      (state) => state.bsBook !== null && state.bsBook !== first.bsBook && state.bsPage !== null,
      'second argv book',
    );
    const secondDetail = await detailOf(session.page, second.bsBook);
    if (secondDetail.title !== titleOf(SECOND)) {
      throw new Error(`second argv opened the wrong book: ${secondDetail.title}`);
    }
    await ensureOnboardingClosed(session.page);
    const secondShot = await shot(session.page, 'F1b-argv-second-book');

    // Unsupported file: no crash, a gentle notification, the reader stays on the second book.
    const bad = path.join(WORK, 'unsupported.xyz');
    fs.writeFileSync(bad, 'synthetic');
    const badChild = spawn(exe, [bad], { env: env.vars, stdio: 'ignore', windowsHide: true });
    trackChild(badChild.pid);
    const badExit = await waitExit(badChild, 15_000);
    untrackChild(badChild.pid);
    if (!badExit.exited) throw new Error('unsupported-file instance did not exit');
    await session.page.waitForFunction(
      () => /cannot be opened yet|açılamıyor/.test(document.body.innerText),
      null,
      { timeout: 10_000 },
    );
    const still = await waitReader(
      session.page,
      (state) => state.bsBook === second.bsBook,
      'book after rejected file',
    );
    if (still.bsBook !== second.bsBook) throw new Error('rejected file changed the open book');
    const rejectShot = await shot(session.page, 'F1c-argv-rejected-toast');

    const processes = appProcessCount();
    if (processes !== 1) throw new Error(`expected one app process, found ${processes}`);
    const consoleErrors = rec.console.filter((entry) => entry.type === 'error').length;
    const external = externalRequests(rec.requests).length;
    if (consoleErrors > 0 || rec.pageErrors.length > 0 || external > 0) {
      throw new Error(
        `hygiene: console errors ${consoleErrors}, page errors ${rec.pageErrors.length}, external ${external}`,
      );
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          first: { title: firstDetail.title, format: firstDetail.format },
          second: { title: secondDetail.title, format: secondDetail.format },
          secondInstanceExited: secondExit.exited,
          secondInstanceExitMs: secondExit.ms,
          rejectedFileToast: true,
          appProcessCount: processes,
          consoleErrors,
          pageErrors: rec.pageErrors.length,
          externalRequests: external,
          screenshots: [
            firstShot ? path.basename(firstShot) : null,
            secondShot ? path.basename(secondShot) : null,
            rejectShot ? path.basename(rejectShot) : null,
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    if (session) await closeSession(session).catch(() => undefined);
  }
}

const lock = await acquireExeLock();
try {
  if (appProcessCount() !== 0) throw new Error('booksmith-tauri is already running');
  await main();
} catch (error) {
  console.error(`HATA: ${error?.message ?? error}`);
  process.exitCode = 1;
} finally {
  lock.release();
}
