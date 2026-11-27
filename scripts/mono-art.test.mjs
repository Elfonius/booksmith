// Art contract tests that need pngjs (`mono-art.checks.mjs`). Skipped without a root install (CI `docs` job);
// with BS_REQUIRE_DEPS=1 (CI `node` job with the root installed) they fail if pngjs is missing.
import { depSuite } from './lib/optional-dep.mjs';

await depSuite('pngjs', 'mono-art contract tests', () => import('./mono-art.checks.mjs'));
