import { describe, expect, it } from 'vitest';

import { createNavHistory } from './navHistory';

describe('navHistory (Alt+←/→ gezinme geçmişi, R4)', () => {
  it('starts empty: back and forward do nothing', () => {
    const history = createNavHistory();
    expect(history.back(5)).toBeNull();
    expect(history.forward(5)).toBeNull();
    expect(history.size()).toEqual({ back: 0, forward: 0 });
  });

  it('records the place you jumped from and walks back and forward', () => {
    const history = createNavHistory();
    history.jump(3, 40, 'panel');
    expect(history.back(40)).toBe(3);
    expect(history.size()).toEqual({ back: 0, forward: 1 });
    expect(history.forward(3)).toBe(40);
    expect(history.size()).toEqual({ back: 1, forward: 0 });
  });

  it('ignores a jump to the same page', () => {
    const history = createNavHistory();
    history.jump(7, 7, 'goto');
    expect(history.size()).toEqual({ back: 0, forward: 0 });
  });

  it('a new jump after going back clears the forward stack (browser history rule)', () => {
    const history = createNavHistory();
    history.jump(1, 20, 'panel');
    expect(history.back(20)).toBe(1);
    history.jump(1, 30, 'goto');
    expect(history.size()).toEqual({ back: 1, forward: 0 });
    expect(history.forward(30)).toBeNull();
  });

  it('merges consecutive jumps of the same kind into one entry (search hit to hit)', () => {
    const history = createNavHistory();
    history.jump(2, 10, 'search');
    history.jump(10, 14, 'search');
    history.jump(14, 31, 'search');
    expect(history.size()).toEqual({ back: 1, forward: 0 });
    expect(history.back(31)).toBe(2);
  });

  it('does not merge when the reader moved away from the jump target first', () => {
    const history = createNavHistory();
    history.jump(2, 10, 'search');
    // The reader turned from 10 to 11, then made a new search jump.
    history.jump(11, 25, 'search');
    expect(history.size()).toEqual({ back: 2, forward: 0 });
    expect(history.back(25)).toBe(11);
    expect(history.back(11)).toBe(2);
  });

  it('does not merge jumps of different kinds', () => {
    const history = createNavHistory();
    history.jump(2, 10, 'search');
    history.jump(10, 50, 'panel');
    expect(history.size()).toEqual({ back: 2, forward: 0 });
  });

  it('caps the stack and drops the oldest entries', () => {
    const history = createNavHistory(3);
    for (let page = 1; page <= 6; page += 1) history.jump(page * 10, page * 10 + 1, 'goto');
    expect(history.size().back).toBe(3);
    expect(history.back(0)).toBe(60);
    expect(history.back(0)).toBe(50);
    expect(history.back(0)).toBe(40);
    expect(history.back(0)).toBeNull();
  });

  it('clear forgets everything', () => {
    const history = createNavHistory();
    history.jump(1, 9, 'panel');
    history.back(9);
    history.clear();
    expect(history.size()).toEqual({ back: 0, forward: 0 });
    expect(history.back(1)).toBeNull();
  });
});
