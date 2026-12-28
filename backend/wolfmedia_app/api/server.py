"""Local 127.0.0.1 HTTP server serving React UI, JSON REST API, and Range-enabled media previews."""

from __future__ import annotations

import hmac
import json
import mimetypes
import os
import socket
import threading
import urllib.error
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from ..core.fs_safe import encode_iri
from ..core.tools_manager import _get_ssl_context
from ..core.win_chrome import THEME_CHROME, normalize_theme_id
from ..version import APP_VERSION
from .routes import WolfMediaService

DEFAULT_EXT_PORT = 47821
EXT_PORT_RANGE = (47821, 47822, 47823, 47824, 47825)
_ALLOWED_EXT_ORIGIN_PREFIXES = (
    "chrome-extension://",
    "moz-extension://",
    "safari-web-extension://",
    "extension://",
)


def _validate_ext_origin(origin: str | None) -> tuple[bool, str]:
    """Allow only browser-extension origins (or absent Origin); reject regular web origins (CSRF)."""
    if not origin:
        return (True, "")
    clean = origin.strip()
    if any(ch in clean for ch in ("\r", "\n", " ", "\t")):
        return (False, "")
    low = clean.lower()
    if low.startswith(_ALLOWED_EXT_ORIGIN_PREFIXES):
        return (True, clean)
    return (False, "")

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("image/avif", ".avif")


def _build_handler(service: WolfMediaService):
    class WolfMediaHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            # Silence verbose console request logs in production
            return

        def _send_json(self, status: int, data: Any) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)

        def _send_ext_json(self, status: int, data: Any, allowed_origin: str = "") -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            if allowed_origin:
                self.send_header("Access-Control-Allow-Origin", allowed_origin)
                self.send_header("Vary", "Origin")
            self.end_headers()
            self.wfile.write(body)

        def _authorize_ext_request(self) -> tuple[bool, str]:
            origin_ok, allowed_origin = _validate_ext_origin(self.headers.get("Origin"))
            if not origin_ok:
                self._send_ext_json(
                    HTTPStatus.FORBIDDEN,
                    {"error": "Origin not allowed for extension API."},
                )
                return (False, "")
            expected = service.config.get_extension_token()
            provided = (self.headers.get("X-WolfMedia-Token") or "").strip()
            if not expected or not provided or not hmac.compare_digest(provided, expected):
                self._send_ext_json(
                    HTTPStatus.UNAUTHORIZED,
                    {"error": "Invalid or missing X-WolfMedia-Token."},
                    allowed_origin=allowed_origin,
                )
                return (False, "")
            return (True, allowed_origin)

        def _read_json(self) -> dict[str, Any]:
            raw_len = self.headers.get("Content-Length") or "0"
            try:
                length = int(raw_len)
            except ValueError as exc:
                self.close_connection = True
                raise ValueError("Invalid Content-Length header") from exc
            if length < 0:
                self.close_connection = True
                raise ValueError("Negative Content-Length header")
            if length == 0:
                return {}
            if length > 5 * 1024 * 1024:
                self.close_connection = True
                raise ValueError("Request payload exceeds maximum allowed size (5 MB)")
            raw = self.rfile.read(length)
            if not raw:
                return {}
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ValueError("Malformed UTF-8 JSON body") from exc
            return parsed if isinstance(parsed, dict) else {}

        def _serve_file_with_range(self, file_path: Path) -> None:
            if not file_path.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found"})
                return
            file_size = file_path.stat().st_size
            ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
            range_header = self.headers.get("Range")

            if range_header and range_header.startswith("bytes=") and file_size > 0:
                spec = range_header.replace("bytes=", "", 1).split(",")[0].strip()
                start_s, sep, end_s = spec.partition("-")
                try:
                    if not sep:
                        raise ValueError("Invalid range")
                    if not start_s and end_s:
                        suffix_len = int(end_s)
                        if suffix_len <= 0:
                            raise ValueError("Invalid suffix range")
                        start = max(0, file_size - suffix_len)
                        end = file_size - 1
                    else:
                        start = int(start_s) if start_s else 0
                        end = int(end_s) if end_s else file_size - 1
                        if start < 0 or end < start or start >= file_size:
                            raise ValueError("Out-of-bounds range")
                        end = min(end, file_size - 1)
                    length = end - start + 1
                except ValueError:
                    start = -1
                    end = -1
                    length = 0

                if length > 0:
                    self.send_response(HTTPStatus.PARTIAL_CONTENT)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
                    self.send_header("Content-Length", str(length))
                    self.end_headers()
                    with file_path.open("rb") as handle:
                        handle.seek(start)
                        remaining = length
                        while remaining > 0:
                            chunk = handle.read(min(256 * 1024, remaining))
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            remaining -= len(chunk)
                    return

            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(file_size))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            with file_path.open("rb") as handle:
                while True:
                    chunk = handle.read(256 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)

        def _proxy_remote_stream(self, stream_info: dict[str, Any]) -> None:
            candidates = [str(stream_info.get("url") or "")]
            for fb in stream_info.get("fallbacks") or []:
                fb_s = str(fb or "")
                if fb_s.startswith(("http://", "https://")):
                    candidates.append(fb_s)
            candidates = [u for u in candidates if u.startswith(("http://", "https://"))]
            if not candidates:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Invalid stream"})
                return
            headers = dict(stream_info.get("headers") or {})
            range_hdr = self.headers.get("Range")
            if range_hdr:
                headers["Range"] = range_hdr

            resp = None
            last_http_err: urllib.error.HTTPError | None = None
            last_exc: Exception | None = None
            for cand_url in candidates:
                req = urllib.request.Request(encode_iri(cand_url), headers=headers)
                try:
                    resp = urllib.request.urlopen(req, timeout=25, context=_get_ssl_context())
                    break
                except urllib.error.HTTPError as exc:
                    last_http_err = exc
                    if exc.code not in (403, 404, 410):
                        break
                except Exception as exc:
                    last_exc = exc
                    break

            if resp is None:
                if last_http_err is not None:
                    self._send_json(last_http_err.code, {"error": f"Upstream stream HTTP {last_http_err.code}"})
                else:
                    self._send_json(HTTPStatus.BAD_GATEWAY, {"error": str(last_exc or "Upstream stream failed")})
                return

            try:
                status = getattr(resp, "status", HTTPStatus.OK)
                ext_hint = str(stream_info.get("ext") or "").lstrip(".")
                fallback_ct = (
                    mimetypes.guess_type(f"media.{ext_hint}")[0]
                    if ext_hint
                    else None
                ) or "video/mp4"
                ctype = resp.headers.get("Content-Type") or fallback_ct
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Accept-Ranges", resp.headers.get("Accept-Ranges") or "bytes")
                if resp.headers.get("Content-Length"):
                    self.send_header("Content-Length", resp.headers["Content-Length"])
                if resp.headers.get("Content-Range"):
                    self.send_header("Content-Range", resp.headers["Content-Range"])
                self.send_header("Cache-Control", "no-store")
                self.end_headers()

                while True:
                    chunk = resp.read(128 * 1024)
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                        break
            finally:
                resp.close()

        def _serve_ui_static(self, req_path: str) -> None:
            ui_root = service.paths.ui_dist_dir.resolve()
            clean = req_path.lstrip("/") or "index.html"
            candidate = (ui_root / clean).resolve()
            try:
                candidate.relative_to(ui_root)
            except ValueError:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden"})
                return
            if not candidate.is_file():
                candidate = ui_root / "index.html"
            if not candidate.is_file():
                html = (
                    b"<html><body style='background:#0a090e;color:#eee;font-family:sans-serif;padding:40px'>"
                    b"<h2>WolfMedia UI not built yet</h2>"
                    b"<p>Run <code>npm run build</code> inside <code>frontend/</code>.</p></body></html>"
                )
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(html)
                return

            if candidate.name == "index.html":
                cfg = service.config.get_config()
                theme = normalize_theme_id(str(cfg.get("theme_accent", "crimson-wheat")))
                lang = "pl" if cfg.get("language") == "pl" else "en"
                bg_hex = THEME_CHROME[theme]["bg_hex"]
                favicon_map = {
                    "wms-amber": "./icon-amber.png",
                    "midnight-violet": "./icon-violet.png",
                    "crimson-wheat": "./icon-crimson.png",
                }
                favicon = favicon_map.get(theme, "./icon-crimson.png")
                show_intro = bool(cfg.get("intro_always_show", False)) or (
                    str(cfg.get("intro_last_seen_version") or "") != APP_VERSION
                )
                boot_json = json.dumps(
                    {
                        "theme": theme,
                        "lang": lang,
                        "version": APP_VERSION,
                        "outputDir": str(cfg.get("output_dir") or ""),
                        "showIntro": show_intro,
                    }
                )

                raw_html = candidate.read_text(encoding="utf-8")
                raw_html = raw_html.replace(
                    '<html lang="en" class="dark">',
                    f'<html lang="{lang}" data-theme="{theme}" class="dark" style="background-color:{bg_hex}">',
                    1,
                )
                raw_html = raw_html.replace('href="./icon.png"', f'href="{favicon}"', 1)
                raw_html = raw_html.replace(
                    "</head>",
                    f"<script>window.__WOLFMEDIA_BOOT__={boot_json};</script></head>",
                    1,
                )
                body = raw_html.encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
                return

            self._serve_file_with_range(candidate)

        def do_OPTIONS(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            if path.startswith("/api/ext/"):
                origin_ok, allowed_origin = _validate_ext_origin(self.headers.get("Origin"))
                if not origin_ok:
                    self._send_ext_json(
                        HTTPStatus.FORBIDDEN,
                        {"error": "Origin not allowed for extension API."},
                    )
                    return
                self.send_response(HTTPStatus.NO_CONTENT)
                if allowed_origin:
                    self.send_header("Access-Control-Allow-Origin", allowed_origin)
                    self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, X-WolfMedia-Token")
                self.send_header("Access-Control-Max-Age", "600")
                self.end_headers()
                return
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)
            try:
                if path.startswith("/api/ext/"):
                    ok, allowed_origin = self._authorize_ext_request()
                    if not ok:
                        return
                    if path == "/api/ext/ping":
                        self._send_ext_json(HTTPStatus.OK, service.ext_ping(), allowed_origin)
                    elif path == "/api/ext/presets":
                        self._send_ext_json(HTTPStatus.OK, service.ext_presets(), allowed_origin)
                    else:
                        self._send_ext_json(
                            HTTPStatus.NOT_FOUND,
                            {"error": f"Unknown endpoint: {path}"},
                            allowed_origin,
                        )
                    return

                if path == "/api/health":
                    self._send_json(HTTPStatus.OK, service.get_health())
                elif path == "/api/desktop/ext-inbox":
                    self._send_json(HTTPStatus.OK, {"events": service.drain_ext_inbox()})
                elif path == "/api/config":
                    self._send_json(HTTPStatus.OK, service.config.get_config())
                elif path == "/api/presets":
                    self._send_json(HTTPStatus.OK, {"presets": service.config.list_presets()})
                elif path == "/api/hardware":
                    refresh = qs.get("refresh", ["0"])[0] == "1"
                    self._send_json(HTTPStatus.OK, service.get_hardware(force_refresh=refresh))
                elif path == "/api/browsers":
                    self._send_json(HTTPStatus.OK, {"browsers": service.get_browsers()})
                elif path == "/api/tools/status":
                    quick = qs.get("quick", ["0"])[0] == "1"
                    self._send_json(HTTPStatus.OK, service.tools.get_status(include_versions=not quick))
                elif path == "/api/enhance/models":
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "models": service.enhance.list_models(),
                            "install": service.enhance.get_install_state(),
                        },
                    )
                elif path == "/api/queue":
                    self._send_json(HTTPStatus.OK, service.queue.list_jobs())
                elif path == "/api/media/file":
                    token = (qs.get("token") or [""])[0]
                    target = service.resolve_media_token(token)
                    if not target:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Invalid media token"})
                        return
                    self._serve_file_with_range(target)
                elif path == "/api/grab/stream":
                    token = (qs.get("token") or [""])[0]
                    stream_info = service.resolve_stream_token(token)
                    if not stream_info:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Stream expired or invalid"})
                        return
                    self._proxy_remote_stream(stream_info)
                elif path.startswith("/api/"):
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown endpoint: {path}"})
                else:
                    self._serve_ui_static(path)
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})

        def do_POST(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            try:
                if path.startswith("/api/ext/"):
                    ok, allowed_origin = self._authorize_ext_request()
                    if not ok:
                        return
                    try:
                        body = self._read_json()
                        if path == "/api/ext/inspect":
                            self._send_ext_json(HTTPStatus.OK, service.ext_inspect(body), allowed_origin)
                        elif path == "/api/ext/queue":
                            self._send_ext_json(HTTPStatus.OK, service.ext_queue(body), allowed_origin)
                        elif path == "/api/ext/theme":
                            self._send_ext_json(HTTPStatus.OK, service.ext_set_theme(body), allowed_origin)
                        elif path == "/api/ext/prefs":
                            self._send_ext_json(HTTPStatus.OK, service.ext_set_prefs(body), allowed_origin)
                        else:
                            self._send_ext_json(
                                HTTPStatus.NOT_FOUND,
                                {"error": f"Unknown endpoint: {path}"},
                                allowed_origin,
                            )
                    except Exception as exc:
                        self._send_ext_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)}, allowed_origin)
                    return

                body = self._read_json()
                if path == "/api/config":
                    self._send_json(HTTPStatus.OK, service.update_config(body))
                elif path == "/api/config/regenerate-token":
                    self._send_json(HTTPStatus.OK, service.config.regenerate_extension_token())
                elif path == "/api/stash/import":
                    self._send_json(HTTPStatus.OK, service.import_stash(body))
                elif path == "/api/presets":
                    preset = service.config.save_preset(
                        name=str(body.get("name") or "Custom Preset"),
                        category=str(body.get("category") or "image"),
                        options=dict(body.get("options") or {}),
                    )
                    self._send_json(HTTPStatus.OK, {"preset": preset})
                elif path == "/api/tools/install":
                    targets = body.get("targets")
                    self._send_json(HTTPStatus.OK, service.tools.start_install(targets))
                elif path == "/api/files/scan":
                    paths = [str(p) for p in (body.get("paths") or [])]
                    items, skipped = service.scan_paths(paths)
                    self._send_json(HTTPStatus.OK, {"items": items, "skipped": skipped})
                elif path == "/api/files/open":
                    self._send_json(HTTPStatus.OK, service.open_path(str(body.get("path") or "")))
                elif path == "/api/media/probe":
                    self._send_json(HTTPStatus.OK, service.probe_media(body))
                elif path == "/api/grab/inspect":
                    self._send_json(HTTPStatus.OK, service.grab_inspect(body))
                elif path == "/api/grab/expand":
                    self._send_json(HTTPStatus.OK, service.grab_expand(body))
                elif path == "/api/grab/start":
                    self._send_json(HTTPStatus.OK, {"job": service.grab_start(body)})
                elif path == "/api/forge/image/preview":
                    self._send_json(HTTPStatus.OK, service.forge_image_preview(body))
                elif path == "/api/forge/image/run":
                    self._send_json(HTTPStatus.OK, {"job": service.forge_image_run(body)})
                elif path == "/api/forge/media/preview":
                    self._send_json(HTTPStatus.OK, service.forge_media_preview(body))
                elif path == "/api/forge/media/run":
                    self._send_json(HTTPStatus.OK, {"job": service.forge_media_run(body)})
                elif path == "/api/forge/compare":
                    self._send_json(HTTPStatus.OK, service.forge_compare_result(body))
                elif path == "/api/enhance/install":
                    self._send_json(HTTPStatus.OK, service.enhance_install(str(body.get("id") or "")))
                elif path == "/api/enhance/preview":
                    self._send_json(HTTPStatus.OK, service.enhance_preview(body))
                elif path == "/api/enhance/compare":
                    self._send_json(HTTPStatus.OK, service.enhance_compare_result(body))
                elif path == "/api/enhance/run":
                    self._send_json(HTTPStatus.OK, {"job": service.enhance_run(body)})
                elif path == "/api/queue/pause":
                    service.queue.pause_queue()
                    self._send_json(HTTPStatus.OK, service.queue.list_jobs())
                elif path == "/api/queue/resume":
                    service.queue.resume_queue()
                    self._send_json(HTTPStatus.OK, service.queue.list_jobs())
                elif path == "/api/queue/cancel":
                    job_id = str(body.get("id") or "")
                    self._send_json(HTTPStatus.OK, {"cancelled": service.queue.cancel_job(job_id)})
                elif path == "/api/queue/remove":
                    job_id = str(body.get("id") or "")
                    self._send_json(HTTPStatus.OK, {"removed": service.queue.remove_job(job_id)})
                elif path == "/api/queue/clear":
                    removed = service.queue.clear_finished()
                    self._send_json(HTTPStatus.OK, {"removed": removed})
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown endpoint: {path}"})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})

        def do_DELETE(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            try:
                if path.startswith("/api/presets/"):
                    preset_id = path.split("/api/presets/", 1)[1]
                    ok = service.config.delete_preset(preset_id)
                    self._send_json(HTTPStatus.OK, {"deleted": ok})
                elif path.startswith("/api/enhance/models/"):
                    model_id = path.split("/api/enhance/models/", 1)[1]
                    ok = service.enhance.remove_model(model_id)
                    self._send_json(HTTPStatus.OK, {"deleted": ok})
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown endpoint: {path}"})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})

    return WolfMediaHandler


class _ExclusiveThreadingHTTPServer(ThreadingHTTPServer):
    """Prevent Windows SO_REUSEADDR dual-bind collisions so 47821-47825 port fallback works reliably."""

    allow_reuse_address = False

    def server_bind(self) -> None:
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            try:
                self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            except OSError:
                pass
        super().server_bind()


class LocalApiServer:
    """Lifecycle wrapper around ThreadingHTTPServer bound to 127.0.0.1."""

    def __init__(self, service: WolfMediaService, port: int | None = None) -> None:
        self.service = service
        handler = _build_handler(service)
        httpd: ThreadingHTTPServer | None = None
        if port is None:
            for candidate in EXT_PORT_RANGE:
                try:
                    httpd = _ExclusiveThreadingHTTPServer(("127.0.0.1", candidate), handler)
                    break
                except OSError:
                    continue
            if httpd is None:
                httpd = _ExclusiveThreadingHTTPServer(("127.0.0.1", 0), handler)
        else:
            httpd = _ExclusiveThreadingHTTPServer(("127.0.0.1", port), handler)

        self._httpd = httpd
        self._httpd.daemon_threads = True
        self.port = int(self._httpd.server_address[1])
        self.service.active_port = self.port
        self._thread: threading.Thread | None = None

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> str:
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        return self.base_url

    def stop(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            self._httpd.shutdown()
        self._httpd.server_close()
