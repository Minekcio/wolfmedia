import { useEffect, useState } from "react";
import { X, ListMusic, Film, Loader2 } from "lucide-react";
import { useI18n } from "../i18n";
import type { PlaylistEntry } from "../types/api";

interface PlaylistModalProps {
  open: boolean;
  title: string;
  entries: PlaylistEntry[];
  totalCount?: number;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onClose: () => void;
  onConfirm: (selectedUrls: string[], playlistTitle: string) => void;
}

export function PlaylistModal({
  open,
  title,
  entries,
  totalCount,
  loadingMore = false,
  onLoadMore,
  onClose,
  onConfirm,
}: PlaylistModalProps) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [rangeFrom, setRangeFrom] = useState(1);
  const [rangeTo, setRangeTo] = useState(1);

  useEffect(() => {
    if (!open) return;
    const all = new Set<number>(entries.map((_, i) => i));
    setSelected(all);
    setRangeFrom(1);
    setRangeTo(Math.max(1, entries.length));
  }, [open, entries]);

  if (!open) return null;

  const toggleIdx = (idx: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const applyRange = () => {
    const lo = Math.max(1, Math.min(entries.length, Math.min(rangeFrom, rangeTo)));
    const hi = Math.max(1, Math.min(entries.length, Math.max(rangeFrom, rangeTo)));
    const next = new Set<number>();
    for (let i = lo - 1; i <= hi - 1; i++) next.add(i);
    setSelected(next);
  };

  const handleConfirm = () => {
    const urls = entries.filter((_, i) => selected.has(i)).map((e) => e.url);
    if (urls.length === 0) return;
    onConfirm(urls, title);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-[10px] wolf-popover overflow-hidden flex flex-col max-h-[82vh]"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--wm-border)] bg-[var(--wm-panel)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ListMusic className="w-4 h-4 text-[var(--wm-gold)] shrink-0" />
            <div className="min-w-0">
              <h3 className="text-[14px] font-semibold text-[var(--wm-text)] truncate" title={title}>
                {title || t.grab.playlistPickerTitle}
              </h3>
            </div>
            <span className="font-tech text-[10.5px] px-2 py-0.5 rounded-[4px] bg-[var(--wm-gold-soft)] border border-[var(--wm-gold-border)]/45 text-[var(--wm-gold)] shrink-0">
              {totalCount && totalCount > entries.length
                ? `${entries.length} ${t.grab.playlistShowingOf} ${totalCount}`
                : entries.length}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-[5px] hover:bg-white/[0.08] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Range & Bulk Select Toolbar */}
        <div className="px-5 py-3 border-b border-[var(--wm-border)] bg-[var(--wm-card)]/60 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <label className="text-[11px] text-[var(--wm-text-muted)]">{t.grab.playlistFrom}</label>
            <input
              type="number"
              min={1}
              max={Math.max(1, entries.length)}
              value={rangeFrom}
              onChange={(e) => setRangeFrom(Math.max(1, Number(e.target.value) || 1))}
              className="font-tech w-16 h-8 px-2 rounded-[6px] wolf-input text-[12px]"
            />
            <label className="text-[11px] text-[var(--wm-text-muted)]">{t.grab.playlistTo}</label>
            <input
              type="number"
              min={1}
              max={Math.max(1, entries.length)}
              value={rangeTo}
              onChange={(e) => setRangeTo(Math.max(1, Number(e.target.value) || 1))}
              className="font-tech w-16 h-8 px-2 rounded-[6px] wolf-input text-[12px]"
            />
            <button
              type="button"
              onClick={applyRange}
              className="h-8 px-3 rounded-[6px] wolf-btn-secondary text-[11.5px] font-medium text-[var(--wm-gold)] cursor-pointer"
            >
              {t.grab.playlistApplyRange}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelected(new Set(entries.map((_, i) => i)))}
              className="h-8 px-2.5 rounded-[5px] wolf-btn-secondary text-[11.5px] font-medium cursor-pointer"
            >
              {t.grab.playlistSelectAll}
            </button>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="h-8 px-2.5 rounded-[5px] wolf-btn-secondary text-[11.5px] font-medium cursor-pointer"
            >
              {t.grab.playlistSelectNone}
            </button>
          </div>
        </div>

        {/* Scrollable Track List */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1">
          {entries.map((entry, idx) => {
            const isChecked = selected.has(idx);
            return (
              <div
                key={`${entry.url}-${idx}`}
                onClick={() => toggleIdx(idx)}
                className={`px-3 py-2 rounded-[6px] border flex items-center gap-3 transition-colors cursor-pointer ${
                  isChecked
                    ? "bg-[var(--wm-accent-soft)]/70 border-[var(--wm-accent-border)]/70"
                    : "bg-white/[0.015] border-transparent hover:bg-white/[0.045] hover:border-[var(--wm-border)]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={() => toggleIdx(idx)}
                  onClick={(e) => e.stopPropagation()}
                />
                <span className="font-tech w-6 text-right text-[11px] text-[var(--wm-text-dim)] shrink-0">
                  {String(idx + 1).padStart(2, "0")}
                </span>

                {entry.thumbnail ? (
                  <img
                    src={entry.thumbnail}
                    alt=""
                    className="w-12 h-7 rounded-[4px] object-cover shrink-0 bg-black/40 border border-[var(--wm-border)]"
                  />
                ) : (
                  <div className="w-12 h-7 rounded-[4px] bg-[var(--wm-card-2)] border border-[var(--wm-border)] flex items-center justify-center shrink-0">
                    <Film className="w-3.5 h-3.5 text-[var(--wm-text-dim)]" />
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <p className="text-[12.5px] font-medium text-[var(--wm-text)] truncate" title={entry.title}>
                    {entry.title}
                  </p>
                  {entry.uploader && (
                    <p className="text-[11px] text-[var(--wm-text-dim)] truncate">{entry.uploader}</p>
                  )}
                </div>

                {entry.durationText && (
                  <span className="font-tech text-[11px] text-[var(--wm-text-muted)] shrink-0">
                    {entry.durationText}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[var(--wm-border)] bg-[var(--wm-panel)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <span className="font-tech text-[11.5px] text-[var(--wm-text-muted)]">
              {t.grab.playlistSelectedCount}: <strong className="text-[var(--wm-gold)]">{selected.size}</strong> /{" "}
              {entries.length}
            </span>
            {onLoadMore && totalCount && totalCount > entries.length && entries.length < 500 && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={onLoadMore}
                className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary text-[11px] font-medium text-[var(--wm-gold)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="w-3 h-3 animate-spin" />}
                {t.grab.playlistLoadMore}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-[6px] wolf-btn-secondary text-[12.5px] font-medium cursor-pointer"
            >
              {t.toolsModal.close}
            </button>
            <button
              type="button"
              disabled={selected.size === 0}
              onClick={handleConfirm}
              className="h-9 px-4 rounded-[6px] wolf-btn-primary disabled:opacity-40 text-[12.5px] font-semibold cursor-pointer"
            >
              {t.grab.playlistLoadSelected} ({selected.size})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
