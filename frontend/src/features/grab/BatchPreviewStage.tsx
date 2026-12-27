import {
  Download,
  AlertTriangle,
  Loader2,
  PlaySquare,
  RotateCw,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { MediaPreviewPlayer } from "../../components/MediaPreviewPlayer";
import { ThemedSelect } from "../../components/ThemedSelect";
import { getFriendlyErrorHint } from "../../utils/errorHints";
import { estimateDownloadSize, formatApproxBytes, scaleQualityBytes } from "../../utils/sizeEstimator";
import { getUrlHostLabel, MAX_BATCH_PREVIEW, type BatchPreviewEntry } from "./grabUtils";
import type { GrabAdvancedOptions } from "../../types/api";

interface BatchPreviewStageProps {
  batchPreviewLinks: string[];
  totalBatchLinks: number;
  batchIndex: number;
  batchCache: Record<string, BatchPreviewEntry>;
  batchFormats: Record<string, string>;
  preset: string;
  advanced: GrabAdvancedOptions;
  stripMetadata: boolean;
  trimEnabled: boolean;
  trimStart: string;
  trimEnd: string;
  submittingOne: boolean;
  playerUnmuted: boolean;
  playerVolume: number;
  makeCacheKey: (link: string) => string;
  onSelectIndex: (idx: number) => void;
  onRefreshItem: (link: string) => void;
  onQueueCurrent: () => void;
  onChangeFormat: (link: string, fmt: string) => void;
  onPlayerAudioChange: (unmuted: boolean, volume: number) => void;
  onSetTrimStart: (ts: string) => void;
  onSetTrimEnd: (ts: string) => void;
}

export function BatchPreviewStage({
  batchPreviewLinks,
  totalBatchLinks,
  batchIndex,
  batchCache,
  batchFormats,
  preset,
  advanced,
  stripMetadata,
  trimEnabled,
  trimStart,
  trimEnd,
  submittingOne,
  playerUnmuted,
  playerVolume,
  makeCacheKey,
  onSelectIndex,
  onRefreshItem,
  onQueueCurrent,
  onChangeFormat,
  onPlayerAudioChange,
  onSetTrimStart,
  onSetTrimEnd,
}: BatchPreviewStageProps) {
  const { lang, t } = useI18n();

  if (batchPreviewLinks.length === 0) {
    return (
      <div className="w-full aspect-video max-h-[52vh] rounded-[8px] wolf-stage-well flex flex-col items-center justify-center text-center px-10 gap-2.5">
        <PlaySquare className="w-9 h-9 text-[var(--wm-text-dim)]" />
        <p className="text-[13.5px] font-medium text-[var(--wm-text-muted)]">{t.grab.previewEmptyTitle}</p>
        <p className="text-[12px] text-[var(--wm-text-dim)] max-w-md leading-relaxed">
          {t.grab.batchEmptyHint}
        </p>
      </div>
    );
  }

  const activeBatchUrl = batchPreviewLinks[batchIndex] || "";
  const activeBatchEntry = activeBatchUrl ? batchCache[makeCacheKey(activeBatchUrl)] : undefined;
  const activeBatchInfo = activeBatchEntry?.status === "ready" ? activeBatchEntry.info : null;
  const activeBatchErrHint = activeBatchEntry?.error ? getFriendlyErrorHint(activeBatchEntry.error, lang) : "";
  const activeBatchFmt = activeBatchUrl ? batchFormats[activeBatchUrl] || "best" : "best";
  const activeBatchEst = activeBatchInfo
    ? estimateDownloadSize({
        info: activeBatchInfo,
        preset,
        formatSelector: activeBatchFmt,
        trimEnabled,
        trimStart,
        trimEnd,
        stripMetadata,
        advanced,
      })
    : null;
  const showQualityPicker = Boolean(
    activeBatchInfo &&
      activeBatchInfo.mediaType !== "image" &&
      activeBatchInfo.qualities.length > 0 &&
      (advanced.enabled
        ? advanced.mediaKind === "video" && advanced.maxHeight === 0
        : preset === "best"),
  );

  return (
    <>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={batchIndex <= 0}
          onClick={() => onSelectIndex(Math.max(0, batchIndex - 1))}
          title={t.grab.batchPrev}
          className="w-8 h-8 rounded-[6px] wolf-btn-secondary disabled:opacity-35 flex items-center justify-center shrink-0 cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4 text-[var(--wm-gold)]" />
        </button>

        <ThemedSelect
          compact
          className="flex-1 min-w-0"
          ariaLabel="Batch item preview"
          value={String(batchIndex)}
          onChange={(val) => onSelectIndex(Math.max(0, Number(val) || 0))}
          options={batchPreviewLinks.map((link, idx) => {
            const entry = batchCache[makeCacheKey(link)];
            const platform = entry?.info?.extractor || getUrlHostLabel(link);
            const itemTitle = entry?.info?.title || link;
            const dotClass =
              entry?.status === "ready"
                ? "bg-emerald-400"
                : entry?.status === "error"
                  ? "bg-rose-400"
                  : entry?.status === "loading"
                    ? "bg-[var(--wm-gold)] animate-pulse"
                    : "bg-white/25";
            return {
              value: String(idx),
              label: `${idx + 1}/${batchPreviewLinks.length} · ${itemTitle}`,
              badge: platform,
              dotClass,
            };
          })}
        />

        <button
          type="button"
          disabled={batchIndex >= batchPreviewLinks.length - 1}
          onClick={() => onSelectIndex(Math.min(batchPreviewLinks.length - 1, batchIndex + 1))}
          title={t.grab.batchNext}
          className="w-8 h-8 rounded-[6px] wolf-btn-secondary disabled:opacity-35 flex items-center justify-center shrink-0 cursor-pointer"
        >
          <ChevronRight className="w-4 h-4 text-[var(--wm-gold)]" />
        </button>

        {totalBatchLinks > MAX_BATCH_PREVIEW && (
          <span className="font-tech text-[10.5px] text-[var(--wm-text-dim)] shrink-0 hidden sm:inline">
            {t.grab.batchPreviewCap} {totalBatchLinks}
          </span>
        )}

        <button
          type="button"
          onClick={() => onRefreshItem(activeBatchUrl)}
          title={t.grab.refreshPreview}
          className="w-8 h-8 rounded-[6px] wolf-btn-secondary flex items-center justify-center text-[var(--wm-text-muted)] hover:text-[var(--wm-gold)] shrink-0 cursor-pointer"
        >
          <RotateCw className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          disabled={submittingOne || !activeBatchUrl}
          onClick={onQueueCurrent}
          title={t.grab.addCurrentToQueueTitle}
          className="h-8 px-3 rounded-[6px] wolf-btn-secondary disabled:opacity-40 text-[12px] font-medium text-[var(--wm-gold)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          {submittingOne ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          <span>{t.grab.addCurrentToQueue}</span>
        </button>
      </div>

      {activeBatchInfo ? (
        <>
          <MediaPreviewPlayer
            title={activeBatchInfo.title}
            thumbnail={activeBatchInfo.thumbnail}
            durationText={activeBatchInfo.durationText}
            extractor={activeBatchInfo.extractor}
            mediaType={activeBatchInfo.mediaType}
            imageCount={activeBatchInfo.imageCount}
            streamUrl={activeBatchInfo.previewStreamUrl}
            hasAudio={activeBatchInfo.previewHasAudio}
            initialUnmuted={playerUnmuted}
            initialVolume={playerVolume}
            onAudioPrefChange={onPlayerAudioChange}
            onSetTrimStart={onSetTrimStart}
            onSetTrimEnd={onSetTrimEnd}
          />

          <div className="flex flex-wrap items-start justify-between gap-4 pt-0.5">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-[15px] font-semibold text-[var(--wm-text)] leading-snug line-clamp-2">
                {activeBatchInfo.title}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[11.5px] text-[var(--wm-text-muted)] truncate max-w-full" title={activeBatchUrl}>
                  {activeBatchInfo.uploader ? `${activeBatchInfo.uploader} · ` : ""}
                  <span className="font-tech text-[10.5px] text-[var(--wm-text-dim)]">{activeBatchUrl}</span>
                </p>
                {activeBatchEst?.label && (
                  <span className="font-tech text-[10.5px] px-2 py-0.5 rounded-[5px] wolf-card text-[var(--wm-gold)] shrink-0">
                    {t.grab.estSize}: {activeBatchEst.label}
                    {activeBatchEst.effDurationText ? ` · ${activeBatchEst.effDurationText}` : ""}
                  </span>
                )}
              </div>
            </div>

            {showQualityPicker && (
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[11.5px] text-[var(--wm-text-muted)]">{t.grab.quality}</span>
                  <ThemedSelect
                    menuAlign="right"
                    className="min-w-[172px]"
                    value={activeBatchFmt}
                    onChange={(val) => onChangeFormat(activeBatchUrl, val)}
                    options={activeBatchInfo.qualities.map((q) => {
                      const scaled = scaleQualityBytes(
                        q.estBytes,
                        activeBatchInfo.duration || 0,
                        trimEnabled,
                        trimStart,
                        trimEnd,
                      );
                      const sz = formatApproxBytes(scaled);
                      return {
                        value: q.id,
                        label: (q.id === "best" ? t.grab.bestAvailable : q.label) + (sz ? ` (${sz})` : ""),
                      };
                    })}
                  />
                </div>
              )}
          </div>
        </>
      ) : activeBatchEntry?.status === "error" ? (
        <div className="w-full aspect-video max-h-[52vh] rounded-[8px] wolf-stage-well flex flex-col items-center justify-center text-center px-8 gap-2.5">
          <AlertTriangle className="w-7 h-7 text-rose-400" />
          <p className="font-tech text-[11px] text-[var(--wm-text-muted)] max-w-lg truncate">
            {activeBatchUrl}
          </p>
          <p className="text-[12px] text-rose-200 max-w-md break-words">{activeBatchEntry.error}</p>
          {activeBatchErrHint && (
            <p className="text-[11.5px] text-[var(--wm-gold)] max-w-md">{activeBatchErrHint}</p>
          )}
          <button
            type="button"
            onClick={() => onRefreshItem(activeBatchUrl)}
            className="mt-1 h-8 px-3.5 rounded-[6px] wolf-btn-secondary text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
            {t.grab.batchRetry}
          </button>
        </div>
      ) : (
        <div className="w-full aspect-video max-h-[52vh] rounded-[8px] wolf-stage-well flex flex-col items-center justify-center text-center px-10 gap-2.5">
          <Loader2 className="w-8 h-8 text-[var(--wm-gold)] animate-spin" />
          <p className="text-[13px] font-medium text-[var(--wm-text)]">{t.grab.inspecting}</p>
          <p className="font-tech text-[11px] text-[var(--wm-text-dim)] max-w-md truncate">
            {activeBatchUrl}
          </p>
        </div>
      )}
    </>
  );
}
