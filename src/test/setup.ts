/**
 * Shared Vitest setup: the wait time of Testing Library's `findBy*`/`waitFor` is kept in one place,
 * tied to wall-clock time and generous.
 *
 * Measurement: the cold first paint of the heavy Library screen alone takes 0.4-0.6 s and under four parallel processes plus six CPU loaders
 * rises to 0.97 s (the default wait is 1 s); a 46 ms test timing out in a full run is because the
 * thread stalls for seconds (4 jsdom workers on a memory-limited machine). The duration is wide because a false red hides a real
 * bug; passing tests still finish immediately, production code is unaffected.
 */

import { configure } from '@testing-library/dom';

export const ASYNC_UTIL_TIMEOUT_MS = 10_000;

configure({ asyncUtilTimeout: ASYNC_UTIL_TIMEOUT_MS });
