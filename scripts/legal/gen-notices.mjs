#!/usr/bin/env node
// gen-notices.mjs — generates third-party license notices locally (no network; ADR-023).
//
// Produces (both are generated, never hand-edited):
//   docs/legal/THIRD-PARTY-NOTICES.md   the full document copied into the installer (bundle.resources)
//   src/legal/third-party.json          the embedded asset Settings -> About reads offline
//
// Sources (all local):
//   Rust : `cargo metadata --offline --filter-platform x86_64-pc-windows-msvc`; starting from src-tauri, only
//          normal (kind = null) dependencies are followed; build scripts and proc-macros do not enter the binary
//          and are not listed. License files are read from the crate directory under ~/.cargo/registry.
//   npm  : package.json `dependencies` (production dependencies Vite bundles into dist) + the transitive
//          `dependencies` in node_modules; `devDependencies` are not listed (they do not enter the binary).
//   data : public/fonts (OFL files) and public/pdfjs (cmap, standard fonts, wasm licenses).
//   UnRAR: the unrar_sys crate's vendor/unrar/license.txt, unmodified.
//
// Policy: a GPL/AGPL/LGPL component (without an OR option) produces a red warning and exit 1. Reviewed
// exceptions live in scripts/legal/policy.json and are still printed in red (the maintainer decides); a
// stale exception is an error too.
//
// Usage:
//   node scripts/legal/gen-notices.mjs            writes  (pnpm legal:notices)
//   node scripts/legal/gen-notices.mjs --check    does not write; exit 1 if files are stale or on a policy violation (pnpm legal:check)
// Exit: 0 clean · 1 stale/policy violation · 2 tool/usage error.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const OUT_MD = join(ROOT, 'docs', 'legal', 'THIRD-PARTY-NOTICES.md');
const OUT_JSON = join(ROOT, 'src', 'legal', 'third-party.json');
const POLICY_FILE = join(HERE, 'policy.json');
const TARGET = 'x86_64-pc-windows-msvc';

// ------------------------------------------------------------------ SPDX

/** Severity: 0 free, 1 weak copyleft (file level), 2 strong copyleft (GPL/AGPL/LGPL), 3 unknown. */
export function idSeverity(id) {
  const x = id.replace(/\+$/, '').replace(/-or-later$|-only$/, '');
  if (/^(A?GPL|LGPL)-/i.test(x) || /^(A?GPL|LGPL)$/i.test(x)) return 2;
  if (/^(MPL|EPL|CDDL|CPL|OSL)-/i.test(x)) return 1;
  return 0;
}

/** Parses an SPDX expression (OR/AND/WITH/parentheses; legacy `/` = OR): { op, items } | { id }. */
export function parseSpdx(expression) {
  const tokens = expression
    .replace(/\//g, ' OR ')
    .replace(/([()])/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean);
  let pos = 0;
  const parseOr = () => {
    const items = [parseAnd()];
    while (tokens[pos] === 'OR') {
      pos += 1;
      items.push(parseAnd());
    }
    return items.length === 1 ? items[0] : { op: 'OR', items };
  };
  const parseAnd = () => {
    const items = [parseAtom()];
    while (tokens[pos] === 'AND') {
      pos += 1;
      items.push(parseAtom());
    }
    return items.length === 1 ? items[0] : { op: 'AND', items };
  };
  const parseAtom = () => {
    const token = tokens[pos];
    if (token === undefined) throw new Error(`bad SPDX expression: ${expression}`);
    pos += 1;
    if (token === '(') {
      const inner = parseOr();
      if (tokens[pos] !== ')') throw new Error(`bad SPDX expression: ${expression}`);
      pos += 1;
      return inner;
    }
    let id = token;
    if (tokens[pos] === 'WITH') {
      id += ` WITH ${tokens[pos + 1]}`;
      pos += 2;
    }
    return { id };
  };
  const tree = parseOr();
  if (pos !== tokens.length) throw new Error(`bad SPDX expression: ${expression}`);
  return tree;
}

/** Best result (what the recipient can choose): OR takes the lowest, AND the highest. Returns { severity, ids } (ids = the deciding ids). */
export function evaluateSpdx(node) {
  if (node.id !== undefined) {
    const base = node.id.split(' WITH ')[0];
    return { severity: idSeverity(base), ids: [node.id] };
  }
  const parts = node.items.map(evaluateSpdx);
  if (node.op === 'OR') {
    return parts.reduce((best, part) => (part.severity < best.severity ? part : best));
  }
  const severity = Math.max(...parts.map((p) => p.severity));
  return { severity, ids: parts.filter((p) => p.severity === severity).flatMap((p) => p.ids) };
}

/** License string -> { severity, ids }; an empty/invalid expression counts as unknown (3). */
export function classifyLicense(expression) {
  if (typeof expression !== 'string' || expression.trim() === '') return { severity: 3, ids: [] };
  try {
    return evaluateSpdx(parseSpdx(expression.trim()));
  } catch {
    return { severity: 3, ids: [] };
  }
}

// ------------------------------------------------------------------ text helpers

/** CRLF -> LF and leading/trailing whitespace trim; content lines (including trailing spaces) are unchanged. */
export function normalizeText(text) {
  return text
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*\n/, '')
    .replace(/\s+$/, '');
}

const LICENSE_FILE_RE = /^(licen[cs]e|copying|unlicense|notice|copyright)([-_. ].*)?$/i;

/** License/notice files at the root of the directory (subdirectories are not searched). */
function licenseFilesIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function readText(path) {
  return normalizeText(readFileSync(path, 'utf8'));
}

// ------------------------------------------------------------------ Rust

function cargoMetadata() {
  let raw;
  try {
    raw = execFileSync(
      'cargo',
      ['metadata', '--offline', '--format-version', '1', '--filter-platform', TARGET],
      {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  } catch (error) {
    throw new Error(
      `cargo metadata failed (offline): ${String(error.stderr ?? error.message).slice(0, 400)}`,
    );
  }
  return JSON.parse(raw);
}

/** Crates that enter the binary (normal, non-proc-macro sources). */
function rustComponents(meta) {
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const root = meta.packages.find((p) =>
    p.manifest_path.replace(/\\/g, '/').endsWith('/src-tauri/Cargo.toml'),
  );
  if (root === undefined) throw new Error('src-tauri package not found in cargo metadata');
  const seen = new Set();
  const stack = [root.id];
  while (stack.length > 0) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes.get(id);
    if (node === undefined) continue;
    for (const dep of node.deps) {
      if (!dep.dep_kinds.some((kind) => kind.kind === null)) continue;
      const pkg = byId.get(dep.pkg);
      if (pkg === undefined) continue;
      const procMacroOnly = pkg.targets.every((t) => t.kind.includes('proc-macro'));
      if (procMacroOnly) continue;
      stack.push(dep.pkg);
    }
  }
  const out = [];
  for (const id of seen) {
    const pkg = byId.get(id);
    if (pkg.source === null) continue; // BookSmith's own crates (BUSL-1.1)
    const dir = dirname(pkg.manifest_path);
    const files = licenseFilesIn(dir);
    if (typeof pkg.license_file === 'string' && pkg.license_file !== '') {
      const declared = relative(dir, resolve(dir, pkg.license_file)).replace(/\\/g, '/');
      if (!files.includes(declared) && existsSync(join(dir, declared))) files.push(declared);
    }
    out.push({
      kind: 'rust',
      name: pkg.name,
      version: pkg.version,
      license: pkg.license ?? null,
      home: pkg.repository ?? pkg.homepage ?? null,
      authors: pkg.authors ?? [],
      dir,
      texts: files.map((f) => readText(join(dir, f))),
      files,
    });
  }
  return { components: out, unrarDir: out.find((c) => c.name === 'unrar_sys')?.dir ?? null };
}

// ------------------------------------------------------------------ npm

function resolvePackageDir(fromDir, name) {
  let dir = realpathSync(fromDir);
  for (;;) {
    if (basename(dir) === 'node_modules' && existsSync(join(dir, name, 'package.json'))) {
      return realpathSync(join(dir, name));
    }
    const nested = join(dir, 'node_modules', name);
    if (existsSync(join(nested, 'package.json'))) return realpathSync(nested);
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function npmLicense(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license !== undefined && typeof pkg.license.type === 'string') return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type).join(' OR ');
  return null;
}

function npmComponents() {
  const top = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const found = new Map();
  const visit = (name, fromDir) => {
    const dir = resolvePackageDir(fromDir, name);
    if (dir === null) throw new Error(`npm package not installed: ${name} (run pnpm install)`);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const key = `${pkg.name}@${pkg.version}`;
    if (found.has(key)) return;
    const files = licenseFilesIn(dir);
    found.set(key, {
      kind: 'npm',
      name: pkg.name,
      version: pkg.version,
      license: npmLicense(pkg),
      home: typeof pkg.homepage === 'string' ? pkg.homepage : (pkg.repository?.url ?? null),
      dir,
      texts: files.map((f) => readText(join(dir, f))),
      files,
    });
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir);
  };
  for (const name of Object.keys(top.dependencies ?? {})) visit(name, ROOT);
  return [...found.values()];
}

// ------------------------------------------------------------------ data assets (fonts, PDF.js resources)

/** Data assets embedded in the binary that ship with license files in the repo. */
const ASSETS = [
  {
    name: 'Inter',
    license: 'OFL-1.1',
    files: ['public/fonts/Inter-OFL.txt'],
    note: 'Typeface (InterVariable.woff2)',
  },
  {
    name: 'Source Serif 4',
    license: 'OFL-1.1',
    files: ['public/fonts/SourceSerif4-OFL.md'],
    note: 'Typeface (SourceSerif4-*.woff2)',
  },
  {
    name: 'Tiny5',
    license: 'OFL-1.1',
    files: ['public/fonts/Tiny5-OFL.txt'],
    note: 'Pixel typeface (Tiny5-Regular.woff2)',
  },
  {
    name: 'PDF.js resources',
    license: 'Apache-2.0',
    files: ['public/pdfjs/LICENSE'],
    note: 'pdf.worker.min.mjs',
  },
  {
    name: 'Adobe CMap resources',
    license: 'BSD-3-Clause',
    files: ['public/pdfjs/cmaps/LICENSE'],
    note: 'PDF.js cmaps/',
  },
  {
    name: 'Foxit standard fonts',
    license: 'BSD-3-Clause',
    files: ['public/pdfjs/standard_fonts/LICENSE_FOXIT'],
    note: 'PDF.js standard_fonts/Foxit*.pfb',
  },
  {
    name: 'Liberation Fonts 1.x',
    license: 'GPL-2.0-only WITH Liberation-font-exception',
    files: ['public/pdfjs/standard_fonts/LICENSE_LIBERATION'],
    note: 'PDF.js standard_fonts/LiberationSans-*.ttf (substitute fonts); unmodified data, ADR-053; source: pdfjs-dist npm package standard_fonts/ and Mozilla pdf.js repository',
  },
  {
    name: 'PDFium JBIG2 decoder',
    license: 'BSD-3-Clause',
    files: ['public/pdfjs/wasm/LICENSE_JBIG2'],
    note: 'PDF.js wasm/',
  },
  {
    name: 'OpenJPEG',
    license: 'BSD-2-Clause',
    files: ['public/pdfjs/wasm/LICENSE_OPENJPEG'],
    note: 'PDF.js wasm/',
  },
  {
    name: 'PDF.js JBIG2 build',
    license: 'Apache-2.0',
    files: ['public/pdfjs/wasm/LICENSE_PDFJS_JBIG2'],
    note: 'PDF.js wasm/',
  },
  {
    name: 'PDF.js OpenJPEG build',
    license: 'BSD-2-Clause',
    files: ['public/pdfjs/wasm/LICENSE_PDFJS_OPENJPEG'],
    note: 'PDF.js wasm/',
  },
  { name: 'qcms', license: 'MIT', files: ['public/pdfjs/wasm/LICENSE_QCMS'], note: 'PDF.js wasm/' },
  {
    name: 'PDF.js qcms build',
    license: 'MIT',
    files: ['public/pdfjs/wasm/LICENSE_PDFJS_QCMS'],
    note: 'PDF.js wasm/',
  },
];

function assetComponents() {
  return ASSETS.map((asset) => {
    for (const file of asset.files) {
      if (!existsSync(join(ROOT, file))) throw new Error(`license file missing: ${file}`);
    }
    return {
      kind: 'asset',
      name: asset.name,
      version: '',
      license: asset.license,
      home: null,
      note: asset.note,
      texts: asset.files.map((f) => readText(join(ROOT, f))),
      files: asset.files,
    };
  });
}

// ------------------------------------------------------------------ policy

function loadPolicy() {
  if (!existsSync(POLICY_FILE)) return { reviewed: [] };
  return JSON.parse(readFileSync(POLICY_FILE, 'utf8'));
}

/** Policy check: { findings: [{level, text}], failed }. */
export function checkPolicy(components, policy) {
  const findings = [];
  let failed = false;
  const reviewed = new Map((policy.reviewed ?? []).map((r) => [r.name, r]));
  const usedReviews = new Set();
  for (const c of components) {
    const { severity, ids } = classifyLicense(c.spdx ?? c.license);
    c.severity = severity;
    if (severity === 3) {
      findings.push({ level: 'error', text: `${c.name} ${c.version}: license unknown or missing` });
      failed = true;
    } else if (severity === 2) {
      const review = reviewed.get(c.name);
      if (review === undefined) {
        findings.push({
          level: 'error',
          text: `${c.name} ${c.version}: strong copyleft (${ids.join(', ')}) — not allowed without a decision`,
        });
        failed = true;
      } else {
        usedReviews.add(c.name);
        findings.push({
          level: 'red',
          text: `${c.name} ${c.version}: strong copyleft (${ids.join(', ')}) — reviewed exception, decision pending: ${review.reason}`,
        });
      }
    } else if (severity === 1) {
      findings.push({
        level: 'warn',
        text: `${c.name} ${c.version}: weak copyleft (${ids.join(', ')}) — file-level obligations`,
      });
    }
    if (c.texts.length === 0 && c.kind !== 'native') {
      findings.push({
        level: 'warn',
        text: `${c.name} ${c.version}: package ships no license file (license field only)`,
      });
    }
  }
  for (const name of reviewed.keys()) {
    if (!usedReviews.has(name)) {
      findings.push({
        level: 'error',
        text: `policy.json: stale reviewed entry "${name}" (no longer copyleft or absent)`,
      });
      failed = true;
    }
  }
  return { findings, failed };
}

// ------------------------------------------------------------------ output assembly

const SQLITE_BLESSING = [
  'SQLite is in the public domain. Its source files carry this notice:',
  '',
  'The author disclaims copyright to this source code.  In place of',
  'a legal notice, here is a blessing:',
  '',
  '   May you do good and not evil.',
  '   May you find forgiveness for yourself and forgive others.',
  '   May you share freely, never taking more than you give.',
].join('\n');

const MIT_TEMPLATE = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const BSD3_TEMPLATE = (holder) => `BSD 3-Clause License

Copyright (c) ${holder}
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

/**
 * When a crate ships no license file: standard text for the declared SPDX ids, with the Cargo.toml authors.
 * The full Apache-2.0 and MPL-2.0 text is taken from a copy in the repo (PDF.js LICENSE; another MPL crate).
 */
function fallbackTexts(component, all) {
  const ids = (component.license ?? '')
    .split(/\s+(?:OR|AND)\s+|\//)
    .map((s) => s.replace(/[()]/g, '').trim());
  const holder =
    component.authors.length > 0 ? component.authors.join(', ') : 'the package authors';
  const preface =
    '(This package ships no licence file. The standard text of the licence declared in its Cargo.toml follows, with the authors named there.)';
  const out = [];
  for (const id of ids) {
    let body = null;
    if (id === 'MIT') body = MIT_TEMPLATE(holder);
    else if (id === 'BSD-3-Clause') body = BSD3_TEMPLATE(holder);
    else if (id === 'Apache-2.0') body = readText(join(ROOT, 'public', 'pdfjs', 'LICENSE'));
    else if (id === 'MPL-2.0') {
      const donor = all.find((c) => c.license === 'MPL-2.0' && c.texts.length > 0);
      body = donor === undefined ? null : donor.texts[0];
    }
    if (body !== null) out.push(`${preface}\n\n${body}`);
  }
  return out;
}

/** Hand-written local components (embedded in the binary; the license file is not kept separately in a crate). */
function nativeComponents(unrarText) {
  return [
    {
      kind: 'native',
      name: 'UnRAR',
      version: '7.1',
      license: 'UnRAR license (freeware, read-only use)',
      spdx: 'LicenseRef-UnRAR',
      home: 'https://www.rarlab.com/rar_add.htm',
      note: 'RAR (.cbr) reading; source compiled by the unrar_sys crate',
      texts: [unrarText],
      files: ['vendor/unrar/license.txt'],
      severity: 0,
    },
    {
      kind: 'native',
      name: 'SQLite',
      version: '',
      license: 'Public domain',
      spdx: 'LicenseRef-SQLite-blessing',
      home: 'https://sqlite.org/copyright.html',
      note: 'Local database, compiled in by the libsqlite3-sys crate (bundled)',
      texts: [SQLITE_BLESSING],
      files: [],
      severity: 0,
    },
  ];
}

function buildModel() {
  const meta = cargoMetadata();
  const { components: rust, unrarDir } = rustComponents(meta);
  if (unrarDir === null) throw new Error('unrar_sys is not in the distributed dependency tree');
  const unrarPath = join(unrarDir, 'vendor', 'unrar', 'license.txt');
  if (!existsSync(unrarPath)) throw new Error(`UnRAR license file missing: ${unrarPath}`);
  const unrarText = readText(unrarPath);
  if (!unrarText.includes('UnRAR source code may be used in any software')) {
    throw new Error('UnRAR license text changed upstream: review docs/legal and ADR-051');
  }
  const all = [...nativeComponents(unrarText), ...rust, ...npmComponents(), ...assetComponents()];
  for (const c of all) {
    if (c.kind === 'rust' && c.texts.length === 0) c.texts = fallbackTexts(c, all);
  }
  const order = { native: 0, asset: 1, npm: 2, rust: 3 };
  all.sort(
    (a, b) =>
      order[a.kind] - order[b.kind] ||
      a.name.localeCompare(b.name, 'en') ||
      a.version.localeCompare(b.version, 'en'),
  );
  const policy = loadPolicy();
  const result = checkPolicy(all, policy);

  // Identical text is stored once (by sha256); components refer to it by index.
  const texts = [];
  const indexOf = new Map();
  for (const c of all) {
    c.textIndexes = [];
    for (const text of c.texts) {
      const hash = createHash('sha256').update(text).digest('hex');
      if (!indexOf.has(hash)) {
        indexOf.set(hash, texts.length);
        texts.push(text);
      }
      const index = indexOf.get(hash);
      if (!c.textIndexes.includes(index)) c.textIndexes.push(index);
    }
  }
  const bslPath = join(ROOT, 'LICENSE');
  const bsl = readText(bslPath);
  return { all, texts, bsl, unrarText, ...result };
}

function fenceFor(text) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

const KIND_LABEL = {
  native: 'Native',
  asset: 'Bundled asset',
  npm: 'npm (frontend)',
  rust: 'Rust crate',
};

function cell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function renderMarkdown(model) {
  const { all, texts, unrarText } = model;
  const users = texts.map(() => []);
  for (const c of all)
    for (const index of c.textIndexes)
      users[index].push(`${c.name}${c.version === '' ? '' : ` ${c.version}`}`);
  const counts = { rust: 0, npm: 0, asset: 0, native: 0 };
  for (const c of all) counts[c.kind] += 1;
  const lines = [];
  const push = (...items) => lines.push(...items);
  push(
    '# Third-party notices / Üçüncü taraf bildirimleri',
    '',
    '<!-- Generated by scripts/legal/gen-notices.mjs (pnpm legal:notices). Do not edit by hand; `pnpm legal:check` fails when it is stale. -->',
    '',
    '**English.** BookSmith is distributed under the Business Source License 1.1 (see the `LICENSE` file). The installed program contains the third-party components listed below. Each keeps its own licence; the full licence texts are reproduced in section 4 and are also shown in the app under Settings → About → Third-party licences. Nothing here is legal advice.',
    '',
    '**Türkçe.** BookSmith, Business Source License 1.1 ile dağıtılır (`LICENSE` dosyası). Kurulu programda aşağıdaki üçüncü taraf bileşenler bulunur; her biri kendi lisansını korur. Tam lisans metinleri 4. bölümdedir ve uygulamada Ayarlar → Hakkında → Üçüncü taraf lisansları altında da görünür. Hukuki tavsiye değildir.',
    '',
    `Inventory: ${counts.native} native, ${counts.asset} bundled assets, ${counts.npm} npm packages, ${counts.rust} Rust crates. Build-time-only code (build scripts, procedural macros, development tools) is not part of the installed program and is not listed. / Envanter: ${counts.native} yerel bileşen, ${counts.asset} gömülü varlık, ${counts.npm} npm paketi, ${counts.rust} Rust kutusu. Yalnız derleme sırasında çalışan kod (derleme betikleri, makrolar, geliştirme araçları) kurulu programa girmez ve listelenmez.`,
    '',
    '## 1. UnRAR (reading RAR / .cbr archives)',
    '',
    '- **What:** BookSmith compiles and links the UnRAR source code to read `.cbr` (RAR) comic archives. The code comes with the `unrar_sys` crate (`vendor/unrar/`, version 7.1); BookSmith does not modify, copy or vendor the UnRAR source.',
    '- **Use limit:** read / extract only. BookSmith does not create RAR archives, does not re-create the RAR compression algorithm and is not a RAR-compatible archiver.',
    '- **Copyright:** (c) Alexander L. Roshal. All rights to RAR and UnRAR belong to the author.',
    '- **Source:** <https://www.rarlab.com/rar_add.htm> ("UnRAR source").',
    '',
    "- **Ne:** BookSmith, `.cbr` (RAR) çizgiroman arşivlerini okumak için UnRAR kaynak kodunu derleyip uygulamaya bağlar. Kod `unrar_sys` crate'inin `vendor/unrar/` dizininde gelir (sürüm 7.1); BookSmith UnRAR kaynağını **değiştirmez, kopyalamaz ve depoya almaz**.",
    '- **Kullanım sınırı:** yalnız **okuma/çıkarma**. BookSmith RAR arşivi **oluşturmaz**, RAR sıkıştırma algoritmasını yeniden üretmez ve RAR uyumlu arşivleyici değildir.',
    '- **Telif:** (c) Alexander L. Roshal. RAR ve UnRAR hakları yalnızca yazara aittir.',
    '',
    'UnRAR license text (unmodified) / UnRAR lisans metni (değiştirilmeden):',
    '',
    `${fenceFor(unrarText)}`,
    unrarText,
    `${fenceFor(unrarText)}`,
    '',
    'The paragraph beginning with the words "UnRAR source code" (item 2) is included in full above; this file and the source comment in `crates/booksmith-adapters/src/cbr.rs` stand in for it as the licence document of the resulting package. / "UnRAR source code" sözleriyle başlayan 2. madde paragrafı yukarıda tam olarak yer alır; bu dosya (ve `crates/booksmith-adapters/src/cbr.rs` başlığı) onun yerine geçen lisans belgesidir.',
    '',
    '- UnRAR is not "MIT-only" or "BSL-only": the terms above apply to that component (ADR-051, ADR-023). / UnRAR içeren ikili "yalnız MIT" ya da "yalnız BSL" değildir; bu bileşen için yukarıdaki lisans geçerlidir.',
    '- No AGPL/GPL/LGPL code is copied or linked (see section 2 for font data files). / AGPL/GPL/LGPL kod kopyalanmadı ve bağlanmadı (yazı tipi veri dosyaları için 2. bölüme bakın).',
    '',
    '## 2. Notes on specific components',
    '',
    '- **Weak copyleft (MPL-2.0):** packages marked MPL-2.0 in the table remain under MPL-2.0 for their own files; BookSmith does not modify them. Their source is available from the project links in the table or from the crates.io package of the same name and version.',
    '- **Liberation Fonts 1.x (PDF.js substitute fonts):** ADR-053 keeps the four `LiberationSans-*.ttf` data files for now, with this notice. They are licensed GNU GPL v2 with the Liberation font exceptions (both texts in section 4) and are unmodified font data used only to render PDF text when a document does not embed its font; no GPL code is linked. The files are distributed unmodified and are available from the `pdfjs-dist` npm package (`standard_fonts/` directory) and the Mozilla pdf.js repository; the GPL-2.0 and Liberation font-exception source is available from the same places. This item remains part of the pre-release legal review (ADR-053).',
    '- **Dual-licensed packages** (for example `MIT OR Apache-2.0`) are used under either licence; both texts are reproduced.',
    "- **WebView2:** the installer embeds Microsoft's WebView2 bootstrapper, which is provided under Microsoft's own licence terms and is not covered by this file.",
    '- **Pixel art and icons** are drawn and assembled by the BookSmith project (see Settings → About).',
    '',
    '## 3. Components',
    '',
    '| Kind | Name | Version | Licence |',
    '|---|---|---|---|',
  );
  for (const c of all) {
    push(
      `| ${KIND_LABEL[c.kind]} | ${cell(c.name)} | ${cell(c.version)} | ${cell(c.license ?? 'unknown')} |`,
    );
  }
  push('', '## 4. Licence texts', '');
  texts.forEach((text, index) => {
    const names = users[index];
    const shown =
      names.length > 12
        ? `${names.slice(0, 12).join(', ')} and ${names.length - 12} more`
        : names.join(', ');
    const fence = fenceFor(text);
    push(
      `### Licence text ${index + 1} (${names.length})`,
      '',
      `Used by: ${shown}`,
      '',
      fence,
      text,
      fence,
      '',
    );
  });
  return `${lines.join('\n')}\n`;
}

/**
 * UnRAR text for the in-app view: the ASCII header decoration that would break in a proportional font is dropped;
 * the license clauses (the part starting with "The source code of UnRAR utility is freeware") stay verbatim.
 * The full file is docs/legal/THIRD-PARTY-NOTICES.md.
 */
export function unrarDisplayText(text) {
  const marker = 'The source code of UnRAR utility is freeware';
  const at = text.indexOf(marker);
  if (at < 0) throw new Error('UnRAR license text changed upstream: review docs/legal and ADR-051');
  const lineStart = text.lastIndexOf('\n', at) + 1;
  return text.slice(lineStart);
}

function buildJson(model) {
  const { all, texts, bsl, unrarText } = model;
  const unrarShown = unrarDisplayText(unrarText);
  return `${JSON.stringify(
    {
      schema: 1,
      bsl,
      unrar: unrarShown,
      components: all.map((c) => ({
        name: c.name,
        version: c.version,
        license: c.license ?? '',
        kind: c.kind,
        texts: c.textIndexes,
        ...(c.note === undefined ? {} : { note: c.note }),
      })),
      texts: texts.map((text) => (text === unrarText ? unrarShown : text)),
    },
    null,
    1,
  )}\n`;
}

function readOrNull(path) {
  // Robust against git line-ending conversion (autocrlf): comparison is done on LF.
  return existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;
}

function main(argv) {
  const check = argv.includes('--check');
  if (argv.includes('--help')) {
    console.log('usage: node scripts/legal/gen-notices.mjs [--check]');
    return 0;
  }
  let model;
  try {
    model = buildModel();
  } catch (error) {
    console.error(`gen-notices: ${error.message}`);
    return 2;
  }
  const md = renderMarkdown(model);
  const json = buildJson(model);
  for (const f of model.findings) {
    const mark =
      f.level === 'warn'
        ? 'warn '
        : f.level === 'red'
          ? '\u001b[31mRED  \u001b[0m'
          : '\u001b[31mERROR\u001b[0m';
    console.log(`${mark} ${f.text}`);
  }
  const counts = {};
  for (const c of model.all) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  console.log(
    `inventory: ${JSON.stringify(counts)}; ${model.texts.length} unique licence texts; md ${md.length} B, json ${json.length} B`,
  );
  let status = model.failed ? 1 : 0;
  if (check) {
    const stale = [];
    if (readOrNull(OUT_MD) !== md) stale.push(relative(ROOT, OUT_MD));
    if (readOrNull(OUT_JSON) !== json) stale.push(relative(ROOT, OUT_JSON));
    if (stale.length > 0) {
      console.error(`legal:check FAIL: stale (run pnpm legal:notices): ${stale.join(', ')}`);
      status = 1;
    } else if (status === 0) {
      console.log('legal:check OK: notices are up to date');
    }
    return status;
  }
  mkdirSync(dirname(OUT_JSON), { recursive: true });
  writeFileSync(OUT_MD, md);
  writeFileSync(OUT_JSON, json);
  console.log(`wrote ${relative(ROOT, OUT_MD)} and ${relative(ROOT, OUT_JSON)}`);
  return status;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
