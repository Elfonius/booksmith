"""Codex ikon sayfalarini gercek pixel izgarasina indirger ve `codex-grids.json` uretir.

Kullanim (Python, `python -I`; Pillow + numpy gerekir):
  python -I codex-icons.py --reader HAM_R.png --menu HAM_M.png [--preview DIR]
  python -I codex-icons.py --label HAM_L.png     # yalniz 3x2 "label" sayfasi (import, check, you, apprentice); mevcut JSON'a ekler
  python -I codex-icons.py --extra HAM_X.png     # yalniz 3x2 "extra" sayfasi (more, aa, fullscreen, language, data);
                                                  # mevcut codex-grids.json'a EKLER/GUNCELLER (ham R/M sayfalari repoda yok)
  python -I codex-icons.py --leave-note HAM_N.png  # tek 1x2 sayfa (sol GUNDUZ, sag GECE) -> reader.leave-note;
                                                   # 16x16, ikili alfa, tek 1 px anahat, <=12 renk (2026-11-20)

Ham Codex sayfalari repoya GIRMEZ; yol argumandir. Cikti: `codex-grids.json` (bu dosyanin yanina) =
{ set: { ad: [satirlar] } }. Satir karakterleri: `.` saydam, `0` anahat, digerleri `PAL` anahtari
(`reader-icons.mjs` ile ayni palet). Anahat izgaraya YAZILIR (1 px, tum silueti sarar); gunduz/gece
farki yalniz `0` rengidir (`OUTLINE`). `codex-grids.mjs` bu dosyayi okur; `build-*.mjs` uzerinden
PNG uretilir. Betik deterministiktir (ayni ham dosya -> ayni JSON).

Yontem (ADR: ikonlar Codex ile uretilir; d-codex-pipeline/README.md):
  1. Sayfa sabit hucrelere bolunur; duz gri zemin (`BG_TOL`) ayrilir -> silüet (Codex anahati dahil).
  2. Silüet kutusu hedef govde kutusuna (boyut-2) tek olcekle sigdirilir, ortalanir.
  3. Kapsama >= %50 olan hucre opak; renk, Codex anahat bandi (aşindirma) disindaki piksellerin
     paletteki en yakin renge (Lab) yuvarlanmis OY BIRLIGINDEN gelir (ortalama degil: camur yok).
  4. Palet = kenar cubugu/ikon ailesinin `PAL` renkleri; ikon basina renk siniri (anahat haric) uygulanir:
     en az kullanilan renk en yakin kalana birlestirilir.
  5. Dis sinira 1 px anahat (`0`) cizilir (4 komsuluk).
  6. `FIXES`: kare kare elle duzeltme (betikle yeniden uretilebilir).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

HERE = Path(__file__).resolve().parent

# Same hex values as the `reader-icons.mjs` PAL (pink/purple drops are unnecessary for icons, skipped).
PAL = {
    "u": "7a4414", "v": "c0791f", "w": "f2b52f", "x": "fbde80",
    "p": "b98f62", "q": "d6b27c", "r": "ebd2a0", "s": "f7e8c4",
    "A": "4e1c28", "B": "8c2a1e", "C": "b84a2a",
    "M": "a8330c", "N": "de640b", "O": "f59a2c", "P": "ffe38a",
    "b": "4d2111", "c": "73391b", "d": "a84e13", "e": "d27b22",
    "E": "132651", "F": "214875", "G": "4f8fb0",
    "1": "262a38", "2": "3f4d54", "3": "7f929a",
    "H": "fbe27a", "I": "f5c518", "J": "b8860b",
    "K": "9be0ae", "L": "5bbf7a", "R": "2e8050",
    "T": "9cc7ec", "U": "5b9bd5", "V": "2f6595",
    "z": "fff6dc",
}

BG_TOL = 6  # ground: flat gray; Codex noise <= 3


def hex_rgb(value: str) -> tuple[int, int, int]:
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)


def to_lab(rgb: np.ndarray) -> np.ndarray:
    """sRGB (0-255, ...x3) -> CIE Lab."""
    c = rgb.astype(np.float64) / 255.0
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
    xyz = c @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


PAL_KEYS = list(PAL)
PAL_LAB = to_lab(np.array([hex_rgb(PAL[k]) for k in PAL_KEYS]))


def snap(rgb: np.ndarray, allowed: list[int]) -> np.ndarray:
    """Her pikseli izinli palet indekslerinden en yakinina (Lab) yuvarla -> palet indeksi dizisi."""
    lab = to_lab(rgb.reshape(-1, 3))
    sub = PAL_LAB[allowed]
    d = ((lab[:, None, :] - sub[None, :, :]) ** 2).sum(axis=2)
    return np.array(allowed)[d.argmin(axis=1)].reshape(rgb.shape[:-1])


# --------------------------------------------------------------------------- page layouts
# (name, target set, target size, per-icon settings). Reading order; `None` = unused (reference only).
# `erode`: width of the Codex outline band (source pixels); `max_colors`: color limit excluding the outline.

SHEETS = {
    "reader": {
        "cols": 5,
        "rows": 4,
        "cells": [
            ("back", "reader", 16), ("search", "reader", 16), ("marker", "reader", 16), ("quill", "reader", 16),
            ("panel", "reader", 16), ("aa", "reader", 16), ("fullscreen", "reader", 16), ("more", "reader", 16),
            ("markline", "reader", 16), ("toc", "reader", 16), ("thumbs", "reader", 16), ("spark", "reader", 16),
            ("x", "reader", 16), ("sound", "reader", 16), ("timer", "reader", 16), ("zoomin", "reader", 16),
            ("zoomout", "reader", 16), ("chevd", "reader", 16), ("pagenote", "reader", 16), ("keys", "reader", 16),
        ],
    },
    # Regenerated the five reader-family icons whose visual weight did not match (3x2 sheet, 1536x1024).
    "extra": {
        "erode": 12,  # on this sheet the Codex outline is ~12 source pixels (1536x1024, cell 512)
        "cols": 3,
        "rows": 2,
        "cells": [
            ("more", "reader", 16), ("aa", "reader", 16), ("fullscreen", "reader", 16),
            ("language", "reader", 16), ("data", "reader", 16), (None, None, 0),
        ],
    },
    # Pixel counterparts of the vector/line icons that remained in Smithy (3x2 sheet, 1536x1024).
    "label": {
        "erode": 12,
        "cols": 3,
        "rows": 2,
        "cells": [
            ("import", "reader", 16), ("check", "reader", 16), ("you", "reader", 16),
            ("apprentice", "reader", 16), (None, None, 0), (None, None, 0),
        ],
    },
    "menu": {
        "cols": 4,
        "rows": 3,
        "cells": [
            ("menu-open", "menu", 12), ("menu-shelf", "menu", 12), ("menu-queue", "menu", 12), ("menu-folder", "menu", 12),
            ("menu-bin", "menu", 12), ("menu-info", "menu", 12), ("seal-local", "seal", 24), ("seal-offline", "seal", 24),
            ("seal-yours", "seal", 24), ("seal", "workshop", 12), ("workshop", "reader", 16), (None, None, 0),
        ],
    },
}

# Minimal color limit: excluding the outline. (Test: reader/menu <=12 including outline, seal 24px <=16, Forged <=5.)
MAX_BODY = {"reader": 10, "menu": 10, "seal": 14, "workshop": 4}
ERODE = {"reader": 9, "menu": 9, "seal": 9, "workshop": 9}  # Codex outline thickness ~9-10 source pixels

# Per-icon settings: max_body (color limit, excluding outline), despeckle (only turn single-pixel noise into the
# neighbor majority), allowed/boost (palette subset and vote weight), crop (fractions x0,y0,x1,y1 of the cell).
OPTS: dict[tuple[str, str], dict] = {
    ("reader", "zoomin"): {"max_body": 8, "despeckle": True},
    ("reader", "zoomout"): {"max_body": 8, "despeckle": True},
    ("reader", "panel"): {"max_body": 7, "despeckle": True},
    ("reader", "toc"): {"max_body": 8, "despeckle": True},
    ("reader", "thumbs"): {"max_body": 9, "despeckle": True},
    ("menu", "menu-shelf"): {"max_body": 8, "despeckle": True},
}

# Selected (used in production) Codex icons. A name NOT in the list stays HAND-DRAWN; reasons:
#  - aa/more/data: the Codex design was hand-drawn at 16x16 (`reader-icons.mjs`); downscaling still turned to mud.
#    Reasons: the serif "A" at 16 pixels loses its inner counter/dark strokes; more (rivets): the leather+iron blob is
#    unreadable; keys: Codex produced a single key cap (not a keyboard), looks like bread at 16 pixels;
#    workshop: the anvil hammer/spark vanishes.
#  - import/check/you/apprentice ("label" sheet): after downscaling the Codex design, faces (single-pixel eyes) and the arrow
#    shaft blur (the curved arrow read as a candle); these four icons are hand drawings of the Codex design (`reader-icons.mjs`),
#    so they are outside ENABLED. `--label` still reads the sheet and produces the grid but does not write it to JSON (names not
#    in ENABLED are skipped): review only.
#  - menu-queue/menu-folder/menu-bin: lens/arrow/ember detail turns to mud at 12x12 (10x10 body).
#  - seal-*: the beeswax seal's symbols are 1-1.5 pixel lines; unreadable at 24 pixels; the "Forged" seal (12x12, <=5 colors) likewise.
ENABLED = {
    "reader": [
        "back", "search", "marker", "quill", "panel", "fullscreen", "markline", "toc", "thumbs", "spark",
        "x", "sound", "timer", "zoomin", "zoomout", "chevd", "pagenote",
        "language",
    ],
    "menu": ["menu-open", "menu-shelf", "menu-info"],
    "seal": [],
    "workshop": [],
}

# Per-pixel manual fixes: (set, name) -> [(x, y, char)], on the OUTLINED final grid (size x size).
FIXES: dict[tuple[str, str], list[tuple[int, int, str]]] = {
    # panel: three colored squares in the right column (blue/green/red), 3 wide x 2 tall, with `b` between them
    ("reader", "panel"): [
        *[(x, y, c) for y, c in ((3, "U"), (4, "U"), (6, "L"), (7, "L"), (9, "C"), (10, "C")) for x in (10, 11, 12)],
        *[(x, y, "b") for y in (5, 8, 11) for x in (10, 11, 12)],
        *[(x, 12, "v") for x in (10, 11, 12)],
        (10, 3, "T"),
    ],
    # menu-info: Codex's dark "i" letter vanished at 12 pixels; the letter is hand-made (dot + stem)
    ("menu", "menu-info"): [(5, 3, "b"), (6, 3, "b"), (5, 4, "x"), (6, 4, "x")] + [(x, y, "b") for y in (5, 6, 7, 8) for x in (5, 6)],
    # zoomout: minus 5 wide (same lens as zoomin); zoomin is derived from zoomout + plus
    ("reader", "zoomout"): [(4, 6, "w"), (8, 6, "w")],
}
# language: Codex speech bubbles (3x2 "extra" sheet, 2nd Codex attempt) read cleanly at 16x16; only the dark top line/side
# strip of the front bubble was changed to the outline color (`b` -> `0`) and the ellipsis (3 px, 2 px spacing) was fixed.
FIXES[("reader", "language")] = [
        (5, 3, "0"),
        (6, 3, "0"),
        (7, 3, "0"),
        (8, 3, "0"),
        (9, 3, "0"),
        (10, 3, "0"),
        (11, 4, "0"),
        (12, 5, "0"),
        (12, 6, "0"),
        (4, 7, "0"),
        (6, 7, "0"),
        (8, 7, "0"),
        (9, 7, "r"),
        (12, 7, "0"),
        (12, 8, "0"),
        (12, 9, "0"),
]

# Fully hand redrawn (HAND): the fullscreen design on the Codex 3x2 sheet (thick brass corner brackets, top-left light)
# came out unbalanced when downscaled to 16x16 as the arms shrank to 2 px (four arms of four different sizes); the same
# design was written by hand for all four corners with arm 6 x thickness 3 and a shared gap of 2 px. `more` (3 rivets),
# `aa` and `data` are hand drawings of the Codex design and live in `reader-icons.mjs` (downscaling turned to mud).
HAND: dict[tuple[str, str], list[str]] = {
    ("reader", "fullscreen"): [
        ".000000..000000.",
        "0xxxxxw00xxxxxw0",
        "0xwwwwv00xwwwwv0",
        "0xwwvvu00wvvwwv0",
        "0xwv000..000xwv0",
        "0xwv0......0xwv0",
        "0wvu0......0wvu0",
        ".000........000.",
        ".000........000.",
        "0xxw0......0xxw0",
        "0xwv0......0xwv0",
        "0xwv000..000xwv0",
        "0xwwxxw00xxxwwv0",
        "0xwwwwv00xwwwwv0",
        "0wvvvvu00wvvvvu0",
        ".000000..000000."
    ],
}
# zoomin = zoomout lens + a vertical arm (Codex's zoomin lens had its plus sign scattered at 16 pixels)
DERIVE_ZOOMIN = [(6, 4, "w"), (6, 5, "w"), (6, 7, "w"), (6, 8, "w")]


def load_cells(path: Path, layout: dict) -> list[Image.Image]:
    im = Image.open(path).convert("RGB")
    w, h = im.size
    cw, ch = w / layout["cols"], h / layout["rows"]
    out = []
    for i in range(layout["cols"] * layout["rows"]):
        c, r = i % layout["cols"], i // layout["cols"]
        out.append(im.crop((round(c * cw), round(r * ch), round((c + 1) * cw), round((r + 1) * ch))))
    return out


def silhouette(cell: Image.Image) -> np.ndarray:
    """Zemin = notr gri (kanal farki <= 3) ve parlakligi zemine yakin. Demir tonlari sicak gri (fark >= 8)."""
    a = np.array(cell).astype(np.int32)
    bg = 127.5  # flat gray ground on all pages (measured: 125-137 vignette); the median is unreliable in a cropped cell
    neutral = (a.max(axis=2) - a.min(axis=2)) <= 3
    near = np.abs(a.mean(axis=2) - bg) <= 14
    fg = ~(neutral & near)
    mask = Image.fromarray((fg * 255).astype(np.uint8)).filter(ImageFilter.MedianFilter(5))
    return np.array(mask) > 127


def reduce_cell(cell: Image.Image, target: int, set_name: str, opts: dict | None = None, erode: int | None = None) -> list[list[str]]:
    opts = opts or {}
    if "crop" in opts:
        cw, ch = cell.size
        fx0, fy0, fx1, fy1 = opts["crop"]
        cell = cell.crop((round(fx0 * cw), round(fy0 * ch), round(fx1 * cw), round(fy1 * ch)))
    body_box = target - 2
    rgb = np.array(cell)
    sil = silhouette(cell)
    # Shape = the Codex outline with the inner body peeled off; the outline is redrawn at 1 px (no double outline).
    r = opts.get("erode", erode if erode is not None else ERODE[set_name])
    sil_img = Image.fromarray((sil * 255).astype(np.uint8))
    inner_full = np.array(sil_img.filter(ImageFilter.MinFilter(2 * r + 1))) > 127
    ys, xs = np.where(inner_full)
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    sil = inner_full
    w, h = x1 - x0, y1 - y0
    f = max(w, h) / body_box  # source pixel / target pixel
    tw, th = max(1, round(w / f)), max(1, round(h / f))
    ox, oy = (body_box - tw) // 2, (body_box - th) // 2

    sil_c = Image.fromarray((sil[y0:y1, x0:x1] * 255).astype(np.uint8))
    cover = np.array(sil_c.resize((tw, th), Image.Resampling.BOX)).astype(np.float64) / 255.0

    # Color vote: the part of the inner body away from the edge (edge paint and outline residue do not vote).
    inner = np.array(sil_c.filter(ImageFilter.MinFilter(2 * 3 + 1))) > 127
    crop = rgb[y0:y1, x0:x1]
    allowed = [PAL_KEYS.index(k) for k in opts["allowed"]] if "allowed" in opts else list(range(len(PAL_KEYS)))
    idx = snap(crop, allowed)
    boost = {PAL_KEYS.index(k): w for k, w in opts.get("boost", {}).items()}

    # Source window of the target pixel: [ (i * w / tw), ((i+1) * w / tw) )
    xe = np.linspace(0, w, tw + 1)
    ye = np.linspace(0, h, th + 1)
    body = [["." for _ in range(body_box)] for _ in range(body_box)]
    dark_cut = 30.0  # brightness (L*) of the PAL outline-like dark colors
    lum = PAL_LAB[:, 0]
    for j in range(th):
        for i in range(tw):
            if cover[j, i] < 0.5:
                continue
            sx0, sx1 = int(xe[i]), max(int(xe[i]) + 1, int(round(xe[i + 1])))
            sy0, sy1 = int(ye[j]), max(int(ye[j]) + 1, int(round(ye[j + 1])))
            region_idx = idx[sy0:sy1, sx0:sx1].ravel()
            region_in = inner[sy0:sy1, sx0:sx1].ravel()
            votes = region_idx[region_in]
            if votes.size == 0:
                # thin piece (stem, spark): colors outside the outline, otherwise all of them
                votes = region_idx[lum[region_idx] > dark_cut]
                if votes.size == 0:
                    votes = region_idx
            counts = np.bincount(votes, minlength=len(PAL_KEYS)).astype(np.float64)
            for k, w in boost.items():
                counts[k] *= w
            body[oy + j][ox + i] = PAL_KEYS[int(counts.argmax())]

    # apply the color limit: merge the least-used color into the nearest one
    def usage() -> dict[str, int]:
        u: dict[str, int] = {}
        for row in body:
            for c in row:
                if c != ".":
                    u[c] = u.get(c, 0) + 1
        return u

    limit = opts.get("max_body", MAX_BODY[set_name])
    u = usage()
    while len(u) > limit:
        rare = min(u, key=lambda k: (u[k], k))
        rest = [k for k in u if k != rare]
        li = PAL_KEYS.index(rare)
        near = min(rest, key=lambda k: float(((PAL_LAB[PAL_KEYS.index(k)] - PAL_LAB[li]) ** 2).sum()))
        for row in body:
            for i, c in enumerate(row):
                if c == rare:
                    row[i] = near
        u = usage()
    if opts.get("despeckle"):
        body = despeckle(body)
    return body


def despeckle(body: list[list[str]]) -> list[list[str]]:
    """Dort komsusunun hicbiriyle ayni renkte olmayan opak pikseli, komsulardan >=2'sinin ortak rengine cevir."""
    n = len(body)
    out = [row[:] for row in body]
    for y in range(n):
        for x in range(n):
            c = body[y][x]
            if c == ".":
                continue
            nb = [body[y + dy][x + dx] for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)) if 0 <= x + dx < n and 0 <= y + dy < n]
            nb = [k for k in nb if k != "."]
            if not nb or c in nb:
                continue
            best = max(set(nb), key=lambda k: (nb.count(k), k))
            if nb.count(best) >= 2:
                out[y][x] = best
    return out


def with_ring(body: list[list[str]], target: int) -> list[list[str]]:
    """Govde (target-2)^2 -> target^2 tuval (1 px halka) + 1 px anahat."""
    n = target
    grid = [["." for _ in range(n)] for _ in range(n)]
    for j, row in enumerate(body):
        for i, c in enumerate(row):
            grid[j + 1][i + 1] = c
    out = [row[:] for row in grid]
    for y in range(n):
        for x in range(n):
            if grid[y][x] != ".":
                continue
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                xx, yy = x + dx, y + dy
                if 0 <= xx < n and 0 <= yy < n and grid[yy][xx] != ".":
                    out[y][x] = "0"
                    break
    return out


def center_check(grid: list[list[str]]) -> tuple[float, float]:
    n = len(grid)
    pts = [(x, y) for y in range(n) for x in range(n) if grid[y][x] != "."]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return (min(xs) + max(xs)) / 2 - (n - 1) / 2, (min(ys) + max(ys)) / 2 - (n - 1) / 2


def trim_body_colours(body: list[list[str]], limit: int) -> list[list[str]]:
    """Govde renklerini `limit`e indir: en az kullanilan rengi Lab'da en yakin kalanina birlestir."""
    def usage() -> dict[str, int]:
        counts: dict[str, int] = {}
        for row in body:
            for c in row:
                if c != ".":
                    counts[c] = counts.get(c, 0) + 1
        return counts

    u = usage()
    while len(u) > limit:
        rare = min(u, key=lambda k: (u[k], k))
        rest = [k for k in u if k != rare]
        li = PAL_KEYS.index(rare)
        near = min(rest, key=lambda k: float(((PAL_LAB[PAL_KEYS.index(k)] - PAL_LAB[li]) ** 2).sum()))
        for row in body:
            for i, c in enumerate(row):
                if c == rare:
                    row[i] = near
        u = usage()
    return body


def reduce_leave_note(path: Path, target: int = 16) -> list[list[str]]:
    """Sol (gunduz) hucreyi 16x16 okunur simgeye indirger; gece farki YALNIZ anahattir.

    Codex sayfasi 1x2'dir ve zemini saydamdir (alfa kanali). Hucre alfa sinirina gore kirpilir,
    hedef govde (target-2) karesine BOX ile kucultulur; kapsama >= %50 opak, renk PAL'e Lab'da en
    yakin renge yuvarlanir. Govde renkleri <=10'a indirilir; 1 px anahat `with_ring` ile DISARIDA
    eklenir. Boylece kaynaktaki koyu kenar govdenin icinde kalir, kenara degen her piksel anahat olur.
    """
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    cell = im.crop((0, 0, round(w / 2), h))
    a = np.array(cell)
    alpha = a[..., 3]
    ys, xs = np.where(alpha >= 100)
    if len(xs) == 0:
        raise SystemExit("leave-note hucresinde opak piksel yok")
    crop = cell.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    body_box = target - 2
    small = crop.resize((body_box, body_box), Image.Resampling.BOX)
    sa = np.array(small).astype(np.int32)
    opaque = sa[..., 3] >= 128
    rgb = sa[..., :3].reshape(-1, 3)
    idx = snap(rgb, list(range(len(PAL_KEYS)))).reshape(body_box, body_box)
    body = [["." for _ in range(body_box)] for _ in range(body_box)]
    for y in range(body_box):
        for x in range(body_box):
            if opaque[y, x]:
                body[y][x] = PAL_KEYS[int(idx[y, x])]
    body = trim_body_colours(body, 10)
    return with_ring(body, target)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--reader", type=Path)
    ap.add_argument("--menu", type=Path)
    ap.add_argument("--extra", type=Path)
    ap.add_argument("--label", type=Path, help="3x2 sayfa: import, check, you, apprentice (denetim A7)")
    ap.add_argument("--leave-note", type=Path, help="1x2 sayfa (sol gunduz, sag gece): reader.leave-note")
    ap.add_argument("--preview", type=Path, help="inceleme icin govde izgaralari (repoya girmez)")
    ap.add_argument("--out", type=Path, default=HERE / "codex-grids.json")
    args = ap.parse_args()

    if args.leave_note is not None:
        base = HERE / "codex-grids.json"
        if not base.exists():
            ap.error("mevcut codex-grids.json yok; diger sayfalari once uret")
        result = json.loads(base.read_text(encoding="utf-8"))
        grid = reduce_leave_note(args.leave_note)
        cx, cy = center_check(grid)
        if abs(cx) > 1 or abs(cy) > 1:
            print(f"uyari: reader/leave-note merkez sapmasi {cx:+.1f},{cy:+.1f}", file=sys.stderr)
        result.setdefault("reader", {})["leave-note"] = ["".join(r) for r in grid]
        args.out.write_text(json.dumps(result, indent=1, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
        print("yazildi:", args.out.name, "reader.leave-note", len(result["reader"]))
        return 0

    result: dict[str, dict[str, list[str]]] = {"reader": {}, "menu": {}, "seal": {}, "workshop": {}}
    sources = {"reader": args.reader, "menu": args.menu, "extra": args.extra, "label": args.label}
    if args.reader is None or args.menu is None:
        # partial run: the existing JSON is kept, only the icons of the given pages are written
        base = HERE / "codex-grids.json"
        if not base.exists():
            ap.error("--reader ve --menu birlikte verilmeli (mevcut codex-grids.json yok)")
        result = json.loads(base.read_text(encoding="utf-8"))
    for sheet, layout in SHEETS.items():
        if sources.get(sheet) is None:
            continue
        cells = load_cells(sources[sheet], layout)
        for cell, (name, set_name, size) in zip(cells, layout["cells"]):
            if name is None:
                continue
            enabled = ENABLED[set_name]
            if enabled is not None and name not in enabled:
                continue
            body = reduce_cell(cell, size, set_name, OPTS.get((set_name, name)), layout.get("erode"))
            grid = with_ring(body, size)
            for x, y, ch in FIXES.get((set_name, name), []):
                grid[y][x] = ch
            if (set_name, name) in HAND:
                grid = [list(r) for r in HAND[(set_name, name)]]
            cx, cy = center_check(grid)
            if abs(cx) > 1 or abs(cy) > 1:
                print(f"uyari: {set_name}/{name} merkez sapmasi {cx:+.1f},{cy:+.1f}", file=sys.stderr)
            result[set_name][name] = ["".join(r) for r in grid]

    if args.reader is not None and "zoomout" in result["reader"] and "zoomin" in ENABLED["reader"]:
        rows = [list(r) for r in result["reader"]["zoomout"]]
        for x, y, ch in DERIVE_ZOOMIN:
            rows[y][x] = ch
        result["reader"]["zoomin"] = ["".join(r) for r in rows]

    # arrowl = back (left arrow); arrowr = horizontal mirror (search result previous/next)
    if "back" in result["reader"]:
        result["reader"]["arrowl"] = list(result["reader"]["back"])
        result["reader"]["arrowr"] = [row[::-1] for row in result["reader"]["back"]]

    args.out.write_text(json.dumps(result, indent=1, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
    counts = {k: len(v) for k, v in result.items()}
    print("yazildi:", args.out.name, counts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
