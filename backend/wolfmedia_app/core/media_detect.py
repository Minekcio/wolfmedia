"""Fast extension + 32-byte magic-header classifier for local images, videos, and audio files."""

from __future__ import annotations

from pathlib import Path

IMAGE_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".jpe", ".jfif", ".webp", ".bmp",
    ".tiff", ".tif", ".gif", ".avif", ".heic", ".heif",
    ".ico", ".tga", ".ppm", ".pgm", ".pbm", ".psd", ".qoi",
}

VIDEO_EXTENSIONS = {
    ".mp4", ".mkv", ".mov", ".webm", ".avi", ".flv", ".wmv",
    ".m4v", ".ts", ".m2ts", ".mts", ".mpg", ".mpeg", ".3gp",
    ".ogv", ".vob", ".asf", ".f4v",
}

AUDIO_EXTENSIONS = {
    ".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".opus",
    ".wma", ".aiff", ".aif", ".alac", ".ac3", ".mka", ".weba",
}

_IMAGE_FTYP_BRANDS = {b"avif", b"avis", b"heic", b"heix", b"hevc", b"mif1", b"msf1"}
_AUDIO_FTYP_BRANDS = {b"M4A ", b"M4B ", b"M4P "}


def sniff_media_header(path: Path) -> tuple[str | None, str]:
    """Inspect the first 32 bytes of a file to recover media kind/ext when extension is unknown or mistyped."""
    try:
        with path.open("rb") as fh:
            hdr = fh.read(32)
    except OSError:
        return (None, "")
    if len(hdr) < 4:
        return (None, "")

    # Images
    if hdr.startswith(b"\x89PNG\r\n\x1a\n"):
        return ("image", "png")
    if hdr.startswith(b"\xff\xd8\xff"):
        return ("image", "jpg")
    if hdr.startswith((b"GIF87a", b"GIF89a")):
        return ("image", "gif")
    if len(hdr) >= 12 and hdr[:4] == b"RIFF" and hdr[8:12] == b"WEBP":
        return ("image", "webp")
    if hdr.startswith(b"BM"):
        return ("image", "bmp")
    if hdr.startswith((b"II*\x00", b"MM\x00*")):
        return ("image", "tiff")
    if hdr.startswith(b"8BPS"):
        return ("image", "psd")
    if hdr.startswith(b"qoif"):
        return ("image", "qoi")

    # ISO Base Media (MP4 / MOV / M4A / AVIF / HEIC)
    if len(hdr) >= 12 and hdr[4:8] == b"ftyp":
        brand = hdr[8:12]
        if brand in _IMAGE_FTYP_BRANDS:
            return ("image", "avif" if brand in (b"avif", b"avis") else "heic")
        if brand in _AUDIO_FTYP_BRANDS:
            return ("audio", "m4a")
        return ("video", "mp4")

    # Containers / Video
    if hdr.startswith(b"\x1a\x45\xdf\xa3"):
        return ("video", "mkv")
    if len(hdr) >= 12 and hdr[:4] == b"RIFF" and hdr[8:12] == b"AVI ":
        return ("video", "avi")
    if hdr.startswith(b"FLV\x01"):
        return ("video", "flv")

    # Audio
    if len(hdr) >= 12 and hdr[:4] == b"RIFF" and hdr[8:12] == b"WAVE":
        return ("audio", "wav")
    if hdr.startswith(b"fLaC"):
        return ("audio", "flac")
    if hdr.startswith(b"OggS"):
        return ("audio", "ogg")
    if hdr.startswith(b"ID3") or (hdr[0] == 0xFF and (hdr[1] & 0xE0) == 0xE0):
        return ("audio", "mp3")
    if len(hdr) >= 12 and hdr[:4] == b"FORM" and hdr[8:12] in (b"AIFF", b"AIFC"):
        return ("audio", "aiff")

    return (None, "")


def classify_local_file(path: Path) -> tuple[str | None, str]:
    """Return (kind, ext) for a local file via fast extension lookup with <1ms magic-byte fallback."""
    ext = path.suffix.lower()
    if ext in IMAGE_EXTENSIONS:
        return ("image", ext.lstrip("."))
    if ext in VIDEO_EXTENSIONS:
        return ("video", ext.lstrip("."))
    if ext in AUDIO_EXTENSIONS:
        return ("audio", ext.lstrip("."))
    return sniff_media_header(path)
