import { useEffect, useMemo, useRef, useState } from "react";
import {
  Upload,
  FolderPlus,
  Trash2,
  Image as ImageIcon,
  Film,
  Music,
  BookmarkPlus,
  Play,
  Loader2,
  X,
  ArrowRight,
  FolderOpen,
  SlidersHorizontal,
  ChevronDown,
  RotateCcw,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { api, pickNativeFiles, pickNativeFolder, pickNativeOutputDir } from "../../api/client";
import { ABSlider } from "../../components/ABSlider";
import { BatchNamingControl } from "../../components/BatchNamingControl";
import { ThemedSelect } from "../../components/ThemedSelect";
import { isTrimRangeInvalid } from "../../utils/filenamePreview";
import { MediaCompareStage, type CompletedForgeMedia } from "./MediaCompareStage";
import type {
  ABPreviewResult,
  ImageForgeOptions,
  MediaFileItem,
  MediaProbeInfo,
  QueueJob,
  UserPreset,
  VideoForgeOptions,
} from "../../types/api";

interface ForgeViewProps {
  isActive?: boolean;
  files: MediaFileItem[];
  queueJobs?: QueueJob[];
  defaultOutputDir: string;
  defaultStripExif: boolean;
  playerVolume: number;
  onPlayerAudioChange: (unmuted: boolean, volume: number) => void;
  configLoaded: boolean;
  savedUiState?: Record<string, unknown>;
  skippedFiles?: string[];
  onDismissSkipped?: () => void;
  onSaveUiState: (patch: Record<string, unknown>) => void;
  onAddPaths: (paths: string[]) => Promise<void>;
  onRemoveFile: (path: string) => void;
  onClearFiles: (kind?: "image" | "media") => void;
  onJobCreated: () => void;
}

const DEFAULT_IMG_OPTS: ImageForgeOptions = {
  format: "webp",
  quality: 88,
  resizeMode: "none",
  maxSide: 2048,
  percent: 100,
  width: 1920,
  height: 1080,
  stripExif: true,
  preserveTree: true,
  namePattern: "{name}",
  startIndex: 1,
  rotate: 0,
  flipH: false,
  grayscale: false,
  brightness: 100,
  contrast: 100,
  saturation: 100,
  sharpness: 100,
};

const DEFAULT_VID_OPTS: VideoForgeOptions = {
  mode: "target_mb",
  targetMb: 9.5,
  trimStart: "",
  trimEnd: "",
  trimAction: "keep",
  lossless: false,
  losslessV2: true,
  gifFps: 15,
  gifWidth: 540,
  audioFormat: "mp3",
  audioBitrate: "auto",
  normalizeLufs: true,
  targetLufs: -14.0,
  preserveTree: true,
  namePattern: "{name}",
  startIndex: 1,
  rotate: 0,
  flipH: false,
  muteAudio: false,
  volumeDb: 0,
  fadeInSec: 0,
  fadeOutSec: 0,
  speed: 1,
  eqPreset: "none",
  stripMetadata: true,
};

function countImageEffects(o: ImageForgeOptions): number {
  let n = 0;
  if ((o.rotate || 0) !== 0) n++;
  if (o.flipH) n++;
  if (o.grayscale) n++;
  if ((o.brightness ?? 100) !== 100) n++;
  if ((o.contrast ?? 100) !== 100) n++;
  if ((o.saturation ?? 100) !== 100) n++;
  if ((o.sharpness ?? 100) !== 100) n++;
  return n;
}

function countMediaEffects(o: VideoForgeOptions, isAudioOnly: boolean): number {
  let n = 0;
  if (!isAudioOnly && (o.rotate || 0) !== 0) n++;
  if (!isAudioOnly && o.flipH) n++;
  if (!isAudioOnly && o.muteAudio) n++;
  if (Math.abs(o.volumeDb || 0) >= 0.1) n++;
  if ((o.fadeInSec || 0) > 0) n++;
  if ((o.fadeOutSec || 0) > 0) n++;
  if (Math.abs((o.speed ?? 1) - 1) >= 0.02) n++;
  if (o.eqPreset && o.eqPreset !== "none") n++;
  return n;
}

function loudnessPresetKey(lufs: number): "standard" | "loud" | "soft" | "custom" {
  if (Math.abs(lufs - -14) < 0.05) return "standard";
  if (Math.abs(lufs - -11) < 0.05) return "loud";
  if (Math.abs(lufs - -16) < 0.05) return "soft";
  return "custom";
}

export function ForgeView({
  isActive = true,
  files,
  queueJobs = [],
  defaultOutputDir,
  defaultStripExif,
  playerVolume,
  onPlayerAudioChange,
  configLoaded,
  savedUiState,
  skippedFiles = [],
  onDismissSkipped,
  onSaveUiState,
  onAddPaths,
  onRemoveFile,
  onClearFiles,
  onJobCreated,
}: ForgeViewProps) {
  const { t } = useI18n();
  const [subMode, setSubMode] = useState<"image" | "media">("image");
  const [imgOpts, setImgOpts] = useState<ImageForgeOptions>(() => ({
    ...DEFAULT_IMG_OPTS,
    stripExif: defaultStripExif,
  }));
  const [vidOpts, setVidOpts] = useState<VideoForgeOptions>(() => ({
    ...DEFAULT_VID_OPTS,
    stripMetadata: defaultStripExif,
  }));
  const [targetMbDraft, setTargetMbDraft] = useState<string>(String(DEFAULT_VID_OPTS.targetMb));
  const [imgFxOpen, setImgFxOpen] = useState(false);
  const [mediaFxOpen, setMediaFxOpen] = useState(false);
  const [customLoudness, setCustomLoudness] = useState(false);
  const [customOutputDir, setCustomOutputDir] = useState("");
  const [selectedImagePath, setSelectedImagePath] = useState<string>("");
  const [selectedMediaPath, setSelectedMediaPath] = useState<string>("");
  const [abPreview, setAbPreview] = useState<ABPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [activeMediaProbe, setActiveMediaProbe] = useState<MediaProbeInfo | null>(null);
  const [completedMedia, setCompletedMedia] = useState<CompletedForgeMedia | null>(null);
  const [presets, setPresets] = useState<UserPreset[]>([]);
  const [presetName, setPresetName] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);

  const userToggledStripExifRef = useRef(false);
  const userToggledStripMediaRef = useRef(false);
  const prevCountsRef = useRef({ img: 0, media: 0 });
  const hydratedRef = useRef(false);
  const readyToSaveRef = useRef(false);
  const trimByFileRef = useRef<Record<string, { start: string; end: string }>>({});
  const lastMediaPathRef = useRef<string>("");
  const savedImageSigRef = useRef<string>("");
  const pendingImageJobRef = useRef<{ jobId: string; srcPath: string; imgSig: string } | null>(null);
  const pendingMediaJobRef = useRef<{
    jobId: string;
    srcPath: string;
    options: VideoForgeOptions;
  } | null>(null);

  const imageFiles = useMemo(() => files.filter((f) => f.kind === "image"), [files]);
  const mediaFiles = useMemo(() => files.filter((f) => f.kind === "video" || f.kind === "audio"), [files]);
  const filteredFiles = subMode === "image" ? imageFiles : mediaFiles;
  const selectedMediaFile = useMemo(
    () => mediaFiles.find((f) => f.path === selectedMediaPath) || mediaFiles[0] || null,
    [mediaFiles, selectedMediaPath],
  );
  const isAudioSelection = selectedMediaFile?.kind === "audio";

  useEffect(() => {
    if (!configLoaded || hydratedRef.current) return;
    hydratedRef.current = true;
    if (savedUiState) {
      if (savedUiState.subMode === "image" || savedUiState.subMode === "media") {
        setSubMode(savedUiState.subMode);
      }
      if (savedUiState.imgOpts && typeof savedUiState.imgOpts === "object") {
        userToggledStripExifRef.current = true;
        setImgOpts({ ...DEFAULT_IMG_OPTS, ...(savedUiState.imgOpts as Partial<ImageForgeOptions>) });
      }
      if (savedUiState.vidOpts && typeof savedUiState.vidOpts === "object") {
        userToggledStripMediaRef.current = true;
        const savedVid = savedUiState.vidOpts as Partial<VideoForgeOptions>;
        const merged: VideoForgeOptions = {
          ...DEFAULT_VID_OPTS,
          ...savedVid,
          lossless: savedVid.losslessV2 ? Boolean(savedVid.lossless) : false,
          losslessV2: true,
          trimAction: savedVid.trimAction === "remove" ? "remove" : "keep",
          trimStart: "",
          trimEnd: "",
        };
        setVidOpts(merged);
        setTargetMbDraft(String(merged.targetMb));
      }
      if (typeof savedUiState.customOutputDir === "string") {
        setCustomOutputDir(savedUiState.customOutputDir);
      }
    }
    setTimeout(() => {
      readyToSaveRef.current = true;
    }, 50);
  }, [configLoaded, savedUiState]);

  useEffect(() => {
    if (!readyToSaveRef.current) return;
    onSaveUiState({ subMode, imgOpts, vidOpts, customOutputDir });
  }, [subMode, imgOpts, vidOpts, customOutputDir, onSaveUiState]);

  useEffect(() => {
    if (!userToggledStripExifRef.current) {
      setImgOpts((o) => (o.stripExif === defaultStripExif ? o : { ...o, stripExif: defaultStripExif }));
    }
    if (!userToggledStripMediaRef.current) {
      setVidOpts((o) => (o.stripMetadata === defaultStripExif ? o : { ...o, stripMetadata: defaultStripExif }));
    }
  }, [defaultStripExif]);

  useEffect(() => {
    const prev = prevCountsRef.current;
    const addedImages = imageFiles.length > prev.img;
    const addedMedia = mediaFiles.length > prev.media;
    prevCountsRef.current = { img: imageFiles.length, media: mediaFiles.length };

    if (addedMedia && !addedImages) {
      setSubMode("media");
    } else if (addedImages && !addedMedia) {
      setSubMode("image");
    }
  }, [imageFiles.length, mediaFiles.length]);

  useEffect(() => {
    if (subMode !== "image") return;
    if (imageFiles.length === 0) {
      setSelectedImagePath("");
      setAbPreview(null);
      return;
    }
    if (!imageFiles.some((f) => f.path === selectedImagePath)) {
      setSelectedImagePath(imageFiles[0].path);
    }
  }, [imageFiles, selectedImagePath, subMode]);

  useEffect(() => {
    if (mediaFiles.length === 0) {
      setSelectedMediaPath("");
      lastMediaPathRef.current = "";
      return;
    }
    if (!mediaFiles.some((f) => f.path === selectedMediaPath)) {
      setSelectedMediaPath(mediaFiles[0].path);
    }
  }, [mediaFiles, selectedMediaPath]);

  // Preserve per-file trim ranges so switching files never leaks a 3-min song's trim onto a 7s clip
  useEffect(() => {
    const activePath = selectedMediaFile?.path || "";
    if (activePath === lastMediaPathRef.current) return;
    if (lastMediaPathRef.current) {
      trimByFileRef.current[lastMediaPathRef.current] = {
        start: vidOpts.trimStart,
        end: vidOpts.trimEnd,
      };
    }
    lastMediaPathRef.current = activePath;
    const saved = activePath ? trimByFileRef.current[activePath] : undefined;
    const nextStart = saved?.start || "";
    const nextEnd = saved?.end || "";
    if (nextStart !== vidOpts.trimStart || nextEnd !== vidOpts.trimEnd) {
      setVidOpts((o) => ({ ...o, trimStart: nextStart, trimEnd: nextEnd }));
    }
  }, [selectedMediaFile?.path, vidOpts.trimStart, vidOpts.trimEnd]);

  // Auto-attach completed Convert outputs (Images and Video/Audio) directly into the preview stage
  useEffect(() => {
    const pendingImg = pendingImageJobRef.current;
    if (pendingImg) {
      const job = queueJobs.find((j) => j.id === pendingImg.jobId);
      if (job) {
        if (job.status === "failed" || job.status === "cancelled") {
          pendingImageJobRef.current = null;
        } else if (job.status === "completed" && job.output_paths.length > 0) {
          pendingImageJobRef.current = null;
          const outputMap = (job.meta?.outputMap as Record<string, string> | undefined) || undefined;
          void api
            .forgeCompareImage({
              beforePath: pendingImg.srcPath,
              outputPaths: job.output_paths,
              outputMap,
            })
            .then((res) => {
              savedImageSigRef.current = pendingImg.imgSig;
              setAbPreview(res);
            })
            .catch(() => {});
        }
      }
    }

    const pendingMedia = pendingMediaJobRef.current;
    if (pendingMedia) {
      const job = queueJobs.find((j) => j.id === pendingMedia.jobId);
      if (job) {
        if (job.status === "failed" || job.status === "cancelled") {
          pendingMediaJobRef.current = null;
        } else if (job.status === "completed" && job.output_paths.length > 0) {
          pendingMediaJobRef.current = null;
          const outputMap = (job.meta?.outputMap as Record<string, string> | undefined) || undefined;
          void api
            .forgeCompareMedia({
              beforePath: pendingMedia.srcPath,
              outputPaths: job.output_paths,
              outputMap,
            })
            .then((res) => {
              setCompletedMedia({
                jobId: job.id,
                srcPath: pendingMedia.srcPath,
                options: pendingMedia.options,
                preview: res,
              });
            })
            .catch(() => {});
        }
      }
    }
  }, [queueJobs]);

  // Auto-switch off video-only conversion modes when an audio-only file is selected
  useEffect(() => {
    if (
      subMode === "media" &&
      isAudioSelection &&
      (vidOpts.mode === "target_mb" || vidOpts.mode === "webm" || vidOpts.mode === "gif")
    ) {
      setVidOpts((o) => ({ ...o, mode: "extract_audio" }));
    }
  }, [isAudioSelection, subMode, vidOpts.mode]);

  const refreshPresets = async () => {
    try {
      const res = await api.getPresets();
      setPresets(res.presets);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void refreshPresets();
  }, []);

  const imgPreviewSig = useMemo(
    () => `${selectedImagePath}::${JSON.stringify(imgOpts)}`,
    [selectedImagePath, imgOpts],
  );

  useEffect(() => {
    if (subMode !== "image" || !selectedImagePath) return;
    if (savedImageSigRef.current && savedImageSigRef.current === imgPreviewSig) return;
    savedImageSigRef.current = "";
    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      setError("");
      try {
        const res = await api.forgeImagePreview(selectedImagePath, imgOpts);
        if (!cancelled) setAbPreview(res);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selectedImagePath, imgOpts, imgPreviewSig, subMode]);

  const handlePickFiles = async () => {
    const picked = await pickNativeFiles("all");
    if (picked.length > 0) await onAddPaths(picked);
  };

  const handlePickFolder = async () => {
    const picked = await pickNativeFolder();
    if (picked.length > 0) await onAddPaths(picked);
  };

  const handleBrowseOutput = async () => {
    const picked = await pickNativeOutputDir();
    if (picked) setCustomOutputDir(picked);
  };

  const applyPreset = (preset: UserPreset) => {
    if (preset.category === "image") {
      setSubMode("image");
      setImgOpts({
        ...DEFAULT_IMG_OPTS,
        stripExif: defaultStripExif,
        ...(preset.options as Partial<ImageForgeOptions>),
      });
    } else {
      setSubMode("media");
      const nextVid = {
        ...DEFAULT_VID_OPTS,
        stripMetadata: defaultStripExif,
        ...(preset.options as Partial<VideoForgeOptions>),
      };
      setVidOpts(nextVid);
      setTargetMbDraft(String(nextVid.targetMb));
    }
  };

  const handleSavePreset = async () => {
    if (!presetName.trim()) return;
    const category =
      subMode === "image"
        ? "image"
        : vidOpts.mode === "extract_audio" || vidOpts.mode === "normalize_audio"
          ? "audio"
          : "video";
    const options = subMode === "image" ? { ...imgOpts } : { ...vidOpts };
    await api.savePreset(presetName.trim(), category, options);
    setPresetName("");
    await refreshPresets();
  };

  const handleRunBatch = async (onlySelected = false) => {
    if (filteredFiles.length === 0) return;
    setError("");
    if (subMode === "media" && isTrimRangeInvalid(vidOpts.trimStart, vidOpts.trimEnd)) {
      setError(t.grab.trimInvalidRange);
      return;
    }
    setRunning(true);
    try {
      const activeSrc =
        subMode === "image"
          ? selectedImagePath || imageFiles[0]?.path || ""
          : selectedMediaFile?.path || mediaFiles[0]?.path || "";
      const paths = onlySelected && activeSrc ? [activeSrc] : filteredFiles.map((f) => f.path);
      const outDir = customOutputDir.trim() || undefined;
      if (subMode === "image") {
        const res = await api.forgeImageRun(paths, imgOpts, outDir);
        if (res?.job?.id && activeSrc) {
          pendingImageJobRef.current = {
            jobId: res.job.id,
            srcPath: activeSrc,
            imgSig: imgPreviewSig,
          };
        }
      } else {
        const snapshotOpts: VideoForgeOptions = { ...vidOpts };
        const res = await api.forgeMediaRun(paths, snapshotOpts, outDir);
        if (res?.job?.id && activeSrc) {
          pendingMediaJobRef.current = {
            jobId: res.job.id,
            srcPath: activeSrc,
            options: snapshotOpts,
          };
        }
      }
      onJobCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const visiblePresets = presets.filter((p) =>
    subMode === "image"
      ? p.category === "image"
      : p.category === "video" || p.category === "audio",
  );
  const isLosslessFormat = ["png", "bmp", "tiff"].includes(imgOpts.format);
  const isLosslessAudio = ["flac", "wav"].includes(vidOpts.audioFormat);
  const qualityPct = Math.max(0, Math.min(100, ((imgOpts.quality - 20) / 80) * 100));
  const fallbackOutLabel = defaultOutputDir
    ? `${defaultOutputDir}\\${subMode === "image" ? "Forge_Images" : "Forge_Media"}`
    : "";

  const imgFxCount = countImageEffects(imgOpts);
  const mediaFxCount = countMediaEffects(vidOpts, Boolean(isAudioSelection));
  const activeLoudnessKey = customLoudness ? "custom" : loudnessPresetKey(vidOpts.targetLufs);

  const effectiveLosslessTrim =
    vidOpts.mode === "trim" &&
    vidOpts.lossless &&
    mediaFxCount === 0 &&
    (vidOpts.trimAction || "keep") !== "remove";

  const mediaOutputExt =
    vidOpts.mode === "webm"
      ? "webm"
      : vidOpts.mode === "gif"
        ? "gif"
        : vidOpts.mode === "extract_audio" || vidOpts.mode === "normalize_audio"
          ? vidOpts.audioFormat
          : vidOpts.mode === "trim" && (effectiveLosslessTrim || isAudioSelection) && selectedMediaFile?.ext
            ? selectedMediaFile.ext
            : "mp4";

  const trimInvalid = subMode === "media" && isTrimRangeInvalid(vidOpts.trimStart, vidOpts.trimEnd);

  const availableModes = isAudioSelection
    ? ([
        ["extract_audio", t.forge.modeExtractAudio],
        ["normalize_audio", t.forge.modeNormalizeAudio],
        ["trim", t.forge.modeTrim],
      ] as const)
    : ([
        ["target_mb", t.forge.modeTargetMb],
        ["trim", t.forge.modeTrim],
        ["webm", t.forge.modeWebm],
        ["gif", t.forge.modeGif],
        ["extract_audio", t.forge.modeExtractAudio],
        ["normalize_audio", t.forge.modeNormalizeAudio],
      ] as const);

  return (
    <div
      className="h-full max-w-[1520px] mx-auto flex flex-col gap-4"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-3">
          <div className="p-[2px] rounded-[6px] wolf-segmented inline-flex gap-[2px]">
            <button
              onClick={() => setSubMode("image")}
              className={`h-7 px-3 rounded-[4px] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                subMode === "image"
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              {t.forge.modeImages}
              {imageFiles.length > 0 && <span className="font-tech text-[11px] opacity-85">({imageFiles.length})</span>}
            </button>
            <button
              onClick={() => setSubMode("media")}
              className={`h-7 px-3 rounded-[4px] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                subMode === "media"
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              <Film className="w-3.5 h-3.5" />
              {t.forge.modeMedia}
              {mediaFiles.length > 0 && <span className="font-tech text-[11px] opacity-85">({mediaFiles.length})</span>}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {visiblePresets.map((p) => (
              <div
                key={p.id}
                className="inline-flex items-center rounded-[5px] wolf-card overflow-hidden hover:border-[var(--wm-gold-border)] transition-colors"
              >
                <button
                  onClick={() => applyPreset(p)}
                  className="px-2.5 py-1 text-[11.5px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] hover:bg-[var(--wm-accent-soft)] transition-colors cursor-pointer"
                >
                  {p.name}
                </button>
                {!p.builtin && (
                  <button
                    onClick={async () => {
                      await api.deletePreset(p.id);
                      await refreshPresets();
                    }}
                    className="px-1.5 py-1 text-[var(--wm-text-dim)] hover:text-rose-300 border-l border-[var(--wm-border)] cursor-pointer"
                    title={t.forge.deletePreset}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder={t.forge.presetNamePlaceholder}
            className="w-44 h-8 px-2.5 rounded-[6px] wolf-input text-[11.5px]"
          />
          <button
            disabled={!presetName.trim()}
            onClick={() => void handleSavePreset()}
            className="h-8 px-2.5 rounded-[6px] wolf-btn-secondary disabled:opacity-40 text-[var(--wm-gold)] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            {t.forge.savePreset}
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-2.5 rounded-[6px] bg-rose-500/12 border border-rose-500/30 text-[12px] text-rose-200 shrink-0">
          {error}
        </div>
      )}

      {skippedFiles.length > 0 && (
        <div className="px-4 py-2 rounded-[6px] bg-[var(--wm-accent-soft)] border border-[var(--wm-accent-border)] text-[11.5px] text-[var(--wm-gold)] flex items-center justify-between gap-3 shrink-0">
          <span className="truncate">
            {t.forge.skippedNotice} ({skippedFiles.length}): {skippedFiles.slice(0, 4).join(", ")}
            {skippedFiles.length > 4 ? "…" : ""}
          </span>
          {onDismissSkipped && (
            <button
              type="button"
              onClick={onDismissSkipped}
              className="text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      <div className="flex-1 min-h-0 pt-4 border-t border-[var(--wm-border)] grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-3 min-w-0 flex flex-col gap-3 min-h-0">
          <div
            className={`p-4 rounded-[8px] wolf-stage-well text-center transition-all shrink-0 ${
              dragActive ? "wolf-stage-well-active" : "hover:border-[var(--wm-border-strong)]"
            }`}
          >
            <Upload className="w-5 h-5 mx-auto text-[var(--wm-gold)] mb-1.5" />
            <p className="text-[12.5px] font-semibold text-[var(--wm-text)]">{t.forge.dropTitle}</p>
            <p className="text-[10.5px] text-[var(--wm-text-dim)] mt-0.5">{t.forge.dropSub}</p>
            <div className="mt-3 flex items-center justify-center gap-2">
              <button
                onClick={() => void handlePickFiles()}
                className="h-8 px-3.5 rounded-[6px] wolf-btn-primary text-[12px] font-semibold cursor-pointer"
              >
                {t.forge.addFiles}
              </button>
              <button
                onClick={() => void handlePickFolder()}
                className="h-8 px-3 rounded-[6px] wolf-btn-secondary text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
                {t.forge.addFolder}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-[11.5px] text-[var(--wm-text-muted)] shrink-0">
            <span>
              <strong className="font-tech text-[var(--wm-text)]">{filteredFiles.length}</strong> {t.forge.filesLoaded}
            </span>
            {filteredFiles.length > 0 && (
              <button
                onClick={() => onClearFiles(subMode)}
                className="text-rose-300/80 hover:text-rose-200 inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                {t.forge.clearList}
              </button>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-1">
            {filteredFiles.map((item) => {
              const selected =
                subMode === "image"
                  ? item.path === selectedImagePath
                  : item.path === (selectedMediaFile?.path || "");
              return (
                <div
                  key={item.path}
                  draggable={false}
                  onDragStart={(e) => e.preventDefault()}
                  onClick={() => {
                    if (item.kind === "image") setSelectedImagePath(item.path);
                    else setSelectedMediaPath(item.path);
                  }}
                  className={`px-2.5 py-2 rounded-[6px] border flex items-center gap-2.5 transition-colors cursor-pointer select-none ${
                    selected
                      ? "bg-[var(--wm-accent-soft)] border-[var(--wm-accent-border)]"
                      : "bg-white/[0.015] border-transparent hover:bg-white/[0.045] hover:border-[var(--wm-border)]"
                  }`}
                >
                  {item.kind === "image" ? (
                    <img
                      src={item.previewUrl}
                      alt={item.name}
                      draggable={false}
                      onDragStart={(e) => e.preventDefault()}
                      className="w-9 h-9 rounded-[4px] object-cover shrink-0 bg-black/40 border border-[var(--wm-border)] pointer-events-none"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-[4px] bg-[var(--wm-card-2)] border border-[var(--wm-border)] flex items-center justify-center shrink-0">
                      {item.kind === "audio" ? (
                        <Music className="w-4 h-4 text-[var(--wm-gold)]" />
                      ) : (
                        <Film className="w-4 h-4 text-[var(--wm-gold)]" />
                      )}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] font-medium text-[var(--wm-text)] truncate" title={item.path}>
                      {item.name}
                    </p>
                    <p className="font-tech text-[10px] text-[var(--wm-text-dim)]">
                      {item.ext.toUpperCase()} · {item.sizeText}
                    </p>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveFile(item.path);
                    }}
                    className="p-1 rounded-[4px] text-[var(--wm-text-dim)] hover:text-rose-300 hover:bg-white/[0.06] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-6 min-w-0 flex flex-col gap-2.5 min-h-0">
          {subMode === "image" ? (
            <>
              <div className="flex items-center justify-between gap-3 shrink-0">
                <span className="wolf-section-label flex-1">{t.forge.abPreview}</span>
                {abPreview && (
                  <div className="font-tech inline-flex items-center gap-2 text-[11px] px-2.5 py-0.5 rounded-[5px] wolf-card shrink-0">
                    <span className="text-[var(--wm-text-muted)]">{abPreview.beforeSizeText}</span>
                    <ArrowRight className="w-3 h-3 text-[var(--wm-gold)]" />
                    <span className="font-semibold text-[var(--wm-text)]">{abPreview.afterSizeText}</span>
                    <span
                      className={`font-bold ${
                        abPreview.savedPercent >= 0 ? "text-emerald-400" : "text-amber-300"
                      }`}
                    >
                      ({abPreview.savedPercent >= 0 ? `-${abPreview.savedPercent}%` : `+${Math.abs(abPreview.savedPercent)}%`})
                    </span>
                  </div>
                )}
              </div>

              {abPreview ? (
                <div className="relative flex-1 min-h-[340px]">
                  <ABSlider
                    beforeUrl={abPreview.beforeUrl}
                    afterUrl={abPreview.afterUrl}
                    beforeLabel={t.forge.abBefore}
                    afterLabel={t.forge.abAfter}
                    beforeMeta={`${abPreview.beforeDimensions} · ${abPreview.beforeSizeText}`}
                    afterMeta={`${abPreview.format.toUpperCase()}${!isLosslessFormat ? ` ${imgOpts.quality}%` : ""} · ${abPreview.afterDimensions} · ${abPreview.afterSizeText}`}
                    savedBadge={abPreview.fromSaved ? t.forge.savedOutputBadge : undefined}
                    heightClass="h-full"
                  />
                  {previewLoading && (
                    <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded-[5px] bg-black/85 border border-[var(--wm-gold-border)] text-[11px] text-[var(--wm-gold)] inline-flex items-center gap-1.5 z-20">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {t.forge.abUpdating}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex-1 min-h-[340px] rounded-[8px] wolf-stage-well flex flex-col items-center justify-center text-center px-8 gap-2">
                  <ImageIcon className="w-8 h-8 text-[var(--wm-text-dim)]" />
                  <p className="text-[13px] text-[var(--wm-text-muted)] max-w-sm">{t.forge.abSelectHint}</p>
                </div>
              )}
            </>
          ) : (
            <MediaCompareStage
              isActive={isActive && subMode === "media"}
              file={selectedMediaFile}
              mediaCount={mediaFiles.length}
              vidOpts={vidOpts}
              playerVolume={playerVolume}
              completedResult={completedMedia}
              onProbeChange={setActiveMediaProbe}
              onPlayerAudioChange={onPlayerAudioChange}
              onChangeTrim={(start, end) => {
                if (selectedMediaFile?.path) {
                  trimByFileRef.current[selectedMediaFile.path] = { start, end };
                }
                setVidOpts((o) => ({ ...o, trimStart: start, trimEnd: end }));
              }}
              onApplyVariantOptions={(opts) => {
                const next = { ...DEFAULT_VID_OPTS, ...opts };
                if (selectedMediaFile?.path) {
                  trimByFileRef.current[selectedMediaFile.path] = {
                    start: next.trimStart,
                    end: next.trimEnd,
                  };
                }
                setVidOpts(next);
                setTargetMbDraft(String(next.targetMb));
              }}
            />
          )}
        </div>

        <div className="lg:col-span-3 min-w-0 lg:border-l lg:border-[var(--wm-border)] lg:pl-5 pr-1 flex flex-col justify-between gap-4 min-h-0 overflow-y-auto overflow-x-hidden">
          <div className="space-y-4">
            <span className="wolf-section-label">{t.forge.exportSettings}</span>

            {subMode === "image" ? (
              <div className="space-y-3.5">
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.forge.format}</label>
                  <ThemedSelect
                    value={imgOpts.format}
                    onChange={(val) => setImgOpts((o) => ({ ...o, format: val }))}
                    options={[
                      { value: "webp", label: t.forge.fmtWebp },
                      { value: "jpg", label: t.forge.fmtJpg },
                      { value: "png", label: t.forge.fmtPng },
                      { value: "avif", label: t.forge.fmtAvif },
                      { value: "bmp", label: t.forge.fmtBmp },
                      { value: "tiff", label: t.forge.fmtTiff },
                    ]}
                  />
                </div>

                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] flex justify-between items-center mb-1">
                    <span>{t.forge.quality}</span>
                    <span className="font-tech text-[11px] text-[var(--wm-gold)] font-semibold">
                      {isLosslessFormat ? t.forge.losslessLabel : `${imgOpts.quality}%`}
                    </span>
                  </label>
                  <input
                    type="range"
                    disabled={isLosslessFormat}
                    min={20}
                    max={100}
                    value={imgOpts.quality}
                    onChange={(e) => setImgOpts((o) => ({ ...o, quality: Number(e.target.value) }))}
                    style={{ "--slider-pct": `${qualityPct}%` } as React.CSSProperties}
                    className="wolf-slider"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.forge.resize}</label>
                  <ThemedSelect
                    value={imgOpts.resizeMode}
                    onChange={(val) =>
                      setImgOpts((o) => ({
                        ...o,
                        resizeMode: val as ImageForgeOptions["resizeMode"],
                      }))
                    }
                    options={[
                      { value: "none", label: t.forge.resizeNone },
                      { value: "max_side", label: t.forge.resizeMaxSide },
                      { value: "percent", label: t.forge.resizePercent },
                      { value: "exact", label: t.forge.resizeExact },
                    ]}
                  />
                </div>

                {imgOpts.resizeMode === "max_side" && (
                  <div>
                    <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.forge.resizeMaxSide}</label>
                    <input
                      type="number"
                      value={imgOpts.maxSide}
                      onChange={(e) => setImgOpts((o) => ({ ...o, maxSide: Number(e.target.value) || 1024 }))}
                      className="font-tech w-full h-9 px-3 rounded-[6px] wolf-input text-[12px]"
                    />
                  </div>
                )}

                {imgOpts.resizeMode === "percent" && (
                  <div>
                    <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.forge.resizePercent}</label>
                    <input
                      type="number"
                      value={imgOpts.percent}
                      onChange={(e) => setImgOpts((o) => ({ ...o, percent: Number(e.target.value) || 50 }))}
                      className="font-tech w-full h-9 px-3 rounded-[6px] wolf-input text-[12px]"
                    />
                  </div>
                )}

                {imgOpts.resizeMode === "exact" && (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      value={imgOpts.width}
                      onChange={(e) => setImgOpts((o) => ({ ...o, width: Number(e.target.value) || 1920 }))}
                      className="font-tech w-full h-9 px-2.5 rounded-[6px] wolf-input text-[12px]"
                      placeholder={t.forge.widthPlaceholder}
                    />
                    <input
                      type="number"
                      value={imgOpts.height}
                      onChange={(e) => setImgOpts((o) => ({ ...o, height: Number(e.target.value) || 1080 }))}
                      className="font-tech w-full h-9 px-2.5 rounded-[6px] wolf-input text-[12px]"
                      placeholder={t.forge.heightPlaceholder}
                    />
                  </div>
                )}

                {/* Practical Image Adjustments */}
                <div className="rounded-[7px] wolf-card overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setImgFxOpen((v) => !v)}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--wm-text)] hover:bg-white/[0.03] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
                      {t.forge.effectsSection}
                      {imgFxCount > 0 && (
                        <span className="font-tech text-[10px] px-1.5 rounded-[4px] bg-[var(--wm-accent-soft)] text-[var(--wm-gold)]">
                          {imgFxCount}
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-[var(--wm-text-muted)] transition-transform ${
                        imgFxOpen ? "rotate-180 text-[var(--wm-gold)]" : ""
                      }`}
                    />
                  </button>

                  {imgFxOpen && (
                    <div className="px-3 pb-3 pt-1.5 border-t border-[var(--wm-border)] space-y-2.5">
                      <div>
                        <label className="text-[10.5px] text-[var(--wm-text-muted)] block mb-1">
                          {t.forge.rotateLabel}
                        </label>
                        <div className="grid grid-cols-4 gap-1">
                          {[0, 90, 180, 270].map((deg) => (
                            <button
                              key={deg}
                              type="button"
                              onClick={() => setImgOpts((o) => ({ ...o, rotate: deg }))}
                              className={`font-tech h-7 rounded-[4px] text-[11px] font-medium cursor-pointer ${
                                (imgOpts.rotate || 0) === deg ? "wolf-tile-active text-[var(--wm-gold)]" : "wolf-tile"
                              }`}
                            >
                              {deg}°
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center gap-4 pt-0.5">
                        <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--wm-text)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(imgOpts.flipH)}
                            onChange={(e) => setImgOpts((o) => ({ ...o, flipH: e.target.checked }))}
                          />
                          {t.forge.flipH}
                        </label>
                        <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--wm-text)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(imgOpts.grayscale)}
                            onChange={(e) => setImgOpts((o) => ({ ...o, grayscale: e.target.checked }))}
                          />
                          {t.forge.grayscale}
                        </label>
                      </div>

                      {(
                        [
                          ["brightness", t.forge.brightness, 50, 150],
                          ["contrast", t.forge.contrast, 50, 150],
                          ["saturation", t.forge.saturation, 0, 150],
                          ["sharpness", t.forge.sharpness, 50, 150],
                        ] as const
                      ).map(([field, label, min, max]) => {
                        const val = imgOpts[field] ?? 100;
                        const pct = ((val - min) / (max - min)) * 100;
                        return (
                          <div key={field}>
                            <div className="flex justify-between text-[10.5px] text-[var(--wm-text-muted)] mb-0.5">
                              <span>{label}</span>
                              <span className="font-tech text-[var(--wm-gold)]">{val}%</span>
                            </div>
                            <input
                              type="range"
                              min={min}
                              max={max}
                              value={val}
                              onChange={(e) =>
                                setImgOpts((o) => ({ ...o, [field]: Number(e.target.value) }))
                              }
                              style={{ "--slider-pct": `${pct}%` } as React.CSSProperties}
                              className="wolf-slider"
                            />
                          </div>
                        );
                      })}

                      {imgFxCount > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setImgOpts((o) => ({
                              ...o,
                              rotate: 0,
                              flipH: false,
                              grayscale: false,
                              brightness: 100,
                              contrast: 100,
                              saturation: 100,
                              sharpness: 100,
                            }))
                          }
                          className="w-full h-7 rounded-[5px] wolf-btn-secondary text-[11px] font-medium text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          {t.forge.resetEffects}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <BatchNamingControl
                  kind="image"
                  pattern={imgOpts.namePattern}
                  startIndex={imgOpts.startIndex}
                  outputExt={imgOpts.format}
                  samplePaths={imageFiles.map((f) => f.path)}
                  onChange={({ namePattern, startIndex }) =>
                    setImgOpts((o) => ({ ...o, namePattern, startIndex }))
                  }
                />

                <div className="space-y-2.5 pt-1">
                  <label className="flex items-center gap-2 text-[12px] text-[var(--wm-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={imgOpts.stripExif}
                      onChange={(e) => {
                        userToggledStripExifRef.current = true;
                        setImgOpts((o) => ({ ...o, stripExif: e.target.checked }));
                      }}
                    />
                    {t.forge.stripExif}
                  </label>
                  <label className="flex items-center gap-2 text-[12px] text-[var(--wm-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={imgOpts.preserveTree}
                      onChange={(e) => setImgOpts((o) => ({ ...o, preserveTree: e.target.checked }))}
                    />
                    {t.forge.preserveTree}
                  </label>
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1.5">{t.forge.mediaMode}</label>
                  <div className="grid grid-cols-1 gap-1.5">
                    {availableModes.map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setVidOpts((o) => ({ ...o, mode: id }))}
                        className={`px-3 py-2 rounded-[6px] text-left text-[12px] font-medium cursor-pointer ${
                          vidOpts.mode === id ? "wolf-tile-active" : "wolf-tile"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {vidOpts.mode === "trim" && (
                  <div className="space-y-1">
                    <div className="p-[2px] rounded-[6px] wolf-segmented grid grid-cols-2 gap-[2px]">
                      <button
                        type="button"
                        onClick={() => setVidOpts((o) => ({ ...o, trimAction: "keep" }))}
                        className={`h-7 px-2 rounded-[4px] text-[11px] font-semibold transition-colors cursor-pointer ${
                          (vidOpts.trimAction || "keep") === "keep"
                            ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)]"
                            : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
                        }`}
                      >
                        {t.forge.trimActionKeep}
                      </button>
                      <button
                        type="button"
                        onClick={() => setVidOpts((o) => ({ ...o, trimAction: "remove" }))}
                        className={`h-7 px-2 rounded-[4px] text-[11px] font-semibold transition-colors cursor-pointer ${
                          vidOpts.trimAction === "remove"
                            ? "bg-rose-500/80 text-white"
                            : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
                        }`}
                      >
                        {t.forge.trimActionRemove}
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.grab.start}</label>
                    <input
                      value={vidOpts.trimStart}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (selectedMediaFile?.path) {
                          trimByFileRef.current[selectedMediaFile.path] = {
                            start: val,
                            end: vidOpts.trimEnd,
                          };
                        }
                        setVidOpts((o) => ({ ...o, trimStart: val }));
                      }}
                      placeholder="0:00"
                      className="font-tech w-full h-9 px-2.5 rounded-[6px] wolf-input text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.grab.end}</label>
                    <input
                      value={vidOpts.trimEnd}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (selectedMediaFile?.path) {
                          trimByFileRef.current[selectedMediaFile.path] = {
                            start: vidOpts.trimStart,
                            end: val,
                          };
                        }
                        setVidOpts((o) => ({ ...o, trimEnd: val }));
                      }}
                      placeholder="0:30"
                      className="font-tech w-full h-9 px-2.5 rounded-[6px] wolf-input text-[12px]"
                    />
                  </div>
                </div>
                {trimInvalid && (
                  <p className="text-[11px] text-rose-300 leading-snug">{t.grab.trimInvalidRange}</p>
                )}

                {vidOpts.mode === "target_mb" && (
                  <div className="space-y-2">
                    <label className="text-[11px] text-[var(--wm-text-muted)] block">{t.forge.targetMb}</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={targetMbDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (!/^[0-9.,]*$/.test(raw)) return;
                        setTargetMbDraft(raw);
                        const parsed = Number(raw.replace(",", "."));
                        if (Number.isFinite(parsed) && parsed >= 0.2) {
                          setVidOpts((o) => ({ ...o, targetMb: parsed }));
                        }
                      }}
                      onBlur={() => {
                        const parsed = Number(targetMbDraft.replace(",", "."));
                        const clamped = Number.isFinite(parsed) && parsed >= 0.2 ? Math.round(parsed * 100) / 100 : 9.5;
                        setVidOpts((o) => ({ ...o, targetMb: clamped }));
                        setTargetMbDraft(String(clamped));
                      }}
                      className="font-tech w-full h-9 px-3 rounded-[6px] wolf-input text-[12px]"
                    />
                    <div className="flex gap-1.5">
                      {[9.5, 19, 48].map((mb) => {
                        const active = Math.abs(vidOpts.targetMb - mb) < 0.01;
                        return (
                          <button
                            key={mb}
                            type="button"
                            onClick={() => {
                              setVidOpts((o) => ({ ...o, targetMb: mb }));
                              setTargetMbDraft(String(mb));
                            }}
                            className={`font-tech flex-1 h-7 rounded-[5px] text-[11px] font-medium cursor-pointer ${
                              active ? "wolf-tile-active text-[var(--wm-gold)]" : "wolf-tile"
                            }`}
                          >
                            {mb === 9.5 ? "10 MB" : mb === 19 ? "20 MB" : "50 MB"}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {vidOpts.mode === "trim" && (
                  <div className="space-y-1">
                    {(() => {
                      const forceReencode = mediaFxCount > 0 || vidOpts.trimAction === "remove";
                      return (
                        <>
                          <label
                            className={`flex items-center gap-2 text-[12px] ${
                              forceReencode
                                ? "text-[var(--wm-text-dim)] cursor-not-allowed"
                                : "text-[var(--wm-text)] cursor-pointer"
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={forceReencode}
                              checked={forceReencode ? false : vidOpts.lossless}
                              onChange={(e) =>
                                setVidOpts((o) => ({
                                  ...o,
                                  lossless: e.target.checked,
                                  losslessV2: true,
                                }))
                              }
                            />
                            {t.forge.losslessCut}
                          </label>
                          {vidOpts.trimAction === "remove" ? (
                            <p className="text-[10.5px] text-[var(--wm-gold)]">{t.forge.losslessDisabledCutOut}</p>
                          ) : mediaFxCount > 0 ? (
                            <p className="text-[10.5px] text-[var(--wm-gold)]">{t.forge.losslessDisabledFx}</p>
                          ) : (
                            <p className="text-[10.5px] text-[var(--wm-text-dim)] leading-snug">
                              {vidOpts.lossless ? t.forge.losslessCopyHint : t.forge.losslessExactHint}
                            </p>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}

                {vidOpts.mode === "gif" && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.forge.gifFps}</label>
                      <input
                        type="number"
                        min={5}
                        max={30}
                        value={vidOpts.gifFps}
                        onChange={(e) => setVidOpts((o) => ({ ...o, gifFps: Number(e.target.value) || 15 }))}
                        className="font-tech w-full h-9 px-2.5 rounded-[6px] wolf-input text-[12px]"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.forge.gifWidth}</label>
                      <input
                        type="number"
                        min={160}
                        max={1280}
                        value={vidOpts.gifWidth}
                        onChange={(e) => setVidOpts((o) => ({ ...o, gifWidth: Number(e.target.value) || 540 }))}
                        className="font-tech w-full h-9 px-2.5 rounded-[6px] wolf-input text-[12px]"
                      />
                    </div>
                  </div>
                )}

                {(vidOpts.mode === "extract_audio" || vidOpts.mode === "normalize_audio") && (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                          {t.forge.audioFormat}
                        </label>
                        <ThemedSelect
                          compact
                          value={vidOpts.audioFormat}
                          onChange={(val) => setVidOpts((o) => ({ ...o, audioFormat: val }))}
                          options={[
                            { value: "mp3", label: "MP3" },
                            { value: "flac", label: "FLAC (Lossless)" },
                            { value: "wav", label: "WAV (16-bit)" },
                            { value: "opus", label: "OPUS" },
                            { value: "m4a", label: "M4A (AAC)" },
                            { value: "ogg", label: "OGG Vorbis" },
                          ]}
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                          {t.forge.audioBitrate}
                        </label>
                        <ThemedSelect
                          compact
                          disabled={isLosslessAudio}
                          value={isLosslessAudio ? "auto" : vidOpts.audioBitrate}
                          onChange={(val) => setVidOpts((o) => ({ ...o, audioBitrate: val }))}
                          options={[
                            {
                              value: "auto",
                              label: isLosslessAudio
                                ? t.forge.losslessLabel
                                : activeMediaProbe?.audioBitrateKbps && !activeMediaProbe.audioLossless
                                  ? `Auto (~${activeMediaProbe.audioBitrateKbps}k)`
                                  : t.forge.audioBitrateAuto,
                            },
                            { value: "320k", label: "320 kbps" },
                            { value: "256k", label: "256 kbps" },
                            { value: "192k", label: "192 kbps" },
                            { value: "160k", label: "160 kbps" },
                            { value: "128k", label: "128 kbps" },
                            { value: "96k", label: "96 kbps" },
                          ]}
                        />
                      </div>
                    </div>

                    {!isLosslessAudio &&
                      vidOpts.audioBitrate !== "auto" &&
                      activeMediaProbe &&
                      !activeMediaProbe.audioLossless &&
                      (activeMediaProbe.audioBitrateKbps || 0) > 0 &&
                      parseInt(vidOpts.audioBitrate, 10) > (activeMediaProbe.audioBitrateKbps || 0) + 24 && (
                        <p className="text-[10.5px] text-[var(--wm-gold)] leading-snug">
                          {t.forge.bitrateUpscaleNote
                            .replace("{src}", String(activeMediaProbe.audioBitrateKbps))
                            .replace("{dst}", vidOpts.audioBitrate.replace("k", " kbps"))}
                        </p>
                      )}

                    {vidOpts.mode === "extract_audio" && (
                      <label className="flex items-center gap-2 text-[12px] text-[var(--wm-text)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={vidOpts.normalizeLufs}
                          onChange={(e) => setVidOpts((o) => ({ ...o, normalizeLufs: e.target.checked }))}
                        />
                        {t.forge.modeNormalizeAudio}
                      </label>
                    )}

                    {(vidOpts.mode === "normalize_audio" || vidOpts.normalizeLufs) && (
                      <div className="space-y-1.5">
                        <label className="text-[11px] text-[var(--wm-text-muted)] block">
                          {t.forge.loudnessLabel}
                        </label>
                        <ThemedSelect
                          compact
                          value={activeLoudnessKey}
                          onChange={(val) => {
                            if (val === "standard") {
                              setCustomLoudness(false);
                              setVidOpts((o) => ({ ...o, targetLufs: -14 }));
                            } else if (val === "loud") {
                              setCustomLoudness(false);
                              setVidOpts((o) => ({ ...o, targetLufs: -11 }));
                            } else if (val === "soft") {
                              setCustomLoudness(false);
                              setVidOpts((o) => ({ ...o, targetLufs: -16 }));
                            } else {
                              setCustomLoudness(true);
                            }
                          }}
                          options={[
                            { value: "standard", label: t.forge.loudnessStandard },
                            { value: "loud", label: t.forge.loudnessLoud },
                            { value: "soft", label: t.forge.loudnessSoft },
                            { value: "custom", label: t.forge.loudnessCustom },
                          ]}
                        />
                        {activeLoudnessKey === "custom" && (
                          <input
                            type="number"
                            step={0.5}
                            value={vidOpts.targetLufs}
                            onChange={(e) => setVidOpts((o) => ({ ...o, targetLufs: Number(e.target.value) || -14 }))}
                            className="font-tech w-full h-8 px-2.5 rounded-[6px] wolf-input text-[12px]"
                          />
                        )}
                        <p className="text-[10.5px] text-[var(--wm-text-dim)] leading-snug">
                          {t.forge.loudnessHint}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* Practical Audio & Video Adjustments */}
                <div className="rounded-[7px] wolf-card overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setMediaFxOpen((v) => !v)}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--wm-text)] hover:bg-white/[0.03] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
                      {t.forge.effectsSection}
                      {mediaFxCount > 0 && (
                        <span className="font-tech text-[10px] px-1.5 rounded-[4px] bg-[var(--wm-accent-soft)] text-[var(--wm-gold)]">
                          {mediaFxCount}
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-[var(--wm-text-muted)] transition-transform ${
                        mediaFxOpen ? "rotate-180 text-[var(--wm-gold)]" : ""
                      }`}
                    />
                  </button>

                  {mediaFxOpen && (
                    <div className="px-3 pb-3 pt-2 border-t border-[var(--wm-border)] space-y-2.5">
                      {!isAudioSelection && (
                        <>
                          <div>
                            <label className="text-[10.5px] text-[var(--wm-text-muted)] block mb-1">
                              {t.forge.rotateLabel}
                            </label>
                            <div className="grid grid-cols-4 gap-1">
                              {[0, 90, 180, 270].map((deg) => (
                                <button
                                  key={deg}
                                  type="button"
                                  onClick={() => setVidOpts((o) => ({ ...o, rotate: deg }))}
                                  className={`font-tech h-7 rounded-[4px] text-[11px] font-medium cursor-pointer ${
                                    (vidOpts.rotate || 0) === deg
                                      ? "wolf-tile-active text-[var(--wm-gold)]"
                                      : "wolf-tile"
                                  }`}
                                >
                                  {deg}°
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--wm-text)] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(vidOpts.flipH)}
                                onChange={(e) => setVidOpts((o) => ({ ...o, flipH: e.target.checked }))}
                              />
                              {t.forge.flipH}
                            </label>
                            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--wm-text)] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(vidOpts.muteAudio)}
                                onChange={(e) => setVidOpts((o) => ({ ...o, muteAudio: e.target.checked }))}
                              />
                              {t.forge.muteAudio}
                            </label>
                          </div>
                        </>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10.5px] text-[var(--wm-text-muted)] block mb-1">
                            {t.forge.speedLabel}
                          </label>
                          <ThemedSelect
                            compact
                            value={String(vidOpts.speed ?? 1)}
                            onChange={(val) => setVidOpts((o) => ({ ...o, speed: Number(val) || 1 }))}
                            options={[
                              { value: "0.5", label: "0.5×" },
                              { value: "0.75", label: "0.75×" },
                              { value: "1", label: "1.0×" },
                              { value: "1.25", label: "1.25×" },
                              { value: "1.5", label: "1.5×" },
                              { value: "2", label: "2.0×" },
                            ]}
                          />
                        </div>
                        <div>
                          <label className="text-[10.5px] text-[var(--wm-text-muted)] block mb-1">
                            {t.forge.eqLabel}
                          </label>
                          <ThemedSelect
                            compact
                            disabled={!isAudioSelection && Boolean(vidOpts.muteAudio)}
                            value={vidOpts.eqPreset || "none"}
                            onChange={(val) =>
                              setVidOpts((o) => ({
                                ...o,
                                eqPreset: val as VideoForgeOptions["eqPreset"],
                              }))
                            }
                            options={[
                              { value: "none", label: t.forge.eqNone },
                              { value: "voice", label: t.forge.eqVoice },
                              { value: "bass", label: t.forge.eqBass },
                              { value: "radio", label: t.forge.eqRadio },
                            ]}
                          />
                        </div>
                      </div>

                      {(!vidOpts.muteAudio || isAudioSelection) && (
                        <div>
                          <div className="flex justify-between text-[10.5px] text-[var(--wm-text-muted)] mb-0.5">
                            <span>{t.forge.volumeDb}</span>
                            <span className="font-tech text-[var(--wm-gold)]">
                              {(vidOpts.volumeDb || 0) > 0 ? `+${vidOpts.volumeDb}` : vidOpts.volumeDb || 0} dB
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-12}
                            max={12}
                            step={0.5}
                            value={vidOpts.volumeDb || 0}
                            onChange={(e) =>
                              setVidOpts((o) => ({ ...o, volumeDb: Number(e.target.value) }))
                            }
                            style={{
                              "--slider-pct": `${(((vidOpts.volumeDb || 0) + 12) / 24) * 100}%`,
                            } as React.CSSProperties}
                            className="wolf-slider"
                          />
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10.5px] text-[var(--wm-text-muted)] block mb-1">
                            {t.forge.fadeIn}
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={5}
                            step={0.5}
                            value={vidOpts.fadeInSec || 0}
                            onChange={(e) =>
                              setVidOpts((o) => ({
                                ...o,
                                fadeInSec: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                              }))
                            }
                            className="font-tech w-full h-8 px-2.5 rounded-[6px] wolf-input text-[12px]"
                          />
                        </div>
                        <div>
                          <label className="text-[10.5px] text-[var(--wm-text-muted)] block mb-1">
                            {t.forge.fadeOut}
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={5}
                            step={0.5}
                            value={vidOpts.fadeOutSec || 0}
                            onChange={(e) =>
                              setVidOpts((o) => ({
                                ...o,
                                fadeOutSec: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                              }))
                            }
                            className="font-tech w-full h-8 px-2.5 rounded-[6px] wolf-input text-[12px]"
                          />
                        </div>
                      </div>

                      {mediaFxCount > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setVidOpts((o) => ({
                              ...o,
                              rotate: 0,
                              flipH: false,
                              muteAudio: false,
                              volumeDb: 0,
                              fadeInSec: 0,
                              fadeOutSec: 0,
                              speed: 1,
                              eqPreset: "none",
                            }))
                          }
                          className="w-full h-7 rounded-[5px] wolf-btn-secondary text-[11px] font-medium text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          {t.forge.resetEffects}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <BatchNamingControl
                  kind="media"
                  pattern={vidOpts.namePattern}
                  startIndex={vidOpts.startIndex}
                  outputExt={mediaOutputExt}
                  actionMode={vidOpts.mode}
                  samplePaths={mediaFiles.map((f) => f.path)}
                  onChange={({ namePattern, startIndex }) =>
                    setVidOpts((o) => ({ ...o, namePattern, startIndex }))
                  }
                />

                <div className="space-y-2 pt-0.5">
                  <label className="flex items-center gap-2 text-[12px] text-[var(--wm-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(vidOpts.stripMetadata)}
                      onChange={(e) => {
                        userToggledStripMediaRef.current = true;
                        setVidOpts((o) => ({ ...o, stripMetadata: e.target.checked }));
                      }}
                    />
                    {t.forge.stripMetadata}
                  </label>
                  <label className="flex items-center gap-2 text-[12px] text-[var(--wm-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={vidOpts.preserveTree}
                      onChange={(e) => setVidOpts((o) => ({ ...o, preserveTree: e.target.checked }))}
                    />
                    {t.forge.preserveTree}
                  </label>
                </div>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-[var(--wm-border)] space-y-3 shrink-0">
            <div className="space-y-1.5">
              <label className="text-[11px] text-[var(--wm-text-muted)] block">{t.topbar.outputDir}</label>
              <div className="flex gap-1.5">
                <input
                  value={customOutputDir}
                  onChange={(e) => setCustomOutputDir(e.target.value)}
                  placeholder={fallbackOutLabel}
                  className="flex-1 h-8 px-2.5 rounded-[6px] wolf-input text-[11.5px] placeholder-[var(--wm-text-dim)]"
                />
                <button
                  onClick={() => void handleBrowseOutput()}
                  className="h-8 px-2.5 rounded-[6px] wolf-btn-secondary text-[var(--wm-gold)] cursor-pointer"
                  title={t.toolsModal.browse}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {filteredFiles.length > 1 ? (
              <div className="space-y-2">
                <button
                  disabled={running}
                  onClick={() => void handleRunBatch(true)}
                  className="w-full h-10 px-3 rounded-[6px] wolf-btn-primary disabled:opacity-40 font-semibold text-[12.5px] inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                  <span className="truncate">{t.forge.runSelected}</span>
                </button>
                <button
                  disabled={running}
                  onClick={() => void handleRunBatch(false)}
                  className="w-full h-8 px-3 rounded-[6px] wolf-btn-secondary disabled:opacity-40 font-medium text-[11.5px] text-[var(--wm-gold)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span className="truncate">
                    {t.forge.runAll} ({filteredFiles.length})
                  </span>
                </button>
              </div>
            ) : (
              <button
                disabled={running || filteredFiles.length === 0}
                onClick={() => void handleRunBatch(false)}
                className="w-full h-10 rounded-[6px] wolf-btn-primary disabled:opacity-40 font-semibold text-[13px] inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                {t.forge.runBatch} ({filteredFiles.length})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
