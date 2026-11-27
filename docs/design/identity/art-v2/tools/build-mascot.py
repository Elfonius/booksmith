"""Cirak (Apprentice) maskot sprite sayfasini temiz pixel-art varliklarina indirger (ADR-052).

Kullanim (Python, `python -I`; Pillow + numpy gerekir):
  python -I build-mascot.py --sheet HAM_SAYFA.png [--out DIR] [--preview DIR] [--scale 8.0] [--canvas 64]

Ham Codex sayfasi (1536x1024, duz magenta #FF00FF zemin, 3x2 izgara) repoya GIRMEZ; yol argumandir.
Sira (soldan saga, yukaridan asagi): idle, thinking, speaking, reading, sleeping, waving.
Cikti: `../mascot/mascot-<poz>.png` (tek tema: gunduz/gece ayni dosya; bkz. ADR-052) + `../mascot/palette.json`.
Betik deterministiktir (ayni ham dosya + ayni secenek -> ayni baytlar).

Yontem (codex-icons.py / covers.py ile ayni aile: en yakin komsu + MEDIANCUT, dither yok):
  1. Sayfa 3x2 hucreye kesilir; magenta zemin kanal farkiyla ayrilir (cikinti: pembe/mor kenar artigi
     arkaplan sayilir, kapsama < %50 olan hucre saydam).
  2. Codex "pixel" gorselleri gercek bir izgaraya oturmaz (yeniden ornekleme); sabit `--scale` (kaynak
     piksel / sanat pikseli) ile her hucrede izgara FAZI aranir (blok ici renk varyansi en kucuk) ve
     her blok yalniz ON PLAN pikselleri uzerinden MEDYAN renkle indirgenir (ortalama degil: camur yok).
  3. Alfa ikili (0/255). Yari saydam piksel yok.
  4. Tum pozlardaki opak pikseller tek paletle <= 32 renge (MEDIANCUT, dither yok) indirgenir; koyu
     renkler tek anahat rengine (#290c04) esitlenir. Koyu anahat gece temasinda da okunur (cok koyu
     degil, govde parlak); gece icin ayri set uretilmez.
  5. Ana siluet 1 px anahatla sarilir; kucuk ayrik parcalar (z, kivilcim) 1 px anahat halkasi alir;
     "z" koyu anahat renginde ve 3x3 pikselde okunmadigi icin ayni konuma 5x5 altin "Z" cizilir.
  6. Tum kareler ayni tuvalde (`--canvas` x `--canvas`), tabana hizali, yatayda ortali; boylece CSS tek
     tam kat olcekle ayni tabani verir.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
POSES = ["idle", "thinking", "speaking", "reading", "sleeping", "waving"]
COLS, ROWS = 3, 2
OUTLINE = (0x29, 0x0C, 0x04)  # #290c04 day outline (tokens)
ZGOLD = (0xF2, 0xB5, 0x2F)  # fill of "z"
MAX_COLORS = 32
Z_GLYPH = ["#####", "...#.", "..#..", ".#...", "#####"]


def magenta_masks(a: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(zemin, guvenli on plan). Zemin = magenta + kenar artigi; on plan oylamasi daha siki."""
    r, g, b = a[..., 0].astype(int), a[..., 1].astype(int), a[..., 2].astype(int)
    bg = ((b - g) > 55) & ((r - g) > 55)
    fringe = ((b - g) > 25) & ((r - g) > 25)
    return bg, ~fringe


def best_phase(strict_fg: np.ndarray, scale: float) -> tuple[float, float]:
    """Blok ici kenar enerjisi en az olan (x, y) fazi: blok sinirlari piksel degisim cizgilerine oturur."""
    h, w = strict_fg.shape
    best = (1e18, 0.0, 0.0)
    steps = max(4, int(round(scale)))
    for px in range(steps):
        for py in range(steps):
            ox, oy = px * scale / steps, py * scale / steps
            xs = np.arange(ox, w, scale)
            ys = np.arange(oy, h, scale)
            xi = np.clip(np.round(xs).astype(int), 0, w - 1)
            yi = np.clip(np.round(ys).astype(int), 0, h - 1)
            # along outline lines the foreground change must be large -> outside the outline (inside a block) the change must be small
            ex = np.abs(np.diff(strict_fg.astype(np.int8), axis=1))
            ey = np.abs(np.diff(strict_fg.astype(np.int8), axis=0))
            onx = np.zeros(w - 1, bool)
            onx[np.clip(xi - 1, 0, w - 2)] = True
            ony = np.zeros(h - 1, bool)
            ony[np.clip(yi - 1, 0, h - 2)] = True
            score = ex[:, ~onx].sum() + ey[~ony, :].sum()
            if score < best[0]:
                best = (score, ox, oy)
    return best[1], best[2]


def reduce_cell(cell: Image.Image, scale: float) -> tuple[np.ndarray, np.ndarray]:
    """Hucreyi (H, W, 3) RGB + (H, W) bool alfa izgarasina indirger (tight bbox'a kirpilmamis)."""
    a = np.array(cell.convert("RGB"))
    bg, safe = magenta_masks(a)
    fg = ~bg
    ox, oy = best_phase(fg, scale)
    h, w = fg.shape
    xe = np.arange(ox, w + scale, scale)
    ye = np.arange(oy, h + scale, scale)
    nx, ny = len(xe) - 1, len(ye) - 1
    rgb = np.zeros((ny, nx, 3), np.uint8)
    alpha = np.zeros((ny, nx), bool)
    for j in range(ny):
        y0, y1 = max(0, int(round(ye[j]))), min(h, int(round(ye[j + 1])))
        if y1 <= y0:
            continue
        for i in range(nx):
            x0, x1 = max(0, int(round(xe[i]))), min(w, int(round(xe[i + 1])))
            if x1 <= x0:
                continue
            blk_fg = fg[y0:y1, x0:x1]
            if blk_fg.mean() < 0.5:
                continue
            vote = blk_fg & safe[y0:y1, x0:x1]
            px = a[y0:y1, x0:x1][vote if vote.any() else blk_fg]
            rgb[j, i] = np.median(px, axis=0).astype(np.uint8)
            alpha[j, i] = True
    return rgb, alpha


def components(mask: np.ndarray) -> list[np.ndarray]:
    """8-komsulukla bagli bilesenler (bool maske listesi)."""
    h, w = mask.shape
    seen = np.zeros_like(mask)
    out = []
    for y in range(h):
        for x in range(w):
            if mask[y, x] and not seen[y, x]:
                stack = [(y, x)]
                seen[y, x] = True
                comp = np.zeros_like(mask)
                while stack:
                    cy, cx = stack.pop()
                    comp[cy, cx] = True
                    for dy in (-1, 0, 1):
                        for dx in (-1, 0, 1):
                            ny_, nx_ = cy + dy, cx + dx
                            if 0 <= ny_ < h and 0 <= nx_ < w and mask[ny_, nx_] and not seen[ny_, nx_]:
                                seen[ny_, nx_] = True
                                stack.append((ny_, nx_))
                out.append(comp)
    return out


def dilate4(mask: np.ndarray) -> np.ndarray:
    out = mask.copy()
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    return out


def clean_alpha(alpha: np.ndarray, min_area: int = 4) -> np.ndarray:
    """Tek piksellik lekeleri at; kucuk bilesenler (kivilcim) korunur (>= min_area)."""
    out = np.zeros_like(alpha)
    for comp in components(alpha):
        if comp.sum() >= min_area:
            out |= comp
    return out


def build(sheet: Path, scale: float, canvas: int) -> dict[str, np.ndarray]:
    im = Image.open(sheet).convert("RGB")
    w, h = im.size
    cw, ch = w // COLS, h // ROWS
    frames: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for i, name in enumerate(POSES):
        c, r = i % COLS, i // COLS
        cell = im.crop((c * cw, r * ch, (c + 1) * cw, (r + 1) * ch))
        rgb, alpha = reduce_cell(cell, scale)
        alpha = clean_alpha(alpha)
        frames[name] = (rgb, alpha)

    # Single palette: all opaque pixels -> MEDIANCUT (30 colors, excluding outline and z-gold)
    stack = np.concatenate([rgb[al] for rgb, al in frames.values()], axis=0)
    lum = stack.max(axis=1)
    dark = lum < 78  # outline-like dark: will be equalized to a single color
    body = stack[~dark]
    strip = Image.fromarray(body.reshape(1, -1, 3).astype(np.uint8))
    q = strip.quantize(colors=MAX_COLORS - 2, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    pal = np.array(q.getpalette()[: 3 * MAX_COLORS - 3], np.uint8).reshape(-1, 3)
    used = np.unique(np.array(q).ravel())
    pal = pal[used]

    def snap(rgb: np.ndarray) -> np.ndarray:
        flat = rgb.reshape(-1, 3).astype(int)
        d = ((flat[:, None, :] - pal[None, :, :].astype(int)) ** 2).sum(2)
        return pal[d.argmin(1)].reshape(rgb.shape)

    sprites: dict[str, np.ndarray] = {}
    for name, (rgb, alpha) in frames.items():
        is_dark = rgb.max(axis=2) < 78
        snapped = snap(rgb)
        snapped[is_dark] = OUTLINE
        snapped[~alpha] = 0
        comps = sorted(components(alpha), key=lambda m: -int(m.sum()))
        main = comps[0]
        extras = comps[1:]
        out_rgb = snapped.copy()
        out_a = alpha.copy()
        # Outline the main silhouette edge: an opaque pixel that touches transparent in its 4-neighborhood becomes outline.
        pad = np.pad(main, 1)
        edge = main & ~(pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:])
        out_rgb[edge] = OUTLINE
        # Detached small pieces: z (dark) -> gold fill + outline ring; spark -> outline ring.
        for comp in extras:
            dark_share = float(is_dark[comp].mean())
            if dark_share > 0.6:
                # The raw "z" is unreadable at 3x3 art pixels: a hand-drawn 5x5 "Z" (gold) is placed at the same position.
                out_rgb[comp] = 0
                out_a[comp] = False
                ys_, xs_ = np.where(comp)
                gy, gx = int(round(ys_.mean())) - 2, int(round(xs_.mean())) - 2
                glyph = np.zeros_like(alpha)
                for ry, row in enumerate(Z_GLYPH):
                    for rx, ch_ in enumerate(row):
                        if ch_ == "#" and 0 <= gy + ry < glyph.shape[0] and 0 <= gx + rx < glyph.shape[1]:
                            glyph[gy + ry, gx + rx] = True
                out_rgb[glyph] = ZGOLD
                out_a |= glyph
                comp = glyph
            ring = dilate4(comp) & ~comp
            out_rgb[ring] = OUTLINE
            out_a |= ring
        out_rgb[~out_a] = 0
        sprites[name] = np.dstack([out_rgb, (out_a * 255).astype(np.uint8)])

    # Shared canvas: each frame tight bbox, bottom-aligned, horizontally centered.
    final: dict[str, np.ndarray] = {}
    for name, spr in sprites.items():
        ys, xs = np.where(spr[..., 3] > 0)
        crop = spr[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        ch_, cw_ = crop.shape[:2]
        if ch_ > canvas or cw_ > canvas:
            raise SystemExit(f"{name}: {cw_}x{ch_} tuvale ({canvas}) sigmiyor; --canvas buyut ya da --scale artir")
        out = np.zeros((canvas, canvas, 4), np.uint8)
        x0 = (canvas - cw_) // 2
        y0 = canvas - ch_ - 1  # base 1 px up (shadow/seating allowance)
        out[y0 : y0 + ch_, x0 : x0 + cw_] = crop
        final[name] = out
    return final


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sheet", required=True, type=Path)
    ap.add_argument("--out", type=Path, default=HERE.parent / "mascot")
    ap.add_argument("--preview", type=Path, default=None)
    ap.add_argument("--scale", type=float, default=8.0, help="kaynak piksel / sanat pikseli")
    ap.add_argument("--canvas", type=int, default=64)
    args = ap.parse_args()
    frames = build(args.sheet, args.scale, args.canvas)
    args.out.mkdir(parents=True, exist_ok=True)
    colors: set[tuple[int, int, int]] = set()
    for name, arr in frames.items():
        Image.fromarray(arr, "RGBA").save(args.out / f"mascot-{name}.png", optimize=True)
        op = arr[arr[..., 3] > 0]
        colors |= {tuple(int(v) for v in px[:3]) for px in op}
        assert set(np.unique(arr[..., 3])) <= {0, 255}, f"{name}: yari saydam piksel"
    assert len(colors) <= MAX_COLORS, f"{len(colors)} renk > {MAX_COLORS}"
    meta = {
        "poses": POSES,
        "canvas": args.canvas,
        "scale": args.scale,
        "colors": len(colors),
        "outline": "#%02x%02x%02x" % OUTLINE,
    }
    (args.out / "palette.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(f"mascot: {len(frames)} kare {args.canvas}x{args.canvas}, {len(colors)} renk, ikili alfa")
    if args.preview:
        args.preview.mkdir(parents=True, exist_ok=True)
        for bgname, bg in (("day", (0xF3, 0xE3, 0xC0)), ("night", (0x2B, 0x1A, 0x12))):
            n = len(POSES)
            sheet = Image.new("RGB", (n * args.canvas, args.canvas), bg)
            for i, name in enumerate(POSES):
                fr = Image.fromarray(frames[name], "RGBA")
                sheet.paste(fr, (i * args.canvas, 0), fr)
            sheet.resize((sheet.width * 6, sheet.height * 6), Image.Resampling.NEAREST).save(args.preview / f"preview-{bgname}.png")


if __name__ == "__main__":
    main()
