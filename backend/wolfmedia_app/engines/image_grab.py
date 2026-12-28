"""Local image & photo-gallery downloader (direct image URLs, Reddit galleries, and og:image pages).

Strict local privacy: connects only directly to the user-supplied target host, never third-party proxy APIs.
"""

from __future__ import annotations

import html
import io
import json
import mimetypes
import re
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urljoin, urlparse

from PIL import Image, ImageSequence

from ..core.fs_safe import encode_iri, safe_move, sanitize_filename
from ..core.queue_manager import JobContext
from ..core.tools_manager import _get_ssl_context

_BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

_IMAGE_URL_EXTS = {
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    ".gif",
    ".avif",
    ".bmp",
    ".tif",
    ".tiff",
    ".ico",
    ".svg",
}

_CTYPE_TO_EXT = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "image/bmp": "bmp",
    "image/tiff": "tiff",
    "image/svg+xml": "svg",
}

_META_TAG_RE = re.compile(r"<meta\s+[^>]*>", re.IGNORECASE)
_ATTR_RE = re.compile(r'([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|\'([^\']*)\')')
_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)


def is_direct_image_url(url: str) -> bool:
    """Quick syntactic check for direct image file URLs (e.g. .png, .jpg, .webp, pbs.twimg.com)."""
    try:
        parsed = urlparse(url.strip())
    except Exception:
        return False
    if parsed.scheme not in ("http", "https"):
        return False
    path_lower = unquote(parsed.path).lower()
    if any(path_lower.endswith(ext) for ext in _IMAGE_URL_EXTS):
        return True
    host = (parsed.hostname or "").lower()
    if host == "pbs.twimg.com" and "/media/" in path_lower:
        return True
    return False


def _host_label(url: str) -> str:
    host = (urlparse(url).hostname or "").lower().removeprefix("www.")
    if not host:
        return "Image"
    part = host.split(".")[0]
    return part.capitalize() if part else host


def _ext_from_content_type_or_url(content_type: str, url: str, data: bytes | None = None) -> str:
    base_ct = (content_type or "").split(";")[0].strip().lower()
    if base_ct in _CTYPE_TO_EXT:
        return _CTYPE_TO_EXT[base_ct]

    # Try Pillow sniff on actual image bytes
    if data:
        try:
            with Image.open(io.BytesIO(data)) as im:
                fmt = (im.format or "").lower()
                if fmt == "jpeg":
                    return "jpg"
                if fmt:
                    return fmt
        except Exception:
            pass

    path_ext = Path(unquote(urlparse(url).path)).suffix.lower().lstrip(".")
    if f".{path_ext}" in _IMAGE_URL_EXTS:
        return "jpg" if path_ext == "jpeg" else path_ext
    guessed = mimetypes.guess_extension(base_ct) or ""
    if guessed:
        return "jpg" if guessed == ".jpe" else guessed.lstrip(".")
    return "jpg"


def _stem_from_url(url: str, fallback: str = "image") -> str:
    name = Path(unquote(urlparse(url).path)).stem
    return sanitize_filename(name or fallback, fallback=fallback)


def _fetch_reddit_images(url: str, timeout: int = 12) -> dict[str, Any] | None:
    """Extract direct image or multi-photo gallery directly from reddit.com post JSON."""
    parsed = urlparse(url.strip())
    host = (parsed.hostname or "").lower()
    if not (host == "reddit.com" or host.endswith(".reddit.com")):
        return None
    if "/comments/" not in parsed.path:
        return None

    clean_path = parsed.path.rstrip("/")
    json_url = f"https://www.reddit.com{clean_path}.json?raw_json=1"
    req = urllib.request.Request(
        encode_iri(json_url),
        headers={"User-Agent": "WolfMedia/1.1.0 (+https://github.com/Minekcio/wolfmedia)", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_get_ssl_context()) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        return None

    if not isinstance(payload, list) or not payload:
        return None
    children = (((payload[0] or {}).get("data") or {}).get("children") or [])
    if not children or not isinstance(children[0], dict):
        return None
    post = children[0].get("data") or {}
    if not isinstance(post, dict):
        return None

    # Do not hijack Reddit video posts (let yt-dlp handle those)
    if post.get("is_video"):
        return None

    title = str(post.get("title") or "Reddit Image").strip()
    author = str(post.get("author") or "").strip()
    images: list[dict[str, str]] = []

    if post.get("is_gallery") and isinstance(post.get("media_metadata"), dict):
        meta_map = post["media_metadata"]
        order = [
            item.get("media_id")
            for item in ((post.get("gallery_data") or {}).get("items") or [])
            if isinstance(item, dict) and item.get("media_id")
        ]
        if not order:
            order = list(meta_map.keys())
        for mid in order:
            entry = meta_map.get(mid) or {}
            src = entry.get("s") or {}
            img_url = html.unescape(str(src.get("u") or src.get("gif") or "")).strip()
            if img_url.startswith(("http://", "https://")):
                images.append({"url": img_url, "ext": _ext_from_content_type_or_url(str(entry.get("m") or ""), img_url)})
    else:
        direct = html.unescape(str(post.get("url_overridden_by_dest") or post.get("url") or "")).strip()
        if is_direct_image_url(direct):
            images.append({"url": direct, "ext": _ext_from_content_type_or_url("", direct)})

    if not images:
        return None

    return {
        "url": url.strip(),
        "title": title,
        "uploader": f"u/{author}" if author else "",
        "extractor": "Reddit",
        "mediaType": "image",
        "imageCount": len(images),
        "images": images,
        "headers": {"User-Agent": _BROWSER_UA, "Referer": "https://www.reddit.com/"},
    }


def _parse_html_og_image(page_url: str, html_text: str) -> dict[str, Any] | None:
    """Extract OpenGraph / Twitter Card hero image & title directly from an HTML page."""
    meta: dict[str, str] = {}
    for tag in _META_TAG_RE.findall(html_text[:200_000]):
        attrs: dict[str, str] = {}
        for k, v1, v2 in _ATTR_RE.findall(tag):
            attrs[k.lower()] = html.unescape(v1 or v2 or "").strip()
        key = (attrs.get("property") or attrs.get("name") or "").lower()
        content = attrs.get("content") or ""
        if key and content and key not in meta:
            meta[key] = content

    img_raw = (
        meta.get("og:image:secure_url")
        or meta.get("og:image")
        or meta.get("twitter:image:src")
        or meta.get("twitter:image")
        or ""
    ).strip()
    if not img_raw:
        return None

    img_url = urljoin(page_url, img_raw)
    if not img_url.startswith(("http://", "https://")):
        return None

    title = meta.get("og:title") or meta.get("twitter:title") or ""
    if not title:
        tm = _TITLE_RE.search(html_text[:80_000])
        if tm:
            title = html.unescape(re.sub(r"\s+", " ", tm.group(1))).strip()
    title = title or _stem_from_url(img_url, fallback="image")
    site = meta.get("og:site_name") or _host_label(page_url)

    return {
        "url": page_url.strip(),
        "title": title,
        "uploader": site,
        "extractor": site,
        "mediaType": "image",
        "imageCount": 1,
        "images": [{"url": img_url, "ext": _ext_from_content_type_or_url("", img_url)}],
        "headers": {"User-Agent": _BROWSER_UA, "Referer": page_url},
    }


def _head_content_length(url: str, headers: dict[str, str], timeout: int = 4) -> int:
    try:
        req = urllib.request.Request(encode_iri(url), headers=headers, method="HEAD")
        with urllib.request.urlopen(req, timeout=timeout, context=_get_ssl_context()) as resp:
            val = int(resp.headers.get("Content-Length") or 0)
            if val > 0:
                return val
    except Exception:
        pass
    # Fallback for CDNs (e.g. Instagram / X) that omit Content-Length on HEAD or reject HEAD with 403/405
    try:
        range_headers = {**headers, "Range": "bytes=0-0"}
        req = urllib.request.Request(encode_iri(url), headers=range_headers, method="GET")
        with urllib.request.urlopen(req, timeout=timeout, context=_get_ssl_context()) as resp:
            cr = resp.headers.get("Content-Range") or ""
            if "/" in cr:
                total_str = cr.rsplit("/", 1)[-1].strip()
                if total_str.isdigit():
                    return max(0, int(total_str))
            val = int(resp.headers.get("Content-Length") or 0)
            if val > 1:
                return val
    except Exception:
        pass
    return 0


def probe_image_url(url: str, timeout: int = 15) -> dict[str, Any] | None:
    """Inspect a direct image URL, Reddit image/gallery post, or HTML page with og:image."""
    clean = (url or "").strip()
    if not clean.startswith(("http://", "https://")):
        return None

    # 1. Reddit image/gallery post (public JSON directly on reddit.com)
    reddit = _fetch_reddit_images(clean, timeout=min(timeout, 12))
    if reddit:
        first = (reddit.get("images") or [{}])[0]
        if first.get("url"):
            single_sz = _head_content_length(str(first["url"]), dict(reddit.get("headers") or {}))
            reddit["estBytes"] = single_sz * max(1, int(reddit.get("imageCount") or 1))
        return reddit

    # 2. Direct HTTP request to target host
    headers = {"User-Agent": _BROWSER_UA, "Accept": "image/*,text/html;q=0.9,*/*;q=0.8"}
    req = urllib.request.Request(encode_iri(clean), headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_get_ssl_context()) as resp:
            ctype = (resp.headers.get("Content-Type") or "").lower()
            final_url = resp.geturl() or clean

            if ctype.startswith("image/"):
                clen = max(0, int(resp.headers.get("Content-Length") or 0))
                ext = _ext_from_content_type_or_url(ctype, final_url)
                title = _stem_from_url(final_url, fallback="image")
                return {
                    "url": clean,
                    "title": title,
                    "uploader": _host_label(final_url),
                    "extractor": _host_label(final_url),
                    "mediaType": "image",
                    "imageCount": 1,
                    "estBytes": clen,
                    "images": [{"url": final_url, "ext": ext}],
                    "headers": {"User-Agent": _BROWSER_UA, "Referer": final_url},
                }

            if "text/html" in ctype or "application/xhtml" in ctype:
                raw_html = resp.read(220_000).decode("utf-8", errors="replace")
                og = _parse_html_og_image(final_url, raw_html)
                if og and og.get("images"):
                    og["estBytes"] = _head_content_length(
                        str(og["images"][0]["url"]), dict(og.get("headers") or {})
                    )
                return og
    except Exception:
        return None

    return None


_MAX_ANIM_FRAMES = 600


def _convert_image_bytes(
    data: bytes,
    src_ext: str,
    target_format: str,
) -> tuple[bytes, str]:
    """Convert static or animated image bytes (e.g. animated WebP <-> GIF) cleanly via Pillow."""
    tgt = (target_format or "").lower().strip()
    if tgt not in ("gif", "webp") or src_ext.lower() == tgt:
        return (data, src_ext)

    try:
        with Image.open(io.BytesIO(data)) as im:
            n_frames = int(getattr(im, "n_frames", 1) or 1)
            if n_frames > _MAX_ANIM_FRAMES:
                return (data, src_ext)
            loop = int(im.info.get("loop", 0) or 0)
            frames: list[Image.Image] = []
            durations: list[int] = []

            if n_frames > 1:
                for frame in ImageSequence.Iterator(im):
                    dur = int(frame.info.get("duration") or im.info.get("duration") or 100)
                    durations.append(max(20, min(10_000, dur)))
                    frames.append(frame.convert("RGBA"))
            else:
                frames.append(im.convert("RGBA"))

            buf = io.BytesIO()
            if tgt == "gif":
                pal_frames: list[Image.Image] = []
                for fr in frames:
                    alpha = fr.getchannel("A")
                    has_alpha = alpha.getextrema()[0] < 250
                    if has_alpha:
                        # Reserve palette index 255 for transparent pixels
                        quant = fr.convert("RGB").quantize(colors=255, method=Image.Quantize.MEDIANCUT)
                        mask = alpha.point(lambda p: 255 if p < 128 else 0)
                        quant.paste(255, mask)
                        quant.info["transparency"] = 255
                        pal_frames.append(quant)
                    else:
                        pal_frames.append(fr.convert("RGB").quantize(colors=256, method=Image.Quantize.MEDIANCUT))

                save_kw: dict[str, Any] = {"format": "GIF", "optimize": False}
                if len(pal_frames) > 1:
                    save_kw.update(
                        {
                            "save_all": True,
                            "append_images": pal_frames[1:],
                            "duration": durations,
                            "loop": loop,
                            "disposal": 2,
                        }
                    )
                if "transparency" in pal_frames[0].info:
                    save_kw["transparency"] = pal_frames[0].info["transparency"]
                pal_frames[0].save(buf, **save_kw)
            else:
                save_kw = {"format": "WEBP", "quality": 82, "method": 4}
                if len(frames) > 1:
                    save_kw.update(
                        {
                            "save_all": True,
                            "append_images": frames[1:],
                            "duration": durations,
                            "loop": loop,
                        }
                    )
                frames[0].save(buf, **save_kw)

            out_bytes = buf.getvalue()
            if out_bytes:
                return (out_bytes, tgt)
    except Exception:
        pass
    return (data, src_ext)


def download_image_grab_job(
    ctx: JobContext,
    *,
    url: str,
    title: str,
    output_dir: Path,
    temp_root: Path,
    overwrite: bool = False,
    target_format: str = "",
) -> list[str]:
    """Download a direct image or photo gallery cleanly into output_dir."""
    ctx.update(progress=8.0, stage="Inspecting image...", speed="", eta="")
    probed = probe_image_url(url)
    if not probed or not probed.get("images"):
        raise RuntimeError("No downloadable image found at this URL.")

    images: list[dict[str, str]] = probed["images"]
    real_title = title.strip() if title and not title.strip().startswith(("http://", "https://")) else str(probed.get("title") or "image")
    safe_base = sanitize_filename(real_title, fallback="image")
    ctx.update(title=real_title)

    output_dir.mkdir(parents=True, exist_ok=True)
    temp_root.mkdir(parents=True, exist_ok=True)
    req_headers = dict(probed.get("headers") or {"User-Agent": _BROWSER_UA})
    outputs: list[str] = []
    total = len(images)

    with tempfile.TemporaryDirectory(dir=str(temp_root), prefix="grab_img_") as staging:
        stage_dir = Path(staging)
        for idx, item in enumerate(images):
            if ctx.is_cancelled:
                break
            img_url = str(item.get("url") or "").strip()
            if not img_url:
                continue
            pct_start = 10.0 + (idx / total) * 85.0
            ctx.update(
                progress=pct_start,
                stage=f"Downloading image {idx + 1}/{total}..." if total > 1 else "Downloading image...",
            )
            req = urllib.request.Request(encode_iri(img_url), headers=req_headers)
            with urllib.request.urlopen(req, timeout=30, context=_get_ssl_context()) as resp:
                ctype = resp.headers.get("Content-Type") or ""
                data = resp.read(60 * 1024 * 1024)  # 60 MB safety cap per image

            if not data:
                continue
            ext = _ext_from_content_type_or_url(ctype, img_url, data=data)
            if target_format in ("gif", "webp") and ext != target_format:
                ctx.update(stage=f"Converting to {target_format.upper()}...")
                data, ext = _convert_image_bytes(data, ext, target_format)
            filename = (
                sanitize_filename(f"{safe_base}_{idx + 1:02d}.{ext}")
                if total > 1
                else sanitize_filename(f"{safe_base}.{ext}")
            )
            staged = stage_dir / f"{idx:03d}_{filename}"
            staged.write_bytes(data)
            moved = safe_move(staged, output_dir / filename, overwrite=overwrite)
            outputs.append(str(moved))
            ctx.update(progress=10.0 + ((idx + 1) / total) * 85.0, output_paths=outputs)

    if not outputs and not ctx.is_cancelled:
        raise RuntimeError("Image download produced no output files.")
    return outputs
