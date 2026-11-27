// Step 7 (a pilot registered step): the file path opened from the command line is verified.
// TXT/MD/DOCX are now supported; therefore (a) an unsupported extension is rejected with a readable notice,
// (b) a .txt is opened from the command line (not rejected, it moves to the reader). A file opened via the CLI is recorded as
// `origin='opened'` and does not appear in the library grid (open_requests.rs), so the card count of later steps does not change.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { toastLooksLikeRawCode } from '../pure.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';
import { waitExit } from '../session.mjs';

export default defineStep({
  id: '7',
  name: 'unsupported file via CLI is rejected with a readable message; .txt opens',
  requires: { data: 'seeded', screen: 'any' },
  leaves: { screen: 'any' },
  async run(ctx) {
    const { h } = ctx;
    const page = ctx.page;
    // (a) unsupported extension -> a readable rejection notice
    const unsupportedPath = path.join(path.dirname(ctx.txtPath), 'smoke-unsupported.xyz');
    fs.writeFileSync(unsupportedPath, 'not a book\n');
    const before = await h.ipcLog(page);
    const beforeCount = before.toasts.length;
    const stateBefore = await h.readState(page);
    const child = spawn(ctx.exe, [unsupportedPath], {
      env: ctx.env.vars,
      stdio: 'ignore',
      windowsHide: true,
    });
    const exit = await waitExit(child, 15_000);
    let toast = null;
    const end = Date.now() + 12_000;
    while (Date.now() < end && toast === null) {
      const log = await h.ipcLog(page);
      toast = log.toasts.slice(beforeCount)[0] ?? null;
      if (toast === null) await h.sleep(100);
    }
    const stateAfter = await h.readState(page);
    const raw = toast === null ? true : toastLooksLikeRawCode(toast.text, ctx.errorCodes);
    const rejectedOk = toast !== null && !raw && stateBefore.bsBook === stateAfter.bsBook;
    const rejectShot = h.mask((await h.shot(page, '7-unsupported-rejected')) ?? '');

    // (b) .txt is supported: the command line opens it (moves to the reader, a new book id)
    await h.clearStale(page);
    const txtChild = spawn(ctx.exe, [ctx.txtPath], {
      env: ctx.env.vars,
      stdio: 'ignore',
      windowsHide: true,
    });
    await waitExit(txtChild, 15_000);
    let txtOpened = null;
    let txtError = null;
    try {
      txtOpened = await h.waitState(
        page,
        (s) =>
          s.bsBook !== null && s.bsBook !== stateAfter.bsBook && s.search.includes('view=reader'),
        20_000,
        '.txt opened via CLI',
      );
    } catch (error) {
      txtError = error instanceof Error ? error.message : String(error);
    }
    const txtToasts = (await h.ipcLog(page)).toasts.slice(beforeCount + (toast === null ? 0 : 1));
    return stepResult(
      '7',
      'unsupported file via CLI is rejected with a readable message; .txt opens',
      rejectedOk && txtOpened !== null && txtToasts.length === 0,
      {
        toastText: toast?.text ?? null,
        rawCodeInToast: raw,
        secondInstanceExitMs: exit.ms,
        bookUnchangedAfterReject: stateBefore.bsBook === stateAfter.bsBook,
        txtOpenedBook: txtOpened?.bsBook ?? null,
        txtError,
        toastsAfterTxt: txtToasts.map((item) => item.text),
        screenshot: rejectShot,
        screenshotTxt: h.mask((await h.shot(page, '7-txt-opened')) ?? ''),
        note: toast === null ? 'no toast' : `"${toast.text}"`,
      },
    );
  },
});
