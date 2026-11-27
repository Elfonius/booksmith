// Art contract tests that need pngjs (`mascot-art.checks.mjs`). Skipped without a root install (CI `docs` job);
// with BS_REQUIRE_DEPS=1 (CI `node` job with the root installed) they fail if pngjs is missing.
import { depSuite } from './lib/optional-dep.mjs';

await depSuite('pngjs', 'mascot-art contract tests', () => import('./mascot-art.checks.mjs'));
