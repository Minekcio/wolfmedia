import { useEffect, useRef, useState } from "react";
import { Play, Pause, Volume2, VolumeX, AudioLines, SlidersHorizontal } from "lucide-react";

export interface AudioABTrack {
  id: string;
  label: string;
  url: string;
}

interface AudioABPlayerProps {
  isActive?: boolean;
  title: string;
  tracks: AudioABTrack[];
  initialVolume?: number;
  mixerEnabled?: boolean;
  mixerLabels?: {
    mixerMode: string;
    originalMode: string;
    solo: string;
    mute: string;
  };
}

function fmt(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function AudioABPlayer({
  isActive = true,
  title,
  tracks,
  initialVolume = 0.5,
  mixerEnabled = false,
  mixerLabels,
}: AudioABPlayerProps) {
  const canMix = mixerEnabled && tracks.length === 3;
  const [viewMode, setViewMode] = useState<"mixer" | "orig">("mixer");
  const [stemGains, setStemGains] = useState<Record<string, number>>({ main: 1, inst: 1 });
  const [activeId, setActiveId] = useState(tracks[1]?.id || tracks[0]?.id || "");
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(Math.max(0.05, Math.min(1, initialVolume || 0.5)));

  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});

  useEffect(() => {
    setActiveId(tracks[1]?.id || tracks[0]?.id || "");
    setViewMode("mixer");
    setStemGains({ main: 1, inst: 1 });
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [tracks]);

  useEffect(() => {
    if (isActive) return;
    for (const track of tracks) audioRefs.current[track.id]?.pause();
    setPlaying(false);
  }, [isActive, tracks]);

  useEffect(() => {
    for (const track of tracks) {
      const el = audioRefs.current[track.id];
      if (!el) continue;
      if (canMix) {
        if (viewMode === "orig") {
          el.muted = muted || track.id !== "orig";
          el.volume = volume;
        } else {
          if (track.id === "orig") {
            el.muted = true;
            el.volume = 0;
          } else {
            const g = Math.max(0, Math.min(1, stemGains[track.id] ?? 1));
            el.muted = muted || g <= 0.001;
            el.volume = Math.max(0, Math.min(1, volume * g));
          }
        }
      } else {
        el.muted = muted || track.id !== activeId;
        el.volume = volume;
      }
    }
  }, [activeId, canMix, muted, stemGains, tracks, viewMode, volume]);

  const togglePlay = () => {
    const primary = audioRefs.current[tracks[0]?.id];
    if (!primary) return;
    if (playing) {
      for (const track of tracks) audioRefs.current[track.id]?.pause();
      setPlaying(false);
    } else {
      const tNow = primary.currentTime;
      for (const track of tracks) {
        const el = audioRefs.current[track.id];
        if (!el) continue;
        const d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        el.currentTime = d > 0 ? Math.min(tNow, Math.max(0, d - 0.05)) : tNow;
        void el.play().catch(() => {});
      }
      setPlaying(true);
    }
  };

  const handleSeek = (pct: number) => {
    if (!duration) return;
    const target = (pct / 100) * duration;
    for (const track of tracks) {
      const el = audioRefs.current[track.id];
      if (!el) continue;
      const d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
      el.currentTime = d > 0 ? Math.min(target, Math.max(0, d - 0.05)) : target;
    }
    setCurrentTime(target);
  };

  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const volPct = muted ? 0 : Math.round(volume * 100);

  return (
    <div className="w-full h-full min-h-[280px] rounded-[8px] wolf-stage-well p-6 flex flex-col items-center justify-center gap-5">
      <div className="flex flex-col items-center gap-2 text-center">
        <div className="w-11 h-11 rounded-[8px] wolf-card flex items-center justify-center">
          <AudioLines className="w-5 h-5 text-[var(--wm-gold)]" />
        </div>
        <p className="text-[14px] font-semibold text-[var(--wm-text)] max-w-md truncate">{title}</p>
      </div>

      {canMix ? (
        <div className="w-full max-w-lg space-y-3">
          <div className="flex justify-center">
            <div className="p-[3px] rounded-[6px] wolf-segmented inline-flex gap-1">
              <button
                type="button"
                onClick={() => setViewMode("mixer")}
                className={`h-7 px-3.5 rounded-[4px] text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                  viewMode === "mixer"
                    ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                    : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
                }`}
              >
                <SlidersHorizontal className="w-3 h-3" />
                {mixerLabels?.mixerMode || "Stem Mixer"}
              </button>
              <button
                type="button"
                onClick={() => setViewMode("orig")}
                className={`h-7 px-3.5 rounded-[4px] text-[11.5px] font-semibold cursor-pointer ${
                  viewMode === "orig"
                    ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                    : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
                }`}
              >
                {mixerLabels?.originalMode || tracks[0]?.label}
              </button>
            </div>
          </div>

          {/* Live vocalremover-style dual stem sliders */}
          <div className={`space-y-2 transition-opacity ${viewMode === "orig" ? "opacity-45" : "opacity-100"}`}>
            {tracks.slice(1).map((stem) => {
              const g = stemGains[stem.id] ?? 1;
              const gPct = Math.round(g * 100);
              const otherId = stem.id === "main" ? "inst" : "main";
              const isSolo = g > 0.01 && (stemGains[otherId] ?? 1) <= 0.01;
              const isMutedStem = g <= 0.01;
              return (
                <div
                  key={stem.id}
                  className="px-3 py-2 rounded-[7px] wolf-card flex items-center gap-3"
                >
                  <span className="text-[12px] font-semibold text-[var(--wm-text)] w-24 truncate shrink-0">
                    {stem.label}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={gPct}
                    onChange={(e) => {
                      setViewMode("mixer");
                      setStemGains((prev) => ({
                        ...prev,
                        [stem.id]: Number(e.target.value) / 100,
                      }));
                    }}
                    style={{ "--slider-pct": `${gPct}%` } as React.CSSProperties}
                    className="wolf-slider flex-1"
                  />
                  <span className="font-tech text-[10.5px] text-[var(--wm-gold)] w-9 text-right shrink-0">
                    {gPct}%
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode("mixer");
                      if (isSolo) {
                        setStemGains({ main: 1, inst: 1 });
                      } else {
                        setStemGains({ [stem.id]: 1, [otherId]: 0 });
                      }
                    }}
                    className={`h-6 px-2 rounded-[4px] text-[10px] font-semibold cursor-pointer shrink-0 ${
                      isSolo ? "wolf-tile-active text-[var(--wm-gold)]" : "wolf-btn-secondary"
                    }`}
                  >
                    {mixerLabels?.solo || "Solo"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode("mixer");
                      setStemGains((prev) => ({
                        ...prev,
                        [stem.id]: isMutedStem ? 1 : 0,
                      }));
                    }}
                    className={`h-6 px-2 rounded-[4px] text-[10px] font-semibold cursor-pointer shrink-0 ${
                      isMutedStem
                        ? "bg-rose-500/20 border border-rose-400/40 text-rose-200"
                        : "wolf-btn-secondary"
                    }`}
                  >
                    {mixerLabels?.mute || "Mute"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="p-[3px] rounded-[6px] wolf-segmented inline-flex flex-wrap gap-1">
          {tracks.map((tr) => (
            <button
              key={tr.id}
              type="button"
              onClick={() => setActiveId(tr.id)}
              className={`h-8 px-4 rounded-[4px] text-[12px] font-semibold transition-all cursor-pointer ${
                activeId === tr.id
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              {tr.label}
            </button>
          ))}
        </div>
      )}

      <div className="w-full max-w-lg space-y-2.5">
        <input
          type="range"
          min={0}
          max={100}
          step={0.2}
          value={pct}
          onChange={(e) => handleSeek(Number(e.target.value))}
          style={{ "--slider-pct": `${pct}%` } as React.CSSProperties}
          className="wolf-scrub w-full"
        />

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={togglePlay}
              className="w-9 h-9 rounded-[6px] wolf-btn-primary flex items-center justify-center cursor-pointer"
            >
              {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
            </button>
            <span className="font-tech text-[11.5px] text-[var(--wm-text)]">
              {fmt(currentTime)} <span className="text-[var(--wm-text-dim)]">/ {fmt(duration)}</span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="text-[var(--wm-gold)] cursor-pointer"
            >
              {muted || volume === 0 ? <VolumeX className="w-4 h-4 text-rose-300" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={volPct}
              onChange={(e) => {
                const v = Number(e.target.value) / 100;
                setVolume(v);
                setMuted(v <= 0.001);
              }}
              style={{ "--slider-pct": `${volPct}%` } as React.CSSProperties}
              className="wolf-slider !w-20"
            />
            <span className="font-tech w-8 text-right text-[10.5px] text-[var(--wm-gold)]">{volPct}%</span>
          </div>
        </div>
      </div>

      {tracks.map((tr, idx) => (
        <audio
          key={`${tr.id}-${tr.url}`}
          ref={(el) => {
            audioRefs.current[tr.id] = el;
          }}
          src={tr.url}
          preload="auto"
          onLoadedMetadata={idx === 0 ? (e) => setDuration(e.currentTarget.duration || 0) : undefined}
          onTimeUpdate={idx === 0 ? (e) => setCurrentTime(e.currentTarget.currentTime) : undefined}
          onEnded={
            idx === 0
              ? () => {
                  for (const track of tracks) audioRefs.current[track.id]?.pause();
                  setPlaying(false);
                }
              : undefined
          }
        />
      ))}
    </div>
  );
}
