<p align="center">
  <img src="assets/wolfmedia_icon.png" alt="WolfMedia Logo" width="128" />
</p>

<h1 align="center">WolfMedia</h1>

<p align="center">
  <strong>Local Desktop Media Suite for Windows - Download, Convert &amp; Enhance</strong><br/>
  Created by <strong>Minekcio</strong> · Discord: <code>minekcio</code>
</p>

<p align="center">
  <a href="https://github.com/Minekcio/wolfmedia/releases"><img src="https://img.shields.io/badge/Releases-Download%20EXE-D64559?style=for-the-badge" alt="Download Releases" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0-E8C47C?style=for-the-badge" alt="License GPL-3.0" /></a>
  <a href="https://github.com/Minekcio/wolfmedia/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-8B5CF6?style=for-the-badge" alt="Windows 10/11" /></a>
</p>

---

## Overview

**WolfMedia** is a local Windows desktop application built with Python + Edge WebView2 (`pywebview`) + React. Everything runs directly on your PC with no cloud uploads or account requirements.

| Module | What It Does |
|---|---|
| **Download** | Downloads video, audio, playlists, and images via `yt-dlp` with an in-window preview player, pre-download trimming, live file size estimates, Simple & Advanced formats (Discord 10/25 MB, H.264/H.265/VP9/AV1, 24/30/48/60 FPS, MP3/FLAC/WAV), custom presets, playlist picker (up to 500 tracks), Batch URLs (up to 10 previews + `Queue this`), direct images/Reddit galleries, and local browser cookies (Opera GX, Chrome, Edge, Brave, Firefox, `cookies.txt`). |
| **Convert** | Batch image conversion (WebP, JPG, PNG, AVIF, BMP, TIFF, HEIC) with a live Before/After A/B slider (`1x/2x/4x` zoom), resize, EXIF strip, and subfolder preservation; plus a 4-slot video & audio comparator (`Original` + `A/B/C` with slot targeting and overwrite protection), 2-pass target MB, frame-accurate trim, WebM/GIF, smart bitrate audio extraction, loudness leveling, audio/video effects, and batch filename templates. |
| **Enhance** | Hardware-aware local AI tools using on-demand SHA-256 verified models in `Data/models/`: **Real-ESRGAN Vulkan** (`2x/4x` image upscaling), **DeepFilterNet** (4-level voice denoising), and **MDX-Net** DirectML/CPU (vocal & instrumental separation with a Live Stem Mixer). |

WolfMedia starts in **English** by default and includes a 1-click **EN / PL** language toggle, 3 dark themes (**Crimson Harvest**, **WMS Amber**, **Midnight Violet**), a built-in **Guide**, and automatic settings persistence.

---

## Screenshots

### Download - Auto-Inspect Player, Size Estimates & Advanced Formats

![WolfMedia Download (Crimson Harvest)](docs/screenshots/01-download-crimson.png)

| Download - Advanced Mode & Presets (`WMS Amber`) | Convert - Images Live A/B Slider + Zoom (`WMS Amber`) |
|---|---|
| ![Download Advanced](docs/screenshots/02-download-advanced-amber.png) | ![Convert Images A/B](docs/screenshots/03-convert-images-ab.png) |

### Convert & Enhance - 4-Slot Media Comparator & Local AI Stem Mixer

| Convert - Video & Audio 4-Slot Comparator (`Midnight Violet`) | Enhance - Local AI Live Stem Mixer (`Midnight Violet`) |
|---|---|
| ![Convert Video & Audio](docs/screenshots/04-convert-video-audio.png) | ![Enhance AI Stem Mixer](docs/screenshots/05-enhance-ai-mixer.png) |

---

## Installation

### Option 1: Ready-to-Run `.EXE` (Recommended for Most Users)
1. Download the latest pre-built `.zip` archive from **[GitHub Releases](https://github.com/Minekcio/wolfmedia/releases)**.
2. Extract to any folder outside `Program Files`.
3. Run `WolfMedia.exe` - no Python installation required.
   - *First launch note: Windows SmartScreen may show an "Unknown publisher" prompt because this is an indie open-source build without a paid code-signing certificate. Click **More info -> Run anyway**.*
4. Open **Settings & Engines** and click **Install / Repair All** to download official SHA-256 verified `yt-dlp` and `FFmpeg` into `Data/tools/`.

**VirusTotal Scans (v1.0.0 - 0 detections):**
- **WolfMedia.exe:** [VirusTotal EXE Report](https://www.virustotal.com/gui/file/21f6296c1fc25f8907732b810c94fbff08e9ac003641f9fadacf92cf24c84e6c) · **Release ZIP:** [VirusTotal ZIP Report](https://www.virustotal.com/gui/file/8463210ce85ce017577451c8434648893c4e8959b4499000aa43d5ba255e7c96)

### Option 2: Build From Source (For Transparency / Advanced Users)
If you prefer to inspect the source code and compile the executable yourself:
1. Install **Python 3.10+** (with **Add Python to PATH** checked). Node.js 20+ is only needed if you modify `frontend/` (or to build `backend/ui_dist/` automatically).
2. Clone or download this repository.
3. Run `Zbuduj_Aplikacje.bat` and choose:
   - Language: `[1] English` (default) or `[2] Polski`
   - Build mode: `[1] Nuitka` (native C build, default) or `[2] PyInstaller` (quick build).

Build from a Git checkout or extract the complete GitHub source ZIP before running `Zbuduj_Aplikacje.bat`. Output goes to `WolfMedia\` (`WolfMedia.exe` + `Data\`), preserving existing `Data\tools\`, `Data\models\`, `config.json`, and `presets.json` on rebuilds. Inside a Git checkout, source files and `.git` are always kept; when building from an extracted source ZIP (no `.git`), the builder cleans up source files after build by default so only the `WolfMedia\` folder remains. Close any running copy of `WolfMedia.exe` before rebuilding.

---

## External Requirements & On-Demand Engines

- **Windows 10 / 11 (64-bit)** with Microsoft Edge WebView2 Runtime (pre-installed on Windows 10/11).
- **`yt-dlp` & `FFmpeg` (not bundled in the repository):** Downloaded on demand from official GitHub Releases with **SHA-256 verification** into `Data/tools/`. Optional weekly background `yt-dlp` auto-update is enabled by default in Settings.
- **Optional AI Models (Enhance tab):** Downloaded on demand into `Data/models/` (SHA-256 verified) and removable anytime from Settings:
  - `Real-ESRGAN Vulkan` (~43 MB, NVIDIA / AMD / Intel GPUs via Vulkan - no CUDA required)
  - `DeepFilterNet` (~26 MB, real-time even on CPU)
  - `UVR MDX-Net` (~64 MB, DirectML GPU or CPU fallback)

---

## Project Structure & Development

```text
wolfmedia/
├── WolfMedia.py                 # Desktop entrypoint (Nuitka / PyInstaller / source)
├── Zbuduj_Aplikacje.bat         # Bilingual EN/PL interactive builder
├── assets/                      # App icons (.png / .ico)
├── backend/wolfmedia_app/       # Python backend (core/, engines/, api/, desktop.py)
├── docs/screenshots/            # README screenshots
├── frontend/                    # React + TypeScript + Tailwind v4 source
├── scripts/                     # Build_EXE.bat & icon generator
├── tests/                       # Pytest test suite
├── ROADMAP.md                   # Planned post-v1.0 milestones
├── THIRD-PARTY-LICENSES.md      # Open-source attributions
└── .github/workflows/           # Windows CI (Ruff, Pytest, TypeScript/Vite)
```

```powershell
# Backend lint & tests
pip install -e ".[dev]"
ruff check backend tests WolfMedia.py
pytest -v

# Frontend build
cd frontend
npm.cmd install
npm.cmd run build

# Run from source
python WolfMedia.py
```

---

## Author, Support & License

- **Author:** Minekcio
- **Discord (Support & Bug Reports):** `minekcio` *(when reporting an issue, please attach your log file from `Data/logs/` or an error screenshot so it can be resolved faster)*
- **Roadmap:** See [ROADMAP.md](ROADMAP.md)
- **Third-Party Credits:** See [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)
- **License:** GNU General Public License v3.0 (GPL-3.0) - see [LICENSE](LICENSE) (Copyright (c) 2026 Minekcio)
