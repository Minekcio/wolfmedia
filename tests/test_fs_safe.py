"""Tests for Windows-resilient filesystem utilities (cross-drive EXDEV, Polish UTF-8, zip-slip)."""

from __future__ import annotations

import errno
import os
import zipfile
from pathlib import Path

import pytest

from wolfmedia_app.core.fs_safe import (
    atomic_write_json,
    encode_iri,
    read_json_safe,
    safe_extract_zip,
    safe_move,
    sanitize_filename,
    sha256_file,
    unique_path,
)


def test_sanitize_filename_preserves_polish_and_blocks_reserved() -> None:
    assert sanitize_filename("Żółć Gęślą Jaźń 2026.mp4") == "Żółć Gęślą Jaźń 2026.mp4"
    assert sanitize_filename('bad:name<with>chars?.png') == "bad_name_with_chars_.png"
    assert sanitize_filename("CON.mp4").startswith("_CON")
    assert sanitize_filename("   ...") == "media_file"


def test_safe_move_handles_cross_drive_exdev(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    src_dir = tmp_path / "Dysk C"
    dst_dir = tmp_path / "Dysk D" / "Testy Mediów" / "Żółć"
    src_dir.mkdir(parents=True)
    src = src_dir / "klip_ąęćłńóśźż.bin"
    payload = b"wolfmedia-cross-drive-payload" * 100
    src.write_bytes(payload)

    real_replace = os.replace
    calls = {"count": 0}

    def fake_replace(a: str | os.PathLike[str], b: str | os.PathLike[str]) -> None:
        calls["count"] += 1
        if calls["count"] == 1:
            err = OSError(errno.EXDEV, "Invalid cross-device link")
            err.winerror = 17  # type: ignore[attr-defined]
            raise err
        real_replace(a, b)

    monkeypatch.setattr(os, "replace", fake_replace)

    final_dst = safe_move(src, dst_dir / src.name, overwrite=True)
    assert final_dst.is_file()
    assert final_dst.read_bytes() == payload
    assert not src.exists()
    assert calls["count"] == 2


def test_unique_path_numbers_duplicates(tmp_path: Path) -> None:
    first = tmp_path / "foto.webp"
    first.write_bytes(b"1")
    second = unique_path(first, overwrite=False)
    assert second.name == "foto (1).webp"
    second.write_bytes(b"2")
    third = unique_path(first, overwrite=False)
    assert third.name == "foto (2).webp"


def test_atomic_json_utf8_roundtrip(tmp_path: Path) -> None:
    target = tmp_path / "Żółć" / "config.json"
    data = {"title": "Świeży Kłos Pszenicy", "items": [1, 2, 3]}
    atomic_write_json(target, data)
    assert read_json_safe(target, {}) == data


def test_safe_extract_zip_blocks_zip_slip(tmp_path: Path) -> None:
    evil_zip = tmp_path / "evil.zip"
    with zipfile.ZipFile(evil_zip, "w") as zf:
        zf.writestr("../../escaped.txt", "boom")

    with pytest.raises(ValueError, match="Zip-slip"):
        safe_extract_zip(evil_zip, tmp_path / "out")


def test_safe_extract_zip_and_sha256(tmp_path: Path) -> None:
    good_zip = tmp_path / "good.zip"
    with zipfile.ZipFile(good_zip, "w") as zf:
        zf.writestr("bin/ffmpeg.exe", b"dummy-ffmpeg-binary")

    extracted = safe_extract_zip(good_zip, tmp_path / "extracted")
    assert len(extracted) == 1
    assert extracted[0].name == "ffmpeg.exe"
    digest = sha256_file(extracted[0])
    assert len(digest) == 64


def test_unicode_cjk_cyrillic_arabic_emoji_bidi_and_dot_titles(tmp_path: Path) -> None:
    # Chinese, Japanese, Korean, Cyrillic, Arabic, Emoji, replacement/box chars, BiDi spoofing
    cjk = sanitize_filename("中文测试视频 テスト 한국어 🎵🔥.mp4")
    assert cjk == "中文测试视频 テスト 한국어 🎵🔥.mp4"

    cyrillic = sanitize_filename("Привет, мир! Лучшая музыка 2026.mp3")
    assert cyrillic == "Привет, мир! Лучшая музыка 2026.mp3"

    arabic = sanitize_filename("فيديو عربي تجربة.webm")
    assert arabic == "فيديو عربي تجربة.webm"

    # Strip BiDi override (\u202e), zero-width space (\u200b), and replacement char (\ufffd)
    spoof = sanitize_filename("video\u202e4pm\u200b\ufffd.mp4")
    assert "\u202e" not in spoof
    assert "\u200b" not in spoof
    assert "\ufffd" not in spoof
    assert spoof.endswith(".mp4")

    # Titles containing mid-sentence dots (e.g. "Dr. ...") must still obey max_length
    long_dotted = "Dr. " + ("中文Привет" * 40)
    capped = sanitize_filename(long_dotted, max_length=120)
    assert len(capped) <= 120
    assert capped.startswith("Dr. ")

    # Non-ASCII IRI encoding for urllib (Chinese/Cyrillic paths + IDN hosts)
    encoded_path = encode_iri("https://example.com/фото/中文图片.png?q=привет")
    assert encoded_path.isascii()
    assert encoded_path.startswith("https://example.com/")
    encoded_idn = encode_iri("https://пример.рф/тест.jpg")
    assert encoded_idn.isascii()
    assert "xn--" in encoded_idn

    # Real filesystem write + safe_move with CJK + Cyrillic + Emoji + comma in folder & filename
    from PIL import Image

    from wolfmedia_app.engines.image_engine import generate_ab_preview

    uni_dir = tmp_path / "中文目录_Папка_🔥"
    uni_dir.mkdir(parents=True)
    uni_img = uni_dir / "Привет, 中文, 日本語, 한국어 □🎵.png"
    Image.new("RGB", (64, 64), (210, 75, 90)).save(uni_img, format="PNG")
    assert uni_img.is_file()

    ab = generate_ab_preview(uni_img, {"format": "webp", "quality": 85}, tmp_path / "prev")
    assert Path(ab["afterPath"]).is_file()

    moved = safe_move(uni_img, tmp_path / "Выход_输出" / uni_img.name, overwrite=True)
    assert moved.is_file()
