"""Windows DWM dark titlebar & full-size taskbar/window icon styling (matching WMS/WML)."""

from __future__ import annotations

import ctypes
import os
from pathlib import Path
from typing import Any

from .paths import AppPaths

# COLORREF uses 0x00BBGGRR byte order
THEME_CHROME: dict[str, dict[str, Any]] = {
    "crimson-wheat": {
        "caption_bgr": 0x00120C0D,   # #0D0C12 obsidian top bar
        "border_bgr": 0x00261D1E,    # subtle dark border
        "text_bgr": 0x00F5EFF3,      # #F3EFF5 light text
        "bg_rgb": (10, 9, 14),
        "bg_hex": "#0A090E",
        "icon_name": "wolfmedia_crimson.ico",
    },
    "wms-amber": {
        "caption_bgr": 0x00070B10,   # #100B07 dark espresso top bar
        "border_bgr": 0x001F2835,    # #35281F warm border
        "text_bgr": 0x00E6EFF6,      # #F6EFE6 cream text
        "bg_rgb": (13, 9, 6),
        "bg_hex": "#0D0906",
        "icon_name": "wolfmedia_amber.ico",
    },
    "midnight-violet": {
        "caption_bgr": 0x00150A0E,   # #0E0A15 dark plum top bar
        "border_bgr": 0x003D2234,    # subtle violet border
        "text_bgr": 0x00FAF0F3,      # #F3F0FA soft lavender-white text
        "bg_rgb": (9, 8, 15),
        "bg_hex": "#09080F",
        "icon_name": "wolfmedia_violet.ico",
    },
}

_ICON_CACHE: dict[tuple[str, str], int] = {}


def normalize_theme_id(theme: str | None) -> str:
    if theme in THEME_CHROME:
        return str(theme)
    return "crimson-wheat"


def find_theme_icon(paths: AppPaths, theme: str = "crimson-wheat") -> Path | None:
    """Locate the .ico file matching the active theme, falling back to default icon."""
    key = normalize_theme_id(theme)
    icon_name = THEME_CHROME[key]["icon_name"]
    candidates = [
        paths.data_dir / icon_name,
        paths.root / "assets" / icon_name,
        paths.data_dir / "wolfmedia_icon.ico",
        paths.root / "assets" / "wolfmedia_icon.ico",
        paths.root / "wolfmedia_icon.ico",
    ]
    return next((c for c in candidates if c.is_file()), None)


def _resolve_hwnd(window: Any) -> int:
    try:
        native = getattr(window, "native", None)
        if native is not None:
            handle = getattr(native, "Handle", None)
            if handle is not None:
                return int(handle.ToInt64())
    except Exception:
        pass
    try:
        title = getattr(window, "title", None)
        if title:
            found = int(ctypes.windll.user32.FindWindowW(None, str(title)) or 0)
            if found:
                return found
    except Exception:
        pass
    return 0


def _apply_winforms_style(window: Any, rgb: tuple[int, int, int], icon_path: Path | None) -> None:
    try:
        native = getattr(window, "native", None)
        if native is None:
            return
        from System import Action  # type: ignore[import-not-found]
        from System.Drawing import Color, Icon  # type: ignore[import-not-found]

        dark_col = Color.FromArgb(rgb[0], rgb[1], rgb[2])

        def _apply() -> None:
            try:
                native.BackColor = dark_col
                if icon_path and icon_path.is_file():
                    native.Icon = Icon(str(icon_path))
                    native.ShowIcon = True
            except Exception:
                pass

        if getattr(native, "InvokeRequired", False):
            native.BeginInvoke(Action(_apply))
        else:
            _apply()
    except Exception:
        pass


def _apply_win32_icon(hwnd: int, icon_path: Path | None) -> None:
    if not hwnd or not icon_path or not icon_path.is_file():
        return
    try:
        user32 = ctypes.windll.user32
        user32.LoadImageW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_wchar_p,
            ctypes.c_uint,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
        ]
        user32.LoadImageW.restype = ctypes.c_void_p
        user32.SendMessageW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_void_p,
            ctypes.c_void_p,
        ]

        path_str = str(icon_path)
        sm_w = max(16, int(user32.GetSystemMetrics(49) or 16))
        sm_h = max(16, int(user32.GetSystemMetrics(50) or 16))
        bg_w = max(48, int(user32.GetSystemMetrics(11) or 32) * 2)
        bg_h = max(48, int(user32.GetSystemMetrics(12) or 32) * 2)

        h_small = _ICON_CACHE.get((path_str, "sm"))
        if not h_small:
            h_small = (
                user32.LoadImageW(None, path_str, 1, sm_w, sm_h, 0x0010)
                or user32.LoadImageW(None, path_str, 1, 16, 16, 0x0010)
            )
            if h_small:
                _ICON_CACHE[(path_str, "sm")] = h_small

        h_big = _ICON_CACHE.get((path_str, "bg"))
        if not h_big:
            h_big = (
                user32.LoadImageW(None, path_str, 1, 256, 256, 0x0010)
                or user32.LoadImageW(None, path_str, 1, bg_w, bg_h, 0x0010)
                or user32.LoadImageW(None, path_str, 1, 48, 48, 0x0010)
            )
            if h_big:
                _ICON_CACHE[(path_str, "bg")] = h_big

        if h_small:
            user32.SendMessageW(hwnd, 0x0080, 0, h_small)
        if h_big:
            user32.SendMessageW(hwnd, 0x0080, 1, h_big)

        set_cls = getattr(user32, "SetClassLongPtrW", None) or getattr(user32, "SetClassLongW", None)
        if set_cls:
            set_cls.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
            set_cls.restype = ctypes.c_void_p
            if h_big:
                set_cls(hwnd, -14, h_big)
            if h_small:
                set_cls(hwnd, -34, h_small)
    except Exception:
        pass


def apply_window_chrome(
    window: Any,
    paths: AppPaths,
    theme: str = "crimson-wheat",
    *,
    pulse_frame: bool = True,
) -> bool:
    """Apply native Windows dark titlebar, caption/border color, and crisp taskbar icon."""
    if os.name != "nt":
        return False

    key = normalize_theme_id(theme)
    spec = THEME_CHROME[key]
    icon_path = find_theme_icon(paths, key)

    _apply_winforms_style(window, spec["bg_rgb"], icon_path)
    hwnd = _resolve_hwnd(window)
    if not hwnd:
        return False

    try:
        dwmapi = ctypes.windll.dwmapi
        dwmapi.DwmSetWindowAttribute.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_void_p,
            ctypes.c_uint,
        ]
        dwmapi.DwmSetWindowAttribute.restype = ctypes.c_long

        user32 = ctypes.windll.user32
        user32.SetWindowPos.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
        ]

        use_dark = ctypes.c_int(1)
        for attr in (20, 19):
            dwmapi.DwmSetWindowAttribute(hwnd, attr, ctypes.byref(use_dark), ctypes.sizeof(use_dark))

        caption = ctypes.c_int(spec["caption_bgr"])
        text = ctypes.c_int(spec["text_bgr"])
        border = ctypes.c_int(spec["border_bgr"])
        dwmapi.DwmSetWindowAttribute(hwnd, 35, ctypes.byref(caption), ctypes.sizeof(caption))
        dwmapi.DwmSetWindowAttribute(hwnd, 36, ctypes.byref(text), ctypes.sizeof(text))
        dwmapi.DwmSetWindowAttribute(hwnd, 34, ctypes.byref(border), ctypes.sizeof(border))

        _apply_win32_icon(hwnd, icon_path)

        if pulse_frame and user32.IsWindowVisible(hwnd):
            if int(user32.GetForegroundWindow() or 0) == hwnd:
                user32.SendMessageW(hwnd, 0x0086, 0, 0)
                user32.SendMessageW(hwnd, 0x0086, 1, 0)
        user32.SetWindowPos(hwnd, None, 0, 0, 0, 0, 0x0027)
        user32.RedrawWindow(hwnd, None, None, 0x0401)
        return True
    except Exception:
        return False
