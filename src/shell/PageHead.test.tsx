// @vitest-environment jsdom
/**
 * Shared page heading plate. Notes, Bookmarks, Collections, Notebook and
 * Stats use the same component; the style is in `pagehead.css`, the size comes from a single window rule (`shell.css`
 * `--bs-font-size-pagehead`: compact/short → pixel-1); Minimal: vertical heading.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import '../test/render';
import { PageHead } from './PageHead';

const HEADING = 'Başlık';
const COUNT = '3 kayıt';
const css = readFileSync(resolve(process.cwd(), 'src/styles/pagehead.css'), 'utf8');
const shell = readFileSync(resolve(process.cwd(), 'src/styles/shell.css'), 'utf8');

function cssRule(source: string, selector: string): string {
  const start = source.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('}', start) + 1);
}

describe('PageHead', () => {
  it('renders_one_h1_and_a_live_subtitle', () => {
    const { container } = render(<PageHead title={HEADING} sub={COUNT} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(HEADING);
    const sub = container.querySelector('.bs-pagehead-sub');
    expect(sub?.textContent).toBe(COUNT);
    expect(sub?.getAttribute('aria-live')).toBe('polite');
  });

  it('keeps_the_live_region_when_the_subtitle_is_empty', () => {
    const { container } = render(<PageHead title={HEADING} />);
    expect(container.querySelector('.bs-pagehead-sub')?.textContent).toBe('');
  });

  it('passes_the_title_id_and_an_optional_decorative_mark_between_title_and_subtitle', () => {
    const { container } = render(
      <PageHead
        title={HEADING}
        sub={COUNT}
        titleId="bs-x-title"
        mark={<span className="bs-test-mark" aria-hidden="true" />}
      />,
    );
    expect(screen.getByRole('heading', { level: 1 }).id).toBe('bs-x-title');
    const kids = Array.from(container.querySelector('.bs-pagehead')?.children ?? []).map(
      (node) => node.className,
    );
    expect(kids).toEqual(['bs-pagehead-title', 'bs-test-mark', 'bs-pagehead-sub']);
  });

  it('title_size_comes_from_the_single_window_rule_and_no_literals', () => {
    // The size is not chosen per screen: `--bs-font-size-pagehead` (shell.css) comes from the window tier.
    expect(css).toContain('var(--bs-font-size-pagehead)');
    expect(css).not.toContain('var(--bs-font-size-pixel-');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    expect(css).not.toMatch(/\d+px/);
    const normal = cssRule(shell, 'html');
    expect(normal).toContain('--bs-font-size-pagehead: var(--bs-font-size-pixel-2)');
    const small = cssRule(shell, "html[data-layout='compact'],\nhtml[data-height='short']");
    expect(small).toContain('--bs-font-size-pagehead: var(--bs-font-size-pixel-1)');
  });

  it('settings_and_workshop_use_the_component_and_the_temporary_bridge_rules_are_gone', () => {
    for (const file of ['Settings', 'Workshop']) {
      const tsx = readFileSync(resolve(process.cwd(), `src/screens/${file}.tsx`), 'utf8');
      expect(tsx, file).toContain('<PageHead');
      expect(tsx, file).not.toMatch(/bs-(?:se|wk)-(?:titleblock|maintitle)/);
    }
    for (const selector of ['.bs-wk-title', '.bs-se-maintitle', '.bs-wk-titleblock']) {
      expect(shell, selector).not.toContain(selector);
    }
    const settingsCss = readFileSync(resolve(process.cwd(), 'src/styles/settings.css'), 'utf8');
    const workshopCss = readFileSync(resolve(process.cwd(), 'src/styles/workshop.css'), 'utf8');
    expect(settingsCss).not.toMatch(/\.bs-se-(?:titleblock|maintitle|sub) \{/);
    expect(workshopCss).not.toMatch(/\.bs-wk-(?:titleblock|title|sub) \{/);
  });

  it('decorative_mark_disappears_in_the_short_height_tier', () => {
    expect(css).toContain("html[data-height='short'] .bs-pagehead .bs-sprite-anim");
  });

  it('every_main_screen_shares_the_component_and_drops_its_own_title_blocks', () => {
    for (const file of ['Notes', 'Bookmarks', 'Notebook', 'Stats']) {
      const tsx = readFileSync(resolve(process.cwd(), `src/screens/${file}.tsx`), 'utf8');
      expect(tsx, file).toContain('<PageHead');
      expect(tsx, file).not.toMatch(/(?:nt|bm|col|nb|stats)-titleblock/);
    }
    for (const file of ['stats', 'notebook']) {
      const own = readFileSync(resolve(process.cwd(), `src/styles/${file}.css`), 'utf8');
      expect(own, file).not.toMatch(/\.bs-(?:stats|nb)-(?:titleblock|title|sub) \{/);
    }
  });
});
