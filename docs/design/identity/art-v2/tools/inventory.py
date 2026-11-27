"""art-v2 envanteri: her PNG icin manifest.json kaydi ve ozet istatistik.

Kullanim:  python -I tools/inventory.py
Cikti:     ../manifest.json (art-v2/manifest.json) ve stdout ozeti.
Yollar betigin konumundan goreli hesaplanir; mutlak yol yazilmaz.
sheet*.png (gozden gecirme sayfasinin ekran goruntusu) varlik degildir, envantere girmez.
"""
import hashlib
import json
import re
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
BIG_BYTES = 500 * 1024
# Reader icon family (grid source tools/reader-icons.mjs; the `I.<name> = ...` lines)
READER_ICONS = set(re.findall(r"^I\.(\w+) =", (ROOT / "tools" / "reader-icons.mjs").read_text(encoding="utf-8"), re.M))
# Reader icon that comes only from a Codex grid (`CODEX_ONLY`).
READER_ICONS.add("leave-note")

# role by the generator names in src/assets.mjs (prefix -> role). Order matters: longer prefixes first.
SPRITE_ROLES = [
    ("label-hover-", "book label plate, hover (9-slice piece)"),
    ("label-", "book label plate (9-slice piece)"),
    ("btn-hover-", "button, hover (9-slice piece)"),
    ("btn-", "button (9-slice piece)"),
    ("frame-", "window frame (9-slice piece)"),
    ("welcome-frame-", "welcome scene frame (9-slice piece)"),
    ("stitch-", "leather stitch ring (9-slice piece)"),
    ("trough-", "progress trough"),
    ("ramp-", "progress fill ramp"),
    ("badge-s", "badge, small (7x7)"),
    ("badge", "badge (9x9)"),
    ("plus", "plus icon (7x7)"),
    ("plaque-w-", "nav plaque, wide (86x22), state from name"),
    ("plaque-n-", "nav plaque, narrow (30x26), state from name"),
    ("sign-w", "hanging sign, wide (90x68)"),
    ("sign-n", "hanging sign, narrow (38x46)"),
    ("wall", "back wall texture (tile)"),
    ("chrome", "chrome texture (tile)"),
    ("leather", "leather texture (tile)"),
    ("board", "shelf board texture (tile)"),
    ("parch", "parchment texture (tile)"),
    ("gutter-l", "shelf end props, left gutter (repeat-y)"),
    ("gutter-r", "shelf end props, right gutter (repeat-y)"),
    ("cshadow", "cover contact shadow"),
    ("fmt-", "format badge (11x11)"),
    ("rail-s", "sidebar decor rail, short"),
    ("rail", "sidebar decor rail"),
    ("glow-s", "light glow, sidebar lantern (lamps pack, 30x30, tools/build-lamp-glow.mjs)"),
    ("glow-l", "light glow, left lantern"),
    ("glow-r", "light glow, right lantern"),
    ("cover-skin", "book cover skin overlay (W4.1, 40x60 transparent: spine, brass corners, emboss lines, inner frame)"),
    ("ember-", "stats heat-map ember strip (W3.2): 7 frames, level 0-4, size from name"),
    ("menu-", "context/popup menu icon (P-A, 12x12, tools/menu-icons.mjs)"),
    ("seal-", "About-page seal medallion (P-E, 24x24, tools/seal-icons.mjs)"),
    ("icon-back", "back arrow icon (16x16)"),
    ("lantern", "lantern (corner)"),
]

PROPS_A = {"candle", "fern", "bookends", "owl", "catsleep", "hourglass", "lantern", "mug"}
PROPS_B = {"anvil", "vase", "catsit", "candle2", "globe", "scrolls", "ship", "ivy"}
SCHED_PROPS = {"candle2", "owl", "ship", "fern", "catsleep", "globe"}  # src/assets.mjs SCHED
DECOR_USED = {"keys", "lantern", "herbs"}                              # src/assets.mjs railDecor
SCENES = {
    "diorama-library-night-1x": ("night", "diorama, library night (right column)", "prompt-diorama-library-night.txt"),
    "library-day2-1x": ("day", "diorama, library day (right column)", "p-day2.txt"),
    "reader-strip-night-1x": ("night", "reader scene strip (left)", "prompt-reader-strip-night.txt"),
    "reader-strip-day-1x": ("day", "reader scene strip, day (left)", "see e-demirhane-scenes/prompts"),
    "empty-library-night-1x": ("night", "empty-library scene, night (invitation)", "see e-demirhane-scenes/prompts"),
    "empty-library-day-1x": ("day", "empty-library scene, day (invitation)", "see e-demirhane-scenes/prompts"),
    "app-icon-32-t": ("common", "app icon 32, transparent variant", "prompt-app-icon.txt"),
    "app-icon-64-t": ("common", "app icon 64, transparent variant", "prompt-app-icon.txt"),
    # Codex 8-frame cat/steam contact strips -> scene strips.
    "winter-smithy-cat-night-strip": ("night", "cat + cushion motion strip, 8 frames (80x44 each)", "scene-strips.py"),
    "winter-smithy-cat-day-strip": ("day", "cat + cushion motion strip, day palette, 8 frames (80x44 each)", "scene-strips.py"),
    "winter-smithy-steam-strip": ("common", "mug steam motion strip, 8 frames (20x40 each), both themes", "scene-strips.py"),
}


def sprite_role(name):
    if name.startswith("icon-"):
        if name[5:] in READER_ICONS:
            return f"reader icon {name[5:]} (16x16, reader-icons.mjs)"
        return f"icon {name[5:]} (16x16, ICONS2)" if name != "icon-back" else "back arrow icon (16x16)"
    for prefix, role in SPRITE_ROLES:
        if name == prefix or name.startswith(prefix):
            return role
    return "unknown"


def classify(rel):
    """rel: art-v2 altina gore posix yolu. Doner: (theme, category, role, source, prompt)."""
    parts = rel.split("/")
    name = parts[-1][:-4]
    top = parts[0]
    if top in ("night", "day"):
        if name.startswith("icon-") and name != "icon-back" or name.startswith("ember-") or name.startswith("menu-") or name.startswith("seal-") or name == "cover-skin" or name == "glow-s" or (top == "day" and name.startswith("glow-")):
            src = "hand-drawn script"  # src/icons2.mjs / tools/reader-icons.mjs: hand-written 16x16 text grids
            if name == "icon-leave-note" or name.startswith("welcome-frame-"):
                src = "codex+pixelize"  # codex-icons.py --leave-note
        else:
            src = "procedural"        # src/tex.mjs, src/assets.mjs (drawing functions)
        return top, top, sprite_role(name), src, None
    if top == "common":
        sub = parts[1]
        if sub == "props":
            prompt = "p-propsA.txt" if name in PROPS_A else "p-propsB.txt" if name in PROPS_B else None
            role = (f"gutter prop (SCHED)" if name in SCHED_PROPS
                    else "prop, not referenced in F src (spare)")
            return "common", "common/props", role, "codex+pixelize", prompt
        if sub == "decor":
            role = ("decor, hung on rail (railDecor/railMini)" if name in DECOR_USED
                    else "decor, not referenced in F src (spare)")
            return "common", "common/decor", role, "codex+pixelize", "p-decor.txt"
        if sub == "codex":
            if name == "sign-wide-iron":
                role = "hanging sign plate source (signWide, corner/edge slices)"
            elif name == "icon-b":
                role = "app icon source (sign icon32)"
            elif name.startswith("sign-"):
                role = "hanging sign plate variant, not referenced in F src (spare)"
            else:
                role = "icon variant, not referenced in F src (spare)"
            prompt = "p-signs.txt" if name.startswith("sign-") else "p-icon.txt"
            return "common", "common/codex", role, "codex+pixelize", prompt
    if top == "covers":
        spare = len(parts) > 2 and parts[1] == "spare"
        cls = name.rsplit("-", 1)[0]
        prompt = f"p-{cls}.txt"
        if cls == "smithy":
            # leather-bound smithy covers (Codex, 2 contact sheets of 8)
            return "common", "covers", "book cover, smithy leather-bound front (40x60)", "codex+pixelize", "prompt-smithy-covers.txt"
        if spare:
            return "common", "covers/spare", f"book cover, {cls} (spare, not referenced in F)", "codex+pixelize", prompt
        return "common", "covers", f"book cover, {cls} (40x60)", "codex+pixelize", prompt
    if top == "scenes":
        theme, role, prompt = SCENES.get(name, ("common", "unknown", None))
        return theme, "scenes", role, "codex+pixelize", prompt
    if top == "unclassified":
        theme = parts[1]
        return theme, f"unclassified/{theme}", "unknown (not produced by src/assets.mjs; origin unclear)", "unknown", None
    return "common", "other", "unknown", "unknown", None


def analyse(path):
    im = Image.open(path)
    rgba = im.convert("RGBA")
    w, h = im.size
    alpha_hist = rgba.getchannel("A").histogram()
    partial = sum(alpha_hist[1:255]) > 0
    flat = rgba.get_flattened_data() if hasattr(rgba, "get_flattened_data") else rgba.getdata()
    colours = {(r, g, b) for (r, g, b, a) in flat if a > 0}
    return w, h, len(colours), partial


def main():
    entries = []
    for p in sorted(ROOT.rglob("*.png")):
        rel = p.relative_to(ROOT).as_posix()
        if p.name.startswith("sheet") or rel.startswith("tools/"):
            continue
        theme, category, role, source, prompt = classify(rel)
        w, h, ncol, partial = analyse(p)
        entries.append({
            "path": rel,
            "category": category,
            "theme": theme,
            "role": role,
            "width": w,
            "height": h,
            "unique_colors": ncol,
            "has_partial_alpha": partial,
            "source": source,
            "prompt": prompt,
            "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
            "bytes": p.stat().st_size,
        })
    (ROOT / "manifest.json").write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    total = sum(e["bytes"] for e in entries)
    print(f"PNG entries: {len(entries)}")
    print(f"Total bytes: {total} ({total / 1024 / 1024:.3f} MiB, {total / 1e6:.3f} MB)")
    by_cat = {}
    for e in entries:
        by_cat.setdefault(e["category"], []).append(e)
    for cat, items in sorted(by_cat.items()):
        print(f"  {cat}: {len(items)} files, {sum(i['bytes'] for i in items) / 1024:.1f} KiB")
    by_theme = {}
    for e in entries:
        by_theme[e["theme"]] = by_theme.get(e["theme"], 0) + 1
    print(f"By theme: {by_theme}")
    print("Partial alpha:", [e["path"] for e in entries if e["has_partial_alpha"]])
    print("Over 500 KiB:", [(e["path"], e["bytes"]) for e in entries if e["bytes"] > BIG_BYTES])
    print("Role unknown:", [e["path"] for e in entries if e["role"].startswith("unknown")])
    print("Source unknown:", [e["path"] for e in entries if e["source"] == "unknown"])
    print("No prompt (procedural or unclassified):", sum(1 for e in entries if e["prompt"] is None))
    night = {Path(e["path"]).name for e in entries if e["category"] == "night"}
    day = {Path(e["path"]).name for e in entries if e["category"] == "day"}
    print("Night without day twin:", sorted(night - day))
    print("Day without night twin:", sorted(day - night))
    print("Max unique colours:", max(e["unique_colors"] for e in entries))
    print("Non-integer sizes:", [e["path"] for e in entries if not (isinstance(e["width"], int) and isinstance(e["height"], int))])


if __name__ == "__main__":
    main()
