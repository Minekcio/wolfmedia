"""yt-dlp engine: fast metadata inspect, stream-copy trim, JS runtime auto-detect, 403 retry, and clean ETA."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from ..core.browsers import build_cookie_args
from ..core.fs_safe import safe_move, sanitize_filename
from ..core.queue_manager import JobContext
from .ffmpeg_engine import (
    compress_to_target_mb,
    convert_video_to_animated,
    format_eta_seconds,
    parse_timestamp_seconds,
    validate_trim_range,
)
from .image_grab import (
    _head_content_length,
    download_image_grab_job,
    is_direct_image_url,
    probe_image_url,
)


def _safe_int(val: Any, default: int = 0, lo: int = 0, hi: int = 4320) -> int:
    try:
        parsed = int(val)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, parsed))


def _utf8_env() -> dict[str, str]:
    """Force UTF-8 I/O in yt-dlp subprocesses on non-UTF-8 Windows locales (e.g. cp1250)."""
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    return env

_SIDECAR_EXTS = {
    ".part",
    ".ytdl",
    ".temp",
    ".json",
    ".vtt",
    ".srt",
    ".ass",
    ".lrc",
    ".webp",
    ".jpg",
    ".jpeg",
    ".png",
    ".description",
}

_PROGRESS_RE = re.compile(
    r"\[download\]\s+(\d+(?:\.\d+)?)%.*?at\s+([^\s]+).*?ETA\s+([^\s]+)", re.IGNORECASE
)
_PCT_ONLY_RE = re.compile(r"\[download\]\s+(\d+(?:\.\d+)?)%", re.IGNORECASE)
_FFMPEG_TIME_RE = re.compile(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)")
_FFMPEG_SPEED_RE = re.compile(r"speed=\s*([0-9.]+)x")


def detect_js_runtime() -> str | None:
    """Detect an installed JS runtime (deno/node/bun) so YouTube n-challenge succeeds without 403s."""
    for rt in ("deno", "node", "bun"):
        if shutil.which(rt):
            return rt
    return None


def _is_youtube_url(url: str) -> bool:
    host = (urlparse(url.strip()).hostname or "").lower()
    return host.endswith("youtube.com") or host == "youtu.be" or host.endswith(".youtu.be")


def is_pure_playlist_url(url: str) -> bool:
    """Return True for dedicated playlist/set URLs (e.g. youtube.com/playlist?list=..., soundcloud /sets/)."""
    try:
        parsed = urlparse(url.strip())
    except Exception:
        return False
    host = (parsed.hostname or "").lower()
    path = parsed.path.lower().rstrip("/")
    qs = parse_qs(parsed.query)

    if (host.endswith("youtube.com") or host == "youtu.be") and path == "/playlist" and "list" in qs:
        return True
    if host.endswith("soundcloud.com") and "/sets/" in f"{path}/":
        return True
    if host.endswith("bandcamp.com") and "/album/" in f"{path}/":
        return True
    return False


def has_playlist_context(url: str) -> bool:
    """Return True when a single-video URL also carries a playlist query param (e.g. watch?v=...&list=...)."""
    try:
        parsed = urlparse(url.strip())
    except Exception:
        return False
    qs = parse_qs(parsed.query)
    return is_pure_playlist_url(url) or bool(qs.get("list"))


def _resolve_flat_entry_url(entry: dict[str, Any], parent_url: str) -> str:
    """Resolve a flat-playlist entry to a full clickable/downloadable URL across platforms."""
    for key in ("webpage_url", "original_url", "url"):
        val = str(entry.get(key) or "").strip()
        if val.startswith(("http://", "https://")):
            return val
    raw_id = str(entry.get("id") or entry.get("url") or "").strip()
    ie_key = str(entry.get("ie_key") or "").lower()
    if raw_id and (ie_key.startswith("youtube") or _is_youtube_url(parent_url)):
        return f"https://www.youtube.com/watch?v={raw_id}"
    return ""


def expand_playlist_url(
    ytdlp_exe: Path,
    url: str,
    cookies_browser: str = "none",
    cookies_file: str = "",
    max_items: int = 200,
    timeout: int = 45,
) -> dict[str, Any]:
    """Quickly expand a playlist/mix/set URL into individual track URLs using --flat-playlist."""
    clean = (url or "").strip()
    if not clean.startswith(("http://", "https://")):
        raise ValueError("URL must start with http:// or https://")

    cap = max(1, min(500, int(max_items)))
    args = [
        str(ytdlp_exe),
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        "--yes-playlist",
        "--playlist-end",
        str(cap),
    ]
    js_rt = detect_js_runtime()
    if js_rt:
        args.extend(["--js-runtimes", js_rt])
    args.extend(build_cookie_args(cookies_browser, cookies_file))
    args.extend(["--", clean])

    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    res = subprocess.run(
        args,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=_utf8_env(),
        timeout=timeout,
        creationflags=flags,
    )
    if res.returncode != 0:
        err = (res.stderr or res.stdout or "Failed to expand playlist").strip()
        raise RuntimeError(err.splitlines()[-1][:300])

    data = json.loads(res.stdout)
    raw_entries = data.get("entries") or []
    entries: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    for entry in raw_entries:
        if not isinstance(entry, dict):
            continue
        title = str(entry.get("title") or "").strip()
        if title in ("[Deleted video]", "[Private video]"):
            continue
        entry_url = _resolve_flat_entry_url(entry, clean)
        if not entry_url or entry_url in seen_urls:
            continue
        seen_urls.add(entry_url)
        thumbs = entry.get("thumbnails") or []
        thumb = ""
        if isinstance(thumbs, list) and thumbs:
            last_t = thumbs[-1]
            if isinstance(last_t, dict):
                thumb = str(last_t.get("url") or "")
        elif isinstance(entry.get("thumbnail"), str):
            thumb = str(entry["thumbnail"])
        dur = float(entry.get("duration") or 0)
        entries.append(
            {
                "url": entry_url,
                "title": title or entry_url,
                "uploader": str(entry.get("uploader") or entry.get("channel") or ""),
                "thumbnail": thumb,
                "duration": dur,
                "durationText": _format_duration(dur) if dur > 0 else "",
            }
        )

    total_reported = int(data.get("playlist_count") or len(entries))
    return {
        "url": clean,
        "isPlaylist": len(entries) > 1 or data.get("_type") == "playlist",
        "playlistTitle": str(data.get("title") or "Playlist"),
        "extractor": str(data.get("extractor_key") or ""),
        "totalCount": max(total_reported, len(entries)),
        "entries": entries,
    }


def parse_progress_line(line: str) -> tuple[float | None, str, str]:
    """Parse yt-dlp stdout progress line into (percent, speed, eta)."""
    m = _PROGRESS_RE.search(line)
    if m:
        return (float(m.group(1)), m.group(2), m.group(3))
    m2 = _PCT_ONLY_RE.search(line)
    if m2:
        return (float(m2.group(1)), "", "")
    return (None, "", "")


def _format_duration(seconds: float | int | None) -> str:
    if not seconds:
        return "0:00"
    total = int(seconds)
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def build_inspect_args(
    ytdlp_exe: Path,
    url: str,
    cookies_browser: str = "none",
    cookies_file: str = "",
) -> list[str]:
    """Build safe yt-dlp metadata inspection command."""
    args = [
        str(ytdlp_exe),
        "--dump-single-json",
        "--no-warnings",
        "--no-playlist",
        "--skip-download",
    ]
    js_rt = detect_js_runtime()
    if js_rt:
        args.extend(["--js-runtimes", js_rt])
    cookie_args = build_cookie_args(cookies_browser, cookies_file)
    args.extend(cookie_args)
    # For public YouTube URLs, web_embedded yields 403-free progressive MP4 previews while default provides full 1080p/4K formats
    if not cookie_args and _is_youtube_url(url):
        args.extend(["--extractor-args", "youtube:player_client=web_embedded,android_vr,default"])
    args.extend(["--", url.strip()])
    return args


def _pick_preview_stream(data: dict[str, Any]) -> dict[str, Any] | None:
    """Select the best browser-playable HTTP(S) progressive MP4/WebM stream for in-window playback."""
    raw_formats = data.get("formats") or []
    combined: list[dict[str, Any]] = []
    video_only: list[dict[str, Any]] = []

    for fmt in raw_formats:
        url = str(fmt.get("url") or "")
        proto = str(fmt.get("protocol") or "").lower()
        ext = str(fmt.get("ext") or "").lower()
        if not url.startswith(("http://", "https://")):
            continue
        if proto not in ("https", "http", ""):
            continue
        if ext not in ("mp4", "webm", "m4v", "mov"):
            continue
        vcodec = fmt.get("vcodec")
        acodec = fmt.get("acodec")
        if vcodec == "none":
            continue
        if acodec != "none":
            combined.append(fmt)
        else:
            video_only.append(fmt)

    def _score(f: dict[str, Any]) -> tuple[int, int, int, int]:
        ext_bonus = 2 if str(f.get("ext") or "").lower() == "mp4" else 1
        u = str(f.get("url") or "")
        # Prefer web_embedded progressive streams (reliably HTTP 206 without PO-token 403s)
        if "c=WEB_EMBEDDED_PLAYER" in u:
            client_bonus = 2
        elif "c=VISIONOS" in u:
            client_bonus = 0
        else:
            client_bonus = 1
        lang_pref = int(f.get("language_preference") or 0)
        h = int(f.get("height") or 0)
        if 360 <= h <= 1080:
            height_score = h
        elif h > 1080:
            height_score = 720 - (h - 1080) // 10
        else:
            height_score = h
        return (client_bonus, lang_pref, ext_bonus, height_score)

    ranked: list[dict[str, Any]] = []
    has_audio = True
    if combined:
        ranked = sorted(combined, key=_score, reverse=True)
    elif str(data.get("url") or "").startswith(("http://", "https://")) and str(data.get("ext") or "").lower() in ("mp4", "webm"):
        ranked = [data]
    elif video_only:
        ranked = sorted(video_only, key=_score, reverse=True)
        has_audio = False

    if not ranked or not ranked[0].get("url"):
        return None

    chosen = ranked[0]
    headers = dict(data.get("http_headers") or {})
    if isinstance(chosen.get("http_headers"), dict):
        headers.update(chosen["http_headers"])

    fallbacks: list[str] = []
    seen_u = {str(chosen["url"])}
    for alt in ranked[1:4]:
        alt_u = str(alt.get("url") or "")
        if alt_u and alt_u not in seen_u:
            seen_u.add(alt_u)
            fallbacks.append(alt_u)

    return {
        "url": str(chosen["url"]),
        "fallbacks": fallbacks,
        "headers": {str(k): str(v) for k, v in headers.items() if k and v},
        "ext": str(chosen.get("ext") or "mp4").lower(),
        "hasAudio": has_audio,
    }


def _detect_video_codec_family(vcodec: str) -> str:
    vc = (vcodec or "").lower()
    if vc.startswith(("avc1", "h264")):
        return "h264"
    if vc.startswith(("hev1", "hvc1", "hevc", "h265")):
        return "h265"
    if vc.startswith(("vp09", "vp9")):
        return "vp9"
    if vc.startswith(("av01", "av1")):
        return "av1"
    return ""


def _fallback_video_bytes(short_side: int, duration: float, fps: int = 30) -> int:
    """Fallback bitrate-based byte estimate when extractors (e.g. Instagram / X) omit filesize and tbr."""
    if duration <= 0 or short_side <= 0:
        return 0
    if short_side >= 2160:
        kbps = 14_000.0
    elif short_side >= 1440:
        kbps = 7_500.0
    elif short_side >= 1080:
        kbps = 3_200.0
    elif short_side >= 720:
        kbps = 1_600.0
    elif short_side >= 480:
        kbps = 850.0
    else:
        kbps = 450.0
    if fps >= 50:
        kbps *= 1.35
    return int((kbps * 1000.0 / 8.0) * duration)


def _estimate_format_bytes(fmt: dict[str, Any], duration: float) -> int:
    """Return exact or bitrate-estimated byte size for a yt-dlp format entry."""
    size = int(fmt.get("filesize") or fmt.get("filesize_approx") or 0)
    if size > 0:
        return size
    if duration > 0:
        kbps = float(fmt.get("tbr") or fmt.get("vbr") or fmt.get("abr") or 0)
        if kbps > 0:
            return int((kbps * 1000.0 / 8.0) * duration)
    return 0


def _build_image_inspect_result(probed: dict[str, Any]) -> dict[str, Any]:
    images = probed.get("images") or []
    first_url = str(images[0].get("url") or "") if images else ""
    first_ext = str(images[0].get("ext") or "").lower() if images else ""
    est_bytes = max(0, int(probed.get("estBytes") or 0))
    return {
        "url": probed["url"],
        "title": probed.get("title") or "Image",
        "uploader": probed.get("uploader") or "",
        "extractor": probed.get("extractor") or "Image",
        "thumbnail": first_url,
        "duration": 0,
        "durationText": "",
        "qualities": [],
        "mediaType": "image",
        "sourceExt": first_ext,
        "imageCount": int(probed.get("imageCount") or len(images) or 1),
        "estBytes": est_bytes,
        "bestAudioBytes": 0,
        "isPlaylist": False,
        "hasPlaylist": False,
        "_previewStream": None,
        "_previewImage": (
            {"url": first_url, "headers": dict(probed.get("headers") or {}), "ext": images[0].get("ext", "jpg")}
            if first_url
            else None
        ),
    }


def inspect_url(
    ytdlp_exe: Path,
    url: str,
    cookies_browser: str = "none",
    cookies_file: str = "",
    timeout: int = 35,
) -> dict[str, Any]:
    """Inspect a video/audio URL, direct image URL, Reddit gallery, or dedicated playlist URL."""
    if not url or not url.strip().startswith(("http://", "https://")):
        raise ValueError("URL must start with http:// or https://")

    clean = url.strip()

    # Fast path for obvious direct image URLs (skips spawning yt-dlp completely)
    if is_direct_image_url(clean):
        probed = probe_image_url(clean, timeout=min(timeout, 15))
        if probed:
            return _build_image_inspect_result(probed)

    if is_pure_playlist_url(clean):
        expanded = expand_playlist_url(
            ytdlp_exe,
            clean,
            cookies_browser=cookies_browser,
            cookies_file=cookies_file,
            max_items=200,
            timeout=max(timeout, 45),
        )
        if expanded.get("entries"):
            return {
                "url": clean,
                "title": expanded["playlistTitle"],
                "uploader": "",
                "extractor": expanded["extractor"],
                "thumbnail": expanded["entries"][0].get("thumbnail", ""),
                "duration": 0,
                "durationText": "",
                "qualities": [{"id": "best", "label": "Best Available", "height": 9999, "estBytes": 0}],
                "mediaType": "video",
                "isPlaylist": True,
                "playlistTitle": expanded["playlistTitle"],
                "totalCount": expanded["totalCount"],
                "entries": expanded["entries"],
                "hasPlaylist": True,
                "_previewStream": None,
            }

    cmd = build_inspect_args(ytdlp_exe, clean, cookies_browser, cookies_file)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    res = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=_utf8_env(),
        timeout=timeout,
        creationflags=flags,
    )
    if res.returncode != 0:
        # Smart fallback: if yt-dlp finds no video (e.g. photo post, Reddit gallery, direct image, og:image page)
        probed = probe_image_url(clean, timeout=min(timeout, 15))
        if probed:
            return _build_image_inspect_result(probed)
        err = (res.stderr or res.stdout or "Failed to inspect URL").strip()
        raise RuntimeError(err.splitlines()[-1][:300])

    data = json.loads(res.stdout)
    # Instagram / Twitter multi-slide posts can return _type='playlist' with entries even under --no-playlist
    if not data.get("formats") and isinstance(data.get("entries"), list) and data["entries"]:
        first_entry = next((e for e in data["entries"] if isinstance(e, dict)), None)
        if first_entry:
            merged = {**data, **first_entry}
            if not merged.get("title") and data.get("title"):
                merged["title"] = data["title"]
            data = merged

    duration = float(data.get("duration") or 0)
    raw_formats = data.get("formats") or []
    if duration <= 0:
        for fmt in raw_formats:
            fdur = float(fmt.get("duration") or 0)
            if fdur > 0:
                duration = fdur
                break

    heights: dict[int, dict[str, Any]] = {}
    available_codecs: set[str] = set()
    best_audio_size = 0
    best_audio_exact = False
    for fmt in raw_formats:
        vcodec_raw = str(fmt.get("vcodec") or "").lower().strip()
        acodec_raw = str(fmt.get("acodec") or "").lower().strip()
        if vcodec_raw == "none" and acodec_raw not in ("", "none"):
            is_exact = bool(fmt.get("filesize"))
            sz = _estimate_format_bytes(fmt, duration)
            if sz > 0 and (
                (is_exact and not best_audio_exact)
                or (is_exact == best_audio_exact and sz > best_audio_size)
            ):
                best_audio_size = sz
                best_audio_exact = is_exact

    if best_audio_size == 0 and duration > 0:
        best_audio_size = int(duration * 16_000)  # ~128 kbps audio fallback

    for fmt in raw_formats:
        vcodec_raw = str(fmt.get("vcodec") or "").lower().strip()
        acodec_raw = str(fmt.get("acodec") or "").lower().strip()
        height = int(fmt.get("height") or 0)
        width = int(fmt.get("width") or 0)
        # Treat missing/null vcodec with positive video dimensions as valid video (common on Instagram / X)
        if height > 0 and vcodec_raw != "none":
            fam = _detect_video_codec_family(vcodec_raw)
            if fam:
                available_codecs.add(fam)
            short_side = min(width, height) if width > 0 else height
            proto = str(fmt.get("protocol") or "").lower()
            is_exact = bool(fmt.get("filesize")) and proto in ("https", "http", "")
            raw_sz = _estimate_format_bytes(fmt, duration)
            if raw_sz > 0:
                total_sz = raw_sz + (best_audio_size if acodec_raw == "none" else 0)
            else:
                total_sz = 0
            prev = heights.get(short_side)
            fps = int(fmt.get("fps") or 0)
            fmt_url = str(fmt.get("url") or "")
            # Prefer exact HTTPS filesize over inflated m3u8/HLS filesize_approx
            should_replace = (
                prev is None
                or (is_exact and not prev["_exact"])
                or (is_exact == prev["_exact"] and total_sz > prev["estBytes"])
            )
            if should_replace:
                heights[short_side] = {
                    "id": f"res:{short_side}",
                    "label": f"{short_side}p" + (f" {fps}fps" if fps >= 50 else ""),
                    "height": short_side,
                    "estBytes": total_sz,
                    "_fps": fps,
                    "_exact": is_exact,
                    "_url": fmt_url if proto in ("https", "http", "") else "",
                    "_hasAudio": acodec_raw != "none",
                }

    preview_stream = _pick_preview_stream(data)
    sorted_raw = sorted(heights.values(), key=lambda x: x["height"], reverse=True)[:8]
    top_bytes = sorted_raw[0]["estBytes"] if sorted_raw else _estimate_format_bytes(data, duration)

    # Instagram / X / TikTok often omit filesize & tbr in yt-dlp JSON: probe CDN Content-Length (6s cold TLS)
    if top_bytes == 0:
        probe_candidates: list[tuple[str, dict[str, str], bool]] = []
        if preview_stream and preview_stream.get("url"):
            probe_candidates.append(
                (
                    str(preview_stream["url"]),
                    dict(preview_stream.get("headers") or {}),
                    bool(preview_stream.get("hasAudio", True)),
                )
            )
        if sorted_raw and sorted_raw[0].get("_url"):
            top_u = str(sorted_raw[0]["_url"])
            if not any(u == top_u for u, _, _ in probe_candidates):
                probe_candidates.append(
                    (
                        top_u,
                        {str(k): str(v) for k, v in (data.get("http_headers") or {}).items() if k and v},
                        bool(sorted_raw[0].get("_hasAudio", True)),
                    )
                )
        for cand_u, cand_hdrs, cand_audio in probe_candidates:
            probed_len = _head_content_length(cand_u, cand_hdrs, timeout=6)
            if probed_len > 0:
                if not cand_audio and best_audio_size > 0:
                    probed_len += best_audio_size
                top_bytes = probed_len
                if sorted_raw and sorted_raw[0]["estBytes"] == 0:
                    sorted_raw[0]["estBytes"] = top_bytes
                break

    # Fill any remaining 0-byte quality tiers using resolution + duration fallback so UI never hides Est. size
    for item in sorted_raw:
        if item["estBytes"] <= 0 and duration > 0:
            est = _fallback_video_bytes(int(item["height"]), duration, int(item.get("_fps") or 30))
            if est > 0:
                item["estBytes"] = est + best_audio_size

    if top_bytes <= 0:
        if sorted_raw and sorted_raw[0]["estBytes"] > 0:
            top_bytes = sorted_raw[0]["estBytes"]
        elif duration > 0:
            h_hint = min(int(data.get("width") or 0), int(data.get("height") or 0)) if data.get("width") and data.get("height") else int(data.get("height") or 720)
            top_bytes = _fallback_video_bytes(h_hint or 720, duration, int(data.get("fps") or 30)) + best_audio_size

    sorted_heights = [
        {k: v for k, v in item.items() if k not in ("_exact", "_fps", "_url", "_hasAudio")}
        for item in sorted_raw
    ]
    quality_options = [
        {"id": "best", "label": "Best Available", "height": 9999, "estBytes": top_bytes},
        *sorted_heights,
    ]

    return {
        "url": clean,
        "title": data.get("title") or "Untitled Media",
        "uploader": data.get("uploader") or data.get("channel") or "",
        "extractor": data.get("extractor_key") or "",
        "thumbnail": data.get("thumbnail") or "",
        "duration": duration,
        "durationText": _format_duration(duration),
        "qualities": quality_options,
        "availableCodecs": sorted(available_codecs),
        "mediaType": "video",
        "estBytes": top_bytes,
        "bestAudioBytes": best_audio_size,
        "isPlaylist": False,
        "hasPlaylist": has_playlist_context(clean),
        "_previewStream": preview_stream,
    }


def build_download_args(
    *,
    ytdlp_exe: Path,
    ffmpeg_exe: Path | None,
    url: str,
    output_template: Path | str,
    preset: str = "best",
    format_selector: str = "best",
    trim_start: str = "",
    trim_end: str = "",
    cookies_browser: str = "none",
    cookies_file: str = "",
    sponsorblock: bool = False,
    subtitles: bool = False,
    strip_metadata: bool = False,
    fallback_client: bool = False,
    write_info_json: bool = False,
    advanced: dict[str, Any] | None = None,
) -> list[str]:
    """Build fast yt-dlp download CLI arguments (stream-copy trim, parallel fragments, JS runtime)."""
    args = [
        str(ytdlp_exe),
        "--newline",
        "--no-playlist",
        "--no-part",
        "--retries",
        "3",
        "--fragment-retries",
        "3",
        "--concurrent-fragments",
        "4",
        "--output",
        str(output_template),
    ]

    if write_info_json:
        args.append("--write-info-json")

    js_rt = detect_js_runtime()
    if js_rt:
        args.extend(["--js-runtimes", js_rt])

    if fallback_client and _is_youtube_url(url):
        args.extend(["--extractor-args", "youtube:player_client=web_embedded,android_vr,web"])

    if ffmpeg_exe and ffmpeg_exe.is_file():
        args.extend(["--ffmpeg-location", str(ffmpeg_exe.parent)])

    args.extend(build_cookie_args(cookies_browser, cookies_file))

    adv = advanced if isinstance(advanced, dict) and advanced.get("enabled") else None

    if adv and adv.get("mediaKind") == "audio":
        afmt = str(adv.get("audioFormat") or "mp3").lower().strip()
        if afmt not in ("mp3", "flac", "wav", "opus", "m4a", "aac", "vorbis"):
            afmt = "mp3"
        abitrate = str(adv.get("audioBitrate") or "0").strip()
        args.extend(["-f", "bestaudio/best", "-x", "--audio-format", afmt, "--audio-quality", abitrate])
        if not strip_metadata:
            if afmt in ("mp3", "m4a", "opus"):
                args.append("--embed-thumbnail")
            if afmt not in ("wav", "aac"):
                args.append("--add-metadata")
    elif adv:
        container = str(adv.get("container") or "mp4").lower().strip()
        is_anim_adv = container in ("gif", "webp")
        if container not in ("mp4", "mkv", "webm", "mov", "avi", "flv", "gif", "webp"):
            container = "mp4"
        merge_container = "mp4" if is_anim_adv else container
        codec = str(adv.get("videoCodec") or "auto").lower().strip()
        max_h = _safe_int(adv.get("maxHeight"), default=0, lo=0, hi=4320)
        max_fps = _safe_int(adv.get("maxFps"), default=0, lo=0, hi=240)

        # Resolve optional res:N selector from Quality dropdown when maxHeight is Auto
        res_cap = max_h
        if res_cap <= 0 and format_selector.startswith("res:"):
            try:
                res_cap = max(0, int(format_selector.split(":", 1)[1]))
            except ValueError:
                res_cap = 0
        if is_anim_adv and res_cap <= 0:
            res_cap = 720

        fps_f = f"[fps<={max_fps}]" if (max_fps > 0 and not is_anim_adv) else ""
        codec_variants: dict[str, list[str]] = {
            "h264": ["[vcodec^=avc1]"],
            "h265": ["[vcodec^=hev1]", "[vcodec^=hvc1]", "[vcodec^=hevc]"],
            "vp9": ["[vcodec^=vp09]", "[vcodec^=vp9]"],
            "av1": ["[vcodec^=av01]"],
        }
        variants = [] if is_anim_adv else codec_variants.get(codec, [])
        best_a = "bestaudio[format_id!*=drc]"

        if is_anim_adv:
            fmt = "bestvideo[vcodec^=avc1]/bestvideo/b"
        elif format_selector and format_selector != "best" and not format_selector.startswith("res:") and res_cap == 0 and not variants and not fps_f:
            fmt = format_selector
        elif variants:
            parts = [f"bestvideo{fps_f}{v}+{best_a}" for v in variants]
            parts.extend([f"bestvideo{fps_f}{v}+bestaudio" for v in variants])
            parts.extend([f"bestvideo{fps_f}+{best_a}", f"bestvideo{fps_f}+bestaudio", f"best{fps_f}", "best"])
            fmt = "/".join(parts)
        elif fps_f:
            fmt = f"bestvideo{fps_f}+{best_a}/bestvideo{fps_f}+bestaudio/best{fps_f}/best"
        else:
            fmt = f"bestvideo+{best_a}/bestvideo+bestaudio/bv*+ba/b"

        # Keep lang first so YouTube original audio beats higher-bitrate AI auto-dubs;
        # res = shorter side (orientation-independent for 16:9 and 9:16 Shorts/Reels)
        sort_parts = ["lang", f"res:{res_cap}" if res_cap > 0 else "res"]
        sort_parts.append(f"fps:{max_fps}" if (max_fps > 0 and not is_anim_adv) else "fps")
        sort_parts.extend(["vbr", "abr"])
        args.extend(["-S", ",".join(sort_parts), "-f", fmt, "--merge-output-format", merge_container])
    elif preset == "audio_mp3":
        args.extend([
            "-f", "bestaudio/best",
            "-x",
            "--audio-format", "mp3",
            "--audio-quality", "0",
        ])
        if not strip_metadata:
            args.extend(["--embed-thumbnail", "--add-metadata"])
    elif preset == "audio_flac":
        args.extend([
            "-f", "bestaudio/best",
            "-x",
            "--audio-format", "flac",
        ])
        if not strip_metadata:
            args.append("--add-metadata")
    elif preset == "audio_wav":
        args.extend([
            "-f", "bestaudio/best",
            "-x",
            "--audio-format", "wav",
        ])
    elif preset in ("gif", "webp"):
        cap_res = 720
        fmt = "bestvideo[vcodec^=avc1]/bestvideo/b"
        args.extend(["-S", f"res:{cap_res},fps,vbr", "-f", fmt, "--merge-output-format", "mp4"])
    elif preset in ("discord_10", "discord_20", "discord_25", "discord_50"):
        cap_res = 720 if preset == "discord_10" else 1080
        fmt = (
            "bestvideo[vcodec^=avc1]+bestaudio[format_id!*=drc][ext=m4a]/"
            "bestvideo[vcodec^=avc1]+bestaudio[format_id!*=drc]/"
            "bestvideo+bestaudio[format_id!*=drc]/bestvideo+bestaudio/b"
        )
        args.extend(["-S", f"lang,res:{cap_res},fps,vbr,abr", "-f", fmt, "--merge-output-format", "mp4"])
    else:
        res_cap = 0
        if format_selector and format_selector.startswith("res:"):
            try:
                res_cap = max(0, int(format_selector.split(":", 1)[1]))
            except ValueError:
                res_cap = 0
        if format_selector and format_selector != "best" and not format_selector.startswith("res:"):
            fmt = format_selector
        else:
            fmt = "bestvideo+bestaudio[format_id!*=drc]/bestvideo+bestaudio/bv*+ba/b"
        sort_spec = f"lang,res:{res_cap},fps,vbr,abr" if res_cap > 0 else "lang,res,fps,vbr,abr"
        args.extend(["-S", sort_spec, "-f", fmt, "--merge-output-format", "mp4"])

    if strip_metadata:
        args.extend(["--postprocessor-args", "ffmpeg_o:-map_metadata -1"])

    s = trim_start.strip().replace(",", ".")
    e = trim_end.strip().replace(",", ".")
    if s or e:
        start_val = s or "0:00"
        end_val = e or "inf"
        args.extend(["--download-sections", f"*{start_val}-{end_val}"])

    if sponsorblock:
        args.extend(["--sponsorblock-remove", "sponsor,selfpromo,interaction"])

    is_audio_only = bool((adv and adv.get("mediaKind") == "audio") or (not adv and preset.startswith("audio_")))
    is_anim = bool(
        (adv and adv.get("mediaKind") != "audio" and str(adv.get("container") or "").lower() in ("gif", "webp"))
        or (not adv and preset in ("gif", "webp"))
    )
    if subtitles and not is_audio_only and not is_anim:
        args.extend(["--write-subs", "--write-auto-subs", "--sub-langs", "en,pl", "--embed-subs"])

    args.extend(["--", url.strip()])
    return args


def _read_info_json_title(stage_dir: Path) -> str:
    for meta_file in stage_dir.glob("*.info.json"):
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8", errors="replace"))
            extracted = str(meta.get("title") or meta.get("fulltitle") or "").strip()
            if extracted:
                return extracted
        except Exception:
            pass
    return ""


def _execute_ytdlp(
    cmd: list[str],
    *,
    cwd: Path,
    ctx: JobContext,
    trim_duration: float,
    dl_cap: float,
    resolve_live_title: bool = False,
) -> tuple[int, str, bool]:
    """Run yt-dlp subprocess, stream progress, update live title, and detect YouTube 403 errors."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=_utf8_env(),
        cwd=str(cwd),
        creationflags=flags,
    )
    ctx.register_process(proc)

    last_err = ""
    saw_403 = False
    title_resolved = not resolve_live_title
    assert proc.stdout is not None
    buf = ""
    while True:
        chunk = proc.stdout.read(256)
        if not chunk:
            break
        if ctx.is_cancelled:
            break
        buf += chunk
        while "\r" in buf or "\n" in buf:
            idx_r = buf.find("\r")
            idx_n = buf.find("\n")
            sep = min(i for i in (idx_r, idx_n) if i != -1)
            stripped = buf[:sep].strip()
            buf = buf[sep + 1 :]
            if not stripped:
                continue
            last_err = stripped
            if "403 Forbidden" in stripped or "3436169992" in stripped:
                saw_403 = True

            if not title_resolved and ("[download]" in stripped or "[info]" in stripped):
                live_title = _read_info_json_title(cwd)
                if live_title:
                    ctx.update(title=live_title)
                    title_resolved = True

            pct, speed, eta = parse_progress_line(stripped)
            if pct is not None:
                scaled = (pct / 100.0) * dl_cap
                ctx.update(progress=scaled, stage="Downloading...", speed=speed, eta=eta)
            elif trim_duration > 0:
                tm = _FFMPEG_TIME_RE.search(stripped)
                if tm:
                    cur = int(tm.group(1)) * 3600 + int(tm.group(2)) * 60 + float(tm.group(3))
                    ratio = max(0.0, min(1.0, cur / trim_duration))
                    sp = _FFMPEG_SPEED_RE.search(stripped)
                    eta_txt = ""
                    if sp:
                        mult = float(sp.group(1))
                        if mult > 0.05 and trim_duration > cur:
                            eta_txt = format_eta_seconds((trim_duration - cur) / mult)
                    ctx.update(
                        progress=5.0 + ratio * (dl_cap - 5.0),
                        stage="Downloading clip...",
                        speed="",
                        eta=eta_txt,
                    )
            if "[Merger]" in stripped or "[ExtractAudio]" in stripped:
                ctx.update(progress=dl_cap, stage="Merging streams...", speed="", eta="")

    ret = proc.wait()
    ctx.register_process(None)
    return (ret, last_err, saw_403)


def run_grab_job(
    ctx: JobContext,
    *,
    ytdlp_exe: Path,
    ffmpeg_exe: Path | None,
    ffprobe_exe: Path | None,
    temp_root: Path,
    output_dir: Path,
    url: str,
    title: str,
    preset: str = "best",
    format_selector: str = "best",
    trim_start: str = "",
    trim_end: str = "",
    cookies_browser: str = "none",
    cookies_file: str = "",
    sponsorblock: bool = False,
    subtitles: bool = False,
    strip_metadata: bool = False,
    overwrite: bool = False,
    advanced: dict[str, Any] | None = None,
) -> list[str]:
    """Execute a fast Grab download job (video/audio via yt-dlp OR direct image/gallery fallback)."""
    adv_enabled = isinstance(advanced, dict) and bool(advanced.get("enabled"))
    adv_container = str((advanced or {}).get("container") or "mp4").lower().strip()
    anim_target = ""
    if adv_enabled and (advanced or {}).get("mediaKind") != "audio" and adv_container in ("gif", "webp"):
        anim_target = adv_container
    elif (not adv_enabled) and preset in ("gif", "webp"):
        anim_target = preset

    if is_direct_image_url(url):
        return download_image_grab_job(
            ctx,
            url=url,
            title=title,
            output_dir=output_dir,
            temp_root=temp_root,
            overwrite=overwrite,
            target_format=anim_target,
        )

    validate_trim_range(trim_start, trim_end)
    needs_real_title = not title or title.strip().startswith(("http://", "https://"))
    safe_title = sanitize_filename(title or "download")
    output_dir.mkdir(parents=True, exist_ok=True)
    temp_root.mkdir(parents=True, exist_ok=True)

    trim_duration = 0.0
    if trim_end.strip():
        s_sec = parse_timestamp_seconds(trim_start) if trim_start.strip() else 0.0
        e_sec = parse_timestamp_seconds(trim_end)
        if e_sec > s_sec:
            trim_duration = e_sec - s_sec

    is_discord = (not adv_enabled) and preset in ("discord_10", "discord_20", "discord_25", "discord_50")
    dl_cap = 55.0 if (is_discord or anim_target) else 95.0

    with tempfile.TemporaryDirectory(dir=str(temp_root), prefix="grab_") as staging:
        stage_dir = Path(staging)
        out_template = "media.%(ext)s"

        ret = 1
        last_err = ""
        for attempt in range(2):
            if ctx.is_cancelled:
                return []
            cmd = build_download_args(
                ytdlp_exe=ytdlp_exe,
                ffmpeg_exe=ffmpeg_exe,
                url=url,
                output_template=out_template,
                preset=preset,
                format_selector=format_selector,
                trim_start=trim_start,
                trim_end=trim_end,
                cookies_browser=cookies_browser,
                cookies_file=cookies_file,
                sponsorblock=sponsorblock,
                subtitles=subtitles,
                strip_metadata=strip_metadata,
                fallback_client=(attempt == 1),
                write_info_json=needs_real_title,
                advanced=advanced,
            )
            ctx.update(
                progress=3.0,
                stage="Retrying stream..." if attempt == 1 else "Fetching streams...",
                speed="",
                eta="",
            )
            ret, last_err, saw_403 = _execute_ytdlp(
                cmd,
                cwd=stage_dir,
                ctx=ctx,
                trim_duration=trim_duration,
                dl_cap=dl_cap,
                resolve_live_title=needs_real_title,
            )
            if ctx.is_cancelled:
                return []
            if ret == 0:
                break
            if not saw_403 or not _is_youtube_url(url):
                break
            for leftover in stage_dir.iterdir():
                try:
                    if leftover.is_file():
                        leftover.unlink(missing_ok=True)
                except OSError:
                    pass

        if ret != 0:
            # Fallback to direct image / Reddit gallery / og:image when yt-dlp finds no video
            lower_err = last_err.lower()
            if any(
                marker in lower_err
                for marker in ("no video", "unsupported url", "no media", "not a video", "requested format")
            ):
                try:
                    return download_image_grab_job(
                        ctx,
                        url=url,
                        title=title,
                        output_dir=output_dir,
                        temp_root=temp_root,
                        overwrite=overwrite,
                        target_format=anim_target,
                    )
                except Exception:
                    pass
            raise RuntimeError(f"yt-dlp failed ({ret}): {last_err[:280]}")

        # Recover real title from .info.json when user skipped Inspect
        if needs_real_title:
            for meta_file in stage_dir.glob("*.info.json"):
                try:
                    meta = json.loads(meta_file.read_text(encoding="utf-8", errors="replace"))
                    extracted = str(meta.get("title") or meta.get("fulltitle") or "").strip()
                    if extracted:
                        safe_title = sanitize_filename(extracted)
                        ctx.update(title=extracted)
                except Exception:
                    pass

        all_files = [
            p for p in stage_dir.iterdir()
            if p.is_file()
            and p.suffix.lower() not in (".part", ".ytdl", ".temp", ".json")
            and not p.name.endswith(".info.json")
        ]
        produced = [p for p in all_files if p.suffix.lower() not in _SIDECAR_EXTS] or all_files
        if not produced:
            raise RuntimeError("Download finished but no output file was produced")

        primary_file = max(produced, key=lambda p: p.stat().st_size)
        final_name = sanitize_filename(f"{safe_title}{primary_file.suffix}")

        if anim_target:
            if not ffmpeg_exe or not ffmpeg_exe.is_file():
                raise RuntimeError(f"FFmpeg is required for {anim_target.upper()} conversion")
            anim_fps = _safe_int((advanced or {}).get("maxFps"), default=0, lo=0, hi=30) if adv_enabled else 15
            if anim_fps <= 0:
                anim_fps = 15
            anim_max_h = _safe_int((advanced or {}).get("maxHeight"), default=0, lo=0, hi=1080) if adv_enabled else 0
            converted = stage_dir / f"animated.{anim_target}"
            convert_video_to_animated(
                ffmpeg_exe=ffmpeg_exe,
                ffprobe_exe=ffprobe_exe,
                input_path=primary_file,
                output_path=converted,
                target_format=anim_target,
                fps=anim_fps,
                max_height=anim_max_h,
                strip_metadata=strip_metadata,
                ctx=ctx,
                progress_base=dl_cap,
            )
            primary_file = converted
            final_name = sanitize_filename(f"{safe_title}.{anim_target}")
        elif is_discord:
            if not ffmpeg_exe or not ffmpeg_exe.is_file():
                raise RuntimeError("FFmpeg is required for Discord target-size compression")
            discord_map = {
                "discord_10": (9.5, 10),
                "discord_20": (19.0, 20),
                "discord_25": (24.0, 25),
                "discord_50": (48.0, 50),
            }
            target_mb, label_mb = discord_map.get(preset, (9.5, 10))
            ctx.update(
                progress=dl_cap,
                stage=f"Compressing for Discord ({label_mb} MB)...",
                speed="",
                eta="",
            )
            compressed = stage_dir / "compressed.mp4"
            compress_to_target_mb(
                ffmpeg_exe=ffmpeg_exe,
                ffprobe_exe=ffprobe_exe,
                input_path=primary_file,
                output_path=compressed,
                target_mb=target_mb,
                temp_dir=stage_dir,
                strip_metadata=strip_metadata,
                ctx=ctx,
                progress_base=dl_cap,
            )
            primary_file = compressed
            final_name = sanitize_filename(f"{safe_title}_discord{label_mb}mb.mp4")

        final_dst = safe_move(
            primary_file,
            output_dir / final_name,
            overwrite=overwrite,
        )
        return [str(final_dst)]
