// Tests of the product src/ token and embedded-text measurement (ratchet). Node builtins only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyAllowlist, scanCss, scanTsx } from './check-product-tokens.mjs';

const SCRIPT = fileURLToPath(new URL('./check-product-tokens.mjs', import.meta.url));
const ALLOW_FILE = fileURLToPath(new URL('./product-token-allow.json', import.meta.url));

const ruleList = (violations) => violations.map((v) => v.rule).sort();

// ---------------------------------------------------------------- scanCss

test('scanCss: literal color and literal px are reported', () => {
  const found = scanCss('a{color:#fff;margin:4px}', 'x.css');
  assert.deepEqual(ruleList(found), ['color-literal', 'px-literal']);
});

test('scanCss: design tokens and calc(var(--bs-px) * n) are clean', () => {
  assert.deepEqual(
    scanCss('a{color:var(--bs-color-text);width:calc(var(--bs-px) * 4)}', 'x.css'),
    [],
  );
  assert.deepEqual(scanCss('a{gap:calc( var(--bs-px)*5.5 );--k:2}', 'x.css'), []);
  assert.deepEqual(scanCss('a{gap:calc(var(--bs-px) * var(--k))}', 'x.css'), []);
});

test('scanCss: a literal px next to a token calc is still reported', () => {
  const found = scanCss('a{width:calc(var(--bs-px) * 4 + 2px)}', 'x.css');
  assert.deepEqual(ruleList(found), ['px-literal']);
});

test('scanCss: literal durations in ms or s are motion-literal', () => {
  assert.deepEqual(ruleList(scanCss('a{transition:120ms}', 'x.css')), ['motion-literal']);
  assert.deepEqual(ruleList(scanCss('a{animation:spin 1.2s linear}', 'x.css')), ['motion-literal']);
  assert.deepEqual(scanCss('a{transition:var(--bs-motion-fast)}', 'x.css'), []);
});

test('scanCss: font-family and font-size must come from --bs-font tokens', () => {
  assert.deepEqual(ruleList(scanCss('a{font-family:Inter}', 'x.css')), ['font-literal']);
  assert.deepEqual(scanCss('a{font-family:var(--bs-font-ui)}', 'x.css'), []);
  assert.deepEqual(ruleList(scanCss('a{font-size:14px}', 'x.css')), ['font-literal', 'px-literal']);
  assert.deepEqual(scanCss('a{font-size:var(--bs-font-size-ui)}', 'x.css'), []);
});

test('scanCss: @font-face declares families and is exempt', () => {
  const css = "@font-face{font-family:'BookSmith Pixel';src:url(\"a.woff2\") format('woff2')}";
  assert.deepEqual(scanCss(css, 'fonts.css'), []);
});

test('scanCss: named colors and color functions are reported; currentColor and transparent are not', () => {
  assert.deepEqual(ruleList(scanCss('a{border-color:white}', 'x.css')), ['color-literal']);
  assert.deepEqual(ruleList(scanCss('a{background:rgb(0 0 0 / 50%)}', 'x.css')), ['color-literal']);
  assert.deepEqual(ruleList(scanCss('a{background:hsl(120 50% 50%)}', 'x.css')), ['color-literal']);
  assert.deepEqual(scanCss('a{color:currentColor;background:transparent}', 'x.css'), []);
  assert.deepEqual(scanCss('a{color:var(--bs-pal-tan)}', 'x.css'), []);
});

test('scanCss: comments, @media preludes, url() and selectors are not scanned', () => {
  assert.deepEqual(
    scanCss('/* color: #fff; margin: 4px */ a{color:var(--bs-color-text)}', 'x.css'),
    [],
  );
  assert.deepEqual(
    scanCss('@media (max-width: 800px){a{color:var(--bs-color-text)}}', 'x.css'),
    [],
  );
  assert.deepEqual(scanCss('a{background:url("data:image/svg+xml;utf8,%23fff")}', 'x.css'), []);
  assert.deepEqual(scanCss('#fab .x{color:var(--bs-color-text)}', 'x.css'), []);
});

test('scanCss: custom property holding a literal color is reported', () => {
  assert.deepEqual(ruleList(scanCss(':root{--x:#123456}', 'x.css')), ['color-literal']);
});

test('scanCss: violations carry the 1-based line of the literal', () => {
  const found = scanCss('a{}\n\nb{margin:4px}', 'x.css');
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 3);
  assert.equal(found[0].file, 'x.css');
});

// ---------------------------------------------------------------- scanTsx

test('scanTsx: literal color in a JSX style object is reported', () => {
  assert.deepEqual(ruleList(scanTsx('<div style={{ color: "#fff" }} />', 'x.tsx')), [
    'color-literal',
  ]);
});

test('scanTsx: literal numeric length in style is reported; unitless props, zero and dynamic custom props are not', () => {
  assert.deepEqual(ruleList(scanTsx('<div style={{ width: 12 }} />', 'x.tsx')), ['px-literal']);
  assert.deepEqual(ruleList(scanTsx("<div style={{ width: '12px' }} />", 'x.tsx')), ['px-literal']);
  assert.deepEqual(
    scanTsx('<div style={{ opacity: 0.5, zIndex: 2, lineHeight: 1.4, top: 0 }} />', 'x.tsx'),
    [],
  );
  assert.deepEqual(scanTsx("<div style={{ '--w': String(x) } as CSSProperties} />", 'x.tsx'), []);
  assert.deepEqual(scanTsx("<div style={{ width: 'calc(var(--bs-px) * 4)' }} />", 'x.tsx'), []);
});

test('scanTsx: style durations and font families follow the same token rules as CSS', () => {
  assert.deepEqual(ruleList(scanTsx("<div style={{ transitionDuration: '120ms' }} />", 'x.tsx')), [
    'motion-literal',
  ]);
  assert.deepEqual(ruleList(scanTsx("<div style={{ fontFamily: 'Inter' }} />", 'x.tsx')), [
    'font-literal',
  ]);
  assert.deepEqual(scanTsx("<div style={{ fontFamily: 'var(--bs-font-ui)' }} />", 'x.tsx'), []);
});

test('scanTsx: user-visible prose in a plain string (toast) is embedded-text', () => {
  assert.deepEqual(ruleList(scanTsx("toast('Saved the note')", 'x.tsx')), ['embedded-text']);
  assert.deepEqual(scanTsx("toast(t('note.saved'))", 'x.tsx'), []);
});

test('scanTsx: a template literal with a value slot is still prose', () => {
  assert.deepEqual(ruleList(scanTsx('toast(`Saved ${name}`)', 'x.tsx')), ['embedded-text']);
});

test('scanTsx: developer-facing strings are not embedded text', () => {
  assert.deepEqual(scanTsx("console.error('Could not save the note')", 'x.ts'), []);
  assert.deepEqual(scanTsx("throw new Error('Could not open the file')", 'x.ts'), []);
  assert.deepEqual(scanTsx("const m = await import('./some module name');", 'x.ts'), []);
  assert.deepEqual(scanTsx("// toast('Saved the note')", 'x.tsx'), []);
});

test('scanTsx: developer error text (throw, error helpers, IPC message fields) is not embedded text', () => {
  // The UI maps an error code to a translation key (src/ipc/errorKey.ts); the message field does not reach the screen raw.
  assert.deepEqual(
    scanTsx("throw mockInvalidArgument('The import is not valid JSON.');", 'x.ts'),
    [],
  );
  assert.deepEqual(
    scanTsx(
      "throw new PdfEngineError(\n  'aborted',\n  'The page render was aborted.',\n);",
      'x.ts',
    ),
    [],
  );
  assert.deepEqual(
    scanTsx("return { code: 'invalid-locator', message: 'The locator is not valid.' };", 'x.ts'),
    [],
  );
});

test('scanTsx: class names, test ids and enum-like values are not embedded text', () => {
  assert.deepEqual(scanTsx('<div className="bs-card is-active" />', 'x.tsx'), []);
  assert.deepEqual(scanTsx("<div className={cn('bs-card active', x)} />", 'x.tsx'), []);
  assert.deepEqual(scanTsx('<div data-testid="open book" />', 'x.tsx'), []);
  assert.deepEqual(scanTsx("const kind = 'button';", 'x.ts'), []);
  assert.deepEqual(scanTsx("switch (k) { case 'Escape': break; }", 'x.ts'), []);
  assert.deepEqual(scanTsx("const shortcut = 'Ctrl+K';", 'x.ts'), []);
});

test('scanTsx: visible attributes and labels with literal text are embedded text', () => {
  assert.deepEqual(ruleList(scanTsx('<button title="Open book" />', 'x.tsx')), ['embedded-text']);
  assert.deepEqual(ruleList(scanTsx('<button aria-label="Close" />', 'x.tsx')), ['embedded-text']);
  assert.deepEqual(ruleList(scanTsx('<input placeholder="Search" />', 'x.tsx')), ['embedded-text']);
  assert.deepEqual(ruleList(scanTsx("const item = { label: 'Library' };", 'x.ts')), [
    'embedded-text',
  ]);
  assert.deepEqual(scanTsx("const item = { label: 'note.saved' };", 'x.ts'), []);
  assert.deepEqual(scanTsx("<button title={t('x.y')} />", 'x.tsx'), []);
});

test('scanTsx: message and name keys are user text outside error contexts (I-1 counter-tests)', () => {
  assert.deepEqual(ruleList(scanTsx("setToast({ message: 'Note saved to library' });", 'x.ts')), [
    'embedded-text',
  ]);
  assert.deepEqual(ruleList(scanTsx("const item = { name: 'Add to shelf' };", 'x.ts')), [
    'embedded-text',
  ]);
  // name/type are excluded only for identifier values (without spaces).
  assert.deepEqual(scanTsx("const item = { name: 'note-id' };", 'x.ts'), []);
  assert.deepEqual(scanTsx('<input type="button" name="save-book" />', 'x.tsx'), []);
});

test('scanTsx: message fields are excluded only in error contexts (I-1)', () => {
  assert.deepEqual(scanTsx("throw new Error('db locked');", 'x.ts'), []);
  assert.deepEqual(scanTsx("reject({ message: 'Import failed' });", 'x.ts'), []);
  assert.deepEqual(
    scanTsx("return { code: 'invalid-argument', message: 'Could not save the book' };", 'x.ts'),
    [],
  );
});

test('scanTsx: style property assignments and setProperty with literal values are scanned (I-2)', () => {
  assert.deepEqual(ruleList(scanTsx("el.style.width = '10px';", 'x.ts')), ['px-literal']);
  assert.deepEqual(ruleList(scanTsx("el.style.color = '#fff';", 'x.ts')), ['color-literal']);
  assert.deepEqual(ruleList(scanTsx("el.style.setProperty('--x', '1px');", 'x.ts')), [
    'px-literal',
  ]);
  assert.deepEqual(scanTsx('el.style.width = `${w}px`;', 'x.ts'), []);
  assert.deepEqual(scanTsx("el.style.setProperty('--x', String(w));", 'x.ts'), []);
  assert.deepEqual(scanTsx("el.style.color = 'var(--bs-color-text)';", 'x.ts'), []);
  assert.deepEqual(scanTsx("el.style.opacity = '0.5';", 'x.ts'), []);
});

test('scanTsx: literal colours in fill, stroke and color attributes are colour literals (I-2)', () => {
  assert.deepEqual(ruleList(scanTsx('<rect fill="#fff" stroke="#000" />', 'x.tsx')), [
    'color-literal',
    'color-literal',
  ]);
  assert.deepEqual(ruleList(scanTsx('<Icon color="red" />', 'x.tsx')), ['color-literal']);
  assert.deepEqual(scanTsx('<rect fill="currentColor" stroke="none" />', 'x.tsx'), []);
  assert.deepEqual(scanTsx('<rect fill={tone} />', 'x.tsx'), []);
});

test('scanTsx: timer delays of 50 ms or more in UI code are motion-literal (I-3)', () => {
  assert.deepEqual(
    ruleList(scanTsx('timer.current = setTimeout(() => setTip(null), 450);', 'src/shell/ui.tsx')),
    ['motion-literal'],
  );
  assert.deepEqual(ruleList(scanTsx('window.setInterval(tick, 1000);', 'src/readers/x.ts')), [
    'motion-literal',
  ]);
  assert.deepEqual(scanTsx('setTimeout(fn, 49);', 'src/shell/ui.tsx'), []);
  assert.deepEqual(scanTsx('setTimeout(fn, DELAY);', 'src/shell/ui.tsx'), []);
  assert.deepEqual(scanTsx('setTimeout(fn, 450);', 'src/ipc/index.ts'), []);
});

test('scanCss: units are matched case-insensitively (M-3)', () => {
  assert.deepEqual(ruleList(scanCss('a{margin:4PX}', 'x.css')), ['px-literal']);
  assert.deepEqual(ruleList(scanCss('a{transition:1S}', 'x.css')), ['motion-literal']);
});

// ---------------------------------------------------------------- applyAllowlist

const v = (file, rule, line = 1) => ({ file, rule, line, text: 'x' });
const entry = (file, rule, count, reason = 'test') => ({ file, rule, count, reason });

test('applyAllowlist: more violations than the baseline leave the whole group in remaining', () => {
  const violations = [
    v('a.css', 'px-literal', 1),
    v('a.css', 'px-literal', 2),
    v('a.css', 'px-literal', 3),
  ];
  const { remaining, staleAllow } = applyAllowlist(violations, [entry('a.css', 'px-literal', 2)]);
  assert.equal(remaining.length, 3);
  assert.deepEqual(staleAllow, []);
});

test('applyAllowlist: fewer violations than the baseline make the entry stale', () => {
  const allow = [entry('a.css', 'px-literal', 2)];
  const { remaining, staleAllow } = applyAllowlist([v('a.css', 'px-literal')], allow);
  assert.deepEqual(remaining, []);
  assert.deepEqual(staleAllow, allow);
});

test('applyAllowlist: equal counts are clean', () => {
  const { remaining, staleAllow } = applyAllowlist(
    [v('a.css', 'px-literal'), v('a.css', 'px-literal')],
    [entry('a.css', 'px-literal', 2)],
  );
  assert.deepEqual(remaining, []);
  assert.deepEqual(staleAllow, []);
});

test('applyAllowlist: violations without an entry are new; an entry with no violations is stale', () => {
  const unlisted = applyAllowlist([v('b.css', 'color-literal')], []);
  assert.equal(unlisted.remaining.length, 1);
  const gone = applyAllowlist([], [entry('a.css', 'px-literal', 2)]);
  assert.equal(gone.staleAllow.length, 1);
});

test('applyAllowlist: entries match on file and rule, not on file alone', () => {
  const allow = [entry('a.css', 'px-literal', 1)];
  const { remaining, staleAllow } = applyAllowlist([v('a.css', 'color-literal')], allow);
  assert.equal(remaining.length, 1);
  assert.deepEqual(staleAllow, allow);
});

// ---------------------------------------------------------------- repo baseline file

test('product-token-allow.json: every entry names file, rule, a count and a reason', () => {
  const doc = JSON.parse(readFileSync(ALLOW_FILE, 'utf8'));
  assert.equal(typeof doc.description, 'string');
  assert.ok(Array.isArray(doc.entries));
  const keys = new Set();
  for (const e of doc.entries) {
    assert.equal(typeof e.file, 'string');
    assert.match(e.file, /^src\//);
    assert.match(e.rule, /^(color|px|motion|font|embedded)-(literal|text)$/);
    assert.ok(Number.isInteger(e.count) && e.count > 0, `count of ${e.file} ${e.rule}`);
    assert.ok(typeof e.reason === 'string' && e.reason.trim().length > 0, `reason of ${e.file}`);
    const key = `${e.file}|${e.rule}`;
    assert.ok(!keys.has(key), `duplicate entry ${key}`);
    keys.add(key);
  }
});

// ---------------------------------------------------------------- CLI (ratchet)

/** Builds a temporary `src/` tree; because the tree is outside the repo, keys start with `src/...`. */
function makeTree(files) {
  const base = mkdtempSync(join(tmpdir(), 'bs-tokens-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(base, 'src', rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
  return {
    base,
    src: join(base, 'src'),
    allow: join(base, 'allow.json'),
  };
}

/** Deletes the temporary tree with `finally` when the test ends (even on failure). */
function withTree(files, fn) {
  const tree = makeTree(files);
  try {
    return fn(tree);
  } finally {
    rmSync(tree.base, { recursive: true, force: true });
  }
}

function runCli(tree, extra = []) {
  const result = spawnSync(
    process.execPath,
    [SCRIPT, '--root', tree.src, '--allow', tree.allow, ...extra],
    { encoding: 'utf8', timeout: 60000 },
  );
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

test('CLI: a new violation fails the check; baseline update makes it pass', () => {
  withTree({ 'styles/a.css': 'a{margin:4px}\n' }, (tree) => {
    const first = runCli(tree);
    assert.equal(first.status, 1, first.out);
    assert.match(first.out, /px-literal/);
    assert.match(first.out, /src\/styles\/a\.css/);

    const update = runCli(tree, ['--update-baseline']);
    assert.equal(update.status, 0, update.out);
    const written = JSON.parse(readFileSync(tree.allow, 'utf8'));
    assert.deepEqual(written.entries, [
      {
        file: 'src/styles/a.css',
        rule: 'px-literal',
        count: 1,
        reason: 'unreviewed (B8.8/B8.9)',
      },
    ]);

    assert.equal(runCli(tree).status, 0);
  });
});

test('CLI: growing past the baseline fails; shrinking below it fails until the baseline is lowered', () => {
  withTree({ 'styles/a.css': 'a{margin:4px}\n' }, (tree) => {
    runCli(tree, ['--update-baseline']);

    writeFileSync(join(tree.src, 'styles', 'a.css'), 'a{margin:4px;padding:8px}\n');
    const grew = runCli(tree);
    assert.equal(grew.status, 1, grew.out);

    writeFileSync(join(tree.src, 'styles', 'a.css'), 'a{margin:var(--bs-space-2)}\n');
    const shrank = runCli(tree);
    assert.equal(shrank.status, 1, shrank.out);
    assert.match(shrank.out, /--update-baseline/);

    assert.equal(runCli(tree, ['--update-baseline']).status, 0);
    assert.equal(runCli(tree).status, 0);
  });
});

test('CLI: i18n catalogue, test files and generated IPC types are outside the scan', () => {
  withTree(
    {
      'i18n/en.ts': "export const en = { a: 'Saved the note' };\ntoast('Saved the note');\n",
      'ipc/generated/x.ts': "toast('Saved the note');\n",
      'screens/App.test.tsx': "toast('Saved the note');\n",
    },
    (tree) => {
      const result = runCli(tree);
      assert.equal(result.status, 0, result.out);
    },
  );
});

test('CLI: screens/libraryData.ts is scanned (no whole-file exclusion)', () => {
  withTree(
    {
      'screens/libraryData.ts':
        "export const row = { title: 'Pixel Book' };\ntoast('Saved the note');\n",
    },
    (tree) => {
      const result = runCli(tree);
      assert.equal(result.status, 1, result.out);
      assert.match(result.out, /src\/screens\/libraryData\.ts/);
    },
  );
});

test('CLI: an allowlist entry without a reason is a configuration error', () => {
  withTree({ 'styles/a.css': 'a{}\n' }, (tree) => {
    writeFileSync(
      tree.allow,
      JSON.stringify({
        description: 'x',
        entries: [{ file: 'src/styles/a.css', rule: 'px-literal', count: 1 }],
      }),
    );
    const result = runCli(tree);
    assert.equal(result.status, 2, result.out);
    assert.match(result.out, /reason/);
  });
});

test('CLI: the summary line reports files scanned (clean ones included) and per-rule totals', () => {
  const out = withTree(
    {
      'styles/a.css': 'a{margin:4px}\n',
      'styles/clean.css': 'a{margin:var(--bs-space-2)}\n',
      'screens/clean.tsx': 'export const X = () => null;\n',
      'screens/App.test.tsx': "toast('Saved the note');\n",
    },
    (tree) => runCli(tree).out,
  );
  // Scanned: a.css, clean.css, clean.tsx (test files are outside); only a.css has violations.
  assert.match(out, /3 dosya tarandı, 1 ihlal \(1 dosyada\)/, out);
  assert.match(out, /per rule: .*px-literal 1/, out);
  // An empty scan must not look like a silent green: the count is written as 0.
  const empty = withTree(
    { 'ipc/generated/x.ts': "toast('Saved the note');\n" },
    (tree) => runCli(tree).out,
  );
  assert.match(empty, /0 dosya tarandı, 0 ihlal/, empty);
});
