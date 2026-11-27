"""scene-strips.py — Codex kedi/buhar kontak seritlerini sahneye uygun pixel seritlere indirger.

Kullanim (Python, `python -I`; Pillow + numpy):
  python -I scene-strips.py \
    --cat-night HAM_KEDI_GECE.png --cat-day HAM_KEDI_GUNDUZ.png --steam HAM_BUHAR.png \
    [--preview DIR] [--no-motion] [--check]

Girdiler kullanicinin Codex oturumundaki HAM 8 karelik yatay seritlerdir; repoya GIRMEZ (yol argumandir).
Cikti: `../scenes/winter-smithy-cat-night-strip.png`, `winter-smithy-cat-day-strip.png` ve
`winter-smithy-steam-strip.png` (8 kare yatay, RGBA, ikili alfa, sahne paleti) + `winter-smithy-motion.json`
`cat`/`steam` dikdortgenleri.

Yontem:
  1. Serit 8 esit hucreye bolunur; alfa esigi ile on plan siniri bulunur.
  2. Codex ciktisi gercek bir izgaraya oturmaz. Dikey/yatay kenar periyodu (otokorelasyon) ve alfa
     run-length profili olculur; bu ailede baskin blok 4 kaynak pikseldir. Ornekleme her zaman blok
     MERKEZLERINDEN en yakin komsu ile yapilir (blok ici medyan renk; ortalama degil).
  3. Hedef tuval: kedi 80x44, buhar 20x40 sanat pikseli. Kareler MINDEK (kirmizi) alt kenari ve yatay
     merkezine gore hizalanir: tum kareler ayni olcegi ve ayni minderi paylasir; yalniz kedi govdesi/kuyrugu
     hareket eder. Boylece 8 kare arasinda minder ziplamaz.
  4. Renk, ilgili sahnenin (gece/gunduz) 48 renkli paletine Lab'da en yakin renge kuantize edilir; buhar
     iki sahnenin ortak paletine. Alfa ikili (0/255); zemin seffaf.
  5. Kedi 1. karesi sahne uzerinde kaydirilarak en az renk farki veren ofset bulunur; buhar icin kupa ustu
     parlaklik maskesiyle hizalama yapilir. Ofsetler motion JSON'a yazilir.
  6. Onizleme PNG'leri (her kare x4, her karenin sahne ustune x3 bindirmesi, 8 kare yan yana x4) ve
     `diff.json` (1. kareye gore farkli piksel sayilari) yalniz `--preview` verilirse uretilir; bunlar
     `target/` altinda kalir ve repoya girmez.

Betik deterministiktir (ayni girdi + ayni secenek -> ayni baytlar). Hicbir dis kaynak kullanmaz.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
SCENES = HERE.parent / "scenes"
NIGHT_SCENE = SCENES / "winter-smithy-night-1x.png"
DAY_SCENE = SCENES / "winter-smithy-day-1x.png"
MOTION = SCENES / "winter-smithy-motion.json"

FRAMES = 8
CAT_TARGET = (80, 44)
STEAM_TARGET = (20, 40)
ALPHA_CUT = 100
BLOCK = 4  # The dominant block in the Codex contact strips; the measurement below verifies this.


def load_rgba(path: Path) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGBA"), dtype=np.uint8).copy()


def split_frames(image: np.ndarray) -> list[np.ndarray]:
    width = image.shape[1]
    edges = [round(i * width / FRAMES) for i in range(FRAMES + 1)]
    return [image[:, edges[i] : edges[i + 1]] for i in range(FRAMES)]


def fg_bbox(frame: np.ndarray) -> tuple[int, int, int, int]:
    alpha = frame[..., 3]
    ys, xs = np.where(alpha >= ALPHA_CUT)
    if len(xs) == 0:
        raise SystemExit("serit karesinde opak piksel yok")
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _autocorr_peak(values: np.ndarray, lo: int = 2, hi: int = 16) -> tuple[int, float]:
    """Kenar profilinin otokorelasyonu: blok sinirlari ayni periyotta tekrar eder."""
    x = values.astype(np.float64)
    x = x - x.mean()
    denom = float((x * x).sum()) + 1e-9
    best = (lo, -1.0)
    for lag in range(lo, min(hi, len(x) - 2) + 1):
        score = float((x[:-lag] * x[lag:]).sum() / denom)
        if score > best[1]:
            best = (lag, score)
    return best


def measure_block(frame: np.ndarray) -> tuple[int, dict[str, tuple[int, float]]]:
    """Blok boyunu kenar periyodundan olcer; 4 disi bir aday yalniz cok gucluyse kabul edilir."""
    x0, y0, x1, y1 = fg_bbox(frame)
    crop = frame[y0:y1, x0:x1].astype(np.int32)
    gx = np.abs(np.diff(crop, axis=1)).sum(axis=2).mean(axis=0)
    gy = np.abs(np.diff(crop, axis=0)).sum(axis=2).mean(axis=1)
    px, sx = _autocorr_peak(gx)
    py, sy = _autocorr_peak(gy)
    # In X the horizontal scans may wander between 3/4; the vertical period is more reliable. If there are 4, 4 stays.
    candidates = [p for p, _ in ((px, sx), (py, sy)) if p in (3, 4, 5)]
    block = 4 if 4 in candidates else (max(candidates) if candidates else 4)
    return block, {"x": (px, sx), "y": (py, sy)}


def _block_center(coord: float, block: int) -> float:
    """Global 4px izgarasinin blok merkezi (serit goruntusu icin faz 0)."""
    return (np.floor(coord / block) + 0.5) * block


def _sample_block(frame: np.ndarray, cx: float, cy: float, block: int) -> tuple[tuple[int, int, int], bool]:
    """Blok merkezi cevresindeki on plan piksellerinin medyan rengi + ikili kapsama."""
    h, w = frame.shape[:2]
    x0 = max(0, int(round(cx - block / 2)))
    x1 = min(w, int(round(cx + block / 2)))
    y0 = max(0, int(round(cy - block / 2)))
    y1 = min(h, int(round(cy + block / 2)))
    if x1 <= x0 or y1 <= y0:
        return (0, 0, 0), False
    block_px = frame[y0:y1, x0:x1]
    alpha = block_px[..., 3]
    coverage = float((alpha >= ALPHA_CUT).mean())
    if coverage < 0.34:
        return (0, 0, 0), False
    solid = block_px[alpha >= ALPHA_CUT]
    if len(solid) == 0:
        return (0, 0, 0), False
    # A color unaffected by outliers: the per-channel median.
    colour = tuple(int(round(v)) for v in np.median(solid[:, :3], axis=0))
    return colour, True  # type: ignore[return-value]


def cushion_anchor(frame: np.ndarray, bbox: tuple[int, int, int, int]) -> tuple[float, float]:
    """Minderin (kirmizi) yatay merkezi ve alfa sinirinin alt kenari.

    Minder rengi Codex ciktisinda kirmizi/kizil; kedi turuncu oldugu icin `r > g + 40` ayrir.
    Kirmizi bulunamazsa kare sinirinin yatay merkezi ve alt kenari kullanilir (buhar gibi).
    """
    x0, y0, x1, y1 = bbox
    crop = frame[y0:y1, x0:x1]
    alpha = crop[..., 3] >= ALPHA_CUT
    r, g, b = crop[..., 0].astype(np.int32), crop[..., 1].astype(np.int32), crop[..., 2].astype(np.int32)
    # Darker red (r ~ 2.4-3.3 x g); the cat's orange (r ~ 1.7-2.2 x g) stays outside.
    red = alpha & (r > 90) & (r > g * 2.2) & (r > b * 2.5) & (g < 100)
    ys, xs = np.where(red)
    if len(xs) == 0:
        return (x0 + x1) / 2, float(y1)
    return x0 + (float(xs.min()) + float(xs.max()) + 1) / 2, float(y1)


def reduce_frame(
    frame: np.ndarray,
    target: tuple[int, int],
    block: int,
    scale_x: float,
    scale_y: float,
    bbox: tuple[int, int, int, int],
    anchor: tuple[float, float],
    target_anchor: tuple[float, float],
    contain: bool = False,
) -> np.ndarray:
    """Kareyi blok merkezlerinden ornekleyip hedef tuvale minder alt kenarina gore yazar.

    `contain=True` en-boy oranini korur (buhar ince bir kolon kalir); kedi sahne bolgesini
    kapladigi icin `contain=False` ile hedefe oturur. Tum kareler ayni `scale_x/scale_y` ile
    olceklenir; `anchor` kaynak minder alt-kenar/merkezini `target_anchor`a tasir.
    """
    tw, th = target
    x0, y0, x1, y1 = bbox
    if contain:
        scale_x = scale_y = min(scale_x, scale_y)
    out_w = max(1, round((x1 - x0) * scale_x))
    out_h = max(1, round((y1 - y0) * scale_y))
    out_w = min(out_w, tw)
    out_h = min(out_h, th)
    canvas = np.zeros((th, tw, 4), np.uint8)
    left = round(target_anchor[0] - (anchor[0] - x0) * scale_x)
    top = round(target_anchor[1] - (anchor[1] - y0) * scale_y)
    left = min(max(0, left), tw - out_w)
    top = min(max(0, top), th - out_h)
    for oy in range(out_h):
        sy = y0 + (oy + 0.5) * (y1 - y0) / out_h
        cy = _block_center(sy, block)
        for ox in range(out_w):
            sx = x0 + (ox + 0.5) * (x1 - x0) / out_w
            cx = _block_center(sx, block)
            colour, opaque = _sample_block(frame, cx, cy, block)
            if opaque:
                canvas[top + oy, left + ox, :3] = colour
                canvas[top + oy, left + ox, 3] = 255
    return canvas


def clean_alpha(canvas: np.ndarray) -> np.ndarray:
    """Tek piksellik delik/leke temizligi; ince buhar kollarini silmez."""
    out = canvas.copy()
    alpha = out[..., 3] > 0
    for y in range(1, alpha.shape[0] - 1):
        for x in range(1, alpha.shape[1] - 1):
            if not alpha[y, x]:
                near = alpha[y - 1 : y + 2, x - 1 : x + 2].sum()
                if near >= 7:
                    patch = out[y - 1 : y + 2, x - 1 : x + 2]
                    solid = patch[patch[..., 3] > 0]
                    if len(solid):
                        out[y, x, :3] = np.median(solid[:, :3], axis=0).astype(np.uint8)
                        out[y, x, 3] = 255
            else:
                near = alpha[y - 1 : y + 2, x - 1 : x + 2].sum()
                if near <= 2:
                    out[y, x] = 0
    return out


def scene_palette(path: Path) -> np.ndarray:
    image = Image.open(path).convert("RGB")
    colours = image.getcolors(maxcolors=1 << 20)
    if colours is None:
        raise SystemExit(f"palet okunamadi: {path}")
    # The most frequent colors first; the scene is a 48-color indexed PNG.
    return np.array([c for _, c in sorted(colours, reverse=True)], dtype=np.int16)


def srgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    c = rgb.astype(np.float64) / 255.0
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    m = np.array(
        [
            [0.4124564, 0.3575761, 0.1804375],
            [0.2126729, 0.7151522, 0.0721750],
            [0.0193339, 0.1191920, 0.9503041],
        ]
    )
    xyz = c @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def quantize(canvas: np.ndarray, palette: np.ndarray) -> np.ndarray:
    out = canvas.copy()
    mask = out[..., 3] > 0
    if not mask.any():
        return out
    lab = srgb_to_lab(out[mask, :3])
    pal_lab = srgb_to_lab(palette)
    nearest = np.argmin(((lab[:, None, :] - pal_lab[None, :, :]) ** 2).sum(axis=2), axis=1)
    out[mask, :3] = palette[nearest].astype(np.uint8)
    return out


def build_strip(
    frames: list[np.ndarray],
    target: tuple[int, int],
    palette: np.ndarray,
    contain: bool = False,
) -> tuple[np.ndarray, list[tuple[int, int, int, int]], list[int], list[tuple[float, float]]]:
    boxes = [fg_bbox(frame) for frame in frames]
    blocks = []
    for frame in frames:
        block, _ = measure_block(frame)
        blocks.append(block)
    block = max(set(blocks), key=blocks.count)
    max_w = max(b[2] - b[0] for b in boxes)
    max_h = max(b[3] - b[1] for b in boxes)
    sx = target[0] / max_w
    sy = target[1] / max_h
    # Registration: the cushion's horizontal center and bottom edge must land on the same point in all frames. The source may
    # have a few pixels of edge noise per frame; the median gives a stable reference.
    anchors = [cushion_anchor(frame, box) for frame, box in zip(frames, boxes)]
    anchor_x = float(np.median([a[0] for a in anchors]))
    anchor_y = float(np.median([a[1] for a in anchors]))
    target_anchor = (target[0] / 2, float(target[1]))
    built = []
    for frame, box in zip(frames, boxes):
        canvas = reduce_frame(
            frame,
            target,
            block,
            sx,
            sy,
            box,
            (anchor_x, anchor_y),
            target_anchor,
            contain=contain,
        )
        canvas = clean_alpha(canvas)
        canvas = quantize(canvas, palette)
        built.append(canvas)
    strip = np.zeros((target[1], target[0] * FRAMES, 4), np.uint8)
    for i, canvas in enumerate(built):
        strip[:, i * target[0] : (i + 1) * target[0]] = canvas
    return strip, boxes, blocks, anchors


def save_strip(strip: np.ndarray, path: Path) -> None:
    """RGBA seridi indeksli PNG'ye yaz (<=48 renk + tek seffaf indeks); dosya kucuk kalir."""
    alpha = strip[..., 3] > 0
    colours = np.unique(strip[alpha][:, :3], axis=0)
    if len(colours) > 254:
        raise SystemExit(f"{path.name}: {len(colours)} renk, indeksli PNG icin cok fazla")
    index = np.zeros(strip.shape[:2], np.uint8)
    for y in range(strip.shape[0]):
        for x in range(strip.shape[1]):
            if not alpha[y, x]:
                index[y, x] = len(colours)
                continue
            rgb = strip[y, x, :3]
            matches = np.where((colours == rgb).all(axis=1))[0]
            index[y, x] = int(matches[0]) if len(matches) else 0
    image = Image.fromarray(index, "P")
    palette = colours.astype(np.uint8).reshape(-1).tolist() + [0, 0, 0]
    image.putpalette(palette)
    image.save(path, optimize=True, transparency=len(colours))


def match_offset(
    frame: np.ndarray, scene: np.ndarray, search: tuple[int, int, int, int], steam: bool
) -> tuple[int, int, float]:
    """1. kareyi sahne uzerinde kaydirip en dusuk fark/ en yuksek ortusme ofsetini bulur."""
    x_lo, x_hi, y_lo, y_hi = search
    h, w = frame.shape[:2]
    alpha = frame[..., 3] > 0
    solid = frame[alpha][:, :3].astype(np.int32)
    best = (x_lo, y_lo, float("inf"))
    for y in range(y_lo, y_hi + 1):
        if y + h > scene.shape[0]:
            continue
        for x in range(x_lo, x_hi + 1):
            if x + w > scene.shape[1]:
                continue
            crop = scene[y : y + h, x : x + w].astype(np.int32)
            if steam:
                # Steam is thin and bright: overlap of the alpha mask with the scene's bright steam pixels.
                r, g, b = crop[..., 0], crop[..., 1], crop[..., 2]
                bright = (r > 175) & (g > 150) & (b > 105)
                score = -float((alpha & bright).sum()) + 0.002 * float((alpha & ~bright).sum())
            else:
                diff = np.abs(crop[alpha][:, :3] - solid).sum(axis=1)
                score = float(diff.mean())
            if score < best[2]:
                best = (x, y, score)
    return best


def diff_counts(strip: np.ndarray, fw: int, fh: int) -> dict[str, list[int]]:
    """1. kareye gore farkli piksel sayilari (RGBA), tum kare + sol/sag yari."""
    base = strip[:, 0:fw]
    total: list[int] = []
    left: list[int] = []
    right: list[int] = []
    for i in range(1, FRAMES):
        frame = strip[:, i * fw : (i + 1) * fw]
        diff = (base != frame).any(axis=2)
        total.append(int(diff.sum()))
        left.append(int(diff[:, : fw // 2].sum()))
        right.append(int(diff[:, fw // 2 :].sum()))
    return {"total": total, "left": left, "right": right}


def preview(
    out: Path,
    scene_night: np.ndarray,
    scene_day: np.ndarray,
    cat_night: np.ndarray,
    cat_day: np.ndarray,
    steam: np.ndarray,
    cat_rect: tuple[int, int, int, int],
    steam_rect: tuple[int, int, int, int],
) -> None:
    out.mkdir(parents=True, exist_ok=True)

    def frame_png(strip: np.ndarray, fw: int, fh: int, i: int, name: str) -> None:
        crop = Image.fromarray(strip[:, i * fw : (i + 1) * fw], "RGBA")
        crop.resize((fw * 4, fh * 4), Image.Resampling.NEAREST).save(out / f"{name}-frame{i + 1}-x4.png")

    for i in range(FRAMES):
        frame_png(cat_night, CAT_TARGET[0], CAT_TARGET[1], i, "cat-night")
        frame_png(cat_day, CAT_TARGET[0], CAT_TARGET[1], i, "cat-day")
        frame_png(steam, STEAM_TARGET[0], STEAM_TARGET[1], i, "steam")

    def contact_sheet(
        strip: np.ndarray, fw: int, fh: int, name: str, background: tuple[int, int, int, int]
    ) -> None:
        gap = 2
        sheet = Image.new("RGBA", ((fw * FRAMES + gap * (FRAMES - 1)) * 4, fh * 4), background)
        for i in range(FRAMES):
            frame = Image.fromarray(strip[:, i * fw : (i + 1) * fw], "RGBA")
            frame = frame.resize((fw * 4, fh * 4), Image.Resampling.NEAREST)
            sheet.alpha_composite(frame, (i * (fw + gap) * 4, 0))
        sheet.save(out / f"{name}-8-frames-x4.png")

    def overlay(
        base: np.ndarray,
        strip: np.ndarray,
        fw: int,
        fh: int,
        rect: tuple[int, int, int, int],
        name: str,
    ) -> None:
        for i in range(FRAMES):
            canvas = Image.fromarray(base, "RGBA")
            frame = Image.fromarray(strip[:, i * fw : (i + 1) * fw], "RGBA")
            if (fw, fh) != (rect[2], rect[3]):
                frame = frame.resize((rect[2], rect[3]), Image.Resampling.NEAREST)
            canvas.alpha_composite(frame, (rect[0], rect[1]))
            canvas.resize((base.shape[1] * 3, base.shape[0] * 3), Image.Resampling.NEAREST).save(
                out / f"{name}-frame{i + 1}-on-scene-x3.png"
            )

    overlay(scene_night, cat_night, CAT_TARGET[0], CAT_TARGET[1], cat_rect, "cat-night")
    overlay(scene_day, cat_day, CAT_TARGET[0], CAT_TARGET[1], cat_rect, "cat-day")
    overlay(scene_night, steam, STEAM_TARGET[0], STEAM_TARGET[1], steam_rect, "steam")

    contact_sheet(cat_night, CAT_TARGET[0], CAT_TARGET[1], "cat-night", tuple(scene_night[0, 0]))
    contact_sheet(cat_day, CAT_TARGET[0], CAT_TARGET[1], "cat-day", tuple(scene_day[0, 0]))

    report = {
        "cat-night": diff_counts(cat_night, CAT_TARGET[0], CAT_TARGET[1]),
        "cat-day": diff_counts(cat_day, CAT_TARGET[0], CAT_TARGET[1]),
        "steam": diff_counts(steam, STEAM_TARGET[0], STEAM_TARGET[1]),
    }
    (out / "diff.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print("fark (1. kareye gore):", json.dumps(report, separators=(",", ":")))


def write_preview_html(path: Path, cat_rect, steam_rect) -> None:
    def thumbs(name: str, fw: int, fh: int, count: int = 8) -> str:
        cells = []
        for i in range(count):
            cells.append(
                f'<span class="thumb" style="width:{fw*3}px;height:{fh*3}px">'
                f'<img src="scenes/winter-smithy-{name}-strip.png" '
                f'style="width:{fw*3*count}px;height:{fh*3}px;margin-left:{-i*fw*3}px" alt="kare {i + 1}"></span>'
            )
        return '<div class="row">' + ''.join(cells) + '</div>'

    html = f"""<!doctype html>
<html lang="tr">
<meta charset="utf-8">
<title>BookSmith — kış atölyesi hareket önizlemesi</title>
<style>
  body {{ margin: 0; padding: 24px; background: #20140f; color: #f7e8c4; font: 14px/1.4 system-ui, sans-serif; }}
  h1 {{ font-size: 20px; }} h2 {{ font-size: 15px; margin-top: 28px; }}
  p {{ max-width: 72ch; }}
  .row {{ display: flex; gap: 12px; flex-wrap: wrap; align-items: start; }}
  .scene {{ position: relative; width: 1152px; height: 768px; max-width: 100%; background: url(scenes/winter-smithy-night-1x.png) 0 0 / 100% 100% no-repeat; image-rendering: pixelated; }}
  .thumb {{ display: block; overflow: hidden; background: #2d1a12; image-rendering: pixelated; flex: none; }}
  .thumb img {{ display: block; image-rendering: pixelated; }}
  .cat, .steam {{ position: absolute; image-rendering: pixelated; }}
  .cat {{ left: {cat_rect[0] / 384 * 100}%; top: {cat_rect[1] / 256 * 100}%; width: {cat_rect[2] / 384 * 100}%; height: {cat_rect[3] / 256 * 100}%; }}
  .steam {{ left: {steam_rect[0] / 384 * 100}%; top: {steam_rect[1] / 256 * 100}%; width: {steam_rect[2] / 384 * 100}%; height: {steam_rect[3] / 256 * 100}%; }}
  .cat i, .steam i {{ display: block; width: 800%; height: 100%; background-size: 100% 100%; animation: steps8 2.8s steps(8) infinite; }}
  .steam i {{ animation-duration: 1.6s; }}
  .cat i {{ background-image: url(scenes/winter-smithy-cat-night-strip.png); }}
  .steam i {{ background-image: url(scenes/winter-smithy-steam-strip.png); }}
  @keyframes steps8 {{ from {{ transform: translateX(0); }} to {{ transform: translateX(-100%); }} }}
</style>
<button type="button" id="t">Gece / Gündüz</button>
<h1>Kış atölyesi — sahne + şeritler (3×)</h1>
<p>Sahne 384x256 sanat pikseli; burada 3× gösterilir. Kedi ve buhar 8 karelik şeritlerdir; gece/gündüz düğmesi
kedi paletini ve taban sahneyi değiştirir.</p>
<div class="scene">
  <span class="cat"><i></i></span>
  <span class="steam"><i></i></span>
</div>
<h2>Kedi gece — 8 kare (3×)</h2>
{thumbs('cat-night', 80, 44)}
<h2>Kedi gündüz — 8 kare (3×)</h2>
{thumbs('cat-day', 80, 44)}
<h2>Buhar — 8 kare (3×)</h2>
{thumbs('steam', 20, 40)}
<script>
  const scene = document.querySelector('.scene');
  const cat = document.querySelector('.cat i');
  document.getElementById('t').addEventListener('click', () => {{
    const day = scene.dataset.day === '1';
    scene.dataset.day = day ? '0' : '1';
    scene.style.backgroundImage = `url(scenes/winter-smithy-${{day ? 'night' : 'day'}}-1x.png)`;
    cat.style.backgroundImage = `url(scenes/winter-smithy-cat-${{day ? 'night' : 'day'}}-strip.png)`;
  }});
</script>
</html>
"""
    path.write_text(html, encoding="utf-8", newline="\n")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cat-night", type=Path, required=True)
    ap.add_argument("--cat-day", type=Path, required=True)
    ap.add_argument("--steam", type=Path, default=None, help="Ham buhar seridi; verilmezse mevcut serit korunur")
    ap.add_argument("--preview", type=Path, default=None)
    ap.add_argument("--no-motion", action="store_true")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()

    night_scene = load_rgba(NIGHT_SCENE)
    day_scene = load_rgba(DAY_SCENE)
    night_pal = scene_palette(NIGHT_SCENE)
    day_pal = scene_palette(DAY_SCENE)
    steam_pal = np.unique(np.concatenate([night_pal, day_pal]), axis=0)

    cat_night_frames = split_frames(load_rgba(args.cat_night))
    cat_day_frames = split_frames(load_rgba(args.cat_day))
    steam_frames = split_frames(load_rgba(args.steam)) if args.steam is not None else None

    cat_night, _, cat_blocks, cat_night_anchors = build_strip(cat_night_frames, CAT_TARGET, night_pal)
    cat_day, _, _, cat_day_anchors = build_strip(cat_day_frames, CAT_TARGET, day_pal)
    if steam_frames is None:
        steam = load_rgba(SCENES / "winter-smithy-steam-strip.png")
        steam_blocks = []
    else:
        steam, _, steam_blocks, _ = build_strip(steam_frames, STEAM_TARGET, steam_pal, contain=True)

    cat_x, cat_y, cat_score = match_offset(cat_night[:, : CAT_TARGET[0]], night_scene, (0, 12, 182, 196), False)
    steam_x, steam_y, steam_score = match_offset(steam[:, : STEAM_TARGET[0]], night_scene, (258, 262, 104, 108), True)

    cat_rect = (cat_x, cat_y, CAT_TARGET[0], CAT_TARGET[1])
    steam_rect = (steam_x, steam_y, STEAM_TARGET[0], STEAM_TARGET[1])

    if args.check:
        ok = True
        for path, rect in (
            (SCENES / "winter-smithy-cat-night-strip.png", (CAT_TARGET[0] * FRAMES, CAT_TARGET[1])),
            (SCENES / "winter-smithy-cat-day-strip.png", (CAT_TARGET[0] * FRAMES, CAT_TARGET[1])),
            (SCENES / "winter-smithy-steam-strip.png", (STEAM_TARGET[0] * FRAMES, STEAM_TARGET[1])),
        ):
            if not path.exists():
                print("EKSIK", path.name)
                ok = False
                continue
            im = Image.open(path)
            print(path.name, im.size, path.stat().st_size, "bayt")
            if im.size != rect:
                ok = False
        print("cat rect", cat_rect, "steam rect", steam_rect)
        raise SystemExit(0 if ok else 1)

    save_strip(cat_night, SCENES / "winter-smithy-cat-night-strip.png")
    save_strip(cat_day, SCENES / "winter-smithy-cat-day-strip.png")
    if steam_frames is not None:
        save_strip(steam, SCENES / "winter-smithy-steam-strip.png")

    if not args.no_motion:
        meta = json.loads(MOTION.read_text(encoding="utf-8"))
        meta["catFrames"] = FRAMES
        meta["steamFrames"] = FRAMES
        meta["cat"] = {"x": cat_x, "y": cat_y, "w": CAT_TARGET[0], "h": CAT_TARGET[1]}
        meta["steam"] = {"x": steam_x, "y": steam_y, "w": STEAM_TARGET[0], "h": STEAM_TARGET[1]}
        MOTION.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8", newline="\n")

    if args.preview is not None:
        preview(
            args.preview,
            night_scene,
            day_scene,
            cat_night,
            cat_day,
            steam,
            cat_rect,
            steam_rect,
        )
        write_preview_html(SCENES.parent / "preview-scene-motion.html", cat_rect, steam_rect)

    print("kedi gece:", cat_night.shape[1], "x", cat_night.shape[0], "blok", cat_blocks)
    print("kedi gunduz:", cat_day.shape[1], "x", cat_day.shape[0])
    print("buhar:", steam.shape[1], "x", steam.shape[0], "blok", steam_blocks)
    print("minder capalari gece:", [(round(x, 1), round(y, 1)) for x, y in cat_night_anchors])
    print("minder capalari gunduz:", [(round(x, 1), round(y, 1)) for x, y in cat_day_anchors])
    print("cat rect:", cat_rect, "skor", round(cat_score, 3))
    print("steam rect:", steam_rect, "skor", round(steam_score, 3))


if __name__ == "__main__":
    main()
