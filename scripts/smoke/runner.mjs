// Step runner: split out of real-smoke.mjs to make runStep testable.
// A pure module: ctx/ref/rec/record are supplied from outside; no exe, browser or network is needed.
import { ensureState, isStepSkip } from './helpers.mjs';
import { validateExpectConsole } from './registry.mjs';
import { stepResult, stepSkipped } from './result.mjs';
import { isSessionDead, relaunch } from './session.mjs';

const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Converts the `consoleRanges` record to a JSON-friendly form: RegExp `pattern` -> `{ source, flags }` (the in-memory
 * record stays a RegExp; it is rebuilt from the file with `new RegExp(source, flags)`).
 */
export function serializeConsoleRanges(ranges) {
  return ranges.map((range) => ({
    ...range,
    expect: range.expect.map(({ pattern, ...rest }) => ({
      pattern: { source: pattern.source, flags: pattern.flags },
      ...rest,
    })),
  }));
}

/**
 * Produces a step runner. `runStep(def, fn, registered)`: first `requires` is satisfied (ensureState), then the body;
 * an exception becomes FAIL (the following steps are still tried). The step's console range is closed as soon as the body ends (the startup
 * console of a recovery relaunch is not written to the step). For registered steps (`registered`) additionally: (1) when the step ends
 * (whether it returns or throws) the session must be alive; otherwise that step is FAIL (its own error is kept) and the session is restarted
 * for the following steps, (2) the declared `leaves.screen` must match what is measured. Inline steps are not subject to these two
 * checks (their bodies are unchanged; 9 and 10 close the session on purpose).
 * Returns: `true` if the recovery relaunch also failed (no session; the run must stop), otherwise `false`.
 */
export function createStepRunner({
  ctx,
  ref,
  rec,
  record,
  consoleRanges,
  prepareFirst = async () => undefined,
  detectScreen,
}) {
  const state = ctx.state;
  return async function runStep(def, fn, registered = false) {
    const from = rec.console.length;
    let expect = [];
    let result = {};
    let problem = null; // the message that makes the step FAIL (if any)
    let skip = null; // an unsatisfiable `requires.data='empty'` -> SKIP (never PASS, never a product red)
    try {
      await ensureState(ctx, def.requires);
      await prepareFirst();
      const raw = await fn();
      if (raw === null || typeof raw !== 'object') {
        throw new Error(
          `step returned ${raw === null ? 'null' : typeof raw}, expected a step result`,
        );
      }
      const { expectConsole, ...rest } = raw;
      result = rest;
      if (result.id !== def.id) {
        throw new Error(`step returned id ${JSON.stringify(result.id)}, expected ${def.id}`);
      }
      expect = validateExpectConsole(expectConsole, def.id);
    } catch (error) {
      if (isStepSkip(error)) skip = error;
      else problem = messageOf(error);
    }
    // Playwright console events may lag even after the body returns; wait one CDP round trip and close the range
    // (so that a late message is not written to the next step). Skipped if the session is dead or on a fake page.
    try {
      await ctx.page.evaluate?.(() => 0);
    } catch {
      /* no session or it is closed */
    }
    const to = rec.console.length;

    let fatal = false;
    if (registered && isSessionDead(ref.current)) {
      const own = problem ?? (typeof result.error === 'string' ? result.error : null);
      problem = [
        own,
        'step left a dead session (use ctx.relaunch() and leave the new session alive)',
      ]
        .filter((part) => part !== null)
        .join(' | ');
      // The following steps must find a live session; if not, the run must stop.
      try {
        await relaunch(ref, { label: `R-${def.id}` });
      } catch (error) {
        problem += ` | recovery relaunch failed: ${messageOf(error)}`;
        fatal = true;
      }
    }
    state.screen = await detectScreen();
    if (
      problem === null &&
      registered &&
      result.pass === true &&
      def.leaves.screen !== 'any' &&
      state.screen !== 'unknown' &&
      state.screen !== def.leaves.screen
    ) {
      problem = `leaves contract violated: declared ${def.leaves.screen}, found ${state.screen}`;
    }
    if (problem !== null)
      record(stepResult(def.id, def.name, false, { ...result, error: problem }));
    else if (skip !== null) record(stepSkipped(def.id, def.name, skip.reason));
    else record(result);
    consoleRanges.push({ stepId: def.id, from, to, expect });
    await def.after?.().catch(() => undefined);
    return fatal;
  };
}
