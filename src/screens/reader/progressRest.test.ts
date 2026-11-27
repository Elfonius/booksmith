// At rest only a thin 1-2 art-pixel progress line is drawn;
// the plaque and detail appear only on hover or focus. jsdom does not compute styles: the rule text is tested,
// the real pixel evidence is real exe screenshots (`shots:real`).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { readerErrorKind } from './ReaderError';

const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');
const progressCss = readFileSync(resolve(process.cwd(), 'src/styles/progress-track.css'), 'utf8');

describe('alt ilerleme çizgisi dinlenirken ince (R5)', () => {
  it('the visible line is at most 2 art pixels at rest and 4 on hover, focus or drag', () => {
    const rest =
      /\.bs-rd-track \.bs-progress\s*\{\s*--bs-progress-line:\s*calc\(var\(--bs-px\)\s*\*\s*(\d+)\)/.exec(
        progressCss,
      );
    expect(rest, 'dinlenme kalınlığı tanımlı olmalı').not.toBeNull();
    expect(Number(rest?.[1])).toBeLessThanOrEqual(2);
    expect(progressCss).toMatch(
      /\.bs-rd-foot:hover \.bs-progress,\s*\.bs-rd-foot:focus-within \.bs-progress,\s*\.bs-rd-track \.bs-progress\[data-dragging='true'\]\s*\{\s*--bs-progress-line:\s*calc\(var\(--bs-px\)\s*\*\s*4\)/,
    );
  });

  it('the line height comes from one variable shared by trough and fill', () => {
    expect(progressCss).toMatch(
      /\.bs-progress-trough\s*\{[^}]*height:\s*var\(--bs-progress-line\)/s,
    );
    expect(progressCss).toMatch(/\.bs-progress-fill\s*\{[^}]*height:\s*var\(--bs-progress-line\)/s);
  });

  it('the trough outline is dropped at rest so the line is really 2 art pixels thick', () => {
    expect(progressCss).toMatch(
      /html:not\(\[data-style='minimal'\]\) \.bs-rd-track \.bs-progress-trough\s*\{\s*box-shadow:\s*none/,
    );
    expect(progressCss).toMatch(
      /\.bs-rd-foot:hover \.bs-progress-trough,[\s\S]*?\{\s*box-shadow:\s*0 0 0 var\(--bs-border-width\)/,
    );
  });

  it('the knob appears only on hover, focus or drag', () => {
    expect(progressCss).toMatch(/\.bs-rd-track \.bs-progress-knob\s*\{\s*opacity:\s*0/);
    expect(progressCss).toMatch(
      /\.bs-rd-foot:hover \.bs-progress-knob,\s*\.bs-rd-foot:focus-within \.bs-progress-knob[\s\S]*?\{\s*opacity:\s*1/,
    );
  });

  it('the plaque and the page detail are hidden at rest and shown on hover or focus-within', () => {
    expect(readerCss).toMatch(/\.bs-rd-foot::before\s*\{[^}]*opacity:\s*0/s);
    expect(readerCss).toMatch(
      /\.bs-rd-foot:hover::before,\s*\.bs-rd-foot:focus-within::before\s*\{\s*opacity:\s*1/,
    );
    expect(readerCss).toMatch(/\.bs-rd-info\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none/s);
    expect(readerCss).toMatch(
      /\.bs-rd-foot:hover \.bs-rd-info,\s*\.bs-rd-foot:focus-within \.bs-rd-info\s*\{\s*opacity:\s*1/,
    );
  });

  it('the page detail floats above the line and takes no layout space', () => {
    const info = /^\.bs-rd-info\s*\{([^}]*)\}/m.exec(readerCss)?.[1] ?? '';
    expect(info).toMatch(/position:\s*absolute/);
    expect(info).toMatch(/bottom:\s*100%/);
  });

  it('keeps the 24 css px hit target: the footer and the track stay 12 art pixels tall', () => {
    expect(readerCss).toMatch(/\.bs-rd-foot\s*\{[^}]*height:\s*calc\(var\(--bs-px\) \* 12\)/s);
    expect(readerCss).toMatch(/\.bs-rd-track\s*\{[^}]*height:\s*calc\(var\(--bs-px\) \* 12\)/s);
  });
});

describe('readerErrorKind (R1: hataya özgü eylem)', () => {
  it.each([
    ['password', 'permanent'],
    ['encrypted-archive', 'permanent'],
    ['multivolume-archive', 'permanent'],
    ['encrypted-epub', 'permanent'],
    ['invalid-document', 'permanent'],
    ['unsupported-extension', 'permanent'],
    ['text-encoding', 'permanent'],
    ['missing-file', 'missing'],
    ['missing-pdf', 'missing'],
    ['not-found', 'missing'],
    ['io-error', 'transient'],
    ['internal', 'transient'],
    ['aborted', 'transient'],
    ['unknown', 'transient'],
    ['brand-new-code', 'transient'],
  ])('%s is %s', (code, kind) => {
    expect(readerErrorKind(code)).toBe(kind);
  });
});
