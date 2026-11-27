"""winter-smithy.py — kis gecesi demirci evi sahnesi: indirgeme, gunduz turevi ve hareket seritleri.

Ekler (2026-11-12, ruh denetimi 7(a)); mevcut araclara (reader-icons, inventory) dokunmaz.
Python 3 + Pillow (baska bagimlilik yok). Calistirma:  python -I winter-smithy.py <komut> ...

  pixelize HAM.png            Codex ham cikti (repoda YOK) -> scenes/winter-smithy-night-1x.png
                              (384x256, BOX kucultme, 48 renk MEDIANCUT, dither yok, indeksli PNG)
  day                         night-1x -> scenes/winter-smithy-day-1x.png (pencere isigi parlak, ayni izgara)
  strips                      night-1x -> winter-smithy-fire-strip.png + winter-smithy-lantern-strip.png
  all                         day + strips (ham dosya gerekmez; repodaki night-1x'ten uretilir)
  check                       cikti dosyalarinin boyut/renk/seffaflik dogrulamasi (CI'a bagli degil)

Hareket seritleri "fark" seritleridir: kare = taban sahneyle AYNI pikseller seffaf, yalniz ates/fener
kor rampasinda degisen pikseller (rampa +/-1 kademe) ve kivilcimlar opak. Boylece ayni serit gece ve
gunduz tabaninin ustune oturur, tabanla kare tutarsizligi (dikdortgen dikis) olmaz. Hareket
deterministiktir (tohumlu, sabit tablolar): ayni girdi ayni baytlari uretir.
"""

import json
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SCENES = os.path.normpath(os.path.join(HERE, "..", "scenes"))
NIGHT = os.path.join(SCENES, "winter-smithy-night-1x.png")
DAY = os.path.join(SCENES, "winter-smithy-day-1x.png")
FIRE = os.path.join(SCENES, "winter-smithy-fire-strip.png")
LANTERN = os.path.join(SCENES, "winter-smithy-lantern-strip.png")
MOTION_JSON = os.path.join(SCENES, "winter-smithy-motion.json")

W, H = 384, 256
FRAMES = 6

# Ember ramp (cold -> warm), from the base scene's 48-color palette.
RAMP = [
    (0x78, 0x1C, 0x1C),
    (0xA8, 0x33, 0x13),
    (0xCB, 0x4A, 0x13),
    (0xDC, 0x60, 0x17),
    (0xDA, 0x77, 0x2F),
    (0xDA, 0x9A, 0x65),
    (0xF1, 0xCA, 0x85),
]
RAMP_INDEX = {c: i for i, c in enumerate(RAMP)}

# Regions (art pixels, on the 384x256 grid): x, y, width, height.
FIRE_RECT = (20, 90, 60, 60)
LANTERN_RECT = (156, 140, 24, 22)
# Snow window: glass panes (x0, y0, x1, y1 inclusive). Mullions/sills get no snow.
WINDOW_BBOX = (304, 62, 372, 138)
PANES = [(304, 70, 331, 96), (338, 67, 372, 96), (304, 105, 331, 134), (338, 105, 372, 134)]


def mulberry32(seed):
    a = seed & 0xFFFFFFFF

    def rnd():
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = a
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t ^= (t + ((t ^ (t >> 7)) * (t | 61) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296

    return rnd


def save_indexed(img, path, colors):
    """RGB -> indeksli (<= colors renk), dither yok, optimize."""
    q = img.convert("RGB").quantize(colors=colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    q.save(path, optimize=True)
    return q


# ---------------------------------------------------------------------------------------------- pixelize
def cmd_pixelize(raw):
    im = Image.open(raw).convert("RGB")
    small = im.resize((W, H), Image.Resampling.BOX)
    q = save_indexed(small, NIGHT, 48)
    print("night:", os.path.getsize(NIGHT), "bayt,", len(q.getcolors()), "renk")


# ---------------------------------------------------------------------------------------------- day
def luma(c):
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def connected_sizes(mask_pixels):
    """Dort-komsu bagli bilesen boyutu (pixel -> boyut)."""
    seen = {}
    pixels = set(mask_pixels)
    for start in pixels:
        if start in seen:
            continue
        stack = [start]
        comp = []
        seen[start] = -1
        while stack:
            x, y = stack.pop()
            comp.append((x, y))
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if (nx, ny) in pixels and (nx, ny) not in seen:
                    seen[(nx, ny)] = -1
                    stack.append((nx, ny))
        for p in comp:
            seen[p] = len(comp)
    return seen


SKY_TOP = (0x7F, 0xA6, 0xD2)  # day sky (deeper at the top)
SKY_LOW = (0xA6, 0xC4, 0xE2)
SNOW_LIGHT = (0xF6, 0xF8, 0xFB)
SNOW_SHADE = (0xC9, 0xD8, 0xEA)
SHADOW_BLUE = (0x6B, 0x84, 0xAD)  # house/tree shadow (snowy day)


def cmd_day():
    night = Image.open(NIGHT).convert("RGB")
    px = night.load()
    out = night.copy()
    po = out.load()

    inpane = set()
    for x0, y0, x1, y1 in PANES:
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                inpane.add((x, y))

    # Snow/stars: cream pixels. Large component = snow (white); small one fully surrounded by sky = star.
    cream = [p for p in inpane if px[p][0] > 200 and px[p][1] > 170 and px[p][2] > 110]
    cream_set = set(cream)
    sizes = connected_sizes(cream)
    stars = set()
    for (x, y) in cream:
        if sizes[(x, y)] <= 6:
            around = [
                (x + dx, y + dy)
                for dx in (-2, -1, 0, 1, 2)
                for dy in (-2, -1, 0, 1, 2)
                if (dx or dy) and (x + dx, y + dy) in inpane and (x + dx, y + dy) not in cream_set
            ]
            if around and all(px[q][2] > px[q][0] + 8 for q in around):
                stars.add((x, y))
    for (x, y) in inpane:
        r, g, b = px[x, y]
        if (x, y) in stars:
            po[x, y] = SKY_LOW
        elif (x, y) in cream_set:
            t = min(1.0, max(0.0, (luma((r, g, b)) - 150) / 90))
            po[x, y] = lerp(SNOW_SHADE, SNOW_LIGHT, t)
        elif b > r + 8:
            t = min(1.0, max(0.0, (luma((r, g, b)) - 30) / 40))
            po[x, y] = lerp(SHADOW_BLUE, SKY_LOW, t)
        elif r > 190 and g < 170:
            pass  # lit window / warm color: kept (burns by day too)
        else:
            po[x, y] = lerp(po[x, y], SHADOW_BLUE, 0.55)

    # a slight vertical gradient on the sky (the upper half of the top section is deeper)
    for (x, y) in inpane:
        c = po[x, y]
        if c[2] > c[0] + 10 and c[2] > 200 and y < 96:
            t = (y - 67) / 29.0
            po[x, y] = lerp(SKY_TOP, c, min(1.0, max(0.0, t)))

    # short light on the frame/mullion edge: the window sill and the top row of the casing light up
    for y in range(138, 146):
        for x in range(296, 384):
            r, g, b = px[x, y]
            if r > 90 and (x, y) not in inpane:
                po[x, y] = lerp((r, g, b), (0xF1, 0xCA, 0x85), 0.18)

    # Interior: daylight: dark pixels (shadow) go up one step; the fire and lantern area is left untouched.
    protect = set()
    for x0, y0, w, h in (FIRE_RECT, LANTERN_RECT):
        for y in range(y0, y0 + h):
            for x in range(x0, x0 + w):
                protect.add((x, y))
    for y in range(H):
        for x in range(W):
            if (x, y) in inpane or (x, y) in protect:
                continue
            if x >= 296 and 60 <= y <= 146:
                continue
            r, g, b = po[x, y]
            l = luma((r, g, b))
            if l < 70:
                po[x, y] = lerp((r, g, b), (0x6A, 0x4A, 0x40), 0.16)

    q = save_indexed(out, DAY, 48)
    print("day:", os.path.getsize(DAY), "bayt,", len(q.getcolors()), "renk")


# ---------------------------------------------------------------------------------------------- strips
def in_arch(x, y):
    """Ocak agzinin ic bolgesi (sanat pikseli): ustte yay, yanlarda dik."""
    cx, top, base, half = 48, 95, 146, 25
    if y < top or y > base:
        return False
    if y < 118:
        # arc: the upper half of an ellipse
        t = (118 - y) / (118 - top)
        w = half * (1 - t * t) ** 0.5
    else:
        w = half
    return abs(x - cx) <= w


def field(seed, cols, rows):
    """cols x rows 2x2 hucreli deger alani, dikeyde `rows` hucrede periyodik."""
    rnd = mulberry32(seed)
    return [[rnd() for _ in range(rows)] for _ in range(cols)]


def shift(color, s):
    i = RAMP_INDEX.get(color)
    if i is None:
        return None
    return RAMP[max(0, min(len(RAMP) - 1, i + s))]


def make_strip(base, rect, mask_fn, seed, sparks, pulse, path, weight_fn=None):
    """weight_fn(x, y) -> 0..1: titresimin o pikseldeki siddeti (ates cekirdegi 1, taş cevresi dusuk)."""
    x0, y0, w, h = rect
    bp = base.load()
    cols = w // 3 + 2
    rows = FRAMES  # 2 px/frame x 6 frames = 12 px = 6 cells (2 px tall): a closed loop vertically
    fld = field(seed, cols, rows)
    strip = Image.new("RGBA", (w * FRAMES, h), (0, 0, 0, 0))
    sp = strip.load()
    for t in range(FRAMES):
        for ly in range(h):
            for lx in range(w):
                x, y = x0 + lx, y0 + ly
                if not mask_fn(x, y):
                    continue
                c = bp[x, y]
                if c not in RAMP_INDEX:
                    continue
                wgt = 1.0 if weight_fn is None else weight_fn(x, y)
                if wgt <= 0:
                    continue
                v = fld[lx // 3][((ly + 2 * t) // 2) % rows]
                amp = 0.22 * wgt
                hi = 1.0 - amp - 0.04 * pulse[t]
                lo = amp - 0.04 * pulse[t]
                s = 1 if v > hi else (-1 if v < lo else 0)
                nc = shift(c, s)
                if nc is not None and nc != c:
                    sp[t * w + lx, ly] = nc + (255,)
        # sparks
        for (sx, sy, dx, dy, phase, life) in sparks:
            k = (t - phase) % FRAMES
            if k >= life:
                continue
            px_, py_ = sx + dx * k, sy + dy * k
            lx, ly = px_ - x0, py_ - y0
            if 0 <= lx < w and 0 <= ly < h:
                col = RAMP[max(2, len(RAMP) - 1 - k)] if k < 3 else RAMP[3]
                sp[t * w + lx, ly] = col + (255,)
    strip.save(path, optimize=True)
    return strip


def fire_weight(x, y):
    """Alev bolgesi (kömürün ustu, ortada) guclu; yay taslari ve ust kisim zayif."""
    dx = abs(x - 48) / 25.0
    dy = (146 - y) / 51.0  # 0 = coal, 1 = arc top
    return max(0.15, 1.0 - 0.8 * dy - 0.5 * dx * dx)


def cmd_strips():
    base = Image.open(NIGHT).convert("RGB")

    fire_sparks = [
        # (x, y, dx, dy, phase, lifetime)
        (34, 130, 1, -2, 0, 4),
        (44, 128, 0, -2, 2, 4),
        (52, 132, -1, -2, 4, 4),
        (60, 126, 1, -2, 1, 3),
        (40, 134, 0, -2, 3, 3),
    ]
    fire_pulse = [0, 1, 0, -1, 1, -1]
    make_strip(base, FIRE_RECT, in_arch, 7, fire_sparks, fire_pulse, FIRE, fire_weight)

    def in_lantern(x, y):
        return 157 <= x <= 179 and 141 <= y <= 159

    lantern_pulse = [0, 1, 0, -1, 0, 1]
    make_strip(base, LANTERN_RECT, in_lantern, 21, [], lantern_pulse, LANTERN)

    meta = {
        "scene": [W, H],
        "frames": FRAMES,
        "fire": {"x": FIRE_RECT[0], "y": FIRE_RECT[1], "w": FIRE_RECT[2], "h": FIRE_RECT[3]},
        "lantern": {"x": LANTERN_RECT[0], "y": LANTERN_RECT[1], "w": LANTERN_RECT[2], "h": LANTERN_RECT[3]},
        "window": {
            "x": WINDOW_BBOX[0],
            "y": WINDOW_BBOX[1],
            "w": WINDOW_BBOX[2] - WINDOW_BBOX[0] + 1,
            "h": WINDOW_BBOX[3] - WINDOW_BBOX[1] + 1,
            "panes": [list(p) for p in PANES],
        },
    }
    with open(MOTION_JSON, "w", encoding="utf-8", newline="\n") as f:
        json.dump(meta, f, indent=2)
        f.write("\n")
    for p in (FIRE, LANTERN):
        im = Image.open(p)
        opaque = sum(1 for a in im.getchannel("A").tobytes() if a)
        print(os.path.basename(p), im.size, os.path.getsize(p), "bayt,", opaque, "opak piksel")


# ---------------------------------------------------------------------------------------------- check
def cmd_check():
    ok = True
    for p in (NIGHT, DAY):
        im = Image.open(p)
        n = len(im.convert("RGB").getcolors())
        good = im.size == (W, H) and n <= 48
        ok &= good
        print(os.path.basename(p), im.size, n, "renk", "OK" if good else "HATA")
    for p, rect in ((FIRE, FIRE_RECT), (LANTERN, LANTERN_RECT)):
        im = Image.open(p).convert("RGBA")
        good = im.size == (rect[2] * FRAMES, rect[3])
        alphas = set(im.getchannel("A").tobytes())
        good &= alphas <= {0, 255}
        ok &= good
        print(os.path.basename(p), im.size, "alfa", sorted(alphas), "OK" if good else "HATA")
    sys.exit(0 if ok else 1)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "pixelize" and len(sys.argv) > 2:
        cmd_pixelize(sys.argv[2])
    elif cmd == "day":
        cmd_day()
    elif cmd == "strips":
        cmd_strips()
    elif cmd == "all":
        cmd_day()
        cmd_strips()
    elif cmd == "check":
        cmd_check()
    else:
        print(__doc__)
        sys.exit(2)


if __name__ == "__main__":
    main()
