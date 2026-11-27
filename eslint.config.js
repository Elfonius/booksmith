// BookSmith — ESLint 9 flat config.
//
// Scope: product TypeScript sources (`src/**`, `vite.config.ts`). Rust, build
// output, the test corpus, the prototype and docs are outside lint; each is checked with
// its own tool (cargo clippy, check-tokens, check-i18n, check-contrast).
//
// The hardcoded-text rule (`i18next/no-literal-string`) checks only JSX text
// nodes and visible attributes (title, aria-label, placeholder, alt).
// Class names and data files are out of scope; the reasons are below.
import { createRequire } from 'node:module';

import js from '@eslint/js';
import i18next from 'eslint-plugin-i18next';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

const require = createRequire(import.meta.url);

// Side-by-side TypeScript 6 install: the product is compiled with `tsc` 7.0.2, but
// typescript-eslint 8.72 does not yet support the TS 7 API ("does not support
// TS 7.0"). The 6.0.3 installed under the `typescript6` alias is routed to
// the `typescript` request only in this ESLint process; the product build and type check are unchanged.
const ts6Main = require.resolve('typescript6');
const Module = require('node:module');
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'typescript') return ts6Main;
  return resolveFilename.call(this, request, ...rest);
};
const tseslint = require('typescript-eslint');

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'target/**',
      'src-tauri/**',
      'crates/**',
      'spikes/**',
      'docs/**',
      'test-corpus/**',
      'public/**',
      // Checked with Node tools (`node --test`, `node --check`); the product TS
      // rule set is not applied to these helper scripts.
      'scripts/**',
      // ESLint does not lint its own config file.
      'eslint.config.js',
      // ts-rs output; not edited by hand. The source is the Rust types.
      'src/ipc/generated/**',
    ],
  },
  {
    files: ['src/**/*.{ts,tsx}', 'vite.config.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      'react-hooks': reactHooks,
      i18next,
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      // A native <select> uses the OS menu; the theme, keyboard and selected-mark
      // contract cannot be carried over. Product code uses ThemedSelect.
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXOpeningElement[name.name='select']",
          message: 'Use ThemedSelect from src/shell/Select.tsx instead of a native <select> (S7).',
        },
      ],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'i18next/no-literal-string': [
        'error',
        {
          mode: 'jsx-only',
          // Only fixed attributes read on screen; technical values such as className/data-*/style
          // and variable expressions are out of scope.
          'jsx-attributes': { include: ['title', 'aria-label', 'placeholder', 'alt'] },
          // Punctuation that carries no meaning on its own (separator, quote, slash).
          words: { exclude: ['—', '“', '”', '/', '·'] },
        },
      ],
    },
  },
  {
    // Tests and data files: they carry no visible product text.
    // - `*.test.ts`: expectation strings and fixtures.
    // - `libraryData.ts`: mock book/shelf data (book titles are not translated).
    // - `i18n/{en,tr}.ts`: the dictionary itself; the only legitimate source of text.
    files: [
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
      'src/screens/libraryData.ts',
      'src/i18n/en.ts',
      'src/i18n/tr.ts',
    ],
    rules: {
      'i18next/no-literal-string': 'off',
      // Tests are not product code; the native <select> ban does not apply here.
      'no-restricted-syntax': 'off',
    },
  },
);
