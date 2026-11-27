// Step 60: the empty-library art is visible and not squashed.
// The claims are collected in the pure function `assert60(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/60-empty.html` + `u-controls.test.mjs`.
// Expected red signatures on the old exe: `60.art-visible-quarter` (when the diorama scene is placed in
// a 768-art-px column only ~24% is visible) and `60.invite-squash` (the invite card's forge strip is
// squashed to ~360x28 instead of 150x60).
//
// MEASUREMENT (parts 1-3 of the `art-visible` matrix rule):
//   1) The RENDERED image rectangle of the diorama scene is computed from `background-size`/
//      `background-position`; it is clipped by the element's OWN box (like the matrix `deriveArtItem`),
//      the overflow-hiding ancestors and the viewport; the visible ratio must be >= 0.80. (The box
//      itself is a clipper: even if `cover` renders larger, only the part inside the box is visible.)
//   2) Screenshot evidence: the visible region is captured with CDP `Page.captureScreenshot`, decoded
//      from the PNG bytes, and the "painted" pixel ratio must be >= 0.05 (empty ground ~ 0) -- box
//      visibility is not enough.
//      (DELIBERATE DEVIATION: instead of a pixel comparison against the source image and a focal point,
//      there is only the "painted" evidence; the full matrix rule runs in the matrix gate.)
//   3) Invite card forge strip: the measured aspect ratio is within +-10% of the reported
//      `data-art-size` (or the expected 150x60) ratio; the strip must be visible and measurable in ALL
//      FOUR geometries.
// Geometry: fhd100, fhd125, mid720, win1200 are EMULATED with CDP `Emulation.setDeviceMetricsOverride`
// (NOT window resizing or Windows scaling); after each case the previous state is restored. A geometry
// that cannot be measured (CDP/restore failure) yields `error:geometry` -- no subset PASS.
// The diorama is drawn ONLY in the full layout: fhd100 MUST be measured; in the others its absence is
// legitimate.
import {
  aspectRatio,
  backgroundImageRect,
  decodePng,
  intersectRect,
  paintedFractionOf,
  signature,
  visibleArtFraction,
} from './_u-helpers.mjs';
import { capturePng, sleep, withViewport } from './_u-page.mjs';
import { INVITE_ART, LIB_DIORAMA, LIB_SCENE } from './_u-selectors.mjs';
import { waitIpcIdle } from '../helpers.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'empty library art: diorama visible fraction >= 80% (screenshot-proven) and invite forge strip keeps its aspect';

/** The four geometries (CDP emulation; win1200 is the app's initial window size). */
const GEOMETRIES = [
  { id: 'fhd100', width: 1920, height: 1080, dsf: 1 },
  { id: 'fhd125', width: 1536, height: 864, dsf: 1.25 },
  { id: 'mid720', width: 1280, height: 720, dsf: 1 },
  { id: 'win1200', width: 1200, height: 800, dsf: 1.25 },
];
const VISIBLE_MIN = 0.8;
const PAINTED_MIN = 0.05;
const INVITE_EXPECTED = { w: 150, h: 60 };
const LANTERN_EXPECTED = { w: 14, h: 30 };
const ASPECT_TOLERANCE = 0.1;

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP60_SELECTORS = Object.freeze({
  diorama: LIB_DIORAMA,
  scene: LIB_SCENE,
  inviteArt: INVITE_ART,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/** View state of the root (theme + layout tier + art pixel). */
async function rootState(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const px = Number.parseFloat(getComputedStyle(root).getPropertyValue('--bs-px')) || 2;
    return {
      theme: root.dataset.theme ?? null,
      style: root.dataset.style ?? null,
      layout: root.dataset.layout ?? null,
      px,
      view: new URLSearchParams(window.location.search).get('view') ?? 'library',
    };
  });
}

/** Has the library loaded? (the product helper if present; otherwise invite/card presence). */
async function waitLibrary(page, h, timeoutMs = 8000) {
  if (h && typeof h.waitLibraryReady === 'function') {
    const ok = await h.waitLibraryReady(page, timeoutMs).then(
      () => true,
      () => false,
    );
    if (ok) return true;
  }
  const end = Date.now() + timeoutMs;
  for (;;) {
    const state = await page
      .evaluate(() => ({
        view: new URLSearchParams(window.location.search).get('view') ?? 'library',
        skeleton: document.querySelectorAll('.bs-bk-skel').length,
        cards: document.querySelectorAll('.bs-bk:not(.bs-bk-skel)').length,
        invite: document.querySelectorAll('.bs-lib-invite').length,
      }))
      .catch(() => null);
    if (
      state !== null &&
      state.view === 'library' &&
      state.skeleton === 0 &&
      (state.cards > 0 || state.invite > 0)
    ) {
      return true;
    }
    if (Date.now() >= end) return false;
    await sleep(page, 100);
  }
}

/**
 * Guarantees the Smithy view: the diorama is drawn only in Smithy. If it is already Smithy it does NOT
 * touch anything (fixture mutations are preserved); otherwise it reloads once with the app's own
 * `?theme=smithy-night` address (URL contract, not a product hook).
 */
async function ensureSmithy(page, h) {
  const first = await rootState(page);
  if (first.style === 'smithy') return { ok: true, switched: false, state: first };
  const url = new URL(page.url());
  url.searchParams.set('view', 'library');
  url.searchParams.set('theme', 'smithy-night');
  // If an in-flight IPC call is cut off by navigation, Tauri's warning falls into the next step's window.
  await waitIpcIdle(page, { allowMissing: true });
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  await waitLibrary(page, h, 10_000);
  const second = await rootState(page);
  return { ok: second.style === 'smithy', switched: true, before: first, state: second };
}

/**
 * Empty-library scene + invite card state. `scene.clips`: CSS boxes of the overflow-hiding ancestors
 * (and `overflow:auto|scroll` boxes); the visible ratio is clipped by them and by the viewport.
 */
async function collectEmptyState(page) {
  return page.evaluate(
    ({ dioramaSelectors, sceneSelectors, inviteSelectors }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const firstExisting = (selectors) => {
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el !== null) return el;
        }
        return null;
      };
      const rectOf = (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      const parseSize = (value) => {
        const match = /^\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*$/i.exec(String(value ?? ''));
        if (match === null) return null;
        const w = Number(match[1]);
        const h = Number(match[2]);
        return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
      };
      const root = document.documentElement;
      const px = Number.parseFloat(getComputedStyle(root).getPropertyValue('--bs-px')) || 2;
      const diorama = firstExisting(dioramaSelectors);
      const scene = firstExisting(sceneSelectors);
      const invite = firstExisting(inviteSelectors);
      let sceneInfo = null;
      if (scene !== null && visible(scene)) {
        const style = getComputedStyle(scene);
        const clips = [];
        for (let node = scene.parentElement; node !== null; node = node.parentElement) {
          const s = getComputedStyle(node);
          const clipsX = ['hidden', 'clip', 'auto', 'scroll'].includes(s.overflowX);
          const clipsY = ['hidden', 'clip', 'auto', 'scroll'].includes(s.overflowY);
          if (!clipsX && !clipsY) continue;
          const box = rectOf(node);
          if (box.width > 0 && box.height > 0) clips.push(box);
        }
        let natural = null;
        if (scene.tagName === 'IMG' && scene.naturalWidth > 0) {
          natural = { width: scene.naturalWidth, height: scene.naturalHeight };
        } else {
          const declared = parseSize(scene.getAttribute('data-art-size'));
          if (declared !== null) natural = { width: declared.w * px, height: declared.h * px };
        }
        sceneInfo = {
          box: rectOf(scene),
          bgSize: style.backgroundSize,
          bgPosition: style.backgroundPosition,
          bgImage: style.backgroundImage,
          natural,
          clips,
          dataScene: scene.getAttribute('data-scene'),
        };
      }
      const dioramaPresent = diorama !== null && visible(diorama);
      const inviteInfo =
        invite === null || !visible(invite)
          ? { found: invite !== null, visible: false }
          : {
              found: true,
              visible: true,
              box: rectOf(invite),
              art: invite.getAttribute('data-art'),
              declared:
                parseSize(invite.getAttribute('data-art-size')) ??
                parseSize(invite.getAttribute('data-bs-art-size')),
            };
      return {
        px,
        layout: root.dataset.layout ?? null,
        cards: document.querySelectorAll('.bs-bk:not(.bs-bk-skel)').length,
        inviteCard: document.querySelectorAll('.bs-lib-invite').length,
        inviteFit: document.querySelector('.bs-lib-invite')?.getAttribute('data-fit') ?? null,
        diorama: dioramaPresent
          ? { present: true, box: rectOf(diorama), hiddenAttr: diorama.hasAttribute('hidden') }
          : { present: false },
        scene: sceneInfo,
        invite: inviteInfo,
        scroll: { x: window.scrollX, y: window.scrollY },
        viewport: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
      };
    },
    {
      dioramaSelectors: LIB_DIORAMA,
      sceneSelectors: LIB_SCENE,
      inviteSelectors: INVITE_ART,
    },
  );
}

/** Diorama art: rendered rectangle -> clipped ratio -> paintedness in the screenshot. */
async function measureDiorama(page, state) {
  if (state.diorama.present !== true) {
    return { present: false, reason: 'absent-by-layout', layout: state.layout };
  }
  if (state.scene === null) {
    return { present: true, ok: false, reason: 'scene-not-visible', layout: state.layout };
  }
  let imageRect;
  try {
    imageRect = backgroundImageRect(
      state.scene.box,
      state.scene.bgSize,
      state.scene.bgPosition,
      state.scene.natural,
    );
  } catch (error) {
    return {
      present: true,
      ok: false,
      reason: `background-unmeasurable: ${error instanceof Error ? error.message : String(error)}`,
      scene: state.scene,
    };
  }
  // Like the matrix `deriveArtItem`, the element's OWN box is also a clipper (even if cover renders larger,
  // only the part inside the box is visible); otherwise cropped art would count as "100% visible".
  const clips = [state.scene.box, ...state.scene.clips, state.viewport];
  const fraction = visibleArtFraction(imageRect, clips);
  let visibleRect = imageRect;
  for (const clip of clips) {
    visibleRect = intersectRect(visibleRect, clip);
    if (visibleRect === null) break;
  }
  let painted = null;
  let pixelError = null;
  if (visibleRect !== null && visibleRect.w >= 4 && visibleRect.h >= 4) {
    try {
      const bytes = await capturePng(page, {
        x: visibleRect.x + state.scroll.x,
        y: visibleRect.y + state.scroll.y,
        width: visibleRect.w,
        height: visibleRect.h,
      });
      const image = decodePng(bytes);
      painted = paintedFractionOf(image);
    } catch (error) {
      pixelError = error instanceof Error ? error.message : String(error);
    }
  }
  const ok =
    fraction >= VISIBLE_MIN &&
    painted !== null &&
    painted.painted >= PAINTED_MIN &&
    painted.total > 0;
  return {
    present: true,
    ok,
    layout: state.layout,
    sceneBox: state.scene.box,
    bgSize: state.scene.bgSize,
    bgPosition: state.scene.bgPosition,
    imageRect,
    fraction: Math.round(fraction * 1000) / 1000,
    visibleRect,
    painted: painted === null ? null : Math.round(painted.painted * 1000) / 1000,
    pixelTotal: painted === null ? null : painted.total,
    pixelError,
    thresholds: { visible: VISIBLE_MIN, painted: PAINTED_MIN },
  };
}

/** Invite card forge strip: measured aspect / reported aspect, +-10%. */
function measureInvite(state) {
  const invite = state.invite;
  if (invite === null || invite === undefined || invite.found !== true) {
    return { found: false, visible: false, reason: 'invite-art-missing' };
  }
  if (invite.visible !== true) {
    // The strip is gone and the only decoration is the cat; on a short window `data-fit=compact` hides the
    // cat on purpose.
    if (state.inviteFit === 'compact') {
      return { found: true, visible: false, compact: true, ok: true, reason: 'compact-fit' };
    }
    return { found: true, visible: false, reason: 'hidden-by-layout' };
  }
  const declared =
    invite.declared ?? (invite.art === 'lantern' ? LANTERN_EXPECTED : INVITE_EXPECTED);
  let measured;
  let expected;
  try {
    measured = aspectRatio(invite.box.width, invite.box.height);
    expected = aspectRatio(declared.w, declared.h);
  } catch (error) {
    return {
      found: true,
      visible: true,
      ok: false,
      reason: `aspect-unmeasurable: ${error instanceof Error ? error.message : String(error)}`,
      box: invite.box,
      declared,
    };
  }
  const relative = Math.abs(measured / expected - 1);
  const ok = relative <= ASPECT_TOLERANCE;
  return {
    found: true,
    visible: true,
    ok,
    box: invite.box,
    declared,
    measured: Math.round(measured * 100) / 100,
    expected: Math.round(expected * 100) / 100,
    relative: Math.round(relative * 1000) / 1000,
    threshold: ASPECT_TOLERANCE,
  };
}

/** Step result from the claims; the first signature that breaks. */
function finish(claims, cases) {
  const failed = claims.find((claim) => claim.ok !== true);
  return {
    ok: failed === undefined,
    signature: failed === undefined ? null : failed.signature,
    examined: {
      claims: claims.length,
      failing: failed === undefined ? null : failed.signature,
      cases,
    },
    claims,
  };
}

/**
 * All step 60 claims: art + strip are measured in every geometry; the claims are collected.
 * @param {import('playwright-core').Page} page
 * @param {{ waitLibraryReady?: Function, shot?: Function } | undefined} h
 */
export async function assert60(page, h) {
  const claims = [];
  const cases = [];
  try {
    // Setup errors must not be confused with the target red signature: the negative control must not pass
    // for the wrong reason.
    const theme = await ensureSmithy(page, h);
    if (theme.ok !== true) {
      return {
        ok: false,
        signature: signature('60', 'precondition'),
        examined: { reason: 'smithy-theme-not-established', theme },
        claims: [fail(signature('60', 'precondition'), { theme })],
      };
    }
    await waitLibrary(page, h, 10_000);
    const base = await rootState(page);
    if (base.view !== 'library') {
      return {
        ok: false,
        signature: signature('60', 'precondition'),
        examined: { reason: 'not-on-library', base },
        claims: [fail(signature('60', 'precondition'), { base })],
      };
    }
    const emptyState = await collectEmptyState(page);
    if (emptyState.cards > 0) {
      return {
        ok: false,
        signature: signature('60', 'precondition'),
        examined: { reason: 'library-not-empty', cards: emptyState.cards },
        claims: [fail(signature('60', 'precondition'), { cards: emptyState.cards })],
      };
    }
    if (emptyState.diorama.present !== true && emptyState.inviteCard === 0) {
      return {
        ok: false,
        signature: signature('60', 'precondition'),
        examined: { reason: 'no-empty-art', state: emptyState },
        claims: [fail(signature('60', 'precondition'), { state: emptyState })],
      };
    }

    for (const geometry of GEOMETRIES) {
      const run = await withViewport(page, geometry, async () => {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done(null))),
            ),
        );
        await sleep(page, 120);
        const state = await collectEmptyState(page);
        const diorama = await measureDiorama(page, state);
        const invite = measureInvite(state);
        let shot = null;
        if (h && typeof h.shot === 'function') {
          shot = await h.shot(page, `60-empty-${geometry.id}`);
        }
        return {
          layout: state.layout,
          px: state.px,
          viewport: { width: geometry.width, height: geometry.height, dsf: geometry.dsf },
          diorama,
          invite,
          shot,
        };
      });
      // A failed geometry is not dropped silently; it is recorded with the `setup` tag and the subset does not PASS.
      cases.push(
        run.ok === true
          ? typeof run.restoreError === 'string'
            ? {
                geometry: geometry.id,
                emulated: run.emulated === true,
                phase: run.phase ?? 'measure',
                setup: true,
                error: `restore failed: ${run.restoreError}`,
              }
            : { geometry: geometry.id, emulated: true, ...run.result }
          : {
              geometry: geometry.id,
              emulated: run.emulated === true,
              phase: run.phase ?? 'emulate',
              setup: true,
              error: run.error ?? 'viewport-emulation-failed',
            },
      );
    }

    const setupFailures = cases.filter((entry) => entry.setup === true || entry.emulated !== true);
    if (setupFailures.length > 0) {
      // A geometry that cannot be measured is a setup signature; NOT `art-visible-quarter`/`invite-squash`.
      const claim = fail('error:geometry', {
        reason: 'geometry-not-measured',
        failures: setupFailures.map((entry) => ({
          geometry: entry.geometry,
          phase: entry.phase ?? null,
          emulated: entry.emulated === true,
          error: entry.error ?? null,
        })),
        geometries: cases.length,
        expected: GEOMETRIES.length,
        cases,
      });
      claims.push(claim);
      return finish(claims, cases);
    }

    // Product rule: the diorama is drawn ONLY in the full layout; fhd100 (1920/2 = 960 art px) MUST be
    // measured. In the other geometries its absence is legitimate; if present they must pass too.
    const requiredDiorama = ['fhd100'];
    const dioramaCases = cases.filter((entry) => entry.diorama?.present === true);
    const dioramaBad = dioramaCases.filter((entry) => entry.diorama.ok !== true);
    const requiredDioramaCases = cases.filter(
      (entry) => requiredDiorama.includes(entry.geometry) && entry.diorama?.present === true,
    );
    const artOk = requiredDioramaCases.length === requiredDiorama.length && dioramaBad.length === 0;
    claims.push({
      ok: artOk,
      signature: artOk ? '60.art-visible' : signature('60', 'art-visible-quarter'),
      examined: {
        geometries: cases.length,
        expected: GEOMETRIES.length,
        required: requiredDiorama,
        measured: dioramaCases.length,
        missingRequired: requiredDiorama.filter(
          (id) => !cases.some((entry) => entry.geometry === id && entry.diorama?.present === true),
        ),
        failures: dioramaBad.map((entry) => entry.geometry),
        cases: cases.map((entry) => ({ geometry: entry.geometry, diorama: entry.diorama })),
      },
    });
    // Invite strip: it must be measured in ALL four geometries; a hidden/missing strip FAILs.
    const requiredInvite = GEOMETRIES.map((geometry) => geometry.id);
    const shownOrCompact = (entry) =>
      entry.invite?.visible === true || entry.invite?.compact === true;
    const inviteCases = cases.filter(shownOrCompact);
    const inviteBad = inviteCases.filter((entry) => entry.invite.ok !== true);
    const missingInvite = requiredInvite.filter(
      (id) => !cases.some((entry) => entry.geometry === id && shownOrCompact(entry)),
    );
    const inviteOk =
      missingInvite.length === 0 &&
      requiredInvite.every((id) =>
        cases.some(
          (entry) => entry.geometry === id && shownOrCompact(entry) && entry.invite.ok === true,
        ),
      ) &&
      inviteBad.length === 0;
    claims.push({
      ok: inviteOk,
      signature: inviteOk ? '60.invite-aspect' : signature('60', 'invite-squash'),
      examined: {
        geometries: cases.length,
        expected: GEOMETRIES.length,
        required: requiredInvite,
        measured: inviteCases.length,
        missingRequired: missingInvite,
        failures: inviteBad.map((entry) => entry.geometry),
        cases: cases.map((entry) => ({ geometry: entry.geometry, invite: entry.invite })),
      },
    });
    return finish(claims, cases);
  } catch (error) {
    const claim = errorClaim(error);
    claims.push(claim);
    return {
      ok: false,
      signature: claim.signature,
      examined: { error: claim.examined.error, cases },
      claims,
    };
  }
}

export default defineStep({
  id: '60',
  name: NAME,
  requires: { data: 'empty', screen: 'library' },
  leaves: { screen: 'library' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  fixture: 'fixtures/u/60-empty.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert60(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shots = (result.examined?.cases ?? [])
      .map((entry) => entry.shot)
      .filter((shot) => typeof shot === 'string');
    const shot =
      shots.length > 0
        ? shots[shots.length - 1]
        : h && typeof h.shot === 'function'
          ? await h.shot(page, '60-empty-art')
          : null;
    return stepResult('60', NAME, result.ok, {
      signature: result.signature,
      examined: result.examined,
      claims: result.claims.map((claim) => ({
        signature: claim.signature,
        ok: claim.ok,
        examined: claim.examined,
      })),
      screenshot: shot === null ? null : h.mask(shot),
      screenshots: shots.map((value) => h.mask(value)),
    });
  },
});
