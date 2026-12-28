export type Lang = "en" | "pl";
export type ThemeId = "crimson-wheat" | "wms-amber" | "midnight-violet";
export type TabId = "grab" | "forge" | "enhance";

export interface HealthInfo {
  ok: boolean;
  appName: string;
  appTitle: string;
  version: string;
  author: string;
  packaged: boolean;
  heifSupported: boolean;
  dataDir: string;
  port?: number;
}

export interface AppConfig {
  language: Lang;
  output_dir: string;
  default_cookies_browser: string;
  cookies_file: string;
  sponsorblock_default: boolean;
  overwrite_existing: boolean;
  strip_exif_default: boolean;
  max_concurrent_jobs: number;
  theme_accent: string;
  player_unmuted: boolean;
  player_volume: number;
  intro_always_show?: boolean;
  intro_last_seen_version?: string;
  auto_update_ytdlp?: boolean;
  extension_token?: string;
  ext_auto_batch?: boolean;
  ui_state?: Record<string, unknown>;
}

export interface ExtInspectEvent {
  urls: string[];
  titles?: string[];
  mode?: "single" | "batch";
}

export interface StashImportItem {
  url: string;
  title: string;
  addedAt: string;
}

export interface StashImportResult {
  format: string;
  version: number;
  exportedAt: string;
  integrity: "verified" | "modified";
  items: StashImportItem[];
  totalCount: number;
  importedCount: number;
  skippedCount: number;
  truncated: boolean;
  skippedReasons: string[];
}

export interface GrabAdvancedOptions {
  enabled: boolean;
  mediaKind: "video" | "audio";
  container: "mp4" | "mkv" | "webm" | "mov" | "avi" | "flv" | "gif" | "webp";
  videoCodec: "auto" | "h264" | "h265" | "vp9" | "av1";
  audioFormat: "mp3" | "flac" | "wav" | "opus" | "m4a" | "aac" | "vorbis";
  audioBitrate: string;
  maxHeight: number;
  maxFps: number;
}

export interface BrowserOption {
  id: string;
  label: string;
  ytdlp_spec: string;
  profile_path: string;
  installed: boolean;
  chromium_lock_warning: boolean;
}

export interface ToolBinaryStatus {
  installed: boolean;
  local?: boolean;
  path: string;
  version?: string;
}

export interface ToolsInstallState {
  active: boolean;
  tool: string;
  stage: string;
  progress: number;
  message: string;
  error: string;
}

export interface ToolsStatus {
  toolsDir: string;
  ytdlp: ToolBinaryStatus;
  ffmpeg: ToolBinaryStatus;
  ffprobe: ToolBinaryStatus;
  ready: boolean;
  install: ToolsInstallState;
}

export interface HardwareProfile {
  os_name: string;
  cpu_name: string;
  cpu_cores: number;
  ram_gb: number;
  gpus: Array<{ name: string; vendor: string; vram_gb: number; discrete: boolean }>;
  primary_gpu: string;
  vram_gb: number;
  backend_mode: "directml_vulkan" | "vulkan_igpu" | "cpu";
  recommended_tile_size: number;
  recommended_audio_chunk_sec: number;
  low_vram_warning: boolean;
}

export interface QualityOption {
  id: string;
  label: string;
  height: number;
  estBytes: number;
}

export interface PlaylistEntry {
  url: string;
  title: string;
  uploader: string;
  thumbnail: string;
  duration: number;
  durationText: string;
}

export interface PlaylistExpandResult {
  url: string;
  isPlaylist: boolean;
  playlistTitle: string;
  extractor: string;
  totalCount: number;
  entries: PlaylistEntry[];
}

export interface GrabInspectResult {
  url: string;
  title: string;
  uploader: string;
  extractor: string;
  thumbnail: string;
  duration: number;
  durationText: string;
  qualities: QualityOption[];
  availableCodecs?: string[];
  mediaType?: "video" | "image";
  sourceExt?: string;
  imageCount?: number;
  estBytes?: number;
  bestAudioBytes?: number;
  previewStreamUrl?: string;
  previewHasAudio?: boolean;
  isPlaylist?: boolean;
  hasPlaylist?: boolean;
  playlistTitle?: string;
  totalCount?: number;
  entries?: PlaylistEntry[];
}

export interface MediaFileItem {
  path: string;
  name: string;
  ext: string;
  kind: "image" | "video" | "audio";
  sizeBytes: number;
  sizeText: string;
  previewUrl: string;
}

export interface ImageForgeOptions {
  format: string;
  quality: number;
  resizeMode: "none" | "max_side" | "percent" | "exact";
  maxSide: number;
  percent: number;
  width: number;
  height: number;
  stripExif: boolean;
  preserveTree: boolean;
  namePattern: string;
  startIndex: number;
  rotate?: number;
  flipH?: boolean;
  grayscale?: boolean;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  sharpness?: number;
}

export interface VideoForgeOptions {
  mode: "target_mb" | "trim" | "webm" | "gif" | "extract_audio" | "normalize_audio";
  targetMb: number;
  trimStart: string;
  trimEnd: string;
  trimAction?: "keep" | "remove";
  lossless: boolean;
  losslessV2?: boolean;
  gifFps: number;
  gifWidth: number;
  audioFormat: string;
  audioBitrate: string;
  normalizeLufs: boolean;
  targetLufs: number;
  preserveTree: boolean;
  namePattern: string;
  startIndex: number;
  rotate?: number;
  flipH?: boolean;
  muteAudio?: boolean;
  volumeDb?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  speed?: number;
  eqPreset?: "none" | "voice" | "bass" | "radio";
  stripMetadata?: boolean;
}

export interface MediaProbeInfo {
  duration: number;
  width: number;
  height: number;
  fps?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  vcodec: string;
  acodec: string;
  bitrate: number;
  audioBitrate?: number;
  audioBitrateKbps?: number;
  audioLossless?: boolean;
  sizeBytes: number;
  sizeText: string;
}

export interface MediaPreviewResult {
  previewUrl: string;
  sizeBytes: number;
  sizeText: string;
  estFullBytes: number;
  estFullSizeText: string;
  durationSec: number;
  clipDurationSec?: number;
  sourceDurationSec: number;
  appliedBitrate?: string;
  isPartial: boolean;
  format: string;
  isAudio: boolean;
  fromSaved?: boolean;
  savedName?: string;
  savedPath?: string;
}

export interface ABPreviewResult {
  beforePath: string;
  afterPath: string;
  beforeUrl: string;
  afterUrl: string;
  beforeBytes: number;
  afterBytes: number;
  beforeSizeText: string;
  afterSizeText: string;
  savedPercent: number;
  beforeDimensions: string;
  afterDimensions: string;
  format: string;
  fromSaved?: boolean;
  savedName?: string;
  savedPath?: string;
}

export interface UserPreset {
  id: string;
  name: string;
  category: "image" | "video" | "audio" | "grab";
  builtin: boolean;
  options: Record<string, unknown>;
}

export interface QueueJob {
  id: string;
  kind: "grab" | "forge_image" | "forge_video" | "forge_audio" | "enhance";
  title: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  progress: number;
  stage: string;
  speed: string;
  eta: string;
  input_paths: string[];
  output_paths: string[];
  error: string;
  created_at: number;
  finished_at: number | null;
  meta: Record<string, unknown>;
}

export interface QueueState {
  paused: boolean;
  activeCount: number;
  jobs: QueueJob[];
}

export interface EnhanceModel {
  id: string;
  name: string;
  modelFile: string;
  runtime: string;
  category: "audio_split" | "audio_denoise" | "image_upscale";
  sizeMb: number;
  minVramGb: number;
  cpuFriendly: boolean;
  descriptionEn: string;
  descriptionPl: string;
  installed: boolean;
  diskBytes: number;
  installPath: string;
  modes?: Array<{ id: string; label: string }>;
}

export interface EnhanceInstallState {
  active: boolean;
  modelId: string;
  progress: number;
  message: string;
  error: string;
}

export interface EnhancePreviewResult {
  kind: "image" | "audio";
  beforeUrl: string;
  afterUrl: string;
  secondaryAfterUrl?: string;
  beforeMeta?: string;
  afterMeta?: string;
  durationSec?: number;
}

declare global {
  interface Window {
    pywebview?: {
      api: {
        apply_theme?: (theme: string) => Promise<boolean>;
        get_clipboard?: () => Promise<string>;
        set_clipboard?: (text: string) => Promise<boolean>;
        pick_files: (kind?: string) => Promise<string[]>;
        pick_folder: () => Promise<string[]>;
        pick_output_dir: () => Promise<string>;
        pick_cookies_file?: () => Promise<string>;
        pick_stash_file?: () => Promise<string>;
      };
    };
  }
}
