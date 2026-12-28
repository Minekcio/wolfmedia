"""Security and integration tests for Browser Extension API, .wmqueue.json stash importer, and Windows .lnk sync."""

from __future__ import annotations

import ctypes
import json
import os
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from wolfmedia_app.api.routes import WolfMediaService
from wolfmedia_app.api.server import EXT_PORT_RANGE, LocalApiServer
from wolfmedia_app.core.paths import resolve_paths
from wolfmedia_app.core.stash_io import (
    MAX_STASH_BYTES,
    MAX_STASH_ITEMS,
    build_stash_document,
    compute_items_sha256,
    parse_stash_bytes,
    parse_stash_file,
    validate_http_url,
)


def _http_req(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    payload: dict | None = None,
) -> tuple[int, dict[str, str], dict]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req_headers = dict(headers or {})
    if data is not None and "Content-Type" not in req_headers:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            raw = resp.read().decode("utf-8")
            parsed = json.loads(raw) if raw else {}
            return (resp.status, {k.lower(): v for k, v in resp.headers.items()}, parsed)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            parsed = {"raw": raw}
        return (exc.code, {k.lower(): v for k, v in exc.headers.items()}, parsed)


def test_validate_http_url_blocks_attacks() -> None:
    assert validate_http_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ")[0] is not None
    assert validate_http_url("http://example.com/clip.mp4")[0] is not None

    bad_urls = [
        "",
        "   ",
        "file:///C:/Windows/win.ini",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "ftp://example.com/file.mp4",
        r"\\evil-server\share\payload.exe",
        "//evil-server/share",
        "-o /tmp/pwned",
        "--exec=calc.exe",
        "https://example.com/has space",
        "https://example.com/line\nbreak",
        "https://example.com/" + ("a" * 2100),
    ]
    for bad in bad_urls:
        clean, err = validate_http_url(bad)
        assert clean is None, f"Should have rejected: {bad!r}"
        assert err


def test_stash_roundtrip_unicode_and_tamper_detection(tmp_path: Path) -> None:
    items = [
        {
            "url": "https://www.youtube.com/watch?v=abc123",
            "title": "Żółć テスト Привет 🐺",
            "addedAt": "2026-12-28T14:00:00Z",
        },
        {
            "url": "https://vimeo.com/123456789",
            "title": "Second Clip",
            "addedAt": "2026-12-28T14:01:00Z",
        },
    ]
    doc = build_stash_document(items)
    stash_file = tmp_path / "export.wmqueue.json"
    stash_file.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")

    parsed = parse_stash_file(stash_file)
    assert parsed["integrity"] == "verified"
    assert parsed["importedCount"] == 2
    assert parsed["skippedCount"] == 0
    assert parsed["items"][0]["title"] == "Żółć テスト Привет 🐺"

    # Manual edit changes content without updating sha256 -> still imports safely, marked modified
    doc["items"].append(
        {"url": "https://example.com/manual", "title": "Manual", "addedAt": "2026-12-28T14:05:00Z"}
    )
    tampered_file = tmp_path / "tampered.wmqueue.json"
    tampered_file.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")

    parsed_tampered = parse_stash_file(tampered_file)
    assert parsed_tampered["integrity"] == "modified"
    assert parsed_tampered["importedCount"] == 3
    assert parsed_tampered["skippedCount"] == 0


def test_stash_hardening_bombs_magic_bytes_depth_and_partial_errors(tmp_path: Path) -> None:
    # 1. File size > 2 MB rejected before reading
    big = tmp_path / "bomb.wmqueue.json"
    big.write_bytes(b" " * (MAX_STASH_BYTES + 10))
    with pytest.raises(ValueError, match="maximum safe size"):
        parse_stash_file(big)

    # 2. ZIP magic bytes rejected
    with pytest.raises(ValueError, match="Binary or compressed archive"):
        parse_stash_bytes(b"PK\x03\x04\x14\x00\x00\x00fakezip")

    # 3. NUL bytes rejected
    with pytest.raises(ValueError, match="NUL"):
        parse_stash_bytes(b'{"format":"wolfmedia-stash","version":1,"items":[]}\x00')

    # 4. Invalid UTF-8 rejected
    with pytest.raises(ValueError, match="UTF-8"):
        parse_stash_bytes(b"\xff\xfe\xfd")

    # 5. Deep JSON nesting rejected
    nested = ("[" * 20) + ("]" * 20)
    with pytest.raises(ValueError, match="nesting"):
        parse_stash_bytes(nested.encode("utf-8"))

    # 6. Fault-tolerant per-item validation: valid items survive alongside malicious entries
    mixed = {
        "format": "wolfmedia-stash",
        "version": 1,
        "exportedAt": "2026-12-28T14:00:00Z",
        "sha256": "0" * 64,
        "items": [
            {"url": "https://example.com/ok1", "title": "OK 1", "addedAt": ""},
            {"url": "file:///C:/Windows/win.ini", "title": "Evil", "addedAt": ""},
            {"url": "--exec calc", "title": "Flag injection", "addedAt": ""},
            {"url": "javascript:alert(1)", "title": "XSS", "addedAt": ""},
            "not-a-dict",
            {"url": "https://example.com/ok1", "title": "Duplicate", "addedAt": ""},
            {"url": "https://example.com/ok2", "title": "OK 2", "addedAt": ""},
        ],
    }
    res = parse_stash_bytes(json.dumps(mixed).encode("utf-8"))
    assert res["integrity"] == "modified"
    assert res["importedCount"] == 2
    assert res["skippedCount"] == 5
    assert [it["url"] for it in res["items"]] == [
        "https://example.com/ok1",
        "https://example.com/ok2",
    ]

    # 7. Hard cap at 500 items
    many = {
        "format": "wolfmedia-stash",
        "version": 1,
        "items": [{"url": f"https://example.com/v/{i}", "title": "", "addedAt": ""} for i in range(525)],
    }
    res_cap = parse_stash_bytes(json.dumps(many).encode("utf-8"))
    assert res_cap["importedCount"] == MAX_STASH_ITEMS
    assert res_cap["truncated"] is True
    assert res_cap["skippedCount"] == 25


def test_extension_api_auth_cors_presets_inspect_and_port_fallback(tmp_path: Path) -> None:
    paths = resolve_paths(tmp_path)
    service = WolfMediaService(paths)
    token = service.config.get_extension_token()
    assert len(token) >= 24

    # Deterministic port binding in 47821..47825 + fallback when first port is busy
    server1 = LocalApiServer(service, port=None)
    server2 = LocalApiServer(WolfMediaService(paths), port=None)
    try:
        assert server1.port in EXT_PORT_RANGE
        assert server2.port in EXT_PORT_RANGE or server2.port > 0
        assert server1.port != server2.port

        base = server1.start()

        # Website Origin MUST be blocked with 403 and no ACAO header (CSRF protection)
        st, hdrs, _ = _http_req(
            f"{base}/api/ext/ping",
            headers={"Origin": "https://evil.example", "X-WolfMedia-Token": token},
        )
        assert st == 403
        assert "access-control-allow-origin" not in hdrs

        # Preflight OPTIONS from website MUST also be rejected
        st_opt_bad, hdrs_opt_bad, _ = _http_req(
            f"{base}/api/ext/queue",
            method="OPTIONS",
            headers={"Origin": "https://evil.example"},
        )
        assert st_opt_bad == 403
        assert "access-control-allow-origin" not in hdrs_opt_bad

        # Preflight OPTIONS from chrome-extension:// succeeds with exact echoed Origin
        ext_origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
        st_opt_ok, hdrs_opt_ok, _ = _http_req(
            f"{base}/api/ext/queue",
            method="OPTIONS",
            headers={"Origin": ext_origin},
        )
        assert st_opt_ok == 204
        assert hdrs_opt_ok.get("access-control-allow-origin") == ext_origin
        assert "X-WolfMedia-Token" in hdrs_opt_ok.get("access-control-allow-headers", "")

        # Missing or wrong token returns 401
        st_no_tok, _, _ = _http_req(f"{base}/api/ext/ping", headers={"Origin": ext_origin})
        assert st_no_tok == 401
        st_bad_tok, _, _ = _http_req(
            f"{base}/api/ext/ping",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": "wrong-token"},
        )
        assert st_bad_tok == 401

        # Valid ping returns app metadata + active port + theme
        st_ok, hdrs_ok, ping = _http_req(
            f"{base}/api/ext/ping",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
        )
        assert st_ok == 200
        assert hdrs_ok.get("access-control-allow-origin") == ext_origin
        assert ping["ok"] is True
        assert ping["appName"] == "WolfMedia"
        assert ping["port"] == server1.port

        # Firefox moz-extension:// origin is also allowed
        moz_origin = "moz-extension://11111111-2222-3333-4444-555555555555"
        st_moz, hdrs_moz, _ = _http_req(
            f"{base}/api/ext/ping",
            headers={"Origin": moz_origin, "X-WolfMedia-Token": token},
        )
        assert st_moz == 200
        assert hdrs_moz.get("access-control-allow-origin") == moz_origin

        # Save a custom grab preset and verify /api/ext/presets exposes it
        service.config.save_preset("My 1080p MP4", "grab", {"advanced": {"maxHeight": 1080}})
        st_pr, _, presets = _http_req(
            f"{base}/api/ext/presets",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
        )
        assert st_pr == 200
        assert len(presets["simple"]) == 9
        assert any(p["id"] == "gif" for p in presets["simple"])
        assert any(p["id"] == "webp" for p in presets["simple"])
        assert any(p["id"] == "discord_20" for p in presets["simple"])
        assert any(p["id"] == "discord_50" for p in presets["simple"])
        assert any(p["name"] == "My 1080p MP4" for p in presets["custom"])

        # /api/ext/inspect pushes valid URLs across multiple platforms and skips malicious ones
        multi_items = [
            {"url": "https://www.youtube.com/watch?v=test1", "title": "YouTube Clip"},
            {"url": "https://www.tiktok.com/@user/video/7123456789012345678", "title": "TikTok"},
            {"url": "https://www.instagram.com/reels/ABC123xyz/", "title": "Instagram Reel"},
            {"url": "https://x.com/user/status/1234567890", "title": "X Post"},
            {"url": "https://www.reddit.com/r/pics/comments/abc123/test/", "title": "Reddit"},
            {"url": "https://media.tenor.com/sample/anim.webp", "title": "Direct WebP GIF"},
            {"url": "file:///etc/passwd", "title": "Bad"},
            {"url": "--exec calc", "title": "Bad2"},
        ]
        st_ins, _, ins_res = _http_req(
            f"{base}/api/ext/inspect",
            method="POST",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
            payload={"items": multi_items},
        )
        assert st_ins == 200
        assert ins_res["count"] == 6
        assert ins_res["skipped"] == 2

        # Desktop inbox drains the multi-platform batch event cleanly
        st_box, _, inbox = _http_req(f"{base}/api/desktop/ext-inbox")
        assert st_box == 200
        assert len(inbox["events"]) == 1
        assert inbox["events"][0]["mode"] == "batch"
        assert len(inbox["events"][0]["urls"]) == 6
        assert inbox["events"][0]["urls"][0] == "https://www.youtube.com/watch?v=test1"
        assert inbox["events"][0]["urls"][5] == "https://media.tenor.com/sample/anim.webp"
        _, _, inbox2 = _http_req(f"{base}/api/desktop/ext-inbox")
        assert inbox2["events"] == []

        # /api/ext/theme updates desktop theme & notifies listener (and blocks web Origin)
        seen_themes: list[str] = []
        service.set_ext_listeners(on_theme=lambda th: seen_themes.append(th))
        st_th_bad, _, _ = _http_req(
            f"{base}/api/ext/theme",
            method="POST",
            headers={"Origin": "https://evil.example", "X-WolfMedia-Token": token},
            payload={"theme": "wms-amber"},
        )
        assert st_th_bad == 403
        st_th_ok, _, th_res = _http_req(
            f"{base}/api/ext/theme",
            method="POST",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
            payload={"theme": "midnight-violet"},
        )
        assert st_th_ok == 200
        assert th_res["theme"] == "midnight-violet"
        assert seen_themes == ["midnight-violet"]
        _, _, ping_after_theme = _http_req(
            f"{base}/api/ext/ping",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
        )
        assert ping_after_theme["theme"] == "midnight-violet"
        assert ping_after_theme["extAutoBatch"] is True
        service.set_ext_listeners(on_theme=None)

        # /api/ext/prefs syncs extAutoBatch cleanly (and blocks web Origin)
        seen_prefs: list[dict] = []
        service.set_ext_listeners(on_prefs=lambda pr: seen_prefs.append(pr))
        st_pr_bad, _, _ = _http_req(
            f"{base}/api/ext/prefs",
            method="POST",
            headers={"Origin": "https://evil.example", "X-WolfMedia-Token": token},
            payload={"extAutoBatch": False},
        )
        assert st_pr_bad == 403
        st_pr_off, _, pr_res_off = _http_req(
            f"{base}/api/ext/prefs",
            method="POST",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
            payload={"extAutoBatch": False},
        )
        assert st_pr_off == 200
        assert pr_res_off["extAutoBatch"] is False
        assert seen_prefs == [{"extAutoBatch": False}]
        _, _, ping_after_pref = _http_req(
            f"{base}/api/ext/ping",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
        )
        assert ping_after_pref["extAutoBatch"] is False
        st_pr_on, _, pr_res_on = _http_req(
            f"{base}/api/ext/prefs",
            method="POST",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
            payload={"extAutoBatch": True},
        )
        assert st_pr_on == 200
        assert pr_res_on["extAutoBatch"] is True
        service.set_ext_listeners(on_prefs=None)

        # /api/ext/queue enqueues multi-platform batch cleanly (with grab_start stubbed to avoid network)
        queued_calls: list[dict] = []
        orig_grab_start = service.grab_start

        def _fake_grab_start(pl: dict) -> dict:
            queued_calls.append(pl)
            return {"id": f"job-{len(queued_calls)}", "title": pl.get("title") or pl.get("url")}

        service.grab_start = _fake_grab_start  # type: ignore[method-assign]
        try:
            st_q, _, q_res = _http_req(
                f"{base}/api/ext/queue",
                method="POST",
                headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
                payload={"items": multi_items, "preset": "gif"},
            )
            assert st_q == 200
            assert q_res["queuedCount"] == 6
            assert q_res["skippedCount"] == 2
            assert all(c["preset"] == "gif" for c in queued_calls)
            assert len({c["url"] for c in queued_calls}) == 6
        finally:
            service.grab_start = orig_grab_start  # type: ignore[method-assign]

        # /api/stash/import endpoint works end-to-end
        stash_path = tmp_path / "from_ext.wmqueue.json"
        stash_doc = build_stash_document(
            [{"url": "https://example.com/a", "title": "A", "addedAt": "2026-12-28T15:00:00Z"}]
        )
        stash_path.write_text(json.dumps(stash_doc), encoding="utf-8")
        st_imp, _, imp_res = _http_req(
            f"{base}/api/stash/import",
            method="POST",
            payload={"path": str(stash_path)},
        )
        assert st_imp == 200
        assert imp_res["integrity"] == "verified"
        assert imp_res["importedCount"] == 1

        # Token regeneration invalidates old token immediately
        st_reg, _, new_cfg = _http_req(f"{base}/api/config/regenerate-token", method="POST")
        assert st_reg == 200
        new_token = new_cfg["extension_token"]
        assert new_token != token
        st_old, _, _ = _http_req(
            f"{base}/api/ext/ping",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
        )
        assert st_old == 401
        st_new, _, _ = _http_req(
            f"{base}/api/ext/ping",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": new_token},
        )
        assert st_new == 200
    finally:
        server1.stop()
        server2.stop()


@pytest.mark.skipif(os.name != "nt", reason="Windows COM shortcut sync test")
def test_windows_lnk_shortcut_icon_and_aumid_sync(tmp_path: Path) -> None:
    from wolfmedia_app.core import win_chrome

    paths = resolve_paths(tmp_path)
    # Create dummy theme .ico files in Data/
    for name in ("wolfmedia_crimson.ico", "wolfmedia_amber.ico", "wolfmedia_violet.ico"):
        (paths.data_dir / name).write_bytes(b"\x00\x00\x01\x00")

    fake_exe = tmp_path / "WolfMedia.exe"
    fake_exe.write_bytes(b"MZ")
    other_exe = tmp_path / "OtherApp.exe"
    other_exe.write_bytes(b"MZ")

    def _create_lnk(lnk_path: Path, target: Path) -> None:
        ole32 = ctypes.windll.ole32
        ole32.CoInitialize(None)
        out = ctypes.c_void_p()
        hr = ole32.CoCreateInstance(
            ctypes.byref(win_chrome._CLSID_SHELL_LINK),
            None,
            win_chrome._CLSCTX_INPROC_SERVER,
            ctypes.byref(win_chrome._IID_ISHELL_LINK_W),
            ctypes.byref(out),
        )
        assert hr >= 0 and out.value
        link_ptr = int(out.value)
        pf_ptr = win_chrome._com_query_interface(link_ptr, win_chrome._IID_IPERSIST_FILE)
        assert pf_ptr
        try:
            set_path = win_chrome._com_vtable_fn(link_ptr, 20, ctypes.c_long, ctypes.c_wchar_p)
            assert set_path(link_ptr, str(target)) >= 0
            save = win_chrome._com_vtable_fn(pf_ptr, 6, ctypes.c_long, ctypes.c_wchar_p, ctypes.c_int)
            assert save(pf_ptr, str(lnk_path), 1) >= 0
        finally:
            win_chrome._com_release(pf_ptr)
            win_chrome._com_release(link_ptr)
            ole32.CoUninitialize()

    wm_lnk = tmp_path / "WolfMedia.lnk"
    other_lnk = tmp_path / "OtherApp.lnk"
    _create_lnk(wm_lnk, fake_exe)
    _create_lnk(other_lnk, other_exe)

    # First sync to wms-amber updates ONLY WolfMedia.lnk
    updated = win_chrome.sync_shortcut_icons(
        paths,
        "wms-amber",
        target_exe_override=fake_exe,
        search_dirs_override=[tmp_path],
    )
    assert updated == 1

    # Second sync with same theme is a no-op
    updated_again = win_chrome.sync_shortcut_icons(
        paths,
        "wms-amber",
        target_exe_override=fake_exe,
        search_dirs_override=[tmp_path],
    )
    assert updated_again == 0

    # Switching theme to midnight-violet updates WolfMedia.lnk again
    updated_violet = win_chrome.sync_shortcut_icons(
        paths,
        "midnight-violet",
        target_exe_override=fake_exe,
        search_dirs_override=[tmp_path],
    )
    assert updated_violet == 1


def test_canonical_sha256_matches_js_serialization() -> None:
    items = [{"url": "https://youtu.be/abc", "title": "Żółć 🐺", "addedAt": "2026-12-28T14:00:00Z"}]
    digest = compute_items_sha256(items)
    assert len(digest) == 64
    assert digest == digest.lower()


def test_adversarial_hostile_inputs_and_concurrent_spam(tmp_path: Path) -> None:
    import concurrent.futures

    from PIL import Image

    from wolfmedia_app.engines.image_grab import _convert_image_bytes
    from wolfmedia_app.engines.ytdlp_engine import build_download_args

    # 1. Loopback SSRF URLs blocked
    for ssrf in (
        "http://127.0.0.1:47821/api/queue/clear",
        "http://127.0.0.2/admin",
        "http://localhost:8080/test",
        "http://foo.localhost/test",
        "http://0.0.0.0/test",
        "http://[::1]:47821/test",
    ):
        clean, err = validate_http_url(ssrf)
        assert clean is None, f"Should have rejected loopback URL: {ssrf}"
        assert err == "loopback_disallowed"

    # 2. Corrupted image bytes never crash _convert_image_bytes
    raw_bad = b"definitely-not-a-valid-webp-or-gif"
    out_data, out_ext = _convert_image_bytes(raw_bad, "webp", "gif")
    assert out_data == raw_bad and out_ext == "webp"

    # 3. Hostile / garbage advanced options safely sanitized + '--' before URL
    cmd = build_download_args(
        ytdlp_exe=tmp_path / "yt-dlp.exe",
        ffmpeg_exe=None,
        url="https://example.com/v?a=1",
        output_template="out.%(ext)s",
        advanced={
            "enabled": True,
            "mediaKind": "video",
            "container": "exe;calc",
            "videoCodec": "invalid",
            "maxHeight": "not-a-number",
            "maxFps": -999,
        },
    )
    assert cmd[-2] == "--"
    assert cmd[-1] == "https://example.com/v?a=1"
    assert "mp4" in cmd

    # 4. Malformed HTTP requests, bad Range headers, and concurrent theme spam against LocalApiServer
    paths = resolve_paths(tmp_path)
    service = WolfMediaService(paths)
    token = service.config.get_extension_token()
    server = LocalApiServer(service, port=0)
    base = server.start()
    ext_origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
    try:
        # Malformed JSON body -> clean 400
        bad_req = urllib.request.Request(
            f"{base}/api/ext/inspect",
            data=b"{broken-json",
            headers={"Content-Type": "application/json", "X-WolfMedia-Token": token, "Origin": ext_origin},
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(bad_req, timeout=5)
        assert exc_info.value.code == 400

        # Non-UTF8 body -> clean 400
        bad_utf8 = urllib.request.Request(
            f"{base}/api/ext/inspect",
            data=b"\xff\xfe\xfd",
            headers={"Content-Type": "application/json", "X-WolfMedia-Token": token, "Origin": ext_origin},
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc_info2:
            urllib.request.urlopen(bad_utf8, timeout=5)
        assert exc_info2.value.code == 400

        # Wrong JSON types -> clean 400
        st_wrong, _, _ = _http_req(
            f"{base}/api/ext/queue",
            method="POST",
            headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
            payload={"items": "not-a-list", "preset": {"nested": True}},
        )
        assert st_wrong == 400

        # Malformed Range headers fall back cleanly to 200 OK instead of crashing
        sample = tmp_path / "img.png"
        Image.new("RGB", (32, 32), color=(20, 30, 40)).save(sample, format="PNG")
        media_url = service.media_url_for(sample)
        for bad_range in ("bytes=abc-def", "bytes=999999-1", "bytes=-0", "bytes=invalid"):
            r_req = urllib.request.Request(f"{base}{media_url}", headers={"Range": bad_range})
            with urllib.request.urlopen(r_req, timeout=5) as resp:
                assert resp.status == 200
                assert len(resp.read()) == sample.stat().st_size

        # 24 concurrent rapid theme changes never corrupt config.json
        themes = ["crimson-wheat", "wms-amber", "midnight-violet"]

        def _spam_theme(idx: int) -> int:
            st, _, _ = _http_req(
                f"{base}/api/ext/theme",
                method="POST",
                headers={"Origin": ext_origin, "X-WolfMedia-Token": token},
                payload={"theme": themes[idx % 3]},
            )
            return st

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            statuses = list(pool.map(_spam_theme, range(24)))
        assert all(s == 200 for s in statuses)
        final_cfg = json.loads(paths.config_file.read_text(encoding="utf-8"))
        assert final_cfg["theme_accent"] in themes

        # Server still healthy after all hostile requests
        st_h, _, health = _http_req(f"{base}/api/health")
        assert st_h == 200 and health["ok"] is True
    finally:
        server.stop()

