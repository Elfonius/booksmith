/* views/ai.js — Apprentice: AI reading companion. PROTOTYPE ONLY.
   NO network: every answer comes from a local sample generator; the generator picks sentences/quotes from the book's own text and gives every answer
   with a page/section attribution. In the "AI off" and "not confirmed" states the send log (AI.log) stays empty; test-ai.mjs checks this and the external requests (0).
   The key is kept only in memory (SECRET); it is NOT written to localStorage/sessionStorage. Reader panel (RD.aiBody) and Settings > AI (BS.ai.settings).
   Load order: after reader-*.js (attaches to RD), misc-settings.js calls it at render time. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, RD = BS.rd, C = BS.aiData;
  var AI = BS.ai = BS.ai || {};
  var CFG_KEY = 'ai.cfg', CONSENT_KEY = 'ai.consent', HIST_KEY = 'ai.hist';
  var DEF = { use: false, provider: 'openai', base: '', model: '', timeout: 30, askEach: true, showSent: true, keepHist: true, priceIn: '', priceOut: '' };
  var SECRET = { key: '', headers: '' };           // memory only: never storage
  var FORCED = (BS.params().get('aistate') || '');  // prototype: screenshot and test state (applied only on first load)
  var forcedDone = false, testRes = null;

  function readJson(k, d) { try { var v = BS.ls(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  AI.cfg = Object.assign({}, DEF, readJson(CFG_KEY, {}));
  AI.hist = readJson(HIST_KEY, []);
  AI.log = [];                                      // prototype: send events (for tests only; no network)
  AI.session = { inTok: 0, outTok: 0 };
  function saveCfg() { BS.ls(CFG_KEY, JSON.stringify(AI.cfg)); }
  function saveHist() { if (AI.cfg.keepHist) BS.ls(HIST_KEY, JSON.stringify(AI.hist)); }
  function est(n) { return Math.ceil(n / 4); }
  function fmt(n) { return BS.fmt.num(n); }

  /* ---------------------------------------------------------------- address, local/cloud, provider */
  AI.locality = function (url) {
    var s = String(url == null ? '' : url).trim();
    if (!s) return { kind: 'none', host: '' };
    var u; try { u = new URL(s); } catch (e) { return { kind: 'invalid', host: '' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { kind: 'invalid', host: '' };
    var h = u.hostname.replace(/^\[|\]$/g, '');
    return { kind: (h === 'localhost' || h === '127.0.0.1' || h === '::1') ? 'local' : 'cloud', host: h };
  };
  AI.provider = function () { return C.providers.filter(function (p) { return p.id === AI.cfg.provider; })[0] || C.providers[0]; };
  function provName() { return t('ai.prov.' + AI.provider().id); }
  function sig() { return [AI.cfg.provider, AI.cfg.base, AI.cfg.model].join('|'); }
  function consented() { return BS.ls(CONSENT_KEY) === sig(); }
  /* Local probe instead of the network: if the address is invalid, if it is a placeholder (.invalid) there is no network, in the cloud with no key it is an authentication error */
  AI.probe = function () {
    var loc = AI.locality(AI.cfg.base);
    if (loc.kind === 'none' || loc.kind === 'invalid') return 'invalid';
    if (/\.invalid$/.test(loc.host)) return 'net';
    if (loc.kind === 'cloud' && !SECRET.key) return 'auth';
    return 'ok';
  };
  /* Badge: local -> data does not leave the device; cloud -> the selected text goes to this server; if there is no address it says so (no provider logo) */
  function badge(loc) {
    if (loc.kind === 'none' || loc.kind === 'invalid') return el('div.ai-badge', { 'data-loc': 'none' }, el('b', t('ai.loc.none.h')), el('span', t('ai.loc.none')));
    var local = loc.kind === 'local';
    return el('div.ai-badge', { 'data-loc': local ? 'local' : 'cloud' }, el('b', local ? t('ai.loc.local.h') : t('ai.loc.cloud.h')), el('span', local ? t('ai.loc.local') : t('ai.loc.cloud', { host: loc.host })));
  }
  function curChapter() { var S = RD.S, ci = RD.chapterIndexAt(S.eng.pos()); return ci >= 0 && S.M.chapters[ci] ? S.M.chapters[ci].title : '—'; }

  /* ---------------------------------------------------------------- context: only the selected text / page / chapter / up to the reading position */
  function pageOf(u) { var S = RD.S; return S.M.kind === 'reflow' ? S.eng.pageOfUnit(u.i, 0) : u.page; }
  function chapterOf(u) {
    var S = RD.S, M = S.M, ci = M.kind === 'reflow' ? u.ch : RD.chapterIndexAt({ pg: pageOf(u) });
    return ci != null && ci >= 0 && M.chapters[ci] ? M.chapters[ci].title : '';
  }
  function chapterIdx() { var S = RD.S; return RD.chapterIndexAt(S.eng.pos()); }
  /* scope: sel | page | chapter | upto. Returns: {units, text, reason} — reason: sendable if empty */
  AI.ctx = function (scope) {
    var S = RD.S; if (!S) return { units: [], text: '', reason: 'none' };
    var M = S.M, all = M.units, cur = S.eng.state().page, out = [];
    if (M.kind === 'comic') return { units: [], text: '', reason: 'comic' };
    if (M.scan) return { units: [], text: '', reason: 'scan' };
    if (scope === 'sel') {
      var segs = selSegs();
      if (!segs) return { units: [], text: '', reason: 'nosel' };
      var parts = segs.map(function (g) { return M.units[g.u].text.slice(g.a, g.b); });
      return { units: segs.map(function (g) { return M.units[g.u]; }), text: parts.join(' '), reason: null };
    }
    if (scope === 'page') out = all.filter(function (u) { return pageOf(u) === cur; });
    else if (scope === 'upto') {
      var pos = S.eng.pos();
      out = M.kind === 'reflow' ? all.filter(function (u) { return u.i <= pos.u; }) : all.filter(function (u) { return pageOf(u) <= cur; });
    } else {  // chapter
      var ci = chapterIdx();
      if (ci < 0 || !M.chapters[ci]) out = all.filter(function (u) { return pageOf(u) === cur; });
      else if (M.kind === 'reflow') out = all.filter(function (u) { return u.ch === ci; });
      else out = all.filter(function (u) { var p = pageOf(u); return p >= M.chapters[ci].page && p < M.chapters[ci].endPage; });
    }
    return { units: out, text: out.map(function (u) { return u.text; }).join('\n'), reason: out.length ? null : 'empty' };
  };
  /* Selection snapshot: clicking the panel clears the selection in the book and hides the reader's selection bar; the Apprentice keeps the last selection itself.
     A new click on the book text (.rd-view) clears the snapshot; in the same book it is valid until a new selection arrives. */
  var SEL = null;
  function selSegs() { var S = RD.S; return SEL && S && SEL.book === S.M.book.id && SEL.segs.length ? SEL.segs : null; }
  AI.selSegs = selSegs;
  doc.addEventListener('selectionchange', function () {
    setTimeout(function () {   // after the reader's own update (RD.selSegs, one frame later) has finished
      if (RD.S && RD.S.selShown && RD.selSegs && RD.selSegs.length) SEL = { book: RD.S.M.book.id, segs: RD.selSegs.map(function (g) { return { u: g.u, a: g.a, b: g.b }; }) };
    }, 40);
  });
  doc.addEventListener('pointerdown', function (e) { if (e.target && e.target.closest && e.target.closest('.rd-view')) SEL = null; }, true);
  function cite(u) { return { u: u.i, a: 0, b: 0, page: pageOf(u), chapter: chapterOf(u) }; }
  function citeLabel(c) { return c.chapter ? t('ai.cite', { page: c.page, chapter: c.chapter }) : t('ai.cite.p', { page: c.page }); }
  AI.goCite = function (c) {
    var S = RD.S; if (!S || !c) return;
    RD.jump(S.eng.posOfAnchor({ u: c.u, a: 0, b: 0 }), { instant: true, center: true });
    BS.announce(t('ai.went', { page: c.page }));
  };
  function firstSentence(s, max) {
    var f = String(s || '').trim().split(/(?<=[.!?…])\s+/)[0] || '';
    return f.length > max ? f.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : f;
  }
  var WORD = /\p{Lu}[\p{L}-]{2,}/gu;
  function termsOf(text) {
    var m = {}, order = [];
    (String(text).match(WORD) || []).forEach(function (w) {
      var k = BS.fold(w); if (C.stop.indexOf(k) >= 0) return;
      if (!m[k]) { m[k] = { term: w, key: k, count: 0 }; order.push(k); }
      m[k].count++;
    });
    return order.map(function (k) { return m[k]; }).filter(function (x) { return x.count >= 2; })
      .sort(function (a, b) { return b.count - a.count || BS.cmpTr(a.term, b.term); });
  }
  function unitWith(units, key) {
    for (var i = 0; i < units.length; i++) if (BS.fold(units[i].text).indexOf(key) >= 0) return units[i];
    return null;
  }

  /* ---------------------------------------------------------------- local sample generator (fake, tied to the text) */
  function gen(kind, ctx, q) {
    var S = RD.S, U = ctx.units, res = { kind: kind, claims: [], notSure: false, spoiler: kind === 'catchup' || kind === 'terms', page: S.eng.state().page };
    if (!U.length) { res.notSure = true; return res; }
    var first = U[0];
    function add(text, u, extra) { var c = { text: text, cite: cite(u) }; if (extra) Object.keys(extra).forEach(function (k) { c[k] = extra[k]; }); res.claims.push(c); }
    var paras = U.filter(function (u) { return u.kind === 'p' || u.kind === 'q'; });
    switch (kind) {
      case 'explain':
        add(t('ai.g.plain', { text: firstSentence(ctx.text, 220) }), first);
        if (chapterOf(first)) add(t('ai.g.chapter', { chapter: chapterOf(first) }), first);
        break;
      case 'simplify':
        add(t('ai.g.short', { text: firstSentence(ctx.text, 150) }), first);
        break;
      case 'context': {
        var prev = S.M.units[first.i - 1];
        if (chapterOf(first)) add(t('ai.g.chapter', { chapter: chapterOf(first) }), first);
        if (prev && prev.text) add(t('ai.g.before', { text: firstSentence(prev.text, 160) }), prev);
        if (!res.claims.length) res.notSure = true;
        break;
      }
      case 'why': {
        var tt = termsOf(ctx.text).slice(0, 3);
        if (!tt.length) { res.notSure = true; break; }
        add(t('ai.g.why', { terms: tt.map(function (x) { return x.term; }).join(', ') }), first);
        break;
      }
      case 'example': {
        var base = termsOf(ctx.text)[0], other = base && U.filter(function (u) { return u !== first && BS.fold(u.text).indexOf(base.key) >= 0; })[0];
        if (!other) { res.notSure = true; break; }
        add(t('ai.g.example', { text: firstSentence(other.text, 200) }), other);
        break;
      }
      case 'translate':
        add(firstSentence(ctx.text, 260), first, { pair: t('ai.tr.sample') });
        break;
      case 'summarize':
        paras.slice(0, 3).forEach(function (u) { add(firstSentence(u.text, 240), u); });
        if (!res.claims.length) res.notSure = true;
        break;
      case 'catchup': {
        var last = U[U.length - 1];
        add(t('ai.g.last', { text: firstSentence(last.text, 200) }), last);
        if (chapterOf(first)) add(t('ai.g.chapter', { chapter: chapterOf(first) }), first);
        break;
      }
      case 'ask': {
        var qk = BS.fold(q).split(/[^\p{L}\p{N}]+/u).filter(function (w) { return w.length >= 4 && C.stop.indexOf(w) < 0; });
        var best = null, bestN = 0, bestJ = -1;
        U.forEach(function (u) {
          var fm = RD.foldMap(u.text), n = 0, j = -1;
          qk.forEach(function (k) { var at = fm.s.indexOf(k); if (at >= 0) { n++; if (j < 0) j = at; } });
          if (n > bestN) { best = { u: u, fm: fm, j: j }; bestN = n; }
        });
        if (!best) { res.notSure = true; break; }
        var start = Math.max(0, best.fm.map[best.j] - 60);
        add(t('ai.g.found', { text: best.u.text.slice(start, start + 200).trim() }), best.u);
        break;
      }
      case 'terms':
        res.glossary = termsOf(ctx.text).slice(0, 8).map(function (x) { return { term: x.term, count: x.count, cite: cite(unitWith(U, x.key) || first) }; });
        if (!res.glossary.length) res.notSure = true;
        break;
      case 'study': {
        var ideas = paras.slice(0, 3).map(function (u) { return { text: firstSentence(u.text, 200), cite: cite(u) }; });
        var tt2 = termsOf(ctx.text).slice(0, 3);
        var cards = tt2.map(function (x) { var u = unitWith(U, x.key); return { term: x.term, text: u ? firstSentence(u.text, 160) : '', cite: cite(u || first) }; });
        res.study = { ideas: ideas, questions: tt2.map(function (x) { return { text: t('ai.g.q', { term: x.term }), cite: cite(unitWith(U, x.key) || first) }; }), cards: cards };
        if (!ideas.length && !cards.length) res.notSure = true;
        break;
      }
      case 'mind': {
        var nodes = termsOf(ctx.text).slice(0, 6);
        if (nodes.length < 2) { res.notSure = true; break; }
        var edges = {};
        U.forEach(function (u) {
          var key = BS.fold(u.text), here = nodes.filter(function (n) { return key.indexOf(n.key) >= 0; });
          for (var a = 0; a < here.length; a++) for (var b = a + 1; b < here.length; b++) {
            var id = here[a].key + '|' + here[b].key; if (!edges[id]) edges[id] = { a: here[a].key, b: here[b].key, cite: cite(u), n: 0 }; edges[id].n++;
          }
        });
        res.map = { nodes: nodes.map(function (n) { return { key: n.key, term: n.term, cite: cite(unitWith(U, n.key) || first) }; }), edges: Object.keys(edges).map(function (k) { return edges[k]; }).slice(0, 10) };
        break;
      }
      default: res.notSure = true;
    }
    if (!res.claims.length && !res.glossary && !res.study && !res.map) res.notSure = true;
    return res;
  }

  /* ---------------------------------------------------------------- state (panel) */
  AI.ui = null;
  function freshUi() { return { book: RD.S ? RD.S.M.book.id : '', mode: 'idle', res: null, job: null, notice: null, draft: '', noteOpen: false, words: null, pos: 0, timer: 0, last: null }; }
  function ensureUi() {
    var b = RD.S ? RD.S.M.book.id : '';
    if (!AI.ui || AI.ui.book !== b) {
      AI.ui = freshUi();
      if (FORCED && !forcedDone) { forcedDone = true; applyForced(FORCED); }
    }
  }
  function applyForced(f) {
    var U = AI.ui;
    if (f === 'off') { U.mode = 'off'; return; }
    if (f === 'consent') { setTimeout(function () { var c = AI.ctx('chapter'); if (!c.reason) openConsent({ kind: 'summarize', label: t('ai.act.summarize'), scope: 'chapter', text: c.text, units: c.units }); }, 80); return; }
    if (f === 'nosel') { U.notice = { kind: 'warn', text: t('ai.nosel') }; return; }
    if (f === 'scan') { U.notice = { kind: 'warn', text: t('ai.err.scan') }; return; }
    if (f === 'comic') { U.notice = { kind: 'warn', text: t('ai.err.comic') }; return; }
    if (f === 'long') { U.notice = { kind: 'warn', text: t('ai.err.long', { tokens: fmt(est(C.limit * 2)) }) }; return; }
    if (f === 'err-auth') { U.notice = { kind: 'danger', err: 'auth' }; return; }
    if (f === 'err-net') { U.notice = { kind: 'warn', err: 'net' }; return; }
    if (f === 'err-timeout') { U.notice = { kind: 'warn', err: 'timeout' }; return; }
    if (f === 'err-quota') { U.notice = { kind: 'warn', err: 'quota' }; return; }
    if (f === 'chat') { U.mode = 'chat'; return; }
    if (f === 'talk') { U.mode = 'talk'; return; }
    if (f === 'answer' || f === 'notsure' || f === 'stream') {
      var c = AI.ctx('chapter');
      var res = f === 'notsure' ? { kind: 'ask', claims: [], notSure: true, page: RD.S.eng.state().page } : gen('summarize', c, '');
      U.res = res; U.job = { kind: f === 'notsure' ? 'ask' : 'summarize', label: t('ai.act.summarize'), scope: 'chapter', text: c.text, units: c.units };
      setLast(U.job, res);
      if (f === 'stream') { U.mode = 'busy'; U.words = wordsOf(res); U.pos = Math.min(8, U.words.length); }   // the stream waits in the middle (screenshot)
      else U.mode = 'answer';
      return;
    }
    if (f === 'glossary' || f === 'study' || f === 'mind') {
      var kind = f === 'glossary' ? 'terms' : f === 'mind' ? 'mind' : 'study', cc = AI.ctx(kind === 'terms' ? 'upto' : 'chapter');
      U.res = gen(kind, cc, ''); U.mode = f; U.job = { kind: kind, label: t('ai.act.' + kind), scope: cc.scope, text: cc.text, units: cc.units };
      setLast(U.job, U.res);
      return;
    }
    if (f === 'ready') return;
  }
  /* Token count of the last request (indicator only): input = text + question, output = answer text */
  function setLast(job, res) {
    var out = res.claims.map(function (c) { return c.text; }).join(' ');
    AI.ui.last = { inTok: est((job.text || '').length + (job.question || '').length), outTok: est(out.length) };
  }
  function wordsOf(res) {
    var w = []; res.claims.forEach(function (c, i) { String(c.text).split(/\s+/).forEach(function (x) { if (x) w.push({ w: x, i: i }); }); });
    return w;
  }

  /* ---------------------------------------------------------------- sending: confirm -> (fake) call -> stream */
  function openConsent(job) {
    var text = job.text || '', prov = provName(), loc = AI.locality(AI.cfg.base);
    var ta = el('textarea.ai-in.ai-ta', { rows: 6, 'aria-label': t('ai.prev.label'), 'data-k': 'prev' });
    ta.value = text.slice(0, C.limit * 2);
    var count = el('p.ai-hint', { 'aria-live': 'polite' });
    var over = el('div.ai-note', { 'data-kind': 'warn', hidden: true }, el('span.ai-note-ic', { 'aria-hidden': 'true' }, BS.icon('warn')), el('span', t('ai.prev.long')));
    var trim = el('button.ns-btn', { type: 'button', 'data-k': 'trim', onclick: function () { ta.value = ta.value.slice(0, C.limit); paint(); } }, t('ai.prev.trim'));
    function paint() { var n = ta.value.length; count.textContent = t('ai.prev.count', { n: n, limit: C.limit }); over.hidden = n <= C.limit; trim.hidden = n <= C.limit; }
    ta.addEventListener('input', paint); paint();
    var body = [
      el('p', t('ai.consent.only', { provider: prov })),
      el('p', t('ai.consent.never')),
      badge(loc),
      el('div.ai-field', el('h4.ai-ph', t('ai.prev.h')), ta, count, over, el('div.ai-row', trim)),
      el('p.ai-hint', t('ai.prev.edit'))
    ];
    var d = ui.dialog({
      title: t('ai.consent.h'), body: body,
      actions: [
        { label: t('ui.cancel') },
        { label: t('ai.consent.send'), primary: true, keepOpen: true, onClick: function (dd) {
          var v = dd.querySelector('textarea'), val = v ? v.value : '';
          if (!val.trim()) { ui.toast(t('ai.prev.empty')); return; }
          if (val.length > C.limit) { ui.toast(t('ai.prev.trimmed')); return; }
          dd.close(); BS.ls(CONSENT_KEY, sig()); run(job, val);
        } }
      ]
    });
    /* Esc: the dialog closes; the reader's document-level Esc (closing the panel) does not see this event */
    d.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); d.close(); } }, true);
  }
  AI.act = function (a) {
    if (!RD.S) return;
    ensureUi();
    if (!AI.cfg.use) { AI.ui.mode = 'off'; return refresh(); }
    var scope = a.sel ? 'sel' : a.scope, c = AI.ctx(scope);
    if (c.reason) { AI.ui.notice = { kind: 'warn', text: noticeText(c.reason) }; AI.ui.mode = 'idle'; return refresh(); }
    send({ kind: a.k, label: t('ai.act.' + a.k), scope: scope, text: c.text, units: c.units, view: a.view || null });
  };
  AI.ask = function (q) {
    ensureUi();
    q = String(q || '').trim();
    if (!q) { AI.ui.notice = { kind: 'warn', text: t('ai.askempty') }; return refresh(); }
    if (!AI.cfg.use) { AI.ui.mode = 'off'; return refresh(); }
    var scope = selSegs() ? 'sel' : 'chapter', c = AI.ctx(scope);
    if (c.reason) { AI.ui.notice = { kind: 'warn', text: noticeText(c.reason) }; AI.ui.mode = 'idle'; return refresh(); }
    send({ kind: 'ask', label: q, question: q, scope: scope, text: c.text, units: c.units });
  };
  function noticeText(reason) {
    return { nosel: t('ai.nosel'), scan: t('ai.err.scan'), comic: t('ai.err.comic'), empty: t('ai.err.empty'), none: t('ai.err.empty') }[reason] || t('ai.err.empty');
  }
  function send(job) {
    ensureUi();
    job.hold = false;
    if (!consented() || AI.cfg.askEach) return openConsent(job);
    run(job, job.text);
  }
  function errFor(p) { return { auth: 'auth', net: 'net', invalid: 'invalid' }[p] || null; }
  function run(job, text) {
    var U = AI.ui, c = { text: text, units: job.units || [] };
    job.text = text;
    var forcedErr = null, p = AI.probe();
    if (FORCED && /^err-/.test(FORCED)) forcedErr = FORCED.slice(4);
    if (forcedErr || errFor(p)) { U.notice = { kind: 'danger', err: forcedErr || errFor(p) }; U.mode = 'idle'; return refresh(); }
    AI.log.push({ kind: job.kind, chars: text.length, provider: AI.cfg.provider, host: AI.locality(AI.cfg.base).host });   // prototype: send log (no network)
    var res = gen(job.kind, c, job.question || '');
    U.job = job; U.notice = null; U.res = res; U.words = wordsOf(res); U.pos = 0; U.mode = 'busy'; U.cancelled = false;
    refresh();
    BS.announce(t('ai.thinking'));
    var structured = !!(res.glossary || res.study || res.map);
    if (RD.reduced() || !U.words.length || structured) { setTimeout(function () { if (AI.ui === U) finish(); }, structured ? 350 : 0); return; }
    var tick = function () {
      if (AI.ui !== U || U.cancelled) return;
      U.pos++; paintStream();
      if (U.pos >= U.words.length) return finish();
      U.timer = setTimeout(tick, 20);
    };
    U.timer = setTimeout(tick, 20);
  }
  function paintStream() {
    var U = AI.ui, n = doc.getElementById('ai-stream'); if (!n) return;
    n.textContent = U.words.slice(0, U.pos).map(function (x) { return x.w; }).join(' ');
  }
  function finish() {
    var U = AI.ui, res = U.res, outText = res.claims.map(function (c) { return c.text; }).join(' ');
    var inTok = est(U.job.text ? U.job.text.length : 0) + est((U.job.question || '').length), outTok = est(outText.length);
    U.last = { inTok: inTok, outTok: outTok }; AI.session.inTok += inTok; AI.session.outTok += outTok;
    U.mode = 'answer'; U.pos = U.words ? U.words.length : 0;
    if (res.claims.length || res.notSure) {
      AI.hist.unshift({ book: RD.S.M.book.id, label: U.job.label, when: BS.data.today, notSure: !!res.notSure, text: outText, cites: res.claims.map(function (c) { return c.cite; }), spoiler: !!res.spoiler, page: res.page });
      if (AI.hist.length > 200) AI.hist.length = 200;
      saveHist();
    }
    refresh();
    BS.announce(t(res.notSure ? 'ai.notsure' : 'ai.done'));
  }
  AI.cancel = function () {
    var U = AI.ui; if (!U) return;
    clearTimeout(U.timer); U.cancelled = true; U.mode = 'idle';
    U.notice = { kind: 'info', text: t('ai.cancelled') };
    refresh();
  };
  AI.retry = function () { var U = AI.ui; if (U && U.job) send(U.job); };
  function refresh() { if (RD.panelRefresh) RD.panelRefresh('ai'); }

  /* ---------------------------------------------------------------- note: only with the user's confirmation */
  AI.saveNote = function (text, c) {
    var S = RD.S; if (!S || !c) return;
    var h = { id: 'u' + Date.now().toString(36) + 'ai', book: S.M.book.id, color: 'green', kind: 'text', quote: '', note: text, chapter: c.chapter || '', page: c.page, date: BS.data.today, seg: [{ u: c.u, a: 0, b: 0 }], user: true };
    RD.commitHl(h);
    AI.ui.noteOpen = false; ui.toast(t('ai.note.saved'));
    refresh();
  };

  /* ---------------------------------------------------------------- panel: view */
  /* Mascot pose (product: ApprenticePanel mascotPose): thinking while a request is pending, speaking when the reply arrives, a gentle idle in every other state.
     Decorative (aria-hidden); the status text is announced separately with role="status". No spinner: skeleton + mascot. */
  function mascotPose(mode) { return mode === 'busy' ? 'thinking' : mode === 'answer' ? 'speaking' : 'idle'; }
  function notice(n) {
    if (!n) return null;
    var txt = n.text, acts = [];
    if (n.err) {
      var E = { auth: ['ai.err.auth', 'ai.err.auth.go', 'set'], net: ['ai.err.net', 'ai.err.retry', 'retry'], timeout: ['ai.err.timeout', 'ai.err.retry', 'retry'], quota: ['ai.err.quota', 'ai.err.quota.go', 'set'], invalid: ['ai.err.invalid', 'ai.err.auth.go', 'set'] }[n.err];
      txt = t(E[0]);
      acts.push(E[2] === 'set' ? el('button.ns-btn.ns-btn-primary', { type: 'button', 'data-k': 'set', onclick: openSettings }, t(E[1])) : el('button.ns-btn', { type: 'button', 'data-k': 'retry', onclick: function () { AI.retry(); } }, t(E[1])));
    }
    var ic = n.kind === 'danger' || n.kind === 'warn' ? 'warn' : 'spark';
    return el('div.ai-note', { 'data-kind': n.kind, role: n.kind === 'danger' ? 'alert' : 'status' }, el('span.ai-note-ic', { 'aria-hidden': 'true' }, BS.icon(ic)), el('div.ai-note-b', el('p', txt), acts.length ? el('div.ai-row', acts) : null));
  }
  function openSettings() { BS.go('settings', { tab: 'ai' }); }
  function meter() {
    var U = AI.ui || {}, L = U.last || { inTok: 0, outTok: 0 }, tot = AI.session.inTok + AI.session.outTok, pin = parseFloat(AI.cfg.priceIn), pout = parseFloat(AI.cfg.priceOut);
    var cost = null;
    if (pin > 0 || pout > 0) cost = ((L.inTok * (pin || 0)) + (L.outTok * (pout || 0))) / 1e6;
    return el('div.ai-meter', { 'aria-live': 'off' },
      el('p', t('ai.meter', { req: fmt(L.inTok + L.outTok), total: fmt(tot) })),
      cost != null ? el('p', t('ai.cost', { cost: new Intl.NumberFormat(BS.lang, { style: 'currency', currency: t('ai.cur'), maximumFractionDigits: 4 }).format(cost) })) :
        el('p', el('button.ns-btn.ns-btn-quiet', { type: 'button', 'data-k': 'price', onclick: openSettings }, t('ai.cost.none'))));
  }
  function actionsRow() {
    var list = [
      { k: 'explain', sel: true }, { k: 'simplify', sel: true }, { k: 'context', sel: true }, { k: 'why', sel: true }, { k: 'example', sel: true },
      { k: 'summarize', scope: 'chapter' }, { k: 'catchup', scope: 'upto' }, { k: 'terms', view: 'glossary', scope: 'upto' },
      { k: 'study', view: 'study', scope: 'chapter' }, { k: 'translate', sel: true }, { k: 'mind', view: 'mind', scope: 'chapter' }
    ];
    return el('div.ai-acts', { role: 'group', 'aria-label': t('ai.acts.label') }, list.map(function (a) {
      return el('button.ai-act', { type: 'button', 'data-k': 'act-' + a.k, 'data-spoiler': a.k === 'catchup' ? '1' : null, onclick: function () { AI.act(a); } }, t('ai.act.' + a.k));
    }));
  }
  function selectionBox() {
    var S = RD.S, segs = selSegs(), has = !!segs, txt = has ? segs.map(function (g) { return S.M.units[g.u].text.slice(g.a, g.b); }).join(' ') : '';
    return el('div.ai-field', { 'data-sel': has ? '1' : '0' }, el('h4.ai-ph', t('ai.sel.h')),
      el('blockquote.ai-quote', { lang: S.M.lang, 'data-live': 'sel' }, has ? txt : t('ai.sel.none')),
      el('p.ai-hint', has ? t('ai.sent.sel', { n: fmt(txt.length) }) : t('ai.sel.hint')));
  }
  function askForm() {
    var draft = AI.ui.draft || '';
    var inp = el('input.ai-in', { type: 'text', 'aria-label': t('ai.ask.label'), placeholder: t('ai.ask.ph'), 'data-k': 'q', autocomplete: 'off', value: draft });
    inp.addEventListener('input', function () { AI.ui.draft = inp.value; });
    var form = el('form.ai-ask', { role: 'search' }, el('div.ai-askrow', inp, el('button.ns-btn.ns-btn-primary', { type: 'submit', 'data-k': 'ask' }, t('ai.ask'))));
    form.addEventListener('submit', function (e) { e.preventDefault(); AI.ask(inp.value); });
    return form;
  }
  function badgeRowNode() {
    var loc = AI.locality(AI.cfg.base);
    return el('div.ai-prov', el('span.ai-prov-n', provName()), badge(loc));
  }
  function claimNodes(res, job) {
    var nodes = [];
    if (res.spoiler) nodes.push(el('p.ai-badge-s', t('ai.spoiler', { page: fmt(res.page) })));
    if (job && job.scope === 'chapter') nodes.push(el('p.ai-badge-s', t('ai.scope.chapter', { chapter: curChapter() })));
    if (res.notSure) { nodes.push(el('div.ai-notsure', { role: 'status' }, el('span.ai-note-ic', { 'aria-hidden': 'true' }, BS.icon('warn')), el('p', t('ai.notsure')))); return nodes; }
    res.claims.forEach(function (c) {
      if (c.pair) {
        nodes.push(el('div.ai-pair', el('blockquote.ai-quote', { lang: RD.S.M.lang }, c.text), el('p.ai-tr', c.pair)));
      } else nodes.push(el('p.ai-claim', c.text));
      nodes.push(el('button.ai-cite', { type: 'button', 'data-k': 'cite-' + c.cite.u, 'aria-label': t('ai.cite.go', { label: citeLabel(c.cite) }), onclick: function () { AI.goCite(c.cite); } }, citeLabel(c.cite)));
    });
    return nodes;
  }
  function answerView() {
    var U = AI.ui, res = U.res, job = U.job, nodes = [el('div.ai-ans', { lang: RD.S.M.lang }, claimNodes(res, job))];
    if (AI.cfg.showSent && job) nodes.push(el('details.ai-sent', el('summary', t('ai.sent', { n: fmt(job.text ? job.text.length : 0) })), el('p.ai-pre', { lang: RD.S.M.lang }, job.text || '')));
    if (!res.notSure) nodes.push(el('div.ai-row.ai-ansact', el('button.ns-btn', { type: 'button', 'data-k': 'add', onclick: function () { AI.ui.noteOpen = true; refresh(); } }, t('ai.addnote')),
      el('button.ns-btn', { type: 'button', 'data-k': 'copy', onclick: function () { RD.copyText(res.claims.map(function (c) { return c.text + ' (' + citeLabel(c.cite) + ')'; }).join('\n')); } }, t('ai.copy')),
      el('button.ns-btn', { type: 'button', 'data-k': 'dismiss', onclick: function () { AI.ui.mode = 'idle'; AI.ui.res = null; refresh(); } }, t('ai.dismiss'))));
    if (U.noteOpen && !res.notSure) {
      var ta = el('textarea.ai-in.ai-ta', { rows: 4, 'aria-label': t('ai.note.label'), 'data-k': 'note' });
      ta.value = res.claims.map(function (c) { return c.text; }).join('\n');
      var first = res.claims[0] && res.claims[0].cite;
      nodes.push(el('div.ai-field.ai-noteed', el('h4.ai-ph', t('ai.note.h')), el('p.ai-hint', t('ai.note.hint')), ta,
        el('div.ai-row', el('button.ns-btn.ns-btn-primary', { type: 'button', 'data-k': 'save', onclick: function () { if (first) AI.saveNote(ta.value, first); } }, t('ai.note.save')),
          el('button.ns-btn', { type: 'button', 'data-k': 'cancelnote', onclick: function () { AI.ui.noteOpen = false; refresh(); } }, t('ui.cancel')))));
    }
    if (res.kind === 'translate' && !res.notSure) nodes.unshift(el('p.ai-hint', t('ai.tr.note')));
    return nodes;
  }
  function busyView() {
    var U = AI.ui;
    return [
      el('div.ai-ans', { 'aria-busy': 'true' }, el('p.ai-stream', { id: 'ai-stream' }, U.words ? U.words.slice(0, U.pos).map(function (x) { return x.w; }).join(' ') : ''),
        el('span.ns-skel.ai-skel', { 'aria-hidden': 'true', style: { '--w': '70' } }), el('span.ns-skel.ai-skel', { 'aria-hidden': 'true', style: { '--w': '40' } })),
      el('div.ai-row', el('button.ns-btn', { type: 'button', 'data-k': 'cancel', onclick: function () { AI.cancel(); } }, t('ai.cancel')))
    ];
  }
  function idleView() {
    var U = AI.ui, nodes = [badgeRowNode()];
    if (U.notice) nodes.push(notice(U.notice));
    nodes.push(selectionBox(), actionsRow(), askForm(), el('p.ai-hint', t('ai.scope.line')));
    var hist = AI.hist.filter(function (h) { return h.book === (RD.S && RD.S.M.book.id); });
    nodes.push(el('div.ai-row', el('button.ns-btn', { type: 'button', 'data-k': 'chat', onclick: function () { AI.ui.mode = 'chat'; refresh(); } }, t('ai.chat.open', { count: fmt(hist.length) }))));
    return nodes;
  }

  /* Chat mode (product: ApprenticePanel): answer sections are told apart by explicit labels (From the text / From memory / Interpretation / General knowledge / Question),
     an unverifiable claim is not deleted but marked "Could not be verified", memory chips show with the book name and memory counters sit in the context row.
     Prototype: a fixed sample conversation (no network); it only shows the view contract (screenshot: aistate=talk). */
  function talkSup(n) { return el('sup.ai-sup', el('button.ai-mark', { type: 'button', tabindex: '-1', 'aria-hidden': 'true' }, String(n))); }
  function talkNodes(text) {
    var out = [];
    String(text).split(/(\[\d\])/).forEach(function (part) {
      var m = /^\[(\d)\]$/.exec(part);
      if (m) out.push(talkSup(m[1])); else if (part) out.push(part);
    });
    return out;
  }
  function talkSeg(kind, paras) {
    var label = t('ai.kind.' + kind);
    return el('div.ai-seg', { 'data-kind': kind, role: 'group', 'aria-label': label },
      el('span.ai-tag', { 'data-kind': kind }, label),
      paras.map(function (p) {
        return el('p.ai-claim', { 'data-verified': p.unv ? 'false' : 'true' }, talkNodes(p.text),
          p.unv ? el('span.ai-unv', { title: t('ai.unv.hint') }, t('ai.unv')) : null);
      }));
  }
  function talkChip(src, label) {
    return el('button.ai-cite', { type: 'button', 'data-src': src, 'aria-label': t('ai.talk.chip.go', { label: label }) }, label);
  }
  function talkView() {
    var bubbleMe = el('li.ai-msg', { 'data-role': 'user' }, el('span.ai-who', t('ai.talk.you')), el('div.ai-bubble', el('p.ai-claim', t('ai.talk.q'))));
    var answer = el('div.ai-ans',
      talkSeg('text', [{ text: t('ai.talk.text') }, { text: t('ai.talk.unv'), unv: true }]),
      talkSeg('memory', [{ text: t('ai.talk.mem') }]),
      talkSeg('comment', [{ text: t('ai.talk.view') }]),
      talkSeg('background', [{ text: t('ai.talk.bg') }]),
      talkSeg('question', [{ text: t('ai.talk.ask') }]),
      el('div.ai-row', { 'aria-label': t('ai.talk.srcs') }, talkChip('text', t('ai.cite.p', { page: 5 })), talkChip('other', t('ai.talk.chip.other')), talkChip('notebook', t('ai.talk.chip.nb'))));
    var bubbleAi = el('li.ai-msg', { 'data-role': 'apprentice' }, el('span.ai-who', t('ai.apprentice')), el('div.ai-bubble', answer));
    return [
      el('ul.ai-list.ai-talk', { 'aria-label': t('ai.chat.h') }, bubbleMe, bubbleAi),
      el('div.ai-field',
        el('textarea.ai-in.ai-ta', { rows: 2, 'aria-label': t('ai.talk.ph'), placeholder: t('ai.talk.ph') }),
        el('div.ai-row.ai-talk-mem',
          el('button.ns-btn', { type: 'button', 'aria-pressed': 'true', 'aria-label': t('ai.talk.memtoggle.aria') }, t('ai.talk.memtoggle')),
          el('p.ai-hint', { 'data-k': 'memline' }, t('ai.talk.memline', { n: 2 }) + ' • ' + t('ai.talk.otherline', { n: 2 })),
          el('span.ai-hint', t('ai.talk.more'))))
    ];
  }
  function chatView() {
    var hist = AI.hist.filter(function (h) { return h.book === RD.S.M.book.id; });
    var list = el('ul.ai-list', { 'aria-label': t('ai.chat.h') }, hist.map(function (h) {
      return el('li', el('div.ai-hitem', el('b', h.label), el('p.ai-hint', BS.fmt.date(h.when) + ' · ' + (h.notSure ? t('ai.notsure.short') : h.text.slice(0, 140))),
        h.cites && h.cites.length ? el('div.ai-row', h.cites.slice(0, 3).map(function (c) { return el('button.ai-cite', { type: 'button', onclick: function () { AI.goCite(c); } }, citeLabel(c)); })) : null));
    }));
    return [
      el('div.ai-row', el('h4.ai-ph', t('ai.chat.h')), el('button.ns-btn', { type: 'button', 'data-k': 'clearhist', onclick: function () { AI.clearHist(); } }, t('ai.chat.clear'))),
      hist.length ? list : el('p.ai-hint', t('ai.chat.empty')),
      el('div.ai-row', el('button.ns-btn', { type: 'button', 'data-k': 'back', onclick: function () { AI.ui.mode = 'idle'; refresh(); } }, t('ai.back')))
    ];
  }
  AI.clearHist = function () {
    var b = RD.S ? RD.S.M.book.id : '';
    AI.hist = AI.hist.filter(function (h) { return h.book !== b; }); saveHist();
    ui.toast(t('ai.chat.cleared')); refresh();
  };
  function glossaryView() {
    var U = AI.ui, g = U.res && U.res.glossary;
    var body = g && g.length ? el('ul.ai-list', { 'aria-label': t('ai.gl.h') }, g.map(function (x) {
      return el('li', el('div.ai-gl', el('span.ai-gl-t', { lang: RD.S.M.lang }, x.term), el('span.ai-hint', t('ai.gl.n', { count: fmt(x.count) })), el('button.ai-cite', { type: 'button', onclick: function () { AI.goCite(x.cite); } }, citeLabel(x.cite))));
    })) : el('p.ai-hint', t('ai.gl.none'));
    return [spoilerLine(), el('h4.ai-ph', t('ai.gl.h')), el('p.ai-hint', t('ai.gl.d')), body, backRow()];
  }
  function studyView() {
    var s = AI.ui.res && AI.ui.res.study, n = [chapterLine(), el('h4.ai-ph', t('ai.study.h'))];
    if (!s || AI.ui.res.notSure) { n.push(el('p.ai-hint', t('ai.study.none'))); n.push(backRow()); return n; }
    n.push(el('h4.ai-ph', t('ai.study.ideas')), el('div.ai-ans', s.ideas.map(function (c) { return [el('p.ai-claim', c.text), el('button.ai-cite', { type: 'button', onclick: function () { AI.goCite(c.cite); } }, citeLabel(c.cite))]; })));
    n.push(el('h4.ai-ph', t('ai.study.q')), el('ol.ai-list', s.questions.map(function (q) { return el('li', el('p.ai-claim', q.text), el('button.ai-cite', { type: 'button', onclick: function () { AI.goCite(q.cite); } }, citeLabel(q.cite))); })));
    n.push(el('h4.ai-ph', t('ai.study.cards')), el('ul.ai-list', s.cards.map(function (c) { return el('li', el('dl.ai-card', el('dt', { lang: RD.S.M.lang }, c.term), el('dd', { lang: RD.S.M.lang }, c.text), el('dd', el('button.ai-cite', { type: 'button', onclick: function () { AI.goCite(c.cite); } }, citeLabel(c.cite))))); })));
    n.push(backRow());
    return n;
  }
  function mindView() {
    var m = AI.ui.res && AI.ui.res.map, n = [chapterLine(), el('h4.ai-ph', t('ai.mind.h')), el('p.ai-hint', t('ai.mind.d'))];
    if (!m || AI.ui.res.notSure) { n.push(el('p.ai-hint', t('ai.mind.none')), backRow()); return n; }
    var N = m.nodes.length, pts = m.nodes.map(function (x, i) {
      var a = (i / N) * Math.PI * 2 - Math.PI / 2, r = N === 1 ? 0 : 34;
      return { x: 50 + Math.cos(a) * r, y: 50 + Math.sin(a) * r };
    });
    var map = el('div.ai-map', { role: 'group', 'aria-label': t('ai.mind.h') });
    var svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false'); svg.setAttribute('class', 'ai-lines');
    m.edges.forEach(function (e) {
      var ia = m.nodes.findIndex(function (x) { return x.key === e.a; }), ib = m.nodes.findIndex(function (x) { return x.key === e.b; });
      if (ia < 0 || ib < 0) return;
      var ln = doc.createElementNS('http://www.w3.org/2000/svg', 'line');
      ln.setAttribute('x1', pts[ia].x); ln.setAttribute('y1', pts[ia].y); ln.setAttribute('x2', pts[ib].x); ln.setAttribute('y2', pts[ib].y);
      svg.appendChild(ln);
    });
    map.appendChild(svg);
    var nodes = m.nodes.map(function (x, i) {
      var b = el('button.ai-node', { type: 'button', 'data-i': String(i), 'data-k': 'node' + i, 'data-c': String(i % 5), style: { left: pts[i].x + '%', top: pts[i].y + '%' }, onclick: function () { AI.goCite(x.cite); }, onkeydown: function (e) { mapKey(e, i, N); } }, el('span', { lang: RD.S.M.lang }, x.term));
      b.setAttribute('aria-label', t('ai.node.label', { term: x.term, page: fmt(x.cite.page) }));
      return b;
    });
    nodes.forEach(function (b) { map.appendChild(b); });
    var list = el('ul.ai-list', { 'aria-label': t('ai.mind.list') }, m.edges.map(function (e) {
      var A = m.nodes.filter(function (x) { return x.key === e.a; })[0], B = m.nodes.filter(function (x) { return x.key === e.b; })[0];
      return A && B ? el('li', el('p.ai-claim', t('ai.mind.rel', { a: A.term, b: B.term })), el('button.ai-cite', { type: 'button', onclick: function () { AI.goCite(e.cite); } }, citeLabel(e.cite))) : null;
    }));
    n.push(map, el('h4.ai-ph', t('ai.mind.list')), list, backRow());
    return n;
  }
  function mapKey(e, i, N) {
    var k = e.key, d = k === 'ArrowRight' || k === 'ArrowDown' ? 1 : k === 'ArrowLeft' || k === 'ArrowUp' ? -1 : 0;
    if (!d) return; e.preventDefault();
    var nx = (i + d + N) % N, b = doc.querySelector('.ai-node[data-i="' + nx + '"]'); if (b) b.focus();
  }
  function chapterLine() { return el('p.ai-badge-s', t('ai.scope.chapter', { chapter: curChapter() })); }
  function spoilerLine() { return el('p.ai-badge-s', t('ai.spoiler', { page: fmt(RD.S.eng.state().page) })); }
  function backRow() { return el('div.ai-row', el('button.ns-btn', { type: 'button', 'data-k': 'back', onclick: function () { AI.ui.mode = 'idle'; AI.ui.res = null; refresh(); } }, t('ai.back'))); }

  function offView() {
    return [el('div.ai-off', el('div.ai-off-mascot', BS.mascot('sleeping', 'full'), el('p.ai-claim', t('ai.off.p'))), el('p.ai-hint', t('ai.off.net')), el('div.ai-row', el('button.ns-btn.ns-btn-primary', { type: 'button', 'data-k': 'setup', onclick: openSettings }, t('ai.setup'))))];
  }

  AI.panel = function () {
    ensureUi();
    var U = AI.ui, mode = !AI.cfg.use && U.mode !== 'chat' && U.mode !== 'talk' ? 'off' : U.mode, body;
    var head = el('div.ai-hd', mode === 'off' ? null : BS.mascot(mascotPose(mode), 'bust'), el('div.ai-ht', el('h3.ai-t', t('ai.title')), el('p.ai-sub', { lang: BS.lang }, t('ai.apprentice'))));
    if (mode === 'off') body = offView();
    else if (mode === 'busy') body = [notice(U.notice)].concat(busyView());
    else if (mode === 'answer') body = [notice(U.notice)].concat(answerView());
    else if (mode === 'glossary') body = glossaryView();
    else if (mode === 'study') body = studyView();
    else if (mode === 'mind') body = mindView();
    else if (mode === 'chat') body = chatView();
    else if (mode === 'talk') body = talkView();
    else body = idleView();
    var meterN = (mode === 'off' || mode === 'chat' || mode === 'talk') ? null : meter();
    var root = el('div.ai', { 'data-mode': mode, 'data-style': BS.isSmithy() ? 'smithy' : 'minimal' }, head, body, meterN);
    /* A mouse press on a button must not drop the book selection (same method as the reader's selection bar); text fields are free */
    root.addEventListener('mousedown', function (e) { if (e.target.closest && e.target.closest('button')) e.preventDefault(); });
    return root;
  };
  RD.aiBody = function () { return AI.panel(); };
  /* When the selection changes the box and the scope row update live (without rebuilding the whole panel) */
  doc.addEventListener('selectionchange', function () {
    if (!RD.S || RD.S.panel !== 'ai' || !AI.ui || AI.ui.mode !== 'idle') return;
    var box = doc.querySelector('.ai-field[data-sel]'); if (!box) return;
    clearTimeout(AI.selT); AI.selT = setTimeout(function () { if (RD.S && RD.S.panel === 'ai' && AI.ui.mode === 'idle') refresh(); }, 120);
  });

  /* ---------------------------------------------------------------- Settings > AI */
  function sec(title, desc, kids) {
    var id = BS.misc.uid('ai');
    return el('section.se-sec' + (BS.misc.smithy() ? '.ns-plate' : ''), { 'aria-labelledby': id }, el('h3.se-h', { id: id }, BS.misc.lab(title)), desc ? el('p.se-hd', desc) : null, el('div.se-body', kids));
  }
  function setCfg(k, v) { AI.cfg[k] = v; saveCfg(); }
  /* Settings > AI (product order): pick a preset -> key (if not local) -> "Test connection"; address/model/timeout/headers live in the collapsible "Advanced" section.
     The key field is hidden when the address is local (localhost); if the model name is empty the test opens Advanced and points at the field. */
  AI.settings = function () {
    var M = BS.misc;
    var out = el('p.ai-test', { role: 'status', 'aria-live': 'polite' });
    var badgeHost = el('div'); function paintBadge() { var l = AI.locality(AI.cfg.base); badgeHost.textContent = ''; badgeHost.appendChild(badge(l)); }
    var base = el('input.mi-input', { type: 'url', 'aria-label': t('ai.set.base'), placeholder: 'https://…', value: AI.cfg.base, 'data-fk': 'base', autocomplete: 'off', spellcheck: 'false' });
    var model = el('input.mi-input', { type: 'text', 'aria-label': t('ai.set.model'), placeholder: t('ai.set.model.ph'), value: AI.cfg.model, 'data-fk': 'model', autocomplete: 'off', spellcheck: 'false' });
    model.addEventListener('input', function () { setCfg('model', model.value.trim()); });
    var list = el('ul.ai-models', { 'aria-label': t('ai.set.models') });
    var modelQuery = el('input.mi-input', { type: 'search', 'aria-label': t('ai.set.models.search'), placeholder: t('ai.set.models.search'), 'data-fk': 'model-search', autocomplete: 'off', spellcheck: 'false' });
    modelQuery.hidden = true;
    /* Fake model list: sample names, not fetched from the provider (prototype). Search uses fold(). */
    function paintModels() {
      list.textContent = '';
      var q = BS.fold(modelQuery.value.trim());
      var models = AI.provider().models.filter(function (m) { return !q || BS.fold(m).indexOf(q) >= 0; });
      models.forEach(function (m) { list.appendChild(el('li', el('button.ns-btn', { type: 'button', onclick: function () { model.value = m; setCfg('model', m); BS.announce(t('ai.set.model.set', { model: m })); } }, m))); });
      BS.announce(t('ai.set.models.loaded', { count: models.length }));
    }
    function loadModels() {
      modelQuery.hidden = false;
      paintModels();
    }
    modelQuery.addEventListener('input', paintModels);
    var key = el('input.mi-input', { type: 'password', 'aria-label': t('ai.set.key'), placeholder: '••••••••', autocomplete: 'off', spellcheck: 'false', 'data-fk': 'key', value: SECRET.key });
    key.addEventListener('input', function () { SECRET.key = key.value; });
    var show = el('button.ns-btn', { type: 'button', 'data-fk': 'showkey', 'aria-pressed': 'false', onclick: function () { var on = key.type === 'password'; key.type = on ? 'text' : 'password'; show.textContent = on ? t('ai.set.key.hide') : t('ai.set.key.show'); show.setAttribute('aria-pressed', on ? 'true' : 'false'); } }, t('ai.set.key.show'));
    var keyBox = el('div.ai-field.ai-keybox', el('label.ai-ph', { for: 'ai-key' }, t('ai.set.key')), el('div.ai-keyrow', key, show), el('p.ai-hint', t('ai.set.key.note')), el('p.ai-hint', t('ai.set.key.proto')));
    key.id = 'ai-key';
    var keyLocal = el('p.ai-hint.ai-keylocal', t('ai.set.key.local'));
    function paintKey() { var local = AI.locality(AI.cfg.base).kind === 'local' && !SECRET.key; keyBox.hidden = local; keyLocal.hidden = !local; }
    base.addEventListener('input', function () { setCfg('base', base.value.trim()); paintBadge(); paintKey(); });
    var hdr = el('textarea.mi-input.ai-ta', { rows: 2, 'aria-label': t('ai.set.hdr'), placeholder: t('ai.set.hdr.ph'), 'data-fk': 'hdr', spellcheck: 'false' });
    hdr.value = SECRET.headers; hdr.addEventListener('input', function () { SECRET.headers = hdr.value; });
    var pin = el('input.mi-input.num', { type: 'number', min: '0', step: '0.01', 'aria-label': t('ai.set.pin'), placeholder: '0.00', value: AI.cfg.priceIn, 'data-fk': 'pin' });
    var pout = el('input.mi-input.num', { type: 'number', min: '0', step: '0.01', 'aria-label': t('ai.set.pout'), placeholder: '0.00', value: AI.cfg.priceOut, 'data-fk': 'pout' });
    pin.addEventListener('input', function () { setCfg('priceIn', pin.value); }); pout.addEventListener('input', function () { setCfg('priceOut', pout.value); });
    var warnAsk = el('div');
    function paintAsk() { warnAsk.textContent = ''; if (!AI.cfg.askEach) warnAsk.appendChild(M.note('warn', [el('b', t('ai.set.ask.off.h')), el('span', t('ai.set.ask.off'))])); }
    paintAsk();
    var adv = el('details.ai-adv', { 'data-fk': 'adv' });
    /* Connection test: a short call simulation; no user text is sent (only the address and key are checked) */
    function runTest() {
      var kind = testRes || (AI.cfg.model ? AI.probe() : 'nomodel');
      var msg = { ok: 'ai.test.ok', auth: 'ai.test.auth', net: 'ai.test.net', nomodel: 'ai.test.nomodel', invalid: 'ai.test.invalid' }[kind] || 'ai.test.invalid';
      var tone = kind === 'ok' ? 'ok' : (kind === 'auth' || kind === 'net') ? 'danger' : 'warn';
      out.textContent = ''; out.setAttribute('data-kind', kind);
      out.appendChild(M.note(tone, [el('span', t(msg))]));
      if (kind === 'auth') out.appendChild(el('p.ai-test-detail', t('ai.test.detail.auth')));
      if (kind === 'invalid') out.appendChild(el('p.ai-test-detail', t('ai.test.detail.invalid')));
      BS.announce(t(msg));
      if (kind === 'nomodel') { adv.open = true; model.focus(); }
    }
    var tog = function (k, label, desc, after) { return M.row(label, desc, function (id, did) { return M.toggle(AI.cfg[k], function (v) { setCfg(k, v); if (after) after(); }, { labelledby: id, describedby: did, fk: 'ai-' + k }); }); };
    /* Apprentice mascot (product: Settings.tsx CirakTab): sleeps while off, waves while on; refreshed when the key changes. */
    var mascotCard = el('div.ns-mascot-card', { 'data-ai-mascot': '' });
    function paintMascot() { var on = !!AI.cfg.use; mascotCard.setAttribute('data-ai-mascot', on ? 'on' : 'off'); mascotCard.textContent = ''; mascotCard.append(BS.mascot(on ? 'waving' : 'sleeping', 'full'), el('p.ns-mascot-card-p', t(on ? 'ai.set.mascot.on' : 'ai.set.mascot.off'))); }
    paintMascot();
    var useRow = tog('use', t('ai.set.use'), t('ai.set.use.d'), paintMascot);
    var keepRow = M.row(t('ai.set.keep'), t('ai.set.keep.d'), function (id, did) { return [M.toggle(AI.cfg.keepHist, function (v) { setCfg('keepHist', v); if (!v) BS.ls(HIST_KEY, ''); }, { labelledby: id, describedby: did, fk: 'ai-keepHist' }), el('button.ns-btn', { type: 'button', 'data-fk': 'clearhist', onclick: function () { AI.clearHist(); } }, t('ai.chat.clear'))]; });
    /* Preset cards (radiogroup): a choice only fills in the address; it does not connect to the network */
    var KIND = { openai: 'cloud', anthropic: 'cloud', gemini: 'cloud', openrouter: 'cloud', deepseek: 'cloud', 'opencode-go': 'cloud', ollama: 'local', lmstudio: 'local', custom: 'custom' };
    var cards = el('div.ai-pcards', { role: 'radiogroup', 'aria-label': t('ai.set.prov') }, C.providers.map(function (p) {
      var on = AI.cfg.provider === p.id;
      return el('button.ai-pcard', { type: 'button', role: 'radio', 'aria-checked': on ? 'true' : 'false', tabindex: on ? '0' : '-1', 'data-fk': 'prov-' + p.id, 'data-v': p.id, onclick: function () { choose(p.id); } },
        el('span.ai-pcard-n', t('ai.prov.' + p.id)), el('span.ai-pcard-k', t('ai.prov.kind.' + KIND[p.id])));
    }));
    function markCards() { Array.prototype.forEach.call(cards.children, function (b) { var on = b.getAttribute('data-v') === AI.cfg.provider; b.setAttribute('aria-checked', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; }); }
    function choose(id) {
      var np = C.providers.filter(function (p) { return p.id === id; })[0] || C.providers[0];
      setCfg('provider', id); setCfg('base', np.base); setCfg('model', ''); base.value = np.base; model.value = ''; list.textContent = ''; out.textContent = '';
      markCards(); paintBadge(); paintKey(); BS.announce(t('ai.set.prov.on'));
      if (KIND[id] === 'custom' || KIND[id] === 'local') adv.open = true;
    }
    cards.addEventListener('keydown', function (e) {
      var k = e.key, d = k === 'ArrowRight' || k === 'ArrowDown' ? 1 : k === 'ArrowLeft' || k === 'ArrowUp' ? -1 : 0; if (!d) return;
      e.preventDefault(); var all = Array.prototype.slice.call(cards.children), i = all.indexOf(doc.activeElement); if (i < 0) return;
      var nx = all[(i + d + all.length) % all.length]; nx.focus(); nx.click();
    });
    var presetBtn = el('button.ns-btn', { type: 'button', 'data-fk': 'preset', onclick: function () { var p = C.preset; setCfg('provider', p.provider); setCfg('base', p.base); setCfg('model', p.model); base.value = p.base; model.value = p.model; markCards(); paintBadge(); paintKey(); BS.announce(t('ai.set.preset.on')); } }, t('ai.set.preset.apply'));
    var testBtn = el('button.ns-btn.ns-btn-primary', { type: 'button', 'data-fk': 'test', onclick: runTest }, t('ai.test'));
    adv.appendChild(el('summary', el('span.ai-adv-ic', { 'aria-hidden': 'true' }, M.icon('arrowdown')), el('span', t('ai.set.adv'))));
    [el('p.ai-hint', t('ai.set.adv.d')),
      M.row(t('ai.set.base'), t('ai.set.base.d'), base), el('div.ai-field', badgeHost),
      M.row(t('ai.set.model'), t('ai.set.model.d'), function () { return [model, el('button.ns-btn', { type: 'button', 'data-fk': 'loadm', onclick: loadModels }, t('ai.set.models.load'))]; }), modelQuery, list,
      M.row(t('ai.set.timeout'), t('ai.set.timeout.d'), M.seg(C.timeouts.map(function (n) { return { v: String(n), label: t('ai.set.sec', { n: n }) }; }), String(AI.cfg.timeout), function (v) { setCfg('timeout', +v); }, { label: t('ai.set.timeout'), fk: 'timeout' })),
      M.row(t('ai.set.hdr'), t('ai.set.hdr.d'), hdr), M.row(t('ai.set.preset'), t('ai.set.preset.d'), presetBtn)
    ].forEach(function (n) { adv.appendChild(n); });
    paintBadge(); paintKey();
    var bodies = [
      sec(t('ai.set.h'), t('ai.set.d'), [mascotCard, useRow, tog('askEach', t('ai.set.ask'), t('ai.set.ask.d'), paintAsk), warnAsk, tog('showSent', t('ai.set.sent'), t('ai.set.sent.d')), keepRow]),
      sec(t('ai.set.prov.h'), t('ai.set.prov.d'), [el('p.ai-ph', t('ai.set.prov')), cards, keyBox, keyLocal, el('div.ai-row', testBtn), out, el('p.ai-hint', t('ai.test.d')), adv]),
      sec(t('ai.set.cost.h'), t('ai.set.cost.d'), [M.row(t('ai.set.pin'), null, pin), M.row(t('ai.set.pout'), null, pout)])
    ];
    return bodies;
  };
  /* Test result is only for prototype screenshots (aistate=test-*): in the user flow the probe (AI.probe) decides */
  if (FORCED === 'test-ok') testRes = 'ok'; else if (FORCED === 'test-auth') testRes = 'auth'; else if (FORCED === 'test-net') testRes = 'net';
})();
