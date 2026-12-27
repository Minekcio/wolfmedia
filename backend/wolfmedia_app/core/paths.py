"""Path resolution for both source runs and Nuitka / PyInstaller packaged builds."""

from __future__ import annotations

import ctypes
import os
import sys
from dataclasses import dataclass
from pathlib import Path


def is_packaged() -> bool:
    """Return True when running inside a Nuitka or PyInstaller compiled executable."""
    return bool(
        getattr(sys, "frozen", False)
        or "__compiled__" in globals()
        or os.environ.get("WOLFMEDIA_PACKAGED") == "1"
    )


def get_app_root() -> Path:
    """Return the application root directory (EXE directory when packaged, repo root in dev)."""
    if is_packaged():
        if os.name == "nt":
            try:
                buf = ctypes.create_unicode_buffer(32768)
                n = ctypes.windll.kernel32.GetModuleFileNameW(None, buf, len(buf))
                if n > 0:
                    p = Path(buf.value)
                    if p.is_file():
                        return p.resolve().parent
            except Exception:
                pass
        return Path(sys.executable).resolve().parent
    # Source mode: backend/wolfmedia_app/core/paths.py -> repo root is parents[3]
    return Path(__file__).resolve().parents[3]


@dataclass(frozen=True)
class AppPaths:
    root: Path
    data_dir: Path
    tools_dir: Path
    models_dir: Path
    logs_dir: Path
    temp_dir: Path
    default_output_dir: Path
    config_file: Path
    presets_file: Path
    ui_dist_dir: Path
    icon_file: Path | None

    def ensure_dirs(self) -> None:
        for directory in (
            self.data_dir,
            self.tools_dir,
            self.models_dir,
            self.logs_dir,
            self.temp_dir,
            self.default_output_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)


def resolve_paths(root_override: Path | None = None) -> AppPaths:
    """Resolve all application directories cleanly without hardcoded drive paths."""
    root = (root_override or get_app_root()).resolve()
    data_dir = root / "Data"

    # Locate built UI assets (Data/ui_dist in packaged builds, backend/ui_dist in dev)
    ui_candidates = [
        data_dir / "ui_dist",
        root / "backend" / "ui_dist",
        root / "frontend" / "dist",
    ]
    if hasattr(sys, "_MEIPASS"):
        ui_candidates.insert(0, Path(sys._MEIPASS) / "ui_dist")
        ui_candidates.insert(1, Path(sys._MEIPASS) / "Data" / "ui_dist")

    ui_dist = ui_candidates[0]
    for cand in ui_candidates:
        if (cand / "index.html").is_file():
            ui_dist = cand
            break

    icon_candidates = [
        data_dir / "wolfmedia_icon.ico",
        root / "assets" / "wolfmedia_icon.ico",
        root / "wolfmedia_icon.ico",
    ]
    icon_file = next((c for c in icon_candidates if c.is_file()), None)

    default_out = Path.home() / "Videos" / "WolfMedia"
    if not default_out.parent.exists():
        default_out = data_dir / "Output"

    paths = AppPaths(
        root=root,
        data_dir=data_dir,
        tools_dir=data_dir / "tools",
        models_dir=data_dir / "models",
        logs_dir=data_dir / "logs",
        temp_dir=data_dir / "temp",
        default_output_dir=default_out,
        config_file=data_dir / "config.json",
        presets_file=data_dir / "presets.json",
        ui_dist_dir=ui_dist,
        icon_file=icon_file,
    )
    paths.ensure_dirs()
    return paths
