// Unit tests for the pure helpers of real-smoke.mjs. No exe, browser or network needed.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLOSE_LIMIT_MS,
  CLOSE_PS1,
  MAIN_WINDOW_CLASS,
  classifyClose,
  closeVerdict,
  countIpcRequests,
  distanceToRect,
  rectGap,
  externalRequests,
  findToast,
  firstIs,
  ipcCommandCounts,
  isAppPageUrl,
  parseCloseOutput,
  parseErrorCodes,
  stepResult,
  summarizeSteps,
  toastLooksLikeRawCode,
} from './real-smoke.mjs';

test('externalRequests: uygulama kökenleri ve veri/blob şemaları dış sayılmaz', () => {
  const urls = [
    'http://tauri.localhost/',
    'http://ipc.localhost/library_books',
    'http://bsasset.localhost/book/abc',
    'blob:http://tauri.localhost/1234',
    'data:image/png;base64,AAAA',
    'about:blank',
  ];
  assert.deepEqual(externalRequests(urls), []);
});

test('externalRequests: dış köken, farklı port ve çözümlenemeyen URL yakalanır', () => {
  const urls = [
    'http://tauri.localhost/',
    'https://example.com/x',
    'http://tauri.localhost:8080/',
    'not a url',
  ];
  assert.deepEqual(externalRequests(urls), [
    'https://example.com/x',
    'http://tauri.localhost:8080/',
    'not a url',
  ]);
});

test('ipcCommandCounts / countIpcRequests: yalnız ipc.localhost komut istekleri sayılır', () => {
  const urls = [
    'http://ipc.localhost/library_books',
    'http://ipc.localhost/app_info',
    'http://ipc.localhost/library_books?x=1',
    'http://tauri.localhost/library_books',
    'http://bsasset.localhost/book/abc',
  ];
  assert.deepEqual(ipcCommandCounts(urls), { library_books: 2, app_info: 1 });
  assert.equal(countIpcRequests(urls, 'library_books'), 2);
  assert.equal(countIpcRequests(urls, 'recent_books'), 0);
  assert.equal(countIpcRequests([], 'library_books'), 0);
});

test('parseErrorCodes: errorKey.ts biçiminden kodları çıkarır', () => {
  const source = `const ERROR_KEYS = {
  password: 'error.password',
  'invalid-pdf': 'error.invalid-pdf',
  'unsupported-extension': 'error.unsupported-extension',
};`;
  assert.deepEqual(parseErrorCodes(source), ['password', 'invalid-pdf', 'unsupported-extension']);
});

test('toastLooksLikeRawCode: ham kod ve kısa/boş metin ham sayılır, cümle sayılmaz', () => {
  const codes = ['unsupported-extension', 'missing-file'];
  assert.equal(toastLooksLikeRawCode('unsupported-extension', codes), true);
  assert.equal(
    toastLooksLikeRawCode('This file could not be opened: unsupported-extension', codes),
    true,
  );
  assert.equal(toastLooksLikeRawCode('', codes), true);
  assert.equal(toastLooksLikeRawCode(null, codes), true);
  assert.equal(toastLooksLikeRawCode('Failed', codes), true);
  assert.equal(
    toastLooksLikeRawCode(
      'This file could not be opened: only PDF books are supported for now.',
      codes,
    ),
    false,
  );
});

test('firstIs: ilk eleman kimliği', () => {
  assert.equal(firstIs(['b', 'a'], 'b'), true);
  assert.equal(firstIs(['b', 'a'], 'a'), false);
  assert.equal(firstIs([], 'a'), false);
  assert.equal(firstIs(null, 'a'), false);
});

test('summarizeSteps: hepsi PASS ise geçer; boş küme geçmez; başarısızlar listelenir', () => {
  assert.deepEqual(summarizeSteps([stepResult('1', 'a', true), stepResult('2', 'b', true)]), {
    pass: true,
    failed: [],
    skipped: [],
    total: 2,
  });
  assert.deepEqual(summarizeSteps([stepResult('1', 'a', true), stepResult('2', 'b', false)]), {
    pass: false,
    failed: ['2'],
    skipped: [],
    total: 2,
  });
  assert.equal(summarizeSteps([]).pass, false);
  // A value that is not `true` (undefined, 1, 'yes') does not count as PASS.
  assert.equal(stepResult('3', 'c', 'yes').pass, false);
});

test('findToast: metin parçasıyla ilk bildirimi bulur', () => {
  const toasts = [{ text: 'Book added' }, { text: 'This file could not be opened: x y z' }];
  assert.equal(findToast(toasts, 'could not be opened')?.text, toasts[1].text);
  assert.equal(findToast(toasts, 'nope'), null);
});

test('distanceToRect: içeride 0, yatay/dikey/çapraz uzaklık', () => {
  const rect = { x: 100, y: 100, w: 50, h: 20 };
  assert.equal(distanceToRect({ x: 120, y: 110 }, rect), 0);
  assert.equal(distanceToRect({ x: 100, y: 100 }, rect), 0);
  assert.equal(distanceToRect({ x: 90, y: 110 }, rect), 10);
  assert.equal(distanceToRect({ x: 120, y: 150 }, rect), 30);
  assert.equal(distanceToRect({ x: 153, y: 124 }, rect), 5);
});

test('isAppPageUrl: about:blank ve boş URL uygulama sayfası değildir (A15 yarış koşulu)', () => {
  assert.equal(isAppPageUrl('about:blank'), false);
  assert.equal(isAppPageUrl(''), false);
  assert.equal(isAppPageUrl('chrome-error://chromewebdata/'), false);
  assert.equal(isAppPageUrl('http://example.com/'), false);
  assert.equal(isAppPageUrl('http://tauri.localhost/'), true);
  assert.equal(isAppPageUrl('http://tauri.localhost/?mode=shelf&view=reader'), true);
});

test('parseCloseOutput: POSTED n -> n pencere; NO_WINDOW/boş/çöp -> 0', () => {
  assert.equal(parseCloseOutput('POSTED 1' + String.fromCharCode(13, 10)), 1);
  assert.equal(parseCloseOutput(['noise', 'POSTED 2'].join(String.fromCharCode(10))), 2);
  assert.equal(parseCloseOutput('NO_WINDOW'), 0);
  assert.equal(parseCloseOutput(''), 0);
  assert.equal(parseCloseOutput(undefined), 0);
});

test('classifyClose (B0.4): no top-level window is a skip only under CI; a failed or slow close stays a fail', () => {
  const none = { posted: 0, exited: false, exitCode: null, ms: 0, output: 'NO_WINDOW' };
  assert.equal(classifyClose(none, { CI: 'true' }), 'skip');
  assert.equal(classifyClose(none, {}), 'fail');
  assert.equal(
    classifyClose(
      { posted: 1, exited: true, exitCode: 0, ms: 4000, output: 'POSTED 1' },
      { CI: 'true' },
    ),
    'fail',
  );
  assert.equal(
    classifyClose({ posted: 1, exited: true, exitCode: 0, ms: 120, output: 'POSTED 1' }, {}),
    'pass',
  );
});

test('F1: skip requires a live app AND an explicit NO_WINDOW report; a crashed app or a tool error stays a fail', () => {
  const ci = { CI: 'true' };
  const live = { posted: 0, exited: false, exitCode: null, ms: 15000, output: 'NO_WINDOW' };
  assert.equal(classifyClose(live, ci), 'skip');
  // The app crashed at startup/while idle: there is no window but the process has exited; this is an error, not a skip.
  assert.equal(classifyClose({ ...live, exited: true, exitCode: 1, ms: 40 }, ci), 'fail');
  assert.equal(classifyClose({ ...live, exited: true, exitCode: 0, ms: 40 }, ci), 'fail');
  // PowerShell could not start, timed out or gave empty output: no NO_WINDOW report.
  assert.equal(classifyClose({ ...live, output: '' }, ci), 'fail');
  assert.equal(classifyClose({ ...live, output: 'Access denied' }, ci), 'fail');
  const { output: _unused, ...withoutOutput } = live;
  assert.equal(classifyClose(withoutOutput, ci), 'fail');
  // CI is active only with exactly 'true' (not 1, TRUE, or just non-empty).
  for (const value of ['1', 'TRUE', 'yes', ''])
    assert.equal(classifyClose(live, { CI: value }), 'fail', value);
  assert.equal(classifyClose(live, { CI: undefined }), 'fail');
});

test('closeVerdict (A17): istek gitti, süreç <= 3 s içinde 0 koduyla çıktı', () => {
  assert.equal(CLOSE_LIMIT_MS, 3000);
  const ok = { posted: 1, exited: true, exitCode: 0, ms: 120 };
  assert.equal(closeVerdict(ok), true);
  assert.equal(closeVerdict({ ...ok, ms: 3000 }), true);
  assert.equal(closeVerdict({ ...ok, ms: 3001 }), false, 'limit aşıldı');
  assert.equal(closeVerdict({ ...ok, exited: false }), false, 'süreç hâlâ yaşıyor');
  assert.equal(closeVerdict({ ...ok, exitCode: 1 }), false, 'temiz çıkış değil');
  assert.equal(closeVerdict({ ...ok, exitCode: null }), false);
  assert.equal(closeVerdict({ ...ok, posted: 0 }), false, 'pencere bulunamadı: istek hiç gitmedi');
});

test('CLOSE_PS1 (A17): yalnız ana pencere sınıfına SC_CLOSE gönderir; taskkill/CloseMainWindow tuzağı', () => {
  // `taskkill /PID` and `Process.CloseMainWindow` send WM_CLOSE to the process's first top-level window;
  // this is sometimes the `MicrosoftWindowsTooltip` window, and the app never closes (root cause of the close failure).
  assert.equal(MAIN_WINDOW_CLASS, 'Tauri Window');
  assert.ok(CLOSE_PS1.includes(`"${MAIN_WINDOW_CLASS}"`));
  assert.ok(CLOSE_PS1.includes('0x0112'), 'WM_SYSCOMMAND');
  assert.ok(CLOSE_PS1.includes('0xF060'), 'SC_CLOSE (X düğmesinin ürettiği ileti)');
  assert.ok(!CLOSE_PS1.includes('CloseMainWindow'));
});

test('rectGap: kıstırılmış geniş balon seçime bitişikse 0, uzaksa uzaklık', () => {
  const selection = { x: 994, y: 163, w: 20, h: 431 };
  // a 547 px bubble pinched against the window's right edge, right below the selection
  assert.equal(rectGap({ x: 645, y: 594, w: 547, h: 67 }, selection), 0);
  assert.equal(rectGap({ x: 645, y: 700, w: 100, h: 40 }, selection), Math.hypot(249, 106));
  assert.equal(rectGap({ x: 100, y: 200, w: 50, h: 20 }, selection), 844);
});
