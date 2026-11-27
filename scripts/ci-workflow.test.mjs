// Structural checks for the CI workflows. Dependency-free: Node built-ins only, no YAML library.
//
// Purpose: CI minutes are limited and Windows runners are expensive. The `smoke-real` job (real-app
// smoke run) runs only manually (`workflow_dispatch`) or on a pull request labelled `smoke-real`;
// there is no `push` path. Structural tests do not prove that the workflow RUNS; only a CI run does.
//
// The parser is deliberately small and purpose-built: it reads the shapes ci.yml actually uses
// (2-space indentation, single-line job `if:`, `run: |` blocks, inline `[a, b]` lists). If the file
// moves to another shape the test does not silently misread it: it fails when an expected field is
// missing or an expression cannot be evaluated.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const CI_RAW = readFileSync(
  new URL('../.github/workflows/ci.yml', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const isComment = (line) => /^\s*#/.test(line);
/** Lines with comments removed (bash `#` comments included: they do not affect the structural checks). */
const LINES = CI_RAW.split('\n').filter((line) => !isComment(line));

// ---------------------------------------------------------------- small parser

/** Body of the top-level block that starts with `key:` (up to the next unindented key). */
function topBlock(key) {
  const start = LINES.findIndex((line) => line === `${key}:`);
  assert.ok(start >= 0, `top-level "${key}:" missing`);
  let end = LINES.length;
  for (let i = start + 1; i < LINES.length; i += 1) {
    if (/^\S/.test(LINES[i])) {
      end = i;
      break;
    }
  }
  return LINES.slice(start + 1, end);
}

/** An inline `[a, b]` list or a `- a` list under the previous line. */
function listValue(bodyLines, key) {
  const idx = bodyLines.findIndex((line) => new RegExp(`^\\s+${key}:`).test(line));
  if (idx < 0) return null;
  const indent = /^(\s*)/.exec(bodyLines[idx])[1].length;
  const inline = new RegExp(`^\\s+${key}:\\s*\\[(.*)\\]\\s*$`).exec(bodyLines[idx]);
  if (inline)
    return inline[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  const items = [];
  for (let i = idx + 1; i < bodyLines.length; i += 1) {
    const m = /^(\s*)- (.+)$/.exec(bodyLines[i]);
    if (!m || m[1].length <= indent - 1) break;
    items.push(m[2].trim());
  }
  return items;
}

/** `on:` triggers: name -> body lines. `pull_request:` may have no body. */
function parseOn() {
  const body = topBlock('on');
  const triggers = new Map();
  let current = null;
  for (const line of body) {
    const m = /^  ([a-z_]+):\s*$/.exec(line);
    if (m) {
      current = m[1];
      triggers.set(current, []);
    } else if (current && /^ {3,}\S/.test(line)) {
      triggers.get(current).push(line);
    } else if (/^  \S/.test(line)) {
      assert.fail(`unsupported "on:" line shape: ${line}`);
    }
  }
  return triggers;
}

function parseSteps(jobLines) {
  const start = jobLines.findIndex((line) => line === '    steps:');
  assert.ok(start >= 0, 'job has no "    steps:"');
  const steps = [];
  let cur = null;
  for (const line of jobLines.slice(start + 1)) {
    if (/^ {6}- /.test(line)) {
      cur = { lines: [line.replace(/^ {6}- /, '        ')] };
      steps.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  for (const step of steps) {
    step.fields = {};
    step.with = {};
    step.env = {};
    let mode = null;
    let runLines = null;
    for (const line of step.lines) {
      const field = /^ {8}([a-z-]+):\s*(.*)$/.exec(line);
      if (field) {
        mode = field[1];
        runLines = null;
        if (mode === 'run' && /^[|>][+-]?$/.test(field[2])) {
          runLines = [];
          step.fields.run = '';
        } else {
          step.fields[mode] = field[2].replace(/^"(.*)"$/, '$1');
        }
        continue;
      }
      if (runLines && /^ {10}/.test(line)) {
        runLines.push(line.slice(10));
        step.fields.run = runLines.join('\n');
      } else if (mode === 'env') {
        const e = /^ {10}([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
        if (e) step.env[e[1]] = e[2].replace(/^"(.*)"$/, '$1');
      } else if (mode === 'with') {
        const w = /^ {10}([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
        if (w) step.with[w[1]] = w[2].replace(/^"(.*)"$/, '$1');
        else if (/^ {12}/.test(line)) {
          // `path: |` multi-line value: extra lines are appended to the last key.
          const last = Object.keys(step.with).at(-1);
          if (last) step.with[last] += `\n${line.trim()}`;
        }
      }
    }
    step.key = step.fields.name ?? step.fields.uses ?? step.fields.run?.split('\n')[0];
  }
  return steps;
}

function parseJobs() {
  const body = topBlock('jobs');
  const jobs = new Map();
  let current = null;
  for (const line of body) {
    const m = /^ {2}([a-z][a-z0-9-]*):\s*$/.exec(line);
    if (m) {
      current = { name: m[1], lines: [] };
      jobs.set(m[1], current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  for (const job of jobs.values()) {
    job.fields = {};
    job.env = {};
    let inEnv = false;
    for (const line of job.lines) {
      if (line === '    steps:') break;
      const f = /^ {4}([a-z-]+):\s*(.*)$/.exec(line);
      if (f) {
        inEnv = f[1] === 'env';
        if (!(f[1] in job.fields)) job.fields[f[1]] = f[2].replace(/^"(.*)"$/, '$1');
        continue;
      }
      const e = /^ {6}([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
      if (inEnv && e) job.env[e[1]] = e[2].replace(/^"(.*)"$/, '$1');
    }
    job.steps = parseSteps(job.lines);
  }
  return jobs;
}

const ON = parseOn();
const JOBS = parseJobs();
const job = (name) => {
  const j = JOBS.get(name);
  assert.ok(j, `job ${name} missing`);
  return j;
};

// ---------------------------------------------------------------- GitHub `if:` expression evaluator

/**
 * The subset used by ci.yml's job conditions: `||`, `&&`, `!`, `==`, `!=`, parentheses, strings and
 * `contains(<path>, '<value>')`, `format()`; context paths `github.event_name`, `github.event.action`,
 * `github.event.label.name`, `github.ref`, `github.run_id`, `github.base_ref` and
 * `github.event.pull_request.labels.*.name`. `&&`/`||` return a value like GitHub does (not a
 * boolean). Anything unrecognised throws: if a condition changes, this test has to be updated on
 * purpose (it never silently "passes").
 */
function evaluateExpr(expression, ctx) {
  const tokens = [];
  const re = /\s*(?:('(?:[^']|'')*')|(&&|\|\||==|!=|[()!,])|([A-Za-z_][A-Za-z0-9_.*-]*))/gy;
  let pos = 0;
  const src = expression.trim();
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new Error(`cannot tokenize near: ${src.slice(pos)}`);
    pos = re.lastIndex;
    if (m[1] !== undefined) tokens.push({ t: 'str', v: m[1].slice(1, -1).replaceAll("''", "'") });
    else if (m[2] !== undefined) tokens.push({ t: 'op', v: m[2] });
    else tokens.push({ t: 'id', v: m[3] });
  }
  let i = 0;
  const peek = () => tokens[i];
  const eat = (v) => {
    const tok = tokens[i];
    if (!tok || tok.v !== v) throw new Error(`expected ${v}, got ${tok?.v ?? 'end'}`);
    i += 1;
  };
  const lookup = (path) => {
    if (path === 'github.event_name') return ctx.eventName;
    if (path === 'github.base_ref') return ctx.baseRef ?? '';
    if (path === 'github.event.pull_request.labels.*.name') return ctx.labels ?? [];
    if (path === 'github.event.action') return ctx.action ?? '';
    if (path === 'github.event.label.name') return ctx.label ?? '';
    if (path === 'github.ref') return ctx.ref ?? 'refs/pull/1/merge';
    if (path === 'github.run_id') return ctx.runId ?? 100;
    throw new Error(`unsupported context path: ${path}`);
  };
  const truthy = (v) => (Array.isArray(v) ? true : Boolean(v));
  function parseOr() {
    let left = parseAnd();
    while (peek()?.v === '||') {
      i += 1;
      const right = parseAnd();
      left = truthy(left) ? left : right; // GitHub: `a || b` yields a value, not a boolean
    }
    return left;
  }
  function parseAnd() {
    let left = parseEq();
    while (peek()?.v === '&&') {
      i += 1;
      const right = parseEq();
      left = truthy(left) ? right : left; // GitHub: `a && b` yields a value, not a boolean
    }
    return left;
  }
  function parseEq() {
    const left = parseUnary();
    const op = peek()?.v;
    if (peek()?.t === 'op' && (op === '==' || op === '!=')) {
      i += 1;
      const right = parseUnary();
      return op === '==' ? left === right : left !== right;
    }
    return left;
  }
  function parseUnary() {
    if (peek()?.t === 'op' && peek().v === '!') {
      i += 1;
      return !truthy(parseUnary());
    }
    return parsePrimary();
  }
  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new Error('unexpected end');
    if (tok.t === 'op' && tok.v === '(') {
      i += 1;
      const v = parseOr();
      eat(')');
      return v;
    }
    if (tok.t === 'str') {
      i += 1;
      return tok.v;
    }
    if (tok.t === 'id') {
      i += 1;
      if (tok.v === 'contains' && peek()?.v === '(') {
        eat('(');
        const hay = parseOr();
        eat(',');
        const needle = parseOr();
        eat(')');
        return Array.isArray(hay) ? hay.includes(needle) : String(hay).includes(needle);
      }
      if (tok.v === 'format' && peek()?.v === '(') {
        eat('(');
        const fmt = String(parseOr());
        const args = [];
        while (peek()?.v === ',') {
          i += 1;
          args.push(parseOr());
        }
        eat(')');
        return fmt.replace(/\{(\d+)\}/g, (_, n) => String(args[Number(n)]));
      }
      return lookup(tok.v);
    }
    throw new Error(`unexpected token: ${tok.v}`);
  }
  const result = parseOr();
  if (i !== tokens.length) throw new Error(`trailing tokens after position ${i}`);
  return result;
}

/** Truthiness of an `if:` expression. */
function evaluateIf(expression, ctx) {
  const v = evaluateExpr(expression, ctx);
  return Array.isArray(v) ? true : Boolean(v);
}

/** Resolves a value such as `ci-${{ a }}-${{ b }}` against a context (only the `${{ }}` parts are expressions). */
function expandTemplate(template, ctx) {
  return template.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expr) => String(evaluateExpr(expr, ctx)));
}

const EVENTS = {
  push: { eventName: 'push' },
  'push to main': { eventName: 'push', baseRef: '' },
  'unlabelled PR': { eventName: 'pull_request', action: 'opened', baseRef: 'main', labels: [] },
  'PR with other labels': {
    eventName: 'pull_request',
    action: 'synchronize',
    baseRef: 'main',
    labels: ['bug', 'docs'],
  },
  // Every push while the smoke-real label is set: all jobs deliberately run for the gate run;
  // the label is removed after the gate run.
  'PR labelled smoke-real': {
    eventName: 'pull_request',
    action: 'synchronize',
    baseRef: 'main',
    labels: ['bug', 'smoke-real'],
  },
  'labeled smoke-real': {
    eventName: 'pull_request',
    action: 'labeled',
    label: 'smoke-real',
    baseRef: 'main',
    labels: ['smoke-real'],
  },
  'labeled other (PR lacks smoke-real)': {
    eventName: 'pull_request',
    action: 'labeled',
    label: 'bug',
    baseRef: 'main',
    labels: ['bug'],
  },
  'labeled other (PR carries smoke-real)': {
    eventName: 'pull_request',
    action: 'labeled',
    label: 'bug',
    baseRef: 'main',
    labels: ['bug', 'smoke-real'],
  },
  workflow_dispatch: { eventName: 'workflow_dispatch' },
  schedule: { eventName: 'schedule' },
};

const jobIf = (name) => {
  const cond = job(name).fields.if;
  assert.ok(cond && !/^[|>]/.test(cond), `${name}: single-line job "if:" missing`);
  return cond;
};

// ---------------------------------------------------------------- baseline

const BASELINE = {
  docs: {
    name: 'Docs',
    timeout: 15,
    steps: [
      'actions/checkout@v7.0.1',
      'actions/setup-node@v7.1.0',
      'pnpm/action-setup@v6.1.0',
      'Install corpus tooling',
      'Script tests',
      'Validate corpus manifest',
      'Design contrast check',
      'North Star token check',
      'North Star i18n check',
    ],
  },
  node: {
    name: 'Frontend',
    timeout: 30,
    steps: [
      'actions/checkout@v7.0.1',
      'Detect package.json',
      'actions/setup-node@v7.1.0',
      'pnpm/action-setup@v6.1.0',
      'Install',
      'Lint',
      'Format check',
      'Art sync check (read-only)',
      'Typecheck',
      'Unit tests',
      'Build',
    ],
  },
  rust: {
    name: 'Rust',
    timeout: 30,
    steps: [
      'actions/checkout@v7.0.1',
      'Detect Cargo.toml',
      'Format',
      'Clippy',
      'Test',
      'ts-rs drift (generated TS types are current)',
    ],
  },
  'deps-audit': {
    name: 'Dependency audit',
    timeout: 10,
    steps: [
      'actions/checkout@v7.0.1',
      'actions/setup-node@v7.1.0',
      'pnpm/action-setup@v6.1.0',
      'Audit corpus tooling',
      'Detect root package.json',
      'Audit product dependencies',
    ],
  },
  'secrets-scan': {
    name: 'Secret scan',
    timeout: 10,
    steps: ['actions/checkout@v7.0.1', 'Download and verify gitleaks', 'Scan history'],
  },
};

/** Whether `expected` appears in `actual` in order (new steps may be interleaved). */
function isSubsequence(expected, actual) {
  let at = 0;
  for (const item of actual) if (item === expected[at]) at += 1;
  return at === expected.length;
}

// ---------------------------------------------------------------- testler: tetikleyiciler

test('on: push stays main-only, pull_request exists with labeled+synchronize, workflow_dispatch added', () => {
  assert.deepEqual([...ON.keys()].sort(), ['pull_request', 'push', 'workflow_dispatch']);
  assert.deepEqual(listValue(ON.get('push'), 'branches'), ['main']);
  const types = listValue(ON.get('pull_request'), 'types');
  assert.ok(types, 'pull_request.types must be explicit (labeled is not a default type)');
  for (const t of ['opened', 'synchronize', 'reopened', 'labeled'])
    assert.ok(types.includes(t), `pull_request.types lacks ${t}`);
});

test('workflow-level settings are unchanged (permissions, concurrency, default shell)', () => {
  assert.match(CI_RAW, /^permissions:\n {2}contents: read\n/m);
  assert.match(CI_RAW, /^concurrency:\n {2}group: .+\n {2}cancel-in-progress: true\n/m);
  assert.match(CI_RAW, /^defaults:\n {2}run:\n {4}shell: bash\n/m);
});

const concurrencyGroup = () => {
  const line = topBlock('concurrency').find((l) => /^ {2}group: /.test(l));
  assert.ok(line, 'concurrency.group missing');
  return line.replace(/^ {2}group: /, '');
};
const groupFor = (event, extra = {}) => expandTemplate(concurrencyGroup(), { ...event, ...extra });

test('concurrency: dispatch runs are unique, label events are per label, code events share one group', () => {
  const ref = 'refs/heads/feat/x';
  const g = (event, extra) => groupFor(event, { ref, ...extra });
  // Code events (push, open/synchronize) share one group: a new push cancels the older run (intended).
  assert.equal(g(EVENTS.push), g(EVENTS['PR labelled smoke-real']));
  assert.equal(g(EVENTS.push), g(EVENTS['unlabelled PR']));
  // Manual run: each run has its own group; push and label events cannot cancel it.
  const d1 = g(EVENTS.workflow_dispatch, { runId: 111 });
  const d2 = g(EVENTS.workflow_dispatch, { runId: 222 });
  assert.notEqual(d1, d2, 'two dispatches must not cancel each other');
  assert.notEqual(d1, g(EVENTS.push), 'a push must not cancel a dispatched smoke-real');
  // Label events: one group per label; an unrelated label cannot cancel a running smoke-real.
  const labelSmoke = g(EVENTS['labeled smoke-real']);
  const labelBug = g(EVENTS['labeled other (PR carries smoke-real)']);
  assert.notEqual(
    labelSmoke,
    labelBug,
    'an unrelated label must not cancel a smoke-real label run',
  );
  assert.notEqual(labelSmoke, g(EVENTS.push), 'label events must not cancel code runs');
  assert.notEqual(labelBug, g(EVENTS.push));
  assert.notEqual(labelSmoke, d1);
  // Re-adding the same label (remove/add) may cancel the older run: same group.
  assert.equal(labelSmoke, g(EVENTS['labeled smoke-real']));
  // Different branches do not cancel each other.
  assert.notEqual(g(EVENTS.push), groupFor(EVENTS.push, { ref: 'refs/heads/other' }));
});

test('the concurrency evaluator can fail: the old single-label group lets an unrelated label collide', () => {
  const old = "ci-${{ github.ref }}-${{ github.event.action == 'labeled' && 'labeled' || 'code' }}";
  const smoke = expandTemplate(old, EVENTS['labeled smoke-real']);
  const bug = expandTemplate(old, EVENTS['labeled other (PR carries smoke-real)']);
  assert.equal(smoke, bug, 'the old group is exactly the collision F2 describes');
  assert.equal(
    evaluateExpr("format('label-{0}', github.event.label.name)", EVENTS['labeled smoke-real']),
    'label-smoke-real',
  );
  assert.equal(evaluateExpr("'' || 'x'", EVENTS.push), 'x');
  assert.equal(evaluateExpr("'a' && 'b'", EVENTS.push), 'b');
});

// GitHub context availability: job-level fields have no `runner`, `steps`, `job` or `env` context
// (step level only). The parser does not see this; a wrong context breaks the whole workflow
// (push included) at load time. Without a YAML parser locally, this scan is the only way to catch it.
test('no runner./steps./job./env. context in job-level fields, job env, concurrency or workflow env', () => {
  const bad = /\b(runner|steps|job|env)\.[A-Za-z_]/;
  const offenders = [];
  for (const j of JOBS.values()) {
    for (const key of ['name', 'if', 'runs-on', 'timeout-minutes', 'needs', 'continue-on-error']) {
      if (bad.test(j.fields[key] ?? '')) offenders.push(`${j.name}.${key}`);
    }
    for (const [k, v] of Object.entries(j.env))
      if (bad.test(v)) offenders.push(`${j.name}.env.${k}`);
  }
  for (const line of topBlock('concurrency')) if (bad.test(line)) offenders.push('concurrency');
  for (const line of topBlock('env')) if (bad.test(line)) offenders.push('workflow env');
  assert.deepEqual(offenders, [], `contexts not available at these locations: ${offenders}`);
  // Self-check: the same scan really does catch the faulty form.
  assert.ok(bad.test('${{ runner.temp }}/bs-smoke'));
  assert.ok(!bad.test("github.event.action != 'labeled'"));
  assert.ok(!bad.test('${{ github.run_id }}'));
});

// ---------------------------------------------------------------- tests: spend protection

test('the if-evaluator itself can fail: a push-friendly condition evaluates true on push', () => {
  assert.equal(
    evaluateIf(
      "github.event_name == 'push' || github.event_name == 'workflow_dispatch'",
      EVENTS.push,
    ),
    true,
  );
  assert.equal(
    evaluateIf("github.event_name == 'pull_request'", EVENTS['unlabelled PR']),
    true,
    'a plain pull_request condition must be true for an unlabelled PR (this is what we forbid)',
  );
  assert.throws(() => evaluateIf("github.sha == 'x'", EVENTS.push), /unsupported context path/);
  assert.throws(() => evaluateIf("startsWith(github.ref, 'a') ||", EVENTS.push));
});

test('smoke-real: runs on workflow_dispatch and on a PR labelled smoke-real, never on push', () => {
  const cond = jobIf('smoke-real');
  assert.equal(evaluateIf(cond, EVENTS.workflow_dispatch), true, 'dispatch');
  assert.equal(evaluateIf(cond, EVENTS['PR labelled smoke-real']), true, 'labelled PR');
  assert.equal(evaluateIf(cond, EVENTS.push), false, 'push');
  assert.equal(evaluateIf(cond, EVENTS['push to main']), false, 'push to main');
  assert.equal(evaluateIf(cond, EVENTS['unlabelled PR']), false, 'unlabelled PR must skip');
  assert.equal(evaluateIf(cond, EVENTS['PR with other labels']), false, 'other labels must skip');
  assert.equal(evaluateIf(cond, EVENTS.schedule), false, 'schedule');
  assert.doesNotMatch(cond, /event_name == 'push'/);
});

test('which jobs run per event: labels never re-run the baseline; a label event runs only smoke-real', () => {
  const all = [...JOBS.keys()];
  const baseline = Object.keys(BASELINE);
  const running = (event) => all.filter((n) => evaluateIf(jobIf(n), event)).sort();
  const sorted = (list) => [...list].sort();
  assert.deepEqual(running(EVENTS.push), sorted(baseline), 'push');
  assert.deepEqual(running(EVENTS['push to main']), sorted(baseline), 'push to main');
  assert.deepEqual(running(EVENTS['unlabelled PR']), sorted(baseline), 'opened, unlabelled');
  assert.deepEqual(running(EVENTS['PR with other labels']), sorted(baseline), 'PR, other labels');
  assert.deepEqual(
    running(EVENTS['PR labelled smoke-real']),
    sorted([...baseline, 'smoke-real']),
    'synchronize while the PR carries smoke-real: everything runs (remove the label after the gate run)',
  );
  assert.deepEqual(running(EVENTS['labeled smoke-real']), ['smoke-real'], 'labeled smoke-real');
  assert.deepEqual(running(EVENTS['labeled other (PR lacks smoke-real)']), [], 'labeled other');
  assert.deepEqual(
    running(EVENTS['labeled other (PR carries smoke-real)']),
    [],
    'labeled other while smoke-real is already on the PR',
  );
  assert.deepEqual(
    running(EVENTS.workflow_dispatch),
    sorted([...baseline, 'smoke-real', 'design-browser', 'linux', 'macos']),
    'dispatch: everything, incl. the dispatch-only design-browser, linux and macos',
  );
});

test('linux and macos jobs run clippy, workspace tests, unsigned tauri build and upload artifacts on dispatch only', () => {
  for (const [name, runner, bundles] of [
    ['linux', 'ubuntu-latest', 'pnpm tauri build --bundles deb,appimage'],
    ['macos', 'macos-latest', 'pnpm tauri build --bundles dmg'],
  ]) {
    const j = job(name);
    assert.equal(j.fields['runs-on'], runner);
    assert.equal(j.fields.if, "github.event_name == 'workflow_dispatch'");
    const runs = j.steps.map((s) => s.fields.run).filter(Boolean);
    assert.ok(runs.includes('cargo clippy --workspace --all-targets -- -D warnings'));
    assert.ok(runs.includes('cargo test --workspace --no-fail-fast'));
    assert.ok(runs.includes(bundles));
    const upload = j.steps.find((s) => s.fields.uses?.startsWith('actions/upload-artifact@'));
    assert.ok(upload, `${name}: upload-artifact missing`);
    assert.equal(Number(upload.with['retention-days']), 7);
  }
  const linuxRuns = job('linux')
    .steps.map((s) => s.fields.run)
    .filter(Boolean)
    .join('\n');
  for (const pkg of [
    'libwebkit2gtk-4.1-dev',
    'libayatana-appindicator3-dev',
    'librsvg2-dev',
    'libsecret-1-dev',
  ]) {
    assert.ok(linuxRuns.includes(pkg), `linux job missing apt package ${pkg}`);
  }
});

test('every job outside the baseline is gated off push and unlabelled PRs; macOS jobs are dispatch-only', () => {
  for (const name of [...JOBS.keys()].filter((n) => !(n in BASELINE))) {
    const cond = jobIf(name);
    assert.equal(evaluateIf(cond, EVENTS.push), false, `${name}: would run on push`);
    assert.equal(
      evaluateIf(cond, EVENTS['unlabelled PR']),
      false,
      `${name}: would run on every PR`,
    );
    if (/^macos/.test(job(name).fields['runs-on'] ?? ''))
      assert.equal(
        evaluateIf(cond, EVENTS['PR labelled smoke-real']),
        false,
        `${name}: macOS is dispatch-only`,
      );
  }
});

test('the baseline jobs keep their shape: name, runner, timeout, only the labeled guard, no needs, steps in order', () => {
  assert.ok(
    Object.keys(BASELINE).every((n) => JOBS.has(n)),
    'a baseline job vanished',
  );
  for (const [name, want] of Object.entries(BASELINE)) {
    const j = job(name);
    assert.equal(j.fields.name, want.name, `${name}: name`);
    assert.equal(j.fields['runs-on'], 'windows-latest', `${name}: runs-on`);
    assert.equal(Number(j.fields['timeout-minutes']), want.timeout, `${name}: timeout`);
    assert.equal(
      j.fields.if,
      "github.event.action != 'labeled'",
      `${name}: job-level if must be exactly the labeled guard (anything else changes push/PR behaviour)`,
    );
    assert.equal(j.fields.needs, undefined, `${name}: must not gain needs`);
    assert.ok(
      isSubsequence(
        want.steps,
        j.steps.map((s) => s.key),
      ),
      `${name}: baseline steps missing or reordered. want ${JSON.stringify(want.steps)} got ${JSON.stringify(j.steps.map((s) => s.key))}`,
    );
  }
});

test('baseline steps keep their guards and key commands', () => {
  const step = (jobName, key) => {
    const s = job(jobName).steps.find((x) => x.key === key);
    assert.ok(s, `${jobName}/${key} missing`);
    return s;
  };
  assert.equal(step('docs', 'Script tests').fields.run, 'node --test "scripts/**/*.test.mjs"');
  assert.match(
    step('docs', 'Install corpus tooling').fields.run,
    /pnpm --dir scripts\/corpus install --frozen-lockfile --ignore-workspace/,
  );
  assert.equal(step('node', 'Unit tests').fields.run, 'pnpm test');
  assert.equal(step('node', 'Build').fields.run, 'pnpm build');
  assert.equal(step('rust', 'Test').fields.run, 'cargo test --workspace --no-fail-fast');
  assert.match(
    step('rust', 'ts-rs drift (generated TS types are current)').fields.run,
    /git diff --exit-code -- src\/ipc\/generated/,
  );
  assert.equal(
    step('deps-audit', 'Audit product dependencies').fields.run,
    'pnpm audit --audit-level=high',
  );
  assert.equal(job('secrets-scan').env.GITLEAKS_VERSION, '8.30.1');
  for (const name of Object.keys(BASELINE))
    for (const s of job(name).steps.filter((x) => x.fields.uses?.startsWith('actions/checkout')))
      assert.equal(
        s.with['persist-credentials'],
        'false',
        `${name}: checkout must keep persist-credentials: false`,
      );
});

// ---------------------------------------------------------------- testler: smoke-real

const SMOKE_BUILD = 'pnpm tauri build --no-bundle';
const SMOKE_RUN = 'node scripts/real-smoke.mjs --ipc-add';
const idx = (steps, pred, label) => {
  const at = steps.findIndex(pred);
  assert.ok(at >= 0, `smoke-real: step missing: ${label}`);
  return at;
};

test('smoke-real: windows runner, stands alone (no needs), 90 min cold-build budget, BS_SMOKE_OUT on the smoke step', () => {
  const j = job('smoke-real');
  assert.equal(j.fields['runs-on'], 'windows-latest');
  assert.equal(j.fields.needs, undefined, 'smoke-real builds its own exe: no needs');
  const timeout = Number(j.fields['timeout-minutes']);
  assert.ok(timeout > 0 && timeout <= 90, `timeout-minutes ${timeout}`);
  assert.equal(timeout, 90, 'first run is a cold build; tune after the first measurement');
  assert.equal(j.env.BS_SMOKE_OUT, undefined, '`runner` is not available in job-level env');
  const smokeStep = j.steps.find((s) => s.fields.run === SMOKE_RUN);
  assert.equal(smokeStep.env.BS_SMOKE_OUT, '${{ runner.temp }}/bs-smoke');
  // The harness requires its work/corpus paths to be under the test root; in CI the root is the
  // output root itself (otherwise the first run fails with "work folder outside the test root").
  assert.equal(smokeStep.env.BS_TEST_ROOT, smokeStep.env.BS_SMOKE_OUT);
  assert.doesNotMatch(j.lines.join('\n'), /continue-on-error/);
});

test('smoke-real: step order checkout -> install -> corpus -> webview2 -> rustc -> caches -> build -> smoke -> upload', () => {
  const steps = job('smoke-real').steps;
  const order = [
    idx(steps, (s) => s.fields.uses?.startsWith('actions/checkout@'), 'checkout'),
    idx(steps, (s) => s.fields.uses?.startsWith('actions/setup-node@'), 'setup-node'),
    idx(steps, (s) => s.fields.uses?.startsWith('pnpm/action-setup@'), 'pnpm'),
    idx(steps, (s) => s.fields.run === 'pnpm install --frozen-lockfile', 'root install'),
    idx(
      steps,
      (s) =>
        /pnpm --dir scripts\/corpus install --frozen-lockfile --ignore-workspace/.test(
          s.fields.run ?? '',
        ),
      'corpus install',
    ),
    idx(steps, (s) => /reg query/.test(s.fields.run ?? ''), 'webview2 probe'),
    idx(steps, (s) => s.fields.id === 'rustc', 'rustc version'),
    idx(steps, (s) => s.fields.uses?.startsWith('actions/cache@'), 'cache'),
    idx(
      steps,
      (s) => s.fields.run?.split('\n')[0].trim() === SMOKE_BUILD || s.fields.run === SMOKE_BUILD,
      'build',
    ),
    idx(steps, (s) => s.fields.run === SMOKE_RUN, 'smoke run'),
    idx(steps, (s) => s.fields.uses?.startsWith('actions/upload-artifact@'), 'upload'),
  ];
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    `order violated: ${order}`,
  );
  assert.equal(steps[0].fields.uses?.startsWith('actions/checkout@'), true);
  assert.equal(steps[0].with['persist-credentials'], 'false');
});

test('smoke-real: builds with `pnpm tauri build --no-bundle` and runs the CI-safe --ipc-add path', () => {
  const runs = job('smoke-real')
    .steps.map((s) => s.fields.run)
    .filter(Boolean);
  assert.ok(runs.includes(SMOKE_BUILD), 'build command');
  assert.ok(runs.includes(SMOKE_RUN), 'smoke command');
  assert.equal(runs.filter((r) => /real-smoke/.test(r)).length, 1, 'exactly one smoke invocation');
});

test('smoke-real: the smoke step allows exactly the two environment-limited skips (54, 60)', () => {
  const smokeStep = job('smoke-real').steps.find((s) => s.fields.run === SMOKE_RUN);
  assert.equal(smokeStep.env.BS_SMOKE_ALLOW_SKIP, '54,60');
  assert.equal(
    job('smoke-real')
      .lines.join(' ')
      .match(/BS_SMOKE_ALLOW_SKIP/g).length,
    1,
  );
});

test('smoke-real: the WebView2 probe runs in cmd (MSYS would rewrite /v) and fails with a clear message', () => {
  const probe = job('smoke-real').steps.find((s) => /reg query/.test(s.fields.run ?? ''));
  assert.ok(probe);
  assert.equal(probe.fields.shell, 'cmd');
  assert.match(
    probe.fields.run,
    /reg query "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5\}" \/v pv/,
  );
  assert.match(
    probe.fields.run,
    /reg query "HKCU\\Software\\Microsoft\\EdgeUpdate\\Clients\\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5\}" \/v pv/,
    'per-user (HKCU) WebView2 installs count too',
  );
  assert.match(probe.fields.run, /::error::/);
  assert.match(probe.fields.run, /exit \/b 1/);
  // Regression: a `)` inside the echo closes the cmd group early and `exit /b 1` then runs on
  // success too (caught locally: exit 1 even with the registry key present). No parentheses in the message.
  assert.match(probe.fields.run, /\|\| \(echo [^()]*& exit \/b 1\)\s*$/);
});

test('smoke-real: caches are keyed on the rustc version + Cargo.lock, and on the corpus generator inputs', () => {
  const caches = job('smoke-real').steps.filter((s) => s.fields.uses?.startsWith('actions/cache@'));
  assert.equal(caches.length, 2, 'cargo cache and corpus cache');
  const cargo = caches.find((s) => /target/.test(s.with.path));
  assert.ok(cargo, 'cargo/target cache');
  for (const p of ['~/.cargo/registry', '~/.cargo/git', 'target'])
    assert.ok(
      cargo.with.path
        .split('\n')
        .map((x) => x.trim())
        .includes(p),
      `cargo cache path ${p}`,
    );
  assert.match(cargo.with.key, /steps\.rustc\.outputs\.version/);
  assert.match(cargo.with.key, /hashFiles\('Cargo\.lock'\)/);
  assert.match(cargo.with.key, /runner\.os/);
  const corpus = caches.find((s) => /corpus-25/.test(s.with.path));
  assert.ok(corpus, 'corpus cache');
  assert.match(corpus.with.path, /\$\{\{ runner\.temp \}\}\/bs-smoke\/corpus-25/);
  assert.match(corpus.with.key, /scripts\/corpus\/generate-smoke-set\.mjs/);
  assert.match(corpus.with.key, /scripts\/corpus\/fonts\/\*\*/);
  assert.match(corpus.with.key, /scripts\/corpus\/pnpm-lock\.yaml/);
  const rustc = job('smoke-real').steps.find((s) => s.fields.id === 'rustc');
  assert.match(rustc.fields.run, /rustc --version/);
  assert.match(rustc.fields.run, /GITHUB_OUTPUT/);
});

test('smoke-real: summary JSON is uploaded always, launch diagnostics always, screenshots on failure; short retention', () => {
  const uploads = job('smoke-real').steps.filter((s) =>
    s.fields.uses?.startsWith('actions/upload-artifact@'),
  );
  assert.equal(uploads.length, 3, 'summary, diagnostics, screenshots');
  const names = uploads.map((u) => u.with.name);
  assert.equal(new Set(names).size, 3, 'artifact names must be unique (upload-artifact v4+)');
  const summary = uploads.find((u) => /real-smoke-summary\.json/.test(u.with.path));
  const shots = uploads.find((u) => /bs-smoke\/shots\/\*\*/.test(u.with.path));
  assert.ok(summary && shots && summary !== shots);
  assert.equal(summary.fields.if, 'always()');
  assert.ok(['failure()', 'always()'].includes(shots.fields.if), 'shots must upload on failure');
  for (const u of uploads) {
    assert.match(
      u.with.path,
      /\$\{\{ runner\.temp \}\}\/bs-smoke\//,
      'absolute path under runner.temp',
    );
    assert.doesNotMatch(u.with.path, /corpus/);
    const days = Number(u.with['retention-days']);
    assert.ok(days >= 1 && days <= 7, `retention-days ${days}`);
  }
  // The diagnostics glob picks only the WebView2 profile; the whole run data directory is not uploaded.
  for (const u of uploads.filter((entry) => entry.with.name !== 'smoke-real-diag'))
    assert.doesNotMatch(u.with.path, /run-/);
});

test('smoke-real uploads the launch diagnostics artifact always (smoke-real-diag, 7 days)', () => {
  const uploads = job('smoke-real').steps.filter((s) =>
    s.fields.uses?.startsWith('actions/upload-artifact@'),
  );
  const diag = uploads.find((u) => u.with.name === 'smoke-real-diag');
  assert.ok(diag, 'smoke-real-diag artifact missing');
  assert.equal(diag.fields.if, 'always()', 'diagnostics must upload after a fatal launch too');
  assert.equal(diag.with['if-no-files-found'], 'warn');
  assert.equal(Number(diag.with['retention-days']), 7);
  assert.match(diag.with.path, /\$\{\{ runner\.temp \}\}\/bs-smoke\//);
  assert.match(
    diag.with.path,
    /run-\*\/AppData\/Local\/BookSmith\/webview2\/\*\*/,
    'only the WebView2 log directory of the isolated run',
  );
  // Trigger rules unchanged: dispatch or a PR labelled smoke-real; never push.
  const cond = jobIf('smoke-real');
  assert.equal(evaluateIf(cond, EVENTS.workflow_dispatch), true);
  assert.equal(evaluateIf(cond, EVENTS['PR labelled smoke-real']), true);
  assert.equal(evaluateIf(cond, EVENTS.push), false);
  assert.equal(evaluateIf(cond, EVENTS['unlabelled PR']), false);
  // The diagnostics step runs AFTER the smoke step (the log has to be produced first).
  const steps = job('smoke-real').steps;
  const smokeAt = idx(steps, (s) => s.fields.run === SMOKE_RUN, 'smoke run');
  const diagAt = idx(steps, (s) => s.with?.name === 'smoke-real-diag', 'diagnostics upload');
  assert.ok(diagAt > smokeAt, 'diagnostics upload after the smoke run');
});

test('smoke-real: exe size and cache hits go to the job summary', () => {
  const text = job('smoke-real')
    .steps.map((s) => s.fields.run ?? '')
    .join('\n');
  assert.match(text, /GITHUB_STEP_SUMMARY/);
  assert.match(text, /booksmith-tauri\.exe/);
});

test('every action has a full vX.Y.Z tag (SHA pinning is a possible hardening step), none floats on a major or a branch', () => {
  let seen = 0;
  for (const j of JOBS.values())
    for (const s of j.steps)
      if (s.fields.uses) {
        seen += 1;
        assert.match(s.fields.uses, /@v\d+\.\d+\.\d+$/, `${j.name}: ${s.fields.uses}`);
      }
  assert.ok(seen >= 18, `expected to inspect the actions of every job, saw ${seen}`);
  const smoke = job('smoke-real').steps.map((s) => s.fields.uses ?? '');
  assert.ok(smoke.includes('actions/cache@v6.1.0'));
  assert.ok(smoke.includes('actions/upload-artifact@v7.0.2'));
});

test('the stale TEMP-playwright e2e comment in the node job is gone and points at the real resolver', () => {
  assert.doesNotMatch(CI_RAW, /%TEMP%\/claude/);
  assert.match(CI_RAW, /scripts\/lib\/browser\.mjs/);
});

// ---------------------------------------------------------------- tests: script tests and design checks

test('node job runs the script tests with BS_REQUIRE_DEPS=1 (missing optional deps go red, not skipped)', () => {
  const runs = job('node').steps.map((s) => s.fields.run ?? '');
  assert.ok(
    runs.includes('BS_REQUIRE_DEPS=1 pnpm test:scripts'),
    'BS_REQUIRE_DEPS=1 pnpm test:scripts',
  );
  // Script tests also run the corpus tests (static `pdf-lib`): the corpus tooling is installed after the root install.
  const at = (pred) => job('node').steps.findIndex(pred);
  const install = at((s) => s.fields.run === 'pnpm install --frozen-lockfile');
  const corpus = at((s) =>
    /pnpm --dir scripts\/corpus install --frozen-lockfile --ignore-workspace/.test(
      s.fields.run ?? '',
    ),
  );
  const scriptTests = at((s) => s.fields.run === 'BS_REQUIRE_DEPS=1 pnpm test:scripts');
  assert.ok(
    install >= 0 && corpus > install && scriptTests > corpus,
    'install -> corpus install -> script tests',
  );
  assert.equal(job('node').steps[scriptTests].fields.if, "steps.detect.outputs.present == 'true'");
  // The `docs` job stays dependency-free: BS_REQUIRE_DEPS cannot be set there (the root is not installed).
  for (const s of job('docs').steps) assert.doesNotMatch(s.fields.run ?? '', /BS_REQUIRE_DEPS/);
});

test('docs job runs the product token/text ratchet (dependency-free, node builtins only)', () => {
  const runs = job('docs').steps.map((s) => s.fields.run ?? '');
  assert.ok(runs.includes('node scripts/check-product-tokens.mjs'), 'check-product-tokens step');
  const step = job('docs').steps.find(
    (s) => s.fields.run === 'node scripts/check-product-tokens.mjs',
  );
  assert.equal(step.fields.if, "hashFiles('scripts/check-product-tokens.mjs') != ''");
});

test('design-browser: dispatch-only (never push, PR or labeled), informational, windows, no browser download', () => {
  const j = job('design-browser');
  const cond = jobIf('design-browser');
  assert.equal(cond, "github.event_name == 'workflow_dispatch'");
  assert.equal(evaluateIf(cond, EVENTS.workflow_dispatch), true, 'dispatch');
  for (const name of [
    'push',
    'push to main',
    'unlabelled PR',
    'PR with other labels',
    'PR labelled smoke-real',
    'labeled smoke-real',
    'labeled other (PR lacks smoke-real)',
    'labeled other (PR carries smoke-real)',
    'schedule',
  ])
    assert.equal(evaluateIf(cond, EVENTS[name]), false, `design-browser must not run on: ${name}`);
  assert.doesNotMatch(cond, /pull_request|push/);
  assert.equal(
    j.fields['continue-on-error'],
    'true',
    'informational until stable (3 consecutive runs)',
  );
  assert.equal(j.fields['runs-on'], 'windows-latest');
  assert.equal(j.fields.needs, undefined);
  const text = j.lines.join('\n');
  assert.doesNotMatch(text, /playwright(-core)? install|install chromium/i, 'no browser download');
  assert.doesNotMatch(text, /BS_CHROME/, 'CI uses the msedge channel fallback, not a custom path');
});

test('design-browser: build -> e2e -> every North Star functional test -> every contrast audit', () => {
  const runs = job('design-browser').steps.map((s) => s.fields.run ?? '');
  const find = (re, label) => {
    const at = runs.findIndex((r) => re.test(r));
    assert.ok(at >= 0, `design-browser: step missing: ${label}`);
    return at;
  };
  const order = [
    find(/^pnpm install --frozen-lockfile$/, 'install'),
    find(/^pnpm build$/, 'build'),
    find(/^pnpm e2e$/, 'e2e'),
  ];
  for (const name of ['ui', 'reader', 'notes', 'misc', 'palette', 'themeeditor', 'ai'])
    order.push(
      find(new RegExp(`^node docs/design/north-star/tools/test-${name}\.mjs$`), `test-${name}`),
    );
  for (const name of ['reader', 'notes', 'misc', 'ai', 'palette', 'themeeditor'])
    order.push(
      find(
        new RegExp(`^node docs/design/north-star/tools/audit-contrast-${name}\.mjs$`),
        `audit-contrast-${name}`,
      ),
    );
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    `order violated: ${order}`,
  );
  // All tool steps run under `!cancelled()` (one red step does not hide the other results).
  for (const s of job('design-browser').steps.filter((x) =>
    /north-star\/tools/.test(x.fields.run ?? ''),
  ))
    assert.equal(s.fields.if, '!cancelled()', `${s.key}: must run even after a red step`);
  assert.equal(job('design-browser').steps[0].fields.uses?.startsWith('actions/checkout@'), true);
  assert.equal(job('design-browser').steps[0].with['persist-credentials'], 'false');
});

test('every job outside the baseline stays gated off push and unlabelled PRs (design-browser included)', () => {
  const outside = [...JOBS.keys()].filter((n) => !(n in BASELINE)).sort();
  assert.deepEqual(outside, ['design-browser', 'linux', 'macos', 'smoke-real']);
});

// ---------------------------------------------------------------- tests: release workflow

const RELEASE_RAW = readFileSync(
  new URL('../.github/workflows/release.yml', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

test('release.yml exists, triggers on v* tags and manual dispatch, and creates a DRAFT release', () => {
  assert.match(RELEASE_RAW, /^on:\n {2}push:\n {4}tags:\n {6}- "v\*"/m, 'tag trigger v*');
  assert.match(RELEASE_RAW, /^ {2}workflow_dispatch:/m, 'workflow_dispatch trigger');
  assert.match(RELEASE_RAW, /^permissions:\n {2}contents: read$/m, 'read-only by default');
  assert.match(RELEASE_RAW, /^ {6}contents: write$/m, 'contents: write on the release job');
  assert.match(RELEASE_RAW, /--draft/, 'release is created as a draft');
  assert.match(RELEASE_RAW, /SHA256SUMS\.txt/, 'checksums file is attached');
  assert.doesNotMatch(RELEASE_RAW, /secrets\.(?!GITHUB_TOKEN)/, 'no secrets beyond GITHUB_TOKEN');
});

test('release.yml builds Windows (NSIS), macOS (dmg) and Linux (deb + AppImage) packages', () => {
  assert.match(RELEASE_RAW, /windows-latest/);
  assert.match(RELEASE_RAW, /macos-latest/);
  assert.match(RELEASE_RAW, /ubuntu-22\.04/);
  assert.match(RELEASE_RAW, /pnpm tauri build --bundles nsis/);
  assert.match(RELEASE_RAW, /pnpm tauri build --target universal-apple-darwin --bundles dmg/);
  assert.match(RELEASE_RAW, /pnpm tauri build --bundles deb,appimage/);
});

test('release.yml pins every action to a full vX.Y.Z tag and never persists checkout credentials', () => {
  const uses = [...RELEASE_RAW.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length > 0);
  for (const u of uses) assert.match(u, /@v\d+\.\d+\.\d+$/, u);
  const checkouts = RELEASE_RAW.match(/uses: actions\/checkout@/g) ?? [];
  const safe =
    RELEASE_RAW.match(/uses: actions\/checkout@[^\n]*\n\s+with:\n\s+persist-credentials: false/g) ??
    [];
  assert.equal(safe.length, checkouts.length, 'every checkout sets persist-credentials: false');
});
