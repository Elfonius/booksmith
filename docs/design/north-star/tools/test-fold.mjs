// Table test: fold() and sortKey(). Run: node docs/design/north-star/tools/test-fold.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const BS = createRequire(import.meta.url)(path.join(here, '..', 'util.js'));
let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : `  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`)); };
// the folding table + extra rows
for (const [i, o] of [['IŞIK', 'isik'], ['ışık', 'isik'], ['İstanbul', 'istanbul'], ['Kâğıt', 'kagit'], ['ÇİÇEK', 'cicek'], ['isik', 'isik'], ['ISIK', 'isik'], ['istanbul', 'istanbul'], ['  Şeker   Portakalı ', 'seker portakali'], ['Müşterek', 'musterek'], ['Ağrı', 'agri']]) eq(`fold(${i})`, BS.fold(i), o);
// search match: searching "isik" finds "ışık" / "IŞIK" / "Işık"; "İstanbul" ~ "istanbul"
for (const t of ['ışık', 'IŞIK', 'Işık', 'isik']) eq(`isik ~ ${t}`, BS.fold(t).includes(BS.fold('isik')), true);
eq('İstanbul ~ istanbul', BS.fold('İstanbul') === BS.fold('istanbul'), true);
eq('ISIK ~ ışık', BS.fold('ISIK') === BS.fold('ışık'), true);
// sorting: the sort table
const want = ['Ağaç', 'Ağrı', 'Café', 'Cicek', 'Çiçek', 'ılık', 'Işık', 'ilik', 'İstanbul', 'kağıt', 'Kâğıt', 'Sabah', 'Şeker', 'Uçak', 'Üzüm', 'Zeytin'];
const shuffled = [...want].reverse();
eq('sortKey sırası (spec tablosu)', [...shuffled].sort(BS.cmpTr), want);
const col = new Intl.Collator('tr');
eq('Intl.Collator(tr) ile aynı', [...shuffled].sort(BS.cmpTr), [...shuffled].sort((a, b) => col.compare(a, b)));
// if fold were USED for sorting, "Çiçek" would come before "Cicek" (the wrong usage): cmpTr must not do that
eq('Cicek < Çiçek', BS.cmpTr('Cicek', 'Çiçek') < 0, true);
console.log(fail ? `\n${fail} test BAŞARISIZ` : '\ntüm testler geçti');
process.exit(fail ? 1 : 0);
