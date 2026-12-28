import {
  Download,
  Loader2,
  ClipboardPaste,
  X,
  ListPlus,
  Info,
  RotateCw,
  ListMusic,
  FileUp,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { readClipboardText } from "../../components/InputContextMenu";
import { getFriendlyErrorHint } from "../../utils/errorHints";
import { isInspectableUrl } from "./grabUtils";
import type { GrabInspectResult } from "../../types/api";

interface GrabUrlBarProps {
  batchMode: boolean;
  url: string;
  batchUrls: string;
  parsedBatchCount: number;
  inspecting: boolean;
  expandingPlaylist: boolean;
  submitting: boolean;
  canDownload: boolean;
  playlistBanner: string;
  stashBanner: string;
  singleHasPlaylist: boolean;
  batchHasPlaylistUrl: boolean;
  info: GrabInspectResult | null;
  error: string;
  onUrlChange: (next: string) => void;
  onBatchUrlsChange: (next: string) => void;
  onSetBatchMode: (batch: boolean) => void;
  onPasteBatchLines: (lines: string[]) => void;
  onRefreshSingle: () => void;
  onStart: () => void;
  onImportStash: () => void;
  onOpenSinglePlaylist: () => void;
  onOpenBatchPlaylist: () => void;
}

export function GrabUrlBar({
  batchMode,
  url,
  batchUrls,
  parsedBatchCount,
  inspecting,
  expandingPlaylist,
  submitting,
  canDownload,
  playlistBanner,
  stashBanner,
  singleHasPlaylist,
  batchHasPlaylistUrl,
  info,
  error,
  onUrlChange,
  onBatchUrlsChange,
  onSetBatchMode,
  onPasteBatchLines,
  onRefreshSingle,
  onStart,
  onImportStash,
  onOpenSinglePlaylist,
  onOpenBatchPlaylist,
}: GrabUrlBarProps) {
  const { lang, t } = useI18n();
  const hint = getFriendlyErrorHint(error, lang);

  return (
    <div className="space-y-2 shrink-0">
      {!batchMode ? (
        <div className="flex items-center gap-2.5">
          <div className="relative flex-1 flex items-center">
            <input
              value={url}
              onChange={(e) => onUrlChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canDownload) onStart();
              }}
              placeholder={t.grab.urlPlaceholder}
              className="w-full h-11 pl-4 pr-28 rounded-[6px] wolf-input text-[13.5px] placeholder-[var(--wm-text-dim)]"
            />
            <div className="absolute right-2 flex items-center gap-0.5">
              {(inspecting || expandingPlaylist) && (
                <span className="px-1.5 text-[var(--wm-gold)]" title={t.grab.inspecting}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                </span>
              )}
              {!inspecting && isInspectableUrl(url) && (
                <button
                  type="button"
                  onClick={onRefreshSingle}
                  title={t.grab.refreshPreview}
                  className="p-1.5 rounded-[5px] hover:bg-white/[0.08] text-[var(--wm-text-dim)] hover:text-[var(--wm-gold)] transition-colors cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
              )}
              {url && (
                <button
                  type="button"
                  onClick={() => onUrlChange("")}
                  title={t.grab.clear}
                  className="p-1.5 rounded-[5px] hover:bg-white/[0.08] text-[var(--wm-text-dim)] hover:text-[var(--wm-text)] transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const clip = await readClipboardText();
                  if (!clip.trim()) return;
                  const lines = clip
                    .split(/\r?\n/)
                    .map((l) => l.trim())
                    .filter(isInspectableUrl);
                  if (lines.length > 1) {
                    onPasteBatchLines(lines);
                  } else {
                    onUrlChange(clip.trim());
                  }
                }}
                title={t.grab.paste}
                className="p-1.5 rounded-[5px] hover:bg-white/[0.08] text-[var(--wm-text-muted)] hover:text-[var(--wm-gold)] transition-colors cursor-pointer"
              >
                <ClipboardPaste className="w-4 h-4" />
              </button>
            </div>
          </div>

          <button
            disabled={submitting || !canDownload}
            onClick={onStart}
            className="h-11 px-6 rounded-[6px] wolf-btn-primary disabled:opacity-40 font-semibold text-[13.5px] inline-flex items-center gap-2 cursor-pointer shrink-0"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            {t.grab.addToQueue}
          </button>

          <button
            onClick={() => onSetBatchMode(true)}
            className="h-11 px-3.5 rounded-[6px] wolf-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-2 cursor-pointer shrink-0"
            title={t.grab.batchMode}
          >
            <ListPlus className="w-4 h-4 text-[var(--wm-gold)]" />
            <span className="hidden xl:inline">{t.grab.batchMode}</span>
          </button>

          <button
            type="button"
            onClick={onImportStash}
            className="h-11 px-3 rounded-[6px] wolf-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            title={t.grab.importStashTitle}
          >
            <FileUp className="w-4 h-4 text-[var(--wm-gold)]" />
            <span className="hidden 2xl:inline">{t.grab.importStash}</span>
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="font-tech text-[11.5px] font-semibold text-[var(--wm-text-muted)]">
                {t.grab.batchMode} ({parsedBatchCount} {t.grab.urlsCount})
              </span>
              {playlistBanner && (
                <span className="text-[11px] px-2 py-0.5 rounded-[4px] bg-[var(--wm-gold-soft)] border border-[var(--wm-gold-border)]/45 text-[var(--wm-gold)] inline-flex items-center gap-1.5">
                  <ListMusic className="w-3 h-3" />
                  {playlistBanner}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onImportStash}
                className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                title={t.grab.importStashTitle}
              >
                <FileUp className="w-3 h-3 text-[var(--wm-gold)]" />
                {t.grab.importStash}
              </button>
              {batchHasPlaylistUrl && (
                <button
                  disabled={expandingPlaylist}
                  onClick={onOpenBatchPlaylist}
                  className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary text-[11.5px] font-medium text-[var(--wm-gold)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {expandingPlaylist ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <ListMusic className="w-3 h-3" />
                  )}
                  {expandingPlaylist ? t.grab.expandingPlaylist : t.grab.expandPlaylist}
                </button>
              )}
              <button
                onClick={() => onSetBatchMode(false)}
                className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary text-[11.5px] font-medium cursor-pointer"
              >
                {t.grab.singleMode}
              </button>
            </div>
          </div>

          <div className="flex items-stretch gap-2.5">
            <textarea
              rows={3}
              value={batchUrls}
              onChange={(e) => onBatchUrlsChange(e.target.value)}
              placeholder={t.grab.batchPlaceholder}
              className="font-tech flex-1 p-3 rounded-[6px] wolf-input text-[12px] placeholder-[var(--wm-text-dim)] resize-y"
            />
            <button
              disabled={submitting || parsedBatchCount === 0}
              onClick={onStart}
              className="px-5 rounded-[6px] wolf-btn-primary disabled:opacity-40 font-semibold text-[13px] inline-flex flex-col items-center justify-center gap-1 cursor-pointer shrink-0 min-w-[132px]"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>
                {t.grab.addBatchToQueue} ({parsedBatchCount})
              </span>
            </button>
          </div>
        </div>
      )}

      {stashBanner && (
        <div className="px-3.5 py-2 rounded-[6px] wolf-card !border-[var(--wm-gold-border)]/55 flex items-center justify-between gap-3">
          <span className="text-[12px] text-[var(--wm-gold)] inline-flex items-center gap-2 min-w-0">
            <FileUp className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{stashBanner}</span>
          </span>
        </div>
      )}

      {singleHasPlaylist && (
        <div className="px-3.5 py-2 rounded-[6px] wolf-card !border-[var(--wm-gold-border)]/55 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[12px] text-[var(--wm-text-muted)] inline-flex items-center gap-2 min-w-0">
            <ListMusic className="w-3.5 h-3.5 text-[var(--wm-gold)] shrink-0" />
            <span className="truncate">{t.grab.playlistBannerHint}</span>
          </span>
          <button
            type="button"
            disabled={expandingPlaylist}
            onClick={onOpenSinglePlaylist}
            className="h-7 px-3 rounded-[5px] wolf-btn-secondary text-[11.5px] font-medium text-[var(--wm-gold)] inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
          >
            {expandingPlaylist ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ListMusic className="w-3.5 h-3.5" />
            )}
            {expandingPlaylist
              ? t.grab.expandingPlaylist
              : info?.entries && info.entries.length > 0
                ? `${t.grab.playlistOpenPicker} (${info.totalCount || info.entries.length})`
                : t.grab.playlistOpenPicker}
          </button>
        </div>
      )}

      {error && (
        <div className="px-3.5 py-2.5 rounded-[6px] bg-rose-500/10 border border-rose-500/30 space-y-1">
          <p className="text-[12px] text-rose-200 break-words">{error}</p>
          {hint && (
            <p className="text-[12px] text-[var(--wm-gold)] inline-flex items-start gap-1.5">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{hint}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
