// Dependency-free test rule: the CI `docs` job runs `node --test "scripts/**/*.test.mjs"` without a root
// `pnpm install`. This test checks that none of the test files or their relative import closure statically
// imports a package (bare) specifier.
// Allowed: `node:*` and Node built-ins, relative paths, `scripts/corpus` (has its own dependencies).
// Dynamic `import('<package>')` is allowed (loaded through the optional-dep helper).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.join(SCRIPTS, 'corpus');

const BUILTINS = new Set(builtinModules);

/**
 * Strips comments (block and line) so a `from '…'` inside a comment cannot cause a false alarm. String-aware:
 * a `/*` inside a string such as `'a/*'` does not start a comment, so a real import after it is not hidden.
 * String contents are kept (import specifiers are strings too). Single/double-quoted strings end at the line
 * end (so a quote inside a regex literal cannot run forward); template strings run until the closing backtick.
 */
function stripComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
    } else if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== ch && (ch === '`' || source[j] !== '\n')) {
        j += source[j] === '\\' ? 2 : 1;
      }
      out += source.slice(i, j + 1);
      i = j + 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

/** All specifiers in static `from '…'` and `import '…'` forms (no dynamic `import(…)`). */
function staticSpecs(source) {
  const specs = [];
  for (const match of stripComments(source).matchAll(
    /(?:\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\1/g,
  ))
    specs.push(match[2]);
  return specs;
}

/** Static package (bare) specifiers in a source; `node:*`, Node built-ins and relative paths are allowed. */
function scanSource(source) {
  return staticSpecs(source).filter(
    (spec) =>
      !spec.startsWith('.') &&
      !spec.startsWith('/') &&
      !spec.startsWith('node:') &&
      !BUILTINS.has(spec),
  );
}

const isCorpus = (file) => file === CORPUS || file.startsWith(CORPUS + path.sep);

// *.test.mjs files under scripts; corpus and node_modules directories are not descended into.
function walkTests(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !isCorpus(full)) out.push(...walkTests(full));
    } else if (entry.name.endsWith('.test.mjs')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Dynamically loaded modules: `scripts/smoke/steps/*.mjs` and `scripts/smoke/views/*.mjs` are loaded with
 * `import(pathToFileURL(...))` (registry.mjs, view-registry.mjs), so they never appear in any test file's
 * static closure; but the `docs` job loads them without a root install too. Scan seeds.
 */
function dynamicModuleSeeds(scriptsDir = SCRIPTS) {
  const out = [];
  for (const sub of ['steps', 'views']) {
    const dir = path.join(scriptsDir, 'smoke', sub);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.endsWith('.mjs') && !name.endsWith('.test.mjs')) out.push(path.join(dir, name));
    }
  }
  return out;
}

/** Relative static import closure of the seed files (absolute paths; corpus excluded). */
function staticClosure(seeds) {
  const seen = new Set();
  const queue = [...seeds];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file) || isCorpus(file)) continue;
    seen.add(file);
    for (const spec of staticSpecs(fs.readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), spec);
      if (!fs.existsSync(target)) throw new Error(`unresolved relative module ${spec} in ${file}`);
      queue.push(target);
    }
  }
  return [...seen];
}

/** Test files (corpus excluded), dynamically loaded step/view modules, and their relative static import closure. */
function listTestsAndClosure() {
  return staticClosure([...walkTests(SCRIPTS), ...dynamicModuleSeeds()]);
}

/** Static package imports in the given files: a `{file, spec}` list. */
function findStaticBareImports(files) {
  const violations = [];
  for (const file of files) {
    for (const spec of scanSource(fs.readFileSync(file, 'utf8')))
      violations.push({ file: path.relative(SCRIPTS, file), spec });
  }
  return violations;
}

test('no scripts test (or module it imports) statically imports a package outside node: builtins', () => {
  // Scans scripts/**/*.test.mjs (excluding scripts/corpus) and their relative import closure; the static forms
  // `from '<bare>'` and `import '<bare>'` are forbidden (node:*, relative paths and scripts/corpus's own
  // dependencies are allowed); the dynamic `import('<bare>')` form is allowed.
  const files = listTestsAndClosure();
  // The scan must not be empty: a real test file and a real closure member must have been seen.
  assert.ok(
    files.includes(path.join(SCRIPTS, 'real-smoke.test.mjs')),
    'scan reached real-smoke.test.mjs',
  );
  assert.ok(files.includes(path.join(SCRIPTS, 'real-smoke.mjs')), 'scan followed real-smoke.mjs');
  // Dynamically loaded modules are scanned too (at least one of the step and view folders must have been seen).
  for (const sub of ['steps', 'views']) {
    const dir = path.join(SCRIPTS, 'smoke', sub) + path.sep;
    assert.ok(
      files.some((file) => file.startsWith(dir)),
      `scan reached a module in scripts/smoke/${sub}`,
    );
  }
  assert.deepEqual(findStaticBareImports(files), []);
});

test('the scanner detects a static bare import', () => {
  // The sample source is built by concatenation: otherwise this file's own text would count as a bare import.
  const staticSample = ['import { JSDOM } from ', "'jsdom';"].join('');
  assert.deepEqual(scanSource(staticSample), ['jsdom']);
  assert.deepEqual(scanSource(`const m = await import('jsdom');`), []);
});

test('the scanner detects every static import form and allows builtins', () => {
  // Samples are built from parts so this file's own text is not counted as a bare import in the scan.
  const sample = (...parts) => parts.join('');
  // Multi-line named import.
  assert.deepEqual(scanSource(sample('import {\n  a,\n  b,\n} from ', "'multi-line-pkg';")), [
    'multi-line-pkg',
  ]);
  // Re-export forms.
  assert.deepEqual(scanSource(sample('export * from ', "'star-pkg';")), ['star-pkg']);
  assert.deepEqual(scanSource(sample('export { x } from ', "'named-pkg';")), ['named-pkg']);
  // Side-effect-only import.
  assert.deepEqual(scanSource(sample('import ', "'side-effect-pkg';")), ['side-effect-pkg']);
  // An import after a string containing `/*` must not be mistaken for a comment and hidden.
  assert.deepEqual(
    scanSource(sample("const s = 'a/*';\n", 'import x from ', "'after-string-pkg';\n", '/* c */')),
    ['after-string-pkg'],
  );
  // Real comments left in the same source are still stripped.
  assert.deepEqual(
    scanSource(
      sample('/* import y from ', "'in-comment-pkg'; */\n", '// import z from ', "'line-pkg';"),
    ),
    [],
  );
  // `node:` and built-in specifiers are allowed.
  assert.deepEqual(scanSource(sample('import fs from ', "'node:fs';")), []);
  assert.deepEqual(scanSource(sample('import fs from ', "'fs';")), []);
});

test('I-2: a step or view module that statically imports a package is reported (dynamic-load hole closed)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-deps-free-'));
  try {
    const write = (rel, text) => {
      const file = path.join(root, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    // The sample source is built from parts so this file's own text is not counted as a bare import.
    const bad = (pkg) =>
      ['import { x } from ', "'" + pkg + "';\nexport const id = '11';\n"].join('');
    write('smoke/steps/11-bad.mjs', bad('jsdom'));
    write('smoke/views/bad-view.mjs', bad('pngjs'));
    write('smoke/steps/12-good.mjs', "import fs from 'node:fs';\nexport const id = '12';\n");
    write('smoke/steps/ignored.test.mjs', bad('playwright-core')); // test files are not seeds (walkTests takes them)
    const seeds = dynamicModuleSeeds(root);
    assert.deepEqual(
      seeds.map((file) => path.relative(root, file).split(path.sep).join('/')),
      ['smoke/steps/11-bad.mjs', 'smoke/steps/12-good.mjs', 'smoke/views/bad-view.mjs'],
    );
    const found = staticClosure(seeds).flatMap((file) =>
      scanSource(fs.readFileSync(file, 'utf8')).map((spec) => ({
        file: path.relative(root, file).split(path.sep).join('/'),
        spec,
      })),
    );
    assert.deepEqual(found, [
      { file: 'smoke/steps/11-bad.mjs', spec: 'jsdom' },
      { file: 'smoke/views/bad-view.mjs', spec: 'pngjs' },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('I-2: a step module is followed through its relative imports too', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-deps-free-'));
  try {
    fs.mkdirSync(path.join(root, 'smoke', 'steps'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'smoke', 'steps', '11-chain.mjs'),
      ['import { helper } from ', "'../helper.mjs';\nexport const id = '11';\n"].join(''),
    );
    fs.writeFileSync(
      path.join(root, 'smoke', 'helper.mjs'),
      ['import jsdom from ', "'jsdom';\nexport const helper = 1;\n"].join(''),
    );
    const files = staticClosure(dynamicModuleSeeds(root)).map((file) => path.basename(file));
    assert.deepEqual(files, ['11-chain.mjs', 'helper.mjs']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
