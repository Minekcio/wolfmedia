"""Tests for yt-dlp, FFmpeg, and Pillow Batch Forge engines."""

from __future__ import annotations

from pathlib import Path

from PIL import Image

from wolfmedia_app.core.media_detect import classify_local_file
from wolfmedia_app.core.naming import render_batch_filename
from wolfmedia_app.core.queue_manager import JobContext, QueueManager
from wolfmedia_app.engines.ffmpeg_engine import (
    build_video_forge_command,
    calculate_target_video_bitrate_kbps,
    compress_to_target_mb,
    effective_trim_duration,
    probe_media_info,
    resolve_audio_bitrate,
    validate_trim_range,
)
from wolfmedia_app.engines.image_engine import generate_ab_preview, run_batch_image_forge
from wolfmedia_app.engines.image_grab import _parse_html_og_image, is_direct_image_url
from wolfmedia_app.engines.ytdlp_engine import (
    _detect_video_codec_family,
    _estimate_format_bytes,
    _resolve_flat_entry_url,
    build_download_args,
    build_inspect_args,
    has_playlist_context,
    is_pure_playlist_url,
    parse_progress_line,
)


def test_ytdlp_args_and_progress_parsing(tmp_path: Path) -> None:
    ytdlp = tmp_path / "yt-dlp.exe"
    ffmpeg = tmp_path / "ffmpeg.exe"
    ffmpeg.write_bytes(b"")

    inspect_cmd = build_inspect_args(ytdlp, "https://example.com/v/1", cookies_browser="edge")
    assert "--cookies-from-browser" in inspect_cmd
    assert "edge" in inspect_cmd

    dl_cmd = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=ffmpeg,
        url="https://example.com/v/1",
        output_template=tmp_path / "out.%(ext)s",
        preset="best",
        trim_start="0:10",
        trim_end="0:45",
        cookies_browser="chrome",
        sponsorblock=True,
        subtitles=True,
    )
    assert "--download-sections" in dl_cmd
    assert "*0:10-0:45" in dl_cmd
    assert "--force-keyframes-at-cuts" not in dl_cmd
    assert "--concurrent-fragments" in dl_cmd
    assert "--sponsorblock-remove" in dl_cmd
    assert "--embed-subs" in dl_cmd
    assert "chrome" in dl_cmd

    gx_cmd = build_inspect_args(ytdlp, "https://example.com/v/2", cookies_browser="opera_gx")
    assert "--cookies-from-browser" in gx_cmd
    assert any("Opera GX Stable" in part or part == "opera" for part in gx_cmd)

    pct, speed, eta = parse_progress_line("[download]  47.5% of 42.10MiB at  5.40MiB/s ETA 00:04")
    assert pct == 47.5
    assert speed == "5.40MiB/s"
    assert eta == "00:04"


def test_ffmpeg_bitrate_and_command_builders(tmp_path: Path) -> None:
    kbps_10mb = calculate_target_video_bitrate_kbps(target_mb=9.5, duration_sec=60.0, audio_kbps=96)
    assert 1000 <= kbps_10mb <= 1400

    ffmpeg = tmp_path / "ffmpeg.exe"
    inp = tmp_path / "Żółć klip.mp4"
    out = tmp_path / "out.gif"

    gif_cmd = build_video_forge_command(
        ffmpeg_exe=ffmpeg,
        input_path=inp,
        output_path=out,
        mode="gif",
        gif_fps=15,
        gif_width=480,
    )
    assert "palettegen" in " ".join(gif_cmd)
    assert "fps=15" in " ".join(gif_cmd)

    lufs_cmd = build_video_forge_command(
        ffmpeg_exe=ffmpeg,
        input_path=inp,
        output_path=tmp_path / "norm.mp3",
        mode="normalize_audio",
        audio_format="mp3",
        target_lufs=-14.0,
    )
    assert any("loudnorm=I=-14.0" in part for part in lufs_cmd)

    trim_cmd = build_video_forge_command(
        ffmpeg_exe=ffmpeg,
        input_path=inp,
        output_path=tmp_path / "cut.mp4",
        mode="trim",
        trim_start="0:05",
        trim_end="0:20",
        lossless=True,
    )
    assert "-c" in trim_cmd and "copy" in trim_cmd


def test_image_ab_preview_and_batch_preserves_polish_tree(tmp_path: Path) -> None:
    src_root = tmp_path / "Wejście" / "Tekstury Żółć"
    nested = src_root / "Postać Holo"
    nested.mkdir(parents=True)

    img1 = src_root / "tło_1.png"
    img2 = nested / "ikona_2.png"
    Image.new("RGB", (640, 480), color=(209, 73, 91)).save(img1, format="PNG")
    Image.new("RGBA", (320, 320), color=(230, 194, 122, 255)).save(img2, format="PNG")

    preview = generate_ab_preview(
        img1,
        {"format": "webp", "quality": 80, "resizeMode": "max_side", "maxSide": 320, "stripExif": True},
        tmp_path / "previews",
    )
    assert Path(preview["afterPath"]).is_file()
    assert preview["beforeDimensions"] == "640×480"
    assert preview["afterDimensions"] == "320×240"

    qm = QueueManager()
    ctx = JobContext(qm, "test-job")
    out_dir = tmp_path / "Wyjście"
    outputs = run_batch_image_forge(
        ctx,
        files=[str(img1), str(img2)],
        output_dir=out_dir,
        temp_root=tmp_path / "temp",
        options={
            "format": "webp",
            "quality": 85,
            "resizeMode": "none",
            "stripExif": True,
            "preserveTree": True,
            "namePattern": "{name}_opt",
        },
    )
    assert len(outputs) == 2
    assert (out_dir / "tło_1_opt.webp").is_file()
    assert (out_dir / "Postać Holo" / "ikona_2_opt.webp").is_file()


def test_batch_naming_tokens_and_collision_guard(tmp_path: Path) -> None:
    src = tmp_path / "Wakacje 2026" / "zdjęcie.png"
    assert (
        render_batch_filename(
            src,
            ext="webp",
            index=0,
            total=10,
            pattern="{folder}_{index}",
            start_index=5,
            today="2026-12-27",
        )
        == "Wakacje 2026_005.webp"
    )
    # Static pattern on a multi-file batch auto-appends _{index} to avoid clobbering
    assert (
        render_batch_filename(
            src,
            ext="mp4",
            index=2,
            total=15,
            pattern="klip_pack",
            start_index=1,
            mode="target_mb",
        )
        == "klip_pack_003.mp4"
    )
    # 1000+ batch dynamically uses 4-digit padding
    assert (
        render_batch_filename(
            src,
            ext="webp",
            index=0,
            total=1200,
            pattern="tex_{index}",
            start_index=1,
        )
        == "tex_0001.webp"
    )
    # Dimensions and date tokens
    assert (
        render_batch_filename(
            src,
            ext="jpg",
            index=0,
            total=1,
            pattern="{date}_{name}_{dims}",
            dimensions=(1600, 900),
            today="2026-12-27",
        )
        == "2026-12-27_zdjęcie_1600x900.jpg"
    )


def test_trim_validation_and_effective_duration(tmp_path: Path) -> None:
    import subprocess

    from wolfmedia_app.engines.ffmpeg_engine import (
        _resolve_trim_bounds,
        generate_media_preview,
        parse_timestamp_seconds,
    )

    validate_trim_range("0:10", "0:45")
    validate_trim_range("0:03.42", "0:03.85")
    validate_trim_range("1:40,27", "1:43,38")
    assert round(parse_timestamp_seconds("1:40,27"), 2) == 100.27
    assert round(effective_trim_duration(300.0, "0:03.42", "0:05.92"), 2) == 2.5
    assert effective_trim_duration(300.0, "0:10", "0:40") == 30.0
    assert effective_trim_duration(300.0, "1:00", "") == 240.0
    assert round(effective_trim_duration(107.2, "1:40.27", "1:43.38", trim_action="remove"), 2) == 104.09

    for bad_s, bad_e in (("2:00", "1:00"), ("abc", "0:10"), ("0:05", "xyz"), ("-5", "0:10"), ("1:2:3:4", "2:00")):
        try:
            validate_trim_range(bad_s, bad_e)
            raise AssertionError(f"Expected ValueError for ({bad_s!r}, {bad_e!r})")
        except ValueError:
            pass

    # Cannot cut out the entire clip
    try:
        _resolve_trim_bounds(10.0, "0:00", "0:10", "clip.mp4", trim_action="remove")
        raise AssertionError("Expected ValueError when removing entire clip")
    except ValueError:
        pass

    # Verify hybrid frame-accurate seek arguments (never input-side -to!)
    ff = tmp_path / "ffmpeg.exe"
    exact_cmd = build_video_forge_command(
        ffmpeg_exe=ff,
        input_path=tmp_path / "in.mp4",
        output_path=tmp_path / "out.mp4",
        mode="trim",
        trim_start="1:40,27",
        trim_end="1:43,38",
        lossless=False,
    )
    i_idx = exact_cmd.index("-i")
    assert "-to" not in exact_cmd[:i_idx]
    assert "-ss" in exact_cmd[:i_idx] and "-ss" in exact_cmd[i_idx:]
    assert "-t" in exact_cmd[i_idx:]
    assert exact_cmd[exact_cmd.index("-t") + 1] == "3.110"

    # Speed scaling scales output -t accurately
    speed_cmd = build_video_forge_command(
        ffmpeg_exe=ff,
        input_path=tmp_path / "in.mp4",
        output_path=tmp_path / "out.mp4",
        mode="trim",
        trim_start="0:10",
        trim_end="0:20",
        lossless=False,
        effects={"speed": 2.0},
    )
    assert speed_cmd[speed_cmd.index("-t") + 1] == "5.000"

    # Middle cut-out builds valid filter_complex concat (both with audio and silent video)
    rm_cmd = build_video_forge_command(
        ffmpeg_exe=ff,
        input_path=tmp_path / "in.mp4",
        output_path=tmp_path / "out.mp4",
        mode="trim",
        trim_start="0:10",
        trim_end="0:20",
        trim_action="remove",
        has_audio=True,
    )
    assert "-filter_complex" in rm_cmd
    assert "concat=n=2:v=1:a=1" in rm_cmd[rm_cmd.index("-filter_complex") + 1]

    rm_silent = build_video_forge_command(
        ffmpeg_exe=ff,
        input_path=tmp_path / "in.mp4",
        output_path=tmp_path / "out.mp4",
        mode="trim",
        trim_start="0:10",
        trim_end="0:20",
        trim_action="remove",
        has_audio=False,
    )
    assert "concat=n=2:v=1:a=0" in rm_silent[rm_silent.index("-filter_complex") + 1]
    assert "-an" in rm_silent

    # Real FFmpeg end-to-end frame-accuracy test (Keep + Remove middle + Silent video + Audio-only)
    local_ff = Path(__file__).resolve().parents[1] / "WolfMedia" / "Data" / "tools" / "ffmpeg.exe"
    local_fp = Path(__file__).resolve().parents[1] / "WolfMedia" / "Data" / "tools" / "ffprobe.exe"
    if local_ff.is_file() and local_fp.is_file():
        src_av = tmp_path / "src_24fps.mp4"
        subprocess.run(
            [
                str(local_ff), "-y",
                "-f", "lavfi", "-i", "testsrc2=size=160x120:rate=24:duration=12.0",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12.0",
                "-c:v", "libx264", "-preset", "ultrafast", "-g", "96", "-keyint_min", "96", "-sc_threshold", "0",
                "-c:a", "aac", "-b:a", "128k",
                str(src_av),
            ],
            capture_output=True,
            check=True,
        )

        # 1. Exact keep [6.27s .. 9.38s] = 3.11s (must be within +/- 0.1s, NOT keyframe-snapped 4s!)
        out_keep = tmp_path / "keep_exact.mp4"
        cmd_k = build_video_forge_command(
            ffmpeg_exe=local_ff,
            input_path=src_av,
            output_path=out_keep,
            mode="trim",
            trim_start="0:06.27",
            trim_end="0:09.38",
            lossless=False,
            has_audio=True,
        )
        subprocess.run(cmd_k, capture_output=True, check=True)
        k_info = probe_media_info(local_fp, out_keep)
        assert 3.00 <= k_info["duration"] <= 3.22, f"Expected ~3.11s exact trim, got {k_info['duration']}s"

        # 2. Exact cut-out middle [3.00s .. 7.00s] from 12.0s => ~8.0s
        out_rm = tmp_path / "remove_mid.mp4"
        cmd_r = build_video_forge_command(
            ffmpeg_exe=local_ff,
            input_path=src_av,
            output_path=out_rm,
            mode="trim",
            trim_start="0:03.00",
            trim_end="0:07.00",
            trim_action="remove",
            has_audio=True,
        )
        subprocess.run(cmd_r, capture_output=True, check=True)
        r_info = probe_media_info(local_fp, out_rm)
        assert 7.85 <= r_info["duration"] <= 8.15, f"Expected ~8.0s after middle cutout, got {r_info['duration']}s"
        assert r_info["hasVideo"] and r_info["hasAudio"]

        # 3. Preview generation for cut-out works cleanly
        prev_rm = generate_media_preview(
            ffmpeg_exe=local_ff,
            ffprobe_exe=local_fp,
            src_path=src_av,
            preview_dir=tmp_path / "prev_rm",
            options={"mode": "trim", "trimStart": "0:03.00", "trimEnd": "0:07.00", "trimAction": "remove"},
        )
        assert Path(prev_rm["previewPath"]).is_file()
        assert 7.8 <= prev_rm["durationSec"] <= 8.2

        # 4. Silent video middle cut-out succeeds without audio stream
        src_silent = tmp_path / "silent_10s.mp4"
        subprocess.run(
            [
                str(local_ff), "-y",
                "-f", "lavfi", "-i", "color=c=black:s=160x120:r=24:d=10.0",
                "-c:v", "libx264", "-preset", "ultrafast",
                str(src_silent),
            ],
            capture_output=True,
            check=True,
        )
        out_silent = tmp_path / "silent_rm.mp4"
        cmd_s = build_video_forge_command(
            ffmpeg_exe=local_ff,
            input_path=src_silent,
            output_path=out_silent,
            mode="trim",
            trim_start="0:02.00",
            trim_end="0:05.00",
            trim_action="remove",
            has_audio=False,
        )
        subprocess.run(cmd_s, capture_output=True, check=True)
        s_info = probe_media_info(local_fp, out_silent)
        assert 6.85 <= s_info["duration"] <= 7.15
        assert s_info["hasVideo"] and not s_info["hasAudio"]

        # 5. Audio-only middle cut-out succeeds
        src_aud = tmp_path / "tone_10s.mp3"
        subprocess.run(
            [str(local_ff), "-y", "-f", "lavfi", "-i", "sine=frequency=440:d=10.0", "-c:a", "libmp3lame", str(src_aud)],
            capture_output=True,
            check=True,
        )
        out_aud = tmp_path / "tone_rm.mp3"
        cmd_a = build_video_forge_command(
            ffmpeg_exe=local_ff,
            input_path=src_aud,
            output_path=out_aud,
            mode="trim",
            trim_start="0:02.00",
            trim_end="0:06.00",
            trim_action="remove",
            has_audio=True,
        )
        subprocess.run(cmd_a, capture_output=True, check=True)
        a_info = probe_media_info(local_fp, out_aud)
        assert 5.85 <= a_info["duration"] <= 6.20
        assert a_info["hasAudio"] and not a_info["hasVideo"]


def test_playlist_helpers_and_multiplatform_args(tmp_path: Path) -> None:
    ytdlp = tmp_path / "yt-dlp.exe"
    assert is_pure_playlist_url("https://www.youtube.com/playlist?list=PL12345") is True
    assert is_pure_playlist_url("https://soundcloud.com/artist/sets/my-mix") is True
    assert is_pure_playlist_url("https://www.youtube.com/watch?v=abc123&list=PL12345") is False
    assert has_playlist_context("https://www.youtube.com/watch?v=abc123&list=PL12345") is True
    assert has_playlist_context("https://x.com/user/status/123456") is False

    assert (
        _resolve_flat_entry_url({"id": "dQw4w9WgXcQ", "ie_key": "Youtube"}, "https://www.youtube.com/playlist?list=PL1")
        == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    )
    assert (
        _resolve_flat_entry_url({"webpage_url": "https://soundcloud.com/a/b"}, "https://soundcloud.com/a/sets/s")
        == "https://soundcloud.com/a/b"
    )

    # Non-YouTube URLs should never receive YouTube-specific extractor args
    ig_cmd = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=None,
        url="https://www.instagram.com/reels/ABC123/",
        output_template="media.%(ext)s",
        fallback_client=True,
    )
    assert "--extractor-args" not in ig_cmd

    yt_cmd = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=None,
        url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        output_template="media.%(ext)s",
        fallback_client=True,
    )
    assert "--extractor-args" in yt_cmd


def test_image_grab_url_detection_and_og_parser() -> None:
    assert is_direct_image_url("https://i.redd.it/sample123.jpg") is True
    assert is_direct_image_url("https://pbs.twimg.com/media/ABC123?format=jpg&name=large") is True
    assert is_direct_image_url("https://example.com/art.webp?w=1920") is True
    assert is_direct_image_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ") is False

    html_doc = (
        '<html><head>'
        '<meta property="og:title" content="Sunset Wallpaper" />'
        '<meta property="og:site_name" content="Gallery" />'
        '<meta property="og:image" content="/assets/sunset.webp" />'
        '</head><body></body></html>'
    )
    parsed = _parse_html_og_image("https://example.com/post/42", html_doc)
    assert parsed is not None
    assert parsed["mediaType"] == "image"
    assert parsed["title"] == "Sunset Wallpaper"
    assert parsed["images"][0]["url"] == "https://example.com/assets/sunset.webp"


def test_ytdlp_size_estimate_and_advanced_args(tmp_path: Path) -> None:
    assert _estimate_format_bytes({"filesize": 123456}, 60.0) == 123456
    assert _estimate_format_bytes({"filesize_approx": 98765}, 60.0) == 98765
    # 800 kbps for 60s == 6,000,000 bytes
    assert _estimate_format_bytes({"tbr": 800}, 60.0) == 6_000_000
    assert _estimate_format_bytes({"abr": 128}, 10.0) == 160_000
    assert _estimate_format_bytes({}, 60.0) == 0

    ytdlp = tmp_path / "yt-dlp.exe"
    vid_cmd = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=None,
        url="https://example.com/watch?v=1",
        output_template="out.%(ext)s",
        advanced={
            "enabled": True,
            "mediaKind": "video",
            "container": "mkv",
            "videoCodec": "h264",
            "maxHeight": 1080,
            "maxFps": 30,
        },
        subtitles=True,
    )
    assert "--merge-output-format" in vid_cmd
    assert vid_cmd[vid_cmd.index("--merge-output-format") + 1] == "mkv"
    fmt_arg = vid_cmd[vid_cmd.index("-f") + 1]
    sort_arg = vid_cmd[vid_cmd.index("-S") + 1]
    assert "res:1080" in sort_arg
    assert "[fps<=30]" in fmt_arg
    assert "[vcodec^=avc1]" in fmt_arg
    assert "--embed-subs" in vid_cmd

    aud_cmd = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=None,
        url="https://example.com/watch?v=2",
        output_template="out.%(ext)s",
        advanced={
            "enabled": True,
            "mediaKind": "audio",
            "audioFormat": "opus",
            "audioBitrate": "192K",
        },
        subtitles=True,
    )
    assert "--audio-format" in aud_cmd
    assert aud_cmd[aud_cmd.index("--audio-format") + 1] == "opus"
    assert aud_cmd[aud_cmd.index("--audio-quality") + 1] == "192K"
    assert "--embed-thumbnail" in aud_cmd
    assert "--embed-subs" not in aud_cmd


def test_media_detect_extensions_and_header_sniff(tmp_path: Path) -> None:
    png_typo = tmp_path / "screen.jpgg"
    Image.new("RGB", (16, 16), color=(10, 20, 30)).save(png_typo, format="PNG")
    assert classify_local_file(png_typo) == ("image", "png")

    mp4_typo = tmp_path / "clip.mp44"
    mp4_typo.write_bytes(b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2")
    assert classify_local_file(mp4_typo) == ("video", "mp4")

    flac_no_ext = tmp_path / "voice_note"
    flac_no_ext.write_bytes(b"fLaC\x00\x00\x00\x22" + b"\x00" * 24)
    assert classify_local_file(flac_no_ext) == ("audio", "flac")

    plain_txt = tmp_path / "readme.txt"
    plain_txt.write_text("not a media file", encoding="utf-8")
    assert classify_local_file(plain_txt) == (None, "")


def test_h265_strip_metadata_and_media_effects_commands(tmp_path: Path) -> None:
    ytdlp = tmp_path / "yt-dlp.exe"
    hevc_cmd = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=None,
        url="https://example.com/watch?v=99",
        output_template="out.%(ext)s",
        strip_metadata=True,
        advanced={
            "enabled": True,
            "mediaKind": "video",
            "container": "avi",
            "videoCodec": "h265",
            "maxHeight": 1080,
            "maxFps": 0,
        },
    )
    assert "--merge-output-format" in hevc_cmd
    assert hevc_cmd[hevc_cmd.index("--merge-output-format") + 1] == "avi"
    assert "hev1" in hevc_cmd[hevc_cmd.index("-f") + 1]
    assert "res:1080" in hevc_cmd[hevc_cmd.index("-S") + 1]
    assert "--postprocessor-args" in hevc_cmd
    assert "ffmpeg_o:-map_metadata -1" in hevc_cmd

    mp3_strip = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=None,
        url="https://example.com/watch?v=100",
        output_template="out.%(ext)s",
        preset="audio_mp3",
        strip_metadata=True,
    )
    assert "--add-metadata" not in mp3_strip
    assert "--embed-thumbnail" not in mp3_strip
    assert "ffmpeg_o:-map_metadata -1" in mp3_strip

    # FFmpeg effects override lossless trim and build valid audio/video filter chains
    ffmpeg = tmp_path / "ffmpeg.exe"
    fx_cmd = build_video_forge_command(
        ffmpeg_exe=ffmpeg,
        input_path=tmp_path / "clip.mp4",
        output_path=tmp_path / "clip_out.mp4",
        mode="trim",
        lossless=True,
        strip_metadata=True,
        eff_duration=20.0,
        effects={
            "rotate": 90,
            "flipH": True,
            "speed": 1.25,
            "fadeInSec": 1.0,
            "fadeOutSec": 1.5,
            "volumeDb": 3.0,
            "eqPreset": "voice",
        },
    )
    assert "copy" not in fx_cmd
    vf_val = fx_cmd[fx_cmd.index("-vf") + 1]
    af_val = fx_cmd[fx_cmd.index("-af") + 1]
    assert "transpose=1" in vf_val and "hflip" in vf_val and "fade=t=in" in vf_val
    assert "atempo=1.2500" in af_val and "volume=+3.0dB" in af_val and "highpass=f=90" in af_val
    assert "-map_metadata" in fx_cmd

    # Image rotation + adjustments via Pillow
    src_img = tmp_path / "portrait.png"
    Image.new("RGB", (400, 200), color=(180, 90, 40)).save(src_img, format="PNG")
    prev = generate_ab_preview(
        src_img,
        {
            "format": "webp",
            "quality": 85,
            "rotate": 90,
            "flipH": True,
            "grayscale": True,
            "brightness": 115,
            "contrast": 110,
            "stripExif": True,
        },
        tmp_path / "ab_fx",
    )
    assert prev["beforeDimensions"] == "400×200"
    assert prev["afterDimensions"] == "200×400"


def test_file_dialog_filters_valid_for_pywebview() -> None:
    import re

    from wolfmedia_app.desktop import get_file_dialog_filters

    # Exact regex used by pywebview.util.parse_file_type
    pywebview_re = re.compile(r"^([\w ]+)\((\*(?:\.(?:\w+|\*))*(?:;\*(?:\.(?:\w+|\*))*)*)\)$")
    for kind in ("all", "image", "video"):
        filters = get_file_dialog_filters(kind)
        assert len(filters) >= 2
        for flt in filters:
            assert pywebview_re.match(flt), f"Invalid pywebview filter: {flt}"
            assert len(flt) <= 105, f"Filter too long (causes Win32 ComboBox tooltip hang): {flt}"
        try:
            from webview.util import parse_file_type  # type: ignore[import-not-found]

            for flt in filters:
                parse_file_type(flt)
        except ImportError:
            pass


def test_all_ytdlp_matrix_and_three_themes(tmp_path: Path) -> None:
    from wolfmedia_app.core.win_chrome import normalize_theme_id

    assert normalize_theme_id("crimson-wheat") == "crimson-wheat"
    assert normalize_theme_id("wms-amber") == "wms-amber"
    assert normalize_theme_id("midnight-violet") == "midnight-violet"
    assert normalize_theme_id("unknown") == "crimson-wheat"

    ytdlp = tmp_path / "yt-dlp.exe"
    for container in ("mp4", "mkv", "webm", "mov", "avi", "flv"):
        for codec in ("auto", "h264", "h265", "vp9", "av1"):
            cmd = build_download_args(
                ytdlp_exe=ytdlp,
                ffmpeg_exe=None,
                url="https://example.com/watch?v=1",
                output_template="out.%(ext)s",
                advanced={
                    "enabled": True,
                    "mediaKind": "video",
                    "container": container,
                    "videoCodec": codec,
                    "maxHeight": 2160,
                    "maxFps": 60,
                },
            )
            fmt = cmd[cmd.index("-f") + 1]
            assert "~=" not in fmt, f"Unsafe regex in yt-dlp selector: {fmt}"
            assert "-S" in cmd

    for afmt in ("mp3", "flac", "wav", "opus", "m4a", "aac", "vorbis"):
        cmd = build_download_args(
            ytdlp_exe=ytdlp,
            ffmpeg_exe=None,
            url="https://example.com/watch?v=1",
            output_template="out.%(ext)s",
            advanced={
                "enabled": True,
                "mediaKind": "audio",
                "audioFormat": afmt,
                "audioBitrate": "192K",
            },
        )
        assert "--audio-format" in cmd
        assert cmd[cmd.index("--audio-format") + 1] == afmt


def test_codec_family_detection_and_enhance_defaults() -> None:
    from wolfmedia_app.engines.enhance_engine import OPT_IN_MODELS

    assert _detect_video_codec_family("avc1.640028") == "h264"
    assert _detect_video_codec_family("h264") == "h264"
    assert _detect_video_codec_family("hev1.1.6.L93.B0") == "h265"
    assert _detect_video_codec_family("hvc1.1.6.L120.90") == "h265"
    assert _detect_video_codec_family("vp09.00.31.08") == "vp9"
    assert _detect_video_codec_family("av01.0.05M.08") == "av1"
    assert _detect_video_codec_family("none") == ""
    assert _detect_video_codec_family("") == ""

    upscaler = next(m for m in OPT_IN_MODELS if m["id"] == "realesrgan-vulkan")
    assert upscaler["modes"][0]["id"] == "realesrgan-x4plus"


def test_smart_audio_bitrate_and_tiff_preview_and_2pass_regression(tmp_path: Path) -> None:
    import subprocess

    # 1. Smart 'auto' audio bitrate avoids bloating lossy sources while keeping lossless high
    assert resolve_audio_bitrate("auto", {"audioBitrateKbps": 162, "audioLossless": False}, "mp3") == "160k"
    assert resolve_audio_bitrate("auto", {"audioBitrateKbps": 128, "audioLossless": False}, "mp3") == "128k"
    assert resolve_audio_bitrate("auto", {"audioBitrateKbps": 950, "audioLossless": True}, "mp3") == "320k"
    assert resolve_audio_bitrate("auto", {"audioBitrateKbps": 950, "audioLossless": True}, "opus") == "256k"
    assert resolve_audio_bitrate("320k", {"audioBitrateKbps": 128, "audioLossless": False}, "mp3") == "320k"
    assert resolve_audio_bitrate("320k", {"audioBitrateKbps": 128, "audioLossless": False}, "opus") == "256k"

    # 2. TIFF A/B preview produces a browser-displayable PNG display copy while keeping real TIFF byte count
    src_img = tmp_path / "photo.png"
    Image.new("RGB", (128, 96), color=(140, 60, 80)).save(src_img, format="PNG")
    tiff_prev = generate_ab_preview(
        src_img,
        {"format": "tiff", "quality": 90, "resizeMode": "none", "stripExif": True},
        tmp_path / "ab_tiff",
    )
    assert tiff_prev["format"] == "tiff"
    assert Path(tiff_prev["afterPath"]).suffix.lower() == ".png"
    assert tiff_prev["afterBytes"] > 0

    # 3. Live 2-pass target_mb regression test (weightp / pix_fmt parity + trim + silent video)
    local_ff = Path(__file__).resolve().parents[1] / "WolfMedia" / "Data" / "tools" / "ffmpeg.exe"
    local_fp = Path(__file__).resolve().parents[1] / "WolfMedia" / "Data" / "tools" / "ffprobe.exe"
    if local_ff.is_file():
        v_src = tmp_path / "looped.mp4"
        subprocess.run(
            [
                str(local_ff),
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=480x480:r=25:d=7.57",
                "-f",
                "lavfi",
                "-i",
                "sine=f=440:d=7.57",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                str(v_src),
            ],
            capture_output=True,
            check=True,
        )
        out_mp4 = tmp_path / "compressed.mp4"
        compress_to_target_mb(
            ffmpeg_exe=local_ff,
            ffprobe_exe=local_fp if local_fp.is_file() else None,
            input_path=v_src,
            output_path=out_mp4,
            target_mb=1.2,
            temp_dir=tmp_path,
            trim_start="0:00.56",
            trim_end="0:07.16",
            strip_metadata=True,
        )
        assert out_mp4.is_file()
        assert out_mp4.stat().st_size > 1024
        if local_fp.is_file():
            info = probe_media_info(local_fp, out_mp4)
            assert 6.0 <= info["duration"] <= 7.0
            assert info["hasVideo"] is True
            assert info["hasAudio"] is True


def test_desktop_edge_case_guards(tmp_path: Path, monkeypatch) -> None:
    import os
    import subprocess
    import threading
    import time

    from wolfmedia_app.core.fs_safe import safe_move
    from wolfmedia_app.engines.ffmpeg_engine import generate_media_preview
    from wolfmedia_app.engines.image_engine import _compute_target_size

    # 1. Image resize upper-bound OOM clamp
    assert _compute_target_size(1920, 1080, {"resizeMode": "exact", "width": 999999, "height": 999999}) == (16384, 16384)
    assert _compute_target_size(20000, 10000, {"resizeMode": "max_side", "maxSide": 999999}) == (16384, 8192)

    # 2. QueueManager.cancel_all cleanly cancels queued & running tasks
    started = threading.Event()
    qm = QueueManager(max_workers=1)

    def _slow_job(ctx: JobContext) -> list[str]:
        started.set()
        for _ in range(50):
            if ctx.is_cancelled:
                return []
            time.sleep(0.02)
        return []

    qm.enqueue(kind="forge_video", title="Slow 1", runner=_slow_job)
    qm.enqueue(kind="forge_video", title="Queued 2", runner=_slow_job)
    assert started.wait(timeout=2.0)
    cancelled_count = qm.cancel_all()
    assert cancelled_count >= 2
    time.sleep(0.1)
    statuses = {j["title"]: j["status"] for j in qm.list_jobs()["jobs"]}
    assert statuses["Slow 1"] == "cancelled"
    assert statuses["Queued 2"] == "cancelled"

    # 3. safe_move falls back to unique filename if overwrite target is locked (PermissionError)
    src_f = tmp_path / "staged.mp4"
    dst_f = tmp_path / "locked.mp4"
    src_f.write_bytes(b"new-video-data")
    dst_f.write_bytes(b"old-locked-data")
    real_replace = os.replace

    def _flaky_replace(s, d):
        if Path(d) == dst_f:
            raise PermissionError("Locked by preview player")
        return real_replace(s, d)

    monkeypatch.setattr(os, "replace", _flaky_replace)
    moved = safe_move(src_f, dst_f, overwrite=True)
    assert moved != dst_f
    assert moved.name == "locked (1).mp4"
    assert moved.read_bytes() == b"new-video-data"

    # 4. Silent video gives clean error on extract_audio
    local_ff = Path(__file__).resolve().parents[1] / "WolfMedia" / "Data" / "tools" / "ffmpeg.exe"
    local_fp = Path(__file__).resolve().parents[1] / "WolfMedia" / "Data" / "tools" / "ffprobe.exe"
    if local_ff.is_file() and local_fp.is_file():
        silent_mp4 = tmp_path / "silent.mp4"
        subprocess.run(
            [str(local_ff), "-y", "-f", "lavfi", "-i", "color=c=black:s=160x160:r=10:d=1", "-c:v", "libx264", str(silent_mp4)],
            capture_output=True,
            check=True,
        )
        try:
            generate_media_preview(
                ffmpeg_exe=local_ff,
                ffprobe_exe=local_fp,
                src_path=silent_mp4,
                preview_dir=tmp_path / "prev",
                options={"mode": "extract_audio", "audioFormat": "mp3"},
            )
            raise AssertionError("Expected ValueError for silent video audio extraction")
        except ValueError as exc:
            assert "no audio track" in str(exc).lower()


def test_gif_webp_and_discord_presets(tmp_path: Path) -> None:
    import io
    import subprocess

    from wolfmedia_app.engines.ffmpeg_engine import convert_video_to_animated
    from wolfmedia_app.engines.image_grab import _convert_image_bytes

    ytdlp = tmp_path / "yt-dlp.exe"

    # 1. Verify yt-dlp args for gif, webp, discord_20, discord_50, and advanced gif/webp
    for preset_id in ("gif", "webp", "discord_10", "discord_20", "discord_50"):
        cmd = build_download_args(
            ytdlp_exe=ytdlp,
            ffmpeg_exe=None,
            url="https://example.com/watch?v=1",
            output_template="media.%(ext)s",
            preset=preset_id,
            subtitles=True,
        )
        assert "--merge-output-format" in cmd
        if preset_id in ("gif", "webp"):
            assert "--write-subs" not in cmd

    adv_gif_cmd = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=None,
        url="https://example.com/watch?v=1",
        output_template="media.%(ext)s",
        advanced={"enabled": True, "mediaKind": "video", "container": "gif", "maxHeight": 480, "maxFps": 12},
    )
    assert "mp4" in adv_gif_cmd

    # 2. Animated WebP -> Animated GIF -> Animated WebP roundtrip via Pillow
    frames = [
        Image.new("RGBA", (64, 64), color=(214, 69, 89, 255)),
        Image.new("RGBA", (64, 64), color=(232, 196, 124, 255)),
        Image.new("RGBA", (64, 64), color=(139, 92, 246, 255)),
    ]
    webp_buf = io.BytesIO()
    frames[0].save(webp_buf, format="WEBP", save_all=True, append_images=frames[1:], duration=80, loop=0)
    webp_bytes = webp_buf.getvalue()

    gif_bytes, gif_ext = _convert_image_bytes(webp_bytes, "webp", "gif")
    assert gif_ext == "gif"
    with Image.open(io.BytesIO(gif_bytes)) as gif_im:
        assert gif_im.format == "GIF"
        assert getattr(gif_im, "n_frames", 1) == 3

    back_webp_bytes, back_ext = _convert_image_bytes(gif_bytes, "gif", "webp")
    assert back_ext == "webp"
    with Image.open(io.BytesIO(back_webp_bytes)) as webp_im:
        assert webp_im.format == "WEBP"
        assert getattr(webp_im, "n_frames", 1) == 3

    # 3. Real FFmpeg video -> GIF and video -> animated WebP if local ffmpeg is available
    local_ff = Path(__file__).resolve().parents[1] / "WolfMedia" / "Data" / "tools" / "ffmpeg.exe"
    local_fp = Path(__file__).resolve().parents[1] / "WolfMedia" / "Data" / "tools" / "ffprobe.exe"
    if local_ff.is_file() and local_fp.is_file():
        clip = tmp_path / "anim_src.mp4"
        subprocess.run(
            [str(local_ff), "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=160x120:rate=15", "-c:v", "libx264", str(clip)],
            capture_output=True,
            check=True,
        )
        out_gif = tmp_path / "out.gif"
        convert_video_to_animated(
            ffmpeg_exe=local_ff,
            ffprobe_exe=local_fp,
            input_path=clip,
            output_path=out_gif,
            target_format="gif",
            fps=12,
            max_height=120,
        )
        assert out_gif.is_file() and out_gif.stat().st_size > 500
        with Image.open(out_gif) as im_g:
            assert im_g.format == "GIF"
            assert getattr(im_g, "n_frames", 1) >= 8

        out_webp = tmp_path / "out.webp"
        convert_video_to_animated(
            ffmpeg_exe=local_ff,
            ffprobe_exe=local_fp,
            input_path=clip,
            output_path=out_webp,
            target_format="webp",
            fps=12,
            max_height=120,
        )
        assert out_webp.is_file() and out_webp.stat().st_size > 300
        with Image.open(out_webp) as im_w:
            assert im_w.format == "WEBP"
            assert getattr(im_w, "n_frames", 1) >= 8


def test_instagram_twitter_inspect_size_fallbacks(tmp_path: Path, monkeypatch) -> None:
    import json as _json
    import subprocess as _sub

    from wolfmedia_app.engines import ytdlp_engine

    # 1. Instagram Reel JSON with filesize=None, tbr=None, and CDN HEAD returning exact Content-Length
    ig_json = {
        "title": "IG Reel Test",
        "uploader": "creator",
        "extractor_key": "Instagram",
        "duration": 15.0,
        "formats": [
            {
                "format_id": "dash_v1",
                "url": "https://scontent.cdninstagram.com/v/reel_1080.mp4",
                "ext": "mp4",
                "protocol": "https",
                "width": 1080,
                "height": 1920,
                "vcodec": "avc1.64002a",
                "acodec": "mp4a.40.2",
                "filesize": None,
                "tbr": None,
            },
            {
                "format_id": "dash_v2",
                "url": "https://scontent.cdninstagram.com/v/reel_720.mp4",
                "ext": "mp4",
                "protocol": "https",
                "width": 720,
                "height": 1280,
                "vcodec": "avc1.64001f",
                "acodec": "mp4a.40.2",
                "filesize": None,
                "tbr": None,
            },
        ],
    }

    def _fake_run(*_a, **_kw):
        return _sub.CompletedProcess(args=[], returncode=0, stdout=_json.dumps(ig_json), stderr="")

    monkeypatch.setattr(_sub, "run", _fake_run)
    monkeypatch.setattr(ytdlp_engine, "_head_content_length", lambda _u, _h, timeout=3: 4_500_000)

    res = ytdlp_engine.inspect_url(tmp_path / "yt-dlp.exe", "https://www.instagram.com/reels/ABC123/")
    assert res["estBytes"] == 4_500_000
    assert res["qualities"][0]["estBytes"] == 4_500_000
    # Lower tier (720p) also gets realistic non-zero bitrate fallback instead of 0
    assert res["qualities"][2]["estBytes"] > 0

    # 2. Instagram carousel (_type='playlist' with entries) + HEAD unavailable -> bitrate fallback works
    ig_carousel = {
        "_type": "playlist",
        "title": "IG Carousel",
        "extractor_key": "Instagram",
        "entries": [
            {
                "duration": 20.0,
                "formats": [
                    {
                        "url": "https://scontent.cdninstagram.com/v/slide1.m3u8",
                        "ext": "mp4",
                        "protocol": "m3u8_native",
                        "width": 1080,
                        "height": 1920,
                        "vcodec": "avc1",
                        "acodec": "mp4a",
                    }
                ],
            }
        ],
    }

    def _fake_run_carousel(*_a, **_kw):
        return _sub.CompletedProcess(args=[], returncode=0, stdout=_json.dumps(ig_carousel), stderr="")

    monkeypatch.setattr(_sub, "run", _fake_run_carousel)
    monkeypatch.setattr(ytdlp_engine, "_head_content_length", lambda _u, _h, timeout=3: 0)

    res2 = ytdlp_engine.inspect_url(tmp_path / "yt-dlp.exe", "https://www.instagram.com/p/XYZ789/")
    assert res2["duration"] == 20.0
    assert res2["estBytes"] > 5_000_000
    assert res2["qualities"][0]["estBytes"] == res2["estBytes"]

    # 3. Progressive Instagram MP4 with vcodec=None, acodec=None, filesize=None, tbr=None (and HEAD=0)
    ig_null_vcodec = {
        "title": "IG Null VCodec",
        "extractor_key": "Instagram",
        "duration": 0,
        "formats": [
            {
                "url": "https://scontent.cdninstagram.com/v/prog.mp4",
                "ext": "mp4",
                "protocol": "https",
                "width": 720,
                "height": 1280,
                "duration": 12.0,
                "vcodec": None,
                "acodec": None,
                "filesize": None,
                "tbr": None,
            }
        ],
    }

    def _fake_run_null_vcodec(*_a, **_kw):
        return _sub.CompletedProcess(args=[], returncode=0, stdout=_json.dumps(ig_null_vcodec), stderr="")

    monkeypatch.setattr(_sub, "run", _fake_run_null_vcodec)
    res3 = ytdlp_engine.inspect_url(tmp_path / "yt-dlp.exe", "https://www.instagram.com/reel/NULLVC/")
    assert res3["duration"] == 12.0
    assert res3["estBytes"] > 1_000_000
    assert len(res3["qualities"]) == 2
    assert res3["qualities"][1]["height"] == 720
    assert res3["qualities"][1]["estBytes"] > 1_000_000


def test_ytdlp_sort_prioritizes_original_language_over_abr(tmp_path: Path) -> None:
    ytdlp = tmp_path / "yt-dlp.exe"

    # Default MP4 (best and res-capped)
    for selector in ("best", "res:720"):
        cmd = build_download_args(
            ytdlp_exe=ytdlp,
            ffmpeg_exe=None,
            url="https://www.youtube.com/watch?v=-5WcDfKndxU",
            output_template="media.%(ext)s",
            preset="best",
            format_selector=selector,
        )
        sort_val = cmd[cmd.index("-S") + 1]
        assert sort_val.startswith("lang,"), f"Expected lang-first sort for {selector}, got {sort_val}"

    # Discord presets
    for preset_id in ("discord_10", "discord_20", "discord_50"):
        cmd = build_download_args(
            ytdlp_exe=ytdlp,
            ffmpeg_exe=None,
            url="https://www.youtube.com/watch?v=-5WcDfKndxU",
            output_template="media.%(ext)s",
            preset=preset_id,
        )
        sort_val = cmd[cmd.index("-S") + 1]
        assert sort_val.startswith("lang,"), f"Expected lang-first sort for {preset_id}, got {sort_val}"

    # Advanced video mode
    adv_cmd = build_download_args(
        ytdlp_exe=ytdlp,
        ffmpeg_exe=None,
        url="https://www.youtube.com/watch?v=-5WcDfKndxU",
        output_template="media.%(ext)s",
        advanced={
            "enabled": True,
            "mediaKind": "video",
            "container": "mp4",
            "videoCodec": "auto",
            "maxHeight": 1080,
            "maxFps": 60,
        },
    )
    assert adv_cmd[adv_cmd.index("-S") + 1].startswith("lang,")

    # Preview stream selection also prefers original audio over AI auto-dubs
    from wolfmedia_app.engines.ytdlp_engine import _pick_preview_stream

    picked = _pick_preview_stream(
        {
            "formats": [
                {
                    "url": "https://cdn.example/dub.mp4?c=WEB_EMBEDDED_PLAYER",
                    "protocol": "https",
                    "ext": "mp4",
                    "vcodec": "avc1",
                    "acodec": "mp4a",
                    "height": 720,
                    "language_preference": -1,
                },
                {
                    "url": "https://cdn.example/orig.mp4?c=WEB_EMBEDDED_PLAYER",
                    "protocol": "https",
                    "ext": "mp4",
                    "vcodec": "avc1",
                    "acodec": "mp4a",
                    "height": 360,
                    "language_preference": 10,
                },
            ]
        }
    )
    assert picked is not None and "orig.mp4" in picked["url"]



