#!/usr/bin/env node
// selftest.mjs — self-tests of the three check tools. Pure Node.
// Runs each tool against the clean (ok) and deliberately violating (bad) fixtures under __fixtures__/,
// and verifies the expected exit codes and violation counts. Writes the result to tools/SELFTEST.txt.
// screenshots runs only on the clean fixture: the violating fixture contains external links, and the browser would go to them.
// Output: OK / FAIL for each check; exit 0 if all pass, 1 otherwise.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// All calls use paths relative to tools/; output paths do not depend on a user directory.
const cwd = here;
const FIX = '__fixtures__';
const OUT = '__out__';

// Expected violation counts (the bad fixture was verified by hand; each covers one rule)
const EXPECT = {
  tokensBad: { hex: 3, rgb: 2, named: 2, font: 2, motion: 2, px: 3, url: 2, media: 2, container: 1, z: 1, ext: 2 },
  i18nBadErrors: { 'missing-key': 4, lang: 1, keys: 3, empty: 2, param: 1, dup: 1, embedded: 6, load: 1 },
  i18nBadWarnings: { 'tr-word': 1, dynkey: 2, case: 1, intl: 1 },
};

const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); console.log(s); };
function check(name, ok, detail = '') {
  if (ok) log(`OK    ${name}`);
  else {
    failures++;
    log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function run(tool, args, timeout = 120000) {
  const r = spawnSync(process.execPath, [join(here, tool), ...args], { cwd, encoding: 'utf8', timeout });
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), err: r.stderr ?? '' };
}
// Finding line: file:line:column rule [(warning)] message
function findings(out) {
  const errs = {};
  const warns = {};
  for (const line of out.split('\n')) {
    const m = /^(\S+):(\d+):(\d+) (\S+)( \(uyarı\))? /.exec(line);
    if (!m) continue;
    const bucket = m[5] ? warns : errs;
    bucket[m[4]] = (bucket[m[4]] ?? 0) + 1;
  }
  return { errs, warns };
}
const sameCounts = (a, b) => {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return JSON.stringify(ka) === JSON.stringify(kb) && ka.every((k) => a[k] === b[k]);
};
const fmt = (o) => JSON.stringify(o);

// ---------- check-tokens ----------
{
  const ok = run('check-tokens.mjs', ['--root', `${FIX}/ok`]);
  check('tokens: temiz fixture exit 0', ok.code === 0, `exit=${ok.code}`);
  check('tokens: temiz fixture 0 ihlal', /Özet: \d+ dosya · 0 ihlal/.test(ok.out));

  const bad = run('check-tokens.mjs', ['--root', `${FIX}/bad`]);
  check('tokens: ihlalli fixture exit 1', bad.code === 1, `exit=${bad.code}`);
  const { errs } = findings(bad.out);
  check('tokens: ihlalli fixture beklenen kural sayıları', sameCounts(errs, EXPECT.tokensBad), `gelen ${fmt(errs)}`);
}

// ---------- check-i18n ----------
{
  const ok = run('check-i18n.mjs', ['--root', `${FIX}/ok`]);
  check('i18n: temiz fixture exit 0', ok.code === 0, `exit=${ok.code}`);
  const okF = findings(ok.out);
  check('i18n: temiz fixture ihlal ve uyarı yok', Object.keys(okF.errs).length === 0 && Object.keys(okF.warns).length === 0, fmt(okF));

  const bad = run('check-i18n.mjs', ['--root', `${FIX}/bad`]);
  check('i18n: ihlalli fixture exit 1', bad.code === 1, `exit=${bad.code}`);
  const f = findings(bad.out);
  check('i18n: ihlalli fixture beklenen ihlal sayıları', sameCounts(f.errs, EXPECT.i18nBadErrors), `gelen ${fmt(f.errs)}`);
  check('i18n: ihlalli fixture beklenen uyarı sayıları', sameCounts(f.warns, EXPECT.i18nBadWarnings), `gelen ${fmt(f.warns)}`);
}

// ---------- screenshots (clean fixture only) ----------
{
  const outDir = join(here, OUT);
  rmSync(outDir, { recursive: true, force: true });
  const shot = run('screenshots.mjs', ['--root', `${FIX}/ok`, '--out', OUT, '--views', 'library', '--themes', 'smithy-day', '--langs', 'tr', '--scale', '1,1.25'], 180000);
  if (shot.code === 2 && /Headless Chromium bulunamad|chrome-headless-shell/.test(shot.out)) {
    check('screenshots: tarayıcı/Playwright ortamı', false, shot.out.trim().split('\n').pop());
  } else {
    check('screenshots: temiz fixture exit 0 (dış istek ve konsol hatası yok)', shot.code === 0, `exit=${shot.code}`);
    const p100 = join(outDir, 'library-smithy-day-tr-100.png');
    const p125 = join(outDir, 'library-smithy-day-tr-125.png');
    const sig = (p) => existsSync(p) && readFileSync(p).subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    check('screenshots: %100 ve %125 PNG üretildi', sig(p100) && sig(p125) && statSync(p100).size > 0 && statSync(p125).size > 0);
    const reportPath = join(outDir, 'matrix-report.json');
    if (existsSync(reportPath)) {
      const rep = JSON.parse(readFileSync(reportPath, 'utf8'));
      check('screenshots: rapor 2 sayfa, dış istek 0, konsol hatası 0', rep.totals.pages === 2 && rep.totals.externalRequests === 0 && rep.totals.consoleErrors === 0, fmt(rep.totals));
    } else {
      check('screenshots: matrix-report.json üretildi', false);
    }
  }
  rmSync(outDir, { recursive: true, force: true });
}

// ---------- no root, --help ----------
for (const tool of ['check-tokens.mjs', 'check-i18n.mjs', 'screenshots.mjs']) {
  const missing = run(tool, ['--root', `${FIX}/yok-boyle-bir-dizin`]);
  check(`${tool}: kök yoksa exit 2 ve net mesaj`, missing.code === 2 && /kök bulunamadı|index\.html bulunamadı/.test(missing.out), `exit=${missing.code}`);
  const help = run(tool, ['--help']);
  check(`${tool}: --help exit 0 ve kullanım`, help.code === 0 && /Kullanım/.test(help.out), `exit=${help.code}`);
}

// ---------- summary ----------
log('');
log(failures ? `SONUÇ: ${failures} başarısız denetim — exit 1` : 'SONUÇ: tüm denetimler geçti — exit 0');
const stamp = `selftest — ${new Date().toISOString().slice(0, 10)} (node ${process.version})`;
writeFileSync(join(here, 'SELFTEST.txt'), [stamp, ...lines].join('\n') + '\n', 'utf8');
process.exit(failures ? 1 : 0);
