import { useEffect, useMemo, useRef, useState } from "react";
import {
  Cpu,
  ShieldAlert,
  CheckCircle2,
  Trash2,
  Download,
  Upload,
  FolderPlus,
  Sparkles,
  Eye,
  Play,
  Loader2,
  X,
  Image as ImageIcon,
  Music,
  FolderOpen,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { api, pickNativeFiles, pickNativeFolder, pickNativeOutputDir } from "../../api/client";
import { ABSlider } from "../../components/ABSlider";
import { AudioABPlayer, type AudioABTrack } from "../../components/AudioABPlayer";
import { ThemedSelect } from "../../components/ThemedSelect";
import type {
  EnhanceInstallState,
  EnhanceModel,
  EnhancePreviewResult,
  HardwareProfile,
  MediaFileItem,
  QueueJob,
} from "../../types/api";

interface EnhanceViewProps {
  isActive?: boolean;
  hardware: HardwareProfile | null;
  files: MediaFileItem[];
  queueJobs?: QueueJob[];
  modelsRefreshKey?: number;
  defaultOutputDir: string;
  playerVolume: number;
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

export function EnhanceView({
  isActive = true,
  hardware,
  files,
  queueJobs = [],
  modelsRefreshKey = 0,
  defaultOutputDir,
  playerVolume,
  configLoaded,
  savedUiState,
  skippedFiles = [],
  onDismissSkipped,
  onSaveUiState,
  onAddPaths,
  onRemoveFile,
  onClearFiles,
  onJobCreated,
}: EnhanceViewProps) {
  const { lang, t } = useI18n();
  const [models, setModels] = useState<EnhanceModel[]>([]);
  const [installState, setInstallState] = useState<EnhanceInstallState | null>(null);
  const [activeModelId, setActiveModelId] = useState<string>("realesrgan-vulkan");
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [preview, setPreview] = useState<EnhancePreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [customOutputDir, setCustomOutputDir] = useState("");

  // Per-engine options
  const [upscaleVariant, setUpscaleVariant] = useState("realesrgan-x4plus");
  const [upscaleScale, setUpscaleScale] = useState("4");
  const [denoiseLevel, setDenoiseLevel] = useState("balanced");
  const [splitStems, setSplitStems] = useState("both");
  const [audioFmt, setAudioFmt] = useState("wav");
  const hydratedRef = useRef(false);
  const readyToSaveRef = useRef(false);
  const pendingCompareRef = useRef<{ jobId: string; modelId: string; beforePath: string } | null>(null);
  const prevEnhanceCountsRef = useRef({ img: 0, media: 0 });

  useEffect(() => {
    if (!configLoaded || hydratedRef.current) return;
    hydratedRef.current = true;
    if (savedUiState) {
      if (typeof savedUiState.activeModelId === "string" && savedUiState.activeModelId) {
        setActiveModelId(savedUiState.activeModelId);
      }
      if (typeof savedUiState.upscaleVariant === "string" && savedUiState.upscaleVariant) {
        setUpscaleVariant(savedUiState.upscaleVariant);
      }
      if (typeof savedUiState.upscaleScale === "string" && savedUiState.upscaleScale) {
        setUpscaleScale(savedUiState.upscaleScale);
      }
      if (typeof savedUiState.denoiseLevel === "string" && savedUiState.denoiseLevel) {
        setDenoiseLevel(savedUiState.denoiseLevel);
      }
      if (typeof savedUiState.splitStems === "string" && savedUiState.splitStems) {
        setSplitStems(savedUiState.splitStems);
      }
      if (typeof savedUiState.audioFmt === "string" && savedUiState.audioFmt) {
        setAudioFmt(savedUiState.audioFmt);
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
    onSaveUiState({
      activeModelId,
      upscaleVariant,
      upscaleScale,
      denoiseLevel,
      splitStems,
      audioFmt,
      customOutputDir,
    });
  }, [
    activeModelId,
    upscaleVariant,
    upscaleScale,
    denoiseLevel,
    splitStems,
    audioFmt,
    customOutputDir,
    onSaveUiState,
  ]);

  const loadModels = async () => {
    try {
      const res = await api.getEnhanceModels();
      setModels(res.models);
      if (res.install) setInstallState(res.install);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadModels();
  }, [modelsRefreshKey, isActive]);

  // Automatically load completed Enhance result into the A/B preview stage
  useEffect(() => {
    const pending = pendingCompareRef.current;
    if (!pending) return;
    const match = queueJobs.find((j) => j.id === pending.jobId);
    if (!match) return;
    if (match.status === "failed" || match.status === "cancelled") {
      pendingCompareRef.current = null;
      return;
    }
    if (match.status === "completed" && match.output_paths.length > 0) {
      pendingCompareRef.current = null;
      void api
        .enhanceCompare({
          beforePath: pending.beforePath,
          outputPaths: match.output_paths,
          modelId: pending.modelId,
        })
        .then((res) => setPreview(res))
        .catch(() => {});
    }
  }, [queueJobs]);

  useEffect(() => {
    if (!installState?.active) return;
    const id = setInterval(() => void loadModels(), 800);
    return () => clearInterval(id);
  }, [installState?.active]);

  const activeModel = models.find((m) => m.id === activeModelId) || models[0] || null;
  const isImageEngine = activeModel?.category === "image_upscale";

  // Auto-switch Enhance engine when user drops/adds an image while on audio (or audio while on image)
  useEffect(() => {
    const imgCount = files.filter((f) => f.kind === "image").length;
    const mediaCount = files.filter((f) => f.kind === "audio" || f.kind === "video").length;
    const prev = prevEnhanceCountsRef.current;
    prevEnhanceCountsRef.current = { img: imgCount, media: mediaCount };

    const addedImg = imgCount > prev.img;
    const addedMedia = mediaCount > prev.media;
    if (addedImg && !addedMedia && !isImageEngine) {
      setActiveModelId("realesrgan-vulkan");
      setPreview(null);
    } else if (addedMedia && !addedImg && isImageEngine) {
      setActiveModelId("deepfilternet-denoise");
      setPreview(null);
    }
  }, [files, isImageEngine]);

  const filteredFiles = useMemo(
    () => files.filter((f) => (isImageEngine ? f.kind === "image" : f.kind === "audio" || f.kind === "video")),
    [files, isImageEngine],
  );

  useEffect(() => {
    if (filteredFiles.length === 0) {
      setSelectedPath("");
      setPreview(null);
      return;
    }
    if (!filteredFiles.some((f) => f.path === selectedPath)) {
      setSelectedPath(filteredFiles[0].path);
      setPreview(null);
    }
  }, [filteredFiles, selectedPath]);

  const buildOptions = (): Record<string, unknown> => {
    if (activeModelId === "realesrgan-vulkan") {
      return {
        variant: upscaleVariant,
        scale: Number(upscaleScale) || 4,
        tileSize: hardware?.recommended_tile_size || 256,
      };
    }
    if (activeModelId === "deepfilternet-denoise") {
      return {
        denoiseLevel,
        audioFormat: audioFmt,
      };
    }
    return {
      stems: splitStems,
      audioFormat: audioFmt,
      chunkSec: hardware?.recommended_audio_chunk_sec || 60,
    };
  };

  const handleInstallModel = async (id: string) => {
    setError("");
    try {
      await api.installEnhanceModel(id);
      await loadModels();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePreview = async () => {
    if (!selectedPath || !activeModel) return;
    setError("");
    setPreviewing(true);
    try {
      const res = await api.enhancePreview({
        path: selectedPath,
        modelId: activeModel.id,
        options: buildOptions(),
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewing(false);
    }
  };

  const handleRun = async (onlySelected = false) => {
    if (filteredFiles.length === 0 || !activeModel) return;
    setError("");
    setRunning(true);
    try {
      const activeSrc = selectedPath || filteredFiles[0]?.path || "";
      const paths = onlySelected && activeSrc ? [activeSrc] : filteredFiles.map((f) => f.path);
      const res = await api.enhanceRun({
        files: paths,
        modelId: activeModel.id,
        options: buildOptions(),
        outputDir: customOutputDir.trim() || undefined,
      });
      if (res?.job?.id && activeSrc) {
        pendingCompareRef.current = {
          jobId: res.job.id,
          modelId: activeModel.id,
          beforePath: activeSrc,
        };
      }
      onJobCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const modeLabel =
    hardware?.backend_mode === "directml_vulkan"
      ? t.enhance.modeGpu
      : hardware?.backend_mode === "vulkan_igpu"
        ? t.enhance.modeIgpu
        : t.enhance.modeCpu;

  const selectedFile = filteredFiles.find((f) => f.path === selectedPath) || null;
  const origAudioTracks: AudioABTrack[] = useMemo(
    () =>
      selectedFile && selectedFile.kind !== "image"
        ? [{ id: "orig", label: t.enhance.previewOriginal, url: selectedFile.previewUrl }]
        : [],
    [selectedFile, t.enhance.previewOriginal],
  );
  const audioTracks: AudioABTrack[] = useMemo(() => {
    if (!preview || preview.kind !== "audio") return [];
    const list: AudioABTrack[] = [
      { id: "orig", label: t.enhance.previewOriginal, url: preview.beforeUrl },
      {
        id: "main",
        label: activeModelId === "mdx-net-vocal" ? t.enhance.previewVocals : t.enhance.previewEnhanced,
        url: preview.afterUrl,
      },
    ];
    if (preview.secondaryAfterUrl) {
      list.push({ id: "inst", label: t.enhance.previewInst, url: preview.secondaryAfterUrl });
    }
    return list;
  }, [preview, activeModelId, t.enhance]);

  const fallbackOutLabel = defaultOutputDir ? `${defaultOutputDir}\\Enhanced` : "";

  return (
    <div className="h-full max-w-[1520px] mx-auto flex flex-col gap-4">
      <div className="space-y-3 shrink-0">
        {hardware && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2 rounded-[8px] wolf-card text-[11.5px]">
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--wm-text)]">
                <Cpu className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
                {hardware.primary_gpu}
              </span>
              <span className="font-tech text-[var(--wm-gold)]">
                {hardware.vram_gb > 0 ? `${hardware.vram_gb} GB VRAM` : t.enhance.vramShared}
              </span>
              <span className="font-tech text-[var(--wm-text-muted)]">
                {t.enhance.tileGuard}: {hardware.recommended_tile_size}px · {t.enhance.chunkGuard}:{" "}
                {hardware.recommended_audio_chunk_sec}s
              </span>
            </div>
            <span
              className={`font-tech text-[11px] font-medium ${
                hardware.backend_mode === "directml_vulkan" ? "text-emerald-400" : "text-[var(--wm-gold)]"
              }`}
            >
              {modeLabel}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {models.map((m) => {
            const active = m.id === activeModelId;
            const isInstallingThis = Boolean(installState?.active && installState.modelId === m.id);
            return (
              <div
                key={m.id}
                onClick={() => {
                  setActiveModelId(m.id);
                  setPreview(null);
                  setError("");
                }}
                className={`p-3 rounded-[8px] transition-colors cursor-pointer flex flex-col justify-between gap-2 min-w-0 ${
                  active ? "wolf-tile-active" : "wolf-tile"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-[var(--wm-text)] truncate">{m.name}</p>
                    <p className="text-[11px] text-[var(--wm-text-muted)] line-clamp-1 mt-0.5">
                      {lang === "pl" ? m.descriptionPl : m.descriptionEn}
                    </p>
                  </div>
                  <span className="font-tech text-[10px] text-[var(--wm-gold)] shrink-0">~{m.sizeMb} MB</span>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--wm-border)]/70">
                  {m.installed ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {t.enhance.installed}
                    </span>
                  ) : isInstallingThis ? (
                    <span className="font-tech inline-flex items-center gap-1.5 text-[11px] text-[var(--wm-gold)]">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {Math.round(installState?.progress || 0)}%
                    </span>
                  ) : (
                    <span className="text-[11px] text-[var(--wm-text-dim)]">{t.enhance.notInstalled}</span>
                  )}

                  {!m.installed && (
                    <button
                      type="button"
                      disabled={Boolean(installState?.active)}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleInstallModel(m.id);
                      }}
                      className="h-6 px-2.5 rounded-[4px] wolf-btn-secondary disabled:opacity-40 text-[10.5px] font-medium text-[var(--wm-gold)] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      {t.enhance.installModel}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {(error || installState?.error) && (
          <div className="px-3.5 py-2 rounded-[6px] bg-rose-500/12 border border-rose-500/30 text-[12px] text-rose-200">
            {error || installState?.error}
          </div>
        )}

        {skippedFiles.length > 0 && (
          <div className="px-3.5 py-2 rounded-[6px] bg-[var(--wm-accent-soft)] border border-[var(--wm-accent-border)] text-[11.5px] text-[var(--wm-gold)] flex items-center justify-between gap-3">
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
      </div>

      <div className="flex-1 min-h-0 pt-3 border-t border-[var(--wm-border)] grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-3 min-w-0 flex flex-col gap-3 min-h-0">
          <div className="p-4 rounded-[8px] wolf-stage-well text-center shrink-0">
            <Upload className="w-5 h-5 mx-auto text-[var(--wm-gold)] mb-1.5" />
            <p className="text-[12.5px] font-semibold text-[var(--wm-text)]">
              {isImageEngine ? t.enhance.addImageFiles : t.enhance.addAudioFiles}
            </p>
            <div className="mt-3 flex items-center justify-center gap-2">
              <button
                onClick={async () => {
                  const picked = await pickNativeFiles(isImageEngine ? "image" : "video");
                  if (picked.length > 0) await onAddPaths(picked);
                }}
                className="h-8 px-3.5 rounded-[6px] wolf-btn-primary text-[12px] font-semibold cursor-pointer"
              >
                {t.forge.addFiles}
              </button>
              <button
                onClick={async () => {
                  const picked = await pickNativeFolder();
                  if (picked.length > 0) await onAddPaths(picked);
                }}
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
                onClick={() => onClearFiles(isImageEngine ? "image" : "media")}
                className="text-rose-300/80 hover:text-rose-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                {t.forge.clearList}
              </button>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-1">
            {filteredFiles.map((item) => {
              const selected = item.path === selectedPath;
              return (
                <div
                  key={item.path}
                  draggable={false}
                  onDragStart={(e) => e.preventDefault()}
                  onClick={() => {
                    setSelectedPath(item.path);
                    setPreview(null);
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
                      <Music className="w-4 h-4 text-[var(--wm-gold)]" />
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
                    className="p-1 rounded-[4px] text-[var(--wm-text-dim)] hover:text-rose-300 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-6 min-w-0 flex flex-col gap-2.5 min-h-0">
          <span className="wolf-section-label shrink-0">{t.forge.abPreview}</span>
          {preview ? (
            preview.kind === "image" ? (
              <div className="flex-1 min-h-[320px]">
                <ABSlider
                  beforeUrl={preview.beforeUrl}
                  afterUrl={preview.afterUrl}
                  beforeLabel={t.enhance.previewOriginal}
                  afterLabel={t.enhance.previewEnhanced}
                  beforeMeta={preview.beforeMeta}
                  afterMeta={preview.afterMeta}
                  heightClass="h-full"
                />
              </div>
            ) : (
              <div className="flex-1 min-h-[320px]">
                <AudioABPlayer
                  isActive={isActive}
                  title={selectedFile?.name || activeModel?.name || ""}
                  tracks={audioTracks}
                  initialVolume={playerVolume > 0.05 ? playerVolume : 0.5}
                  mixerEnabled={activeModelId === "mdx-net-vocal"}
                  mixerLabels={{
                    mixerMode: t.enhance.mixerMode,
                    originalMode: t.enhance.previewOriginal,
                    solo: t.enhance.mixerSolo,
                    mute: t.enhance.mixerMute,
                  }}
                />
              </div>
            )
          ) : previewing ? (
            <div className="flex-1 min-h-[320px] rounded-[8px] wolf-stage-well flex flex-col items-center justify-center text-center px-8 gap-2.5">
              <Loader2 className="w-8 h-8 text-[var(--wm-gold)] animate-spin" />
              <p className="text-[13px] font-medium text-[var(--wm-text)]">{t.enhance.previewing}</p>
            </div>
          ) : selectedFile ? (
            selectedFile.kind === "image" ? (
              <div className="flex-1 min-h-[320px] rounded-[8px] wolf-stage-well p-4 flex flex-col items-center justify-between gap-3 overflow-hidden">
                <div className="flex-1 min-h-0 w-full flex items-center justify-center overflow-hidden">
                  <img
                    src={selectedFile.previewUrl}
                    alt={selectedFile.name}
                    draggable={false}
                    onDragStart={(e) => e.preventDefault()}
                    className="max-w-full max-h-full object-contain rounded-[6px] border border-[var(--wm-border)]"
                  />
                </div>
                <div className="w-full flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--wm-border)]">
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-semibold text-[var(--wm-text)] truncate">{selectedFile.name}</p>
                    <p className="text-[11px] text-[var(--wm-text-muted)]">{t.enhance.previewReadyHint}</p>
                  </div>
                  <button
                    type="button"
                    disabled={previewing || !activeModel?.installed}
                    onClick={() => void handlePreview()}
                    className="h-8 px-3 rounded-[6px] wolf-btn-primary disabled:opacity-40 text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    {t.enhance.previewBtnImage}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex-1 min-h-[320px] flex flex-col gap-3">
                <div className="flex-1 min-h-0">
                  <AudioABPlayer
                    isActive={isActive}
                    title={selectedFile.name}
                    tracks={origAudioTracks}
                    initialVolume={playerVolume > 0.05 ? playerVolume : 0.5}
                  />
                </div>
                <div className="px-3.5 py-2.5 rounded-[8px] wolf-card flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <p className="text-[11.5px] text-[var(--wm-text-muted)]">{t.enhance.previewReadyHint}</p>
                  <button
                    type="button"
                    disabled={previewing || !activeModel?.installed}
                    onClick={() => void handlePreview()}
                    className="h-8 px-3 rounded-[6px] wolf-btn-primary disabled:opacity-40 text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    {t.enhance.previewBtnAudio}
                  </button>
                </div>
              </div>
            )
          ) : (
            <div className="flex-1 min-h-[320px] rounded-[8px] wolf-stage-well flex flex-col items-center justify-center text-center px-8 gap-2.5">
              {isImageEngine ? (
                <ImageIcon className="w-8 h-8 text-[var(--wm-text-dim)]" />
              ) : (
                <Sparkles className="w-8 h-8 text-[var(--wm-text-dim)]" />
              )}
              <p className="text-[13px] text-[var(--wm-text-muted)] max-w-md leading-relaxed">
                {isImageEngine ? t.enhance.emptyStageImage : t.enhance.emptyStageAudio}
              </p>
            </div>
          )}
        </div>

        <div className="lg:col-span-3 min-w-0 lg:border-l lg:border-[var(--wm-border)] lg:pl-5 pr-1 flex flex-col justify-between gap-4 min-h-0 overflow-y-auto overflow-x-hidden">
          <div className="space-y-4">
            <span className="wolf-section-label">{t.enhance.settingsLabel}</span>

            {activeModelId === "realesrgan-vulkan" && (
              <div className="space-y-3.5">
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.enhance.upscaleModel}</label>
                  <ThemedSelect
                    value={upscaleVariant}
                    onChange={setUpscaleVariant}
                    options={
                      activeModel?.modes?.map((m) => ({ value: m.id, label: m.label })) || [
                        { value: "realesrgan-x4plus", label: "Photos / General (Best Detail)" },
                        { value: "realesrgan-x4plus-anime", label: "2D / Anime / Clean Lineart" },
                      ]
                    }
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.enhance.upscaleScale}</label>
                  <div className="grid grid-cols-2 gap-2">
                    {["2", "4"].map((sc) => (
                      <button
                        key={sc}
                        onClick={() => setUpscaleScale(sc)}
                        className={`font-tech h-9 rounded-[6px] text-[12.5px] font-semibold cursor-pointer ${
                          upscaleScale === sc ? "wolf-tile-active text-[var(--wm-gold)]" : "wolf-tile"
                        }`}
                      >
                        {sc}×
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {activeModelId === "deepfilternet-denoise" && (
              <div className="space-y-3.5">
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.enhance.denoiseStrength}
                  </label>
                  <ThemedSelect
                    value={denoiseLevel}
                    onChange={setDenoiseLevel}
                    options={[
                      { value: "light", label: t.enhance.denoiseLight },
                      { value: "balanced", label: t.enhance.denoiseBalanced },
                      { value: "strong", label: t.enhance.denoiseStrong },
                      { value: "max", label: t.enhance.denoiseMax },
                    ]}
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.enhance.audioOutputFmt}
                  </label>
                  <ThemedSelect
                    value={audioFmt}
                    onChange={setAudioFmt}
                    options={[
                      { value: "wav", label: "WAV (16-bit)" },
                      { value: "flac", label: "FLAC (Lossless)" },
                      { value: "mp3", label: "MP3 (320 kbps)" },
                    ]}
                  />
                </div>
              </div>
            )}

            {activeModelId === "mdx-net-vocal" && (
              <div className="space-y-3.5">
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.enhance.splitMode}</label>
                  <ThemedSelect
                    value={splitStems}
                    onChange={setSplitStems}
                    options={[
                      { value: "both", label: t.enhance.splitBoth },
                      { value: "vocals", label: t.enhance.splitVocals },
                      { value: "instrumental", label: t.enhance.splitInst },
                    ]}
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.enhance.audioOutputFmt}
                  </label>
                  <ThemedSelect
                    value={audioFmt}
                    onChange={setAudioFmt}
                    options={[
                      { value: "wav", label: "WAV (16-bit)" },
                      { value: "flac", label: "FLAC (Lossless)" },
                      { value: "mp3", label: "MP3 (320 kbps)" },
                    ]}
                  />
                </div>
              </div>
            )}

            {hardware?.low_vram_warning && (
              <p className="text-[11px] text-[var(--wm-gold)] flex items-start gap-1.5 leading-snug">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{t.enhance.lowVramNote}</span>
              </p>
            )}

            {activeModel && !activeModel.installed && (
              <p className="text-[11.5px] text-[var(--wm-text-muted)] leading-snug">
                {t.enhance.needModelHint}
              </p>
            )}
          </div>

          <div className="pt-4 border-t border-[var(--wm-border)] space-y-2.5 shrink-0">
            <div className="space-y-1">
              <label className="text-[11px] text-[var(--wm-text-muted)] block">{t.topbar.outputDir}</label>
              <div className="flex gap-1.5">
                <input
                  value={customOutputDir}
                  onChange={(e) => setCustomOutputDir(e.target.value)}
                  placeholder={fallbackOutLabel}
                  className="flex-1 h-8 px-2.5 rounded-[6px] wolf-input text-[11.5px] placeholder-[var(--wm-text-dim)]"
                />
                <button
                  onClick={async () => {
                    const p = await pickNativeOutputDir();
                    if (p) setCustomOutputDir(p);
                  }}
                  className="h-8 px-2.5 rounded-[6px] wolf-btn-secondary text-[var(--wm-gold)] cursor-pointer"
                  title={t.toolsModal.browse}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <button
              disabled={previewing || !selectedPath || !activeModel?.installed}
              onClick={() => void handlePreview()}
              className="w-full h-9 rounded-[6px] wolf-btn-secondary disabled:opacity-40 text-[12px] font-medium text-[var(--wm-gold)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {previewing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
              {isImageEngine ? t.enhance.previewBtnImage : t.enhance.previewBtnAudio}
            </button>

            {filteredFiles.length > 1 ? (
              <div className="space-y-2">
                <button
                  disabled={running || !activeModel?.installed}
                  onClick={() => void handleRun(true)}
                  className="w-full h-10 px-3 rounded-[6px] wolf-btn-primary disabled:opacity-40 font-semibold text-[12.5px] inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                  {t.enhance.runSelected}
                </button>
                <button
                  disabled={running || !activeModel?.installed}
                  onClick={() => void handleRun(false)}
                  className="w-full h-8 px-3 rounded-[6px] wolf-btn-secondary disabled:opacity-40 font-medium text-[11.5px] text-[var(--wm-gold)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  {t.enhance.runAll} ({filteredFiles.length})
                </button>
              </div>
            ) : (
              <button
                disabled={running || filteredFiles.length === 0 || !activeModel?.installed}
                onClick={() => void handleRun(false)}
                className="w-full h-10 rounded-[6px] wolf-btn-primary disabled:opacity-40 font-semibold text-[13px] inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                {t.enhance.runEnhance} ({filteredFiles.length})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
