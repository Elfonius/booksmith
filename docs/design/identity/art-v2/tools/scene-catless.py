"""scene-catless.py - derives the cat-less base plate for the winter scene. Does not draw new art.

Problem: the base scene contains its own sleeping cat + cushion, while the 8-frame motion strip
(scene-strips.py) overlays the same cat with a slightly different silhouette/pose. Transparent pixels
in the strip reveal the base cat underneath, creating a doubled cat.
Solution: fill the cat + cushion region in the base scene using exemplar-based inpainting (Criminisi-like)
sampled strictly from the scene's own pixels. The cat is rendered solely from the strip; when motion is
disabled, the strip pauses on frame 1 via CSS so the static cat still comes from the strip.

Mask: union of the strip's 8-frame alpha + base pixels in the region matching the strip palette,
dilated by 4 pixels. Source patches lie outside the mask; every copied pixel is an exact colour from
the scene palette (no new colours). Deterministic.

Usage (python -I, Pillow + numpy):  python -I scene-catless.py
Output: ../scenes/winter-smithy-plate-night-1x.png, winter-smithy-plate-day-1x.png (indexed, same palette as base).
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
SCENES = HERE.parent / "scenes"
CAT = (5, 190, 80, 44)  # winter-smithy-motion.json cat
GROW = 4
R = 3  # patch radius (7x7)
SEARCH = (0, 150, 150, 256)  # x0, y0, x1, y1 source search window


def dilate(m: np.ndarray, n: int) -> np.ndarray:
    out = m.copy()
    for _ in range(n):
        p = np.pad(out, 1)
        out = out | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
    return out


def build_mask(base: np.ndarray, strip: np.ndarray) -> np.ndarray:
    h, w = base.shape[:2]
    x, y, cw, ch = CAT
    union = np.zeros((h, w), bool)
    for i in range(8):
        union[y : y + ch, x : x + cw] |= strip[:, i * cw : (i + 1) * cw, 3] > 0
    palette = {tuple(c) for c in strip[strip[:, :, 3] > 0][:, :3]}
    seed = union.copy()
    box = dilate(union, 6)
    for yy in range(h):
        for xx in range(w):
            if box[yy, xx] and tuple(base[yy, xx]) in palette:
                seed[yy, xx] = True
    return dilate(seed, GROW)


def fill(base: np.ndarray, mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    img = base.astype(np.int32).copy()
    known = ~mask
    sx0, sy0, sx1, sy1 = SEARCH
    clean = ~dilate(mask, R)
    cand = [
        (cy, cx)
        for cy in range(max(sy0, R), min(sy1, h) - R)
        for cx in range(max(sx0, R), min(sx1, w) - R)
        if clean[cy - R : cy + R + 1, cx - R : cx + R + 1].all()
    ]
    cy_a = np.array([c[0] for c in cand])
    cx_a = np.array([c[1] for c in cand])
    offs = [(dy, dx) for dy in range(-R, R + 1) for dx in range(-R, R + 1)]
    src = np.stack([img[cy_a + dy, cx_a + dx] for dy, dx in offs], axis=1)  # N,P,3
    while not known[mask].all():
        best, best_n = None, -1
        ys, xs = np.nonzero(mask & ~known)
        for yy, xx in zip(ys, xs):
            n = int(known[max(0, yy - R) : yy + R + 1, max(0, xx - R) : xx + R + 1].sum())
            if n > best_n:
                best, best_n = (yy, xx), n
        yy, xx = best
        pv = np.zeros((len(offs), 3), np.int32)
        pk = np.zeros(len(offs), bool)
        for k, (dy, dx) in enumerate(offs):
            ny, nx = yy + dy, xx + dx
            if 0 <= ny < h and 0 <= nx < w and known[ny, nx]:
                pv[k] = img[ny, nx]
                pk[k] = True
        d = ((src[:, pk, :] - pv[pk]) ** 2).sum(axis=(1, 2))
        j = int(np.argmin(d))
        img[yy, xx] = src[j, len(offs) // 2]
        known[yy, xx] = True
    return img.astype(np.uint8)


def run(name: str) -> Path:
    base_im = Image.open(SCENES / f"winter-smithy-{name}-1x.png")
    base = np.asarray(base_im.convert("RGB"))
    strip = np.asarray(Image.open(SCENES / f"winter-smithy-cat-{name}-strip.png").convert("RGBA"))
    mask = build_mask(base, strip)
    out = fill(base, mask)
    # Output pixels come strictly from the base palette: map back to exact indices (no re-quantization).
    pal = base_im.getpalette() or []
    lut = {tuple(pal[i * 3 : i * 3 + 3]): i for i in range(len(pal) // 3)}
    idx = np.zeros(out.shape[:2], np.uint8)
    for yy in range(out.shape[0]):
        for xx in range(out.shape[1]):
            idx[yy, xx] = lut[tuple(out[yy, xx])]
    q = Image.fromarray(idx, "P")
    q.putpalette(pal)
    path = SCENES / f"winter-smithy-plate-{name}-1x.png"
    q.save(path, optimize=True)
    print(name, "mask", int(mask.sum()), "px ->", path.name)
    return path


if __name__ == "__main__":
    for n in ("night", "day"):
        run(n)
