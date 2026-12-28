"""Application service layer & REST route dispatcher for WolfMedia."""

from __future__ import annotations

import secrets
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..core.browsers import detect_browsers
from ..core.config import ConfigStore
from ..core.fs_safe import open_in_explorer
from ..core.hardware import detect_hardware
from ..core.media_detect import classify_local_file
from ..core.paths import AppPaths, is_packaged
from ..core.queue_manager import QueueManager
from ..core.stash_io import MAX_STASH_ITEMS, parse_stash_bytes, parse_stash_file, validate_http_url
from ..core.tools_manager import ToolsManager
from ..core.win_chrome import normalize_theme_id
from ..engines.enhance_engine import EnhanceRegistry
from ..engines.ffmpeg_engine import (
    generate_media_preview,
    probe_media_info,
    run_batch_media_forge,
)
from ..engines.image_engine import (
    HEIF_SUPPORTED,
    build_image_compare_result,
    format_bytes,
    generate_ab_preview,
    run_batch_image_forge,
)
from ..engines.ytdlp_engine import expand_playlist_url, inspect_url, run_grab_job
from ..version import APP_NAME, APP_TITLE, APP_VERSION, AUTHOR


class WolfMediaService:
    """Facade holding all backend engines and stateful services cleanly."""

    def __init__(self, paths: AppPaths) -> None:
        self.paths = paths
        self.config = ConfigStore(paths)
        self.tools = ToolsManager(paths)
        self.enhance = EnhanceRegistry(paths)
        self.queue = QueueManager(max_workers=int(self.config.get_config().get("max_concurrent_jobs", 2)))

        self._hw_lock = threading.Lock()
        self._hardware_cache: dict[str, Any] | None = None

        self._media_lock = threading.Lock()
        self._media_tokens: dict[str, Path] = {}
        self._path_to_token: dict[str, str] = {}
        self._stream_tokens: dict[str, dict[str, Any]] = {}

        self.active_port: int = 0
        self._ext_lock = threading.Lock()
        self._ext_inbox: list[dict[str, Any]] = []
        self._ext_inspect_listener: Callable[[dict[str, Any]], bool] | None = None
        self._ext_queue_listener: Callable[[], None] | None = None
        self._ext_theme_listener: Callable[[str], None] | None = None
        self._ext_prefs_listener: Callable[[dict[str, Any]], None] | None = None

    def register_media_path(self, path: Path) -> str:
        resolved = str(Path(path).resolve())
        with self._media_lock:
            existing = self._path_to_token.get(resolved)
            if existing:
                return existing
            token = secrets.token_urlsafe(16)
            self._media_tokens[token] = Path(resolved)
            self._path_to_token[resolved] = token
            return token

    def media_url_for(self, path: Path) -> str:
        token = self.register_media_path(path)
        try:
            ver = path.stat().st_mtime_ns
        except OSError:
            ver = 0
        return f"/api/media/file?token={token}&v={ver}"

    def resolve_media_token(self, token: str) -> Path | None:
        with self._media_lock:
            return self._media_tokens.get(token)

    def register_stream(self, stream_info: dict[str, Any]) -> str:
        token = secrets.token_urlsafe(16)
        with self._media_lock:
            # Keep bounded to last 20 inspected streams
            if len(self._stream_tokens) >= 20:
                oldest = next(iter(self._stream_tokens))
                self._stream_tokens.pop(oldest, None)
            self._stream_tokens[token] = stream_info
        return token

    def resolve_stream_token(self, token: str) -> dict[str, Any] | None:
        with self._media_lock:
            return self._stream_tokens.get(token)

    def set_ext_listeners(
        self,
        *,
        on_inspect: Callable[[dict[str, Any]], bool] | None = None,
        on_queue: Callable[[], None] | None = None,
        on_theme: Callable[[str], None] | None = None,
        on_prefs: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        with self._ext_lock:
            self._ext_inspect_listener = on_inspect
            self._ext_queue_listener = on_queue
            self._ext_theme_listener = on_theme
            self._ext_prefs_listener = on_prefs

    def drain_ext_inbox(self) -> list[dict[str, Any]]:
        with self._ext_lock:
            items = list(self._ext_inbox)
            self._ext_inbox.clear()
            return items

    def get_health(self) -> dict[str, Any]:
        return {
            "ok": True,
            "appName": APP_NAME,
            "appTitle": APP_TITLE,
            "version": APP_VERSION,
            "author": AUTHOR,
            "packaged": is_packaged(),
            "heifSupported": HEIF_SUPPORTED,
            "dataDir": str(self.paths.data_dir),
            "port": self.active_port,
        }

    def ext_ping(self) -> dict[str, Any]:
        cfg = self.config.get_config()
        q = self.queue.list_jobs()
        return {
            "ok": True,
            "appName": APP_NAME,
            "version": APP_VERSION,
            "port": self.active_port,
            "theme": str(cfg.get("theme_accent") or "crimson-wheat"),
            "lang": "pl" if cfg.get("language") == "pl" else "en",
            "extAutoBatch": bool(cfg.get("ext_auto_batch", True)),
            "activeJobs": int(q.get("activeCount") or 0),
            "totalJobs": len(q.get("jobs") or []),
            "toolsReady": bool(self.tools.get_ytdlp_path() and self.tools.get_ffmpeg_path()),
        }

    def ext_presets(self) -> dict[str, Any]:
        all_presets = self.config.list_presets()
        grab_presets = [
            {
                "id": str(p.get("id") or ""),
                "name": str(p.get("name") or "Custom Preset"),
                "options": p.get("options") if isinstance(p.get("options"), dict) else {},
            }
            for p in all_presets
            if p.get("category") == "grab"
        ]
        simple = [
            {"id": "best", "labelEn": "Video (MP4)", "labelPl": "Wideo (MP4)"},
            {"id": "gif", "labelEn": "GIF", "labelPl": "GIF"},
            {"id": "webp", "labelEn": "WebP", "labelPl": "WebP"},
            {"id": "discord_10", "labelEn": "Discord 10 MB", "labelPl": "Discord 10 MB"},
            {"id": "discord_20", "labelEn": "Discord 20 MB", "labelPl": "Discord 20 MB"},
            {"id": "discord_50", "labelEn": "Discord 50 MB", "labelPl": "Discord 50 MB"},
            {"id": "audio_mp3", "labelEn": "MP3", "labelPl": "MP3"},
            {"id": "audio_flac", "labelEn": "FLAC", "labelPl": "FLAC"},
            {"id": "audio_wav", "labelEn": "WAV", "labelPl": "WAV"},
        ]
        return {
            "simple": simple,
            "custom": grab_presets,
            "defaultOutputDir": str(self.config.get_output_dir()),
        }

    def _extract_ext_items(self, payload: dict[str, Any]) -> tuple[list[dict[str, str]], int]:
        raw_items: list[dict[str, Any]] = []
        if isinstance(payload.get("items"), list):
            for entry in payload["items"][:MAX_STASH_ITEMS]:
                if isinstance(entry, dict):
                    raw_items.append(entry)
                elif isinstance(entry, str):
                    raw_items.append({"url": entry})
        elif isinstance(payload.get("urls"), list):
            for u in payload["urls"][:MAX_STASH_ITEMS]:
                raw_items.append({"url": u})
        elif payload.get("url"):
            raw_items.append({"url": payload.get("url"), "title": payload.get("title") or ""})

        valid: list[dict[str, str]] = []
        seen: set[str] = set()
        skipped = 0
        for item in raw_items:
            clean_url, _err = validate_http_url(item.get("url"))
            if not clean_url or clean_url in seen:
                skipped += 1
                continue
            seen.add(clean_url)
            valid.append(
                {
                    "url": clean_url,
                    "title": str(item.get("title") or "").strip()[:300],
                }
            )
        return (valid, skipped)

    def ext_inspect(self, payload: dict[str, Any]) -> dict[str, Any]:
        valid, skipped = self._extract_ext_items(payload)
        if not valid:
            raise ValueError("No valid http:// or https:// URLs provided.")

        event = {
            "urls": [it["url"] for it in valid],
            "titles": [it["title"] for it in valid],
            "mode": "batch" if len(valid) > 1 else "single",
        }
        with self._ext_lock:
            listener = self._ext_inspect_listener

        delivered = False
        if listener is not None:
            try:
                delivered = bool(listener(event))
            except Exception:
                delivered = False

        if not delivered:
            with self._ext_lock:
                self._ext_inbox.append(event)
                if len(self._ext_inbox) > 10:
                    self._ext_inbox = self._ext_inbox[-10:]

        return {"ok": True, "count": len(valid), "skipped": skipped}

    def ext_queue(self, payload: dict[str, Any]) -> dict[str, Any]:
        valid, skipped = self._extract_ext_items(payload)
        if not valid:
            raise ValueError("No valid http:// or https:// URLs provided.")

        cfg = self.config.get_config()
        preset_aliases = {
            "mp3": "audio_mp3",
            "flac": "audio_flac",
            "wav": "audio_wav",
            "discord_25": "discord_20",
        }
        raw_preset = str(payload.get("preset") or "best").strip()
        preset = preset_aliases.get(raw_preset, raw_preset)
        if preset not in (
            "best",
            "gif",
            "webp",
            "discord_10",
            "discord_20",
            "discord_50",
            "audio_mp3",
            "audio_flac",
            "audio_wav",
        ):
            preset = "best"
        custom_preset_id = str(payload.get("customPresetId") or "").strip()

        advanced: dict[str, Any] | None = None
        sponsorblock = bool(cfg.get("sponsorblock_default", False))
        subtitles = False
        strip_metadata = bool(cfg.get("strip_exif_default", True))

        if custom_preset_id:
            for p in self.config.list_presets():
                if p.get("id") == custom_preset_id and p.get("category") == "grab":
                    opts = p.get("options") if isinstance(p.get("options"), dict) else {}
                    raw_adv = opts.get("advanced")
                    if isinstance(raw_adv, dict):
                        advanced = {**raw_adv, "enabled": True}
                    if isinstance(opts.get("sponsorblock"), bool):
                        sponsorblock = opts["sponsorblock"]
                    if isinstance(opts.get("subtitles"), bool):
                        subtitles = opts["subtitles"]
                    if isinstance(opts.get("stripMetadata"), bool):
                        strip_metadata = opts["stripMetadata"]
                    break

        cookies_browser = str(cfg.get("default_cookies_browser") or "none")
        cookies_file = str(cfg.get("cookies_file") or "")
        output_dir = str(self.config.get_output_dir())

        jobs: list[dict[str, Any]] = []
        for item in valid:
            job = self.grab_start(
                {
                    "url": item["url"],
                    "title": item["title"],
                    "preset": preset,
                    "formatSelector": "best",
                    "cookiesBrowser": cookies_browser,
                    "cookiesFile": cookies_file,
                    "sponsorblock": sponsorblock,
                    "subtitles": subtitles,
                    "stripMetadata": strip_metadata,
                    "outputDir": output_dir,
                    "advanced": advanced,
                }
            )
            jobs.append({"id": job["id"], "title": job["title"]})

        with self._ext_lock:
            listener = self._ext_queue_listener
        if listener is not None:
            try:
                listener()
            except Exception:
                pass

        return {
            "ok": True,
            "queuedCount": len(jobs),
            "skippedCount": skipped,
            "jobs": jobs,
        }

    def ext_set_theme(self, payload: dict[str, Any]) -> dict[str, Any]:
        theme = normalize_theme_id(str(payload.get("theme") or ""))
        self.config.update_config({"theme_accent": theme})
        with self._ext_lock:
            listener = self._ext_theme_listener
        if listener is not None:
            try:
                listener(theme)
            except Exception:
                pass
        return {"ok": True, "theme": theme}

    def ext_set_prefs(self, payload: dict[str, Any]) -> dict[str, Any]:
        patch: dict[str, Any] = {}
        if "extAutoBatch" in payload:
            patch["ext_auto_batch"] = bool(payload.get("extAutoBatch"))
        elif "ext_auto_batch" in payload:
            patch["ext_auto_batch"] = bool(payload.get("ext_auto_batch"))
        if patch:
            updated = self.config.update_config(patch)
        else:
            updated = self.config.get_config()
        prefs = {"extAutoBatch": bool(updated.get("ext_auto_batch", True))}
        with self._ext_lock:
            listener = self._ext_prefs_listener
        if listener is not None:
            try:
                listener(prefs)
            except Exception:
                pass
        return {"ok": True, **prefs}

    def import_stash(self, payload: dict[str, Any]) -> dict[str, Any]:
        raw_path = str(payload.get("path") or "").strip()
        if raw_path:
            return parse_stash_file(Path(raw_path))
        content = payload.get("content")
        if isinstance(content, str):
            return parse_stash_bytes(content.encode("utf-8"))
        raise ValueError("Provide a stash file path or JSON content.")

    def get_hardware(self, force_refresh: bool = False) -> dict[str, Any]:
        with self._hw_lock:
            if self._hardware_cache is None or force_refresh:
                self._hardware_cache = detect_hardware()
            return self._hardware_cache

    def scan_paths(self, raw_paths: list[str]) -> tuple[list[dict[str, Any]], list[str]]:
        """Expand files and directories into deduplicated media entries (with magic-header fallback)."""
        found: list[tuple[Path, str, str]] = []
        skipped: list[str] = []
        seen: set[str] = set()

        def _add_file(p: Path) -> None:
            key = str(p.resolve()).lower()
            if key in seen:
                return
            seen.add(key)
            try:
                if p.stat().st_size <= 0:
                    skipped.append(p.name)
                    return
            except OSError:
                skipped.append(p.name)
                return
            kind, ext = classify_local_file(p)
            if kind:
                found.append((p.resolve(), kind, ext or p.suffix.lstrip(".").lower()))
            else:
                skipped.append(p.name)

        for raw in raw_paths:
            if not raw:
                continue
            p = Path(raw)
            if p.is_file():
                _add_file(p)
            elif p.is_dir():
                for child in sorted(p.rglob("*")):
                    if child.is_file():
                        _add_file(child)

        items: list[dict[str, Any]] = []
        for p, kind, ext in found[:1000]:
            size_bytes = p.stat().st_size
            items.append(
                {
                    "path": str(p),
                    "name": p.name,
                    "ext": ext,
                    "kind": kind,
                    "sizeBytes": size_bytes,
                    "sizeText": format_bytes(size_bytes),
                    "previewUrl": self.media_url_for(p),
                }
            )
        return (items, skipped[:20])

    def update_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        updated = self.config.update_config(patch)
        if "max_concurrent_jobs" in patch:
            self.queue.set_max_workers(int(updated.get("max_concurrent_jobs", 2)))
        return updated

    def get_browsers(self) -> list[dict[str, Any]]:
        return detect_browsers()

    def grab_expand(self, payload: dict[str, Any]) -> dict[str, Any]:
        ytdlp = self.tools.get_ytdlp_path()
        if not ytdlp:
            raise RuntimeError("yt-dlp is not installed yet. Click 'Install Tools' in the top bar.")
        url = str(payload.get("url") or "").strip()
        cookies = str(payload.get("cookiesBrowser") or "none")
        cookies_file = str(payload.get("cookiesFile") or "")
        max_items = int(payload.get("maxItems") or 200)
        return expand_playlist_url(
            ytdlp,
            url,
            cookies_browser=cookies,
            cookies_file=cookies_file,
            max_items=max_items,
        )

    def grab_inspect(self, payload: dict[str, Any]) -> dict[str, Any]:
        ytdlp = self.tools.get_ytdlp_path()
        if not ytdlp:
            raise RuntimeError("yt-dlp is not installed yet. Click 'Install Tools' in the top bar.")
        url = str(payload.get("url") or "").strip()
        cookies = str(payload.get("cookiesBrowser") or "none")
        cookies_file = str(payload.get("cookiesFile") or "")
        result = inspect_url(ytdlp, url, cookies_browser=cookies, cookies_file=cookies_file)
        stream_info = result.pop("_previewStream", None)
        image_info = result.pop("_previewImage", None)
        if isinstance(stream_info, dict) and stream_info.get("url"):
            tok = self.register_stream(stream_info)
            result["previewStreamUrl"] = f"/api/grab/stream?token={tok}"
            result["previewHasAudio"] = bool(stream_info.get("hasAudio", True))
        else:
            result["previewStreamUrl"] = ""
            result["previewHasAudio"] = False
        if isinstance(image_info, dict) and image_info.get("url"):
            img_tok = self.register_stream(image_info)
            result["thumbnail"] = f"/api/grab/stream?token={img_tok}"
        return result

    def grab_start(self, payload: dict[str, Any]) -> dict[str, Any]:
        ytdlp = self.tools.get_ytdlp_path()
        if not ytdlp:
            raise RuntimeError("yt-dlp is not installed yet. Click 'Install Tools' in the top bar.")
        ffmpeg = self.tools.get_ffmpeg_path()
        ffprobe = self.tools.get_ffprobe_path()

        url = str(payload.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            raise ValueError("Please paste a valid http:// or https:// URL.")
        title = str(payload.get("title") or "").strip()
        preset = str(payload.get("preset") or "best")
        format_selector = str(payload.get("formatSelector") or "best")
        trim_start = str(payload.get("trimStart") or "")
        trim_end = str(payload.get("trimEnd") or "")
        cookies = str(payload.get("cookiesBrowser") or "none")
        cookies_file = str(payload.get("cookiesFile") or "")
        sponsorblock = bool(payload.get("sponsorblock", False))
        subtitles = bool(payload.get("subtitles", False))
        strip_metadata = bool(payload.get("stripMetadata", False))
        advanced = payload.get("advanced") if isinstance(payload.get("advanced"), dict) else None
        output_dir = Path(payload.get("outputDir") or self.config.get_output_dir())
        overwrite = bool(self.config.get_config().get("overwrite_existing", False))

        def _runner(ctx: Any) -> list[str]:
            return run_grab_job(
                ctx,
                ytdlp_exe=ytdlp,
                ffmpeg_exe=ffmpeg,
                ffprobe_exe=ffprobe,
                temp_root=self.paths.temp_dir,
                output_dir=output_dir,
                url=url,
                title=title,
                preset=preset,
                format_selector=format_selector,
                trim_start=trim_start,
                trim_end=trim_end,
                cookies_browser=cookies,
                cookies_file=cookies_file,
                sponsorblock=sponsorblock,
                subtitles=subtitles,
                strip_metadata=strip_metadata,
                overwrite=overwrite,
                advanced=advanced,
            )

        return self.queue.enqueue(
            kind="grab",
            title=title or url,
            runner=_runner,
            meta={"url": url, "preset": preset, "outputDir": str(output_dir)},
        )

    def forge_image_preview(self, payload: dict[str, Any]) -> dict[str, Any]:
        src = Path(str(payload.get("path") or ""))
        options = dict(payload.get("options") or {})
        preview_dir = self.paths.temp_dir / "ab_previews"
        result = generate_ab_preview(src, options, preview_dir)
        result["beforeUrl"] = self.media_url_for(Path(result["beforePath"]))
        result["afterUrl"] = self.media_url_for(Path(result["afterPath"]))
        return result

    def forge_compare_result(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Resolve a completed Convert job's real saved output file for Before/After comparison."""
        kind = str(payload.get("kind") or "media").lower().strip()
        before = Path(str(payload.get("beforePath") or ""))
        raw_outputs = [Path(str(p)) for p in (payload.get("outputPaths") or []) if p]
        raw_map = payload.get("outputMap")
        matched: Path | None = None

        if isinstance(raw_map, dict) and before:
            resolved_key = str(before.resolve())
            direct = raw_map.get(resolved_key) or raw_map.get(str(before))
            if not direct:
                low_key = resolved_key.lower()
                for k, v in raw_map.items():
                    if str(k).lower() == low_key:
                        direct = v
                        break
            if direct and Path(str(direct)).is_file():
                matched = Path(str(direct))

        if matched is None:
            existing = [p for p in raw_outputs if p.is_file()]
            if not existing:
                raise FileNotFoundError("Converted output file not found on disk")
            low_stem = before.stem.lower()
            for cand in existing:
                if cand.stem.lower() == low_stem or cand.stem.lower().startswith(low_stem + "_"):
                    matched = cand
                    break
            if matched is None:
                matched = existing[0]

        if kind == "image":
            preview_dir = self.paths.temp_dir / "ab_previews"
            res = build_image_compare_result(before, matched, preview_dir)
            res["beforeUrl"] = self.media_url_for(Path(res["beforePath"]))
            res["afterUrl"] = self.media_url_for(Path(res["afterPath"]))
            return res

        ffprobe = self.tools.get_ffprobe_path()
        info = probe_media_info(ffprobe, matched)
        src_info = probe_media_info(ffprobe, before) if before.is_file() else {}
        ext = matched.suffix.lstrip(".").lower() or "mp4"
        is_audio = (not info.get("hasVideo")) and (
            info.get("hasAudio")
            or ext in ("mp3", "wav", "flac", "ogg", "oga", "opus", "m4a", "aac")
        )
        dur = float(info.get("duration") or 0.0)
        size_bytes = matched.stat().st_size
        applied_br = ""
        if is_audio:
            if info.get("audioLossless"):
                applied_br = "lossless"
            elif info.get("audioBitrateKbps"):
                applied_br = f"{info['audioBitrateKbps']}k"

        return {
            "previewUrl": self.media_url_for(matched),
            "sizeBytes": size_bytes,
            "sizeText": format_bytes(size_bytes),
            "estFullBytes": size_bytes,
            "estFullSizeText": format_bytes(size_bytes),
            "durationSec": round(dur, 2),
            "clipDurationSec": round(dur, 2),
            "sourceDurationSec": round(float(src_info.get("duration") or 0.0), 2),
            "appliedBitrate": applied_br,
            "isPartial": False,
            "format": ext,
            "isAudio": is_audio,
            "fromSaved": True,
            "savedName": matched.name,
            "savedPath": str(matched),
        }

    def forge_image_run(self, payload: dict[str, Any]) -> dict[str, Any]:
        files = [str(f) for f in (payload.get("files") or []) if f]
        if not files:
            raise ValueError("No image files selected")
        options = dict(payload.get("options") or {})
        output_dir = Path(payload.get("outputDir") or (self.config.get_output_dir() / "Forge_Images"))
        overwrite = bool(self.config.get_config().get("overwrite_existing", False))
        fmt = str(options.get("format", "webp")).upper()

        def _runner(ctx: Any) -> list[str]:
            return run_batch_image_forge(
                ctx,
                files=files,
                output_dir=output_dir,
                temp_root=self.paths.temp_dir,
                options=options,
                overwrite=overwrite,
            )

        unit = "file" if len(files) == 1 else "files"
        return self.queue.enqueue(
            kind="forge_image",
            title=f"Batch Images ({len(files)} {unit} → {fmt})",
            runner=_runner,
            input_paths=files,
            meta={"count": len(files), "format": fmt, "outputDir": str(output_dir)},
        )

    def probe_media(self, payload: dict[str, Any]) -> dict[str, Any]:
        src = Path(str(payload.get("path") or ""))
        if not src.is_file():
            raise FileNotFoundError("Media file not found")
        return probe_media_info(self.tools.get_ffprobe_path(), src)

    def forge_media_preview(self, payload: dict[str, Any]) -> dict[str, Any]:
        ffmpeg = self.tools.get_ffmpeg_path()
        if not ffmpeg:
            raise RuntimeError("FFmpeg is required for media preview. Click 'Install Engines'.")
        ffprobe = self.tools.get_ffprobe_path()
        src = Path(str(payload.get("path") or ""))
        options = dict(payload.get("options") or {})
        full_clip = bool(payload.get("fullClip", False))
        preview_dir = self.paths.temp_dir / "media_previews"
        res = generate_media_preview(
            ffmpeg_exe=ffmpeg,
            ffprobe_exe=ffprobe,
            src_path=src,
            preview_dir=preview_dir,
            options=options,
            full_clip=full_clip,
        )
        res["previewUrl"] = self.media_url_for(Path(res.pop("previewPath")))
        return res

    def forge_media_run(self, payload: dict[str, Any]) -> dict[str, Any]:
        ffmpeg = self.tools.get_ffmpeg_path()
        if not ffmpeg:
            raise RuntimeError("FFmpeg is required for video/audio processing. Click 'Install Tools'.")
        ffprobe = self.tools.get_ffprobe_path()
        files = [str(f) for f in (payload.get("files") or []) if f]
        if not files:
            raise ValueError("No video or audio files selected")
        options = dict(payload.get("options") or {})
        mode = str(options.get("mode", "target_mb"))
        output_dir = Path(payload.get("outputDir") or (self.config.get_output_dir() / "Forge_Media"))
        overwrite = bool(self.config.get_config().get("overwrite_existing", False))

        def _runner(ctx: Any) -> list[str]:
            return run_batch_media_forge(
                ctx,
                ffmpeg_exe=ffmpeg,
                ffprobe_exe=ffprobe,
                files=files,
                output_dir=output_dir,
                temp_root=self.paths.temp_dir,
                options=options,
                overwrite=overwrite,
            )

        kind = "forge_audio" if mode in ("extract_audio", "normalize_audio") else "forge_video"
        unit = "file" if len(files) == 1 else "files"
        return self.queue.enqueue(
            kind=kind,
            title=f"Batch Media ({len(files)} {unit} · {mode})",
            runner=_runner,
            input_paths=files,
            meta={"count": len(files), "mode": mode, "outputDir": str(output_dir)},
        )

    def enhance_install(self, model_id: str) -> dict[str, Any]:
        return self.enhance.start_install(model_id)

    def enhance_preview(self, payload: dict[str, Any]) -> dict[str, Any]:
        src = Path(str(payload.get("path") or ""))
        model_id = str(payload.get("modelId") or "")
        options = dict(payload.get("options") or {})
        result = self.enhance.run_preview(
            src_path=src,
            model_id=model_id,
            options=options,
            ffmpeg_exe=self.tools.get_ffmpeg_path(),
            ffprobe_exe=self.tools.get_ffprobe_path(),
        )
        result["beforeUrl"] = self.media_url_for(Path(result.pop("beforePath")))
        result["afterUrl"] = self.media_url_for(Path(result.pop("afterPath")))
        sec = result.pop("secondaryAfterPath", None)
        if sec:
            result["secondaryAfterUrl"] = self.media_url_for(Path(sec))
        return result

    def enhance_compare_result(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Build a browser-ready A/B preview descriptor from a completed Enhance job's input & output files."""
        from ..core.fs_safe import sanitize_filename

        before = Path(str(payload.get("beforePath") or ""))
        outputs = [Path(str(p)) for p in (payload.get("outputPaths") or []) if p]
        outputs = [p for p in outputs if p.is_file()]
        if not before.is_file() or not outputs:
            raise FileNotFoundError("Enhanced result files not found on disk")

        # When Enhance ran on a multi-file batch, pair the selected input with its own output file(s)
        stem_prefix = sanitize_filename(before.stem) + "_"
        matched = [p for p in outputs if p.name.startswith(stem_prefix)]
        if matched:
            outputs = matched

        model_id = str(payload.get("modelId") or "")
        before_url = self.media_url_for(before)
        after_url = self.media_url_for(outputs[0])

        if model_id == "realesrgan-vulkan":
            from PIL import Image

            b_meta = ""
            a_meta = ""
            try:
                with Image.open(before) as im_b:
                    b_meta = f"{im_b.width}×{im_b.height}"
                with Image.open(outputs[0]) as im_a:
                    a_meta = f"{im_a.width}×{im_a.height}"
            except Exception:
                pass
            return {
                "kind": "image",
                "beforeUrl": before_url,
                "afterUrl": after_url,
                "beforeMeta": b_meta,
                "afterMeta": a_meta,
            }

        res: dict[str, Any] = {
            "kind": "audio",
            "beforeUrl": before_url,
            "afterUrl": after_url,
        }
        if len(outputs) > 1:
            res["secondaryAfterUrl"] = self.media_url_for(outputs[1])
        return res

    def enhance_run(self, payload: dict[str, Any]) -> dict[str, Any]:
        files = [str(f) for f in (payload.get("files") or []) if f]
        if not files:
            raise ValueError("No files selected for Enhance")
        model_id = str(payload.get("modelId") or "")
        options = dict(payload.get("options") or {})
        output_dir = Path(payload.get("outputDir") or (self.config.get_output_dir() / "Enhanced"))
        overwrite = bool(self.config.get_config().get("overwrite_existing", False))
        ffmpeg = self.tools.get_ffmpeg_path()

        def _runner(ctx: Any) -> list[str]:
            return self.enhance.run_batch_job(
                ctx,
                files=files,
                model_id=model_id,
                options=options,
                output_dir=output_dir,
                ffmpeg_exe=ffmpeg,
                overwrite=overwrite,
            )

        return self.queue.enqueue(
            kind="enhance",
            title=f"Enhance ({len(files)} · {model_id})",
            runner=_runner,
            input_paths=files,
            meta={"count": len(files), "modelId": model_id, "outputDir": str(output_dir)},
        )

    def open_path(self, raw_path: str) -> dict[str, Any]:
        ok = open_in_explorer(Path(raw_path))
        return {"ok": ok}
