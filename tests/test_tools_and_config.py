"""Tests for ConfigStore, presets, hardware guardrails, SHA-256 parsing, and QueueManager."""

from __future__ import annotations

import time
from pathlib import Path

from wolfmedia_app.core.browsers import build_cookie_args, detect_browsers
from wolfmedia_app.core.config import ConfigStore
from wolfmedia_app.core.hardware import compute_guardrails
from wolfmedia_app.core.paths import resolve_paths
from wolfmedia_app.core.queue_manager import QueueManager
from wolfmedia_app.core.tools_manager import _parse_sha256_sums


def test_browsers_detection_and_cookies_file(tmp_path: Path) -> None:
    browsers = detect_browsers()
    ids = {b["id"] for b in browsers}
    assert "opera_gx" in ids or "firefox" in ids

    assert build_cookie_args("none") == []
    cfile = tmp_path / "cookies.txt"
    cfile.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    assert build_cookie_args("file", str(cfile)) == ["--cookies", str(cfile)]

    try:
        build_cookie_args("file", str(tmp_path / "missing.txt"))
        raise AssertionError("Expected ValueError for missing cookies.txt")
    except ValueError:
        pass


def test_config_and_custom_presets(tmp_path: Path) -> None:
    paths = resolve_paths(tmp_path)
    store = ConfigStore(paths)
    assert store.get_config()["language"] == "en"

    updated = store.update_config({"language": "pl", "overwrite_existing": True})
    assert updated["language"] == "pl"
    assert updated["overwrite_existing"] is True

    # Reload from disk
    store2 = ConfigStore(paths)
    assert store2.get_config()["language"] == "pl"

    preset = store2.save_preset("My WebP 75", "image", {"format": "webp", "quality": 75})
    all_presets = store2.list_presets()
    assert any(p["id"] == preset["id"] for p in all_presets)
    assert store2.delete_preset(preset["id"]) is True
    assert not any(p["id"] == preset["id"] for p in store2.list_presets())

    # UI state & custom grab preset persistence across restarts
    store2.update_config(
        {
            "intro_always_show": True,
            "intro_last_seen_version": "1.0.0",
            "auto_update_ytdlp": False,
            "ytdlp_last_check_ts": 1700000000.0,
            "ui_state": {
                "grab": {"preset": "audio_flac", "advanced": {"enabled": True, "container": "mkv"}},
                "forge": {"subMode": "media"},
            },
        }
    )
    grab_preset = store2.save_preset(
        "4K MKV AV1",
        "grab",
        {"advanced": {"enabled": True, "mediaKind": "video", "container": "mkv", "videoCodec": "av1"}},
    )
    store3 = ConfigStore(paths)
    reloaded = store3.get_config()
    assert reloaded["intro_always_show"] is True
    assert reloaded["intro_last_seen_version"] == "1.0.0"
    assert reloaded["auto_update_ytdlp"] is False
    assert reloaded["ytdlp_last_check_ts"] == 1700000000.0
    assert reloaded["ui_state"]["grab"]["preset"] == "audio_flac"
    assert reloaded["ui_state"]["forge"]["subMode"] == "media"
    assert any(p["id"] == grab_preset["id"] and p["category"] == "grab" for p in store3.list_presets())


def test_hardware_guardrails_tiers() -> None:
    _, mode_hi, _, tile_hi, _, warn_hi = compute_guardrails(
        [{"name": "RTX 4070", "vendor": "NVIDIA", "vram_gb": 12.0, "discrete": True}], 16
    )
    assert mode_hi == "directml_vulkan"
    assert tile_hi == 512
    assert warn_hi is False

    _, mode_lo, _, tile_lo, _, warn_lo = compute_guardrails(
        [{"name": "GTX 1650", "vendor": "NVIDIA", "vram_gb": 4.0, "discrete": True}], 8
    )
    assert mode_lo == "directml_vulkan"
    assert tile_lo == 200
    assert warn_lo is True

    _, mode_cpu, _, tile_cpu, _, warn_cpu = compute_guardrails([], 4)
    assert mode_cpu == "cpu"
    assert tile_cpu == 128
    assert warn_cpu is True


def test_sha256_sums_parser() -> None:
    sample = (
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  yt-dlp\n"
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *yt-dlp.exe\n"
    )
    assert _parse_sha256_sums(sample, "yt-dlp.exe") == "b" * 64
    assert _parse_sha256_sums(sample, "missing.exe") is None


def test_queue_lifecycle_and_clear() -> None:
    qm = QueueManager(max_workers=1)
    qm.pause_queue()

    job = qm.enqueue(
        kind="forge_image",
        title="Queued Task",
        runner=lambda ctx: ["C:/out/a.webp"],
    )
    assert job["status"] == "queued"

    qm.resume_queue()
    deadline = time.time() + 3.0
    while time.time() < deadline:
        state = qm.list_jobs()
        if state["jobs"][0]["status"] == "completed":
            break
        time.sleep(0.05)

    state = qm.list_jobs()
    assert state["jobs"][0]["status"] == "completed"
    assert state["jobs"][0]["output_paths"] == ["C:/out/a.webp"]
    assert qm.remove_job(job["id"]) is True
    assert qm.list_jobs()["jobs"] == []
    assert qm.clear_finished() == 0

    qm.set_max_workers(4)
    assert qm._max_workers == 4
    qm.set_max_workers(99)
    assert qm._max_workers == 6
