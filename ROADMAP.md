# WolfMedia Roadmap

Current target: **`v1.0.0`** (Download + Playlists + Batch Preview + Image Grab + Convert + Enhance A/B + Tri-Theme UI + Nuitka Packaging).

---

## `v1.0.0` Release Checklist

- [x] Core Download engine (auto-inspect, in-window player, trim, Discord 10/25 MB, playlists up to 500, Batch 10-item switcher + `Queue this`, direct image/Reddit/og:image grab, Opera GX + `cookies.txt`, concurrency 1-4)
- [x] Core Convert engine (batch images with live A/B slider, 4-slot video/audio comparator with effects and multi-play sync, shared Batch Filename engine, subfolder preservation, custom presets)
- [x] Modular `GrabView` refactor (`GrabUrlBar`, `BatchPreviewStage`, `GrabInspector`, `grabUtils`)
- [x] Enhance A/B UI workspace (`EnhanceView`, `AudioABPlayer` with live vocal/instrumental stem mixer, `Send to Enhance` queue handoff, hardware guardrails)
- [x] Enhance A/B backend engine runners (`realesrgan-ncnn-vulkan`, `deep-filter`, `mdx-net` ONNX DirectML) with SHA-256 on-demand downloads
- [x] Tri-theme UI (`Crimson Harvest`, `WMS Amber`, `Midnight Violet`) with matching dark DWM chrome and vector startup intro
- [x] Add screenshots to `docs/screenshots/` and embed in `README.md`
- [x] Final clean-machine QA on Windows 10/11

---

## `v1.1.0` & Beyond

- **Browser Companion Extension (Manifest V3 - Chrome / Opera GX / Edge / Brave / Firefox):** 1-click button and context menu to send the active video/page straight to running WolfMedia, plus a built-in offline link stash with export and batch sync when WolfMedia is closed.
- **Optional Multi-Photo Gallery Engine (`gallery-dl`):** Opt-in on-demand binary in `Data/tools/` for login-walled carousels on Instagram, X/Twitter, and Pixiv.
- **4-Stem Audio Separation (Opt-In):** Optional heavier stem engine (Vocals / Drums / Bass / Other) alongside the lightweight 64 MB MDX-Net splitter.
- **Local History Log:** Searchable past downloads/conversions (`Data/history.json`) with duplicate link detection and 1-click re-queue.
- **Hardware-Accelerated FFmpeg (Opt-In):** NVENC / AMF / QuickSync detection with software `libx264` fallback for exact 2-pass MB targets.
- **Watch Folder Automation:** Auto-convert files dropped into a monitored folder using a chosen preset.
- **Trusted Windows Distribution:** Open-source code signing (SignPath Foundation via GitHub Actions) and `winget` package manifest.
