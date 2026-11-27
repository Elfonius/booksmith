// Optional npm dependencies. Without a root `pnpm install` (CI `docs` job), tests that need a dependency are skipped;
// with BS_REQUIRE_DEPS=1 (CI `node` job with the root installed) a missing dependency fails.
import { test } from 'node:test';

/**
 * Loads the package dynamically. Returns null if the package is not installed; other errors (broken package,
 * syntax) are rethrown.
 * @param {string} name
 * @returns {Promise<unknown | null>}
 */
export async function optionalImport(name) {
  try {
    return await import(name);
  } catch (error) {
    const missingSelf =
      error?.code === 'ERR_MODULE_NOT_FOUND' && String(error.message).includes(`'${name}'`);
    if (missingSelf) return null;
    throw error;
  }
}

/**
 * Whether the error is a "missing package" (bare specifier) error; returns the missing package name, else null.
 * Relative/absolute path or other import errors do not count as a missing package (real errors must not be hidden).
 * @param {unknown} error
 * @returns {string | null}
 */
export function missingPackageOf(error) {
  const code = error?.code;
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return null;
  const match = /Cannot find (?:package|module) '([^']+)'/.exec(String(error.message));
  if (!match) return null;
  const spec = match[1];
  return /^[./\\]|^[A-Za-z]:|^file:/.test(spec) ? null : spec;
}

/**
 * A test that needs a dependency. Skipped if the module is missing; fails when BS_REQUIRE_DEPS=1.
 * @param {string} name npm package name
 * @param {string} title test title
 * @param {(mod: unknown) => unknown} fn body that runs once the module is loaded
 */
export function depTest(name, title, fn) {
  test(title, async (t) => {
    const mod = await optionalImport(name);
    if (mod === null) {
      if (process.env.BS_REQUIRE_DEPS === '1') {
        throw new Error(`BS_REQUIRE_DEPS=1: '${name}' kurulu değil (kök pnpm install gerekli)`);
      }
      t.skip(`'${name}' kurulu değil; bağımlılık testi atlandı`);
      return;
    }
    try {
      await fn(mod);
    } catch (error) {
      // Also skip / fail when a transitive dependency of the body (e.g. browser.mjs → playwright-core) is missing.
      const missing = missingPackageOf(error);
      if (missing === null) throw error;
      if (process.env.BS_REQUIRE_DEPS === '1') {
        throw new Error(`BS_REQUIRE_DEPS=1: '${missing}' kurulu değil (kök pnpm install gerekli)`, {
          cause: error,
        });
      }
      t.skip(`'${missing}' kurulu değil; bağımlılık testi atlandı`);
    }
  });
}

/**
 * A test suite that needs a dependency (a module that registers top-level `test()` calls). If the package exists,
 * `load()` loads the module (the tests register); otherwise a single test is skipped, or fails when
 * BS_REQUIRE_DEPS=1. The module's own static imports (e.g. helpers that load the package) are therefore never
 * evaluated when the package is absent.
 * @param {string} name npm package name
 * @param {string} title placeholder test title
 * @param {() => Promise<unknown>} load import that loads the module when the package exists
 */
export async function depSuite(name, title, load) {
  if ((await optionalImport(name)) !== null) {
    await load();
    return;
  }
  test(title, (t) => {
    if (process.env.BS_REQUIRE_DEPS === '1') {
      throw new Error(`BS_REQUIRE_DEPS=1: '${name}' kurulu değil (kök pnpm install gerekli)`);
    }
    t.skip(`'${name}' kurulu değil; bağımlılık testi atlandı`);
  });
}
