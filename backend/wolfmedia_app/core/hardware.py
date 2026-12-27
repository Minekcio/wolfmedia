"""Hardware detection & Enhance A/B guardrails (GPU, VRAM, CPU cores, RAM, tile sizing)."""

from __future__ import annotations

import ctypes
import json
import os
import platform
import subprocess
from dataclasses import asdict, dataclass
from typing import Any


@dataclass
class HardwareProfile:
    os_name: str
    cpu_name: str
    cpu_cores: int
    ram_gb: float
    gpus: list[dict[str, Any]]
    primary_gpu: str
    vram_gb: float
    backend_mode: str  # "directml_vulkan" | "vulkan_igpu" | "cpu"
    recommended_tile_size: int
    recommended_audio_chunk_sec: int
    low_vram_warning: bool


def _get_ram_gb() -> float:
    if os.name == "nt":
        try:
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return round(stat.ullTotalPhys / (1024**3), 1)
        except Exception:
            pass
    return 8.0


def _detect_windows_gpus() -> list[dict[str, Any]]:
    if os.name != "nt":
        return []
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    # Try nvidia-smi first for accurate >4GB VRAM reporting (WMI AdapterRAM caps at 4GB uint32)
    gpus: list[dict[str, Any]] = []
    try:
        res = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=3,
            creationflags=creation_flags,
        )
        if res.returncode == 0 and res.stdout.strip():
            for line in res.stdout.strip().splitlines():
                parts = [p.strip() for p in line.split(",")]
                if len(parts) >= 2:
                    vram_mb = float(parts[1])
                    gpus.append(
                        {
                            "name": parts[0],
                            "vendor": "NVIDIA",
                            "vram_gb": round(vram_mb / 1024.0, 1),
                            "discrete": True,
                        }
                    )
    except Exception:
        pass

    if gpus:
        return gpus

    # Fallback: PowerShell CIM query for AMD / Intel / NVIDIA GPUs
    try:
        ps_cmd = (
            "Get-CimInstance Win32_VideoController | "
            "Select-Object Name, AdapterRAM | ConvertTo-Json -Compress"
        )
        res = subprocess.run(
            ["powershell", "-NoProfile", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=creation_flags,
        )
        if res.returncode == 0 and res.stdout.strip():
            raw = json.loads(res.stdout.strip())
            items = raw if isinstance(raw, list) else [raw]
            for item in items:
                name = str(item.get("Name") or "").strip()
                if not name or "Basic Display" in name:
                    continue
                ram_bytes = int(item.get("AdapterRAM") or 0)
                vram_gb = round(ram_bytes / (1024**3), 1) if ram_bytes > 0 else 0.0
                upper = name.upper()
                vendor = (
                    "NVIDIA"
                    if "NVIDIA" in upper or "RTX" in upper or "GTX" in upper
                    else "AMD"
                    if "AMD" in upper or "RADEON" in upper
                    else "Intel"
                    if "INTEL" in upper
                    else "Other"
                )
                discrete = vendor in ("NVIDIA", "AMD") and "GRAPHICS" not in upper
                if vendor == "AMD" and any(k in upper for k in ("RX ", "RADEON RX", "PRO W")):
                    discrete = True
                if vendor == "Intel" and "ARC" in upper:
                    discrete = True
                gpus.append(
                    {
                        "name": name,
                        "vendor": vendor,
                        "vram_gb": vram_gb,
                        "discrete": discrete,
                    }
                )
    except Exception:
        pass
    return gpus


def compute_guardrails(gpus: list[dict[str, Any]], cpu_cores: int) -> tuple[str, str, float, int, int, bool]:
    """Compute safe backend mode, tile size, and audio chunk size from detected GPUs."""
    if not gpus:
        return ("None (CPU only)", "cpu", 0.0, 128, 30, True)

    # Prefer discrete GPU with largest VRAM
    ranked = sorted(gpus, key=lambda g: (bool(g.get("discrete")), float(g.get("vram_gb") or 0.0)), reverse=True)
    primary = ranked[0]
    name = str(primary.get("name") or "GPU")
    vram = float(primary.get("vram_gb") or 0.0)
    discrete = bool(primary.get("discrete"))

    if discrete:
        backend = "directml_vulkan"
        if vram >= 8.0:
            tile = 512
            chunk = 120
            low_vram = False
        elif vram >= 5.5:
            tile = 320
            chunk = 90
            low_vram = False
        else:
            tile = 200
            chunk = 45
            low_vram = True
        return (name, backend, vram, tile, chunk, low_vram)

    # Integrated GPU (Intel UHD/Iris or AMD Vega iGPU)
    backend = "vulkan_igpu" if cpu_cores >= 4 else "cpu"
    return (name, backend, vram, 160, 45, True)


def detect_hardware() -> dict[str, Any]:
    """Inspect local PC hardware and return a serializable profile with Enhance A/B guardrails."""
    cpu_cores = os.cpu_count() or 4
    cpu_name = platform.processor() or "x86_64 CPU"
    ram_gb = _get_ram_gb()
    gpus = _detect_windows_gpus()
    primary_gpu, backend_mode, vram_gb, tile_size, chunk_sec, low_vram = compute_guardrails(
        gpus, cpu_cores
    )

    profile = HardwareProfile(
        os_name=f"{platform.system()} {platform.release()}",
        cpu_name=cpu_name,
        cpu_cores=cpu_cores,
        ram_gb=ram_gb,
        gpus=gpus,
        primary_gpu=primary_gpu,
        vram_gb=vram_gb,
        backend_mode=backend_mode,
        recommended_tile_size=tile_size,
        recommended_audio_chunk_sec=chunk_sec,
        low_vram_warning=low_vram,
    )
    return asdict(profile)
