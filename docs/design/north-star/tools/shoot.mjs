// Screenshot + error/network check (Playwright chromium-headless-shell). Usage: node tools/shoot.mjs <name> <url-query> <W> <H> <dsf> [action]
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const [name, query, W, H, dsf, action] = process.argv.slice(2);
const b = await launchHeadless();
const ctx = await b.newContext({ viewport: { width: +W, height: +H }, deviceScaleFactor: +dsf });
const p = await ctx.newPage(); const msgs = [], reqs = [];
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text()); });
p.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
p.on('request', (r) => { if (!r.url().startsWith('file:')) reqs.push(r.url()); });
await p.goto(pathToFileURL(path.join(here, '..', 'index.html')).href + '?' + query);
await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(250);
if (action) { await p.evaluate(action); await p.waitForTimeout(250); }
await p.screenshot({ path: path.join(here, '..', 'screenshots', name + '.png') });
console.log(name, 'konsol:', msgs.length ? msgs : 0, 'ağ(dış):', reqs.length);
await b.close();
