"""Enhance A/B module: opt-in AI model installer, preview runners, and batch processing."""

from __future__ import annotations

import ctypes
import hashlib
import os
import shutil
import subprocess
import tempfile
import threading
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from PIL import Image, ImageFilter, ImageOps

from ..core.fs_safe import safe_extract_zip, safe_move, sanitize_filename, sha256_file
from ..core.paths import AppPaths
from ..core.queue_manager import JobContext
from ..core.tools_manager import _download_file
from .ffmpeg_engine import probe_media_duration, probe_media_info
from .mdx_runner import MDX_SAMPLE_RATE, separate_mdx_wav

OPT_IN_MODELS: list[dict[str, Any]] = [
    {
        "id": "realesrgan-vulkan",
        "name": "Image / Texture Upscaler (Real-ESRGAN Vulkan)",
        "modelFile": "realesrgan-ncnn-vulkan.exe",
        "downloadUrl": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip",
        "archive": True,
        "sha256": "",
        "runtime": "ncnn Vulkan (NVIDIA, AMD & Intel GPUs - no CUDA required)",
        "category": "image_upscale",
        "sizeMb": 43,
        "minVramGb": 2.0,
        "cpuFriendly": False,
        "modes": [
            {"id": "realesrgan-x4plus", "label": "Photos / General (Best Detail)"},
            {"id": "realesrgan-x4plus-anime", "label": "2D / Anime / Clean Lineart"},
        ],
        "descriptionEn": "2x / 4x AI upscaling with automatic VRAM tiling so 4 GB GPUs never hit Out-Of-Memory.",
        "descriptionPl": "Powiększanie 2x / 4x AI z automatycznym kafelkowaniem VRAM - bezpieczne nawet na kartach 4 GB.",
    },
    {
        "id": "deepfilternet-denoise",
        "name": "Audio Denoise (DeepFilterNet)",
        "modelFile": "deep-filter.exe",
        "downloadUrl": "https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe",
        "archive": False,
        "sha256": "75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915",
        "runtime": "Standalone Native Binary (Real-time even on CPU)",
        "category": "audio_denoise",
        "sizeMb": 26,
        "minVramGb": 0.0,
        "cpuFriendly": True,
        "descriptionEn": "Removes microphone hum, fans, and background noise faster than real-time even on older CPUs.",
        "descriptionPl": "Usuwa szum mikrofonu, wentylatory i tło szybciej niż w czasie rzeczywistym nawet na słabszym CPU.",
    },
    {
        "id": "mdx-net-vocal",
        "name": "Vocal / Instrumental Splitter (MDX-Net)",
        "modelFile": "UVR-MDX-NET-Inst_HQ_3.onnx",
        "downloadUrl": "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
        "archive": False,
        "sha256": "317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc",
        "runtime": "ONNX Runtime (DirectML GPU / CPU fallback)",
        "category": "audio_split",
        "sizeMb": 64,
        "minVramGb": 2.0,
        "cpuFriendly": False,
        "descriptionEn": "High-quality vocal and instrumental separation using UVR MDX-Net.",
        "descriptionPl": "Wysokiej jakości rozdzielanie wokalu i podkładu (UVR MDX-Net).",
    },
]

_MODELS_BY_ID = {m["id"]: m for m in OPT_IN_MODELS}


@dataclass
class EnhanceInstallState:
    active: bool = False
    modelId: str = ""
    progress: float = 0.0
    message: str = ""
    error: str = ""


def _to_ascii_path(path: Path) -> str:
    """Return an 8.3 Windows short path when path contains non-ASCII chars (for C/ncnn tools)."""
    raw = str(path)
    if os.name != "nt" or raw.isascii():
        return raw
    try:
        buf = ctypes.create_unicode_buffer(32768)
        n = ctypes.windll.kernel32.GetShortPathNameW(raw, buf, len(buf))
        if n > 0 and buf.value:
            return buf.value
    except Exception:
        pass
    return raw


def _run_subprocess(cmd: list[str], *, cwd: Path | None = None, ctx: JobContext | None = None, timeout: int = 600) -> None:
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        cwd=str(cwd) if cwd else None,
        creationflags=flags,
    )
    if ctx:
        ctx.register_process(proc)
    try:
        _, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        raise RuntimeError("Enhance subprocess timed out") from None
    finally:
        if ctx:
            ctx.register_process(None)

    if ctx and ctx.is_cancelled:
        return
    if proc.returncode != 0:
        tail = " | ".join((stderr or "").strip().splitlines()[-3:])
        raise RuntimeError(f"Engine failed ({proc.returncode}): {tail[:260]}")


def _ffmpeg_decode_wav(
    ffmpeg_exe: Path,
    src: Path,
    dst_wav: Path,
    *,
    sample_rate: int,
    channels: int = 2,
    start_sec: float | None = None,
    duration_sec: float | None = None,
    ctx: JobContext | None = None,
) -> Path:
    cmd = [str(ffmpeg_exe), "-y"]
    if start_sec is not None and start_sec > 0:
        cmd.extend(["-ss", f"{start_sec:.2f}"])
    if duration_sec is not None and duration_sec > 0:
        cmd.extend(["-t", f"{duration_sec:.2f}"])
    cmd.extend([
        "-i", str(src),
        "-vn",
        "-acodec", "pcm_s16le",
        "-ar", str(sample_rate),
        "-ac", str(channels),
        str(dst_wav),
    ])
    _run_subprocess(cmd, ctx=ctx)
    return dst_wav


def _ffmpeg_encode_audio(
    ffmpeg_exe: Path,
    src_wav: Path,
    dst: Path,
    audio_format: str,
    *,
    ctx: JobContext | None = None,
) -> Path:
    fmt = (audio_format or "wav").lower().strip()
    if fmt == "wav":
        shutil.copy2(src_wav, dst)
        return dst
    cmd = [str(ffmpeg_exe), "-y", "-i", str(src_wav), "-vn"]
    if fmt == "mp3":
        cmd.extend(["-c:a", "libmp3lame", "-b:a", "320k"])
    elif fmt == "flac":
        cmd.extend(["-c:a", "flac"])
    else:
        cmd.extend(["-c:a", "pcm_s16le"])
    cmd.append(str(dst))
    _run_subprocess(cmd, ctx=ctx)
    return dst


def _pick_preview_start(ffprobe_exe: Path | None, src: Path) -> float:
    dur = probe_media_duration(ffprobe_exe, src)
    if dur > 25.0:
        return round(min(30.0, dur * 0.2), 1)
    return 0.0


def _prune_preview_cache(preview_dir: Path, keep: int = 24) -> None:
    try:
        existing = sorted(preview_dir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in existing[keep:]:
            stale.unlink(missing_ok=True)
    except OSError:
        pass


class EnhanceRegistry:
    """Manages opt-in Enhance AI models inside Data/models/ and executes previews and batch jobs."""

    def __init__(self, paths: AppPaths) -> None:
        self._paths = paths
        self._lock = threading.Lock()
        self._state = EnhanceInstallState()

    def get_install_state(self) -> dict[str, Any]:
        with self._lock:
            return asdict(self._state)

    def _set_state(self, **kwargs: Any) -> None:
        with self._lock:
            for k, v in kwargs.items():
                setattr(self._state, k, v)

    def _model_binary(self, model_id: str) -> Path | None:
        spec = _MODELS_BY_ID.get(model_id)
        if not spec:
            return None
        model_dir = self._paths.models_dir / model_id
        target_name = str(spec["modelFile"]).lower()
        direct = model_dir / spec["modelFile"]
        if direct.is_file():
            return direct
        if model_dir.is_dir():
            for child in model_dir.rglob("*"):
                if child.is_file() and child.name.lower() == target_name:
                    return child
        return None

    def list_models(self) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        for entry in OPT_IN_MODELS:
            model_dir = self._paths.models_dir / entry["id"]
            binary = self._model_binary(entry["id"])
            installed = binary is not None
            disk_bytes = (
                sum(p.stat().st_size for p in model_dir.rglob("*") if p.is_file())
                if installed and model_dir.is_dir()
                else 0
            )
            pub = {k: v for k, v in entry.items() if k not in ("downloadUrl", "archive", "sha256")}
            result.append(
                {
                    **pub,
                    "installed": installed,
                    "diskBytes": disk_bytes,
                    "installPath": str(model_dir),
                }
            )
        return result

    def remove_model(self, model_id: str) -> bool:
        target = self._paths.models_dir / model_id
        if target.is_dir():
            shutil.rmtree(target, ignore_errors=True)
            return True
        return False

    def start_install(self, model_id: str) -> dict[str, Any]:
        if model_id not in _MODELS_BY_ID:
            raise ValueError(f"Unknown model id: {model_id}")
        with self._lock:
            if self._state.active:
                return {"started": False, "reason": "Another model download is already running"}
            self._state = EnhanceInstallState(
                active=True,
                modelId=model_id,
                progress=1.0,
                message="Starting download...",
                error="",
            )

        thread = threading.Thread(target=self._install_worker, args=(model_id,), daemon=True)
        thread.start()
        return {"started": True, "modelId": model_id}

    def _install_worker(self, model_id: str) -> None:
        spec = _MODELS_BY_ID[model_id]
        model_dir = self._paths.models_dir / model_id
        try:
            self._paths.temp_dir.mkdir(parents=True, exist_ok=True)
            self._paths.models_dir.mkdir(parents=True, exist_ok=True)
            url = str(spec["downloadUrl"])
            expected_sha = str(spec.get("sha256") or "").strip().lower()

            with tempfile.TemporaryDirectory(dir=str(self._paths.temp_dir), prefix=f"dl_{model_id}_") as tmp:
                tmp_dir = Path(tmp)
                dl_name = "package.zip" if spec.get("archive") else str(spec["modelFile"])
                dl_path = tmp_dir / dl_name

                _download_file(
                    url,
                    dl_path,
                    on_progress=lambda pct: self._set_state(
                        progress=round(5.0 + pct * 0.8, 1),
                        message=f"Downloading {spec['name']} ({pct:.0f}%)...",
                    ),
                    timeout=300,
                )

                self._set_state(progress=88.0, message="Verifying integrity...")
                actual_sha = sha256_file(dl_path)
                if expected_sha and actual_sha.lower() != expected_sha:
                    raise ValueError(
                        f"SHA-256 mismatch for {model_id}: expected {expected_sha[:12]}..., got {actual_sha[:12]}..."
                    )

                if model_dir.is_dir():
                    shutil.rmtree(model_dir, ignore_errors=True)
                model_dir.mkdir(parents=True, exist_ok=True)

                if spec.get("archive"):
                    self._set_state(progress=92.0, message="Extracting model files...")
                    safe_extract_zip(dl_path, model_dir)
                else:
                    safe_move(dl_path, model_dir / str(spec["modelFile"]), overwrite=True)

                if self._model_binary(model_id) is None:
                    raise RuntimeError(f"Expected file '{spec['modelFile']}' not found after install")

            self._set_state(active=False, progress=100.0, message="Installed.", error="")
        except Exception as exc:
            self._set_state(active=False, message="Install failed.", error=str(exc))

    def _run_realesrgan_single(
        self,
        exe: Path,
        src: Path,
        dst: Path,
        *,
        variant: str,
        scale: int,
        tile_size: int,
        ctx: JobContext | None = None,
    ) -> tuple[tuple[int, int], tuple[int, int]]:
        model_name = variant if variant in ("realesrgan-x4plus-anime", "realesrgan-x4plus") else "realesrgan-x4plus"
        safe_tile = max(64, min(512, int(tile_size or 256)))

        # Prefer ASCII system temp; if user profile path is non-ASCII with 8.3 disabled,
        # stage inside a relative ASCII folder under exe.parent so ncnn argv stays 100% ASCII.
        tmp_base = Path(tempfile.gettempdir())
        use_relative = not _to_ascii_path(tmp_base).isascii()
        stage_parent = exe.parent if use_relative else None

        with tempfile.TemporaryDirectory(dir=str(stage_parent) if stage_parent else None, prefix="_wm_esr_") as tmp:
            tdir = Path(tmp)
            in_png = tdir / "input.png"
            out_png = tdir / "output.png"
            with Image.open(src) as im:
                im = ImageOps.exif_transpose(im)
                orig_dim = im.size
                if im.mode not in ("RGB", "RGBA"):
                    im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
                im.save(in_png, format="PNG")

            in_arg = f"{tdir.name}/input.png" if use_relative else _to_ascii_path(in_png)
            out_arg = f"{tdir.name}/output.png" if use_relative else _to_ascii_path(out_png)
            cmd = [
                str(exe),
                "-i", in_arg,
                "-o", out_arg,
                "-n", model_name,
                "-s", "4",
                "-t", str(safe_tile),
                "-f", "png",
            ]
            _run_subprocess(cmd, cwd=exe.parent, ctx=ctx)
            if ctx and ctx.is_cancelled:
                return (orig_dim, orig_dim)
            if not out_png.is_file():
                raise RuntimeError("Real-ESRGAN did not produce an output image")

            with Image.open(out_png) as up:
                if int(scale) == 2:
                    target = (max(1, orig_dim[0] * 2), max(1, orig_dim[1] * 2))
                    up = up.resize(target, Image.Resampling.LANCZOS)
                    if up.mode in ("RGB", "RGBA"):
                        up = up.filter(ImageFilter.UnsharpMask(radius=0.8, percent=45, threshold=2))
                new_dim = up.size
                dst.parent.mkdir(parents=True, exist_ok=True)
                up.save(dst, format="PNG")
            return (orig_dim, new_dim)

    def _run_deepfilter_wav(
        self,
        exe: Path,
        in_wav: Path,
        out_wav: Path,
        *,
        denoise_level: str = "balanced",
        post_filter: bool = False,
        ctx: JobContext | None = None,
    ) -> Path:
        level = (denoise_level or "").lower().strip()
        if not level:
            level = "max" if post_filter else "balanced"

        with tempfile.TemporaryDirectory(prefix="wm_df_") as tmp:
            tdir = Path(tmp)
            staged_in = tdir / "in.wav"
            shutil.copy2(in_wav, staged_in)
            out_sub = tdir / "out"
            out_sub.mkdir(parents=True, exist_ok=True)
            cmd = [str(exe), "-D"]
            if level == "light":
                cmd.extend(["-a", "10"])
            elif level == "balanced":
                cmd.extend(["-a", "18"])
            elif level == "max":
                cmd.append("--pf")
            # "strong" uses full attenuation without aggressive post-filter
            cmd.extend(["-o", _to_ascii_path(out_sub), _to_ascii_path(staged_in)])
            _run_subprocess(cmd, cwd=exe.parent, ctx=ctx)
            if ctx and ctx.is_cancelled:
                return out_wav
            produced = next(out_sub.glob("*.wav"), None)
            if not produced or not produced.is_file():
                raise RuntimeError("DeepFilterNet did not produce a WAV output")
            shutil.copy2(produced, out_wav)
            return out_wav

    def run_preview(
        self,
        *,
        src_path: Path,
        model_id: str,
        options: dict[str, Any],
        ffmpeg_exe: Path | None,
        ffprobe_exe: Path | None,
    ) -> dict[str, Any]:
        """Generate a fast A/B preview (center crop for upscaler, 10s clip for audio engines)."""
        if not src_path.is_file():
            raise FileNotFoundError(f"Input file not found: {src_path}")
        binary = self._model_binary(model_id)
        if not binary:
            raise RuntimeError("Selected AI model is not installed yet. Click 'Download model' first.")

        preview_dir = self._paths.temp_dir / "enhance_previews"
        preview_dir.mkdir(parents=True, exist_ok=True)
        _prune_preview_cache(preview_dir, keep=24)
        st = src_path.stat()
        sig = hashlib.sha256(
            f"{src_path}:{st.st_mtime_ns}:{st.st_size}:{model_id}:{sorted(options.items())}".encode()
        ).hexdigest()[:12]

        if model_id == "realesrgan-vulkan":
            variant = str(options.get("variant") or "realesrgan-x4plus")
            scale = int(options.get("scale") or 4)
            tile_size = int(options.get("tileSize") or 256)

            crop_in = preview_dir / f"esr_before_{sig}.png"
            crop_out = preview_dir / f"esr_after_{sig}.png"
            with Image.open(src_path) as im:
                im = ImageOps.exif_transpose(im)
                if im.mode not in ("RGB", "RGBA"):
                    im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
                w, h = im.size
                cw, ch = min(w, 384), min(h, 384)
                left = (w - cw) // 2
                top = (h - ch) // 2
                crop = im.crop((left, top, left + cw, top + ch))
                crop.save(crop_in, format="PNG")

            orig_dim, new_dim = self._run_realesrgan_single(
                binary, crop_in, crop_out, variant=variant, scale=scale, tile_size=tile_size
            )
            return {
                "kind": "image",
                "beforePath": str(crop_in),
                "afterPath": str(crop_out),
                "beforeMeta": f"{orig_dim[0]}×{orig_dim[1]} crop",
                "afterMeta": f"{new_dim[0]}×{new_dim[1]} ({scale}×)",
            }

        if not ffmpeg_exe or not ffmpeg_exe.is_file():
            raise RuntimeError("FFmpeg is required for audio Enhance previews. Install Engines in Settings.")

        media_info = probe_media_info(ffprobe_exe, src_path)
        if media_info.get("hasVideo") and not media_info.get("hasAudio"):
            raise ValueError(f"'{src_path.name}' has no audio track to enhance.")

        start_sec = _pick_preview_start(ffprobe_exe, src_path)

        if model_id == "deepfilternet-denoise":
            before_wav = preview_dir / f"df_before_{sig}.wav"
            after_wav = preview_dir / f"df_after_{sig}.wav"
            _ffmpeg_decode_wav(
                ffmpeg_exe, src_path, before_wav, sample_rate=48000, channels=2, start_sec=start_sec, duration_sec=10.0
            )
            self._run_deepfilter_wav(
                binary,
                before_wav,
                after_wav,
                denoise_level=str(options.get("denoiseLevel") or ""),
                post_filter=bool(options.get("postFilter", False)),
            )
            return {
                "kind": "audio",
                "beforePath": str(before_wav),
                "afterPath": str(after_wav),
                "durationSec": 10.0,
            }

        if model_id == "mdx-net-vocal":
            before_wav = preview_dir / f"mdx_before_{sig}.wav"
            vocals_wav = preview_dir / f"mdx_vocals_{sig}.wav"
            inst_wav = preview_dir / f"mdx_inst_{sig}.wav"
            _ffmpeg_decode_wav(
                ffmpeg_exe,
                src_path,
                before_wav,
                sample_rate=MDX_SAMPLE_RATE,
                channels=2,
                start_sec=start_sec,
                duration_sec=10.0,
            )
            separate_mdx_wav(
                model_path=binary,
                input_wav=before_wav,
                output_vocals_wav=vocals_wav,
                output_inst_wav=inst_wav,
            )
            return {
                "kind": "audio",
                "beforePath": str(before_wav),
                "afterPath": str(vocals_wav),
                "secondaryAfterPath": str(inst_wav),
                "durationSec": 10.0,
            }

        raise ValueError(f"Unsupported model id: {model_id}")

    def run_batch_job(
        self,
        ctx: JobContext,
        *,
        files: list[str],
        model_id: str,
        options: dict[str, Any],
        output_dir: Path,
        ffmpeg_exe: Path | None,
        overwrite: bool = False,
    ) -> list[str]:
        """Run full Enhance job (single or batch) inside QueueManager with progress & cancellation."""
        valid = [Path(f) for f in files if Path(f).is_file()]
        if not valid:
            raise ValueError("No valid input files selected")
        binary = self._model_binary(model_id)
        if not binary:
            raise RuntimeError("Selected AI model is not installed yet. Click 'Download model' first.")

        output_dir.mkdir(parents=True, exist_ok=True)
        self._paths.temp_dir.mkdir(parents=True, exist_ok=True)
        outputs: list[str] = []
        total = len(valid)

        with tempfile.TemporaryDirectory(dir=str(self._paths.temp_dir), prefix="enh_job_") as staging:
            stage_dir = Path(staging)

            for idx, src in enumerate(valid):
                if ctx.is_cancelled:
                    break
                pct_start = (idx / total) * 100.0
                pct_end = ((idx + 1) / total) * 100.0
                ctx.update(progress=pct_start, stage=f"Enhancing {idx + 1}/{total}: {src.name}")

                if model_id == "realesrgan-vulkan":
                    scale = int(options.get("scale") or 4)
                    variant = str(options.get("variant") or "realesrgan-x4plus")
                    tile_size = int(options.get("tileSize") or 256)
                    staged = stage_dir / f"{idx:04d}_up.png"
                    self._run_realesrgan_single(
                        binary, src, staged, variant=variant, scale=scale, tile_size=tile_size, ctx=ctx
                    )
                    if ctx.is_cancelled:
                        break
                    out_name = sanitize_filename(f"{src.stem}_{scale}x.png")
                    moved = safe_move(staged, output_dir / out_name, overwrite=overwrite)
                    outputs.append(str(moved))

                elif model_id == "deepfilternet-denoise":
                    if not ffmpeg_exe or not ffmpeg_exe.is_file():
                        raise RuntimeError("FFmpeg is required for DeepFilterNet audio processing.")
                    ffprobe_cand = ffmpeg_exe.parent / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
                    if ffprobe_cand.is_file():
                        s_info = probe_media_info(ffprobe_cand, src)
                        if s_info.get("hasVideo") and not s_info.get("hasAudio"):
                            raise ValueError(f"'{src.name}' has no audio track to enhance.")
                    audio_fmt = str(options.get("audioFormat") or "wav").lower()
                    in_wav = stage_dir / f"{idx:04d}_in.wav"
                    clean_wav = stage_dir / f"{idx:04d}_clean.wav"
                    staged_out = stage_dir / f"{idx:04d}_out.{audio_fmt}"
                    _ffmpeg_decode_wav(ffmpeg_exe, src, in_wav, sample_rate=48000, channels=2, ctx=ctx)
                    if ctx.is_cancelled:
                        break
                    ctx.update(progress=pct_start + (pct_end - pct_start) * 0.3, stage=f"Denoising: {src.name}")
                    self._run_deepfilter_wav(
                        binary,
                        in_wav,
                        clean_wav,
                        denoise_level=str(options.get("denoiseLevel") or ""),
                        post_filter=bool(options.get("postFilter", False)),
                        ctx=ctx,
                    )
                    if ctx.is_cancelled:
                        break
                    _ffmpeg_encode_audio(ffmpeg_exe, clean_wav, staged_out, audio_fmt, ctx=ctx)
                    out_name = sanitize_filename(f"{src.stem}_denoised.{audio_fmt}")
                    moved = safe_move(staged_out, output_dir / out_name, overwrite=overwrite)
                    outputs.append(str(moved))

                elif model_id == "mdx-net-vocal":
                    if not ffmpeg_exe or not ffmpeg_exe.is_file():
                        raise RuntimeError("FFmpeg is required for MDX-Net vocal separation.")
                    ffprobe_cand = ffmpeg_exe.parent / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
                    if ffprobe_cand.is_file():
                        s_info = probe_media_info(ffprobe_cand, src)
                        if s_info.get("hasVideo") and not s_info.get("hasAudio"):
                            raise ValueError(f"'{src.name}' has no audio track to enhance.")
                    audio_fmt = str(options.get("audioFormat") or "wav").lower()
                    stems = str(options.get("stems") or "both").lower()
                    in_wav = stage_dir / f"{idx:04d}_in.wav"
                    voc_wav = stage_dir / f"{idx:04d}_vocals.wav"
                    inst_wav = stage_dir / f"{idx:04d}_inst.wav"

                    _ffmpeg_decode_wav(ffmpeg_exe, src, in_wav, sample_rate=MDX_SAMPLE_RATE, channels=2, ctx=ctx)
                    if ctx.is_cancelled:
                        break
                    separate_mdx_wav(
                        model_path=binary,
                        input_wav=in_wav,
                        output_vocals_wav=voc_wav,
                        output_inst_wav=inst_wav,
                        ctx=ctx,
                        progress_start=pct_start + (pct_end - pct_start) * 0.1,
                        progress_end=pct_start + (pct_end - pct_start) * 0.9,
                    )
                    if ctx.is_cancelled:
                        break

                    if stems in ("both", "vocals"):
                        staged_v = stage_dir / f"{idx:04d}_v.{audio_fmt}"
                        _ffmpeg_encode_audio(ffmpeg_exe, voc_wav, staged_v, audio_fmt, ctx=ctx)
                        out_v = sanitize_filename(f"{src.stem}_vocals.{audio_fmt}")
                        outputs.append(str(safe_move(staged_v, output_dir / out_v, overwrite=overwrite)))

                    if stems in ("both", "instrumental"):
                        staged_i = stage_dir / f"{idx:04d}_i.{audio_fmt}"
                        _ffmpeg_encode_audio(ffmpeg_exe, inst_wav, staged_i, audio_fmt, ctx=ctx)
                        out_i = sanitize_filename(f"{src.stem}_instrumental.{audio_fmt}")
                        outputs.append(str(safe_move(staged_i, output_dir / out_i, overwrite=overwrite)))

                ctx.update(progress=pct_end, output_paths=outputs)

        return outputs
