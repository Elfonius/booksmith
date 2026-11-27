// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { LAST_BOOK_STORAGE } from '../shell/types';
import { forgetLastBook, rememberLastBook } from './lastBook';

describe('rememberLastBook (I2)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('reader_open_writes_last_book', () => {
    rememberLastBook('b7');
    expect(window.localStorage.getItem(LAST_BOOK_STORAGE)).toBe('b7');
    rememberLastBook('b9');
    expect(window.localStorage.getItem(LAST_BOOK_STORAGE)).toBe('b9');
  });

  // If a removed book points to the "Reading" plate the marker is cleared;
  // another book's marker is kept (the user does not lose their last book).
  it('forgetLastBook_clears_only_the_removed_book', () => {
    rememberLastBook('b7');
    forgetLastBook('b9');
    expect(window.localStorage.getItem(LAST_BOOK_STORAGE)).toBe('b7');
    forgetLastBook('b7');
    expect(window.localStorage.getItem(LAST_BOOK_STORAGE)).toBeNull();
    forgetLastBook('b7');
    expect(window.localStorage.getItem(LAST_BOOK_STORAGE)).toBeNull();
  });
});
