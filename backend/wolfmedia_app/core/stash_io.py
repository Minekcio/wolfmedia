"""Hardened .wmqueue.json stash importer/exporter with strict size, structure, URL, and SHA-256 checks."""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

STASH_FORMAT = "wolfmedia-stash"
STASH_VERSION = 1
MAX_STASH_BYTES = 2 * 1024 * 1024  # 2 MB hard cap before reading into RAM
MAX_STASH_ITEMS = 500
MAX_URL_LENGTH = 2048
MAX_TITLE_LENGTH = 300
MAX_JSON_DEPTH = 6

_BINARY_MAGIC_PREFIXES = (
    b"PK\x03\x04",
    b"PK\x05\x06",
    b"PK\x07\x08",
    b"\x1f\x8b",
    b"Rar!",
    b"7z\xbc\xaf",
    b"MZ",
    b"\x89PNG",
    b"\xff\xd8\xff",
    b"%PDF",
    b"GIF8",
)


def validate_http_url(raw: Any) -> tuple[str | None, str]:
    """Strictly validate an external http(s) URL and block schemes, UNC paths, and yt-dlp flag injection."""
    if not isinstance(raw, str):
        return (None, "not_string")
    url = raw.strip()
    if not url:
        return (None, "empty")
    if len(url) > MAX_URL_LENGTH:
        return (None, "too_long")
    if url.startswith("-"):
        return (None, "flag_injection")
    if url.startswith("\\\\") or url.startswith("//"):
        return (None, "unc_or_relative")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        return (None, "control_chars")
    if any(ch.isspace() for ch in url):
        return (None, "whitespace_in_url")

    try:
        parts = urlsplit(url)
    except ValueError:
        return (None, "malformed")

    scheme = (parts.scheme or "").lower()
    if scheme not in ("http", "https"):
        return (None, f"disallowed_scheme:{scheme or 'none'}")

    host = (parts.hostname or "").lower()
    if not host or host.startswith("-") or any(ch.isspace() for ch in host):
        return (None, "invalid_host")
    if host in ("localhost", "0.0.0.0", "::1") or host.startswith("127.") or host.endswith(".localhost"):
        return (None, "loopback_disallowed")

    return (url, "")


def _check_json_depth(text: str, max_depth: int = MAX_JSON_DEPTH) -> None:
    """Reject deeply nested JSON structures before parsing to prevent stack/CPU exhaustion."""
    depth = 0
    in_string = False
    escaped = False
    for ch in text:
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch in "{[":
            depth += 1
            if depth > max_depth:
                raise ValueError(f"JSON nesting exceeds safe limit ({max_depth})")
        elif ch in "}]":
            depth = max(0, depth - 1)


def canonical_item_dict(url: str, title: str = "", added_at: str = "") -> dict[str, str]:
    """Produce a normalized flat item dict used identically by JS and Python for SHA-256 hashing."""
    return {
        "addedAt": str(added_at or ""),
        "title": str(title or ""),
        "url": str(url or ""),
    }


def compute_items_sha256(items: list[dict[str, str]]) -> str:
    """Compute canonical SHA-256 hex digest matching JavaScript JSON.stringify on sorted flat keys."""
    canonical = [
        canonical_item_dict(
            url=str(it.get("url") or ""),
            title=str(it.get("title") or ""),
            added_at=str(it.get("addedAt") or ""),
        )
        for it in items
    ]
    payload = json.dumps(canonical, separators=(",", ":"), sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def build_stash_document(items: list[dict[str, str]]) -> dict[str, Any]:
    """Build a versioned .wmqueue.json payload with canonical SHA-256 checksum."""
    normalized: list[dict[str, str]] = []
    for it in items[:MAX_STASH_ITEMS]:
        url, err = validate_http_url(it.get("url"))
        if not url or err:
            continue
        title = str(it.get("title") or "").strip()[:MAX_TITLE_LENGTH]
        added_at = str(it.get("addedAt") or "").strip()[:64]
        normalized.append(canonical_item_dict(url=url, title=title, added_at=added_at))
    return {
        "format": STASH_FORMAT,
        "version": STASH_VERSION,
        "exportedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sha256": compute_items_sha256(normalized),
        "items": normalized,
    }


def parse_stash_bytes(raw: bytes) -> dict[str, Any]:
    """Validate and parse raw .wmqueue.json bytes with strict security guardrails."""
    if len(raw) == 0:
        raise ValueError("Stash file is empty.")
    if len(raw) > MAX_STASH_BYTES:
        raise ValueError(f"Stash file exceeds maximum safe size ({MAX_STASH_BYTES // (1024 * 1024)} MB).")

    for magic in _BINARY_MAGIC_PREFIXES:
        if raw.startswith(magic):
            raise ValueError("Binary or compressed archive detected - expected UTF-8 JSON stash file.")

    if b"\x00" in raw:
        raise ValueError("Binary NUL bytes detected in stash file.")

    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("Stash file is not valid UTF-8 text.") from exc

    # Strip optional UTF-8 BOM
    if text.startswith("\ufeff"):
        text = text[1:]

    _check_json_depth(text, MAX_JSON_DEPTH)

    try:
        doc = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON syntax: {exc.msg}") from exc

    if not isinstance(doc, dict):
        raise ValueError("Stash root must be a JSON object.")

    fmt = doc.get("format")
    if fmt != STASH_FORMAT:
        raise ValueError(f"Unsupported stash format: {fmt!r} (expected {STASH_FORMAT!r}).")

    version = doc.get("version")
    if version != STASH_VERSION:
        raise ValueError(f"Unsupported stash version: {version!r} (expected {STASH_VERSION}).")

    raw_items = doc.get("items")
    if not isinstance(raw_items, list):
        raise ValueError("Stash 'items' field must be an array.")

    total_raw = len(raw_items)
    truncated = total_raw > MAX_STASH_ITEMS
    bounded = raw_items[:MAX_STASH_ITEMS]

    valid_items: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    skipped_count = max(0, total_raw - MAX_STASH_ITEMS)
    skipped_reasons: list[str] = []
    raw_canonical_ok = not truncated
    raw_canonical_list: list[dict[str, str]] = []

    for idx, entry in enumerate(bounded):
        if not isinstance(entry, dict):
            skipped_count += 1
            raw_canonical_ok = False
            if len(skipped_reasons) < 10:
                skipped_reasons.append(f"#{idx + 1}: invalid entry")
            continue

        raw_url = entry.get("url")
        raw_title = entry.get("title", "")
        raw_added = entry.get("addedAt", "")

        if (
            isinstance(raw_url, str)
            and isinstance(raw_title, str)
            and isinstance(raw_added, str)
        ):
            raw_canonical_list.append(
                canonical_item_dict(url=raw_url, title=raw_title, added_at=raw_added)
            )
        else:
            raw_canonical_ok = False

        clean_url, err = validate_http_url(raw_url)
        if not clean_url:
            skipped_count += 1
            if len(skipped_reasons) < 10:
                skipped_reasons.append(f"#{idx + 1}: {err}")
            continue

        if clean_url in seen_urls:
            skipped_count += 1
            if len(skipped_reasons) < 10:
                skipped_reasons.append(f"#{idx + 1}: duplicate")
            continue
        seen_urls.add(clean_url)

        clean_title = (
            raw_title.strip()[:MAX_TITLE_LENGTH] if isinstance(raw_title, str) else ""
        )
        clean_added = (
            raw_added.strip()[:64] if isinstance(raw_added, str) else ""
        )
        valid_items.append(
            {
                "url": clean_url,
                "title": clean_title,
                "addedAt": clean_added,
            }
        )

    expected_sha = doc.get("sha256")
    integrity = "modified"
    if (
        raw_canonical_ok
        and skipped_count == 0
        and isinstance(expected_sha, str)
        and len(expected_sha) == 64
    ):
        computed = compute_items_sha256(raw_canonical_list)
        if hmac.compare_digest(computed, expected_sha.strip().lower()):
            integrity = "verified"

    exported_at = str(doc.get("exportedAt") or "").strip()[:64]
    return {
        "format": STASH_FORMAT,
        "version": STASH_VERSION,
        "exportedAt": exported_at,
        "integrity": integrity,
        "items": valid_items,
        "totalCount": total_raw,
        "importedCount": len(valid_items),
        "skippedCount": skipped_count,
        "truncated": truncated,
        "skippedReasons": skipped_reasons,
    }


def parse_stash_file(file_path: Path) -> dict[str, Any]:
    """Validate file size BEFORE reading from disk, then parse with parse_stash_bytes."""
    path = Path(file_path)
    if not path.is_file():
        raise FileNotFoundError("Stash file not found.")
    size = path.stat().st_size
    if size <= 0:
        raise ValueError("Stash file is empty.")
    if size > MAX_STASH_BYTES:
        raise ValueError(f"Stash file exceeds maximum safe size ({MAX_STASH_BYTES // (1024 * 1024)} MB).")
    with path.open("rb") as handle:
        raw = handle.read(MAX_STASH_BYTES + 1)
    return parse_stash_bytes(raw)
