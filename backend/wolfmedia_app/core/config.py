"""Application configuration and custom Forge/Grab user presets."""

from __future__ import annotations

import secrets
import threading
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from .fs_safe import atomic_write_json, read_json_safe
from .paths import AppPaths


@dataclass
class AppConfig:
    language: str = "en"
    output_dir: str = ""
    default_cookies_browser: str = "none"
    cookies_file: str = ""
    sponsorblock_default: bool = False
    overwrite_existing: bool = False
    strip_exif_default: bool = True
    max_concurrent_jobs: int = 2
    theme_accent: str = "crimson-wheat"
    player_unmuted: bool = False
    player_volume: float = 0.15
    intro_always_show: bool = False
    intro_last_seen_version: str = ""
    auto_update_ytdlp: bool = True
    ytdlp_last_check_ts: float = 0.0
    extension_token: str = ""
    ext_auto_batch: bool = True
    ui_state: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: dict[str, Any], default_output: Path) -> AppConfig:
        raw_vol = data.get("player_volume", 0.15)
        try:
            vol = max(0.0, min(1.0, float(raw_vol)))
        except (TypeError, ValueError):
            vol = 0.15
        try:
            last_ytdlp_ts = max(0.0, float(data.get("ytdlp_last_check_ts", 0.0)))
        except (TypeError, ValueError):
            last_ytdlp_ts = 0.0
        raw_ui = data.get("ui_state")
        ui_state = dict(raw_ui) if isinstance(raw_ui, dict) else {}
        cfg = cls(
            language=str(data.get("language", "en")) if data.get("language") in ("en", "pl") else "en",
            output_dir=str(data.get("output_dir") or default_output),
            default_cookies_browser=str(data.get("default_cookies_browser", "none")),
            cookies_file=str(data.get("cookies_file", "")),
            sponsorblock_default=bool(data.get("sponsorblock_default", False)),
            overwrite_existing=bool(data.get("overwrite_existing", False)),
            strip_exif_default=bool(data.get("strip_exif_default", True)),
            max_concurrent_jobs=max(1, min(6, int(data.get("max_concurrent_jobs", 2)))),
            theme_accent=str(data.get("theme_accent", "crimson-wheat")),
            player_unmuted=bool(data.get("player_unmuted", False)),
            player_volume=round(vol, 3),
            intro_always_show=bool(data.get("intro_always_show", False)),
            intro_last_seen_version=str(data.get("intro_last_seen_version") or ""),
            auto_update_ytdlp=bool(data.get("auto_update_ytdlp", True)),
            ytdlp_last_check_ts=last_ytdlp_ts,
            extension_token=str(data.get("extension_token") or "").strip(),
            ext_auto_batch=bool(data.get("ext_auto_batch", True)),
            ui_state=ui_state,
        )
        return cfg


BUILTIN_PRESETS: list[dict[str, Any]] = [
    {
        "id": "builtin-img-webp-90",
        "name": "Textures PNG → WebP 90%",
        "category": "image",
        "builtin": True,
        "options": {
            "format": "webp",
            "quality": 90,
            "resizeMode": "none",
            "maxSide": 2048,
            "percent": 100,
            "width": 1920,
            "height": 1080,
            "stripExif": True,
            "preserveTree": True,
            "namePattern": "{name}",
            "startIndex": 1,
        },
    },
    {
        "id": "builtin-img-web-thumb",
        "name": "Web Gallery JPG 82% (Max 1600px)",
        "category": "image",
        "builtin": True,
        "options": {
            "format": "jpg",
            "quality": 82,
            "resizeMode": "max_side",
            "maxSide": 1600,
            "percent": 100,
            "width": 1600,
            "height": 1600,
            "stripExif": True,
            "preserveTree": True,
            "namePattern": "{name}_web",
            "startIndex": 1,
        },
    },
    {
        "id": "builtin-vid-discord-10",
        "name": "Clip → Discord 10 MB",
        "category": "video",
        "builtin": True,
        "options": {
            "mode": "target_mb",
            "targetMb": 9.5,
            "trimStart": "",
            "trimEnd": "",
            "lossless": False,
            "gifFps": 15,
            "gifWidth": 640,
            "normalizeLufs": False,
            "targetLufs": -14.0,
            "preserveTree": True,
            "namePattern": "{name}_10mb",
            "startIndex": 1,
        },
    },
    {
        "id": "builtin-vid-discord-20",
        "name": "Clip → Discord 20 MB",
        "category": "video",
        "builtin": True,
        "options": {
            "mode": "target_mb",
            "targetMb": 19.0,
            "trimStart": "",
            "trimEnd": "",
            "lossless": False,
            "gifFps": 15,
            "gifWidth": 640,
            "normalizeLufs": False,
            "targetLufs": -14.0,
            "preserveTree": True,
            "namePattern": "{name}_20mb",
            "startIndex": 1,
        },
    },
    {
        "id": "builtin-vid-discord-50",
        "name": "Clip → Discord 50 MB",
        "category": "video",
        "builtin": True,
        "options": {
            "mode": "target_mb",
            "targetMb": 48.0,
            "trimStart": "",
            "trimEnd": "",
            "lossless": False,
            "gifFps": 15,
            "gifWidth": 640,
            "normalizeLufs": False,
            "targetLufs": -14.0,
            "preserveTree": True,
            "namePattern": "{name}_50mb",
            "startIndex": 1,
        },
    },
    {
        "id": "builtin-vid-gif-15",
        "name": "Clip → Crisp GIF (15 FPS, 540px)",
        "category": "video",
        "builtin": True,
        "options": {
            "mode": "gif",
            "targetMb": 10.0,
            "trimStart": "",
            "trimEnd": "",
            "lossless": False,
            "gifFps": 15,
            "gifWidth": 540,
            "normalizeLufs": False,
            "targetLufs": -14.0,
            "preserveTree": True,
            "namePattern": "{name}",
            "startIndex": 1,
        },
    },
    {
        "id": "builtin-aud-lufs-mp3",
        "name": "Extract Audio → MP3 320k (-14 LUFS)",
        "category": "audio",
        "builtin": True,
        "options": {
            "mode": "extract_audio",
            "audioFormat": "mp3",
            "audioBitrate": "320k",
            "normalizeLufs": True,
            "targetLufs": -14.0,
            "trimStart": "",
            "trimEnd": "",
            "preserveTree": True,
            "namePattern": "{name}",
            "startIndex": 1,
        },
    },
]


class ConfigStore:
    """Thread-safe configuration and user preset persistence."""

    def __init__(self, paths: AppPaths) -> None:
        self._paths = paths
        self._lock = threading.Lock()
        self._config = self._load_config()
        if not self._config.extension_token:
            self._config.extension_token = secrets.token_urlsafe(24)
            try:
                atomic_write_json(self._paths.config_file, asdict(self._config))
            except OSError:
                pass
        self._user_presets = self._load_user_presets()

    def _load_config(self) -> AppConfig:
        raw = read_json_safe(self._paths.config_file, {})
        if not isinstance(raw, dict):
            raw = {}
        return AppConfig.from_dict(raw, self._paths.default_output_dir)

    def _load_user_presets(self) -> list[dict[str, Any]]:
        raw = read_json_safe(self._paths.presets_file, [])
        if not isinstance(raw, list):
            return []
        return [p for p in raw if isinstance(p, dict) and p.get("id") and p.get("name")]

    def get_config(self) -> dict[str, Any]:
        with self._lock:
            return asdict(self._config)

    def get_extension_token(self) -> str:
        with self._lock:
            return self._config.extension_token

    def regenerate_extension_token(self) -> dict[str, Any]:
        with self._lock:
            self._config.extension_token = secrets.token_urlsafe(24)
            snapshot = asdict(self._config)
            atomic_write_json(self._paths.config_file, snapshot)
            return snapshot

    def update_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            current = asdict(self._config)
            clean_patch = dict(patch)
            if not str(clean_patch.get("extension_token") or "").strip():
                clean_patch.pop("extension_token", None)
            merged = {**current, **clean_patch}
            self._config = AppConfig.from_dict(merged, self._paths.default_output_dir)
            if not self._config.extension_token:
                self._config.extension_token = current.get("extension_token") or secrets.token_urlsafe(24)
            snapshot = asdict(self._config)
            atomic_write_json(self._paths.config_file, snapshot)
            return snapshot

    def get_output_dir(self) -> Path:
        with self._lock:
            out = Path(self._config.output_dir or self._paths.default_output_dir)
        out.mkdir(parents=True, exist_ok=True)
        return out

    def list_presets(self) -> list[dict[str, Any]]:
        with self._lock:
            return [*BUILTIN_PRESETS, *self._user_presets]

    def save_preset(self, name: str, category: str, options: dict[str, Any]) -> dict[str, Any]:
        preset = {
            "id": f"user-{uuid.uuid4().hex[:10]}",
            "name": name.strip()[:80] or "Custom Preset",
            "category": category if category in ("image", "video", "audio", "grab") else "image",
            "builtin": False,
            "options": options,
        }
        with self._lock:
            self._user_presets.append(preset)
            atomic_write_json(self._paths.presets_file, self._user_presets)
        return preset

    def delete_preset(self, preset_id: str) -> bool:
        with self._lock:
            before = len(self._user_presets)
            self._user_presets = [p for p in self._user_presets if p.get("id") != preset_id]
            if len(self._user_presets) == before:
                return False
            atomic_write_json(self._paths.presets_file, self._user_presets)
            return True
