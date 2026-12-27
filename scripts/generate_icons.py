"""Generate WolfMedia dual-theme icons (.png & .ico) from the official WMS wolf base + 3 soundwave bars."""

from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw


def _lerp_rgb(
    c1: tuple[int, int, int], c2: tuple[int, int, int], t: float
) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        int(round(c1[0] + (c2[0] - c1[0]) * t)),
        int(round(c1[1] + (c2[1] - c1[1]) * t)),
        int(round(c1[2] + (c2[2] - c1[2]) * t)),
    )


def _recolor_to_crimson_wheat(base: Image.Image) -> Image.Image:
    """Remap the WMS espresso/amber wolf cleanly to obsidian + crimson + wheat-gold highlights."""
    src = base.convert("RGBA")
    out = Image.new("RGBA", src.size)
    spx = src.load()
    dpx = out.load()
    w, h = src.size

    bg_obsidian = (16, 15, 22)
    border_crimson = (118, 46, 62)
    deep_ruby = (138, 30, 48)
    crimson_mid = (212, 74, 92)
    wheat_hi = (246, 218, 160)

    for y in range(h):
        for x in range(w):
            r, g, b, a = spx[x, y]
            if a == 0:
                dpx[x, y] = (0, 0, 0, 0)
                continue

            lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
            near_edge = x < 18 or x >= w - 18 or y < 18 or y >= h - 18

            if lum <= 0.12:
                t = lum / 0.12
                nr, ng, nb = _lerp_rgb(bg_obsidian, (24, 21, 30), t)
            elif near_edge and lum < 0.45:
                t = max(0.0, min(1.0, (lum - 0.12) / 0.28))
                nr, ng, nb = _lerp_rgb(bg_obsidian, border_crimson, t)
            else:
                u = max(0.0, min(1.0, (lum - 0.12) / 0.84))
                if u < 0.25:
                    nr, ng, nb = _lerp_rgb(bg_obsidian, deep_ruby, u / 0.25)
                elif u < 0.62:
                    nr, ng, nb = _lerp_rgb(deep_ruby, crimson_mid, (u - 0.25) / 0.37)
                else:
                    nr, ng, nb = _lerp_rgb(crimson_mid, wheat_hi, (u - 0.62) / 0.38)

            dpx[x, y] = (nr, ng, nb, a)

    return out


def _recolor_to_midnight_violet(base: Image.Image) -> Image.Image:
    """Remap the WMS wolf base cleanly to obsidian-plum + amethyst + bright lavender highlights."""
    src = base.convert("RGBA")
    out = Image.new("RGBA", src.size)
    spx = src.load()
    dpx = out.load()
    w, h = src.size

    bg_obsidian = (13, 11, 22)
    border_violet = (96, 62, 168)
    deep_indigo = (74, 40, 145)
    violet_mid = (146, 98, 246)
    lavender_hi = (224, 202, 255)

    for y in range(h):
        for x in range(w):
            r, g, b, a = spx[x, y]
            if a == 0:
                dpx[x, y] = (0, 0, 0, 0)
                continue

            lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
            near_edge = x < 18 or x >= w - 18 or y < 18 or y >= h - 18

            if lum <= 0.12:
                t = lum / 0.12
                nr, ng, nb = _lerp_rgb(bg_obsidian, (22, 17, 36), t)
            elif near_edge and lum < 0.45:
                t = max(0.0, min(1.0, (lum - 0.12) / 0.28))
                nr, ng, nb = _lerp_rgb(bg_obsidian, border_violet, t)
            else:
                u = max(0.0, min(1.0, (lum - 0.12) / 0.84))
                if u < 0.25:
                    nr, ng, nb = _lerp_rgb(bg_obsidian, deep_indigo, u / 0.25)
                elif u < 0.62:
                    nr, ng, nb = _lerp_rgb(deep_indigo, violet_mid, (u - 0.25) / 0.37)
                else:
                    nr, ng, nb = _lerp_rgb(violet_mid, lavender_hi, (u - 0.62) / 0.38)

            dpx[x, y] = (nr, ng, nb, a)

    return out


def _add_soundwave_bars(img: Image.Image, bar_rgba: tuple[int, int, int, int]) -> Image.Image:
    """Overlay 3 crisp, supersampled soundwave bars in the bottom-right corner."""
    w, h = img.size
    ss = 4
    overlay = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    base_x = 0.745 * w * ss
    center_y = 0.785 * h * ss
    spacing = 0.052 * w * ss
    bar_w = 0.0155 * w * ss
    heights = (0.072, 0.128, 0.090)

    for idx, rel_h in enumerate(heights):
        cx = base_x + idx * spacing
        half_h = (rel_h * h * ss) / 2.0
        draw.rounded_rectangle(
            [cx - bar_w, center_y - half_h, cx + bar_w, center_y + half_h],
            radius=bar_w,
            fill=bar_rgba,
        )

    down = overlay.resize((w, h), Image.Resampling.LANCZOS)
    return Image.alpha_composite(img.convert("RGBA"), down)


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    assets_dir = root / "assets"
    public_dir = root / "frontend" / "public"
    assets_dir.mkdir(parents=True, exist_ok=True)
    public_dir.mkdir(parents=True, exist_ok=True)

    base_path = assets_dir / "base_wolf_wms.png"
    if not base_path.is_file():
        raise FileNotFoundError(f"Missing base wolf asset: {base_path}")

    base_wms = Image.open(base_path).convert("RGBA")

    amber = _add_soundwave_bars(base_wms, (245, 192, 118, 255))
    crimson_base = _recolor_to_crimson_wheat(base_wms)
    crimson = _add_soundwave_bars(crimson_base, (238, 202, 130, 255))
    violet_base = _recolor_to_midnight_violet(base_wms)
    violet = _add_soundwave_bars(violet_base, (212, 184, 255, 255))

    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]

    crimson.save(assets_dir / "wolfmedia_icon.png", format="PNG")
    crimson.save(assets_dir / "wolfmedia_icon.ico", format="ICO", sizes=ico_sizes)

    crimson.save(assets_dir / "wolfmedia_crimson.png", format="PNG")
    crimson.save(assets_dir / "wolfmedia_crimson.ico", format="ICO", sizes=ico_sizes)
    amber.save(assets_dir / "wolfmedia_amber.png", format="PNG")
    amber.save(assets_dir / "wolfmedia_amber.ico", format="ICO", sizes=ico_sizes)
    violet.save(assets_dir / "wolfmedia_violet.png", format="PNG")
    violet.save(assets_dir / "wolfmedia_violet.ico", format="ICO", sizes=ico_sizes)

    crimson.save(public_dir / "icon.png", format="PNG")
    crimson.save(public_dir / "icon-crimson.png", format="PNG")
    amber.save(public_dir / "icon-amber.png", format="PNG")
    violet.save(public_dir / "icon-violet.png", format="PNG")

    print("Generated WolfMedia icons.")


if __name__ == "__main__":
    main()
