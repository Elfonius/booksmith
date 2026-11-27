// Headless Chromium resolver: shared by the North Star tools, scripts/ui-shot.mjs and screenshots.mjs.
// The version is not pinned: the newest chromium_headless_shell-<n> under %LOCALAPPDATA%/ms-playwright is chosen;
// when a new version is installed the tools pick it up automatically. No browser is downloaded.
// playwright-core is imported dynamically only inside launchHeadless (see the dependency-free rule).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const HEADLESS_SHELL_DIR = /^chromium_headless_shell-(\d+)$/;
const EXE_NAME = 'chrome-headless-shell.exe';
const SCROLLBAR_MODES = ['show', 'hide'];

const MISSING_MESSAGE =
  'Headless Chromium bulunamadı. Bir kez kurun: `pnpm exec playwright-core install chromium-headless-shell` ' +
  '(bu araç tarayıcı indirmez; BS_CHROME ile elle bir chrome-headless-shell.exe de verilebilir).';

/**
 * Returns the n values from chromium_headless_shell-<n> directory names, in descending order.
 * @param {string[]} names
 * @returns {number[]}
 */
export function parseRevisions(names) {
  return names
    .map((name) => HEADLESS_SHELL_DIR.exec(name))
    .filter((match) => match !== null)
    .map((match) => Number(match[1]))
    .sort((a, b) => b - a);
}

/**
 * Finds the installed chrome-headless-shell.exe path. Order: BS_CHROME (if the file exists) → newest installed version → null.
 * @param {{ env?: NodeJS.ProcessEnv }} [o]
 * @returns {string | null}
 */
export function findHeadlessShell({ env = process.env } = {}) {
  if (env.BS_CHROME && existsSync(env.BS_CHROME)) return env.BS_CHROME;
  if (!env.LOCALAPPDATA) return null;
  const root = join(env.LOCALAPPDATA, 'ms-playwright');
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return null;
  }
  for (const revision of parseRevisions(names)) {
    const revisionDir = join(root, `chromium_headless_shell-${revision}`);
    let subdirs;
    try {
      subdirs = readdirSync(revisionDir);
    } catch {
      continue;
    }
    for (const subdir of subdirs) {
      const exe = join(revisionDir, subdir, EXE_NAME);
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

/**
 * playwright-core chromium.launch options.
 * scrollbars 'show' (default, North Star tools): the --hide-scrollbars default argument is removed, so the scrollbar is visible.
 * scrollbars 'hide' (ui-shot, screenshots): the Playwright default is kept, so the scrollbar is hidden.
 * @param {{ exe: string | null; env: NodeJS.ProcessEnv; scrollbars?: 'show' | 'hide' }} o
 * @returns {Record<string, unknown>}
 */
export function buildLaunchOptions({ exe, env, scrollbars = 'show' }) {
  if (!SCROLLBAR_MODES.includes(scrollbars)) {
    throw new TypeError(`scrollbars 'show' ya da 'hide' olmalı, gelen: ${String(scrollbars)}`);
  }
  const options = {};
  if (exe) {
    options.executablePath = exe;
  } else if (env.CI) {
    options.channel = 'msedge';
  } else {
    throw new Error(MISSING_MESSAGE);
  }
  if (scrollbars === 'show') options.ignoreDefaultArgs = ['--hide-scrollbars'];
  return options;
}

/**
 * Launches a browser with the resolved headless Chromium.
 * @param {{ scrollbars?: 'show' | 'hide' }} [o]
 * @returns {Promise<import('playwright-core').Browser>}
 */
export async function launchHeadless({ scrollbars = 'show' } = {}) {
  const { chromium } = await import('playwright-core');
  const exe = findHeadlessShell();
  return chromium.launch(buildLaunchOptions({ exe, env: process.env, scrollbars }));
}
