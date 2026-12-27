"""MDX-Net vocal/instrumental separation using pure NumPy STFT + ONNX Runtime (DirectML / CPU)."""

from __future__ import annotations

import wave
from pathlib import Path
from typing import Any

import numpy as np

from ..core.queue_manager import JobContext

# Standard UVR-MDX-NET-Inst_HQ_3 configuration
MDX_SAMPLE_RATE = 44100
MDX_N_FFT = 6144
MDX_HOP_LENGTH = 1024
MDX_DIM_F = 3072
MDX_COMPENSATION = 1.035


def read_wav_stereo_float32(wav_path: Path) -> tuple[np.ndarray, int]:
    """Read 16-bit PCM WAV into float32 array of shape (2, num_samples) in [-1.0, 1.0]."""
    with wave.open(str(wav_path), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if sampwidth != 2:
        raise ValueError(f"Expected 16-bit PCM WAV, got {sampwidth * 8}-bit")

    pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if n_channels == 1:
        stereo = np.stack([pcm, pcm], axis=0)
    else:
        reshaped = pcm.reshape(-1, n_channels)
        stereo = reshaped[:, :2].T.copy()
    return stereo, framerate


def write_wav_stereo_float32(wav_path: Path, audio: np.ndarray, sample_rate: int = MDX_SAMPLE_RATE) -> None:
    """Write float32 stereo array of shape (2, num_samples) to 16-bit PCM WAV."""
    wav_path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(audio, -1.0, 1.0)
    interleaved = (clipped.T * 32767.0).astype(np.int16)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(interleaved.tobytes())


def _stft_channel(signal: np.ndarray, n_fft: int, hop_length: int, window: np.ndarray) -> np.ndarray:
    """Compute centered STFT matching PyTorch torch.stft(..., center=True, pad_mode='reflect')."""
    pad = n_fft // 2
    padded = np.pad(signal, (pad, pad), mode="reflect")
    n_frames = 1 + (len(padded) - n_fft) // hop_length
    stride = padded.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        padded,
        shape=(n_frames, n_fft),
        strides=(hop_length * stride, stride),
    )
    windowed = frames * window[None, :]
    spec = np.fft.rfft(windowed, n=n_fft, axis=1)  # (n_frames, n_fft//2 + 1)
    return spec.T  # (freq_bins, n_frames)


def _istft_channel(
    spec: np.ndarray, n_fft: int, hop_length: int, window: np.ndarray, expected_len: int
) -> np.ndarray:
    """Inverse centered STFT via overlap-add with squared-window normalization."""
    n_frames = spec.shape[1]
    frames = np.fft.irfft(spec.T, n=n_fft, axis=1).astype(np.float32)  # (n_frames, n_fft)
    out_len = n_fft + hop_length * (n_frames - 1)
    output = np.zeros(out_len, dtype=np.float32)
    win_sq = (window * window).astype(np.float32)
    norm = np.zeros(out_len, dtype=np.float32)

    for i in range(n_frames):
        start = i * hop_length
        output[start : start + n_fft] += frames[i] * window
        norm[start : start + n_fft] += win_sq

    mask = norm > 1e-8
    output[mask] /= norm[mask]
    pad = n_fft // 2
    trimmed = output[pad : pad + expected_len]
    if len(trimmed) < expected_len:
        trimmed = np.pad(trimmed, (0, expected_len - len(trimmed)))
    return trimmed


def _create_onnx_session(model_path: Path) -> Any:
    try:
        import onnxruntime as ort  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "ONNX Runtime is not installed. Rebuild WolfMedia or run: pip install onnxruntime-directml"
        ) from exc

    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    avail = ort.get_available_providers()
    providers = [p for p in ("DmlExecutionProvider", "CPUExecutionProvider") if p in avail]
    if not providers:
        providers = ["CPUExecutionProvider"]

    try:
        return ort.InferenceSession(str(model_path), sess_options=opts, providers=providers)
    except Exception:
        return ort.InferenceSession(str(model_path), sess_options=opts, providers=["CPUExecutionProvider"])


def separate_mdx_wav(
    *,
    model_path: Path,
    input_wav: Path,
    output_vocals_wav: Path,
    output_inst_wav: Path,
    ctx: JobContext | None = None,
    progress_start: float = 10.0,
    progress_end: float = 90.0,
) -> tuple[Path, Path]:
    """Separate a 44.1 kHz stereo WAV into vocals and instrumental WAVs using UVR MDX-Net."""
    if not model_path.is_file():
        raise FileNotFoundError(f"MDX-Net model missing: {model_path}")

    mix, sr = read_wav_stereo_float32(input_wav)
    if sr != MDX_SAMPLE_RATE:
        raise ValueError(f"MDX-Net requires {MDX_SAMPLE_RATE} Hz WAV input, got {sr} Hz")

    session = _create_onnx_session(model_path)
    inp_meta = session.get_inputs()[0]
    inp_name = inp_meta.name
    shape = inp_meta.shape
    dim_f = int(shape[2]) if isinstance(shape[2], int) and shape[2] > 0 else MDX_DIM_F
    dim_t = int(shape[3]) if isinstance(shape[3], int) and shape[3] > 0 else 256

    n_fft = MDX_N_FFT
    hop = MDX_HOP_LENGTH
    window = np.hanning(n_fft + 1)[:-1].astype(np.float32)

    chunk_size = hop * (dim_t - 1)
    n_samples = mix.shape[1]
    trim_pad = n_fft // 2
    gen_size = chunk_size - 2 * trim_pad
    if gen_size <= 0:
        gen_size = chunk_size
        trim_pad = 0

    pad_extra = gen_size - (n_samples % gen_size) if n_samples % gen_size else 0
    padded_mix = np.pad(mix, ((0, 0), (trim_pad, trim_pad + pad_extra)), mode="constant")

    n_chunks = max(1, (n_samples + pad_extra) // gen_size)
    inst_chunks: list[np.ndarray] = []

    for idx in range(n_chunks):
        if ctx and ctx.is_cancelled:
            return (output_vocals_wav, output_inst_wav)

        start = idx * gen_size
        seg = padded_mix[:, start : start + chunk_size]
        if seg.shape[1] < chunk_size:
            seg = np.pad(seg, ((0, 0), (0, chunk_size - seg.shape[1])), mode="constant")

        spec_l = _stft_channel(seg[0], n_fft, hop, window)[:dim_f, :dim_t]
        spec_r = _stft_channel(seg[1], n_fft, hop, window)[:dim_f, :dim_t]

        # Ensure exact dim_t frames
        if spec_l.shape[1] < dim_t:
            pad_t = dim_t - spec_l.shape[1]
            spec_l = np.pad(spec_l, ((0, 0), (0, pad_t)))
            spec_r = np.pad(spec_r, ((0, 0), (0, pad_t)))

        x = np.stack(
            [spec_l.real, spec_l.imag, spec_r.real, spec_r.imag],
            axis=0,
        )[None, :, :, :].astype(np.float32)

        pred = session.run(None, {inp_name: x})[0][0]  # (4, dim_f, dim_t)

        full_bins = n_fft // 2 + 1
        out_l = np.zeros((full_bins, dim_t), dtype=np.complex64)
        out_r = np.zeros((full_bins, dim_t), dtype=np.complex64)
        out_l[:dim_f, :] = pred[0] + 1j * pred[1]
        out_r[:dim_f, :] = pred[2] + 1j * pred[3]

        wav_l = _istft_channel(out_l, n_fft, hop, window, chunk_size)
        wav_r = _istft_channel(out_r, n_fft, hop, window, chunk_size)
        chunk_wav = np.stack([wav_l, wav_r], axis=0) * MDX_COMPENSATION

        valid = chunk_wav[:, trim_pad : trim_pad + gen_size] if trim_pad > 0 else chunk_wav[:, :gen_size]
        inst_chunks.append(valid)

        if ctx:
            pct = progress_start + ((idx + 1) / n_chunks) * (progress_end - progress_start)
            ctx.update(progress=pct, stage=f"Separating vocals ({idx + 1}/{n_chunks})...")

    instrumental = np.concatenate(inst_chunks, axis=1)[:, :n_samples]
    vocals = mix - instrumental

    write_wav_stereo_float32(output_inst_wav, instrumental, MDX_SAMPLE_RATE)
    write_wav_stereo_float32(output_vocals_wav, vocals, MDX_SAMPLE_RATE)
    return (output_vocals_wav, output_inst_wav)
