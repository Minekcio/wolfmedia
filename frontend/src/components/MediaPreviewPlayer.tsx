import { useCallback, useEffect, useRef, useState } from "react";
import {
  Play,
  Pause,
  Volume2,
  Volume1,
  VolumeX,
  Maximize2,
  Clock,
  Film,
  Loader2,
  Scissors,
} from "lucide-react";
import { useI18n } from "../i18n";
import { formatTrimTimestamp } from "./TrimRangeSlider";

interface MediaPreviewPlayerProps {
  title: string;
  thumbnail: string;
  durationText: string;
  extractor: string;
  mediaType?: "video" | "image";
  imageCount?: number;
  streamUrl?: string;
  hasAudio?: boolean;
  initialUnmuted: boolean;
  initialVolume: number;
  onAudioPrefChange: (unmuted: boolean, volume: number) => void;
  onSetTrimStart?: (ts: string) => void;
  onSetTrimEnd?: (ts: string) => void;
}

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export function MediaPreviewPlayer({
  title,
  thumbnail,
  durationText,
  extractor,
  mediaType = "video",
  imageCount = 1,
  streamUrl,
  hasAudio = true,
  initialUnmuted,
  initialVolume,
  onAudioPrefChange,
  onSetTrimStart,
  onSetTrimEnd,
}: MediaPreviewPlayerProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveringControlsRef = useRef(false);
  const playingRef = useRef(false);

  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [streamFailed, setStreamFailed] = useState(false);
  const [muted, setMuted] = useState(!initialUnmuted);
  const [volume, setVolume] = useState(initialVolume > 0 ? initialVolume : 0.15);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);

  playingRef.current = playing;

  useEffect(() => {
    setMuted(!initialUnmuted);
    setVolume(initialVolume > 0 ? initialVolume : 0.15);
  }, [initialUnmuted, initialVolume]);

  useEffect(() => {
    setStarted(false);
    setPlaying(false);
    setBuffering(false);
    setStreamFailed(false);
    setCurrentTime(0);
    setDuration(0);
    setControlsVisible(true);
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, [streamUrl, thumbnail]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = muted;
    v.volume = Math.max(0, Math.min(1, volume));
  }, [muted, volume, started]);

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const armIdleTimer = useCallback(() => {
    clearIdleTimer();
    if (!playingRef.current || hoveringControlsRef.current) return;
    idleTimerRef.current = setTimeout(() => {
      if (playingRef.current && !hoveringControlsRef.current) {
        setControlsVisible(false);
      }
    }, 2000);
  }, [clearIdleTimer]);

  useEffect(() => {
    if (!playing) {
      clearIdleTimer();
      setControlsVisible(true);
    } else {
      armIdleTimer();
    }
    return clearIdleTimer;
  }, [playing, armIdleTimer, clearIdleTimer]);

  const handleMouseMove = () => {
    if (!started) return;
    setControlsVisible((prev) => (prev ? prev : true));
    armIdleTimer();
  };

  const handleMouseLeave = () => {
    if (!started) return;
    clearIdleTimer();
    hoveringControlsRef.current = false;
    if (playingRef.current) {
      setControlsVisible(false);
    }
  };

  const isImage = mediaType === "image";
  const canPlay = !isImage && Boolean(streamUrl) && !streamFailed;

  const startPlayback = () => {
    if (!canPlay) return;
    if (!started) {
      setStarted(true);
      setBuffering(true);
      setControlsVisible(true);
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => setStreamFailed(true));
    } else {
      v.pause();
    }
  };

  const toggleMute = () => {
    if (muted) {
      const nextVol = volume <= 0.01 ? 0.15 : volume;
      setVolume(nextVol);
      setMuted(false);
      onAudioPrefChange(true, nextVol);
    } else {
      setMuted(true);
      onAudioPrefChange(false, volume);
    }
  };

  const handleVolumeSlider = (pct: number) => {
    const v = Math.max(0, Math.min(1, pct / 100));
    setVolume(v);
    if (v <= 0.001) {
      setMuted(true);
      onAudioPrefChange(false, 0.15);
    } else {
      setMuted(false);
      onAudioPrefChange(true, v);
    }
  };

  const handleSeek = (pct: number) => {
    const v = videoRef.current;
    if (!v || !duration) return;
    const target = (pct / 100) * duration;
    v.currentTime = target;
    setCurrentTime(target);
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.();
    }
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const volPercent = muted ? 0 : Math.round(volume * 100);
  const showControlsBar = !playing || controlsVisible;

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={`group relative w-full aspect-video max-h-[56vh] rounded-[8px] overflow-hidden bg-[#050507] border border-[var(--wm-border-strong)] select-none flex items-center justify-center shadow-[0_14px_38px_rgba(0,0,0,0.55)] ${
        started && playing && !showControlsBar ? "cursor-none" : ""
      }`}
    >
      {started && canPlay ? (
        <video
          ref={videoRef}
          src={streamUrl}
          poster={thumbnail || undefined}
          muted={muted}
          autoPlay
          playsInline
          onClick={startPlayback}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onWaiting={() => setBuffering(true)}
          onCanPlay={() => setBuffering(false)}
          onPlaying={() => setBuffering(false)}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            v.muted = muted;
            v.volume = Math.max(0, Math.min(1, volume));
            if (Number.isFinite(v.duration)) setDuration(v.duration);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onEnded={() => {
            setPlaying(false);
            setControlsVisible(true);
          }}
          onError={() => {
            setBuffering(false);
            setStreamFailed(true);
            setStarted(false);
          }}
          className={`w-full h-full object-contain ${playing && !showControlsBar ? "cursor-none" : "cursor-pointer"}`}
        />
      ) : (
        <div
          onClick={canPlay ? startPlayback : undefined}
          className={`relative w-full h-full flex items-center justify-center ${canPlay ? "cursor-pointer" : ""}`}
        >
          {thumbnail ? (
            <img src={thumbnail} alt={title} className="w-full h-full object-contain" />
          ) : (
            <Film className="w-12 h-12 text-[var(--wm-text-dim)]" />
          )}

          {canPlay && (
            <div className="absolute inset-0 bg-black/22 group-hover:bg-black/34 transition-colors flex items-center justify-center">
              <button
                type="button"
                aria-label={t.grab.playerPlay}
                className="w-16 h-11 rounded-[10px] wolf-btn-primary flex items-center justify-center group-hover:scale-105 transition-transform cursor-pointer"
              >
                <Play className="w-5 h-5 fill-current ml-0.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {(extractor || isImage) && (
        <span
          className={`font-tech absolute top-3 left-3 px-2 py-0.5 rounded-[4px] bg-black/80 backdrop-blur-sm border border-white/12 text-[10.5px] uppercase tracking-wider font-semibold text-[var(--wm-gold)] pointer-events-none transition-opacity duration-200 ${
            started && !showControlsBar ? "opacity-0" : "opacity-100"
          }`}
        >
          {extractor}
          {isImage
            ? `${extractor ? " · " : ""}${imageCount > 1 ? `${t.grab.galleryTag} (${imageCount})` : t.grab.imageTag}`
            : ""}
        </span>
      )}

      {!started && durationText && (
        <span className="font-tech absolute bottom-3 right-3 px-2 py-0.5 rounded-[4px] bg-black/85 backdrop-blur-sm border border-white/12 text-[11.5px] font-medium text-white inline-flex items-center gap-1.5 pointer-events-none">
          <Clock className="w-3 h-3 text-[var(--wm-gold)]" />
          {durationText}
        </span>
      )}

      {buffering && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/35 pointer-events-none">
          <div className="w-11 h-11 rounded-[8px] bg-black/80 border border-[var(--wm-gold-border)] flex items-center justify-center">
            <Loader2 className="w-5 h-5 text-[var(--wm-gold)] animate-spin" />
          </div>
        </div>
      )}

      {streamFailed && (
        <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded-[4px] bg-black/85 border border-white/12 text-[11px] text-[var(--wm-text-muted)]">
          {t.grab.playerNoStream}
        </div>
      )}

      {started && canPlay && (
        <div
          onMouseEnter={() => {
            hoveringControlsRef.current = true;
            clearIdleTimer();
            setControlsVisible(true);
          }}
          onMouseLeave={() => {
            hoveringControlsRef.current = false;
            armIdleTimer();
          }}
          className={`absolute inset-x-0 bottom-0 px-3.5 pt-10 pb-2.5 bg-gradient-to-t from-black/95 via-black/75 to-transparent space-y-1.5 transition-all duration-200 ease-out ${
            showControlsBar
              ? "opacity-100 translate-y-0"
              : "opacity-0 translate-y-2 pointer-events-none"
          }`}
        >
          <div className="flex items-center">
            <input
              type="range"
              min={0}
              max={100}
              step={0.1}
              value={progressPct}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="Timeline"
              style={{ "--slider-pct": `${progressPct}%` } as React.CSSProperties}
              className="wolf-scrub w-full"
            />
          </div>

          <div className="flex items-center justify-between gap-3 text-[12px] text-white">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={startPlayback}
                title={playing ? t.grab.playerPause : t.grab.playerPlay}
                className="w-7 h-7 rounded-[5px] bg-white/10 hover:bg-[var(--wm-accent)] text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
              </button>

              {hasAudio && (
                <div className="h-7 flex items-center gap-2 px-2 rounded-[5px] bg-white/[0.07] border border-white/10">
                  <button
                    type="button"
                    onClick={toggleMute}
                    title={muted ? t.grab.playerUnmute : t.grab.playerMute}
                    className="text-white hover:text-[var(--wm-gold)] transition-colors cursor-pointer"
                  >
                    {muted || volume === 0 ? (
                      <VolumeX className="w-3.5 h-3.5 text-rose-300" />
                    ) : volume < 0.5 ? (
                      <Volume1 className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={volPercent}
                    onChange={(e) => handleVolumeSlider(Number(e.target.value))}
                    aria-label="Volume"
                    style={{ "--slider-pct": `${volPercent}%` } as React.CSSProperties}
                    className="wolf-slider !w-[74px]"
                  />
                  <span className="font-tech w-8 text-right text-[10.5px] font-medium text-[var(--wm-gold)]">
                    {volPercent}%
                  </span>
                </div>
              )}

              <span className="font-tech text-[11px] text-white/90 pl-0.5">
                {formatSec(currentTime)}{" "}
                <span className="text-white/45">/ {duration > 0 ? formatSec(duration) : durationText || "0:00"}</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {onSetTrimStart && (
                <button
                  type="button"
                  onClick={() => onSetTrimStart(formatTrimTimestamp(currentTime))}
                  title={t.grab.playerSetStart}
                  className="h-7 px-2 rounded-[5px] bg-white/[0.08] hover:bg-[var(--wm-accent-soft)] border border-white/10 hover:border-[var(--wm-accent-border)] text-[11px] font-medium text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Scissors className="w-3 h-3 text-[var(--wm-gold)]" />
                  <span>{t.grab.start}</span>
                </button>
              )}
              {onSetTrimEnd && (
                <button
                  type="button"
                  onClick={() => onSetTrimEnd(formatTrimTimestamp(currentTime))}
                  title={t.grab.playerSetEnd}
                  className="h-7 px-2 rounded-[5px] bg-white/[0.08] hover:bg-[var(--wm-accent-soft)] border border-white/10 hover:border-[var(--wm-accent-border)] text-[11px] font-medium text-white inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Scissors className="w-3 h-3 text-[var(--wm-gold)]" />
                  <span>{t.grab.end}</span>
                </button>
              )}
              <button
                type="button"
                onClick={toggleFullscreen}
                title={t.grab.playerFullscreen}
                className="w-7 h-7 rounded-[5px] bg-white/[0.08] hover:bg-white/20 border border-white/10 text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
