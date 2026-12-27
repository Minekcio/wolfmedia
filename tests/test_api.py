"""End-to-end tests for the local 127.0.0.1 HTTP API server & Range media streaming."""

from __future__ import annotations

import json
import urllib.request
from pathlib import Path

from PIL import Image

from wolfmedia_app.api.routes import WolfMediaService
from wolfmedia_app.api.server import LocalApiServer
from wolfmedia_app.core.paths import resolve_paths


def _json_req(url: str, payload: dict | None = None) -> dict:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"} if data is not None else {},
        method="POST" if data is not None else "GET",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))


def test_local_api_health_scan_preview_and_range(tmp_path: Path) -> None:
    paths = resolve_paths(tmp_path)
    service = WolfMediaService(paths)
    server = LocalApiServer(service, port=0)
    base = server.start()

    try:
        health = _json_req(f"{base}/api/health")
        assert health["ok"] is True
        assert health["appName"] == "WolfMedia"

        # Create a test image with Polish filename + an empty 0-byte file that should be skipped
        sample = tmp_path / "próbka_żółć.png"
        Image.new("RGB", (240, 160), color=(209, 73, 91)).save(sample, format="PNG")
        empty_bad = tmp_path / "broken_empty.mp4"
        empty_bad.write_bytes(b"")

        scanned = _json_req(f"{base}/api/files/scan", {"paths": [str(sample), str(empty_bad)]})
        assert len(scanned["items"]) == 1
        assert "broken_empty.mp4" in (scanned.get("skipped") or [])
        item = scanned["items"][0]
        assert item["kind"] == "image"

        # Preview A/B endpoint
        ab = _json_req(
            f"{base}/api/forge/image/preview",
            {
                "path": str(sample),
                "options": {"format": "webp", "quality": 80, "resizeMode": "none", "stripExif": True},
            },
        )
        assert ab["afterUrl"].startswith("/api/media/file?token=")
        assert "&v=" in ab["afterUrl"]

        # Compare saved image output via /api/forge/compare
        saved_webp = tmp_path / "próbka_żółć.webp"
        Image.new("RGB", (240, 160), color=(209, 73, 91)).save(saved_webp, format="WEBP", quality=80)
        cmp_img = _json_req(
            f"{base}/api/forge/compare",
            {
                "kind": "image",
                "beforePath": str(sample),
                "outputPaths": [str(saved_webp)],
                "outputMap": {str(sample.resolve()): str(saved_webp)},
            },
        )
        assert cmp_img["fromSaved"] is True
        assert cmp_img["savedName"] == saved_webp.name
        assert "&v=" in cmp_img["afterUrl"]

        # Verify HTTP Range request (206 Partial Content) on media endpoint
        range_req = urllib.request.Request(
            f"{base}{ab['afterUrl']}", headers={"Range": "bytes=0-15"}
        )
        with urllib.request.urlopen(range_req, timeout=5) as resp:
            assert resp.status == 206
            chunk = resp.read()
            assert len(chunk) == 16

        # Verify boot theme/lang HTML injection eliminates startup theme flash
        ui_dir = paths.ui_dist_dir
        ui_dir.mkdir(parents=True, exist_ok=True)
        (ui_dir / "index.html").write_text(
            '<!doctype html><html lang="en" class="dark"><head><link rel="icon" href="./icon.png" /></head><body></body></html>',
            encoding="utf-8",
        )
        _json_req(f"{base}/api/config", {"theme_accent": "wms-amber", "language": "pl"})
        with urllib.request.urlopen(f"{base}/", timeout=5) as html_resp:
            assert html_resp.headers.get("Cache-Control") == "no-store"
            html_txt = html_resp.read().decode("utf-8")
            assert 'data-theme="wms-amber"' in html_txt
            assert 'lang="pl"' in html_txt
            assert "window.__WOLFMEDIA_BOOT__" in html_txt
            assert "./icon-amber.png" in html_txt

        _json_req(f"{base}/api/config", {"theme_accent": "midnight-violet", "language": "en"})
        with urllib.request.urlopen(f"{base}/", timeout=5) as html_resp2:
            html_txt2 = html_resp2.read().decode("utf-8")
            assert 'data-theme="midnight-violet"' in html_txt2
            assert "./icon-violet.png" in html_txt2
    finally:
        server.stop()
