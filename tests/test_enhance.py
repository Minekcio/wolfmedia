"""Tests for Enhance A/B registry, WAV I/O, and MDX-Net STFT/iSTFT reconstruction."""

from __future__ import annotations

from pathlib import Path

import numpy as np

from wolfmedia_app.core.paths import resolve_paths
from wolfmedia_app.engines.enhance_engine import EnhanceRegistry
from wolfmedia_app.engines.mdx_runner import (
    MDX_HOP_LENGTH,
    MDX_N_FFT,
    _istft_channel,
    _stft_channel,
    read_wav_stereo_float32,
    write_wav_stereo_float32,
)


def test_mdx_wav_io_and_stft_roundtrip(tmp_path: Path) -> None:
    sr = 44100
    t = np.linspace(0, 0.5, int(sr * 0.5), endpoint=False, dtype=np.float32)
    left = (0.4 * np.sin(2 * np.pi * 440.0 * t)).astype(np.float32)
    right = (0.3 * np.sin(2 * np.pi * 880.0 * t)).astype(np.float32)
    stereo = np.stack([left, right], axis=0)

    wav_file = tmp_path / "test_tone.wav"
    write_wav_stereo_float32(wav_file, stereo, sr)
    loaded, loaded_sr = read_wav_stereo_float32(wav_file)
    assert loaded_sr == sr
    assert loaded.shape == stereo.shape
    assert float(np.max(np.abs(loaded - stereo))) < 1e-3

    # Verify STFT -> iSTFT exact reconstruction
    window = np.hanning(MDX_N_FFT + 1)[:-1].astype(np.float32)
    spec = _stft_channel(left, MDX_N_FFT, MDX_HOP_LENGTH, window)
    reconstructed = _istft_channel(spec, MDX_N_FFT, MDX_HOP_LENGTH, window, len(left))
    rms_err = float(np.sqrt(np.mean((reconstructed - left) ** 2)))
    assert rms_err < 1e-4


def test_enhance_registry_lifecycle(tmp_path: Path) -> None:
    paths = resolve_paths(tmp_path)
    reg = EnhanceRegistry(paths)
    models = reg.list_models()
    ids = {m["id"] for m in models}
    assert ids == {"realesrgan-vulkan", "deepfilternet-denoise", "mdx-net-vocal"}
    assert all(not m["installed"] for m in models)

    # Simulate installed realesrgan binary
    fake_bin = paths.models_dir / "realesrgan-vulkan" / "realesrgan-ncnn-vulkan.exe"
    fake_bin.parent.mkdir(parents=True, exist_ok=True)
    fake_bin.write_bytes(b"fake")
    after = {m["id"]: m for m in reg.list_models()}
    assert after["realesrgan-vulkan"]["installed"] is True
    assert reg.remove_model("realesrgan-vulkan") is True
    assert reg.list_models()[0]["installed"] is False

    try:
        reg.start_install("nonexistent-model")
        raise AssertionError("Expected ValueError for unknown model")
    except ValueError:
        pass


def test_enhance_compare_matches_selected_file_in_batch(tmp_path: Path) -> None:
    from PIL import Image

    from wolfmedia_app.api.routes import WolfMediaService

    svc = WolfMediaService(resolve_paths(tmp_path))
    a_in = tmp_path / "alpha.png"
    b_in = tmp_path / "beta.png"
    a_out = tmp_path / "alpha_2x.png"
    b_out = tmp_path / "beta_2x.png"
    Image.new("RGB", (64, 64), (10, 20, 30)).save(a_in)
    Image.new("RGB", (80, 60), (40, 50, 60)).save(b_in)
    Image.new("RGB", (128, 128), (10, 20, 30)).save(a_out)
    Image.new("RGB", (160, 120), (40, 50, 60)).save(b_out)

    res = svc.enhance_compare_result(
        {
            "modelId": "realesrgan-vulkan",
            "beforePath": str(b_in),
            "outputPaths": [str(a_out), str(b_out)],
        }
    )
    assert res["beforeMeta"] == "80×60"
    assert res["afterMeta"] == "160×120"
