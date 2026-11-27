// Toolbar tiers. A pure decision function; no DOM or React.
//
// Contract (North Star NOTES.reader.md · product handoff contract):
//   >1100 labeled · <=1100 icon only · <=780 Full screen in More ·
//   <=560 Highlight and Note also in More. If there is no measurement, the wide tier.
import { describe, expect, it } from 'vitest';

import {
  TOOLBAR_COMPACT_BREAKPOINT_CSS,
  TOOLBAR_CONTROLS,
  TOOLBAR_FULLSCREEN_BREAKPOINT_CSS,
  TOOLBAR_LABEL_BREAKPOINT_CSS,
  toolbarLayoutFor,
} from './toolbarLayout';

const ids = (list: readonly string[]): string[] => [...list];

describe('toolbarLayoutFor (ADR-042)', () => {
  it('toolbar_wide_shows_labels_and_every_control', () => {
    const layout = toolbarLayoutFor(1440);
    expect(layout.tier).toBe('wide');
    expect(layout.showLabels).toBe(true);
    expect(layout.showBackLabel).toBe(true);
    expect(layout.showTitle).toBe(true);
    expect(layout.showAuthor).toBe(true);
    expect(layout.showPageTotal).toBe(true);
    expect(ids(layout.bar)).toEqual(ids(TOOLBAR_CONTROLS));
    expect(layout.more).toEqual([]);
  });

  it('toolbar_wide_keeps_labels_just_above_1100', () => {
    expect(toolbarLayoutFor(TOOLBAR_LABEL_BREAKPOINT_CSS + 1).tier).toBe('wide');
    expect(toolbarLayoutFor(TOOLBAR_LABEL_BREAKPOINT_CSS + 1).showLabels).toBe(true);
  });

  it('toolbar_medium_hides_labels_at_1100_but_keeps_back_label', () => {
    const layout = toolbarLayoutFor(TOOLBAR_LABEL_BREAKPOINT_CSS);
    expect(layout.tier).toBe('medium');
    expect(layout.showLabels).toBe(false);
    expect(layout.showBackLabel).toBe(true);
    expect(layout.showTitle).toBe(true);
    expect(layout.showAuthor).toBe(true);
    expect(layout.showPageTotal).toBe(true);
    expect(ids(layout.bar)).toEqual(ids(TOOLBAR_CONTROLS));
    expect(layout.more).toEqual([]);
  });

  it('toolbar_narrow_moves_fullscreen_to_more_at_780', () => {
    const layout = toolbarLayoutFor(TOOLBAR_FULLSCREEN_BREAKPOINT_CSS);
    expect(layout.tier).toBe('narrow');
    expect(layout.showLabels).toBe(false);
    expect(layout.showBackLabel).toBe(false);
    expect(layout.showTitle).toBe(true);
    expect(layout.showAuthor).toBe(false);
    expect(layout.showPageTotal).toBe(true);
    expect(ids(layout.bar)).toEqual(['search', 'highlight', 'note', 'panel', 'look']);
    expect(ids(layout.more)).toEqual(['full']);
  });

  it('toolbar_tiny_moves_highlight_and_note_to_more_at_560', () => {
    const layout = toolbarLayoutFor(TOOLBAR_COMPACT_BREAKPOINT_CSS);
    expect(layout.tier).toBe('tiny');
    expect(layout.showLabels).toBe(false);
    expect(layout.showBackLabel).toBe(false);
    expect(layout.showTitle).toBe(false);
    expect(layout.showAuthor).toBe(false);
    expect(layout.showPageTotal).toBe(false);
    expect(ids(layout.bar)).toEqual(['search', 'panel', 'look']);
    expect(ids(layout.more)).toEqual(['highlight', 'note', 'full']);
  });

  it('toolbar_thresholds_are_inclusive_and_ordered', () => {
    expect(toolbarLayoutFor(TOOLBAR_LABEL_BREAKPOINT_CSS).tier).toBe('medium');
    expect(toolbarLayoutFor(TOOLBAR_LABEL_BREAKPOINT_CSS + 1).tier).toBe('wide');
    expect(toolbarLayoutFor(TOOLBAR_FULLSCREEN_BREAKPOINT_CSS).tier).toBe('narrow');
    expect(toolbarLayoutFor(TOOLBAR_FULLSCREEN_BREAKPOINT_CSS + 1).tier).toBe('medium');
    expect(toolbarLayoutFor(TOOLBAR_COMPACT_BREAKPOINT_CSS).tier).toBe('tiny');
    expect(toolbarLayoutFor(TOOLBAR_COMPACT_BREAKPOINT_CSS + 1).tier).toBe('narrow');
  });

  it('toolbar_without_a_measurement_keeps_every_control_and_label', () => {
    for (const unavailable of [0, -5, Number.NaN]) {
      const layout = toolbarLayoutFor(unavailable);
      expect(layout.tier).toBe('wide');
      expect(layout.showLabels).toBe(true);
      expect(ids(layout.bar)).toEqual(ids(TOOLBAR_CONTROLS));
      expect(layout.more).toEqual([]);
    }
  });

  it('toolbar_never_shares_a_control_between_bar_and_more', () => {
    for (const width of [1440, 1100, 780, 560, 320]) {
      const layout = toolbarLayoutFor(width);
      for (const id of layout.bar) expect(layout.more).not.toContain(id);
      expect([...layout.bar, ...layout.more].sort()).toEqual([...TOOLBAR_CONTROLS].sort());
    }
  });

  it('toolbar_has_no_zoom_or_reading_theme_button', () => {
    // The "moon" button was removed from the bar; there is no −/+ button. The Panel button
    // exists and stays in the bar at every tier. The percent control is a separate component
    // (ZoomControl) and is not part of this inventory.
    const all = new Set<string>([...TOOLBAR_CONTROLS]);
    for (const id of ['rt', 'zin', 'zout']) expect(all.has(id)).toBe(false);
    expect(all.has('panel')).toBe(true);
    for (const width of [1440, 1100, 780, 560, 320]) {
      expect(toolbarLayoutFor(width).bar).toContain('panel');
    }
  });
});
