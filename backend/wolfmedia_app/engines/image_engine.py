"""Batch Forge Image Engine: fast local conversion, resize, EXIF strip, folder tree, and live A/B preview."""

from __future__ import annotations

import hashlib
import io
import os
import tempfile
from pathlib import Path
from typing import Any

from PIL import Image, ImageEnhance, ImageOps

from ..core.fs_safe import safe_move
from ..core.naming import find_common_root, render_batch_filename
from ..core.queue_manager import JobContext

# Register optional HEIF/AVIF plugin if installed
try:
    import pillow_heif  # type: ignore[import-not-found]

    pillow_heif.register_heif_opener()
    HEIF_SUPPORTED = True
except Exception:
    HEIF_SUPPORTED = False

IMAGE_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".bmp",
    ".tiff",
    ".tif",
    ".gif",
    ".avif",
    ".heic",
    ".heif",
}


def format_bytes(num_bytes: int) -> str:
    value = float(max(0, num_bytes))
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024.0 or unit == "GB":
            return f"{value:.1f} {unit}" if unit != "B" else f"{int(value)} B"
        value /= 1024.0
    return f"{num_bytes} B"


def _compute_target_size(
    orig_w: int, orig_h: int, options: dict[str, Any]
) -> tuple[int, int]:
    mode = str(options.get("resizeMode", "none"))
    if mode == "max_side":
        max_side = max(16, min(16384, int(options.get("maxSide", 2048))))
        longest = max(orig_w, orig_h)
        if longest <= max_side:
            return (orig_w, orig_h)
        scale = max_side / float(longest)
        return (max(1, round(orig_w * scale)), max(1, round(orig_h * scale)))
    if mode == "percent":
        pct = max(5, min(400, int(options.get("percent", 100))))
        if pct == 100:
            return (orig_w, orig_h)
        scale = pct / 100.0
        return (max(1, min(16384, round(orig_w * scale))), max(1, min(16384, round(orig_h * scale))))
    if mode == "exact":
        w = max(16, min(16384, int(options.get("width", orig_w))))
        h = max(16, min(16384, int(options.get("height", orig_h))))
        return (w, h)
    return (orig_w, orig_h)


def _apply_image_adjustments(im: Image.Image, options: dict[str, Any]) -> Image.Image:
    """Apply optional rotation, horizontal flip, grayscale, and tone adjustments."""
    rotate = int(options.get("rotate", 0) or 0) % 360
    if rotate == 90:
        im = im.transpose(Image.Transpose.ROTATE_270)
    elif rotate == 180:
        im = im.transpose(Image.Transpose.ROTATE_180)
    elif rotate == 270:
        im = im.transpose(Image.Transpose.ROTATE_90)

    if bool(options.get("flipH", False)):
        im = im.transpose(Image.Transpose.FLIP_LEFT_RIGHT)

    brightness = max(50, min(150, int(options.get("brightness", 100) or 100)))
    contrast = max(50, min(150, int(options.get("contrast", 100) or 100)))
    saturation = max(0, min(150, int(options.get("saturation", 100) or 100)))
    sharpness = max(50, min(150, int(options.get("sharpness", 100) or 100)))
    grayscale = bool(options.get("grayscale", False))

    needs_color_ops = (
        brightness != 100 or contrast != 100 or saturation != 100 or sharpness != 100 or grayscale
    )
    if not needs_color_ops:
        return im

    alpha = im.getchannel("A") if "A" in im.getbands() else None
    work = im.convert("RGB")
    if brightness != 100:
        work = ImageEnhance.Brightness(work).enhance(brightness / 100.0)
    if contrast != 100:
        work = ImageEnhance.Contrast(work).enhance(contrast / 100.0)
    if grayscale:
        work = ImageOps.grayscale(work).convert("RGB")
    elif saturation != 100:
        work = ImageEnhance.Color(work).enhance(saturation / 100.0)
    if sharpness != 100:
        work = ImageEnhance.Sharpness(work).enhance(sharpness / 100.0)

    if alpha is not None:
        work = work.convert("RGBA")
        work.putalpha(alpha)
    return work


def _encode_image_bytes(src_path: Path, options: dict[str, Any]) -> tuple[bytes, str, tuple[int, int], tuple[int, int]]:
    fmt = str(options.get("format", "webp")).lower().strip()
    quality = max(1, min(100, int(options.get("quality", 88))))
    strip_exif = bool(options.get("stripExif", True))

    with Image.open(src_path) as im:
        exif_bytes = None if strip_exif else im.info.get("exif")
        im = ImageOps.exif_transpose(im)
        orig_size = im.size

        im = _apply_image_adjustments(im, options)

        new_size = _compute_target_size(im.size[0], im.size[1], options)
        if new_size != im.size:
            im = im.resize(new_size, Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        save_kwargs: dict[str, Any] = {}
        if exif_bytes:
            save_kwargs["exif"] = exif_bytes

        if fmt in ("jpg", "jpeg"):
            if im.mode in ("RGBA", "LA", "P"):
                bg = Image.new("RGB", im.size, (18, 18, 22))
                rgba = im.convert("RGBA")
                bg.paste(rgba, mask=rgba.split()[-1])
                im = bg
            elif im.mode != "RGB":
                im = im.convert("RGB")
            im.save(buf, format="JPEG", quality=quality, optimize=True, **save_kwargs)
            ext = "jpg"
        elif fmt == "webp":
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
            im.save(buf, format="WEBP", quality=quality, method=4, **save_kwargs)
            ext = "webp"
        elif fmt == "png":
            im.save(buf, format="PNG", optimize=True)
            ext = "png"
        elif fmt == "bmp":
            im.convert("RGB").save(buf, format="BMP")
            ext = "bmp"
        elif fmt == "tiff":
            im.save(buf, format="TIFF", compression="tiff_deflate")
            ext = "tiff"
        elif fmt == "avif":
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
            im.save(buf, format="AVIF", quality=quality)
            ext = "avif"
        else:
            im.save(buf, format="WEBP", quality=quality, method=4)
            ext = "webp"

        return (buf.getvalue(), ext, orig_size, im.size)


_WEB_DISPLAYABLE_IMG_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp"}


def _ensure_browser_image(src_path: Path, preview_dir: Path, prefix: str) -> Path:
    """Return a Chromium/WebView2-displayable path (converting TIFF/HEIC/PSD/TGA to PNG)."""
    if src_path.suffix.lower() in _WEB_DISPLAYABLE_IMG_EXTS:
        return src_path
    preview_dir.mkdir(parents=True, exist_ok=True)
    st = src_path.stat()
    sig = hashlib.sha256(f"{src_path}:{st.st_mtime_ns}:{st.st_size}".encode()).hexdigest()[:14]
    out_png = preview_dir / f"{prefix}_{sig}.png"
    if not out_png.is_file():
        with Image.open(src_path) as im:
            im = ImageOps.exif_transpose(im).convert("RGBA")
            im.save(out_png, format="PNG")
    return out_png


def generate_ab_preview(
    src_path: Path, options: dict[str, Any], preview_dir: Path
) -> dict[str, Any]:
    """Encode a live Before/After preview of a single image and return exact size delta."""
    if not src_path.is_file():
        raise FileNotFoundError(f"Image not found: {src_path}")

    orig_bytes = src_path.stat().st_size
    encoded, ext, orig_dim, new_dim = _encode_image_bytes(src_path, options)
    preview_dir.mkdir(parents=True, exist_ok=True)

    # Keep temporary preview cache bounded so repeated slider drags don't fill disk
    try:
        existing = sorted(preview_dir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in existing[24:]:
            stale.unlink(missing_ok=True)
    except OSError:
        pass

    digest = hashlib.sha256(encoded).hexdigest()[:14]
    after_file = preview_dir / f"ab_after_{os.getpid()}_{digest}.{ext}"
    if not after_file.is_file():
        after_file.write_bytes(encoded)

    # Ensure Chromium/WebView2 can render both Before and After (e.g. TIFF/HEIC/PSD -> PNG display copy)
    before_display = _ensure_browser_image(src_path, preview_dir, "ab_before")
    after_display = _ensure_browser_image(after_file, preview_dir, "ab_after_disp")

    new_bytes = len(encoded)
    saved_pct = round(((orig_bytes - new_bytes) / orig_bytes) * 100.0, 1) if orig_bytes > 0 else 0.0

    return {
        "beforePath": str(before_display),
        "afterPath": str(after_display),
        "beforeBytes": orig_bytes,
        "afterBytes": new_bytes,
        "beforeSizeText": format_bytes(orig_bytes),
        "afterSizeText": format_bytes(new_bytes),
        "savedPercent": saved_pct,
        "beforeDimensions": f"{orig_dim[0]}×{orig_dim[1]}",
        "afterDimensions": f"{new_dim[0]}×{new_dim[1]}",
        "format": ext,
        "fromSaved": False,
    }


def build_image_compare_result(
    before_path: Path, after_path: Path, preview_dir: Path
) -> dict[str, Any]:
    """Build an A/B preview descriptor comparing an original image with a saved converted output file."""
    if not before_path.is_file() or not after_path.is_file():
        raise FileNotFoundError("Image files not found on disk")

    orig_bytes = before_path.stat().st_size
    new_bytes = after_path.stat().st_size
    with Image.open(before_path) as im_b:
        orig_dim = ImageOps.exif_transpose(im_b).size
    with Image.open(after_path) as im_a:
        new_dim = ImageOps.exif_transpose(im_a).size

    before_display = _ensure_browser_image(before_path, preview_dir, "ab_before")
    after_display = _ensure_browser_image(after_path, preview_dir, "ab_saved")
    saved_pct = round(((orig_bytes - new_bytes) / orig_bytes) * 100.0, 1) if orig_bytes > 0 else 0.0
    ext = after_path.suffix.lstrip(".").lower() or "webp"

    return {
        "beforePath": str(before_display),
        "afterPath": str(after_display),
        "beforeBytes": orig_bytes,
        "afterBytes": new_bytes,
        "beforeSizeText": format_bytes(orig_bytes),
        "afterSizeText": format_bytes(new_bytes),
        "savedPercent": saved_pct,
        "beforeDimensions": f"{orig_dim[0]}×{orig_dim[1]}",
        "afterDimensions": f"{new_dim[0]}×{new_dim[1]}",
        "format": ext,
        "fromSaved": True,
        "savedName": after_path.name,
        "savedPath": str(after_path),
    }


def run_batch_image_forge(
    ctx: JobContext,
    *,
    files: list[str],
    output_dir: Path,
    temp_root: Path,
    options: dict[str, Any],
    overwrite: bool = False,
) -> list[str]:
    """Convert and optimize a batch of images while optionally preserving subfolder trees."""
    valid_paths = [Path(f) for f in files if Path(f).is_file()]
    if not valid_paths:
        raise ValueError("No valid image files provided")

    preserve_tree = bool(options.get("preserveTree", True))
    name_pattern = str(options.get("namePattern", "{name}") or "{name}")
    start_index = int(options.get("startIndex", 1) or 1)
    common = find_common_root(valid_paths) if preserve_tree else None

    output_dir.mkdir(parents=True, exist_ok=True)
    temp_root.mkdir(parents=True, exist_ok=True)
    outputs: list[str] = []
    output_map: dict[str, str] = {}
    total = len(valid_paths)

    with tempfile.TemporaryDirectory(dir=str(temp_root), prefix="forge_img_") as staging:
        stage_dir = Path(staging)
        for idx, src in enumerate(valid_paths):
            if ctx.is_cancelled:
                break
            ctx.update(
                progress=(idx / total) * 100.0,
                stage=f"Converting {idx + 1}/{total}: {src.name}",
            )
            encoded, ext, _, new_dim = _encode_image_bytes(src, options)

            out_filename = render_batch_filename(
                src,
                ext=ext,
                index=idx,
                total=total,
                pattern=name_pattern,
                start_index=start_index,
                mode=ext,
                dimensions=new_dim,
            )

            rel_parent = Path(".")
            if common is not None:
                try:
                    rel_parent = src.parent.relative_to(common)
                except ValueError:
                    rel_parent = Path(".")

            staged_file = stage_dir / f"{idx:05d}_{out_filename}"
            staged_file.write_bytes(encoded)

            final_target = output_dir / rel_parent / out_filename
            moved = safe_move(staged_file, final_target, overwrite=overwrite)
            outputs.append(str(moved))
            output_map[str(src.resolve())] = str(moved)
            ctx.update(
                progress=((idx + 1) / total) * 100.0,
                output_paths=outputs,
                meta_patch={"outputMap": dict(output_map)},
            )

    return outputs
