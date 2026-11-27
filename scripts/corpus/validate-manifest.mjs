#!/usr/bin/env node
// Usage: node scripts/corpus/validate-manifest.mjs [--allow-missing] [--manifest <path>]...
// Default: test-corpus/manifests/*.json. Exit 0 clean, 1 violation. With no manifest at all, 0 records are valid.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest } from './lib/manifest.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let allowMissing = false;
const manifests = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--allow-missing') allowMissing = true;
  else if (args[i] === '--manifest' && i + 1 < args.length) manifests.push(path.resolve(args[++i]));
  else {
    console.error(`ERROR cli:-: unknown argument ${args[i]}`);
    process.exit(1);
  }
}

if (manifests.length === 0) {
  const dir = path.join(rootDir, 'test-corpus', 'manifests');
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).sort()) {
      if (f.endsWith('.json')) manifests.push(path.join(dir, f));
    }
  }
}

const { ok, errors } = await validateManifest(rootDir, manifests, { allowMissing });
for (const line of errors) console.error(line);
console.log(ok ? `OK ${manifests.length} manifest parçası doğrulandı` : `FAIL ${errors.length} ihlal`);
process.exit(ok ? 0 : 1);
