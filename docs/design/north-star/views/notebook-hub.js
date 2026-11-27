/* views/notebook-hub.js — Notebook pages (the third tab of the Notebook screen). Product counterpart: src/screens/Notebook.tsx +
   src/screens/notebook-hub/{BookPages,Journal,EchoStrip}.tsx.
   Three sections: Book pages (DERIVED from notes; a page for every book that has a highlight, with section headings), Reading journal (only days with reading/marks;
   no goal, percent, streak or "today 0") and Linked pages (the Apprentice's/user's pages). Nothing is written into a page body automatically (it is a view).
   "Similar marks": under the selected mark, at most 3 similar marks in other books (>= 2 shared meaningful words, via BS.fold); if there is no result nothing is drawn.
   Preview parameters: ?section=books|journal|linked · ?page=<book id> · ?mark=<mark id> · ?state=empty|loading. */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el, t = BS.t, doc = document, M = BS.misc;
  var S = null, cleanups = [];
  var SECTIONS = ['books', 'journal', 'linked'];
  var SECTION_LABEL = { books: 'nb.section.books', journal: 'nb.section.journal', linked: 'nb.section.linked' };
  /* Meaningful-word threshold: >= 3 letters, not a stop word (same rule as Rust echo.rs, abbreviated list) */
  var STOP = ('ama bir ve ile gibi icin daha cok bu su da de ki mi ne her sey the and for with that this was are but not you your from into its had has have').split(' ');

  function marksOf() {
    var base = BS.data.highlights.filter(function (h) { return h.kind !== 'region' || h.note; }).concat(BS.data.notebookExtra || []);
    return base;
  }
  function bookOf(id) { return BS.data.books.filter(function (b) { return b.id === id; })[0] || null; }
  function pages() {
    var by = {};
    marksOf().forEach(function (h) { (by[h.book] = by[h.book] || []).push(h); });
    return BS.data.books.filter(function (b) { return by[b.id]; }).map(function (b) {
      return { book: b, marks: by[b.id].slice().sort(function (x, y) { return x.page - y.page; }) };
    }).sort(function (a, b) { return b.marks.reduce(function (m, h) { return h.date > m ? h.date : m; }, '').localeCompare(a.marks.reduce(function (m, h) { return h.date > m ? h.date : m; }, '')); });
  }
  function dateText(iso) { return new Intl.DateTimeFormat(BS.lang, { dateStyle: 'medium', timeZone: 'utc' }).format(new Date(iso + 'T12:00:00Z')); }
  function dayText(iso) { return new Intl.DateTimeFormat(BS.lang, { dateStyle: 'full', timeZone: 'utc' }).format(new Date(iso + 'T12:00:00Z')); }
  function terms(text) {
    var seen = {}, out = [];
    BS.fold(text).split(/[^a-z0-9]+/).forEach(function (w) { if (w.length >= 3 && STOP.indexOf(w) < 0 && !/^\d+$/.test(w) && !seen[w]) { seen[w] = 1; out.push(w); } });
    return out;
  }
  function echoesOf(h) {
    var src = terms((h.quote || '') + ' ' + (h.note || ''));
    if (src.length < 3) return [];
    var seen = {}, out = [];
    marksOf().filter(function (o) { return o.id !== h.id && o.book !== h.book; }).map(function (o) {
      var toks = BS.fold((o.quote || '') + ' ' + (o.note || '')).split(/[^a-z0-9]+/);
      var shared = src.filter(function (w) { return toks.some(function (x) { return w.length >= 4 ? x.indexOf(w) === 0 : x === w; }); }).length;
      return { o: o, shared: shared };
    }).filter(function (x) { return x.shared >= 2; }).sort(function (a, b) { return b.shared - a.shared; }).forEach(function (x) {
      if (out.length < 3 && !seen[x.o.book]) { seen[x.o.book] = 1; out.push(x.o); }
    });
    return out;
  }
  function snippet(text) { var s = text.replace(/\s+/g, ' ').trim(); return s.length <= 80 ? s : s.slice(0, 79).trimEnd() + '…'; }

  function sectionBar() {
    return el('div.nbh-sections', { role: 'group', 'aria-label': t('nb.section.label') }, SECTIONS.map(function (id) {
      return el('a.nbh-chip', { href: BS.url('notebook', { section: id }), 'aria-current': S.section === id ? 'true' : null, 'data-section': id, 'data-fk': 'nbh-sec-' + id }, t(SECTION_LABEL[id]));
    }));
  }
  function echoStrip(h) {
    var rows = echoesOf(h);
    if (!rows.length) return null;   // if there is no result nothing is drawn (no empty heading)
    return el('section.nbh-echo', { 'aria-label': t('echo.title') },
      el('h3.nbh-echo-h', { title: t('echo.hint') }, t('echo.title')),
      el('ul.nbh-echo-list', rows.map(function (o) {
        var b = bookOf(o.book);
        return el('li.nbh-echo-item',
          el('a.nbh-echo-row', { href: BS.url('reader', { book: o.book, page: o.page }), title: t('echo.open') },
            el('span.nbh-echo-src', t('echo.row', { book: b ? b.title : '', page: o.page })), el('span.nbh-echo-q', snippet(o.quote || o.note))),
          el('button.nbh-echo-no', { type: 'button', 'aria-label': t('echo.dismiss.label', { book: b ? b.title : '' }), onclick: function (e) { var li = e.currentTarget.closest('li'); if (li) li.remove(); } }, t('echo.dismiss')));
      })));
  }

  function listItem(p, on) {
    return el('li', el('a.nbh-item', { href: BS.url('notebook', { section: 'books', page: p.book.id }), 'aria-current': on ? 'page' : null, 'data-fk': 'nbh-' + p.book.id },
      el('span.nbh-item-t', p.book.title), el('span.nbh-item-n', t('nb.marks', { count: p.marks.length }))));
  }
  function markView(h, p) {
    var on = S.mark === h.id;
    var kindKey = h.kind === 'region' ? 'nb.mark.region' : 'nb.mark.highlight';
    var body = el('a.nbh-mark-btn', { href: BS.url('notebook', { section: 'books', page: p.book.id, mark: on ? null : h.id }), 'aria-current': on ? 'true' : null, title: t('nb.mark.pick'), 'data-fk': 'nbh-m-' + h.id },
      el('span.nbh-bar', { 'aria-hidden': 'true' }),
      el('span.nbh-mark-head', el('span.nbh-kind', t(kindKey)), el('span.nbh-d', dateText(h.date))),
      h.quote ? el('span.nbh-q', h.quote) : (h.kind === 'region' ? el('span.nbh-q.region', t('nb.mark.region.page', { page: h.page })) : null),
      h.note ? el('span.nbh-n', h.note) : null);
    return el('li.nbh-mark', { 'data-c': h.color, 'data-sel': on ? '' : null }, body,
      on ? el('div.nbh-sel', el('div.nbh-actions', el('a.ns-btn', { href: BS.url('reader', { book: p.book.id, page: h.page }) }, t('nb.mark.open'))), echoStrip(h)) : null);
  }
  function pageBody(p) {
    var groups = [], last = null;
    p.marks.forEach(function (h) { if (!last || last.page !== h.page) { last = { page: h.page, marks: [] }; groups.push(last); } last.marks.push(h); });
    return el('article.nbh-page', { 'aria-labelledby': 'nbh-page-h' },
      el('h2.nbh-page-h', { id: 'nbh-page-h' }, p.book.title),
      el('p.nbh-page-a', [p.book.author || '', ' ', t('nb.marks', { count: p.marks.length })].join('').trim()),
      el('p.nbh-hint', t('nb.page.hint')),
      groups.map(function (g) {
        return el('section.nbh-group', { 'aria-label': t('nb.group.page', { number: g.page }) }, el('h3.nbh-gh', t('nb.group.page', { number: g.page })), el('ul.nbh-marks', g.marks.map(function (h) { return markView(h, p); })));
      }));
  }
  function emptyState(h, p, cta) {
    return el('div.nbh-empty.ns-plate', { role: 'status' }, el('h2', t(h)), el('p', t(p)), cta === false ? null : el('a.ns-btn.ns-btn-primary', { href: BS.url('library') }, t('nb.empty.go')));
  }

  function journal() {
    var D = BS.data.notebookDays || [], base = new Date((BS.data.today || '2026-10-28') + 'T12:00:00Z').getTime(), DAY = 864e5;
    var days = D.map(function (d) {
      var iso = new Date(base - d.ago * DAY).toISOString().slice(0, 10);
      return { day: iso, entries: d.entries.map(function (e) {
        var marks = marksOf().filter(function (h) { return h.book === e[0] && h.date === iso; }).length;
        return { book: bookOf(e[0]), minutes: e[1], page: e[2], marks: marks };
      }) };
    });
    if (S.state === 'empty' || !days.length) return emptyState('nb.journal.empty.h', 'nb.journal.empty.p');
    return el('article.nbh-page', { 'aria-labelledby': 'nbj-h' },
      el('h2.nbh-page-h', { id: 'nbj-h' }, t('nb.journal.label')), el('p.nbh-hint', t('nb.journal.hint')),
      el('ol.nbj-days', days.map(function (d) {
        return el('li.nbj-day', el('h3.nbh-gh', el('time', { datetime: d.day }, dayText(d.day))),
          el('ul.nbj-entries', d.entries.map(function (e) {
            var parts = [];
            if (e.minutes > 0) parts.push(t('nb.journal.minutes', { count: e.minutes }));
            if (e.page) parts.push(t('nb.journal.page', { page: e.page }));
            if (e.marks > 0) parts.push(t('nb.journal.marks', { count: e.marks }));
            return el('li.nbj-entry', el('a.nbj-book', { href: BS.url('reader', { book: e.book.id }), title: t('nb.journal.open', { title: e.book.title }) }, e.book.title), el('span.nbj-facts', parts.join(' · ')));
          })));
      })));
  }

  function build(ctx) {
    ctx.topbar.textContent = ''; ctx.body.textContent = ''; ctx.topbar.classList.add('mi-top');
    var all = S.state === 'empty' ? [] : pages(), cur = all.filter(function (p) { return p.book.id === S.page; })[0] || all[0] || null;
    var sub = '';
    if (S.state === 'ready') sub = S.section === 'journal' ? t('nb.journal.sub', { count: (BS.data.notebookDays || []).length }) : S.section === 'books' ? t('nb.books.sub', { count: all.length }) : '';
    ctx.topbar.append(M.title(t('notebook.title'), sub));
    var inner;
    if (S.state === 'loading') inner = M.skeleton(5);
    else if (S.section === 'journal') inner = el('div.nbh-main.ns-scroll', { tabindex: '-1' }, journal());
    else if (S.section === 'linked') inner = el('div.nbh-main.ns-scroll', { tabindex: '-1' }, emptyState('nb.linked.h', 'nb.linked.p', false));
    else if (!cur) inner = emptyState('nb.empty.h', 'nb.empty.p');
    else inner = el('div.nbh-grid', el('nav.nbh-list.ns-scroll', { 'aria-label': t('nb.books.label') }, el('ul', all.map(function (p) { return listItem(p, p === cur); }))), el('div.nbh-main.ns-scroll', { tabindex: '-1' }, pageBody(cur)));
    ctx.body.appendChild(el('section.nbh', { 'aria-label': t('notebook.title'), 'data-style': M.smithy() ? 'smithy' : 'minimal', 'data-section': S.section }, sectionBar(), M.smithy() ? el('div.nbh-case.ns-frame', inner) : inner));
  }

  BS.register('notebook', {
    css: ['views/misc.css', 'views/notebook-hub.css'], chrome: 'full',
    render: function (ctx) {
      var p = ctx.params, sec = p.get('section');
      S = { state: ['ready', 'empty', 'loading'].indexOf(p.get('state')) >= 0 ? p.get('state') : 'ready', page: p.get('page') || '', mark: p.get('mark') || '', section: SECTIONS.indexOf(sec) >= 0 ? sec : 'books' };
      ctx.body.classList.add('mi'); build(ctx); ctx.setAside(null);
      function onChange(e) { var ch = e.detail.changed || []; if (ch.indexOf('lang') >= 0 || ch.indexOf('theme') >= 0) M.rerender(ctx.body, function () { build(ctx); }); }
      doc.addEventListener('bs:change', onChange); cleanups.push(function () { doc.removeEventListener('bs:change', onChange); });
    },
    destroy: function () { cleanups.forEach(function (f) { f(); }); cleanups = []; if (S) { S = null; } },
  });
})();
