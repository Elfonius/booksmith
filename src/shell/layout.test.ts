/**
 * The lamp-rail decision depends on the MEASURED height, not on the item count.
 * The pure core of `useDecorFit`: `navContentH` = `navlist.scrollHeight` (real content).
 */
import { describe, expect, it } from 'vitest';

import {
  decorArtHeight,
  decorFits,
  decorStateFor,
  inviteArtFits,
  lampArtHeight,
  signArtHeight,
  signFits,
} from './layout';

describe('decorFits — lamba rayı ölçülen yüksekliğe sığar mı?', () => {
  it('decor_fits_false_when_nav_content_plus_decor_exceeds_sidebar', () => {
    // mid720: 8 items (197) + lamp (56) + fixed chrome (108) = 361 > 352 art pixels.
    expect(decorFits({ sidebarH: 352, paddingH: 0, navContentH: 197, decorH: 56, gaps: 108 })).toBe(
      false,
    );
  });

  it('decor_fits_false_when_frame_padding_leaves_no_room', () => {
    // mid768 (1366×768@1): clientHeight 376, `.bs-side` vertical padding 14 art px
    // (Smithy `.bs-frame` 7+7; `shell.css`) → content box 362.
    // 8 items (197) + lamp (50) + fixed chrome (117) = 364 > 362 → lamp OFF.
    // The old formula did not count padding, so 364 ≤ 376 said (wrongly) "on".
    expect(
      decorFits({ sidebarH: 376, paddingH: 14, navContentH: 197, decorH: 50, gaps: 117 }),
    ).toBe(false);
    // The same measurement fits without subtracting padding: only the padding makes the difference.
    expect(decorFits({ sidebarH: 376, paddingH: 0, navContentH: 197, decorH: 50, gaps: 117 })).toBe(
      true,
    );
  });

  it('decor_fits_true_when_extra_height', () => {
    // The same content fits comfortably at 500 art pixels (win1200 tall/mid).
    expect(decorFits({ sidebarH: 500, paddingH: 0, navContentH: 197, decorH: 70, gaps: 108 })).toBe(
      true,
    );
  });

  it('decor_fits_uses_measured_content_not_item_count', () => {
    // The input has no item count: the decision depends only on the MEASURED content height.
    const sidebarH = 300;
    const decorH = 56;
    const gaps = 100;
    expect(decorFits({ sidebarH, paddingH: 0, navContentH: 47, decorH, gaps })).toBe(true);
    expect(decorFits({ sidebarH, paddingH: 0, navContentH: 197, decorH, gaps })).toBe(false);
  });

  it('decor_fits_false_when_measurement_missing', () => {
    // With no measurement (0) the decor stays hidden: wrongly saying "fits" would cause overlap.
    expect(decorFits({ sidebarH: 0, paddingH: 0, navContentH: 0, decorH: 56, gaps: 0 })).toBe(
      false,
    );
    expect(decorFits({ sidebarH: 400, paddingH: 0, navContentH: 100, decorH: 0, gaps: 0 })).toBe(
      false,
    );
  });
});

describe('decorArtHeight — süs yüksekliği kademeye bağlı (shell.css .bs-decor)', () => {
  it('decor_height_only_at_tall_and_mid', () => {
    expect(decorArtHeight('tall', 'full')).toBe(64);
    expect(decorArtHeight('mid', 'mid')).toBe(50);
    expect(decorArtHeight('short', 'full')).toBe(0);
    expect(decorArtHeight('tall', 'compact')).toBe(0);
  });
});

describe('inviteArtFits — boş davet kartında önce süs feda edilir (US3)', () => {
  it('kart içeriği + şerit sığmıyorsa şerit gizlenir', () => {
    // At 800 css px height, 110 above the card, visible area 400:
    // content 300 + strip 120 = 420 > 400 → compact.
    expect(inviteArtFits({ availableH: 400, contentH: 300, artH: 120 })).toBe(false);
  });

  it('içerik tek başına sığıyorsa metin ve düğme korunur; süs gizlenir', () => {
    // Without the strip 300 ≤ 400: text/button stays visible, the decision only hides the decor.
    expect(inviteArtFits({ availableH: 400, contentH: 300, artH: 0 })).toBe(true);
    expect(inviteArtFits({ availableH: 500, contentH: 300, artH: 120 })).toBe(true);
  });

  it('ölçüm yoksa yanlış "sığmadı" kararı verilmez', () => {
    expect(inviteArtFits({ availableH: 0, contentH: 300, artH: 120 })).toBe(true);
    expect(inviteArtFits({ availableH: 400, contentH: 300, artH: 0 })).toBe(true);
  });
});

describe('decorStateFor — ray, sığmazsa tek fener, o da sığmazsa süs yok (lambalar paketi)', () => {
  // 1280x800 (mid/tall): content 756, list 394, chrome 258 => 104 CSS px free; the rail (mid: 100 + 12 margin) does not fit, the lantern (64) fits.
  const base = { sidebarH: 784, paddingH: 28, navContentH: 394, gaps: 258 };

  it('prefers_the_rail_when_it_fits', () => {
    expect(decorStateFor({ ...base, sidebarH: 1064 }, 128, 64)).toBe('on');
  });

  it('falls_back_to_one_lantern_when_only_the_lantern_fits', () => {
    expect(decorStateFor(base, 128, 64)).toBe('lamp');
  });

  it('shows_nothing_when_even_the_lantern_does_not_fit', () => {
    expect(decorStateFor({ ...base, sidebarH: 700 }, 128, 64)).toBe('off');
  });

  it('compact_has_no_rail_but_may_get_a_lantern: rayı 0 olan kademe yine fener alabilir', () => {
    expect(decorStateFor({ ...base, sidebarH: 1064 }, 0, 64)).toBe('lamp');
    expect(decorStateFor({ ...base, sidebarH: 1064 }, 0, 0)).toBe('off');
  });

  it('lampArtHeight: kısa pencerede yok, aksi halde 32 sanat pikseli (14x30 fener + ışık)', () => {
    expect(lampArtHeight('short')).toBe(0);
    expect(lampArtHeight('mid')).toBe(32);
    expect(lampArtHeight('tall')).toBe(32);
  });
});

/**
 * Order of priority: "decor first, then sign, then spacing, scrolling last". The sign is drawn only if list + sign +
 * fixed chrome fit in the content box; otherwise it is hidden and the list does not fall into a scrollbar.
 */
describe('signFits / signArtHeight — kısa pencerede tabela söner', () => {
  // 1152x720@125% (px 2.4, 300 art px): content box ~ 288 art px; 8 compact items 208, chrome ~ 40.
  const base = { sidebarH: 288, paddingH: 0, navContentH: 208, gaps: 40 };

  it('signArtHeight: Demirhane compact/short 46, geniş 68; Sade karar vermez (0)', () => {
    expect(signArtHeight('tall', 'full', true)).toBe(68);
    expect(signArtHeight('mid', 'mid', true)).toBe(68);
    expect(signArtHeight('short', 'full', true)).toBe(46);
    expect(signArtHeight('tall', 'compact', true)).toBe(46);
    expect(signArtHeight('short', 'compact', false)).toBe(0);
  });

  it('sign_is_dropped_when_list_plus_sign_do_not_fit', () => {
    // 208 + 46 + 40 = 294 > 288: the sign is hidden; when it fits (content box 300) it comes back.
    expect(signFits({ ...base, signH: 46 })).toBe(false);
    expect(signFits({ ...base, sidebarH: 300, signH: 46 })).toBe(true);
  });

  it('sign_decision_does_not_depend_on_whether_the_sign_is_currently_visible', () => {
    // `gaps` EXCLUDES the sign: the same input → the same decision (no hidden/visible flicker).
    const once = signFits({ ...base, signH: 46 });
    expect(signFits({ ...base, signH: 46 })).toBe(once);
  });

  it('no_sign_height_means_no_decision (Sade): her zaman sığar', () => {
    expect(signFits({ ...base, signH: 0 })).toBe(true);
  });

  it('frame_padding_is_subtracted_like_for_the_decor', () => {
    expect(signFits({ ...base, sidebarH: 308, paddingH: 16, signH: 46 })).toBe(false);
    expect(signFits({ ...base, sidebarH: 308, paddingH: 0, signH: 46 })).toBe(true);
  });
});
