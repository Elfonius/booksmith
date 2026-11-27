// @vitest-environment jsdom
// View window. Mode cards write `bs.viewMode`, the wheel
// `bs.wheelMode` and quiet reading `bs.quietReading` through the existing paths;
// zoom uses the same `ZoomApi` state (no copy state).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { t } from '../../i18n';
import { NO_CROP, type CropMode } from '../../readers/pdf/crop';
import type { PageCrop } from '../../readers/engine';
import { DEFAULT_TYPOGRAPHY, type Typography } from '../../readers/typography';
import type { AppTheme, ReadingThemePreference } from '../../styles/theme';
import { readQuietReading, writeQuietReading } from './useQuietChrome';
import {
  readWheelMode,
  zoomLabel,
  writeWheelMode,
  type ZoomApi,
  type ZoomMode,
  type ZoomWheelMode,
} from './useZoom';
import { readViewMode, writeViewMode, type ViewMode } from './viewMode';
import { ViewPopover } from './ViewPopover';

afterEach(() => {
  cleanup();
});

function makeAnchor(): HTMLButtonElement {
  const anchor = document.createElement('button');
  anchor.type = 'button';
  document.body.appendChild(anchor);
  return anchor;
}

function Host({ anchor, onClose }: { anchor: HTMLElement; onClose: () => void }) {
  const [reading, setReading] = useState<ReadingThemePreference>('auto');
  const [viewMode, setViewMode] = useState<ViewMode>(() => readViewMode());
  const [wheelMode, setWheelMode] = useState<ZoomWheelMode>(() => readWheelMode());
  const [quiet, setQuiet] = useState<boolean>(() => readQuietReading());
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width');
  const theme: AppTheme = 'smithy-day';
  const zoom: ZoomApi = {
    mode: zoomMode,
    zoom: 1,
    percent: 75,
    fitPageScale: 1,
    stepIn: () => setZoomMode('custom'),
    stepOut: () => setZoomMode('custom'),
    fitPage: () => setZoomMode('fit-page'),
    fitWidth: () => setZoomMode('fit-width'),
    setZoom: () => setZoomMode('custom'),
  };

  return (
    <ViewPopover
      anchor={anchor}
      onClose={onClose}
      theme={theme}
      reading={reading}
      onReading={setReading}
      zoom={zoom}
      viewMode={viewMode}
      onViewMode={(mode) => {
        writeViewMode(mode);
        setViewMode(mode);
      }}
      wheelMode={wheelMode}
      onWheelMode={(mode) => {
        writeWheelMode(mode);
        setWheelMode(mode);
      }}
      quietReading={quiet}
      onQuietReading={(enabled) => {
        writeQuietReading(enabled);
        setQuiet(enabled);
      }}
    />
  );
}

function LookHost({ anchor }: { anchor: HTMLElement }) {
  const [open, setOpen] = useState(true);
  return open ? <Host anchor={anchor} onClose={() => setOpen(false)} /> : null;
}

function viewPopover(): HTMLElement {
  return screen.getByRole('dialog', { name: t('rd.look') });
}

beforeEach(() => {
  window.localStorage.clear();
});

describe('Görünüm penceresi (ADR-042)', () => {
  it('opens under the button with all sections in prototype order', () => {
    render(<LookHost anchor={makeAnchor()} />);
    const dialog = viewPopover();
    const headings = Array.from(dialog.querySelectorAll('h3')).map((node) => node.textContent);
    expect(headings).toEqual([
      t('personalize.viewMode.title'),
      t('reader.zoom.label'),
      t('pers.reading'),
      t('personalize.wheel.title'),
      t('rd.look.space'),
    ]);
    expect(within(dialog).queryAllByRole('radio')).toHaveLength(3 + 6 + 2);
    expect(dialog.id).toBe('bs-rd-viewpop');
  });

  it('son bölümün altı dikişli kâğıdın iç sınırını aşmaz (kaydırma içeride)', () => {
    render(<LookHost anchor={makeAnchor()} />);
    const dialog = viewPopover();
    const body = dialog.querySelector<HTMLElement>('.bs-rd-lookbody');
    const scroll = dialog.querySelector<HTMLElement>('.bs-rd-lookscroll');
    expect(body).not.toBeNull();
    expect(scroll).not.toBeNull();
    // The scroll container is INSIDE the paper: the outer paper/stitching is fixed, the content does not overflow its inner padding.
    expect(body?.contains(scroll)).toBe(true);
    const last = scroll?.lastElementChild;
    expect(last?.tagName).toBe('SECTION');
    expect(last?.textContent).toContain(t('personalize.quiet.hint'));

    // Contract (jsdom does not measure layout): the outer body clips, the inner container scrolls; the Smithy paper margin
    // is larger than the stitch band (2 px line + 2 px inner padding), so the last row stays above the stitching.
    const css = readFileSync(join(process.cwd(), 'src', 'styles', 'reader.css'), 'utf8');
    expect(css).toMatch(/\.bs-rd-lookbody\s*{[^}]*overflow:\s*hidden/);
    expect(css).toMatch(/\.bs-rd-lookscroll\s*{[^}]*overflow-y:\s*auto/);
    const padding =
      /html\[data-style='smithy'\] \.bs-rd-lookbody\s*{[^}]*padding:\s*calc\(var\(--bs-px\) \* (\d+)\)/.exec(
        css,
      );
    expect(padding?.[1]).toBeDefined();
    const paperPaddingPx = Number(padding?.[1] ?? 0) * 2; // --bs-px = 2 css px
    expect(paperPaddingPx).toBeGreaterThanOrEqual(4 + 1); // stitch band 4 px + 1 px of breathing room
  });

  it('escape_closes_and_returns_focus_to_the_view_button', async () => {
    const anchor = makeAnchor();
    render(<LookHost anchor={anchor} />);
    const continuous = within(viewPopover()).getByRole('radio', {
      name: t('personalize.viewMode.continuous'),
    });
    continuous.focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('rd.look') })).toBeNull());
    expect(document.activeElement).toBe(anchor);
  });

  it('outside_click_closes', async () => {
    render(<LookHost anchor={makeAnchor()} />);
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('rd.look') })).toBeNull());
  });

  it('layout_card_choice_changes_and_persists_the_view_mode', async () => {
    render(<LookHost anchor={makeAnchor()} />);
    const group = within(viewPopover()).getByRole('radiogroup', {
      name: t('personalize.viewMode.title'),
    });
    const single = group.querySelector<HTMLElement>('[data-value="single"]');
    if (single === null) throw new Error('The single-page card is missing.');
    fireEvent.click(single);
    await waitFor(() => expect(single.getAttribute('aria-checked')).toBe('true'));
    expect(window.localStorage.getItem('bs.viewMode')).toBe('single');
  });

  it('layout_cards_move_with_arrow_keys', () => {
    render(<LookHost anchor={makeAnchor()} />);
    const group = within(viewPopover()).getByRole('radiogroup', {
      name: t('personalize.viewMode.title'),
    });
    const continuous = group.querySelector<HTMLElement>('[data-value="continuous"]');
    const single = group.querySelector<HTMLElement>('[data-value="single"]');
    if (continuous === null || single === null) throw new Error('The layout cards are missing.');
    continuous.focus();
    fireEvent.keyDown(continuous, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(single);
    expect(single.getAttribute('aria-checked')).toBe('true');
    expect(window.localStorage.getItem('bs.viewMode')).toBe('single');
  });

  it('fit_buttons_show_the_active_mode', async () => {
    render(<LookHost anchor={makeAnchor()} />);
    const dialog = viewPopover();
    const fitWidth = within(dialog).getByRole('button', { name: t('reader.zoom.fitWidth') });
    const fitPage = within(dialog).getByRole('button', { name: t('reader.zoom.fit') });
    expect(fitWidth.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(fitPage);
    await waitFor(() => expect(fitPage.getAttribute('aria-pressed')).toBe('true'));
    expect(fitWidth.getAttribute('aria-pressed')).toBe('false');
  });

  it('mouse_wheel_choice_persists', async () => {
    render(<LookHost anchor={makeAnchor()} />);
    const group = within(viewPopover()).getByRole('radiogroup', {
      name: t('personalize.wheel.title'),
    });
    const zoom = group.querySelector<HTMLElement>('[data-value="zoom"]');
    if (zoom === null) throw new Error('The wheel "Zoom" option is missing.');
    fireEvent.click(zoom);
    await waitFor(() => expect(zoom.getAttribute('aria-checked')).toBe('true'));
    expect(window.localStorage.getItem('bs.wheelMode')).toBe('zoom');
    expect(
      within(group.parentElement as HTMLElement).getByText(t('rd.look.wheel.hint')),
    ).toBeTruthy();
  });

  it('quiet_reading_switch_persists', async () => {
    render(<LookHost anchor={makeAnchor()} />);
    const toggle = within(viewPopover()).getByRole('switch', {
      name: t('personalize.quiet.title'),
    });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(window.localStorage.getItem('bs.quietReading')).toBe('off');
  });

  it('zoom_is_a_single_control_with_steps_and_no_second_percent_list', async () => {
    render(<LookHost anchor={makeAnchor()} />);
    const dialog = viewPopover();
    // The old double control (segment + percent dropdown) is gone: no dropdown trigger is found.
    expect(within(dialog).queryByRole('button', { name: t('reader.zoom.label') })).toBeNull();
    expect(dialog.querySelector('.bs-select')).toBeNull();
    const value = dialog.querySelector('[data-bs-zoom-value]');
    expect(value?.textContent).toBe(t('reader.zoom.fitWidth'));

    fireEvent.click(within(dialog).getByRole('button', { name: t('reader.zoom.fit') }));
    await waitFor(() => expect(value?.textContent).toBe(t('reader.zoom.fit')));
  });

  it('zoom_step_buttons_call_the_zoom_api', () => {
    const steps: string[] = [];
    const anchor = makeAnchor();
    const zoom: ZoomApi = {
      mode: 'custom',
      zoom: 1.25,
      percent: 125,
      fitPageScale: 1,
      stepIn: () => steps.push('in'),
      stepOut: () => steps.push('out'),
      fitPage: () => undefined,
      fitWidth: () => undefined,
      setZoom: () => undefined,
    };
    render(
      <ViewPopover
        anchor={anchor}
        onClose={() => undefined}
        theme={'smithy-day' as AppTheme}
        reading={'auto' as ReadingThemePreference}
        onReading={() => undefined}
        zoom={zoom}
        viewMode="continuous"
        onViewMode={() => undefined}
        wheelMode="scroll"
        onWheelMode={() => undefined}
        quietReading
        onQuietReading={() => undefined}
      />,
    );
    const dialog = viewPopover();
    expect(dialog.querySelector('[data-bs-zoom-value]')?.textContent).toBe(zoomLabel(zoom));
    fireEvent.click(within(dialog).getByRole('button', { name: t('reader.zoom.in') }));
    fireEvent.click(within(dialog).getByRole('button', { name: t('reader.zoom.out') }));
    expect(steps).toEqual(['in', 'out']);
  });

  it('reading_theme_cards_use_the_existing_preference', async () => {
    render(<LookHost anchor={makeAnchor()} />);
    const group = within(viewPopover()).getByRole('radiogroup', { name: t('pers.reading') });
    const dark = group.querySelector<HTMLElement>('[data-value="dark"]');
    if (dark === null) throw new Error('The dark reading-theme card is missing.');
    fireEvent.click(dark);
    await waitFor(() => expect(dark.getAttribute('aria-checked')).toBe('true'));
    expect(group.querySelector('[data-value="auto"]')?.getAttribute('aria-checked')).toBe('false');
  });

  function renderWith(extra: {
    viewMode: ViewMode;
    spreadSupported?: boolean;
    spreadFallback?: boolean;
    onViewMode?: (mode: ViewMode) => void;
  }): void {
    const zoom: ZoomApi = {
      mode: 'fit-page',
      zoom: 1,
      percent: 100,
      fitPageScale: 1,
      stepIn: () => undefined,
      stepOut: () => undefined,
      fitPage: () => undefined,
      fitWidth: () => undefined,
      setZoom: () => undefined,
    };
    render(
      <ViewPopover
        anchor={makeAnchor()}
        onClose={() => undefined}
        theme={'smithy-day' as AppTheme}
        reading={'auto' as ReadingThemePreference}
        onReading={() => undefined}
        zoom={zoom}
        viewMode={extra.viewMode}
        onViewMode={extra.onViewMode ?? (() => undefined)}
        spreadSupported={extra.spreadSupported}
        spreadFallback={extra.spreadFallback}
        wheelMode="scroll"
        onWheelMode={() => undefined}
        quietReading
        onQuietReading={() => undefined}
      />,
    );
  }

  it('two_pages_card_selects_spread_on_fixed_page_engines', () => {
    const picked: ViewMode[] = [];
    renderWith({ viewMode: 'single', onViewMode: (mode) => picked.push(mode) });
    expect(viewPopover().querySelector('[data-bs-spread-hint]')).toBeNull();
    const card = within(viewPopover()).getByRole('radio', {
      name: t('personalize.viewMode.spread'),
    });
    expect(card.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(card);
    expect(picked).toEqual(['spread']);
    cleanup();
    renderWith({ viewMode: 'spread', onViewMode: (mode) => picked.push(mode) });
    expect(viewPopover().querySelector('[data-bs-spread-hint]')?.textContent).toBe(
      t('rd.look.spread.hint'),
    );
  });

  it('two_pages_card_is_off_for_reflowing_formats_and_says_why', () => {
    const picked: ViewMode[] = [];
    renderWith({
      viewMode: 'single',
      spreadSupported: false,
      onViewMode: (mode) => picked.push(mode),
    });
    const card = within(viewPopover()).getByRole('radio', {
      name: t('personalize.viewMode.spread'),
    });
    expect(card.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(card);
    expect(picked).toEqual([]);
    expect(viewPopover().querySelector('[data-bs-spread-hint]')?.textContent).toBe(
      t('rd.look.spread.unsupported'),
    );
  });

  it('narrow_window_hint_replaces_the_cover_hint_in_spread_mode', () => {
    renderWith({ viewMode: 'spread', spreadFallback: true });
    const hint = viewPopover().querySelector('[data-bs-spread-hint]');
    expect(hint?.getAttribute('data-bs-spread-hint')).toBe('narrow');
    expect(hint?.textContent).toBe(t('rd.look.spread.narrow'));
  });
});

describe('metin düzeni bölümü (P-F)', () => {
  function TypoHost({ supported, bookTypeface }: { supported: boolean; bookTypeface?: boolean }) {
    const anchor = makeAnchor();
    const [value, setValue] = useState<Typography>(DEFAULT_TYPOGRAPHY);
    return (
      <ViewPopover
        anchor={anchor}
        onClose={() => undefined}
        theme="smithy-day"
        reading="auto"
        onReading={() => undefined}
        zoom={{
          mode: 'fit-width',
          zoom: 1,
          percent: 100,
          fitPageScale: 1,
          stepIn: () => undefined,
          stepOut: () => undefined,
          fitPage: () => undefined,
          fitWidth: () => undefined,
          setZoom: () => undefined,
        }}
        viewMode="continuous"
        onViewMode={() => undefined}
        wheelMode="scroll"
        onWheelMode={() => undefined}
        quietReading={false}
        onQuietReading={() => undefined}
        typography={{ value, supported, bookTypeface, onChange: setValue }}
      />
    );
  }

  it('akışkan metinde hazır ayar ve alanlar çalışır; Özel durumu gösterilir', () => {
    render(<TypoHost supported />);
    const box = within(viewPopover());
    const presets = within(box.getByRole('radiogroup', { name: t('typo.preset') }));
    expect(
      presets.getByRole('radio', { name: t('typo.preset.balanced') }).getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(presets.getByRole('radio', { name: t('typo.preset.compact') }));
    const lines = within(box.getByRole('radiogroup', { name: t('typo.lines') }));
    expect(
      lines.getByRole('radio', { name: t('typo.lines.tight') }).getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(lines.getByRole('radio', { name: t('typo.lines.relaxed') }));
    expect(
      within(box.getByRole('radiogroup', { name: t('typo.preset') }))
        .getByRole('radio', { name: t('typo.preset.custom') })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(box.getByText(t('typo.hint'))).toBeTruthy();
  });

  it('PDF/CBZ gibi sabit sayfada metin düzeni bölümü hiç çizilmez (ADR-058, S5; ADR-040)', () => {
    render(<TypoHost supported={false} />);
    const box = within(viewPopover());
    const typoControls = box
      .queryAllByRole('radio')
      .filter(
        (radio) =>
          radio.hasAttribute('data-bs-typo-field') || radio.hasAttribute('data-bs-typo-preset'),
      );
    expect(typoControls).toHaveLength(0);
    expect(box.queryByRole('radiogroup', { name: t('typo.preset') })).toBeNull();
    expect(box.queryByText(t('typo.unsupported'))).toBeNull();
    expect(viewPopover().querySelector('[data-bs-typography-supported]')).toBeNull();
  });

  it('yazı tipi: "Kitabın kendi" varsayılandır; açıklama kitapta yazı tipi olup olmadığını söyler (ADR-054)', () => {
    const first = render(<TypoHost supported bookTypeface />);
    let box = within(viewPopover());
    let fonts = within(box.getByRole('radiogroup', { name: t('typo.font') }));
    expect(
      fonts.getByRole('radio', { name: t('typo.font.book') }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(fonts.getAllByRole('radio')).toHaveLength(3);
    expect(box.getByText(t('typo.font.book.live'))).toBeTruthy();
    expect(box.queryByText(t('typo.font.book.none'))).toBeNull();
    first.unmount();

    // TXT/MD or EPUB without a typeface: the option falls to the app reading typeface with a description.
    render(<TypoHost supported bookTypeface={false} />);
    box = within(viewPopover());
    expect(box.getByText(t('typo.font.book.none'))).toBeTruthy();
    expect(box.queryByText(t('typo.font.book.live'))).toBeNull();
    // When the app typeface is selected the description appears and the preset becomes Custom; going back to "Book's own" returns to Balanced.
    fonts = within(box.getByRole('radiogroup', { name: t('typo.font') }));
    fireEvent.click(fonts.getByRole('radio', { name: t('typo.font.sans') }));
    expect(box.queryByText(t('typo.font.book.none'))).toBeNull();
    expect(
      within(box.getByRole('radiogroup', { name: t('typo.preset') }))
        .getByRole('radio', { name: t('typo.preset.custom') })
        .getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(fonts.getByRole('radio', { name: t('typo.font.book') }));
    expect(
      within(box.getByRole('radiogroup', { name: t('typo.preset') }))
        .getByRole('radio', { name: t('typo.preset.balanced') })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('sabit sayfada (PDF/CBZ/CBR) "Kitabın kendi" açıklaması ve sabit düzen nedeni de çıkmaz', () => {
    render(<TypoHost supported={false} bookTypeface />);
    const box = within(viewPopover());
    expect(box.queryByText(t('typo.font.book.live'))).toBeNull();
    expect(box.queryByText(t('typo.font.book.none'))).toBeNull();
    expect(box.queryByText(t('typo.unsupported'))).toBeNull();
  });
});

describe('kenar kırpma bölümü (ADR-061)', () => {
  interface CropState {
    mode: CropMode;
    margins: PageCrop;
    measuring?: boolean;
    measureFailed?: boolean;
  }

  function CropHost({
    initial,
    calls,
  }: {
    initial: CropState;
    calls: { modes: CropMode[]; edges: Array<[keyof PageCrop, number]> };
  }) {
    const anchor = makeAnchor();
    const [state, setState] = useState<CropState>(initial);
    return (
      <ViewPopover
        anchor={anchor}
        onClose={() => undefined}
        theme="smithy-day"
        reading="auto"
        onReading={() => undefined}
        zoom={{
          mode: 'fit-width',
          zoom: 1,
          percent: 100,
          fitPageScale: 1,
          stepIn: () => undefined,
          stepOut: () => undefined,
          fitPage: () => undefined,
          fitWidth: () => undefined,
          setZoom: () => undefined,
        }}
        viewMode="continuous"
        onViewMode={() => undefined}
        wheelMode="scroll"
        onWheelMode={() => undefined}
        quietReading={false}
        onQuietReading={() => undefined}
        crop={{
          mode: state.mode,
          margins: state.margins,
          measuring: state.measuring === true,
          measureFailed: state.measureFailed === true,
          onMode: (mode) => {
            calls.modes.push(mode);
            setState((current) => ({ ...current, mode }));
          },
          onEdge: (edge, percent) => {
            calls.edges.push([edge, percent]);
            setState((current) => ({
              ...current,
              mode: 'manual',
              margins: { ...current.margins, [edge]: percent / 100 },
            }));
          },
        }}
      />
    );
  }

  const newCalls = () => ({
    modes: [] as CropMode[],
    edges: [] as Array<[keyof PageCrop, number]>,
  });

  it('crop verilmezse (EPUB, çizgiroman, metin) bölüm hiç çizilmez', () => {
    render(<LookHost anchor={makeAnchor()} />);
    expect(viewPopover().querySelector('[data-bs-crop-section]')).toBeNull();
    expect(
      within(viewPopover()).queryByRole('radiogroup', { name: t('rd.crop.title') }),
    ).toBeNull();
  });

  it('üç seçenek radyo olarak durur; seçili kip işaretlenir ve seçim kipi bildirir', () => {
    const calls = newCalls();
    render(<CropHost initial={{ mode: 'off', margins: NO_CROP }} calls={calls} />);
    const group = within(viewPopover()).getByRole('radiogroup', { name: t('rd.crop.title') });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((radio) => radio.textContent)).toEqual([
      t('rd.crop.off'),
      t('rd.crop.auto'),
      t('rd.crop.manual'),
    ]);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    fireEvent.click(radios[1]!);
    expect(calls.modes).toEqual(['auto']);
    expect(
      within(viewPopover())
        .getAllByRole('radio', { name: t('rd.crop.auto') })[0]
        ?.getAttribute('aria-checked'),
    ).toBe('true');
    // In Off/Auto there are no margin sliders; the hint explains the mode.
    expect(viewPopover().querySelector('[data-bs-crop-edges]')).toBeNull();
    expect(viewPopover().querySelector('[data-bs-crop-hint]')?.textContent).toBe(
      t('rd.crop.hint.auto'),
    );
  });

  it('elle kipte dört kenar kaydırıcısı çıkar ve her biri kendi kenarını ayarlar', () => {
    const calls = newCalls();
    render(
      <CropHost
        initial={{ mode: 'manual', margins: { l: 0.1, t: 0.05, r: 0.2, b: 0.15 } }}
        calls={calls}
      />,
    );
    const box = within(viewPopover());
    const group = box.getByRole('group', { name: t('rd.crop.edges') });
    const sliders = within(group).getAllByRole('slider');
    expect(sliders.map((slider) => slider.getAttribute('data-bs-crop-edge'))).toEqual([
      't',
      'b',
      'l',
      'r',
    ]);
    expect(sliders.map((slider) => (slider as HTMLInputElement).value)).toEqual([
      '5',
      '15',
      '10',
      '20',
    ]);
    expect(sliders.map((slider) => slider.getAttribute('aria-label'))).toEqual([
      t('rd.crop.edge.top'),
      t('rd.crop.edge.bottom'),
      t('rd.crop.edge.left'),
      t('rd.crop.edge.right'),
    ]);
    fireEvent.change(sliders[2]!, { target: { value: '12' } });
    expect(calls.edges).toEqual([['l', 12]]);
    // By keyboard: an arrow key is one step (1%).
    fireEvent.keyDown(sliders[3]!, { key: 'ArrowRight' });
    expect(calls.edges.at(-1)).toEqual(['r', 21]);
    // Bound: at most 40% per margin.
    expect(sliders.every((slider) => slider.getAttribute('max') === '40')).toBe(true);
  });

  it('otomatik ölçüm sürerken ve içerik bulunamayınca ipucu durumu söyler (aria-live)', () => {
    const calls = newCalls();
    const measuring = render(
      <CropHost initial={{ mode: 'auto', margins: NO_CROP, measuring: true }} calls={calls} />,
    );
    const hint = viewPopover().querySelector('[data-bs-crop-hint]');
    expect(hint?.textContent).toBe(t('rd.crop.measuring'));
    expect(hint?.getAttribute('role')).toBe('status');
    measuring.unmount();
    cleanup();
    render(
      <CropHost initial={{ mode: 'auto', margins: NO_CROP, measureFailed: true }} calls={calls} />,
    );
    expect(viewPopover().querySelector('[data-bs-crop-hint]')?.textContent).toBe(t('rd.crop.none'));
  });
});
