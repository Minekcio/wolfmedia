import {
  CheckCircle2,
  XCircle,
  Pause,
  Play,
  Trash2,
  FolderOpen,
  ArrowRightCircle,
  Sparkles,
  Loader2,
  Ban,
} from "lucide-react";
import { useI18n } from "../i18n";
import { getFriendlyErrorHint } from "../utils/errorHints";
import type { QueueJob, QueueState } from "../types/api";

interface QueuePanelProps {
  queue: QueueState;
  onPause: () => void;
  onResume: () => void;
  onCancel: (id: string) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onOpenPath: (path: string) => void;
  onSendToForge: (paths: string[]) => void;
  onSendToEnhance: (paths: string[]) => void;
}

export function QueuePanel({
  queue,
  onPause,
  onResume,
  onCancel,
  onRemove,
  onClear,
  onOpenPath,
  onSendToForge,
  onSendToEnhance,
}: QueuePanelProps) {
  const { lang, t } = useI18n();

  const localizeStage = (job: QueueJob): string => {
    const raw = (job.stage || "").trim();
    const map: Record<string, string> = {
      Queued: t.queue.stages.queued,
      Completed: t.queue.stages.completed,
      Failed: t.queue.stages.failed,
      Cancelled: t.queue.stages.cancelled,
      "Starting...": t.queue.stages.starting,
      "Cancelling...": t.queue.stages.cancelling,
    };
    return map[raw] || raw;
  };

  return (
    <aside className="w-[310px] xl:w-[336px] shrink-0 bg-[var(--wm-panel)] border-l border-[var(--wm-border)] flex flex-col">
      <div className="px-4 py-3 border-b border-[var(--wm-border)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[var(--wm-text)]">
            {t.queue.title}
          </h2>
          {queue.paused && (
            <span className="font-tech text-[9.5px] uppercase tracking-wider font-semibold px-1.5 py-[1px] rounded-[3px] bg-[var(--wm-gold-soft)] border border-[var(--wm-gold-border)]/45 text-[var(--wm-gold)]">
              {t.queue.pausedBadge}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            onClick={queue.paused ? onResume : onPause}
            className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            {queue.paused ? (
              <Play className="w-3 h-3 text-emerald-400" />
            ) : (
              <Pause className="w-3 h-3 text-[var(--wm-gold)]" />
            )}
            {queue.paused ? t.queue.resume : t.queue.pause}
          </button>
          <button
            onClick={onClear}
            className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3 h-3 text-[var(--wm-text-muted)]" />
            {t.queue.clear}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {queue.jobs.length === 0 ? (
          <div className="h-44 flex flex-col items-center justify-center text-center px-4 text-[var(--wm-text-dim)] text-[12px]">
            <p>{t.queue.empty}</p>
          </div>
        ) : (
          queue.jobs.map((job) => {
            const isRunning = job.status === "running" || job.status === "queued";
            const hint = job.error ? getFriendlyErrorHint(job.error, lang) : "";
            return (
              <div
                key={job.id}
                className={`p-3 rounded-[8px] wolf-card space-y-2 ${
                  job.status === "running" ? "!border-[var(--wm-accent-border)]" : ""
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {job.status === "running" && (
                        <Loader2 className="w-3.5 h-3.5 text-[var(--wm-gold)] animate-spin shrink-0" />
                      )}
                      {job.status === "completed" && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      )}
                      {job.status === "failed" && (
                        <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      )}
                      {job.status === "cancelled" && (
                        <Ban className="w-3.5 h-3.5 text-[var(--wm-text-dim)] shrink-0" />
                      )}
                      <p className="text-[12.5px] font-medium text-[var(--wm-text)] truncate" title={job.title}>
                        {job.title}
                      </p>
                    </div>
                    <p className="font-tech text-[10.5px] text-[var(--wm-text-muted)] truncate mt-0.5">
                      {job.status === "running" ? `${Math.round(job.progress)}% · ` : ""}
                      {localizeStage(job)}
                      {job.speed ? ` · ${job.speed}` : ""}
                      {job.eta ? ` · ~${job.eta}` : ""}
                    </p>
                  </div>

                  {isRunning ? (
                    <button
                      onClick={() => onCancel(job.id)}
                      className="text-[10.5px] font-medium px-2 py-0.5 rounded-[4px] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/25 text-rose-200 transition-colors cursor-pointer shrink-0"
                    >
                      {t.queue.cancel}
                    </button>
                  ) : (
                    <button
                      onClick={() => onRemove(job.id)}
                      className="text-[10.5px] font-medium px-2 py-0.5 rounded-[4px] bg-white/[0.04] hover:bg-white/[0.1] border border-[var(--wm-border)] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] transition-colors cursor-pointer shrink-0"
                    >
                      {t.queue.remove}
                    </button>
                  )}
                </div>

                <div className="w-full h-[4px] wolf-progress-track">
                  <div
                    className={`h-full transition-all duration-300 ${
                      job.status === "failed"
                        ? "bg-rose-500"
                        : job.status === "completed"
                          ? "bg-emerald-400"
                          : "bg-gradient-to-r from-[var(--wm-accent)] to-[var(--wm-gold)]"
                    }`}
                    style={{ width: `${Math.max(job.status === "running" ? 4 : 0, job.progress)}%` }}
                  />
                </div>

                {job.error && (
                  <div className="text-[11px] bg-rose-500/10 border border-rose-500/25 rounded-[6px] px-2.5 py-2 space-y-1 break-words">
                    <p className="text-rose-200/95">{job.error}</p>
                    {hint && <p className="text-[var(--wm-gold)]">{hint}</p>}
                  </div>
                )}

                {job.status === "completed" && job.output_paths.length > 0 && (
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <button
                      onClick={() => onOpenPath(job.output_paths[0])}
                      className="flex-1 h-7 px-2 rounded-[5px] wolf-btn-secondary text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3 text-[var(--wm-gold)]" />
                      {t.queue.openFolder}
                    </button>
                    <button
                      onClick={() => onSendToForge(job.output_paths)}
                      className="flex-1 h-7 px-2 rounded-[5px] wolf-tile-active text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <ArrowRightCircle className="w-3 h-3 text-[var(--wm-gold)]" />
                      {t.queue.sendToForge}
                    </button>
                    <button
                      onClick={() => onSendToEnhance(job.output_paths)}
                      title={t.queue.sendToEnhance}
                      className="h-7 px-2 rounded-[5px] wolf-btn-secondary text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer shrink-0"
                    >
                      <Sparkles className="w-3 h-3 text-[var(--wm-gold)]" />
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
