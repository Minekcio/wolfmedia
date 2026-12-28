# WolfMedia Roadmap

Current release: **`v1.1.0`** (Browser Companion Extension + GIF/WebP Direct Grab + Discord 10/20/50 MB + Windows Taskbar & Theme-Synced Shortcut Icons + Polish/UTF-8 Path Hardening).

---

## `v1.0.0` - Foundation Release

- [x] Core Download engine (auto-inspect, in-window player, trim, playlists up to 500, Batch 10-item switcher + `Queue this`, direct image/Reddit/og:image grab, Opera GX + `cookies.txt`, concurrency 1-4)
- [x] Core Convert engine (batch images with live A/B slider, 4-slot video/audio comparator with effects and multi-play sync, shared Batch Filename engine, subfolder preservation, custom presets)
- [x] Modular `GrabView` refactor (`GrabUrlBar`, `BatchPreviewStage`, `GrabInspector`, `grabUtils`)
- [x] Enhance A/B UI workspace (`EnhanceView`, `AudioABPlayer` with live vocal/instrumental stem mixer, `Send to Enhance` queue handoff, hardware guardrails)
- [x] Enhance A/B backend engine runners (`realesrgan-ncnn-vulkan`, `deep-filter`, `mdx-net` ONNX DirectML) with SHA-256 on-demand downloads
- [x] Tri-theme UI (`Crimson Harvest`, `WMS Amber`, `Midnight Violet`) with matching dark DWM chrome and vector startup intro
- [x] Screenshots in `docs/screenshots/` and clean-machine QA on Windows 10/11

---

## `v1.1.0` - Browser Companion, Animated Formats & Windows Polish

- [x] **Browser Companion Extension (`extension/`, Manifest V3 - Chrome / Opera GX / Edge / Brave / Firefox):** 1-click popup and right-click context menu to send links to WolfMedia Inspector (with two-way synced auto-batch appending) or Direct Queue over local `127.0.0.1:47821` (with `X-WolfMedia-Token` auth and strict extension `Origin` allowlist), two-way theme sync, offline link stash with badge counter and batch sync, plus hardened `.wmqueue.json` export/import with canonical SHA-256 verification.
- [x] **Direct GIF & Animated WebP Download:** Added `GIF` and `WebP` quick tiles (3x3 layout) and Advanced container options with realistic size estimates, FFmpeg video-to-GIF/WebP conversion, and multi-frame Pillow conversion for direct animated WebP/GIF links.
- [x] **Updated Discord Size Limits (10 / 20 / 50 MB):** Updated Download quick tiles, size estimator, and Convert presets/quick buttons to 10 MB / 20 MB / 50 MB.
- [x] **Windows Icon, Taskbar & Settings Polish:** Standard Windows BMP+PNG multi-resolution `.ico` resources for crisp 16x16 Jump List & taskbar rendering, UI-thread-serialized theme chrome updates, Desktop shortcut icon sync (pure Win32 COM), and in-Settings AI model downloads synced live with the Enhance tab.
- [x] **Polish / UTF-8 Build & Path Hardening:** Forced `PYTHONUTF8=1` in `Build_EXE.bat` so Nuitka compiles cleanly inside folders containing Polish or Unicode characters.
- [x] **Frame-Accurate Trim & Cut Out + Mark-of-the-Web Fix:** Hybrid coarse+exact FFmpeg seeking (default frame-accurate re-encode + `Keep selection` / `Cut out selection` modes) and bundled `WolfMedia.exe.config` (`loadFromRemoteSources`) for clean launches from extracted GitHub ZIPs.

---

## `v1.1.1` - Planned Maintenance Patch

- [ ] **X (Twitter) Direct GIF Link Fallback (`.../video/1`):** Automatically retry without the trailing `/video/<n>` suffix when `yt-dlp` returns `Media #N is not a video` on X `animated_gif` posts copied via *Copy GIF address*. *(Workaround in `v1.1.0`: paste the main post URL without `/video/1`.)*
- [ ] **Multi-Video Post Picker (X / Instagram / Social Carousels):** Expose all clips from multi-video posts (`entries > 1`) in the item picker instead of inspecting only the first clip, with per-item selection and safe multi-file naming.

---

## Next Milestones (`v1.2.0` & Beyond)

- **Universal Mixed-Media Carousel & Gallery Engine (`gallery-dl`, Opt-In):** On-demand binary in `Data/tools/` (with browser cookie support) to handle mixed photo + GIF + video posts up to 20 items from a single URL on X (Twitter), Instagram carousels, Reddit, and Pixiv (candidate to ship either together with `v1.1.1` or as a headline `v1.2.0` feature).
- **Phone Remote (Local Wi-Fi QR):** Opt-in local LAN companion page served directly from your PC so you can paste links from your phone and save finished downloads over Wi-Fi.
- **WolfMedia Web Lite (Static Browser Convert):** Static client-side image/clip converter (`Canvas` + `ffmpeg.wasm`) with the live A/B slider and tri-theme switcher.
- **4-Stem Audio Separation (Opt-In):** Optional heavier stem engine (Vocals / Drums / Bass / Other) alongside the lightweight 64 MB MDX-Net splitter.
- **Local History Log:** Searchable past downloads/conversions (`Data/history.json`) with duplicate link detection and 1-click re-queue.
- **Hardware-Accelerated FFmpeg (Opt-In):** NVENC / AMF / QuickSync detection with software `libx264` fallback for exact 2-pass MB targets.
- **Trusted Windows Distribution:** Open-source code signing (SignPath Foundation via GitHub Actions) and `winget` package manifest.
