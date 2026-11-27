// @vitest-environment jsdom
// When the cursor enters the bottom-edge zone the BOTTOM PROGRESS STRIP must also appear
// together with the top bar. When `data-quiet` is removed the bottom strip opacity is 1 and the
// strip content (track + filled part + thumb) is covered by no hiding/layer rule.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CSSProperties, RefObject } from 'react';

import { QUIET_OPEN_GUARD_MS, useQuietChrome } from './useQuietChrome';

const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');
const tokensCss = readFileSync(resolve(process.cwd(), 'docs/design/identity/tokens.css'), 'utf8');
const progressCss = readFileSync(resolve(process.cwd(), 'src/styles/progress-track.css'), 'utf8');

interface Scroller {
  host: HTMLDivElement;
  hostRef: RefObject<HTMLDivElement | null>;
  scrollTo(top: number): void;
}

function makeScroller(): Scroller {
  const host = document.createElement('div');
  let top = 0;
  Object.defineProperty(host, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  document.body.append(host);
  return {
    host,
    hostRef: { current: host },
    scrollTo(value: number): void {
      top = value;
      fireEvent.scroll(host);
    },
  };
}

function Probe({
  scroller,
  footRef,
}: {
  scroller: Scroller;
  footRef: RefObject<HTMLElement | null>;
}) {
  const quiet = useQuietChrome({
    enabled: true,
    bookKey: 'b1',
    footRef,
    scrollHostRef: scroller.hostRef,
    scrollEngages: true,
  });
  return (
    <div className="bs-rd" data-quiet={quiet.hidden ? '1' : undefined}>
      <div className="bs-rd-stage">
        <div className="bs-rd-bar" />
        <div className="bs-rd-sheet" />
        <footer className="bs-rd-foot" ref={footRef}>
          <div className="bs-rd-info">2 / 30</div>
          <div className="bs-rd-track">
            <div
              className="bs-progress"
              role="slider"
              style={{ '--bs-progress-p': '3.4' } as CSSProperties}
            >
              <div className="bs-progress-trough" />
              <div className="bs-progress-fill" />
              <div className="bs-progress-knob" />
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-k1]').forEach((node) => node.remove());
});

describe('K1 · alt kenar sessiz okuma', () => {
  it('bottom edge wakes the bar and keeps the progress strip visible', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const style = document.createElement('style');
    style.dataset.k1 = '';
    style.textContent = `${tokensCss}\n${readerCss}\n${progressCss}`;
    document.head.append(style);

    const scroller = makeScroller();
    const footRef: RefObject<HTMLElement | null> = { current: null };
    render(<Probe scroller={scroller} footRef={footRef} />);
    const foot = footRef.current;
    if (foot === null) throw new Error('The footer probe is missing.');
    foot.getBoundingClientRect = () =>
      ({
        x: 0,
        y: window.innerHeight - 44,
        top: window.innerHeight - 44,
        left: 0,
        right: 1200,
        bottom: window.innerHeight,
        width: 1200,
        height: 44,
        toJSON: () => ({}),
      }) as DOMRect;

    scroller.scrollTo(120);
    act(() => {
      vi.advanceTimersByTime(QUIET_OPEN_GUARD_MS);
    });
    const root = document.querySelector<HTMLElement>('.bs-rd');
    expect(root?.dataset.quiet).toBe('1');
    expect(getComputedStyle(foot).opacity).toBe('0');

    act(() => {
      fireEvent.pointerMove(document, { clientX: 600, clientY: window.innerHeight - 4 });
    });
    expect(root?.dataset.quiet).toBeUndefined();
    expect(getComputedStyle(foot).opacity).toBe('1');

    const strip = document.querySelector<HTMLElement>('.bs-progress');
    const track = document.querySelector<HTMLElement>('.bs-rd-track');
    if (strip === null || track === null) throw new Error('The progress strip is missing.');
    // Hiding only under data-quiet; the strip stays opaque and visible.
    expect(getComputedStyle(strip).opacity).toBe('1');
    expect(getComputedStyle(strip).visibility).not.toBe('hidden');
    expect(getComputedStyle(strip).display).not.toBe('none');
    // The fill pseudo-element and the track are not in the same layer: the track is on top.
    expect(getComputedStyle(track).zIndex).toBe('2');
    expect(readerCss).toMatch(
      /\.bs-rd\[data-quiet='1'\]\s+\.bs-rd-foot\s*\{[^}]*opacity:\s*0[^}]*pointer-events:\s*none/,
    );
    expect(readerCss).not.toMatch(/\.bs-progress[^{}]*\{[^}]*opacity:\s*0/);
  });
});
