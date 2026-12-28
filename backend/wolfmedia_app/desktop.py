"""Desktop Edge WebView2 host window, dark DWM chrome, native pickers, and OS drag-and-drop bridge."""

from __future__ import annotations

import ctypes
import json
import logging
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

from .api.routes import WolfMediaService
from .api.server import LocalApiServer
from .core.paths import AppPaths, resolve_paths
from .core.win_chrome import (
    THEME_CHROME,
    apply_window_chrome,
    find_theme_icon,
    focus_window,
    normalize_theme_id,
    sync_shortcut_icons_async,
)
from .version import APP_TITLE, APP_VERSION


def _configure_logging(logs_dir: Path) -> None:
    logs_dir.mkdir(parents=True, exist_ok=True)
    log_file = logs_dir / "wolfmedia.log"
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=[logging.FileHandler(log_file, encoding="utf-8")],
    )


def get_file_dialog_filters(kind: str = "all") -> tuple[str, ...]:
    """Return concise pywebview-safe file dialog filters to prevent Win32 ComboBox tooltip overflow."""
    media_glob = "*.png;*.jpg;*.webp;*.gif;*.mp4;*.mkv;*.mov;*.webm;*.mp3;*.wav;*.flac"
    img_glob = "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp;*.avif;*.heic"
    vid_glob = "*.mp4;*.mkv;*.mov;*.webm;*.avi"
    aud_glob = "*.mp3;*.wav;*.flac;*.ogg;*.m4a;*.opus"
    if kind == "image":
        return (
            f"Images ({img_glob})",
            f"Media Files ({media_glob})",
            "All files (*.*)",
        )
    if kind == "video":
        return (
            f"Video and Audio ({vid_glob};{aud_glob})",
            f"Video ({vid_glob})",
            f"Audio ({aud_glob})",
            "All files (*.*)",
        )
    return (
        f"Media Files ({media_glob})",
        f"Images ({img_glob})",
        f"Video ({vid_glob})",
        f"Audio ({aud_glob})",
        "All files (*.*)",
    )


class DesktopBridge:
    """JS <-> Python bridge exposed via window.pywebview.api for native OS dialogs & chrome."""

    def __init__(self, service: WolfMediaService, paths: AppPaths) -> None:
        self._service = service
        self._paths = paths
        self._window: Any = None

    def attach_window(self, window: Any) -> None:
        self._window = window

    def apply_theme(self, theme: str) -> bool:
        if not self._window:
            return False
        return apply_window_chrome(
            self._window,
            self._paths,
            normalize_theme_id(theme),
            initial=False,
            pulse_frame=False,
            sync_shortcuts=True,
        )

    def get_clipboard(self) -> str:
        """Read UTF-16 text from the Windows clipboard cleanly without browser permission prompts."""
        if os.name != "nt":
            return ""
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        user32.GetClipboardData.restype = ctypes.c_void_p
        kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
        if not user32.OpenClipboard(None):
            return ""
        try:
            handle = user32.GetClipboardData(13)  # CF_UNICODETEXT
            if not handle:
                return ""
            ptr = kernel32.GlobalLock(handle)
            if not ptr:
                return ""
            try:
                return ctypes.wstring_at(ptr)
            finally:
                kernel32.GlobalUnlock(handle)
        except Exception:
            return ""
        finally:
            user32.CloseClipboard()

    def set_clipboard(self, text: str) -> bool:
        """Write UTF-16 text to the Windows clipboard."""
        if os.name != "nt":
            return False
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
        kernel32.GlobalAlloc.restype = ctypes.c_void_p
        kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
        user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
        user32.SetClipboardData.restype = ctypes.c_void_p
        if not user32.OpenClipboard(None):
            return False
        try:
            user32.EmptyClipboard()
            encoded = (text or "").encode("utf-16-le") + b"\x00\x00"
            hmem = kernel32.GlobalAlloc(0x0002, len(encoded))  # GMEM_MOVEABLE
            if not hmem:
                return False
            ptr = kernel32.GlobalLock(hmem)
            if not ptr:
                return False
            try:
                ctypes.memmove(ptr, encoded, len(encoded))
            finally:
                kernel32.GlobalUnlock(hmem)
            user32.SetClipboardData(13, hmem)  # CF_UNICODETEXT
            return True
        except Exception:
            return False
        finally:
            user32.CloseClipboard()

    def pick_files(self, kind: str = "all") -> list[str]:
        import webview

        if not self._window:
            return []
        file_types = get_file_dialog_filters(kind)

        dialog_type = getattr(webview, "FileDialog", None)
        mode = dialog_type.OPEN if dialog_type else webview.OPEN_DIALOG
        result = self._window.create_file_dialog(mode, allow_multiple=True, file_types=file_types)
        return [str(p) for p in result] if result else []

    def pick_folder(self) -> list[str]:
        import webview

        if not self._window:
            return []
        dialog_type = getattr(webview, "FileDialog", None)
        mode = dialog_type.FOLDER if dialog_type else webview.FOLDER_DIALOG
        result = self._window.create_file_dialog(mode)
        return [str(p) for p in result] if result else []

    def pick_output_dir(self) -> str:
        picked = self.pick_folder()
        return picked[0] if picked else ""

    def pick_cookies_file(self) -> str:
        import webview

        if not self._window:
            return ""
        dialog_type = getattr(webview, "FileDialog", None)
        mode = dialog_type.OPEN if dialog_type else webview.OPEN_DIALOG
        result = self._window.create_file_dialog(
            mode,
            allow_multiple=False,
            file_types=("Netscape Cookies (*.txt)", "All files (*.*)"),
        )
        return str(result[0]) if result else ""

    def pick_stash_file(self) -> str:
        import webview

        if not self._window:
            return ""
        dialog_type = getattr(webview, "FileDialog", None)
        mode = dialog_type.OPEN if dialog_type else webview.OPEN_DIALOG
        result = self._window.create_file_dialog(
            mode,
            allow_multiple=False,
            file_types=("WolfMedia Stash (*.wmqueue.json;*.json)", "All files (*.*)"),
        )
        return str(result[0]) if result else ""


def _cleanup_stale_temp(temp_dir: Path, max_age_hours: float = 12.0) -> None:
    """Remove leftover temporary staging and preview files older than max_age_hours."""
    if not temp_dir.is_dir():
        return
    cutoff = time.time() - max_age_hours * 3600.0
    try:
        for entry in temp_dir.iterdir():
            try:
                if entry.stat().st_mtime < cutoff:
                    if entry.is_dir():
                        import shutil

                        shutil.rmtree(entry, ignore_errors=True)
                    else:
                        entry.unlink(missing_ok=True)
            except OSError:
                continue
    except OSError:
        pass


def run_desktop(dev_server_only: bool = False, port: int | None = None) -> None:
    """Launch the local API server and pywebview Edge WebView2 desktop window."""
    paths = resolve_paths()
    _configure_logging(paths.logs_dir)
    _cleanup_stale_temp(paths.temp_dir)
    service = WolfMediaService(paths)
    server = LocalApiServer(service, port=port)
    base_url = server.start()

    if dev_server_only:
        print(f"WolfMedia API server running at {base_url}")
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            service.queue.cancel_all()
            server.stop()
            return

    service.tools.schedule_weekly_ytdlp_update(service.config, service.queue, delay_sec=8.0)

    import webview

    initial_theme = normalize_theme_id(str(service.config.get_config().get("theme_accent", "crimson-wheat")))
    initial_bg = THEME_CHROME[initial_theme]["bg_hex"]
    initial_icon = find_theme_icon(paths, initial_theme)
    sync_shortcut_icons_async(paths, initial_theme)

    bridge = DesktopBridge(service, paths)
    window = webview.create_window(
        title=f"{APP_TITLE} v{APP_VERSION}",
        url=base_url,
        js_api=bridge,
        width=1360,
        height=860,
        min_size=(1024, 680),
        maximized=True,
        background_color=initial_bg,
        text_select=True,
    )
    bridge.attach_window(window)

    def _schedule_dark_chrome() -> None:
        # Apply DWM chrome before the intro starts playing so no mid-animation frame redraw occurs
        for delay in (0.0, 0.10):
            if delay:
                time.sleep(delay)
            theme_now = normalize_theme_id(str(service.config.get_config().get("theme_accent", "crimson-wheat")))
            apply_window_chrome(window, paths, theme_now, initial=True, pulse_frame=(delay > 0))

    shown_ev = threading.Event()
    loaded_ev = threading.Event()
    notified_ev = threading.Event()
    native_drop_bound = threading.Event()

    def _dispatch_dropped_paths(full_paths: list[str]) -> None:
        if not full_paths:
            return
        payload = json.dumps(full_paths, ensure_ascii=False)
        try:
            window.evaluate_js(
                f"window.dispatchEvent(new CustomEvent('wolfmedia:os-drop', {{ detail: {payload} }}));"
            )
        except Exception:
            logging.exception("Failed to dispatch wolfmedia:os-drop event")

    def _bind_native_webview2() -> None:
        """Bind zero-overhead native WebView2 FilesDropped listener & disable accidental Ctrl+Scroll zoom."""
        if native_drop_bound.is_set() or os.name != "nt":
            return
        try:
            from System import Action  # type: ignore[import-not-found]

            native_form = getattr(window, "native", None)
            if native_form is None:
                return

            def _configure_ui_thread() -> None:
                if native_drop_bound.is_set():
                    return
                if native_form.Controls.Count <= 0:
                    return
                ctrl = native_form.Controls[0]
                try:
                    ctrl.AllowExternalDrop = True
                except Exception:
                    pass
                try:
                    if ctrl.CoreWebView2 is not None:
                        ctrl.CoreWebView2.Settings.IsZoomControlEnabled = False
                except Exception:
                    pass

                def _on_web_message(_sender: Any, args: Any) -> None:
                    try:
                        raw = args.get_WebMessageAsJson()
                        if raw != '"FilesDropped"':
                            return
                        objs = args.get_AdditionalObjects()
                        if objs is None:
                            return
                        dropped: list[str] = []
                        for item in list(objs):
                            fpath = getattr(item, "Path", None)
                            if fpath:
                                dropped.append(str(fpath))
                        if dropped:
                            threading.Thread(
                                target=_dispatch_dropped_paths,
                                args=(dropped,),
                                daemon=True,
                            ).start()
                    except Exception:
                        logging.exception("Native WebView2 drop handler failed")

                ctrl.WebMessageReceived += _on_web_message
                native_drop_bound.set()

            native_form.Invoke(Action(_configure_ui_thread))
        except Exception:
            logging.exception("Failed to bind native WebView2 drag-and-drop bridge")

    def _notify_window_shown() -> None:
        if notified_ev.is_set():
            return
        if not (shown_ev.is_set() and loaded_ev.is_set()):
            return
        notified_ev.set()
        try:
            window.evaluate_js(
                "window.__WOLFMEDIA_SHOWN__=true;"
                "window.dispatchEvent(new CustomEvent('wolfmedia:window-shown'));"
            )
        except Exception:
            pass

    def _on_shown() -> None:
        shown_ev.set()
        threading.Thread(target=_schedule_dark_chrome, daemon=True).start()
        threading.Timer(0.45, _notify_window_shown).start()

    def _on_loaded() -> None:
        loaded_ev.set()
        threading.Timer(0.45, _notify_window_shown).start()
        _bind_native_webview2()

    def _dispatch_ext_inspect(event: dict[str, Any]) -> bool:
        focus_window(window)
        if not loaded_ev.is_set():
            return False
        payload = json.dumps(event, ensure_ascii=False)
        try:
            window.evaluate_js(
                f"window.dispatchEvent(new CustomEvent('wolfmedia:ext-inspect', {{ detail: {payload} }}));"
            )
            return True
        except Exception:
            logging.exception("Failed to dispatch wolfmedia:ext-inspect event")
            return False

    def _dispatch_ext_queue() -> None:
        if not loaded_ev.is_set():
            return
        try:
            window.evaluate_js(
                "window.dispatchEvent(new CustomEvent('wolfmedia:ext-queue-updated'));"
            )
        except Exception:
            pass

    def _dispatch_ext_theme(theme: str) -> None:
        norm = normalize_theme_id(theme)
        apply_window_chrome(window, paths, norm, initial=False, pulse_frame=False, sync_shortcuts=True)
        if not loaded_ev.is_set():
            return
        payload = json.dumps(norm)
        try:
            window.evaluate_js(
                f"window.dispatchEvent(new CustomEvent('wolfmedia:ext-theme', {{ detail: {payload} }}));"
            )
        except Exception:
            pass

    def _dispatch_ext_prefs(prefs: dict[str, Any]) -> None:
        if not loaded_ev.is_set():
            return
        payload = json.dumps(prefs, ensure_ascii=False)
        try:
            window.evaluate_js(
                f"window.dispatchEvent(new CustomEvent('wolfmedia:ext-prefs', {{ detail: {payload} }}));"
            )
        except Exception:
            pass

    service.set_ext_listeners(
        on_inspect=_dispatch_ext_inspect,
        on_queue=_dispatch_ext_queue,
        on_theme=_dispatch_ext_theme,
        on_prefs=_dispatch_ext_prefs,
    )

    def _on_closing() -> None:
        service.set_ext_listeners(on_inspect=None, on_queue=None, on_theme=None, on_prefs=None)
        service.queue.cancel_all()

    window.events.shown += _on_shown
    window.events.loaded += _on_loaded
    window.events.closing += _on_closing

    gui_backend = "edgechromium" if os.name == "nt" else None
    try:
        if initial_icon and initial_icon.is_file():
            try:
                webview.start(
                    gui=gui_backend,
                    debug=bool(os.environ.get("WOLFMEDIA_DEBUG")),
                    icon=str(initial_icon),
                )
            except TypeError:
                webview.start(
                    gui=gui_backend,
                    debug=bool(os.environ.get("WOLFMEDIA_DEBUG")),
                )
        else:
            webview.start(
                gui=gui_backend,
                debug=bool(os.environ.get("WOLFMEDIA_DEBUG")),
            )
    finally:
        service.queue.cancel_all()
        server.stop()


def main() -> None:
    if "--api-only" in sys.argv:
        port = 18765
        for arg in sys.argv:
            if arg.startswith("--port="):
                port = int(arg.split("=", 1)[1])
        run_desktop(dev_server_only=True, port=port)
    else:
        run_desktop()
