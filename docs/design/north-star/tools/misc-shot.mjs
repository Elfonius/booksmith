// Screenshot helper: node tools/misc-shot.mjs <name> "<query>" [W H dsf] [js]  (writes an error/network/console report)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const [name, query, W = '1440', H = '900', dsf = '1', act] = process.argv.slice(2);
const b = await launchHeadless();
const ctx = await b.newContext({ viewport: { width: +W, height: +H }, deviceScaleFactor: +dsf });
const p = await ctx.newPage(); const msgs = [], reqs = [];
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text()); });
p.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) reqs.push(r.url()); });
await p.goto(pathToFileURL(path.join(here, '..', 'index.html')).href + '?' + query);
await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(350);
if (act) { await p.evaluate(act); await p.waitForTimeout(400); }
await p.screenshot({ path: path.join(here, '..', 'screenshots', name + '.png') });
console.log(name, 'konsol:', msgs.length ? msgs : 0, 'dış istek:', reqs.length);
await b.close();
