"""Windows-resilient filesystem utilities: cross-drive safe move, atomic writes, zip-slip guard, UTF-8 names."""

from __future__ import annotations

import ctypes
import errno
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import unicodedata
import zipfile
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit, urlunsplit

_FORBIDDEN_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f-\x9f]')
_INVISIBLE_CHARS = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd]")
_RESERVED_NAMES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def encode_iri(url: str) -> str:
    """Percent-encode non-ASCII path/query and punycode IDN hosts for urllib/http.client."""
    raw = (url or "").strip()
    if not raw or raw.isascii():
        return raw
    parts = urlsplit(raw)
    host = parts.hostname or ""
    if host and not host.isascii():
        try:
            ascii_host = host.encode("idna").decode("ascii")
        except UnicodeError:
            ascii_host = host
    else:
        ascii_host = host
    userinfo = ""
    if parts.username:
        userinfo = quote(parts.username, safe="")
        if parts.password:
            userinfo += f":{quote(parts.password, safe='')}"
        userinfo += "@"
    port = f":{parts.port}" if parts.port else ""
    netloc = f"{userinfo}{ascii_host}{port}" if ascii_host else parts.netloc
    path = quote(parts.path, safe="/:@!$&'()*+,;=%~-._")
    query = quote(parts.query, safe="=&/:@!$'()*+,;?%~-._")
    fragment = quote(parts.fragment, safe="/:@!$&'()*+,;=%~-._")
    return urlunsplit((parts.scheme, netloc, path, query, fragment))


def sanitize_filename(name: str, fallback: str = "media_file", max_length: int = 160) -> str:
    """Sanitize a filename for Windows while preserving Polish, CJK, Cyrillic, Arabic, and Emoji."""
    normalized = unicodedata.normalize("NFC", str(name or ""))
    cleaned = _INVISIBLE_CHARS.sub("", normalized)
    cleaned = _FORBIDDEN_CHARS.sub("_", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned:
        cleaned = fallback

    # Only treat trailing .ext as an extension if it looks like a real ASCII file extension
    # (prevents titles like "Dr. テスト..." or "Ep. 1 Привет..." from bypassing max_length)
    stem, dot, ext = cleaned.rpartition(".")
    if not dot or not stem or not (1 <= len(ext) <= 8 and ext.isascii() and ext.isalnum()):
        stem, dot, ext = cleaned, "", ""

    stem = stem.strip(" .")
    if not stem:
        stem = fallback

    if stem.upper() in _RESERVED_NAMES:
        stem = f"_{stem}"

    if len(stem) > max_length:
        stem = stem[:max_length].rstrip(" .")

    result = f"{stem}.{ext}" if dot and ext else stem
    return result or fallback


def unique_path(target: Path, overwrite: bool = False) -> Path:
    """Return target if overwrite is enabled or non-existent; otherwise append ' (n)'."""
    if overwrite or not target.exists():
        return target
    stem = target.stem
    suffix = target.suffix
    parent = target.parent
    counter = 1
    while True:
        candidate = parent / f"{stem} ({counter}){suffix}"
        if not candidate.exists():
            return candidate
        counter += 1


def safe_move(src: Path, dst: Path, overwrite: bool = True) -> Path:
    """Move a file safely even across different drives/volumes (prevents WinError 17 / EXDEV).

    Stages onto the destination directory before atomic replace so partial writes never corrupt dst.
    """
    src_path = Path(src)
    dst_path = Path(dst)
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    final_dst = unique_path(dst_path, overwrite=overwrite)

    try:
        os.replace(src_path, final_dst)
        return final_dst
    except PermissionError:
        if overwrite and final_dst.exists():
            # Target file is locked (e.g. held open by media preview) - save alongside instead of losing work
            final_dst = unique_path(dst_path, overwrite=False)
            try:
                os.replace(src_path, final_dst)
                return final_dst
            except OSError as exc2:
                winerror2 = getattr(exc2, "winerror", None)
                if exc2.errno not in (errno.EXDEV, 17, 18) and winerror2 != 17:
                    raise
        else:
            raise
    except OSError as exc:
        # Handle EXDEV (errno 18 on POSIX, WinError 17 on Windows) or cross-volume rename errors
        winerror = getattr(exc, "winerror", None)
        if exc.errno not in (errno.EXDEV, 17, 18) and winerror != 17:
            raise

    fd, tmp_name = tempfile.mkstemp(
        prefix=".wm_stage_",
        suffix=final_dst.suffix or ".tmp",
        dir=str(final_dst.parent),
    )
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        shutil.copy2(src_path, tmp_path)
        try:
            os.replace(tmp_path, final_dst)
        except PermissionError:
            if overwrite and final_dst.exists():
                final_dst = unique_path(dst_path, overwrite=False)
                os.replace(tmp_path, final_dst)
            else:
                raise
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise

    try:
        src_path.unlink(missing_ok=True)
    except OSError:
        pass
    return final_dst


def atomic_write_bytes(path: Path, data: bytes) -> None:
    """Atomically write bytes to path using a temp file in the same directory."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".wm_tmp_", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def atomic_write_json(path: Path, payload: Any) -> None:
    """Atomically serialize JSON as UTF-8."""
    raw = json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8")
    atomic_write_bytes(path, raw)


def read_json_safe(path: Path, default: Any) -> Any:
    """Read UTF-8 JSON file or return default on missing/corrupt file."""
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Compute lowercase SHA-256 hex digest of a file."""
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        while True:
            chunk = handle.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def safe_extract_zip(
    zip_path: Path,
    dest_dir: Path,
    *,
    max_files: int = 2500,
    max_total_bytes: int = 1024 * 1024 * 1024,
) -> list[Path]:
    """Extract ZIP archive with strict zip-slip and zip-bomb protection."""
    dest_root = dest_dir.resolve()
    dest_root.mkdir(parents=True, exist_ok=True)
    extracted: list[Path] = []
    total_written = 0

    with zipfile.ZipFile(zip_path, "r") as zf:
        members = zf.infolist()
        if len(members) > max_files:
            raise ValueError(f"Archive contains too many entries ({len(members)} > {max_files})")

        for info in members:
            member_name = info.filename.replace("\\", "/")
            if not member_name or member_name.startswith("/") or ":" in member_name.split("/")[0]:
                raise ValueError(f"Unsafe archive member path: {info.filename}")

            target = (dest_root / member_name).resolve()
            try:
                target.relative_to(dest_root)
            except ValueError as exc:
                raise ValueError(f"Zip-slip path traversal detected: {info.filename}") from exc

            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue

            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info, "r") as src, target.open("wb") as dst:
                while True:
                    chunk = src.read(256 * 1024)
                    if not chunk:
                        break
                    total_written += len(chunk)
                    if total_written > max_total_bytes:
                        raise ValueError("Archive exceeds maximum safe extracted size")
                    dst.write(chunk)
            extracted.append(target)

    return extracted


def open_in_explorer(target: Path) -> bool:
    """Open a file (selected) or folder in Windows Explorer safely (handles CJK/Cyrillic/commas)."""
    p = Path(target)
    if not p.exists():
        p = p.parent
    if not p.exists():
        return False

    resolved = str(p.resolve())
    try:
        if os.name == "nt":
            if p.is_file():
                try:
                    shell32 = ctypes.windll.shell32
                    ole32 = ctypes.windll.ole32
                    ole32.CoInitialize(None)
                    shell32.ILCreateFromPathW.argtypes = [ctypes.c_wchar_p]
                    shell32.ILCreateFromPathW.restype = ctypes.c_void_p
                    shell32.ILFree.argtypes = [ctypes.c_void_p]
                    shell32.SHOpenFolderAndSelectItems.argtypes = [
                        ctypes.c_void_p,
                        ctypes.c_uint,
                        ctypes.c_void_p,
                        ctypes.c_ulong,
                    ]
                    shell32.SHOpenFolderAndSelectItems.restype = ctypes.c_long
                    pidl = shell32.ILCreateFromPathW(resolved)
                    if pidl:
                        try:
                            hr = shell32.SHOpenFolderAndSelectItems(pidl, 0, None, 0)
                            if hr == 0:
                                return True
                        finally:
                            shell32.ILFree(pidl)
                except Exception:
                    pass
                subprocess.Popen(["explorer", "/select,", resolved])
            else:
                os.startfile(resolved)  # type: ignore[attr-defined]
            return True
    except OSError:
        return False
    return False
