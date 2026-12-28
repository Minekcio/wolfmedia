"""Windows DWM dark titlebar, theme-synced window/taskbar icons, and Desktop shortcut icon sync."""

from __future__ import annotations

import ctypes
import logging
import os
import threading
from pathlib import Path
from typing import Any

from .paths import AppPaths, is_packaged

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
_SHORTCUT_SYNC_LOCK = threading.Lock()


class _GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", ctypes.c_ulong),
        ("Data2", ctypes.c_ushort),
        ("Data3", ctypes.c_ushort),
        ("Data4", ctypes.c_ubyte * 8),
    ]


def _make_guid(text: str) -> _GUID:
    clean = text.strip("{}")
    p = clean.split("-")
    d1 = int(p[0], 16)
    d2 = int(p[1], 16)
    d3 = int(p[2], 16)
    tail = bytes.fromhex(p[3] + p[4])
    return _GUID(d1, d2, d3, (ctypes.c_ubyte * 8)(*tail))


_CLSID_SHELL_LINK = _make_guid("{00021401-0000-0000-C000-000000000046}")
_IID_ISHELL_LINK_W = _make_guid("{000214F9-0000-0000-C000-000000000046}")
_IID_IPERSIST_FILE = _make_guid("{0000010B-0000-0000-C000-000000000046}")
_FOLDERID_DESKTOP = _make_guid("{B4BFCC3A-DB2C-424C-B029-7FE99A87C641}")

_CLSCTX_INPROC_SERVER = 1
_STGM_READ = 0x00000000
_STGM_READWRITE = 0x00000002
_SHCNE_UPDATEITEM = 0x00002000
_SHCNF_PATHW = 0x0005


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


def get_running_exe_path() -> Path | None:
    """Return the exact resolved path of the current process executable on Windows."""
    if os.name != "nt":
        return None
    try:
        buf = ctypes.create_unicode_buffer(32768)
        n = ctypes.windll.kernel32.GetModuleFileNameW(None, buf, len(buf))
        if n > 0:
            p = Path(buf.value)
            if p.is_file():
                return p.resolve()
    except Exception:
        pass
    return None


def _com_vtable_fn(obj_ptr: int, index: int, restype: Any, *argtypes: Any) -> Any:
    vtable_ptr = ctypes.cast(obj_ptr, ctypes.POINTER(ctypes.c_void_p)).contents.value
    fn_addr = ctypes.cast(vtable_ptr, ctypes.POINTER(ctypes.c_void_p))[index]
    proto = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    return proto(fn_addr)


def _com_release(obj_ptr: int | None) -> None:
    if not obj_ptr:
        return
    try:
        release = _com_vtable_fn(obj_ptr, 2, ctypes.c_ulong)
        release(obj_ptr)
    except Exception:
        pass


def _com_query_interface(obj_ptr: int, iid: _GUID) -> int:
    out = ctypes.c_void_p()
    qi = _com_vtable_fn(
        obj_ptr,
        0,
        ctypes.c_long,
        ctypes.POINTER(_GUID),
        ctypes.POINTER(ctypes.c_void_p),
    )
    hr = int(qi(obj_ptr, ctypes.byref(iid), ctypes.byref(out)))
    if hr < 0 or not out.value:
        return 0
    return int(out.value)


def _known_folder_path(folder_id: _GUID) -> Path | None:
    if os.name != "nt":
        return None
    try:
        shell32 = ctypes.windll.shell32
        ole32 = ctypes.windll.ole32
        shell32.SHGetKnownFolderPath.argtypes = [
            ctypes.POINTER(_GUID),
            ctypes.c_ulong,
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
        ]
        shell32.SHGetKnownFolderPath.restype = ctypes.c_long
        ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
        out_ptr = ctypes.c_void_p()
        hr = int(shell32.SHGetKnownFolderPath(ctypes.byref(folder_id), 0, None, ctypes.byref(out_ptr)))
        if hr < 0 or not out_ptr.value:
            return None
        try:
            p = Path(ctypes.wstring_at(out_ptr.value))
            return p if p.is_dir() else None
        finally:
            ole32.CoTaskMemFree(out_ptr)
    except Exception:
        return None


def _norm_win_path(raw: str) -> str:
    if not raw:
        return ""
    try:
        return os.path.normcase(os.path.abspath(raw))
    except OSError:
        return raw.strip().lower()


def update_lnk_if_matches_target(
    lnk_path: Path,
    target_exe: Path,
    icon_path: Path,
) -> bool:
    """Update a Desktop .lnk shortcut's icon ONLY if its target strictly equals target_exe."""
    if os.name != "nt" or not lnk_path.is_file() or not icon_path.is_file():
        return False

    ole32 = ctypes.windll.ole32
    ole32.CoInitialize.argtypes = [ctypes.c_void_p]
    ole32.CoInitialize.restype = ctypes.c_long
    ole32.CoUninitialize.argtypes = []
    ole32.CoCreateInstance.argtypes = [
        ctypes.POINTER(_GUID),
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.POINTER(_GUID),
        ctypes.POINTER(ctypes.c_void_p),
    ]
    ole32.CoCreateInstance.restype = ctypes.c_long

    co_hr = int(ole32.CoInitialize(None))
    need_uninit = co_hr in (0, 1)
    link_ptr = 0
    pf_ptr = 0
    try:
        out_link = ctypes.c_void_p()
        hr = int(
            ole32.CoCreateInstance(
                ctypes.byref(_CLSID_SHELL_LINK),
                None,
                _CLSCTX_INPROC_SERVER,
                ctypes.byref(_IID_ISHELL_LINK_W),
                ctypes.byref(out_link),
            )
        )
        if hr < 0 or not out_link.value:
            return False
        link_ptr = int(out_link.value)

        pf_ptr = _com_query_interface(link_ptr, _IID_IPERSIST_FILE)
        if not pf_ptr:
            return False

        load_fn = _com_vtable_fn(pf_ptr, 5, ctypes.c_long, ctypes.c_wchar_p, ctypes.c_ulong)
        if int(load_fn(pf_ptr, str(lnk_path), _STGM_READ)) < 0:
            return False

        path_buf = ctypes.create_unicode_buffer(1024)
        get_path_fn = _com_vtable_fn(
            link_ptr,
            3,
            ctypes.c_long,
            ctypes.c_wchar_p,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_ulong,
        )
        if int(get_path_fn(link_ptr, path_buf, len(path_buf), None, 0)) < 0:
            return False

        if _norm_win_path(path_buf.value) != _norm_win_path(str(target_exe)):
            return False

        icon_buf = ctypes.create_unicode_buffer(1024)
        icon_idx = ctypes.c_int(0)
        get_icon_fn = _com_vtable_fn(
            link_ptr,
            16,
            ctypes.c_long,
            ctypes.c_wchar_p,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_int),
        )
        get_icon_fn(link_ptr, icon_buf, len(icon_buf), ctypes.byref(icon_idx))
        desired_icon = str(icon_path.resolve())

        if _norm_win_path(icon_buf.value) == _norm_win_path(desired_icon) and icon_idx.value == 0:
            return False

        # Re-open read-write and commit only when icon path actually changed
        if int(load_fn(pf_ptr, str(lnk_path), _STGM_READWRITE)) < 0:
            return False

        set_icon_fn = _com_vtable_fn(link_ptr, 17, ctypes.c_long, ctypes.c_wchar_p, ctypes.c_int)
        if int(set_icon_fn(link_ptr, desired_icon, 0)) < 0:
            return False

        save_fn = _com_vtable_fn(pf_ptr, 6, ctypes.c_long, ctypes.c_wchar_p, ctypes.c_int)
        if int(save_fn(pf_ptr, str(lnk_path), 1)) < 0:
            return False

        shell32 = ctypes.windll.shell32
        shell32.SHChangeNotify.argtypes = [
            ctypes.c_long,
            ctypes.c_uint,
            ctypes.c_wchar_p,
            ctypes.c_void_p,
        ]
        shell32.SHChangeNotify(_SHCNE_UPDATEITEM, _SHCNF_PATHW, str(lnk_path), None)
        return True
    except Exception:
        logging.debug("Shortcut sync skipped for %s", lnk_path, exc_info=True)
        return False
    finally:
        _com_release(pf_ptr)
        _com_release(link_ptr)
        if need_uninit:
            ole32.CoUninitialize()


def sync_shortcut_icons(
    paths: AppPaths,
    theme: str = "crimson-wheat",
    *,
    target_exe_override: Path | None = None,
    search_dirs_override: list[Path] | None = None,
) -> int:
    """Sync Desktop shortcuts pointing to WolfMedia.exe with the active theme icon.

    Never touches TaskBar or Start Menu shortcuts so Windows pinning/Jump Lists remain untouched.
    """
    if os.name != "nt":
        return 0
    if target_exe_override is None and not is_packaged():
        return 0

    target_exe = target_exe_override or get_running_exe_path()
    icon_path = find_theme_icon(paths, theme)
    if not target_exe or not icon_path or not icon_path.is_file():
        return 0

    if search_dirs_override is not None:
        dirs = [d for d in search_dirs_override if d.is_dir()]
    else:
        desktop_dir = _known_folder_path(_FOLDERID_DESKTOP)
        dirs = [desktop_dir] if desktop_dir else []

    updated = 0
    with _SHORTCUT_SYNC_LOCK:
        for directory in dirs:
            try:
                for candidate in directory.glob("*.lnk"):
                    if update_lnk_if_matches_target(candidate, target_exe, icon_path):
                        updated += 1
            except OSError:
                continue
    return updated


def sync_shortcut_icons_async(paths: AppPaths, theme: str = "crimson-wheat") -> None:
    if os.name != "nt" or not is_packaged():
        return
    threading.Thread(
        target=sync_shortcut_icons,
        args=(paths, normalize_theme_id(theme)),
        daemon=True,
    ).start()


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


def focus_window(window: Any) -> bool:
    """Restore the window if minimized and bring it to foreground when invoked from the extension."""
    if os.name != "nt" or window is None:
        return False
    hwnd = _resolve_hwnd(window)
    if not hwnd:
        return False
    try:
        user32 = ctypes.windll.user32
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        user32.SetForegroundWindow(hwnd)
        return True
    except Exception:
        return False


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
        bg_w = max(32, int(user32.GetSystemMetrics(11) or 32))
        bg_h = max(32, int(user32.GetSystemMetrics(12) or 32))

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
                user32.LoadImageW(None, path_str, 1, bg_w, bg_h, 0x0010)
                or user32.LoadImageW(None, path_str, 1, 48, 48, 0x0010)
                or user32.LoadImageW(None, path_str, 1, 32, 32, 0x0010)
            )
            if h_big:
                _ICON_CACHE[(path_str, "bg")] = h_big

        if h_small:
            user32.SendMessageW(hwnd, 0x0080, 0, h_small)  # ICON_SMALL
        if h_big:
            user32.SendMessageW(hwnd, 0x0080, 1, h_big)    # ICON_BIG
    except Exception:
        pass


def _apply_dwm_and_win32(
    hwnd: int,
    spec: dict[str, Any],
    icon_path: Path | None,
    *,
    initial: bool,
    pulse_frame: bool,
) -> bool:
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

        if initial:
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

        if initial:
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
            if pulse_frame and user32.IsWindowVisible(hwnd):
                if int(user32.GetForegroundWindow() or 0) == hwnd:
                    user32.SendMessageW(hwnd, 0x0086, 0, 0)
                    user32.SendMessageW(hwnd, 0x0086, 1, 0)
            # SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED
            user32.SetWindowPos(hwnd, None, 0, 0, 0, 0, 0x0037)
            user32.RedrawWindow(hwnd, None, None, 0x0401)
        return True
    except Exception:
        return False


def apply_window_chrome(
    window: Any,
    paths: AppPaths,
    theme: str = "crimson-wheat",
    *,
    initial: bool = False,
    pulse_frame: bool = False,
    sync_shortcuts: bool = False,
) -> bool:
    """Apply native Windows dark titlebar, caption/border color, and crisp theme icon on the UI thread."""
    if os.name != "nt":
        return False

    key = normalize_theme_id(theme)
    spec = THEME_CHROME[key]
    icon_path = find_theme_icon(paths, key)
    rgb = spec["bg_rgb"]

    native = getattr(window, "native", None)
    if native is not None:
        try:
            from System import Action  # type: ignore[import-not-found]
            from System.Drawing import Color  # type: ignore[import-not-found]

            dark_col = Color.FromArgb(rgb[0], rgb[1], rgb[2])

            def _apply_on_ui() -> None:
                try:
                    native.BackColor = dark_col
                    target_hwnd = _resolve_hwnd(window)
                    _apply_dwm_and_win32(
                        target_hwnd,
                        spec,
                        icon_path,
                        initial=initial,
                        pulse_frame=pulse_frame,
                    )
                except Exception:
                    pass

            if getattr(native, "InvokeRequired", False):
                native.BeginInvoke(Action(_apply_on_ui))
            else:
                _apply_on_ui()

            if sync_shortcuts:
                sync_shortcut_icons_async(paths, key)
            return True
        except Exception:
            pass

    hwnd = _resolve_hwnd(window)
    ok = _apply_dwm_and_win32(hwnd, spec, icon_path, initial=initial, pulse_frame=pulse_frame)
    if ok and sync_shortcuts:
        sync_shortcut_icons_async(paths, key)
    return ok
