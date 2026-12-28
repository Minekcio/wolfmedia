"""FFmpeg engine: 2-pass target MB, trim, WebM/GIF, audio/video effects, metadata strip, probe & live preview."""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from ..core.fs_safe import safe_move
from ..core.naming import find_common_root, render_batch_filename
from ..core.queue_manager import JobContext
from .image_engine import format_bytes

_FFMPEG_TIME_RE = re.compile(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)")
_FFMPEG_SPEED_RE = re.compile(r"speed=\s*([0-9.]+)x")
_AUDIO_ONLY_EXTS = {".mp3", ".wav", ".flac", ".ogg", ".oga", ".m4a", ".aac", ".opus", ".wma", ".aiff", ".aif", ".mka"}
_LOSSLESS_AUDIO_CODECS = {"flac", "alac", "wavpack", "ape", "tta", "tak", "mlp", "truehd"}
_FFMPEG_ERR_KEYWORDS = (
    "error",
    "invalid",
    "different",
    "cannot",
    "unable",
    "no such",
    "permission denied",
    "not found",
    "unknown encoder",
    "failed",
)


def format_eta_seconds(seconds: float) -> str:
    """Format remaining seconds cleanly for UI (e.g. '14s', '1m 20s')."""
    secs = max(1, int(round(seconds)))
    if secs < 60:
        return f"{secs}s"
    m, s = divmod(secs, 60)
    return f"{m}m {s:02d}s"


def normalize_timestamp_text(ts: str) -> str:
    """Normalize whitespace and Polish comma decimals (e.g. '1:40,27' -> '1:40.27')."""
    return (ts or "").strip().replace(",", ".")


def parse_timestamp_seconds(ts: str) -> float:
    """Parse timestamps like '1:30', '0:01:15.5', '1:40,27', or '90' into seconds."""
    text = normalize_timestamp_text(ts)
    if not text:
        return 0.0
    parts = text.split(":")
    try:
        if len(parts) == 1:
            return max(0.0, float(parts[0]))
        if len(parts) == 2:
            mins = int(parts[0])
            secs = float(parts[1])
            if mins < 0 or secs < 0:
                return 0.0
            return mins * 60 + secs
        if len(parts) == 3:
            hrs = int(parts[0])
            mins = int(parts[1])
            secs = float(parts[2])
            if hrs < 0 or mins < 0 or secs < 0:
                return 0.0
            return hrs * 3600 + mins * 60 + secs
    except ValueError:
        return 0.0
    return 0.0


def _try_parse_timestamp_seconds(ts: str) -> float | None:
    """Strict timestamp parser returning None for malformed input."""
    text = normalize_timestamp_text(ts)
    if not text:
        return None
    parts = text.split(":")
    if len(parts) > 3:
        return None
    try:
        if len(parts) == 1:
            val = float(parts[0])
            return val if val >= 0 else None
        if len(parts) == 2:
            mins = int(parts[0])
            secs = float(parts[1])
            return (mins * 60 + secs) if (mins >= 0 and secs >= 0) else None
        hrs = int(parts[0])
        mins = int(parts[1])
        secs = float(parts[2])
        return (hrs * 3600 + mins * 60 + secs) if (hrs >= 0 and mins >= 0 and secs >= 0) else None
    except ValueError:
        return None


def validate_trim_range(trim_start: str, trim_end: str) -> None:
    """Validate optional trim timestamps and reject malformed or inverted ranges (Start >= End)."""
    s = normalize_timestamp_text(trim_start)
    e = normalize_timestamp_text(trim_end)
    s_sec = _try_parse_timestamp_seconds(s) if s else None
    e_sec = _try_parse_timestamp_seconds(e) if e else None
    if s and s_sec is None:
        raise ValueError(f"Invalid trim start timestamp: '{trim_start.strip()}'.")
    if e and e_sec is None:
        raise ValueError(f"Invalid trim end timestamp: '{trim_end.strip()}'.")
    if s_sec is not None and e_sec is not None and e_sec <= s_sec:
        raise ValueError(f"Trim end ({e}) must be greater than start ({s}).")


def effective_trim_duration(
    total_sec: float,
    trim_start: str,
    trim_end: str,
    trim_action: str = "keep",
) -> float:
    """Return effective output duration after applying optional trim range (keep or remove)."""
    s = normalize_timestamp_text(trim_start)
    e = normalize_timestamp_text(trim_end)
    if not s and not e:
        return total_sec
    s_sec = parse_timestamp_seconds(s) if s else 0.0
    e_sec = parse_timestamp_seconds(e) if e else total_sec
    if total_sec > 0:
        e_sec = min(total_sec, e_sec)
    if trim_action == "remove":
        if total_sec <= 0:
            return 0.0
        removed = max(0.0, e_sec - s_sec)
        return max(0.0, total_sec - removed)
    if e_sec > s_sec:
        return e_sec - s_sec
    return max(0.0, total_sec - s_sec)


def _build_trim_seek_args(
    trim_start: str,
    trim_end: str,
    *,
    stream_copy: bool = False,
    speed: float = 1.0,
) -> tuple[list[str], list[str]]:
    """Build (pre_input_args, post_input_args) for accurate FFmpeg seeking.

    - Re-encoding uses hybrid seeking: fast coarse input seek (5s before start) + exact output -ss and -t
      scaled by speed, guaranteeing frame-accurate cuts on VFR/B-frame/edit-list MP4s.
    - Stream copy uses input -ss + output -t (never input -to, avoiding edit-list PTS drift).
    """
    s = normalize_timestamp_text(trim_start)
    e = normalize_timestamp_text(trim_end)
    s_sec = parse_timestamp_seconds(s) if s else 0.0
    e_sec = parse_timestamp_seconds(e) if e else 0.0
    has_end = bool(e) and e_sec > s_sec
    cut_dur = (e_sec - s_sec) if has_end else 0.0

    pre_args: list[str] = []
    post_args: list[str] = []

    if stream_copy:
        if s_sec > 0.001:
            pre_args.extend(["-ss", f"{s_sec:.3f}"])
        if has_end:
            post_args.extend(["-t", f"{cut_dur:.3f}"])
        return (pre_args, post_args)

    # Frame-accurate hybrid seek for re-encode paths
    if s_sec > 5.0:
        pre_args.extend(["-ss", f"{s_sec - 5.0:.3f}"])
        post_args.extend(["-ss", "5.000"])
    elif s_sec > 0.001:
        post_args.extend(["-ss", f"{s_sec:.3f}"])

    if has_end:
        safe_speed = _clamp_speed(speed)
        out_t = (cut_dur / safe_speed) if abs(safe_speed - 1.0) >= 0.02 else cut_dur
        post_args.extend(["-t", f"{max(0.04, out_t):.3f}"])

    return (pre_args, post_args)


def _parse_fps_ratio(raw: str | None) -> float:
    text = (raw or "").strip()
    if not text or text == "0/0":
        return 0.0
    if "/" in text:
        num_s, _, den_s = text.partition("/")
        try:
            num, den = float(num_s), float(den_s)
            if den > 0 and num > 0:
                return round(num / den, 3)
        except ValueError:
            return 0.0
    try:
        val = float(text)
        return round(val, 3) if val > 0 else 0.0
    except ValueError:
        return 0.0


def probe_media_info(ffprobe_exe: Path | None, media_path: Path) -> dict[str, Any]:
    """Probe duration, dimensions, fps, streams, and bitrate of a single media file via ffprobe."""
    size_bytes = media_path.stat().st_size if media_path.is_file() else 0
    info: dict[str, Any] = {
        "duration": 0.0,
        "width": 0,
        "height": 0,
        "fps": 0.0,
        "hasVideo": False,
        "hasAudio": False,
        "vcodec": "",
        "acodec": "",
        "bitrate": 0,
        "audioBitrate": 0,
        "audioBitrateKbps": 0,
        "audioLossless": False,
        "sizeBytes": size_bytes,
        "sizeText": format_bytes(size_bytes),
    }
    if not ffprobe_exe or not ffprobe_exe.is_file() or not media_path.is_file():
        return info

    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        res = subprocess.run(
            [
                str(ffprobe_exe),
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                str(media_path),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            creationflags=flags,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return info
        parsed = json.loads(res.stdout)
        fmt = parsed.get("format") or {}
        info["duration"] = float(fmt.get("duration") or 0.0)
        info["bitrate"] = int(fmt.get("bit_rate") or 0)
        for st in parsed.get("streams") or []:
            ctype = st.get("codec_type")
            disp = st.get("disposition") or {}
            if ctype == "video" and not disp.get("attached_pic"):
                if not info["hasVideo"]:
                    info["hasVideo"] = True
                    info["width"] = int(st.get("width") or 0)
                    info["height"] = int(st.get("height") or 0)
                    info["fps"] = _parse_fps_ratio(st.get("avg_frame_rate")) or _parse_fps_ratio(
                        st.get("r_frame_rate")
                    )
                    info["vcodec"] = str(st.get("codec_name") or "")
            elif ctype == "audio" and not info["hasAudio"]:
                info["hasAudio"] = True
                info["acodec"] = str(st.get("codec_name") or "")
                try:
                    info["audioBitrate"] = int(st.get("bit_rate") or 0)
                except (TypeError, ValueError):
                    info["audioBitrate"] = 0
        if info["hasAudio"] and info["audioBitrate"] <= 0 and not info["hasVideo"] and info["bitrate"] > 0:
            info["audioBitrate"] = info["bitrate"]
        if info["audioBitrate"] > 0:
            info["audioBitrateKbps"] = int(round(info["audioBitrate"] / 1000.0))
        ac = str(info["acodec"]).lower()
        info["audioLossless"] = ac in _LOSSLESS_AUDIO_CODECS or ac.startswith("pcm_")
    except Exception:
        pass
    return info


def resolve_audio_bitrate(
    requested: str | None,
    media_info: dict[str, Any] | None,
    audio_format: str = "mp3",
) -> str:
    """Resolve 'auto' audio bitrate to match source quality without bloating lossy inputs."""
    fmt = (audio_format or "mp3").lower().strip()
    if fmt in ("flac", "wav"):
        return "lossless"
    raw = (requested or "auto").lower().strip()
    if raw not in ("", "auto", "match", "source"):
        if fmt == "opus" and raw == "320k":
            return "256k"
        return raw

    info = media_info or {}
    src_kbps = int(info.get("audioBitrateKbps") or 0)
    is_lossless = bool(info.get("audioLossless", False))
    if is_lossless or src_kbps <= 0:
        return "256k" if fmt == "opus" else "320k"

    if src_kbps <= 104:
        return "96k"
    if src_kbps <= 144:
        return "128k"
    if src_kbps <= 176:
        return "160k"
    if src_kbps <= 216:
        return "192k"
    if src_kbps <= 280 or fmt == "opus":
        return "256k"
    return "320k"


def _resolve_trim_bounds(
    raw_duration: float,
    trim_start: str,
    trim_end: str,
    filename: str = "",
    trim_action: str = "keep",
) -> tuple[str, str, float]:
    """Validate and clamp trim range against actual file duration."""
    validate_trim_range(trim_start, trim_end)
    s_str = normalize_timestamp_text(trim_start)
    e_str = normalize_timestamp_text(trim_end)
    s_sec = parse_timestamp_seconds(s_str) if s_str else 0.0
    e_sec = parse_timestamp_seconds(e_str) if e_str else 0.0
    action = "remove" if str(trim_action or "keep").lower().strip() == "remove" else "keep"

    if raw_duration > 0:
        if s_str and s_sec >= raw_duration - 0.05:
            label = f"'{filename}' " if filename else ""
            raise ValueError(
                f"Trim start ({s_str}) is past the end of {label}({_format_ts(raw_duration)})."
            )
        if e_str and e_sec >= raw_duration - 0.02:
            e_str = ""

        if action == "remove" and (s_str or e_str):
            eff_start = s_sec if s_str else 0.0
            eff_end = parse_timestamp_seconds(e_str) if e_str else raw_duration
            if eff_start <= 0.02 and eff_end >= raw_duration - 0.02:
                raise ValueError(
                    "Cannot cut out the entire clip - narrow the Start/End range to keep part of the media."
                )

    eff_dur = effective_trim_duration(raw_duration, s_str, e_str, trim_action=action)
    return (s_str, e_str, eff_dur)


def probe_media_duration(ffprobe_exe: Path | None, media_path: Path) -> float:
    """Return media duration in seconds using ffprobe, or 0.0 on failure."""
    return float(probe_media_info(ffprobe_exe, media_path).get("duration") or 0.0)


def calculate_target_video_bitrate_kbps(
    target_mb: float, duration_sec: float, audio_kbps: int = 96
) -> int:
    """Calculate safe video bitrate (kbps) to fit comfortably under target_mb."""
    safe_duration = max(1.0, float(duration_sec))
    total_kbits = (float(target_mb) * 0.95) * 8192.0
    total_kbps = total_kbits / safe_duration
    video_kbps = int(max(150.0, total_kbps - audio_kbps))
    return video_kbps


def _clamp_speed(raw: Any) -> float:
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return 1.0
    return max(0.5, min(2.0, val))


def _has_media_effects(options: dict[str, Any] | None) -> bool:
    if not options:
        return False
    if int(options.get("rotate", 0) or 0) % 360 != 0:
        return True
    if bool(options.get("flipH", False)) or bool(options.get("muteAudio", False)):
        return True
    if abs(float(options.get("volumeDb", 0) or 0)) >= 0.1:
        return True
    if float(options.get("fadeInSec", 0) or 0) > 0.05 or float(options.get("fadeOutSec", 0) or 0) > 0.05:
        return True
    if abs(_clamp_speed(options.get("speed", 1.0)) - 1.0) >= 0.02:
        return True
    if str(options.get("eqPreset", "none") or "none") != "none":
        return True
    return False


def _build_video_filters(options: dict[str, Any] | None, eff_duration: float) -> list[str]:
    if not options:
        return []
    filters: list[str] = []
    rotate = int(options.get("rotate", 0) or 0) % 360
    if rotate == 90:
        filters.append("transpose=1")
    elif rotate == 180:
        filters.append("transpose=1,transpose=1")
    elif rotate == 270:
        filters.append("transpose=2")

    if bool(options.get("flipH", False)):
        filters.append("hflip")

    speed = _clamp_speed(options.get("speed", 1.0))
    if abs(speed - 1.0) >= 0.02:
        filters.append(f"setpts=PTS/{speed:.4f}")

    fade_in = max(0.0, min(5.0, float(options.get("fadeInSec", 0) or 0)))
    fade_out = max(0.0, min(5.0, float(options.get("fadeOutSec", 0) or 0)))
    out_dur = (eff_duration / speed) if eff_duration > 0 else 0.0

    if fade_in > 0.05:
        filters.append(f"fade=t=in:st=0:d={fade_in:.2f}")
    if fade_out > 0.05 and out_dur > 0.1:
        st = max(0.0, out_dur - fade_out)
        filters.append(f"fade=t=out:st={st:.2f}:d={min(fade_out, out_dur):.2f}")

    return filters


def _build_audio_filters(
    options: dict[str, Any] | None,
    eff_duration: float,
    *,
    normalize_lufs: bool = False,
    target_lufs: float = -14.0,
) -> list[str]:
    opts = options or {}
    filters: list[str] = []

    speed = _clamp_speed(opts.get("speed", 1.0))
    if abs(speed - 1.0) >= 0.02:
        filters.append(f"atempo={speed:.4f}")

    eq = str(opts.get("eqPreset", "none") or "none").lower().strip()
    if eq == "voice":
        filters.append("highpass=f=90,equalizer=f=3000:t=q:w=1.2:g=3.5")
    elif eq == "bass":
        filters.append("equalizer=f=85:t=q:w=1.0:g=4.5,equalizer=f=180:t=q:w=1.1:g=2.0")
    elif eq == "radio":
        filters.append("highpass=f=220,lowpass=f=3800,acompressor=threshold=-18dB:ratio=3:attack=10:release=120")

    vol_db = max(-18.0, min(18.0, float(opts.get("volumeDb", 0) or 0)))
    if abs(vol_db) >= 0.1:
        filters.append(f"volume={vol_db:+.1f}dB")

    if normalize_lufs:
        filters.append(f"loudnorm=I={float(target_lufs):.1f}:TP=-1.5:LRA=11")

    fade_in = max(0.0, min(5.0, float(opts.get("fadeInSec", 0) or 0)))
    fade_out = max(0.0, min(5.0, float(opts.get("fadeOutSec", 0) or 0)))
    out_dur = (eff_duration / speed) if eff_duration > 0 else 0.0

    if fade_in > 0.05:
        filters.append(f"afade=t=in:st=0:d={fade_in:.2f}")
    if fade_out > 0.05 and out_dur > 0.1:
        st = max(0.0, out_dur - fade_out)
        filters.append(f"afade=t=out:st={st:.2f}:d={min(fade_out, out_dur):.2f}")

    return filters


def _audio_codec_args(audio_format: str, audio_bitrate: str) -> list[str]:
    fmt = audio_format.lower().strip()
    br = (audio_bitrate or "192k").strip().lower()
    if br in ("", "auto", "match", "source", "lossless"):
        br = "256k" if fmt == "opus" else "320k"
    if fmt == "mp3":
        return ["-c:a", "libmp3lame", "-b:a", br]
    if fmt == "flac":
        return ["-c:a", "flac"]
    if fmt == "wav":
        return ["-c:a", "pcm_s16le"]
    if fmt == "ogg":
        try:
            kbps = int(br.rstrip("k"))
        except ValueError:
            kbps = 192
        q = "3" if kbps <= 112 else "4" if kbps <= 144 else "5" if kbps <= 176 else "6" if kbps <= 216 else "8" if kbps <= 280 else "9"
        return ["-c:a", "libvorbis", "-q:a", q]
    if fmt == "opus":
        opus_br = br if br in ("96k", "128k", "160k", "192k", "256k") else "160k"
        return ["-c:a", "libopus", "-b:a", opus_br]
    return ["-c:a", "aac", "-b:a", br]


def _run_ffmpeg_cmd(
    cmd: list[str],
    ctx: JobContext | None = None,
    *,
    cwd: Path | None = None,
    duration_sec: float = 0.0,
    progress_start: float = 0.0,
    progress_end: float = 100.0,
    stage_label: str | None = None,
) -> None:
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

    tail_lines: list[str] = []
    err_lines: list[str] = []
    assert proc.stderr is not None
    # Read char-by-char / line chunks since FFmpeg uses \r for live stats
    buf = ""
    while True:
        chunk = proc.stderr.read(256)
        if not chunk:
            break
        if ctx and ctx.is_cancelled:
            break
        buf += chunk
        while "\r" in buf or "\n" in buf:
            idx_r = buf.find("\r")
            idx_n = buf.find("\n")
            sep = min(i for i in (idx_r, idx_n) if i != -1)
            line = buf[:sep].strip()
            buf = buf[sep + 1 :]
            if not line:
                continue
            tail_lines.append(line)
            if len(tail_lines) > 12:
                tail_lines.pop(0)
            low = line.lower()
            if (
                any(kw in low for kw in _FFMPEG_ERR_KEYWORDS)
                and low != "conversion failed!"
                and not low.startswith("frame=")
            ):
                err_lines.append(line)
                if len(err_lines) > 6:
                    err_lines.pop(0)

            if ctx and duration_sec > 0:
                tm = _FFMPEG_TIME_RE.search(line)
                if tm:
                    cur = int(tm.group(1)) * 3600 + int(tm.group(2)) * 60 + float(tm.group(3))
                    ratio = max(0.0, min(1.0, cur / duration_sec))
                    pct = progress_start + ratio * (progress_end - progress_start)
                    sp = _FFMPEG_SPEED_RE.search(line)
                    eta_txt = ""
                    if sp:
                        mult = float(sp.group(1))
                        if mult > 0.05 and duration_sec > cur:
                            eta_txt = format_eta_seconds((duration_sec - cur) / mult)
                    ctx.update(
                        progress=pct,
                        stage=stage_label,
                        speed="",
                        eta=eta_txt,
                    )

    proc.wait()
    if ctx:
        ctx.register_process(None)
        if ctx.is_cancelled:
            return
    if proc.returncode != 0:
        picked = err_lines[-2:] if err_lines else tail_lines[-3:]
        err_tail = " | ".join(picked) if picked else "FFmpeg failed"
        raise RuntimeError(f"FFmpeg error: {err_tail[:320]}")


def compress_to_target_mb(
    *,
    ffmpeg_exe: Path,
    ffprobe_exe: Path | None,
    input_path: Path,
    output_path: Path,
    target_mb: float,
    temp_dir: Path,
    trim_start: str = "",
    trim_end: str = "",
    strip_metadata: bool = False,
    effects: dict[str, Any] | None = None,
    ctx: JobContext | None = None,
    progress_base: float = 0.0,
    progress_end: float = 98.0,
) -> Path:
    """Run fast 2-pass H.264/AAC encoding aimed strictly under target_mb."""
    info = probe_media_info(ffprobe_exe, input_path)
    raw_duration = float(info.get("duration") or 0.0)
    safe_start, safe_end, eff_dur = _resolve_trim_bounds(
        raw_duration, trim_start, trim_end, input_path.name
    )
    has_trim = bool(safe_start or safe_end)
    has_fx = _has_media_effects(effects)
    max_bytes = int(target_mb * 1024 * 1024)
    if (
        not has_trim
        and not has_fx
        and input_path.is_file()
        and input_path.suffix.lower() == ".mp4"
        and input_path.stat().st_size <= max_bytes
    ):
        if ctx:
            near_end = progress_base + (progress_end - progress_base) * 0.85
            ctx.update(progress=near_end, stage="Already fits target size - fast copy...")
        copy_cmd = [
            str(ffmpeg_exe),
            "-y",
            "-i",
            str(input_path),
            "-c",
            "copy",
        ]
        if strip_metadata:
            copy_cmd.extend(["-map_metadata", "-1"])
        copy_cmd.extend(["-movflags", "+faststart", str(output_path)])
        _run_ffmpeg_cmd(copy_cmd, ctx, cwd=temp_dir)
        return output_path

    if eff_dur <= 0:
        eff_dur = 30.0
    speed = _clamp_speed((effects or {}).get("speed", 1.0))
    out_dur = max(1.0, eff_dur / speed)

    src_has_audio = bool(info.get("hasAudio")) if (info.get("hasVideo") or info.get("duration", 0) > 0) else True
    mute_audio = bool((effects or {}).get("muteAudio", False)) or not src_has_audio
    audio_kbps = 0 if mute_audio else (96 if target_mb <= 12 else 128)
    video_kbps = calculate_target_video_bitrate_kbps(target_mb, out_dur, audio_kbps)

    pre_trim, post_trim = _build_trim_seek_args(safe_start, safe_end, stream_copy=False, speed=speed)

    vf_parts = _build_video_filters(effects, eff_dur)
    if target_mb <= 10.5 and out_dur >= 45:
        vf_parts.append("scale='min(1280,iw)':-2")
    else:
        vf_parts.append("scale='min(1920,iw)':-2")
    scale_filter = ["-vf", ",".join(vf_parts)]

    af_parts = [] if mute_audio else _build_audio_filters(effects, eff_dur)
    audio_args = ["-an"] if mute_audio else [
        *(["-af", ",".join(af_parts)] if af_parts else []),
        "-c:a",
        "aac",
        "-b:a",
        f"{audio_kbps}k",
    ]

    null_sink = "NUL" if os.name == "nt" else "/dev/null"
    pass_mid = progress_base + (progress_end - progress_base) * 0.45
    passlog_name = f"wm2pass_{os.getpid()}_{hashlib.md5(str(output_path).encode('utf-8')).hexdigest()[:8]}"

    # Keep preset, pix_fmt, and VBV limits identical across Pass 1 and Pass 2 (x264 rejects mismatched weightp/pix_fmt)
    common_video_args = [
        *post_trim,
        *scale_filter,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "medium",
        "-b:v",
        f"{video_kbps}k",
        "-maxrate",
        f"{int(video_kbps * 1.25)}k",
        "-bufsize",
        f"{int(video_kbps * 2)}k",
    ]

    pass1 = [
        str(ffmpeg_exe),
        "-y",
        *pre_trim,
        "-i",
        str(input_path),
        *common_video_args,
        "-pass:v",
        "1",
        "-passlogfile",
        passlog_name,
        "-an",
        "-f",
        "mp4",
        null_sink,
    ]
    pass2 = [
        str(ffmpeg_exe),
        "-y",
        *pre_trim,
        "-i",
        str(input_path),
        *common_video_args,
        "-pass:v",
        "2",
        "-passlogfile",
        passlog_name,
        *audio_args,
        *(["-map_metadata", "-1"] if strip_metadata else []),
        "-movflags",
        "+faststart",
        str(output_path),
    ]

    try:
        _run_ffmpeg_cmd(
            pass1,
            ctx,
            cwd=temp_dir,
            duration_sec=out_dur,
            progress_start=progress_base,
            progress_end=pass_mid,
            stage_label="Compressing (Pass 1/2)...",
        )
        if ctx and ctx.is_cancelled:
            return output_path

        _run_ffmpeg_cmd(
            pass2,
            ctx,
            cwd=temp_dir,
            duration_sec=out_dur,
            progress_start=pass_mid,
            progress_end=progress_end,
            stage_label="Compressing (Pass 2/2)...",
        )
    except RuntimeError:
        if ctx and ctx.is_cancelled:
            return output_path
        # Resilient 1-pass VBV fallback for rare VFR / malformed-timestamp clips where x264 2-pass fails to converge
        fallback = [
            str(ffmpeg_exe),
            "-y",
            *pre_trim,
            "-i",
            str(input_path),
            *post_trim,
            *scale_filter,
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "medium",
            "-b:v",
            f"{video_kbps}k",
            "-maxrate",
            f"{int(video_kbps * 1.15)}k",
            "-bufsize",
            f"{int(video_kbps * 1.5)}k",
            *audio_args,
            *(["-map_metadata", "-1"] if strip_metadata else []),
            "-movflags",
            "+faststart",
            str(output_path),
        ]
        _run_ffmpeg_cmd(
            fallback,
            ctx,
            cwd=temp_dir,
            duration_sec=out_dur,
            progress_start=pass_mid,
            progress_end=progress_end,
            stage_label="Compressing (1-Pass VBV)...",
        )
    finally:
        for log_f in temp_dir.glob(f"{passlog_name}*"):
            log_f.unlink(missing_ok=True)
    return output_path


def convert_video_to_animated(
    *,
    ffmpeg_exe: Path,
    ffprobe_exe: Path | None,
    input_path: Path,
    output_path: Path,
    target_format: str,
    fps: int = 15,
    max_height: int = 0,
    strip_metadata: bool = False,
    ctx: JobContext | None = None,
    progress_base: float = 55.0,
    progress_end: float = 95.0,
) -> Path:
    """Convert a downloaded video clip into a high-quality looping GIF or animated WebP."""
    fmt = target_format.lower().strip()
    if fmt not in ("gif", "webp"):
        raise ValueError(f"Unsupported animated format: {target_format}")

    out_dur = float(probe_media_info(ffprobe_exe, input_path).get("duration") or 0.0)
    eff_fps = max(5, min(30, int(fps or 15)))

    if max_height and max_height > 0:
        cap_h = max(120, min(1080, int(max_height)))
        scale_expr = f"scale=-2:'min({cap_h},ih)':flags=lanczos"
    else:
        default_w = 540 if fmt == "gif" else 720
        scale_expr = f"scale='min({default_w},iw)':-2:flags=lanczos"

    cmd = [str(ffmpeg_exe), "-y", "-i", str(input_path)]
    if fmt == "gif":
        vf = (
            f"fps={eff_fps},{scale_expr},"
            "split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3"
        )
        cmd.extend(["-vf", vf, "-an", "-loop", "0"])
        stage = "Converting to GIF..."
    else:
        vf = f"fps={eff_fps},{scale_expr}"
        cmd.extend(
            [
                "-vf",
                vf,
                "-c:v",
                "libwebp",
                "-lossless",
                "0",
                "-compression_level",
                "4",
                "-q:v",
                "75",
                "-preset",
                "default",
                "-loop",
                "0",
                "-an",
            ]
        )
        stage = "Converting to WebP..."

    if strip_metadata:
        cmd.extend(["-map_metadata", "-1"])
    cmd.append(str(output_path))

    _run_ffmpeg_cmd(
        cmd,
        ctx,
        cwd=output_path.parent,
        duration_sec=out_dur,
        progress_start=progress_base,
        progress_end=progress_end,
        stage_label=stage,
    )
    return output_path


def build_video_forge_command(
    *,
    ffmpeg_exe: Path,
    input_path: Path,
    output_path: Path,
    mode: str,
    trim_start: str = "",
    trim_end: str = "",
    trim_action: str = "keep",
    lossless: bool = False,
    gif_fps: int = 15,
    gif_width: int = 540,
    audio_format: str = "mp3",
    audio_bitrate: str = "320k",
    normalize_lufs: bool = False,
    target_lufs: float = -14.0,
    strip_metadata: bool = False,
    effects: dict[str, Any] | None = None,
    eff_duration: float = 0.0,
    has_audio: bool = True,
) -> list[str]:
    """Build single-pass FFmpeg command for frame-accurate trim (keep or cut-out), webm, gif, audio, or loudness."""
    is_audio_src = input_path.suffix.lower() in _AUDIO_ONLY_EXTS
    has_fx = _has_media_effects(effects)
    mute_audio = bool((effects or {}).get("muteAudio", False)) or not has_audio
    speed = _clamp_speed((effects or {}).get("speed", 1.0))
    action = "remove" if str(trim_action or "keep").lower().strip() == "remove" else "keep"

    s_clean = normalize_timestamp_text(trim_start)
    e_clean = normalize_timestamp_text(trim_end)
    s_sec = parse_timestamp_seconds(s_clean) if s_clean else 0.0
    e_sec = parse_timestamp_seconds(e_clean) if e_clean else 0.0

    # Reduce edge-case "remove" ranges (cutting off start or end only) to standard hybrid keep seeks
    use_middle_cutout = False
    if action == "remove" and (s_clean or e_clean):
        if s_sec <= 0.02 and e_clean:
            # Removing [0 .. e_sec] == keeping [e_sec .. end]
            s_clean, e_clean = e_clean, ""
            s_sec, e_sec = parse_timestamp_seconds(s_clean), 0.0
        elif s_sec > 0.02 and not e_clean:
            # Removing [s_sec .. end] == keeping [0 .. s_sec]
            s_clean, e_clean = "", s_clean
            s_sec, e_sec = 0.0, parse_timestamp_seconds(e_clean)
        elif s_sec > 0.02 and e_clean and e_sec > s_sec:
            use_middle_cutout = True

    use_stream_copy = (
        mode == "trim"
        and lossless
        and not has_fx
        and not use_middle_cutout
    )

    if use_middle_cutout:
        cmd = [str(ffmpeg_exe), "-y", "-i", str(input_path)]
        is_audio_only_out = is_audio_src or mode in ("extract_audio", "normalize_audio")

        if is_audio_only_out:
            af_parts = _build_audio_filters(
                effects,
                eff_duration,
                normalize_lufs=(normalize_lufs or mode == "normalize_audio"),
                target_lufs=target_lufs,
            )
            fc = (
                f"[0:a]atrim=start=0:end={s_sec:.3f},asetpts=PTS-STARTPTS[a0];"
                f"[0:a]atrim=start={e_sec:.3f},asetpts=PTS-STARTPTS[a1];"
                "[a0][a1]concat=n=2:v=0:a=1[ac]"
            )
            if af_parts:
                fc += f";[ac]{','.join(af_parts)}[aout]"
                a_map = "[aout]"
            else:
                a_map = "[ac]"
            out_ext = output_path.suffix.lstrip(".").lower() or audio_format
            cmd.extend(["-filter_complex", fc, "-map", a_map, "-vn", *_audio_codec_args(out_ext, audio_bitrate)])
        else:
            keep_audio_stream = (not mute_audio) and (mode != "gif")
            if keep_audio_stream:
                fc = (
                    f"[0:v]trim=start=0:end={s_sec:.3f},setpts=PTS-STARTPTS[v0];"
                    f"[0:a]atrim=start=0:end={s_sec:.3f},asetpts=PTS-STARTPTS[a0];"
                    f"[0:v]trim=start={e_sec:.3f},setpts=PTS-STARTPTS[v1];"
                    f"[0:a]atrim=start={e_sec:.3f},asetpts=PTS-STARTPTS[a1];"
                    "[v0][a0][v1][a1]concat=n=2:v=1:a=1[vc][ac]"
                )
            else:
                fc = (
                    f"[0:v]trim=start=0:end={s_sec:.3f},setpts=PTS-STARTPTS[v0];"
                    f"[0:v]trim=start={e_sec:.3f},setpts=PTS-STARTPTS[v1];"
                    "[v0][v1]concat=n=2:v=1:a=0[vc]"
                )

            vf_parts = _build_video_filters(effects, eff_duration)
            if mode == "gif":
                fps = max(5, min(30, int(gif_fps)))
                width = max(160, min(1280, int(gif_width)))
                prefix = (",".join(vf_parts) + ",") if vf_parts else ""
                fc += (
                    f";[vc]{prefix}fps={fps},scale={width}:-1:flags=lanczos,"
                    "split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer[vout]"
                )
                cmd.extend(["-filter_complex", fc, "-map", "[vout]", "-an", "-loop", "0"])
            else:
                if mode == "trim":
                    vf_parts.append("scale=trunc(iw/2)*2:trunc(ih/2)*2")
                if vf_parts:
                    fc += f";[vc]{','.join(vf_parts)}[vout]"
                    v_map = "[vout]"
                else:
                    v_map = "[vc]"

                a_map = ""
                if keep_audio_stream:
                    af_parts = _build_audio_filters(effects, eff_duration)
                    if af_parts:
                        fc += f";[ac]{','.join(af_parts)}[aout]"
                        a_map = "[aout]"
                    else:
                        a_map = "[ac]"

                cmd.extend(["-filter_complex", fc, "-map", v_map])
                if keep_audio_stream:
                    cmd.extend(["-map", a_map])
                else:
                    cmd.append("-an")

                if mode == "webm":
                    cmd.extend(["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1"])
                    if keep_audio_stream:
                        cmd.extend(["-c:a", "libopus", "-b:a", "128k"])
                else:
                    cmd.extend(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "fast"])
                    if keep_audio_stream:
                        cmd.extend(["-c:a", "aac", "-b:a", "192k"])
                    cmd.extend(["-movflags", "+faststart"])

        if strip_metadata:
            cmd.extend(["-map_metadata", "-1"])
        cmd.append(str(output_path))
        return cmd

    pre_trim, post_trim = _build_trim_seek_args(
        s_clean,
        e_clean,
        stream_copy=use_stream_copy,
        speed=speed,
    )
    cmd = [str(ffmpeg_exe), "-y", *pre_trim, "-i", str(input_path), *post_trim]

    if mode == "trim":
        if use_stream_copy:
            cmd.extend(["-c", "copy", "-avoid_negative_ts", "make_zero"])
            if output_path.suffix.lower() in (".mp4", ".mov", ".m4a", ".m4v"):
                cmd.extend(["-movflags", "+faststart"])
        elif is_audio_src:
            cmd.append("-vn")
            af = _build_audio_filters(effects, eff_duration, normalize_lufs=normalize_lufs, target_lufs=target_lufs)
            if af:
                cmd.extend(["-af", ",".join(af)])
            out_ext = output_path.suffix.lstrip(".").lower() or audio_format
            cmd.extend(_audio_codec_args(out_ext, audio_bitrate))
        else:
            vf = _build_video_filters(effects, eff_duration)
            vf.append("scale=trunc(iw/2)*2:trunc(ih/2)*2")
            cmd.extend(["-vf", ",".join(vf), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "fast"])
            if mute_audio:
                cmd.append("-an")
            else:
                af = _build_audio_filters(effects, eff_duration)
                if af:
                    cmd.extend(["-af", ",".join(af)])
                cmd.extend(["-c:a", "aac", "-b:a", "192k"])
            cmd.extend(["-movflags", "+faststart"])
    elif mode == "webm":
        vf = _build_video_filters(effects, eff_duration)
        if vf:
            cmd.extend(["-vf", ",".join(vf)])
        cmd.extend(["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1"])
        if mute_audio:
            cmd.append("-an")
        else:
            af = _build_audio_filters(effects, eff_duration)
            if af:
                cmd.extend(["-af", ",".join(af)])
            cmd.extend(["-c:a", "libopus", "-b:a", "128k"])
    elif mode == "gif":
        fps = max(5, min(30, int(gif_fps)))
        width = max(160, min(1280, int(gif_width)))
        pre_vf = _build_video_filters(effects, eff_duration)
        prefix = (",".join(pre_vf) + ",") if pre_vf else ""
        vf = (
            f"{prefix}fps={fps},scale={width}:-1:flags=lanczos,"
            "split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer"
        )
        cmd.extend(["-vf", vf, "-loop", "0"])
    elif mode in ("extract_audio", "normalize_audio"):
        cmd.append("-vn")
        af = _build_audio_filters(
            effects,
            eff_duration,
            normalize_lufs=(normalize_lufs or mode == "normalize_audio"),
            target_lufs=target_lufs,
        )
        if af:
            cmd.extend(["-af", ",".join(af)])
        cmd.extend(_audio_codec_args(audio_format, audio_bitrate))
    else:
        vf = _build_video_filters(effects, eff_duration)
        if vf:
            cmd.extend(["-vf", ",".join(vf)])
        cmd.extend(["-c:v", "libx264", "-crf", "22", "-preset", "fast"])
        if mute_audio:
            cmd.append("-an")
        else:
            af = _build_audio_filters(effects, eff_duration)
            if af:
                cmd.extend(["-af", ",".join(af)])
            cmd.extend(["-c:a", "aac", "-b:a", "192k"])

    if strip_metadata:
        cmd.extend(["-map_metadata", "-1"])
    cmd.append(str(output_path))
    return cmd


def _format_ts(sec: float) -> str:
    sec = max(0.0, sec)
    m, s = divmod(sec, 60.0)
    h, m = divmod(int(m), 60)
    if h > 0:
        return f"{h}:{m:02d}:{s:05.2f}"
    return f"{m}:{s:05.2f}"


def generate_media_preview(
    *,
    ffmpeg_exe: Path,
    ffprobe_exe: Path | None,
    src_path: Path,
    preview_dir: Path,
    options: dict[str, Any],
    full_clip: bool = False,
) -> dict[str, Any]:
    """Render a quick browser-playable preview clip (audio or video) for side-by-side comparison."""
    if not src_path.is_file():
        raise FileNotFoundError(f"Media file not found: {src_path}")

    info = probe_media_info(ffprobe_exe, src_path)
    src_dur = float(info.get("duration") or 0.0)
    is_audio_src = src_path.suffix.lower() in _AUDIO_ONLY_EXTS or not info.get("hasVideo")

    mode = str(options.get("mode", "target_mb"))
    if is_audio_src and mode in ("target_mb", "webm", "gif"):
        mode = "extract_audio"
    if mode in ("extract_audio", "normalize_audio") and info.get("hasVideo") and not info.get("hasAudio"):
        raise ValueError(f"'{src_path.name}' has no audio track to extract or process.")

    trim_start = str(options.get("trimStart", ""))
    trim_end = str(options.get("trimEnd", ""))
    trim_action = (
        "remove"
        if (mode == "trim" and str(options.get("trimAction", "keep")).lower().strip() == "remove")
        else "keep"
    )
    safe_start, safe_end, full_eff_raw = _resolve_trim_bounds(
        src_dur, trim_start, trim_end, src_path.name, trim_action=trim_action
    )

    start_sec = parse_timestamp_seconds(safe_start) if safe_start else 0.0
    end_sec = parse_timestamp_seconds(safe_end) if safe_end else src_dur
    if end_sec <= start_sec and src_dur > start_sec:
        end_sec = src_dur
    full_eff_dur = max(0.5, full_eff_raw if full_eff_raw > 0 else (src_dur or 10.0))

    is_audio_out = is_audio_src or mode in ("extract_audio", "normalize_audio")
    max_preview = (
        (600.0 if is_audio_out else 120.0)
        if full_clip
        else (15.0 if is_audio_out else 10.0)
    )
    if trim_action == "remove" and (safe_start or safe_end):
        is_partial = False
        clip_dur = full_eff_dur
        p_start_ts = safe_start
        p_end_ts = safe_end
    else:
        is_partial = full_eff_dur > max_preview + 0.25
        clip_dur = min(full_eff_dur, max_preview)
        p_start_ts = _format_ts(start_sec) if start_sec > 0.01 else ""
        p_end_ts = _format_ts(start_sec + clip_dur) if (is_partial or safe_end) else ""

    audio_format = str(options.get("audioFormat", "mp3")).lower()
    requested_bitrate = str(options.get("audioBitrate", "auto"))
    resolved_bitrate = resolve_audio_bitrate(requested_bitrate, info, audio_format)
    normalize_lufs = bool(options.get("normalizeLufs", False))
    target_lufs = float(options.get("targetLufs", -14.0))
    strip_metadata = bool(options.get("stripMetadata", False))
    target_mb = float(options.get("targetMb", 9.5))
    lossless = bool(options.get("lossless", False))
    gif_fps = int(options.get("gifFps", 15))
    gif_width = int(options.get("gifWidth", 540))
    src_has_audio = bool(info.get("hasAudio")) if (info.get("hasVideo") or src_dur > 0) else True

    if is_audio_out:
        out_ext = audio_format if mode in ("extract_audio", "normalize_audio") else src_path.suffix.lstrip(".").lower() or "mp3"
        if out_ext not in ("mp3", "wav", "flac", "ogg", "opus", "m4a"):
            out_ext = "mp3"
    elif mode == "gif":
        out_ext = "gif"
    elif mode == "webm":
        out_ext = "webm"
    else:
        out_ext = "mp4"

    preview_dir.mkdir(parents=True, exist_ok=True)
    try:
        existing = sorted(preview_dir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in existing[28:]:
            stale.unlink(missing_ok=True)
    except OSError:
        pass

    sig_payload = json.dumps(
        {
            "src": str(src_path),
            "mtime": src_path.stat().st_mtime_ns,
            "mode": mode,
            "opts": options,
            "resolvedBitrate": resolved_bitrate,
            "full": full_clip,
            "p_start": p_start_ts,
            "p_end": p_end_ts,
        },
        sort_keys=True,
    )
    digest = hashlib.sha256(sig_payload.encode("utf-8")).hexdigest()[:14]
    out_file = preview_dir / f"mprev_{os.getpid()}_{digest}.{out_ext}"

    if not out_file.is_file():
        if mode == "target_mb" and not is_audio_out:
            # Proportioned MB budget for the preview clip length so quality matches full encode accurately
            scaled_mb = max(0.35, target_mb * (clip_dur / max(1.0, full_eff_dur)))
            with tempfile.TemporaryDirectory(dir=str(preview_dir), prefix="mp2p_") as tmp2p:
                compress_to_target_mb(
                    ffmpeg_exe=ffmpeg_exe,
                    ffprobe_exe=ffprobe_exe,
                    input_path=src_path,
                    output_path=out_file,
                    target_mb=scaled_mb,
                    temp_dir=Path(tmp2p),
                    trim_start=p_start_ts,
                    trim_end=p_end_ts,
                    strip_metadata=strip_metadata,
                    effects=options,
                )
        else:
            cmd = build_video_forge_command(
                ffmpeg_exe=ffmpeg_exe,
                input_path=src_path,
                output_path=out_file,
                mode=mode,
                trim_start=p_start_ts,
                trim_end=p_end_ts,
                trim_action=trim_action,
                lossless=lossless,
                gif_fps=gif_fps,
                gif_width=gif_width,
                audio_format=audio_format,
                audio_bitrate=resolved_bitrate,
                normalize_lufs=normalize_lufs,
                target_lufs=target_lufs,
                strip_metadata=strip_metadata,
                effects=options,
                eff_duration=clip_dur,
                has_audio=src_has_audio,
            )
            _run_ffmpeg_cmd(cmd, cwd=preview_dir)

    size_bytes = out_file.stat().st_size if out_file.is_file() else 0
    scale_ratio = (full_eff_dur / max(0.5, clip_dur)) if is_partial else 1.0
    est_full_bytes = int(size_bytes * scale_ratio)
    speed = _clamp_speed(options.get("speed", 1.0))

    return {
        "previewPath": str(out_file),
        "sizeBytes": size_bytes,
        "sizeText": format_bytes(size_bytes),
        "estFullBytes": est_full_bytes,
        "estFullSizeText": format_bytes(est_full_bytes),
        "durationSec": round(clip_dur / speed, 2),
        "clipDurationSec": round(full_eff_dur / speed, 2),
        "sourceDurationSec": round(src_dur, 2),
        "appliedBitrate": resolved_bitrate if is_audio_out else "",
        "isPartial": is_partial,
        "format": out_ext,
        "isAudio": is_audio_out,
    }


def run_batch_media_forge(
    ctx: JobContext,
    *,
    ffmpeg_exe: Path,
    ffprobe_exe: Path | None,
    files: list[str],
    output_dir: Path,
    temp_root: Path,
    options: dict[str, Any],
    overwrite: bool = False,
) -> list[str]:
    """Process a batch of video/audio files via FFmpeg safely across drives, Unicode paths, and naming rules."""
    valid_paths = [Path(f) for f in files if Path(f).is_file()]
    if not valid_paths:
        raise ValueError("No valid video or audio files provided")

    mode = str(options.get("mode", "target_mb"))
    target_mb = float(options.get("targetMb", 9.5))
    trim_start = str(options.get("trimStart", ""))
    trim_end = str(options.get("trimEnd", ""))
    trim_action = (
        "remove"
        if (mode == "trim" and str(options.get("trimAction", "keep")).lower().strip() == "remove")
        else "keep"
    )
    validate_trim_range(trim_start, trim_end)

    lossless = bool(options.get("lossless", False))
    gif_fps = int(options.get("gifFps", 15))
    gif_width = int(options.get("gifWidth", 540))
    audio_format = str(options.get("audioFormat", "mp3")).lower()
    audio_bitrate = str(options.get("audioBitrate", "auto"))
    normalize_lufs = bool(options.get("normalizeLufs", False))
    target_lufs = float(options.get("targetLufs", -14.0))
    strip_metadata = bool(options.get("stripMetadata", False))
    preserve_tree = bool(options.get("preserveTree", True))
    name_pattern = str(options.get("namePattern", "{name}") or "{name}")
    start_index = int(options.get("startIndex", 1) or 1)
    common = find_common_root(valid_paths) if preserve_tree else None

    ext_map = {
        "target_mb": "mp4",
        "trim": "mp4",
        "webm": "webm",
        "gif": "gif",
        "extract_audio": audio_format,
        "normalize_audio": audio_format,
    }
    out_ext = ext_map.get(mode, "mp4")

    output_dir.mkdir(parents=True, exist_ok=True)
    temp_root.mkdir(parents=True, exist_ok=True)
    outputs: list[str] = []
    output_map: dict[str, str] = {}
    total = len(valid_paths)

    with tempfile.TemporaryDirectory(dir=str(temp_root), prefix="forge_av_") as staging:
        stage_dir = Path(staging)
        for idx, src in enumerate(valid_paths):
            if ctx.is_cancelled:
                break
            if mode in ("target_mb", "webm", "gif") and src.suffix.lower() in _AUDIO_ONLY_EXTS:
                raise ValueError(
                    f"'{src.name}' is an audio-only file - switch Conversion Mode to Audio or Trim."
                )

            pct_start = (idx / total) * 100.0
            pct_end = ((idx + 1) / total) * 100.0
            ctx.update(progress=pct_start, stage=f"Processing {idx + 1}/{total}: {src.name}")

            effective_copy = lossless and (trim_action != "remove") and not _has_media_effects(options)
            suffix = (
                src.suffix.lstrip(".")
                if mode == "trim" and src.suffix and (effective_copy or src.suffix.lower() in _AUDIO_ONLY_EXTS)
                else out_ext
            )
            out_name = render_batch_filename(
                src,
                ext=suffix,
                index=idx,
                total=total,
                pattern=name_pattern,
                start_index=start_index,
                mode=mode,
            )
            staged_out = stage_dir / f"{idx:05d}_{out_name}"

            rel_parent = Path(".")
            if common is not None:
                try:
                    rel_parent = src.parent.relative_to(common)
                except ValueError:
                    rel_parent = Path(".")

            if mode == "target_mb":
                compress_to_target_mb(
                    ffmpeg_exe=ffmpeg_exe,
                    ffprobe_exe=ffprobe_exe,
                    input_path=src,
                    output_path=staged_out,
                    target_mb=target_mb,
                    temp_dir=stage_dir,
                    trim_start=trim_start,
                    trim_end=trim_end,
                    strip_metadata=strip_metadata,
                    effects=options,
                    ctx=ctx,
                    progress_base=pct_start,
                    progress_end=pct_end,
                )
            else:
                src_info = probe_media_info(ffprobe_exe, src)
                if mode in ("extract_audio", "normalize_audio") and src_info.get("hasVideo") and not src_info.get("hasAudio"):
                    raise ValueError(f"'{src.name}' has no audio track to extract or process.")
                raw_dur = float(src_info.get("duration") or 0.0)
                safe_start, safe_end, eff_dur = _resolve_trim_bounds(
                    raw_dur, trim_start, trim_end, src.name, trim_action=trim_action
                )
                resolved_br = resolve_audio_bitrate(audio_bitrate, src_info, audio_format)
                src_has_audio = bool(src_info.get("hasAudio")) if (src_info.get("hasVideo") or raw_dur > 0) else True
                cmd = build_video_forge_command(
                    ffmpeg_exe=ffmpeg_exe,
                    input_path=src,
                    output_path=staged_out,
                    mode=mode,
                    trim_start=safe_start,
                    trim_end=safe_end,
                    trim_action=trim_action,
                    lossless=lossless,
                    gif_fps=gif_fps,
                    gif_width=gif_width,
                    audio_format=audio_format,
                    audio_bitrate=resolved_br,
                    normalize_lufs=normalize_lufs,
                    target_lufs=target_lufs,
                    strip_metadata=strip_metadata,
                    effects=options,
                    eff_duration=eff_dur,
                    has_audio=src_has_audio,
                )
                speed = _clamp_speed(options.get("speed", 1.0))
                _run_ffmpeg_cmd(
                    cmd,
                    ctx,
                    cwd=stage_dir,
                    duration_sec=(eff_dur / speed) if eff_dur > 0 else 0.0,
                    progress_start=pct_start,
                    progress_end=pct_end,
                    stage_label=f"Processing {idx + 1}/{total}: {src.name}",
                )

            if ctx.is_cancelled:
                break

            final_path = safe_move(staged_out, output_dir / rel_parent / out_name, overwrite=overwrite)
            outputs.append(str(final_path))
            output_map[str(src.resolve())] = str(final_path)
            ctx.update(progress=pct_end, output_paths=outputs, meta_patch={"outputMap": dict(output_map)})

    return outputs
