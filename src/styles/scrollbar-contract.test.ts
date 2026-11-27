// @vitest-environment jsdom
// The themed scrollbar is a SINGLE shared pattern. The gray/white Windows
// default must stay on no scrollable container; every container is fed from the same root rule
// (tokenized `scrollbar-color` + `::-webkit-scrollbar`).
//
// Contract:
// - There is a single root pattern in `shell.css` (`*` and `*::-webkit-scrollbar*`).
// - No other style file defines its own bar color/width.
// - The navlist's deliberate "hidden on overflow" rule is the only exception (the menu bar).
// - Scrollable containers of the reader, panel tabs and other screens fall within this
//   root pattern; class names are the DOM contract.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { ReaderPanel, type ReaderPanelProps } from '../screens/reader/ReaderPanel';

const STYLES_DIR = resolve(process.cwd(), 'src/styles');
const cssFiles = readdirSync(STYLES_DIR)
  .filter((name) => name.endsWith('.css'))
  .sort();
const cssByName = new Map(
  cssFiles.map((name) => [name, readFileSync(resolve(STYLES_DIR, name), 'utf8')]),
);
const shellCss = cssByName.get('shell.css') ?? '';
/** So comments do not count as selectors: the contract reads only real rules. */
const shellCode = shellCss.replace(/\/\*[\s\S]*?\*\//g, '');

/** Returns the selector's body (the only rule the test reads). */
function ruleBody(css: string, selector: string, expected?: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // It can also be the first member of the selector list (e.g. `.bs-pop.bs-rd-viewpop, …`).
  const rule = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'gs');
  for (const match of css.matchAll(rule)) {
    const body = match[1] ?? '';
    if (expected === undefined || body.includes(expected)) return body;
  }
  return '';
}

/** The `::-webkit-scrollbar` rule selectors in a CSS file. */
function webkitScrollbarSelectors(css: string): string[] {
  const out: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (match[1]?.includes('::-webkit-scrollbar')) {
      out.push((match[1] ?? '').trim().replace(/\s+/g, ' '));
    }
  }
  return out;
}

interface ScrollContainer {
  /** Component file: is the class name really drawn in the DOM? */
  file: string;
  className: string;
  /** The style file that owns the rule and the selector that declares scrolling. */
  css: string;
  selector: string;
}

/** Scrollable containers: DOM contract + really `overflow: auto/scroll`. */
const SCROLL_CONTAINERS: readonly ScrollContainer[] = [
  {
    file: 'src/screens/reader/SinglePageView.tsx',
    className: 'bs-rd-page-host',
    css: 'reader.css',
    selector: '.bs-rd-page-host',
  },
  {
    file: 'src/screens/reader/ReaderPanel.tsx',
    className: 'bs-rd-pbody',
    css: 'reader.css',
    selector: '.bs-rd-pbody',
  },
  {
    file: 'src/screens/reader/ReaderPanel.tsx',
    className: 'bs-rd-thumbscroll',
    css: 'reader.css',
    selector: '.bs-rd-thumbscroll',
  },
  {
    file: 'src/screens/reader/ContinuousView.tsx',
    className: 'bs-rd-continuous',
    css: 'reader.css',
    selector: '.bs-rd-continuous',
  },
  {
    file: 'src/screens/Stats.tsx',
    className: 'bs-stats-case',
    css: 'stats.css',
    selector: '.bs-stats-case.bs-frame',
  },
  {
    file: 'src/screens/Notes.tsx',
    className: 'bs-nt-scroll',
    css: 'notes.css',
    selector: '.bs-nt-scroll',
  },
  {
    file: 'src/screens/Bookmarks.tsx',
    className: 'bs-nt-scroll',
    css: 'notes.css',
    selector: '.bs-nt-scroll',
  },
  {
    file: 'src/screens/Collections.tsx',
    className: 'bs-col-addlist',
    css: 'collections.css',
    selector: '.bs-col-addlist',
  },
  {
    file: 'src/screens/Settings.tsx',
    className: 'bs-se-panel',
    css: 'settings.css',
    selector: '.bs-se-panel',
  },
  {
    file: 'src/screens/Library.tsx',
    className: 'bs-lib-scroll',
    css: 'library.css',
    selector: '.bs-lib-scroll',
  },
  {
    file: 'src/screens/reader/ShortcutHelp.tsx',
    className: 'bs-dialog-b',
    css: 'reader.css',
    selector: '.bs-rd-helpdlg .bs-dialog-b',
  },
  {
    file: 'src/screens/reader/ViewPopover.tsx',
    className: 'bs-rd-viewpop',
    css: 'reader.css',
    selector: '.bs-pop.bs-rd-viewpop',
  },
  {
    file: 'src/shell/Select.tsx',
    className: 'bs-select-list',
    css: 'shell.css',
    selector: '.bs-pop',
  },
];

const PANEL_BASE: ReaderPanelProps = {
  open: true,
  tab: 'thumbs',
  onTab: () => undefined,
  onClose: () => undefined,
  outline: [],
  bookmarks: [],
  notes: [],
  currentPage: 2,
  pageCount: 12,
  thumbnails: {
    pageCount: 12,
    renderThumbnail: () => Promise.resolve(),
  },
  bookmarkedHere: false,
  onGoToPage: () => undefined,
  onToggleBookmark: () => undefined,
  onRemoveBookmark: () => undefined,
};

afterEach(cleanup);

describe('kaydırma çubuğu · tek ortak desen', () => {
  it('defines_one_root_token_pattern_for_every_scrollable_area', () => {
    const base = ruleBody(shellCss, '*', 'scrollbar-width');
    expect(base).toContain('scrollbar-width: thin');
    expect(base).toContain(
      'scrollbar-color: var(--bs-color-scrollbar-thumb) var(--bs-color-scrollbar-track)',
    );

    const bar = ruleBody(shellCss, '*::-webkit-scrollbar');
    expect(bar).toContain('width: var(--bs-scrollbar-w)');
    expect(bar).toContain('height: var(--bs-scrollbar-w)');
    expect(ruleBody(shellCss, '*::-webkit-scrollbar-track')).toContain(
      'background: var(--bs-color-scrollbar-track)',
    );
    expect(ruleBody(shellCss, '*::-webkit-scrollbar-thumb')).toContain(
      'background: var(--bs-color-scrollbar-thumb)',
    );
    expect(ruleBody(shellCss, '*::-webkit-scrollbar-thumb:hover')).toContain(
      'background: var(--bs-color-scrollbar-thumb-hover)',
    );
    expect(ruleBody(shellCss, '*::-webkit-scrollbar-corner')).toContain(
      'background: var(--bs-color-scrollbar-track)',
    );
  });

  it('no_other_stylesheet_copies_the_scrollbar_rule', () => {
    // Single source: `scrollbar-color` appears only in the root pattern. Other files
    // do not copy their own color/width definition (new containers join the root pattern).
    for (const [name, css] of cssByName) {
      if (name === 'shell.css') continue;
      expect(css).not.toContain('scrollbar-color:');
      expect(css).not.toContain('scrollbar-width:');
      expect(css).not.toContain('::-webkit-scrollbar');
    }
  });

  it('only_the_intentional_navlist_override_remains', () => {
    const selectors = webkitScrollbarSelectors(shellCode);
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) {
      // The root pseudo-element or the deliberate navlist exception; there is no other bar rule.
      expect(selector.startsWith('*::-webkit-scrollbar') || selector.includes('.bs-navlist')).toBe(
        true,
      );
    }
    // The only rule that defines color is the root pattern; navlist only visibility/width.
    // Navlist's `scrollbar-color: auto` line gives no color; since the root `scrollbar-color` switches Chromium to the standard (arrowed) bar,
    // the thin bar returns to custom drawing with `auto`, and the color still comes from the root pseudo-elements.
    expect(shellCode.match(/scrollbar-color\s*:\s*(?!auto)\S/g)).toHaveLength(1);
    expect(shellCode.match(/scrollbar-color\s*:\s*auto/g)).toHaveLength(1);
    expect(shellCode.match(/scrollbar-width\s*:\s*thin/g)).toHaveLength(1);
  });

  it('scroll_containers_are_covered_by_the_root_pattern', () => {
    for (const container of SCROLL_CONTAINERS) {
      const source = readFileSync(resolve(process.cwd(), container.file), 'utf8');
      expect(source, `${container.file} must render .${container.className}`).toContain(
        container.className,
      );
      // The container really scrolls; the root pattern (`*`) covers every element.
      const body = ruleBody(cssByName.get(container.css) ?? '', container.selector);
      expect(body, `${container.css} ${container.selector} must scroll`).toMatch(
        /overflow(?:-[xy])?:\s*(?:auto|scroll)/,
      );
    }
  });

  it('reader_panel_scroll_hosts_are_rendered_inside_the_document', () => {
    render(createElement(ReaderPanel, PANEL_BASE));
    const dialog = screen.getByRole('dialog');
    const body = dialog.querySelector<HTMLElement>('.bs-rd-pbody');
    const thumbs = dialog.querySelector<HTMLElement>('.bs-rd-thumbscroll');
    expect(body).not.toBeNull();
    expect(thumbs).not.toBeNull();
    // The root pattern covers every element: these containers are themed even without adding a class.
    expect(body?.matches('*')).toBe(true);
    expect(thumbs?.matches('*')).toBe(true);
  });
});
