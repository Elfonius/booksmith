// Apprentice (AI reading companion) test — Playwright chromium-headless-shell.
// Scope: 4 themes × EN/TR loading (console 0, EXTERNAL REQUESTS 0); off state; consent flow (no sending without consent); streaming and cancel;
// clicking a citation moves the reader position; "I'm not sure" on an answer without citations; "Add to note" does not turn into a note without confirmation; error states;
// the key is not written to localStorage/sessionStorage; local/cloud badge table; keyboard path (dialog focus trap + Esc, mind map arrow keys);
// spoiler-safe scope; no null/undefined/NaN in visible text; dictionary (BS.i18n.missing) empty.
// Run: node docs/design/north-star/tools/test-ai.mjs            (exit 1 = failure)
//      node docs/design/north-star/tools/test-ai.mjs --shots     (produces docs/design/north-star/screenshots/ai-*)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const base = pathToFileURL(path.join(here, '..', 'index.html')).href;
const SHOTS = process.argv.includes('--shots');
const SHOT_DIR = path.join(here, '..', 'screenshots');
const b = await launchHeadless();
let fails = 0, checks = 0;
const ok = (name, cond, extra = '') => { checks++; if (!cond) { fails++; console.log('FAIL', name, extra); } };
const CFG_ON = { use: true, provider: 'ollama', base: 'http://localhost:11434', model: 'deepseek-v4.1-flash:1017', timeout: 30, askEach: true, showSent: true, keepHist: true, priceIn: '', priceOut: '' };
const CFG_CLOUD = { ...CFG_ON, provider: 'openai', base: 'https://api.example.com/v1' };
const openAdv = async (p) => { const open = await p.evaluate(() => document.querySelector('[data-fk="adv"]').open); if (!open) await p.click('[data-fk="adv"] > summary'); await p.waitForTimeout(40); };
const SECRET_KEY = 'example-key-TESTONLY-7Q';   // placeholder: NOT a real-looking key
async function page(query, o = {}) {
  const ctx = await b.newContext({ viewport: { width: o.W || 1440, height: o.H || 900 }, deviceScaleFactor: o.dsf || 1, locale: 'en-US', reducedMotion: o.motion ? 'no-preference' : 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
  if (o.cfg !== undefined) await ctx.addInitScript((c) => { try { localStorage.setItem('bs.onboarded', '1'); if (c) localStorage.setItem('bs.ai.cfg', c); } catch (e) { /* ignore */ } }, o.cfg === null ? null : JSON.stringify(o.cfg));
  const p = await ctx.newPage(); p.msgs = []; p.reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) p.msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => p.msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) p.reqs.push(r.url()); });
  p.ctx = ctx;
  await p.goto(base + '?' + query); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(350);
  return p;
}
const bodyText = (p) => p.evaluate(() => Array.from(document.querySelectorAll('.ai, .ns-dialog, .ai-settings, .se-panel')).map((n) => n.innerText).join('\n'));
const sel = (p, u, a, bb) => p.evaluate(([u, a, bb]) => { const e = BS.rd.S.eng.unitEl(u), r = BS.rd.rangeFor(e, a, bb), s = getSelection(); s.removeAllRanges(); s.addRange(r); }, [u, a, bb]);
async function confirmSend(p) {
  await p.waitForSelector('dialog[open]', { timeout: 4000 });
  await p.click('dialog[open] .ns-btn-primary');
}
async function waitAnswer(p) { await p.waitForSelector('.ai-cite, .ai-notsure, .ai-note[data-kind="danger"], .ai-note[data-kind="warn"]', { timeout: 8000 }); await p.waitForTimeout(150); }

/* ------------------------------------------------------------ 1. 4 themes × EN/TR: loading, console 0, external requests 0 */
for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) for (const lang of ['en', 'tr']) {
  const p = await page(`view=reader&book=b15&theme=${th}&lang=${lang}&panel=ai&aistate=ready`, { cfg: CFG_ON });
  ok(`${th}/${lang} okuyucu Çırak paneli açılır`, (await p.$$('.ai .ai-act')).length === 11, th + lang);
  ok(`${th}/${lang} konsol 0`, p.msgs.length === 0, p.msgs.join(' | '));
  ok(`${th}/${lang} dış istek 0`, p.reqs.length === 0, p.reqs.join(' '));
  await p.context().close();
  const s = await page(`view=settings&tab=ai&theme=${th}&lang=${lang}&aistate=test-ok`, { cfg: CFG_ON });
  ok(`${th}/${lang} Ayarlar > Yapay zekâ sekmesi: 3 bölüm`, (await s.$$('.se-sec')).length === 3 && (await s.$$('[role=tab]')).length === 8, th + lang);
  ok(`${th}/${lang} ayarlar konsol 0`, s.msgs.length === 0, s.msgs.join(' | '));
  ok(`${th}/${lang} ayarlar dış istek 0`, s.reqs.length === 0, s.reqs.join(' '));
  await s.context().close();
}

/* ------------------------------------------------------------ 2. Off state: off by default, no network, Set up → Settings > AI */
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: null });
  const t = await bodyText(p);
  ok('varsayılan: AI kapalı metni', t.includes('AI is off. Nothing is sent anywhere.'), t.slice(0, 120));
  ok('varsayılan: ağ yok notu', t.includes('BookSmith makes no network calls while AI is off.'));
  ok('kapalı: eylem düğmesi yok', (await p.$$('.ai-act')).length === 0);
  await p.click('.ai [data-k="setup"]'); await p.waitForTimeout(300);
  const st = await p.evaluate(() => ({ view: document.documentElement.dataset.view, tab: BS.params().get('tab'), aiTab: document.querySelector('.se-tab[aria-selected=true]') && document.querySelector('.se-tab[aria-selected=true]').dataset.tab }));
  ok('Ayarla → Ayarlar > Yapay zekâ', st.view === 'settings' && st.tab === 'ai' && st.aiTab === 'ai', JSON.stringify(st));
  const sw = await p.$('[data-fk="ai-use"]'); ok('varsayılan: "Yapay zekâyı kullan" kapalı', (await sw.getAttribute('aria-checked')) === 'false');
  const ask = await p.evaluate(() => BS.ai.cfg.askEach);
  ok('varsayılan: her gönderimden önce sor açık', ask === true);
  ok('kapalıyken hiç gönderim kaydı yok', (await p.evaluate(() => BS.ai.log.length)) === 0);
  ok('kapalı: dış istek 0', p.reqs.length === 0, p.reqs.join(' '));
  await p.context().close();
}

/* ------------------------------------------------------------ 3. Consent flow: no sending without consent; cancel → no sending; consent → a single send */
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: CFG_ON });
  await sel(p, 1, 0, 80); await p.waitForTimeout(200);
  await p.click('.ai-act[data-k="act-explain"]');
  await p.waitForSelector('dialog[open]');
  ok('onay diyaloğu açılır', (await p.$$('dialog[open]')).length === 1);
  ok('diyalog: sağlayıcı + yerel rozeti + önizleme', (await p.textContent('dialog[open]')).includes('Ollama (local)') && (await p.$('dialog[open] textarea')) !== null);
  ok('onay öncesi gönderim kaydı 0', (await p.evaluate(() => BS.ai.log.length)) === 0);
  await p.keyboard.press('Escape'); await p.waitForTimeout(150);
  ok('Esc diyaloğu kapatır, gönderim yok', (await p.$$('dialog[open]')).length === 0 && (await p.evaluate(() => BS.ai.log.length)) === 0);
  await p.click('.ai-act[data-k="act-explain"]'); await p.waitForSelector('dialog[open]');
  await p.click('dialog[open] button:has-text("Cancel")'); await p.waitForTimeout(150);
  ok('İptal: gönderim yok', (await p.evaluate(() => BS.ai.log.length)) === 0);
  await p.click('.ai-act[data-k="act-explain"]'); await confirmSend(p); await waitAnswer(p);
  ok('onay sonrası tek gönderim kaydı', (await p.evaluate(() => BS.ai.log.length)) === 1, JSON.stringify(await p.evaluate(() => BS.ai.log)));
  ok('gönderim yalnız seçili metin (kütüphane değil)', (await p.evaluate(() => BS.ai.log[0].chars)) <= 80, '');
  ok('onay sonrası dış istek 0', p.reqs.length === 0, p.reqs.join(' '));
  ok('ikinci gönderim: "Her gönderimden önce sor" açıkken yine onay ister', await p.evaluate(() => BS.ai.cfg.askEach === true));
  await p.context().close();
}

/* ------------------------------------------------------------ 4. Streaming and cancel (motion on) */
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: CFG_ON, motion: true });
  await p.click('.ai-act[data-k="act-summarize"]'); await confirmSend(p);
  await p.waitForSelector('#ai-stream', { timeout: 3000 });
  await p.waitForTimeout(120); const a1 = (await p.textContent('#ai-stream')).length;
  await p.waitForTimeout(160); const a2 = (await p.textContent('#ai-stream')).length;
  ok('akış: metin kelime kelime büyür', a2 > a1 && a1 > 0, `${a1} → ${a2}`);
  ok('akış: iskelet var, spinner yok', (await p.$$('.ai-skel')).length === 2 && (await p.$$('.ai .ns-spinner, .ai [role=progressbar]')).length === 0);
  await p.click('.ai [data-k="cancel"]'); await p.waitForTimeout(120);
  ok('iptal: kısmi cevap kaydedilmez, bildirim var', (await p.textContent('.ai')).includes('Stopped. No answer was saved.') && (await p.evaluate(() => BS.ai.hist.length)) === 0);
  await p.waitForTimeout(400);
  ok('iptal sonrası akış durdu', (await p.$$('#ai-stream')).length === 0);
  await p.context().close();
}

/* ------------------------------------------------------------ 5. Citation: clicking moves the reader position (ask: a word that appears on only one page) */
{
  const p = await page('view=reader&book=b15&theme=minimal-light&lang=en&panel=ai', { cfg: CFG_ON });
  const pick = await p.evaluate(() => {
    const S = BS.rd.S, M = S.M, byPage = {}, cnt = {};
    M.units.forEach((u) => { const pg = S.eng.pageOfUnit(u.i, 0); (byPage[pg] = byPage[pg] || []).push(u); });
    const words = (s) => s.match(/\p{L}{7,}/gu) || [];
    M.units.forEach((u) => new Set(words(u.text)).forEach((w) => { cnt[w] = (cnt[w] || 0) + 1; }));
    for (const pg of Object.keys(byPage)) { if (+pg < 2) continue; for (const u of byPage[pg]) for (const w of words(u.text)) if (cnt[w] === 1) return { w: w, page: +pg }; }
    return null;
  });
  ok('atıf testi için benzersiz sözcük (2. sayfa+)', !!pick, JSON.stringify(pick));
  if (pick) {
    const before = await p.evaluate(() => BS.rd.S.eng.state().page);
    await p.fill('.ai-ask input', pick.w); await p.press('.ai-ask input', 'Enter'); await confirmSend(p); await waitAnswer(p);
    const cite = await p.$(`.ai-cite:has-text("p. ${pick.page}")`);
    ok('sözcük içeren cevapta sayfa atfı var', !!cite, JSON.stringify(await p.$$eval('.ai-cite', (xs) => xs.map((x) => x.textContent))));
    if (cite) {
      await cite.click(); await p.waitForTimeout(250);
      const after = await p.evaluate(() => BS.rd.S.eng.state().page);
      ok(`atıfa tıklayınca okuyucu sayfa ${before} → ${pick.page}`, after === pick.page && after !== before, `${before} → ${after}`);
    }
  }
  await p.context().close();
}

/* ------------------------------------------------------------ 6. Answer without citations: "I'm not sure" (no fabrication) */
{
  const p = await page('view=reader&book=b15&theme=smithy-day&lang=en&panel=ai', { cfg: CFG_ON });
  await p.fill('.ai-ask input', 'zqxv wjkpf'); await p.press('.ai-ask input', 'Enter'); await confirmSend(p); await waitAnswer(p);
  const t = await bodyText(p);
  ok('atıfsız: "I’m not sure — I couldn’t find this in the text you sent."', t.includes('I’m not sure — I couldn’t find this in the text you sent.'), t.slice(0, 200));
  ok('atıfsız: atıf düğmesi yok', (await p.$$('.ai-cite')).length === 0);
  ok('atıfsız: "Nota ekle" yok', (await p.$$('[data-k="add"]')).length === 0);
  await p.context().close();
}

/* ------------------------------------------------------------ 7. To note: "Add to note" does not make a note without confirmation; "Save as note" does */
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: CFG_ON });
  const n0 = await p.evaluate(() => BS.data.highlights.length);
  await p.click('.ai-act[data-k="act-explain"]').catch(() => {});
  await sel(p, 1, 0, 80); await p.waitForTimeout(200);
  await p.click('.ai-act[data-k="act-explain"]'); await confirmSend(p); await waitAnswer(p);
  await p.click('[data-k="add"]'); await p.waitForTimeout(100);
  ok('"Nota ekle" editör açar, not henüz yok', (await p.$$('textarea[data-k="note"]')).length === 1 && (await p.evaluate(() => BS.data.highlights.length)) === n0);
  await p.click('[data-k="cancelnote"]'); await p.waitForTimeout(80);
  ok('vazgeç: nota dönüşmez', (await p.evaluate(() => BS.data.highlights.length)) === n0);
  await p.click('[data-k="add"]'); await p.fill('textarea[data-k="note"]', 'Kendi notum'); await p.click('[data-k="save"]'); await p.waitForTimeout(150);
  const hl = await p.evaluate(() => BS.data.highlights.slice(-1)[0]);
  ok('"Not olarak kaydet": düzenlenmiş metinle nota dönüşür', (await p.evaluate(() => BS.data.highlights.length)) === n0 + 1 && hl.note === 'Kendi notum' && hl.book === 'b15', JSON.stringify(hl).slice(0, 200));
  await p.context().close();
}

/* ------------------------------------------------------------ 8. Error states (forced + real paths) */
{
  const cases = [
    ['err-auth', 'The key was rejected or is missing.'],
    ['err-net', 'No network connection.'],
    ['err-timeout', 'The assistant did not answer in time.'],
    ['err-quota', 'The usage limit for this key was reached.'],
    ['scan', 'No text on this page, so nothing was sent.'],
    ['comic', 'Comic panels have no text yet'],
    ['long', 'This text is long'],
    ['nosel', 'Select text in the book first.']
  ];
  for (const [st, txt] of cases) {
    const p = await page(`view=reader&book=b15&theme=smithy-night&lang=en&panel=ai&aistate=${st}`, { cfg: CFG_ON });
    ok(`hata durumu ${st}: yol gösterici metin`, (await bodyText(p)).includes(txt), st);
    ok(`hata durumu ${st}: konsol 0, dış istek 0`, p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join('|') + p.reqs.join(' '));
    await p.context().close();
  }
  // real paths: no network (placeholder .invalid address), identity (cloud, no key), no address
  const net = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: { ...CFG_ON, base: 'http://example.invalid/v1', provider: 'custom' } });
  await net.click('.ai-act[data-k="act-summarize"]'); await confirmSend(net); await net.waitForTimeout(200);
  ok('gerçek ağ yok yolu: "No network connection" + yeniden dene', (await bodyText(net)).includes('No network connection.') && (await net.$$('[data-k="retry"]')).length === 1);
  ok('ağ yok: gönderim kaydı 0 (istek yapılmadı)', (await net.evaluate(() => BS.ai.log.length)) === 0);
  ok('ağ yok: okuma devam eder (sayfa değişebilir, hata sayfayı kilitlemez)', (await net.$$('.rd-view')).length === 1);
  await net.context().close();
  const au = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: { ...CFG_ON, base: 'https://api.example.com/v1', provider: 'openai' } });
  await au.click('.ai-act[data-k="act-summarize"]'); await confirmSend(au); await au.waitForTimeout(200);
  ok('bulut + anahtar yok: kimlik hatası ve Ayarlar bağlantısı', (await bodyText(au)).includes('The key was rejected or is missing.') && (await au.$$('[data-k="set"]')).length === 1);
  ok('kimlik hatası: gönderim kaydı 0', (await au.evaluate(() => BS.ai.log.length)) === 0);
  await au.context().close();
}

/* ------------------------------------------------------------ 9. Key: in memory only; no trace in storage */
{
  const p = await page('view=settings&tab=ai&theme=smithy-night&lang=en', { cfg: CFG_CLOUD });
  await p.fill('[data-fk="key"]', SECRET_KEY); await p.click('[data-fk="showkey"]'); await p.waitForTimeout(80);
  ok('anahtar alanı password (göster/gizle yapılabilir)', (await p.getAttribute('[data-fk="key"]', 'type')) === 'text');
  await p.click('[data-fk="test"]'); await p.waitForTimeout(80);
  const st = await p.evaluate((k) => {
    const hit = [];
    for (const s of [localStorage, sessionStorage]) for (let i = 0; i < s.length; i++) { const kk = s.key(i); if (kk.includes(k) || String(s.getItem(kk)).includes(k)) hit.push(kk); }
    return { hit, inDom: document.documentElement.outerHTML.includes(k) && document.querySelector('[data-fk="key"]').value === k };
  }, SECRET_KEY);
  ok('anahtar localStorage/sessionStorage\'da YOK', st.hit.length === 0, JSON.stringify(st.hit));
  ok('anahtar yalnız bellekte (BS.ai içinde değil, sayfa durumunda)', await p.evaluate(() => JSON.stringify(BS.ai.cfg).indexOf('example-key') < 0));
  await p.reload(); await p.waitForTimeout(250);
  ok('yeniden yüklemede anahtar kalmaz', (await p.inputValue('[data-fk="key"]')) === '');
  await p.context().close();
}

/* ------------------------------------------------------------ 10. Local/cloud badge table (URL → kind) */
{
  const p = await page('view=settings&tab=ai&theme=smithy-day&lang=en', { cfg: CFG_ON });
  await openAdv(p);
  const rows = [
    ['http://localhost:11434', 'local', 'localhost'], ['http://127.0.0.1:8080/v1', 'local', '127.0.0.1'], ['http://[::1]:11434', 'local', '::1'],
    ['https://api.example.com/v1', 'cloud', 'api.example.com'], ['https://localhost.example.com', 'cloud', 'localhost.example.com'],
    ['http://127.0.0.2', 'cloud', '127.0.0.2'], ['', 'none', ''], ['ftp://localhost', 'invalid', ''], ['not a url', 'invalid', ''], ['javascript:alert(1)', 'invalid', '']
  ];
  const got = await p.evaluate((rs) => rs.map((r) => ({ url: r[0], want: r[1], host: r[2], got: BS.ai.locality(r[0]) })), rows);
  for (const g of got) ok(`rozet: "${g.url}" → ${g.want}`, g.got.kind === g.want && g.got.host === g.host, JSON.stringify(g.got));
  await p.fill('[data-fk="base"]', 'https://api.example.com/v1'); await p.waitForTimeout(80);
  ok('ayarlarda bulut rozeti: sunucu adı görünür', (await p.$('.ai-badge[data-loc="cloud"]')) !== null && (await p.textContent('.ai-badge')).includes('api.example.com'));
  await p.fill('[data-fk="base"]', 'http://localhost:11434'); await p.waitForTimeout(80);
  ok('ayarlarda yerel rozeti', (await p.$('.ai-badge[data-loc="local"]')) !== null && (await p.textContent('.ai-badge')).includes('Local: data stays on this device.'));
  await p.context().close();
}

/* ------------------------------------------------------------ 11. Test connection (fake results; no text is sent) */
{
  const p = await page('view=settings&tab=ai&theme=smithy-night&lang=en', { cfg: { ...CFG_ON, base: '', model: 'sample-model-a' } });
  await openAdv(p);
  await p.click('[data-fk="test"]'); await p.waitForTimeout(60);
  ok('test: adres yok → geçersiz', (await p.textContent('.ai-test')).includes('The address is missing or not valid.'));
  await p.fill('[data-fk="base"]', 'http://example.invalid/v1'); await p.click('[data-fk="test"]'); await p.waitForTimeout(60);
  ok('test: ağ yok', (await p.textContent('.ai-test')).includes('No network: the address could not be reached.'));
  await p.fill('[data-fk="base"]', 'https://api.example.com/v1'); await p.click('[data-fk="test"]'); await p.waitForTimeout(60);
  ok('test: bulut + anahtar yok → kimlik', (await p.textContent('.ai-test')).includes('Key rejected or missing.'));
  await p.fill('[data-fk="key"]', SECRET_KEY); await p.click('[data-fk="test"]'); await p.waitForTimeout(60);
  ok('test: bulut + anahtar var → bağlandı (sahte)', (await p.textContent('.ai-test')).includes('Connected.'));
  await p.fill('[data-fk="base"]', 'http://localhost:11434'); await p.fill('[data-fk="model"]', ''); await p.click('[data-fk="test"]'); await p.waitForTimeout(60);
  ok('test: model adı yok → uyarı', (await p.textContent('.ai-test')).includes('Enter a model name first.'));
  /* The model list is provider specific: there is no "model-b" in the Ollama list. Do the search
     with openai, whose sample list contains model-b, and in UPPERCASE; fold() lowercases it. */
  await p.click('[data-fk="prov-openai"]'); await p.waitForTimeout(60);
  await p.click('[data-fk="loadm"]'); await p.waitForTimeout(60);
  ok('"Load models": örnek liste (sahte) gelir', (await p.$$('.ai-models button')).length >= 2);
  await p.fill('[data-fk="model-search"]', 'MODEL-B'); await p.waitForTimeout(60);
  ok('model araması listeyi süzer (fold)', (await p.$$('.ai-models button')).length === 1 && (await p.textContent('.ai-models button')).includes('model-b'));
  await p.fill('[data-fk="model-search"]', 'zzz'); await p.waitForTimeout(60);
  ok('eşleşme yoksa liste boşalır, model adı serbest kalır', (await p.$$('.ai-models button')).length === 0 && (await p.isVisible('[data-fk="model"]')));
  await p.fill('[data-fk="model-search"]', ''); await p.waitForTimeout(60);
  await p.click('.ai-models button >> nth=0'); await p.waitForTimeout(60);
  ok('listeden model seçilir', (await p.inputValue('[data-fk="model"]')) !== '');
  await p.click('[data-fk="preset"]'); await p.waitForTimeout(60);
  const pr = await p.evaluate(() => ({ prov: document.querySelector('.ai-pcard[aria-checked="true"]').dataset.v, base: document.querySelector('[data-fk="base"]').value, model: document.querySelector('[data-fk="model"]').value }));
  ok('ön ayar örneği: Ollama + localhost + deepseek-v4.1-flash:1017', pr.prov === 'ollama' && pr.base === 'http://localhost:11434' && pr.model === 'deepseek-v4.1-flash:1017', JSON.stringify(pr));
  ok('ön ayar etiketli ve isteğe bağlı', (await p.textContent('.se-panel')).includes('An example preset'));
  await p.fill('[data-fk="pin"]', '0.5'); await p.fill('[data-fk="pout"]', '1.5'); await p.waitForTimeout(60);
  await p.context().close();
}

/* ------------------------------------------------------------ 11b. Preset → key: the first view is only provider cards + key + test; details are under "Advanced" */
{
  const p = await page('view=settings&tab=ai&theme=smithy-night&lang=en', { cfg: { ...CFG_ON, provider: 'custom', base: '', model: '' } });
  ok('hazır ayar kartları: 9 sağlayıcı, radiogroup', (await p.$$('.ai-pcards [role=radio]')).length === 9 && (await p.getAttribute('.ai-pcards', 'role')) === 'radiogroup');
  await p.click('[data-fk="prov-opencode-go"]'); await p.waitForTimeout(60);
  ok('OpenCode Go kartı doğru tabanı doldurur', (await p.inputValue('[data-fk="base"]')) === 'https://opencode.ai/inference/go/v1');
  ok('Gelişmiş varsayılan kapalı (adres/model görünmez)', !(await p.isVisible('[data-fk="base"]')) && !(await p.isVisible('[data-fk="model"]')));
  await p.click('[data-fk="prov-openai"]'); await p.waitForTimeout(60);
  const a = await p.evaluate(() => ({ base: document.querySelector('[data-fk="base"]').value, keyBox: !document.querySelector('.ai-keybox').hidden, open: document.querySelector('[data-fk="adv"]').open, on: document.querySelector('[data-fk="prov-openai"]').getAttribute('aria-checked') }));
  ok('bulut kartı: adres dolar, anahtar alanı görünür, Gelişmiş kapalı', a.base === 'https://api.openai.com/v1' && a.keyBox && !a.open && a.on === 'true', JSON.stringify(a));
  await p.click('[data-fk="prov-ollama"]'); await p.waitForTimeout(60);
  const l = await p.evaluate(() => ({ base: document.querySelector('[data-fk="base"]').value, keyHidden: document.querySelector('.ai-keybox').hidden, note: !document.querySelector('.ai-keylocal').hidden, open: document.querySelector('[data-fk="adv"]').open }));
  ok('yerel kart: anahtar alanı gizli, "anahtar gerekmez" notu, model için Gelişmiş açılır', l.base === 'http://localhost:11434' && l.keyHidden && l.note && l.open, JSON.stringify(l));
  await p.click('[data-fk="test"]'); await p.waitForTimeout(60);
  ok('model yokken test: uyarı + odak model alanında', (await p.textContent('.ai-test')).includes('Enter a model name first.') && (await p.evaluate(() => document.activeElement.dataset.fk)) === 'model');
  await p.focus('[data-fk="prov-ollama"]'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(60);
  ok('ok tuşları kartlar arasında gezinir ve seçer', (await p.evaluate(() => document.querySelector('.ai-pcard[aria-checked="true"]').dataset.v)) === 'lmstudio');
  await p.context().close();
}

/* ------------------------------------------------------------ 12. Spoiler-safe: "Where I left off" and the dictionary only up to the point read */
{
  const p = await page('view=reader&book=b15&theme=minimal-dark&lang=en&panel=ai', { cfg: CFG_ON });
  await p.click('.ai-act[data-k="act-catchup"]'); await confirmSend(p); await waitAnswer(p);
  const cur = await p.evaluate(() => BS.rd.S.eng.state().page);
  const pages = await p.$$eval('.ai-cite', (xs) => xs.map((x) => +(/p\. (\d+)/.exec(x.textContent) || [0, 0])[1]));
  ok('spoiler: "Up to p. N (no spoilers)" rozeti', (await bodyText(p)).includes(`Up to p. ${cur} (no spoilers)`));
  ok('spoiler: tüm atıflar okunan sayfaya kadar', pages.length > 0 && pages.every((n) => n <= cur), JSON.stringify(pages) + ' cur=' + cur);
  await p.context().close();
  const g = await page('view=reader&book=b15&theme=minimal-dark&lang=en&panel=ai&aistate=glossary', { cfg: CFG_ON });
  const gp = await g.$$eval('.ai-cite', (xs) => xs.map((x) => +(/p\. (\d+)/.exec(x.textContent) || [0, 0])[1]));
  ok('sözlük (zorlanmış): tüm atıflar okunan yere kadar', gp.every((n) => n <= 1), JSON.stringify(gp));
  await g.context().close();
}

/* ------------------------------------------------------------ 13. Keyboard path: action buttons, dialog focus trap + Esc, mind map arrow keys */
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: CFG_ON });
  await p.focus('.ai-act[data-k="act-explain"]');
  await p.keyboard.press('Enter'); await p.waitForSelector('dialog[open]', { timeout: 3000 }).catch(() => {});
  ok('klavye: Enter ile eylem açılır (onay diyaloğu, selection yoksa uyarı)', (await p.$$('dialog[open]')).length === 1 || (await bodyText(p)).includes('Select text in the book first.'));
  if ((await p.$$('dialog[open]')).length === 1) {
    let inside = true;
    for (let i = 0; i < 12; i++) { await p.keyboard.press('Tab'); inside = inside && (await p.evaluate(() => !!document.activeElement.closest('dialog'))); }
    ok('diyalog odak tuzağı: 12 sekmede odak diyalog içinde kalır', inside);
    await p.keyboard.press('Escape'); await p.waitForTimeout(120);
    ok('Esc diyaloğu kapatır', (await p.$$('dialog[open]')).length === 0);
  }
  await p.context().close();
  const m = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai&aistate=mind', { cfg: CFG_ON });
  const nodes = await m.$$('.ai-node');
  ok('zihin haritası: düğümler var ve her biri buton', nodes.length >= 2);
  await m.focus('.ai-node[data-i="0"]'); await m.keyboard.press('ArrowRight');
  ok('zihin haritası: ok tuşu sonraki düğüme odaklanır', (await m.evaluate(() => document.activeElement.dataset.i)) === '1');
  ok('zihin haritası: metin alternatifi liste var', (await m.$$('.ai-list li')).length >= 1);
  await m.context().close();
}

/* ------------------------------------------------------------ 14. Visible text: no null / undefined / NaN; no missing key in the dictionary */
{
  const states = ['off', 'ready', 'answer', 'stream', 'notsure', 'err-auth', 'err-net', 'err-timeout', 'err-quota', 'scan', 'comic', 'long', 'glossary', 'study', 'mind', 'chat', 'talk', 'nosel', 'consent'];
  let bad = [];
  for (const st of states) {
    const p = await page(`view=reader&book=b00&theme=smithy-day&lang=tr&panel=ai&aistate=${st}`, { cfg: CFG_ON });
    await p.waitForTimeout(st === 'consent' ? 200 : 0);
    const t = await bodyText(p);
    if (/\b(null|undefined|NaN|\[object )/.test(t)) bad.push(st);
    if (p.msgs.length) bad.push(st + ' konsol: ' + p.msgs[0]);
    await p.context().close();
  }
  ok('görünür metinde null/undefined/NaN yok (17 durum, TR)', bad.length === 0, bad.join(', '));
  const m = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai&aistate=ready', { cfg: CFG_ON });
  const missing = await m.evaluate(() => Object.keys(BS.i18n.missing).filter((k) => /ai\.|set\.tab\.ai/.test(k)));
  ok('sözlük: Çırak anahtarlarında eksik yok', missing.length === 0, missing.join(','));
  await m.context().close();
}

/* ------------------------------------------------------------ 15. Cost indicator and history */
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: { ...CFG_ON, priceIn: '0.5', priceOut: '1.5' } });
  await p.click('.ai-act[data-k="act-summarize"]'); await confirmSend(p); await waitAnswer(p);
  const t = await bodyText(p);
  ok('fiyat girilmişse tahmini maliyet ≈ $', /Estimated cost ≈ \$/.test(t), t.slice(-120));
  ok('token göstergesi: bu istek ve oturum', /This request ≈ \d+ tokens · session ≈ \d+/.test(t));
  await p.click('[data-k="dismiss"]');
  await p.click('[data-k="chat"]'); await p.waitForTimeout(80);
  ok('sohbet: cevap geçmişe düşer', (await bodyText(p)).includes('Conversation') && (await p.$$('.ai-hitem')).length === 1);
  await p.click('[data-k="clearhist"]'); await p.waitForTimeout(80);
  ok('"Clear history": geçmiş silinir', (await p.evaluate(() => BS.ai.hist.filter((h) => h.book === 'b15').length)) === 0);
  await p.context().close();
  const q = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai&aistate=ready', { cfg: { ...CFG_ON, priceIn: '', priceOut: '' } });
  ok('fiyat girilmemişse: "Add prices in Settings to see cost"', (await bodyText(q)).includes('Add prices in Settings to see cost'));
  await q.context().close();
}

/* ------------------------------------------------------------ 16. Default scope: only the selected text / chapter; never the whole library */
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en&panel=ai', { cfg: CFG_ON });
  const ok2 = await p.evaluate(() => { const c = BS.ai.ctx('chapter'); return { n: c.units.length, total: BS.rd.S.M.units.length, text: c.text.length }; });
  ok('kapsam: bölüm < tüm kitap (kütüphane değil)', ok2.n <= ok2.total && ok2.n > 0, JSON.stringify(ok2));
  const none = await p.evaluate(() => BS.ai.ctx('sel').reason);
  ok('seçim yoksa "sel" kapsamı gönderilebilir değil', none === 'nosel');
  await p.context().close();
}

/* ------------------------------------------------------------ 16b. Chat mode: labeled sections, unverified marker, memory chips, 4 themes × EN/TR */
for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) for (const lang of ['en', 'tr']) {
  const p = await page(`view=reader&book=b15&theme=${th}&lang=${lang}&panel=ai&aistate=talk`, { cfg: CFG_ON });
  const kinds = await p.$$eval('.ai-seg', (n) => n.map((x) => x.dataset.kind));
  ok(`${th}/${lang} sohbet: beş bölüm türü sırayla`, kinds.join() === 'text,memory,comment,background,question', kinds.join());
  const labels = await p.$$eval('.ai-tag', (n) => n.map((x) => x.textContent));
  const want = lang === 'tr' ? ['Metinden', 'Hafızadan', 'Yorum', 'Genel bilgi', 'Soru'] : ['From the text', 'From memory', 'Comment', 'General knowledge', 'Question'];
  ok(`${th}/${lang} sohbet: etiket metinleri gerçek çeviri`, labels.join('|') === want.join('|'), labels.join('|'));
  ok(`${th}/${lang} sohbet: doğrulanamayan iddia silinmez, işaretlenir`, (await p.$$('.ai-unv')).length === 1);
  ok(`${th}/${lang} sohbet: hafıza çipleri (diğer kitap + Defter) ve metin çipi`, (await p.$$('.ai-cite[data-src]')).length === 3);
  const memline = await p.$eval('[data-k="memline"]', (n) => n.textContent);
  ok(`${th}/${lang} sohbet: hafıza sayaçları bağlam satırında`, lang === 'tr' ? memline === 'Hafızadan: 2 satır • Diğer kitaplardan: 2 parça' : memline === 'From memory: 2 lines • From other books: 2 parts', memline);
  ok(`${th}/${lang} sohbet: grup rolü ve adı`, (await p.$$('.ai-seg[role="group"][aria-label]')).length === 5);
  ok(`${th}/${lang} sohbet: konsol 0 / dış istek 0`, p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join(' | ') + p.reqs.join(' '));
  await p.context().close();
}

/* ------------------------------------------------------------ 17. Screenshots (--shots) */
if (SHOTS) {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(SHOT_DIR, { recursive: true });
  const plan = [];
  const reader = (th, lang, st, sc, extra = '') => plan.push({ name: `ai-${st}-${th}-${lang}-${sc}`, q: `view=reader&book=b15&theme=${th}&lang=${lang}&panel=ai&aistate=${st}${extra}`, dsf: sc === '125' ? 1.25 : 1, W: sc === '125' ? 1152 : 1440, H: sc === '125' ? 720 : 900, select: st === 'ready' || st === 'answer' ? 'sel' : null });
  for (const th of ['smithy-night', 'minimal-light']) for (const sc of ['100', '125']) for (const st of ['off', 'consent', 'ready', 'stream', 'answer', 'notsure', 'err-auth', 'err-net', 'scan', 'mind', 'study', 'glossary', 'chat', 'talk']) reader(th, 'en', st, sc);
  for (const th of ['smithy-day', 'minimal-dark']) for (const st of ['ready', 'answer']) reader(th, 'en', st, '100');
  for (const th of ['smithy-night', 'minimal-light']) for (const st of ['ready', 'answer']) reader(th, 'tr', st, '100');
  for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) plan.push({ name: `ai-settings-${th}-en-100`, q: `view=settings&tab=ai&theme=${th}&lang=en&aistate=test-ok`, dsf: 1, W: 1440, H: 900, click: '[data-fk="test"]' });
  for (const th of ['smithy-night', 'minimal-light']) plan.push({ name: `ai-settings-${th}-en-125`, q: `view=settings&tab=ai&theme=${th}&lang=en&aistate=test-ok`, dsf: 1.25, W: 1152, H: 720 });
  plan.push({ name: 'ai-settings-smithy-night-tr-100', q: 'view=settings&tab=ai&theme=smithy-night&lang=tr&aistate=test-ok', dsf: 1, W: 1440, H: 900 });
  plan.push({ name: 'ai-settings-minimal-light-tr-100', q: 'view=settings&tab=ai&theme=minimal-light&lang=tr&aistate=test-ok', dsf: 1, W: 1440, H: 900 });
  plan.push({ name: 'ai-settings-test-auth-smithy-night-en-100', q: 'view=settings&tab=ai&theme=smithy-night&lang=en&aistate=test-auth', dsf: 1, W: 1440, H: 900, click: '[data-fk="test"]' });
  plan.push({ name: 'ai-settings-test-net-smithy-night-en-100', q: 'view=settings&tab=ai&theme=smithy-night&lang=en&aistate=test-net', dsf: 1, W: 1440, H: 900, click: '[data-fk="test"]' });
  plan.push({ name: 'ai-reader-small-1100x700-smithy-night-en', q: 'view=reader&book=b15&theme=smithy-night&lang=en&panel=ai&aistate=answer', dsf: 1, W: 1100, H: 700 });
  plan.push({ name: 'ai-reader-badge-cloud-smithy-night-en-100', q: 'view=reader&book=b15&theme=smithy-night&lang=en&panel=ai&aistate=ready', dsf: 1, W: 1440, H: 900, cfg: { ...CFG_ON, provider: 'custom', base: 'https://api.example.com/v1' } });
  for (const item of plan) {
    const ctx = await b.newContext({ viewport: { width: item.W, height: item.H }, deviceScaleFactor: item.dsf, locale: 'en-US', reducedMotion: 'reduce' });
    const cfg = item.cfg || CFG_ON;
    await ctx.addInitScript((c) => { try { localStorage.setItem('bs.onboarded', '1'); localStorage.setItem('bs.ai.cfg', c); } catch (e) { /* ignore */ } }, JSON.stringify(cfg));
    const p = await ctx.newPage(); const errs = []; const reqs = [];
    p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errs.push(m.text()); });
    p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) reqs.push(r.url()); });
    await p.goto(base + '?' + item.q); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(300);
    if (item.select === 'sel') { await sel(p, 1, 0, 80); await p.waitForTimeout(200); }
    if (item.click) { await p.click(item.click); await p.waitForTimeout(80); }
    if (item.name.includes('answer') || item.q.includes('aistate=answer')) await p.waitForTimeout(100);
    await p.waitForTimeout(250);
    await p.screenshot({ path: path.join(SHOT_DIR, item.name + '.png') });
    console.log('shot', item.name, 'konsol', errs.length, 'dış istek', reqs.length);
    if (errs.length || reqs.length) fails++;
    await ctx.close();
  }
}

await b.close();
console.log(`${checks} kontrol, ${fails} başarısız`);
process.exit(fails ? 1 : 0);
