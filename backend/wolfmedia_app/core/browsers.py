"""Auto-detection of locally installed browsers (incl. Opera GX) and safe yt-dlp cookie argument builder."""

from __future__ import annotations

import os
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class BrowserOption:
    id: str
    label: str
    ytdlp_spec: str
    profile_path: str
    installed: bool
    chromium_lock_warning: bool


def _windows_browser_specs() -> list[tuple[str, str, str, Path, bool]]:
    appdata = Path(os.environ.get("APPDATA", ""))
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    return [
        ("opera_gx", "Opera GX", "opera", appdata / "Opera Software" / "Opera GX Stable", True),
        ("opera", "Opera", "opera", appdata / "Opera Software" / "Opera Stable", True),
        ("chrome", "Google Chrome", "chrome", local / "Google" / "Chrome" / "User Data", True),
        ("edge", "Microsoft Edge", "edge", local / "Microsoft" / "Edge" / "User Data", True),
        ("brave", "Brave Browser", "brave", local / "BraveSoftware" / "Brave-Browser" / "User Data", True),
        ("vivaldi", "Vivaldi", "vivaldi", local / "Vivaldi" / "User Data", True),
        ("firefox", "Mozilla Firefox", "firefox", appdata / "Mozilla" / "Firefox" / "Profiles", False),
    ]


def detect_browsers() -> list[dict[str, Any]]:
    """Detect locally installed browsers on Windows with exact profile directories (including Opera GX)."""
    results: list[BrowserOption] = []
    if os.name == "nt":
        for bid, label, engine, path, is_chromium in _windows_browser_specs():
            exists = bool(str(path)) and path.is_dir()
            spec = f"{engine}:{path}" if bid == "opera_gx" else engine
            results.append(
                BrowserOption(
                    id=bid,
                    label=label,
                    ytdlp_spec=spec,
                    profile_path=str(path),
                    installed=exists,
                    chromium_lock_warning=is_chromium,
                )
            )
    else:
        for bid, label, is_chromium in (
            ("firefox", "Mozilla Firefox", False),
            ("chrome", "Google Chrome", True),
            ("brave", "Brave Browser", True),
            ("opera", "Opera", True),
        ):
            results.append(
                BrowserOption(
                    id=bid,
                    label=label,
                    ytdlp_spec=bid,
                    profile_path="",
                    installed=False,
                    chromium_lock_warning=is_chromium,
                )
            )

    results.sort(key=lambda b: (not b.installed, b.label))
    return [asdict(b) for b in results]


def build_cookie_args(cookies_browser: str = "none", cookies_file: str = "") -> list[str]:
    """Build yt-dlp cookie arguments supporting Opera GX profile paths and local cookies.txt files."""
    mode = (cookies_browser or "none").strip().lower()
    if mode == "none" or not mode:
        return []

    if mode == "file":
        cpath = Path((cookies_file or "").strip())
        if not cpath.is_file():
            raise ValueError("Selected cookies.txt file does not exist. Choose a valid Netscape cookies.txt file.")
        return ["--cookies", str(cpath)]

    detected = {b["id"]: b for b in detect_browsers()}
    if mode in detected:
        info = detected[mode]
        return ["--cookies-from-browser", str(info["ytdlp_spec"])]

    if mode in {"chrome", "edge", "firefox", "brave", "opera", "vivaldi"}:
        return ["--cookies-from-browser", mode]

    return []
