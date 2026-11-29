/* views/misc-settings.js — Settings / Personalize (full page, ?view=settings). Tabs: Appearance, Language, Reading, Library, Data & privacy, Accessibility, About.
   Settings apply instantly (BS.prefs; localStorage only for "remember"). Theme/language are reflected to the shell via BS.set. Network: BookSmith makes no network requests on its own;
   the WebView2 note is written honestly. The data location is stated neutrally: %APPDATA%\BookSmith and %LOCALAPPDATA%\BookSmith. Prototype: pickers/backup are not real (notice). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, ui = BS.ui, doc = document, M = BS.misc, D = BS.data.misc, P = BS.prefs;
  var TABS = ['appearance', 'language', 'reading', 'library', 'data', 'ai', 'a11y', 'about'];   // ai: Apprentice (views/ai.js, BS.ai.settings)
  var TICON = { appearance: 'palette', language: 'globe', reading: 'book', library: 'folder', data: 'shield', ai: 'spark', a11y: 'eye', about: 'info' };
  var S = null, R = {}, cleanups = [], folders = null;

  function proto(key) { ui.toast(t(key || 'set.proto')); }
  /* write a preference: if it fails, a visible warning (the setting stays in effect for this session) */
  function save(k, v) { var ok = P.set(k, v); refreshBanner(); return ok; }
  function refreshBanner() {
    if (!R.banner) return;
    R.banner.textContent = '';
    if (!M.saveFailed) return;
    R.banner.appendChild(M.note('danger', [el('b', t('set.err.h')), el('span', t('set.err.p'))], [
      el('button.ns-btn.ns-btn-plate', { type: 'button', onclick: function () { M.setFail(false); BS.setParams({ state: null }); M.saveFailed = false; refreshBanner(); ui.toast(t('set.err.ok')); } }, t('set.err.retry')),
      el('button.ns-btn', { type: 'button', onclick: function () { proto('set.proto.open'); } }, t('set.data.open'))], { role: 'alert' }));
  }

  function sec(title, desc, kids) {
    var id = M.uid('sh');
    return el('section.se-sec' + (M.smithy() ? '.ns-plate' : ''), { 'aria-labelledby': id }, el('h3.se-h', { id: id }, M.lab(title)), desc ? el('p.se-hd', desc) : null, el('div.se-body', kids));
  }
  function kbd(keys) { return el('span.se-keys', keys.map(function (k, i) { return [i ? el('span.se-plus', { 'aria-hidden': 'true' }, '+') : null, el('kbd.se-kbd', M.key(k))]; })); }
  function btn(label, onclick, o) { o = o || {}; return el('button.ns-btn' + (o.primary ? '.ns-btn-primary' : '.ns-btn-plate'), { type: 'button', onclick: onclick, 'data-fk': o.fk || null, disabled: o.disabled ? '' : null }, o.icon ? M.icon(o.icon) : null, el('span', label)); }
  function pref(k, v) { return save(k, v); }

  /* ------------------------------------------------ tabs */
  function appearance() {
    var size = P.get('readSize'), fam = P.get('readFont');
    var prev = el('div.se-preview', { style: { '--s': String(size / 100) }, 'data-font': fam }, el('p.se-pv-t', t('set.rt.pv.h')), el('p.se-pv-p', { lang: BS.lang }, t('set.rt.pv.p')));
    return [
      sec(t('set.app.theme'), t('set.app.theme.d'), [M.themeCards()]),
      sec(t('set.rt.h'), t('set.rt.d'), [M.readingCards(), prev,
        M.row(t('set.rt.font'), t('set.rt.font.d'), M.seg([{ v: 'serif', label: t('set.rt.font.serif') }, { v: 'sans', label: t('set.rt.font.sans') }], fam, function (v) { pref('readFont', v); prev.setAttribute('data-font', v); }, { label: t('set.rt.font'), fk: 'font' })),
        M.row(t('set.rt.size'), t('set.rt.size.d'), function (id) { return M.range(85, 150, 5, size, function (v, commit) { prev.style.setProperty('--s', String(v / 100)); if (commit) pref('readSize', v); }, { labelledby: id, fmt: function (v) { return BS.fmt.pct(v / 100); }, fk: 'size' }); })]),
      sec(t('set.anim'), t('set.anim.d'), [M.row(t('set.anim.row'), t('set.anim.rowd'), function (id) { return M.toggle(P.get('anim'), function (v) { pref('anim', v); }, { labelledby: id, fk: 'anim' }); })]),
      sec(t('settings.workshop.h'), t('settings.workshop.d'), [M.row(t('settings.workshop.row'), t('settings.workshop.rowd'), function (id) { return M.toggle(P.get('workshop'), function (v) { pref('workshop', v); }, { labelledby: id, fk: 'workshop' }); })]),
      sec(t('settings.sound.h'), t('settings.sound.d'), [M.row(t('settings.sound.row'), null, function (id) { return M.toggle(BS.ambient.isOn(), function () { BS.ambient.toggle(); }, { labelledby: id, fk: 'sound' }); })]),
      sec(t('set.hw.h'), t('set.hw.d'), [M.row(t('set.hw.row'), t('set.hw.rowd'), function (id) { return M.toggle(P.get('hwaccel'), function (v) { pref('hwaccel', v); }, { labelledby: id, fk: 'hwaccel' }); }), el('p.se-hd', { role: 'note' }, t('set.hw.restart')), el('p.se-hd', { role: 'note' }, t('set.hw.safe'))]),
      sec(t('te.set.h'), t('te.set.d'), [M.row(t('te.set.open'), t('te.set.open.d'), btn(t('te.set.open.go'), function () { BS.go('themes'); }, { icon: 'palette', fk: 'themes' }))]),
    ];
  }
  function language() {
    var iso = D.today, dt = new Date(iso + 'T12:00:00Z');
    var ex = el('dl.se-ex', { 'aria-label': t('set.lang.ex') },
      [['set.lang.ex.date', new Intl.DateTimeFormat(BS.lang, { dateStyle: 'long', timeZone: 'utc' }).format(dt)], ['set.lang.ex.num', new Intl.NumberFormat(BS.lang, { maximumFractionDigits: 2 }).format(1234567.891)], ['set.lang.ex.rel', BS.fmt.rel(D.addDays(iso, -3))], ['set.lang.ex.dur', M.dur(145)], ['set.lang.ex.sort', t('set.lang.ex.words').split('|').sort(BS.cmpTr).join(', ')]].map(function (r) { return [el('dt', t(r[0])), el('dd', r[1])]; }));
    return [sec(t('set.lang.h'), t('set.lang.d'), [M.langCards()]), sec(t('set.lang.ex'), t('set.lang.ex.d'), [ex])];
  }
  /* text layout (TXT/MD/EPUB): preset + line spacing, column width, font, margin; live preview.
     Same values as the reader's Aa/View dialog (rd.set); product counterpart: Settings.tsx TypographySettings + useTypography (Rust settings). */
  function typoSection() {
    var R0 = BS.rd, st = R0.loadSettings(), box;
    st.preset = R0.presetOf(st);
    function persist() { var g = R0.jget('rd.set', {}); g.lh = st.lh; g.measure = st.measure; g.font = st.font; g.margin = st.margin; g.preset = st.preset; R0.jset('rd.set', g); }
    function change(k, v, fk) {
      st[k] = v; st.preset = R0.presetOf(st); persist();
      var next = typoSection(); box.replaceWith(next);
      var again = next.querySelector('[data-fk="' + fk + '-' + v + '"]'); if (again) again.focus();
    }
    function applyPreset(name) {
      var p = R0.PRESETS[name]; st.lh = p.lh; st.measure = p.measure; st.font = p.font; st.margin = p.margin; st.preset = name; persist();
      var next = typoSection(); box.replaceWith(next);
      var again = next.querySelector('[data-fk="tpre-' + name + '"]'); if (again) again.focus();
    }
    var lhNames = ['tight', 'normal', 'relaxed'];
    var prev = el('div.se-preview.se-tpv', { 'data-tpv': '', 'data-lh': String(st.lh), 'data-measure': st.measure, 'data-font': st.font, 'data-margin': st.margin, 'aria-label': t('typo.preview') },
      el('p.se-pv-t', t('typo.preview')), el('h3.se-tpv-h', t('typo.sample.h')), el('p.se-pv-p', { lang: BS.lang }, t('typo.sample.p')));
    var presetOpts = ['comfortable', 'balanced', 'compact', 'custom'].map(function (v) { return { v: v, label: t('typo.preset.' + v) }; });
    box = sec(t('typo.title'), t('settings.reading.typo.d'), [
      M.row(t('typo.preset'), null, M.seg(presetOpts, st.preset, function (v) { if (v !== 'custom') applyPreset(v); }, { label: t('typo.preset'), fk: 'tpre' })),
      M.row(t('typo.lines'), null, M.seg(R0.LH.map(function (v, i) { return { v: String(v), label: t('typo.lines.' + lhNames[i]) }; }), String(st.lh), function (v) { change('lh', parseFloat(v), 'tlh'); }, { label: t('typo.lines'), fk: 'tlh' })),
      M.row(t('typo.measure'), null, M.seg([{ v: 's', label: t('typo.measure.narrow') }, { v: 'm', label: t('typo.measure.medium') }, { v: 'l', label: t('typo.measure.wide') }], st.measure, function (v) { change('measure', v, 'tms'); }, { label: t('typo.measure'), fk: 'tms' })),
      M.row(t('rd.font'), st.font === 'book' ? t('typo.font.book.d') : null, M.seg([{ v: 'book', label: t('rd.font.book') }, { v: 'serif', label: t('rd.font.serif') }, { v: 'sans', label: t('rd.font.sans') }], st.font, function (v) { change('font', v, 'tft'); }, { label: t('rd.font'), fk: 'tft' })),
      M.row(t('rd.margin'), null, M.seg([{ v: 's', label: t('rd.margin.s') }, { v: 'm', label: t('rd.margin.m') }, { v: 'l', label: t('rd.margin.l') }], st.margin, function (v) { change('margin', v, 'tmg'); }, { label: t('rd.margin'), fk: 'tmg' })),
      prev, el('p.se-hd', t('typo.unsupported')),
    ]);
    return box;
  }
  /* Notebook files: optional Markdown mirror; OFF by default. Turning it off does not delete the files, and the user is told so.
     Product counterpart: src/screens/settings/NotebookMirrorSection.tsx (the status comes from Rust; here a sample count). */
  var mirror = { on: false, kept: 0 };
  function mirrorBooks() { var seen = {}; BS.data.highlights.concat(BS.data.notebookExtra || []).forEach(function (h) { seen[h.book] = 1; }); return Object.keys(seen).length; }
  function mirrorSection() {
    var status = el('span.mi-row-note', { 'data-bs-mirror-status': '' }), kept = el('span.mi-row-note', { 'data-bs-mirror-kept': '' }), folder = el('span.mi-row-note', { lang: 'en' }, t('mirror.folder', { folder: 'BookSmith/Defter' }));
    function paint() {
      status.textContent = mirror.on ? t('mirror.status.idle', { count: mirrorBooks() }) : t('mirror.status.off');
      kept.textContent = !mirror.on && mirror.kept > 0 ? t('mirror.kept', { count: mirror.kept }) : ''; kept.hidden = !kept.textContent;
    }
    var row = M.row(t('mirror.row'), t('mirror.rowd'), function (id, did) {
      return M.toggle(mirror.on, function (v) { mirror.on = v; if (v) mirror.kept = 0; else mirror.kept = mirrorBooks(); paint(); BS.announce(v ? t('set.on') : t('mirror.kept', { count: mirror.kept })); }, { labelledby: id, describedby: did, fk: 'mirror' });
    });
    row.querySelector('.mi-row-t').append(status, folder, kept); paint();
    return sec(t('mirror.h'), t('mirror.d'), [row]);
  }
  function reading() {
    var amb = P.get('ambience');
    var vol = M.range(0, 100, 5, P.get('volume'), function (v, c) { if (c) pref('volume', v); }, { fmt: function (v) { return BS.fmt.pct(v / 100); }, label: t('set.rd.vol'), disabled: amb === 'off', fk: 'vol' });
    var ambSeg = M.seg(['off', 'hearth', 'rain', 'quiet'].map(function (v) { return { v: v, label: t('set.rd.amb.' + v) }; }), amb, function (v) { pref('ambience', v); var r = vol.querySelector('input'); r.disabled = v === 'off'; }, { label: t('set.rd.amb'), fk: 'amb' });
    var rows = D.shortcuts.map(function (s) { return el('tr', el('th', { scope: 'row' }, kbd(s[1])), el('td', t('set.sc.' + s[2])), el('td.se-ctx', t('set.sc.ctx.' + s[0]))); });
    return [
      sec(t('te.set.book'), t('te.set.book.d'), [M.row(t('te.set.remember'), t('te.set.remember.d'), function (id, did) {
        return M.toggle(BS.bookTheme.remember(), function (v) { BS.bookTheme.setRemember(v); BS.announce(v ? t('set.on') : t('set.off')); }, { labelledby: id, describedby: did, fk: 'remember' });
      })]),
      typoSection(),
      sec(t('set.rd.page'), null, [
        M.row(t('set.rd.mode'), t('set.rd.mode.d'), M.seg([{ v: 'paged', label: t('set.rd.mode.paged') }, { v: 'scroll', label: t('set.rd.mode.scroll') }], P.get('readMode'), function (v) { pref('readMode', v); }, { label: t('set.rd.mode'), fk: 'mode' })),
        M.row(t('set.rd.wheel'), t('set.rd.wheel.d'), M.seg([{ v: 'scroll', label: t('set.rd.wheel.scroll') }, { v: 'zoom', label: t('set.rd.wheel.zoom') }], P.get('readWheel'), function (v) { pref('readWheel', v); }, { label: t('set.rd.wheel'), fk: 'wheel' })),
        M.row(t('set.rd.anim'), t('set.rd.anim.d'), M.seg([{ v: 'none', label: t('set.rd.anim.none') }, { v: 'soft', label: t('set.rd.anim.soft') }], P.get('pageAnim'), function (v) { pref('pageAnim', v); }, { label: t('set.rd.anim'), fk: 'anim' })),
        M.row(t('set.rd.edge'), t('set.rd.edge.d'), function (id) { return M.toggle(P.get('edgeTurn'), function (v) { pref('edgeTurn', v); }, { labelledby: id, fk: 'edge' }); }),
        M.row(t('set.rd.quiet'), t('set.rd.quiet.d'), function (id) { return M.toggle(P.get('quiet'), function (v) { pref('quiet', v); }, { labelledby: id, fk: 'quiet' }); }),
        M.row(t('set.rd.here'), t('set.rd.here.d'), function (id) { return M.toggle(P.get('hereMarker'), function (v) { pref('hereMarker', v); }, { labelledby: id, fk: 'here' }); }),
      ]),
      sec(t('set.rd.atm'), t('set.rd.atm.d'), [
        M.row(t('set.rd.amb'), t('set.rd.amb.d'), ambSeg), M.row(t('set.rd.vol'), null, vol),
        M.row(t('set.rd.focus'), t('set.rd.focus.d'), function (id) { return M.range(5, 90, 5, P.get('focusMin'), function (v, c) { if (c) pref('focusMin', v); }, { labelledby: id, fmt: function (v) { return M.dur(v); }, fk: 'focus' }); }),
        M.row(t('set.rd.sfx'), t('set.rd.sfx.d'), function (id) { return M.toggle(P.get('sfx'), function (v) { pref('sfx', v); }, { labelledby: id, fk: 'sfx' }); }),
      ]),
      mirrorSection(),
      sec(t('set.sc.h'), null, [
        M.row(t('set.sc.accel'), t('set.sc.accel.d'), function (id, did) { return M.toggle(P.get('accel'), function (v) { pref('accel', v); BS.announce(v ? t('set.sc.accel.on') : t('set.sc.accel.off')); }, { labelledby: id, describedby: did, fk: 'accel' }); }),
        el('table.se-table', { 'aria-label': t('set.sc.list') }, el('thead', el('tr', ['set.sc.col.keys', 'set.sc.col.does', 'set.sc.col.where'].map(function (k) { return el('th', { scope: 'col' }, t(k)); }))), el('tbody', rows)),
      ]),
    ];
  }
  function library() {
    var box = el('div.se-folders'), act = el('div.se-folder-act');
    function paint() {
      box.textContent = '';
      if (!folders.length) { box.appendChild(el('div.se-nofolder', { role: 'status' }, el('h4', t('set.lib.none.h')), el('p', t('set.lib.none.p')), btn(t('set.lib.add'), function () { BS.portable.folderDialog(); }, { primary: true, icon: 'plus' }))); return; }
      folders.forEach(function (f) {
        var miss = f.status === 'missing';
        var li = el('div.se-folder', { 'data-status': f.status, role: 'group', 'aria-label': f.path },
          el('span.se-fic', { 'aria-hidden': 'true' }, M.icon(miss ? 'warn' : 'folder')),
          el('div.se-ft', el('span.se-path', { lang: 'en' }, f.path), el('span.se-fm', miss ? t('set.lib.missing.s', { when: BS.fmt.rel(D.addDays(D.today, f.scanned)) }) : t('set.lib.scanned', { count: f.books, when: BS.fmt.rel(D.addDays(D.today, f.scanned)) }))),
          el('div.se-fa', miss ? null : btn(t('set.lib.rescan'), function () { rescan(f, li); }, { icon: 'refresh', fk: 'rs-' + f.id }), btn(t('set.lib.remove'), function () { removeFolder(f); }, { fk: 'rm-' + f.id })));
        if (miss) li.appendChild(M.note('warn', [el('b', t('set.lib.miss.h')), el('span', t('set.lib.miss.p'))], [btn(t('set.lib.locate'), function () { proto('set.proto.picker'); }, { primary: true, fk: 'loc-' + f.id }), btn(t('set.lib.keep'), function () { f.keep = true; ui.toast(t('set.lib.keep.ok')); })]));
        box.appendChild(li);
      });
    }
    function rescan(f, li) {
      var b = M.bar(0.55, { busy: true, label: t('set.lib.scanning') }); b.classList.add('se-scan');
      var s = li.querySelector('.se-fm'); s.textContent = t('set.lib.scanning'); li.appendChild(el('div.se-scanrow', b)); BS.announce(t('set.lib.scanning'));
      setTimeout(function () { f.scanned = 0; paint(); BS.announce(t('set.lib.rescanned', { path: f.path })); var n = box.querySelector('[data-fk="rs-' + f.id + '"]'); if (n) n.focus(); }, 1400);
    }
    function removeFolder(f) {
      ui.dialog({ title: t('set.lib.rm.h', { path: f.path }), body: [el('p', t('set.lib.rm.p'))], actions: [{ label: t('ui.cancel') }, { label: t('set.lib.remove'), primary: true, onClick: function () { folders = folders.filter(function (x) { return x !== f; }); paint(); BS.announce(t('set.lib.removed')); } }] });
    }
    paint();
    act.append(btn(t('set.lib.add'), function () { BS.portable.folderDialog(); }, { primary: true, icon: 'plus', fk: 'addf' }), btn(t('set.lib.rescanall'), function () { proto('set.proto.scan'); }, { icon: 'refresh' }));
    return [
      sec(t('set.lib.folders'), t('set.lib.folders.d'), [box, act]),
      sec(t('set.lib.import'), null, [
        M.row(t('set.lib.dups'), t('set.lib.dups.d'), M.seg([{ v: 'skip', label: t('set.lib.dups.skip') }, { v: 'keep', label: t('set.lib.dups.keep') }, { v: 'ask', label: t('set.lib.dups.ask') }], P.get('dups'), function (v) { pref('dups', v); }, { label: t('set.lib.dups'), fk: 'dups' })),
        M.row(t('set.lib.relink'), t('set.lib.relink.d'), function (id) { return M.toggle(P.get('relink'), function (v) { pref('relink', v); }, { labelledby: id, fk: 'relink' }); }),
      ]),
      sec(t('set.lib.covers'), null, [
        M.row(t('set.lib.cgen'), t('set.lib.cgen.d'), function (id) { return M.toggle(P.get('coverGen'), function (v) { pref('coverGen', v); }, { labelledby: id, fk: 'cgen' }); }),
        M.row(t('set.lib.cext'), t('set.lib.cext.d'), function (id) { return M.toggle(P.get('coverExt'), function (v) { pref('coverExt', v); }, { labelledby: id, fk: 'cext' }); }),
      ]),
      sec(t('set.lib.default'), null, [M.row(t('set.lib.default.l'), t('set.lib.default.d'), btn(t('set.lib.default.go'), function () { proto('set.proto.default'); }))]),
    ];
  }
  function data() {
    var p = D.dataPaths;
    function loc(label, path, desc, key) { return M.row(label, desc, function () { return [el('code.se-code', { lang: 'en' }, path), btn(t('set.data.open'), function () { proto('set.proto.open'); }, { fk: key })]; }, { wide: true }); }
    return [
      sec(t('set.data.where'), t('set.data.where.d'), [loc(t('set.data.app'), p.app, t('set.data.app.d'), 'open1'), loc(t('set.data.local'), p.local, t('set.data.local.d'), 'open2'),
        M.row(t('set.data.cache'), t('set.data.cache.d', { size: M.num(0.42, { maximumFractionDigits: 2 }), limit: M.num(2) }), btn(t('set.data.cache.clear'), clearCache, { fk: 'clear' }))]),
      sec(t('set.data.backup'), t('set.data.backup.d'), [
        M.row(t('set.data.last'), t('set.data.last.d', { when: M.date(D.addDays(D.today, -1), { dateStyle: 'long' }), size: M.num(2.4, { maximumFractionDigits: 1 }) }), [btn(t('set.data.now'), backupNow, { primary: true, icon: 'download', fk: 'bnow' }), btn(t('set.data.restore'), restore, { icon: 'upload', fk: 'brestore' })]),
        M.row(t('set.data.auto'), t('set.data.auto.d'), function (id) { var b = M.toggle(true, function () { }, { labelledby: id, disabled: true }); return b; }),
      ]),
      sec(t('set.data.export'), t('set.data.export.d'), [M.row(t('set.data.export.l'), t('set.data.export.ld'), [btn(t('set.data.export.md'), function () { proto('set.proto.export'); }, { icon: 'download' }), btn(t('set.data.export.json'), function () { proto('set.proto.export'); }, { icon: 'download' })])]),
      sec(t('set.net.h'), null, [
        el('div.se-net' + (M.smithy() ? '.ns-stitch' : ''), el('span.se-net-ic', { 'data-px': 'check', 'aria-hidden': 'true' }, M.icon('shield')), el('div', el('p.se-net-t', t('set.net.statement')), el('p.se-net-d', t('set.net.d')))),
        M.note('info', [el('b', t('set.net.webview.h')), el('span', t('set.net.webview'))]),
        M.row(t('set.upd.l'), t('set.upd.d'), function (id, did) { return [M.toggle(P.get('autoUpdate'), function (v) { pref('autoUpdate', v); BS.announce(v ? t('set.upd.on') : t('set.upd.off')); }, { labelledby: id, describedby: did, fk: 'upd' }), btn(t('set.upd.now'), function () { proto('set.proto.update'); })]; }),
      ]),
    ];
  }
  function clearCache() { ui.dialog({ title: t('set.data.cache.h'), body: [el('p', t('set.data.cache.p'))], actions: [{ label: t('ui.cancel') }, { label: t('set.data.cache.clear'), primary: true, onClick: function () { ui.toast(t('set.data.cache.done')); } }] }); }
  function backupNow() { ui.toast(t('set.data.now.done')); }
  function restore() {
    var items = [-1, -8, -20].map(function (d, i) { var iso = D.addDays(D.today, d), id = 'rb' + i; return el('label.se-bk', { for: id }, el('input', { type: 'radio', name: 'bk', id: id, checked: i === 0 ? '' : null }), el('span', el('b', M.date(iso, { dateStyle: 'long' })), el('span', t('set.data.restore.item', { size: M.num(2.4 - i * 0.1, { maximumFractionDigits: 1 }) })))); });
    var d0 = ui.dialog({ title: t('set.data.restore'), body: [el('p', t('set.data.restore.p')), el('div.se-bks', { role: 'radiogroup', 'aria-label': t('set.data.restore') }, items), M.note('warn', t('set.data.restore.w'))], actions: [{ label: t('ui.cancel') }, { label: t('set.data.restore.go'), primary: true, onClick: function () { var c = d0.querySelector('input[name=bk]:checked'); BS.portable.restoreDialog(D.addDays(D.today, [-1, -8, -20][c ? Number(c.id.slice(2)) : 0])); } }] });
  }
  function a11y() {
    var ringDemo = el('button.ns-btn.se-ringdemo', { type: 'button', tabindex: '-1', 'aria-hidden': 'true' }, t('set.a11y.ring.demo'));
    return [
      sec(t('set.a11y.vis'), null, [
        M.row(t('set.a11y.motion'), t('set.a11y.motion.d'), M.seg([{ v: 'system', label: t('set.a11y.motion.system') }, { v: 'reduce', label: t('set.a11y.motion.reduce') }, { v: 'allow', label: t('set.a11y.motion.allow') }], P.get('motion'), function (v) { pref('motion', v); }, { label: t('set.a11y.motion'), fk: 'motion' })),
        M.row(t('set.a11y.contrast'), t('set.a11y.contrast.d'), function (id) { return M.toggle(P.get('contrast'), function (v) { pref('contrast', v); }, { labelledby: id, fk: 'contrast' }); }),
        M.row(t('set.a11y.scale'), t('set.a11y.scale.d'), M.seg([100, 115, 130, 150].map(function (v) { return { v: String(v), label: BS.fmt.pct(v / 100) }; }), String(P.get('uiScale')), function (v) { pref('uiScale', v); }, { label: t('set.a11y.scale'), fk: 'scale' })),
        M.row(t('set.a11y.ring'), t('set.a11y.ring.d'), [M.seg([{ v: 'standard', label: t('set.a11y.ring.standard') }, { v: 'thick', label: t('set.a11y.ring.thick') }, { v: 'xthick', label: t('set.a11y.ring.xthick') }], P.get('ring'), function (v) { pref('ring', v); ringDemo.classList.add('is-ring'); }, { label: t('set.a11y.ring'), fk: 'ring' }), ringDemo]),
      ]),
      sec(t('set.a11y.kb'), t('set.a11y.kb.d'), [M.row(t('set.sc.accel'), t('set.sc.accel.d'), function (id, did) { return M.toggle(P.get('accel'), function (v) { pref('accel', v); }, { labelledby: id, describedby: did, fk: 'accel2' }); }), M.row(t('set.a11y.kb.list'), null, btn(t('set.a11y.kb.go'), function () { setTab('reading', true); }, { icon: 'keyboard' }))]),
      sec(t('set.a11y.sr'), null, [el('p.se-hd', t('set.a11y.sr.d'))]),
    ];
  }
  /* About: license text box (scrollable region; focusable with the keyboard). */
  function licBox(label, text) { return el('pre.se-lic-box', { tabindex: '0', role: 'region', 'aria-label': label, lang: 'en' }, text); }
  function readLicense() {
    ui.dialog({ title: t('set.about.lic.full'), body: [el('p.se-hd', t('set.about.lic.full.d')), licBox(t('set.about.lic.box'), BS.data.legal.bsl)], actions: [{ label: t('ui.close'), primary: true }] });
  }
  function thirdParty() {
    var L = BS.data.legal;
    var rows = L.components.map(function (c) { return el('tr', el('th', { scope: 'row', lang: 'en' }, c[0]), el('td', { lang: 'en' }, c[1]), el('td', { lang: 'en' }, c[2])); });
    var texts = L.texts.map(function (x) { return el('div.se-lic-t', el('p.se-lic-u', { lang: 'en' }, t('set.about.texts.used', { names: x.names.join(', ') })), licBox(t('set.about.texts.box'), x.text)); });
    return [
      el('div.se-unrar', el('b.se-unrar-t', t('set.about.unrar.h')), el('p.se-hd', t('set.about.unrar.d')), licBox(t('set.about.unrar.box'), L.unrar)),
      el('h4.se-lic-h', t('set.about.comp.h', { count: M.num(L.total) })),
      el('div.se-lic-box.se-lic-tbl', { tabindex: '0', role: 'region', 'aria-label': t('set.about.comp.box') },
        el('table.se-table.lic', el('thead', el('tr', el('th', { scope: 'col' }, t('set.about.col.pkg')), el('th', { scope: 'col' }, t('set.about.col.ver')), el('th', { scope: 'col' }, t('set.about.col.lic')))), el('tbody', rows))),
      el('details.se-lic-d', el('summary', t('set.about.texts.h', { count: M.num(L.textCount) })), el('div.se-lic-ts', texts)),
    ];
  }
  function about() {
    var lics = D.licenses.map(function (id) { var p = t('set.lic.' + id).split('|'); return el('tr', el('th', { scope: 'row' }, p[0]), el('td', p[1]), el('td', p[2], p[3] ? el('span.se-credit-n', { lang: 'en' }, p[3]) : null)); });
    var seals = ['local', 'offline', 'yours'].map(function (k) {
      return el('li.se-seal' + (M.smithy() ? '.ns-stitch' : ''), el('span.se-seal-img', { 'aria-hidden': 'true', 'data-seal': k }), el('span.se-seal-ic', { 'aria-hidden': 'true' }, M.icon('check')), el('div', el('b.se-seal-t', t('set.about.seal.' + k)), el('p.se-seal-d', t('set.about.seal.' + k + '.d'))));
    });
    return [
      el('div.se-about', el('span.se-logo', { 'aria-hidden': 'true', style: { backgroundImage: 'url(../identity/art-v2/scenes/app-icon-32-t.png)' } }, M.smithy() ? null : M.icon('spark')), el('div', el('h3.se-ab-n', t('brand.name')), el('p.se-ab-v', t('set.about.ver', { v: '0.1.0' })), el('p.se-ab-d', t('set.about.tag')))),
      sec(t('set.about.promises'), null, [el('ul.se-seals', seals)]),
      sec(t('set.about.lic'), null, [el('p.se-hd', t('set.about.lic.d')), el('div.se-lic-act', btn(t('set.about.lic.read'), readLicense, { icon: 'book', fk: 'readlic' }))]),
      sec(t('set.about.third'), t('set.about.third.d'), [el('table.se-table.lic', { 'aria-label': t('set.about.third') }, el('thead', el('tr', el('th', { scope: 'col' }, t('set.about.col.pkg')), el('th', { scope: 'col' }, t('set.about.col.lic')), el('th', { scope: 'col' }, t('set.about.col.use')))), el('tbody', lics)), el('p.se-hd', t('set.about.third.more'))]),
      sec(t('set.about.tp'), t('set.about.tp.d'), thirdParty()),
      sec(t('set.diag.h'), t('set.diag.d'), [el('div.se-lic-act', btn(t('set.diag.copy'), function () { ui.toast && ui.toast(t('set.diag.done')); }, { icon: 'book', fk: 'diag' }))]),
      sec(t('set.about.art.h'), null, [el('p.se-hd', t('set.about.art'))]),
      sec(t('set.about.priv'), null, [el('p.se-hd', t('set.net.statement'))]),
    ];
  }
  var PANELS = { appearance: appearance, language: language, reading: reading, library: library, data: data, ai: function () { return BS.ai.settings(); }, a11y: a11y, about: about };

  /* ------------------------------------------------ tab navigation + setup */
  function setTab(id, focusPanel) {
    S.tab = id; BS.setParams({ tab: id });
    Array.prototype.forEach.call(R.tabs.children, function (b) { var on = b.getAttribute('data-tab') === id; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
    R.panel.textContent = ''; R.panel.setAttribute('aria-labelledby', 'se-tab-' + id); R.banner = el('div.se-banner'); R.panel.appendChild(R.banner);
    R.panel.appendChild(el('h2.se-title', t('set.tab.' + id)));
    PANELS[id]().forEach(function (n) { if (n) R.panel.appendChild(n); });
    R.panel.scrollTop = 0; refreshBanner(); BS.announce(t('set.tab.' + id));
    if (focusPanel) R.panel.focus();
  }
  function build(ctx) {
    ctx.topbar.textContent = ''; ctx.body.textContent = ''; ctx.topbar.classList.add('mi-top');
    ctx.topbar.appendChild(M.title(t('set.title'), t('set.sub')));
    R.tabs = el('div.se-tabs', { role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': t('set.title') });
    TABS.forEach(function (id) {
      var b = el('button.se-tab', { type: 'button', role: 'tab', id: 'se-tab-' + id, 'data-tab': id, 'aria-selected': 'false', 'aria-controls': 'se-panel', tabindex: '-1', 'data-fk': 'tab-' + id }, el('i.ns-ic', { 'data-ic': 'set-' + id, 'aria-hidden': 'true' }, M.icon(TICON[id])), el('span', t('set.tab.' + id)));
      b.addEventListener('click', function () { setTab(id); });
      b.addEventListener('keydown', function (e) {
        var i = TABS.indexOf(id), n = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
        if (n < 0) return; e.preventDefault(); n = (n + TABS.length) % TABS.length; setTab(TABS[n]); R.tabs.children[n].focus();
      });
      R.tabs.appendChild(b);
    });
    R.panel = el('div.se-panel.ns-scroll', { role: 'tabpanel', id: 'se-panel', tabindex: '-1' });
    var left = el('div.se-left' + (M.smithy() ? '.ns-panel' : ''), R.tabs), right = el('div.se-right' + (M.smithy() ? '.ns-frame' : ''), R.panel);
    ctx.body.appendChild(el('div.se', left, right));
    setTab(S.tab);
  }

  BS.register('settings', {
    css: ['views/misc.css', 'views/misc-settings.css', 'views/ai.css'], chrome: 'full',
    render: function (ctx) {
      var p = ctx.params; folders = JSON.parse(JSON.stringify(D.folders)); if (p.get('state') === 'nofolders') folders = [];
      S = { tab: TABS.indexOf(p.get('tab')) >= 0 ? p.get('tab') : 'appearance', ctx: ctx }; R = {};
      if (p.get('state') === 'error') { M.setFail(true); M.saveFailed = true; }
      ctx.body.classList.add('mi'); build(ctx);
      function onChange(e) { var ch = e.detail.changed; if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0 || ch.indexOf('readingTheme') >= 0 || ch.indexOf('layout') >= 0) M.rerender(ctx.body, function () { build(ctx); }); }
      doc.addEventListener('bs:change', onChange); cleanups.push(function () { doc.removeEventListener('bs:change', onChange); });
      BS.miscDebug = BS.miscDebug || {}; BS.miscDebug.settings = { tab: function () { return S.tab; } };
    },
    destroy: function () { cleanups.forEach(function (f) { f(); }); cleanups = []; if (S && S.ctx) { S.ctx.body.classList.remove('mi'); S.ctx.topbar.classList.remove('mi-top'); } M.setFail(false); M.saveFailed = false; if (BS.miscDebug) delete BS.miscDebug.settings; S = null; R = {}; },
  });
})();
