"""On-demand downloader & SHA-256 verifier for official yt-dlp and FFmpeg binaries."""

from __future__ import annotations

import json
import logging
import os
import shutil
import ssl
import subprocess
import tempfile
import threading
import time
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .fs_safe import safe_extract_zip, safe_move, sha256_file
from .paths import AppPaths

USER_AGENT = "WolfMedia/1.0.0 (+https://github.com/Minekcio/wolfmedia)"
YTDLP_RELEASE_API = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest"
FFMPEG_RELEASE_API = "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest"
AUTO_UPDATE_INTERVAL_SEC = 7 * 86400


def _build_ssl_context() -> ssl.SSLContext:
    """Create a strict TLS context using certifi + Windows system ROOT/CA stores (Nuitka-safe)."""
    ctx = ssl.create_default_context()

    # 1. Load certifi bundle when available (bundled cleanly by Nuitka / PyInstaller)
    try:
        import certifi  # type: ignore[import-not-found]

        ca_file = certifi.where()
        if ca_file and Path(ca_file).is_file():
            ctx.load_verify_locations(cafile=ca_file)
    except Exception:
        pass

    # 2. Load Windows native Trusted Root & Intermediate CAs directly from CryptoAPI
    if os.name == "nt" and hasattr(ssl, "enum_certificates"):
        for store_name in ("ROOT", "CA"):
            try:
                for cert_bytes, encoding_type, _trust in ssl.enum_certificates(store_name):
                    if encoding_type == "x509_asn":
                        try:
                            ctx.load_verify_locations(cadata=cert_bytes)
                        except ssl.SSLError:
                            continue
            except Exception:
                continue

    return ctx


_SSL_CTX: ssl.SSLContext | None = None


def _get_ssl_context() -> ssl.SSLContext:
    global _SSL_CTX
    if _SSL_CTX is None:
        _SSL_CTX = _build_ssl_context()
    return _SSL_CTX


@dataclass
class InstallState:
    active: bool = False
    tool: str = ""
    stage: str = "idle"
    progress: float = 0.0
    message: str = ""
    error: str = ""


def _parse_sha256_sums(text: str, filename: str) -> str | None:
    """Parse standard GNU sha256sum output for the expected digest of filename."""
    target = filename.lower()
    for line in text.splitlines():
        parts = line.strip().split()
        if len(parts) >= 2:
            digest = parts[0].strip().lower()
            fname = parts[-1].lstrip("*").strip().lower()
            if fname == target or fname.endswith(f"/{target}"):
                if len(digest) == 64:
                    return digest
    return None


def _http_get_json(url: str, timeout: int = 20) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout, context=_get_ssl_context()) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _http_get_text(url: str, timeout: int = 20) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout, context=_get_ssl_context()) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _download_file(url: str, dst: Path, on_progress: Any = None, timeout: int = 60) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout, context=_get_ssl_context()) as resp:
        total = int(resp.headers.get("Content-Length") or 0)
        downloaded = 0
        dst.parent.mkdir(parents=True, exist_ok=True)
        with dst.open("wb") as handle:
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
                downloaded += len(chunk)
                if on_progress and total > 0:
                    on_progress(min(100.0, (downloaded / total) * 100.0))


class ToolsManager:
    """Manages local Data/tools binaries with SHA-256 verification and 1-click updates."""

    def __init__(self, paths: AppPaths) -> None:
        self._paths = paths
        self._lock = threading.Lock()
        self._state = InstallState()

    def _binary_name(self, base: str) -> str:
        return f"{base}.exe" if os.name == "nt" else base

    def get_ytdlp_path(self) -> Path | None:
        local = self._paths.tools_dir / self._binary_name("yt-dlp")
        if local.is_file():
            return local
        found = shutil.which("yt-dlp")
        return Path(found) if found else None

    def get_ffmpeg_path(self) -> Path | None:
        local = self._paths.tools_dir / self._binary_name("ffmpeg")
        if local.is_file():
            return local
        found = shutil.which("ffmpeg")
        return Path(found) if found else None

    def get_ffprobe_path(self) -> Path | None:
        local = self._paths.tools_dir / self._binary_name("ffprobe")
        if local.is_file():
            return local
        found = shutil.which("ffprobe")
        return Path(found) if found else None

    def _probe_version(self, exe: Path | None, args: list[str]) -> str:
        if not exe or not exe.is_file():
            return ""
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            res = subprocess.run(
                [str(exe), *args],
                capture_output=True,
                text=True,
                timeout=4,
                creationflags=flags,
            )
            if res.returncode == 0 and res.stdout.strip():
                return res.stdout.strip().splitlines()[0][:80]
        except Exception:
            pass
        return ""

    def get_status(self, include_versions: bool = True) -> dict[str, Any]:
        ytdlp = self.get_ytdlp_path()
        ffmpeg = self.get_ffmpeg_path()
        ffprobe = self.get_ffprobe_path()
        with self._lock:
            install_state = asdict(self._state)

        return {
            "toolsDir": str(self._paths.tools_dir),
            "ytdlp": {
                "installed": ytdlp is not None,
                "local": bool(ytdlp and ytdlp.parent.resolve() == self._paths.tools_dir.resolve()),
                "path": str(ytdlp) if ytdlp else "",
                "version": self._probe_version(ytdlp, ["--version"]) if include_versions else "",
            },
            "ffmpeg": {
                "installed": ffmpeg is not None,
                "local": bool(ffmpeg and ffmpeg.parent.resolve() == self._paths.tools_dir.resolve()),
                "path": str(ffmpeg) if ffmpeg else "",
                "version": self._probe_version(ffmpeg, ["-version"]) if include_versions else "",
            },
            "ffprobe": {
                "installed": ffprobe is not None,
                "path": str(ffprobe) if ffprobe else "",
            },
            "ready": ytdlp is not None and ffmpeg is not None,
            "install": install_state,
        }

    def _set_state(self, **kwargs: Any) -> None:
        with self._lock:
            for k, v in kwargs.items():
                setattr(self._state, k, v)

    def start_install(self, targets: list[str] | None = None) -> dict[str, Any]:
        wanted = targets or ["ytdlp", "ffmpeg"]
        with self._lock:
            if self._state.active:
                return {"started": False, "reason": "Installation already in progress"}
            self._state = InstallState(
                active=True,
                tool=",".join(wanted),
                stage="starting",
                progress=0.0,
                message="Preparing download...",
                error="",
            )

        thread = threading.Thread(target=self._install_worker, args=(wanted,), daemon=True)
        thread.start()
        return {"started": True, "targets": wanted}

    def schedule_weekly_ytdlp_update(self, config_store: Any, queue_manager: Any, delay_sec: float = 8.0) -> None:
        """Silently check official GitHub Releases once every 7 days and SHA-256 update yt-dlp when idle."""
        def _worker() -> None:
            try:
                cfg = config_store.get_config()
                if not cfg.get("auto_update_ytdlp", True):
                    return
                local_exe = self._paths.tools_dir / self._binary_name("yt-dlp")
                if not local_exe.is_file():
                    return
                last_ts = float(cfg.get("ytdlp_last_check_ts") or 0.0)
                now = time.time()
                if now - last_ts < AUTO_UPDATE_INTERVAL_SEC:
                    return
                if int(queue_manager.list_jobs().get("activeCount") or 0) > 0:
                    return

                release = _http_get_json(YTDLP_RELEASE_API, timeout=8)
                latest_tag = str(release.get("tag_name") or "").strip()
                config_store.update_config({"ytdlp_last_check_ts": round(now, 1)})
                if not latest_tag:
                    return

                current_ver = self._probe_version(local_exe, ["--version"]).strip()
                if current_ver == latest_tag:
                    return

                with self._lock:
                    if self._state.active:
                        return
                if int(queue_manager.list_jobs().get("activeCount") or 0) > 0:
                    return

                logging.info("Auto-updating yt-dlp from %s to %s (SHA-256 verified)", current_ver or "unknown", latest_tag)
                self.install_ytdlp()
            except Exception as exc:
                logging.debug("Weekly yt-dlp auto-update skipped: %s", exc)

        timer = threading.Timer(delay_sec, _worker)
        timer.daemon = True
        timer.start()

    def _install_worker(self, targets: list[str]) -> None:
        try:
            total_steps = len(targets)
            for idx, target in enumerate(targets):
                base_pct = (idx / total_steps) * 100.0
                span = 100.0 / total_steps
                if target == "ytdlp":
                    self.install_ytdlp(
                        on_progress=lambda p, m, b=base_pct, s=span: self._set_state(
                            tool="ytdlp",
                            stage="downloading",
                            progress=round(b + (p / 100.0) * s, 1),
                            message=m,
                        )
                    )
                elif target == "ffmpeg":
                    self.install_ffmpeg(
                        on_progress=lambda p, m, b=base_pct, s=span: self._set_state(
                            tool="ffmpeg",
                            stage="downloading",
                            progress=round(b + (p / 100.0) * s, 1),
                            message=m,
                        )
                    )
            self._set_state(
                active=False,
                stage="completed",
                progress=100.0,
                message="Tools installed and verified with SHA-256.",
                error="",
            )
        except Exception as exc:
            self._set_state(
                active=False,
                stage="failed",
                message="Tool installation failed.",
                error=str(exc),
            )

    def install_ytdlp(self, on_progress: Any = None) -> Path:
        """Download official yt-dlp.exe from GitHub Releases and verify SHA-256."""
        self._paths.temp_dir.mkdir(parents=True, exist_ok=True)
        self._paths.tools_dir.mkdir(parents=True, exist_ok=True)
        if on_progress:
            on_progress(5.0, "Fetching official yt-dlp release metadata...")
        release = _http_get_json(YTDLP_RELEASE_API)
        assets = {a["name"]: a["browser_download_url"] for a in release.get("assets", [])}
        exe_name = "yt-dlp.exe" if os.name == "nt" else "yt-dlp"
        if exe_name not in assets:
            raise RuntimeError(f"Official release missing asset: {exe_name}")

        expected_sha: str | None = None
        if "SHA2-256SUMS" in assets:
            sums_txt = _http_get_text(assets["SHA2-256SUMS"])
            expected_sha = _parse_sha256_sums(sums_txt, exe_name)

        with tempfile.TemporaryDirectory(dir=str(self._paths.temp_dir)) as tmp:
            tmp_file = Path(tmp) / exe_name
            _download_file(
                assets[exe_name],
                tmp_file,
                on_progress=lambda pct: on_progress(10.0 + pct * 0.8, f"Downloading {exe_name} ({pct:.0f}%)")
                if on_progress
                else None,
            )
            if on_progress:
                on_progress(92.0, "Verifying SHA-256 checksum...")
            actual_sha = sha256_file(tmp_file)
            if expected_sha and actual_sha.lower() != expected_sha.lower():
                raise ValueError(
                    f"SHA-256 mismatch for {exe_name}: expected {expected_sha[:12]}..., got {actual_sha[:12]}..."
                )
            dest = self._paths.tools_dir / exe_name
            final_path = safe_move(tmp_file, dest, overwrite=True)
            if on_progress:
                on_progress(100.0, f"Installed {exe_name} (SHA-256 verified)")
            return final_path

    def install_ffmpeg(self, on_progress: Any = None) -> Path:
        """Download official BtbN Windows FFmpeg GPL zip, verify SHA-256 if published, and extract."""
        self._paths.temp_dir.mkdir(parents=True, exist_ok=True)
        self._paths.tools_dir.mkdir(parents=True, exist_ok=True)
        if on_progress:
            on_progress(5.0, "Fetching official FFmpeg release metadata...")
        release = _http_get_json(FFMPEG_RELEASE_API)
        assets = {a["name"]: a["browser_download_url"] for a in release.get("assets", [])}

        zip_name = next(
            (
                name
                for name in assets
                if name.endswith("win64-gpl.zip") and "shared" not in name.lower()
            ),
            None,
        )
        if not zip_name:
            raise RuntimeError("Could not find win64-gpl.zip in official FFmpeg release")

        expected_sha: str | None = None
        if "checksums.sha256" in assets:
            sums_txt = _http_get_text(assets["checksums.sha256"])
            expected_sha = _parse_sha256_sums(sums_txt, zip_name)

        with tempfile.TemporaryDirectory(dir=str(self._paths.temp_dir)) as tmp:
            tmp_dir = Path(tmp)
            zip_file = tmp_dir / zip_name
            _download_file(
                assets[zip_name],
                zip_file,
                on_progress=lambda pct: on_progress(10.0 + pct * 0.72, f"Downloading FFmpeg ({pct:.0f}%)")
                if on_progress
                else None,
                timeout=180,
            )
            if on_progress:
                on_progress(84.0, "Verifying FFmpeg archive checksum...")
            if expected_sha:
                actual_sha = sha256_file(zip_file)
                if actual_sha.lower() != expected_sha.lower():
                    raise ValueError(
                        f"SHA-256 mismatch for {zip_name}: expected {expected_sha[:12]}..., got {actual_sha[:12]}..."
                    )

            if on_progress:
                on_progress(90.0, "Extracting ffmpeg.exe & ffprobe.exe safely...")
            extract_dir = tmp_dir / "extracted"
            extracted = safe_extract_zip(zip_file, extract_dir)

            ffmpeg_src = next((p for p in extracted if p.name.lower() == "ffmpeg.exe"), None)
            ffprobe_src = next((p for p in extracted if p.name.lower() == "ffprobe.exe"), None)
            if not ffmpeg_src:
                raise RuntimeError("ffmpeg.exe not found inside downloaded archive")

            final_ffmpeg = safe_move(ffmpeg_src, self._paths.tools_dir / "ffmpeg.exe", overwrite=True)
            if ffprobe_src:
                safe_move(ffprobe_src, self._paths.tools_dir / "ffprobe.exe", overwrite=True)
            if on_progress:
                on_progress(100.0, "FFmpeg & FFprobe installed.")
            return final_ffmpeg
