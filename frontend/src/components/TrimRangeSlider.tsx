import { useRef } from "react";
import { parseTimestampSeconds } from "../utils/filenamePreview";

interface TrimRangeSliderProps {
  duration: number;
  startText: string;
  endText: string;
  trimAction?: "keep" | "remove";
  playheadSec?: number;
  disabled?: boolean;
  clipLabel?: string;
  removeLabel?: string;
  outputLabel?: string;
  onChangeStart: (ts: string, sec: number) => void;
  onChangeEnd: (ts: string, sec: number) => void;
  onSeekPlayhead?: (sec: number) => void;
  onScrubPreview?: (sec: number) => void;
}

export function formatTrimTimestamp(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0.005) return "0:00";
  const clamped = Math.max(0, Math.round(sec * 100) / 100);
  const totalWhole = Math.floor(clamped);
  const centis = Math.round((clamped - totalWhole) * 100);
  const carry = centis >= 100 ? 1 : 0;
  const whole = totalWhole + carry;
  const frac = carry ? 0 : centis;

  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const base =
    h > 0
      ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
      : `${m}:${String(s).padStart(2, "0")}`;
  return frac > 0 ? `${base}.${String(frac).padStart(2, "0")}` : base;
}

export function TrimRangeSlider({
  duration,
  startText,
  endText,
  trimAction = "keep",
  playheadSec,
  disabled = false,
  clipLabel = "Keep",
  removeLabel = "Cut out",
  outputLabel = "Output",
  onChangeStart,
  onChangeEnd,
  onSeekPlayhead,
  onScrubPreview,
}: TrimRangeSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);

  if (!Number.isFinite(duration) || duration <= 0.1) return null;

  const minGap = Math.min(0.1, duration * 0.05);
  const parsedStart = startText.trim() ? (parseTimestampSeconds(startText) ?? 0) : 0;
  const parsedEnd = endText.trim() ? (parseTimestampSeconds(endText) ?? duration) : duration;

  const startSec = Math.max(0, Math.min(duration - minGap, parsedStart));
  const endSec = Math.max(startSec + minGap, Math.min(duration, parsedEnd));

  const startPct = (startSec / duration) * 100;
  const endPct = (endSec / duration) * 100;
  const playheadPct =
    typeof playheadSec === "number" && Number.isFinite(playheadSec)
      ? Math.max(0, Math.min(100, (playheadSec / duration) * 100))
      : null;

  const secFromClientX = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * duration * 100) / 100;
  };

  const beginHandleDrag = (which: "start" | "end") => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);

    const update = (clientX: number) => {
      const rawSec = secFromClientX(clientX);
      if (which === "start") {
        const next = Math.max(0, Math.min(endSec - minGap, rawSec));
        onChangeStart(next <= 0.02 ? "" : formatTrimTimestamp(next), next);
        onScrubPreview?.(next);
      } else {
        const next = Math.max(startSec + minGap, Math.min(duration, rawSec));
        onChangeEnd(next >= duration - 0.02 ? "" : formatTrimTimestamp(next), next);
        onScrubPreview?.(next);
      }
    };

    const onMove = (ev: PointerEvent) => update(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // Track clicks/drags move only the playhead, leaving Start/End handles intact
  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onSeekPlayhead) return;
    e.preventDefault();
    const seek = (clientX: number) => {
      const sec = Math.max(0, Math.min(duration, secFromClientX(clientX)));
      onSeekPlayhead(sec);
    };
    seek(e.clientX);

    const onMove = (ev: PointerEvent) => seek(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const clipLen = Math.max(0, endSec - startSec);
  const isRemove = trimAction === "remove";
  const outputLen = isRemove ? Math.max(0, duration - clipLen) : clipLen;

  return (
    <div className={`space-y-1.5 select-none ${disabled ? "opacity-45" : ""}`}>
      <div className="px-2">
        <div
          ref={trackRef}
          onPointerDown={handleTrackPointerDown}
          className={`relative h-7 flex items-center touch-none ${
            onSeekPlayhead ? "cursor-pointer" : "cursor-default"
          }`}
        >
          <div className="w-full h-[6px] rounded-full bg-white/[0.1] border border-white/[0.06] overflow-hidden relative">
            {isRemove ? (
              <>
                {startPct > 0.2 && (
                  <div
                    style={{ left: "0%", width: `${startPct}%` }}
                    className="absolute inset-y-0 bg-gradient-to-r from-[var(--wm-accent)] to-[var(--wm-gold)]"
                  />
                )}
                <div
                  style={{ left: `${startPct}%`, width: `${Math.max(0.4, endPct - startPct)}%` }}
                  className="absolute inset-y-0 bg-rose-500/45"
                />
                {endPct < 99.8 && (
                  <div
                    style={{ left: `${endPct}%`, width: `${Math.max(0, 100 - endPct)}%` }}
                    className="absolute inset-y-0 bg-gradient-to-r from-[var(--wm-gold)] to-[var(--wm-accent)]"
                  />
                )}
              </>
            ) : (
              <div
                style={{ left: `${startPct}%`, width: `${Math.max(0.4, endPct - startPct)}%` }}
                className="absolute inset-y-0 bg-gradient-to-r from-[var(--wm-accent)] to-[var(--wm-gold)]"
              />
            )}
          </div>

          {playheadPct !== null && (
            <div
              style={{ left: `${playheadPct}%` }}
              className="absolute top-0.5 bottom-0.5 w-[2px] -translate-x-1/2 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)] pointer-events-none z-10"
            />
          )}

          <button
            type="button"
            aria-label="Trim start"
            onPointerDown={beginHandleDrag("start")}
            style={{ left: `${startPct}%` }}
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-5 rounded-[4px] bg-[var(--wm-gold)] border border-[#0b090e] shadow-[0_0_0_1px_var(--wm-accent-border),0_2px_6px_rgba(0,0,0,0.65)] hover:scale-110 transition-transform cursor-ew-resize flex items-center justify-center z-20"
          >
            <span className="w-[1.5px] h-2.5 rounded-full bg-[#0b090e]/70" />
          </button>

          <button
            type="button"
            aria-label="Trim end"
            onPointerDown={beginHandleDrag("end")}
            style={{ left: `${endPct}%` }}
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-5 rounded-[4px] bg-[var(--wm-gold)] border border-[#0b090e] shadow-[0_0_0_1px_var(--wm-accent-border),0_2px_6px_rgba(0,0,0,0.65)] hover:scale-110 transition-transform cursor-ew-resize flex items-center justify-center z-20"
          >
            <span className="w-[1.5px] h-2.5 rounded-full bg-[#0b090e]/70" />
          </button>
        </div>
      </div>

      <div className="font-tech flex items-center justify-between text-[10.5px] text-[var(--wm-text-dim)]">
        <span className="text-[var(--wm-text-muted)]">{formatTrimTimestamp(startSec)}</span>
        <span className={isRemove ? "text-rose-300" : "text-[var(--wm-gold)]"}>
          {isRemove
            ? `${removeLabel}: ${formatTrimTimestamp(clipLen)} · ${outputLabel}: ${formatTrimTimestamp(outputLen)}`
            : `${clipLabel}: ${formatTrimTimestamp(clipLen)} / ${formatTrimTimestamp(duration)}`}
        </span>
        <span className="text-[var(--wm-text-muted)]">{formatTrimTimestamp(endSec)}</span>
      </div>
    </div>
  );
}
