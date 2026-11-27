#!/usr/bin/env python3
"""Build the BookSmith app-icon sources with hard pixel-art edges.

The 64px pixel-art master is stored as a 66x66 image: a 64px canvas plus a
one-pixel transparent bleed. We crop the central 64x64 and upscale it exactly
16x with NEAREST so every source pixel becomes a hard 16x16 block. The result
is fed to `pnpm tauri icon`, which derives the platform icon set.

`--set` also writes the desktop icons under src-tauri/icons. Tauri's generator
resamples the small sizes with a smooth filter (the 32px PNG came out with 584
colours against 17 in the native art), so the 16/24/32/48/64/128/256 sizes and
the multi-size ICO are rebuilt here with NEAREST / the native 32px art.

Usage:
    python -I scripts/icons/make-app-icon.py
    python -I scripts/icons/make-app-icon.py --set

The default 1024 output is target/app-icon-1024.png, a build input
(gitignored), not a tracked asset.
"""

import io
import struct
from argparse import ArgumentParser
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE = ROOT / "docs/design/identity/art-v2/scenes/app-icon-64-t.png"
DEFAULT_SOURCE32 = ROOT / "docs/design/identity/art-v2/scenes/app-icon-32-t.png"
DEFAULT_OUTPUT = ROOT / "target/app-icon-1024.png"
DEFAULT_ICONS_DIR = ROOT / "src-tauri/icons"
MASTER_SIZE = 64
SCALE = 16
ICO_SIZES = (16, 24, 32, 48, 64, 256)


def crop_master(path: Path, size: int) -> Image.Image:
    with Image.open(path) as opened:
        image = opened.convert("RGBA")
    if image.width < size or image.height < size:
        raise SystemExit(f"{path} must be at least {size}x{size}, got {image.size}")
    left = (image.width - size) // 2
    top = (image.height - size) // 2
    return image.crop((left, top, left + size, top + size))


def resize(image: Image.Image, size: int) -> Image.Image:
    return image.resize((size, size), Image.Resampling.NEAREST)


def write_ico(images: list[tuple[int, Image.Image]], path: Path) -> None:
    blobs: list[tuple[int, bytes]] = []
    for size, image in images:
        buffer = io.BytesIO()
        image.save(buffer, format="PNG", optimize=True)
        blobs.append((size, buffer.getvalue()))

    header = struct.pack("<HHH", 0, 1, len(blobs))
    offset = 6 + 16 * len(blobs)
    entries = bytearray()
    payload = bytearray()
    for size, blob in blobs:
        dimension = 0 if size >= 256 else size
        entries += struct.pack(
            "<BBBBHHII", dimension, dimension, 0, 0, 1, 32, len(blob), offset
        )
        offset += len(blob)
        payload += blob
    path.write_bytes(header + bytes(entries) + bytes(payload))


def write_desktop_set(source64: Path, source32: Path, icons_dir: Path) -> None:
    master64 = crop_master(source64, MASTER_SIZE)
    master32 = crop_master(source32, 32)

    sizes = {
        32: master32,
        64: master64,
        128: resize(master64, 128),
        256: resize(master64, 256),
        1024: resize(master64, 1024),
    }
    names = {
        32: "32x32.png",
        64: "64x64.png",
        128: "128x128.png",
        256: "128x128@2x.png",
        1024: "icon.png",
    }
    icons_dir.mkdir(parents=True, exist_ok=True)
    for size, image in sizes.items():
        image.save(icons_dir / names[size], format="PNG", optimize=True)
        print(f"{names[size]}: {image.size[0]}x{image.size[1]}")

    ico_images = [
        (16, resize(master32, 16)),
        (24, resize(master32, 24)),
        (32, master32),
        (48, resize(master64, 48)),
        (64, master64),
        (256, resize(master64, 256)),
    ]
    write_ico(ico_images, icons_dir / "icon.ico")
    print(f"icon.ico: {', '.join(str(size) for size in ICO_SIZES)}")


def main() -> None:
    parser = ArgumentParser(description="Make the BookSmith app-icon sources.")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--source32", type=Path, default=DEFAULT_SOURCE32)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--icons-dir", type=Path, default=DEFAULT_ICONS_DIR)
    parser.add_argument(
        "--set",
        action="store_true",
        help="also write the crisp desktop PNGs and multi-size ICO",
    )
    args = parser.parse_args()

    master = crop_master(args.source, MASTER_SIZE)
    icon = resize(master, MASTER_SIZE * SCALE)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    icon.save(args.output, format="PNG")
    print(f"{args.source.name} -> crop {master.size} -> {icon.size}: {args.output}")

    if args.set:
        write_desktop_set(args.source, args.source32, args.icons_dir)


if __name__ == "__main__":
    main()
