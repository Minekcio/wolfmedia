"""WolfMedia Desktop Entrypoint (Nuitka / PyInstaller & source runner)."""

from __future__ import annotations

import ctypes
import os
import sys
from pathlib import Path


def _is_packaged() -> bool:
    return bool(getattr(sys, "frozen", False) or "__compiled__" in globals())


def _bootstrap_sys_path() -> None:
    if not _is_packaged():
        backend_dir = Path(__file__).resolve().parent / "backend"
        if backend_dir.is_dir() and str(backend_dir) not in sys.path:
            sys.path.insert(0, str(backend_dir))


def _show_fatal_error(title: str, message: str) -> None:
    if os.name == "nt":
        try:
            ctypes.windll.user32.MessageBoxW(None, message, title, 0x10)
            return
        except Exception:
            pass
    sys.stderr.write(f"{title}: {message}\n")


def main() -> None:
    if _is_packaged():
        os.environ["WOLFMEDIA_PACKAGED"] = "1"
    _bootstrap_sys_path()
    try:
        from wolfmedia_app.desktop import main as desktop_main

        desktop_main()
    except Exception as exc:
        _show_fatal_error(
            "WolfMedia Startup Error",
            f"WolfMedia could not start:\n\n{exc}\n\n"
            "Make sure the Data\\ folder sits next to WolfMedia.exe.",
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
