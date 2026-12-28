import { useCallback, useEffect, useRef, useState } from "react";
import {
  Play,
  Pause,
  SkipBack,
  Volume2,
  VolumeX,
  Repeat,
  AudioLines,
  Film,
  Sparkles,
  RotateCw,
  Check,
  X,
  Loader2,
  Scissors,
  ChevronLeft,
  ChevronRight,
  Layers,
  ArrowLeftRight,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { api } from "../../api/client";
import { formatTrimTimestamp, TrimRangeSlider } from "../../components/TrimRangeSlider";
import { parseTimestampSeconds } from "../../utils/filenamePreview";
import type {
  MediaFileItem,
  MediaPreviewResult,
  MediaProbeInfo,
  VideoForgeOptions,
} from "../../types/api";

export interface CompletedForgeMedia {
  jobId: string;
  srcPath: string;
  options: VideoForgeOptions;
  preview: MediaPreviewResult;
}

interface VariantSlot {
  slotIndex: number; // 0, 1, 2 => keys 2, 3, 4
  label: string;
  summary: string;
  trimStartSec: number;
  speed: number;
  options: VideoForgeOptions;
  preview: MediaPreviewResult;
  fromSaved?: boolean;
  savedName?: string;
}

type TrackKey = "orig" | "slot-0" | "slot-1" | "slot-2";

interface TrackPlayState {
  playing: boolean;
  time: number;
  dur: number;
}

interface MediaCompareStageProps {
  isActive?: boolean;
  file: MediaFileItem | null;
  mediaCount: number;
  vidOpts: VideoForgeOptions;
  playerVolume: number;
  completedResult?: CompletedForgeMedia | null;
  onProbeChange?: (info: MediaProbeInfo | null) => void;
  onPlayerAudioChange: (unmuted: boolean, volume: number) => void;
  onChangeTrim: (start: string, end: string) => void;
  onApplyVariantOptions: (opts: VideoForgeOptions) => void;
}

function summarizeOptions(
  opts: VideoForgeOptions,
  isAudioFile: boolean,
  appliedBitrate?: string,
): string {
  const parts: string[] = [];
  if (isAudioFile || opts.mode === "extract_audio" || opts.mode === "normalize_audio") {
    const fmt = (opts.audioFormat || "mp3").toUpperCase();
    const isLossless = fmt === "FLAC" || fmt === "WAV";
    if (isLossless) {
      parts.push(fmt);
    } else {
      const br = appliedBitrate && appliedBitrate !== "lossless"
        ? appliedBitrate
        : opts.audioBitrate && opts.audioBitrate !== "auto"
          ? opts.audioBitrate
          : "Auto";
      parts.push(`${fmt} ${br}`);
    }
    if (opts.normalizeLufs || opts.mode === "normalize_audio") {
      parts.push(`${opts.targetLufs} LUFS`);
    }
  } else if (opts.mode === "target_mb") {
    parts.push(`MP4 ≤ ${opts.targetMb} MB`);
  } else if (opts.mode === "webm") {
    parts.push("WebM VP9");
  } else if (opts.mode === "gif") {
    parts.push(`GIF ${opts.gifFps}fps ${opts.gifWidth}px`);
  } else {
    parts.push(
      opts.trimAction === "remove"
        ? "Cut out"
        : opts.lossless
          ? "Trim (Copy)"
          : "Trim (Exact)",
    );
  }

  if (opts.trimStart?.trim() || opts.trimEnd?.trim()) {
    const verb = opts.mode === "trim" && opts.trimAction === "remove" ? "Cut" : "Trim";
    parts.push(`${verb} ${opts.trimStart.trim() || "0:00"}-${opts.trimEnd.trim() || "end"}`);
  }
  if (opts.volumeDb && Math.abs(opts.volumeDb) >= 0.1) {
    parts.push(`${opts.volumeDb > 0 ? "+" : ""}${opts.volumeDb} dB`);
  }
  if (opts.eqPreset && opts.eqPreset !== "none") {
    const map: Record<string, string> = { voice: "Voice EQ", bass: "Bass EQ", radio: "Podcast EQ" };
    parts.push(map[opts.eqPreset] || opts.eqPreset);
  }
  if (opts.speed && Math.abs(opts.speed - 1) >= 0.02) {
    parts.push(`${opts.speed}×`);
  }
  if ((opts.fadeInSec || 0) > 0 || (opts.fadeOutSec || 0) > 0) {
    parts.push(`Fade ${opts.fadeInSec || 0}s/${opts.fadeOutSec || 0}s`);
  }
  if (!isAudioFile && opts.rotate) {
    parts.push(`${opts.rotate}°`);
  }
  if (!isAudioFile && opts.flipH) {
    parts.push("Flip");
  }
  if (!isAudioFile && opts.muteAudio) {
    parts.push("Muted");
  }
  return parts.join(" · ");
}

const SLOT_LETTERS = ["A", "B", "C"] as const;
const ALL_TRACK_KEYS: TrackKey[] = ["orig", "slot-0", "slot-1", "slot-2"];

const EMPTY_TRACK_STATES: Record<TrackKey, TrackPlayState> = {
  orig: { playing: false, time: 0, dur: 0 },
  "slot-0": { playing: false, time: 0, dur: 0 },
  "slot-1": { playing: false, time: 0, dur: 0 },
  "slot-2": { playing: false, time: 0, dur: 0 },
};

export function MediaCompareStage({
  isActive = true,
  file,
  mediaCount,
  vidOpts,
  playerVolume,
  completedResult,
  onProbeChange,
  onPlayerAudioChange,
  onChangeTrim,
  onApplyVariantOptions,
}: MediaCompareStageProps) {
  const { t } = useI18n();
  const [probe, setProbe] = useState<MediaProbeInfo | null>(null);
  const [fallbackDuration, setFallbackDuration] = useState(0);
  const [fullClip, setFullClip] = useState(false);
  const [loop, setLoop] = useState(false);
  const [volume, setVolume] = useState(playerVolume > 0.02 ? playerVolume : 0.4);
  const [muted, setMuted] = useState(false);

  const [slots, setSlots] = useState<Array<VariantSlot | null>>([null, null, null]);
  const slotsRef = useRef<Array<VariantSlot | null>>(slots);
  slotsRef.current = slots;
  const [targetSlot, setTargetSlot] = useState<"auto" | 0 | 1 | 2>("auto");
  const targetSlotRef = useRef<"auto" | 0 | 1 | 2>("auto");
  targetSlotRef.current = targetSlot;
  const [pendingOverwrite, setPendingOverwrite] = useState<CompletedForgeMedia | null>(null);
  const [renderingSlot, setRenderingSlot] = useState<number | null>(null);
  const [appliedSlot, setAppliedSlot] = useState<number | null>(null);
  const [error, setError] = useState("");
  const lastAttachedJobRef = useRef<string>("");

  // Independent 4-track audio comparison state (pause without reset + multi-play + Sync A/B)
  const [compareMode, setCompareMode] = useState<"ab" | "multi">("ab");
  const [syncTime, setSyncTime] = useState(true);
  const [selectedTracks, setSelectedTracks] = useState<Record<TrackKey, boolean>>({
    orig: true,
    "slot-0": true,
    "slot-1": true,
    "slot-2": true,
  });
  const [trackStates, setTrackStates] = useState<Record<TrackKey, TrackPlayState>>(EMPTY_TRACK_STATES);
  const audioRefs = useRef<Record<TrackKey, HTMLAudioElement | null>>({
    orig: null,
    "slot-0": null,
    "slot-1": null,
    "slot-2": null,
  });
  const lastPausedSetRef = useRef<TrackKey[]>([]);

  // Video & extracted-audio stage playback state (independent per-slot playheads)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageAudioRef = useRef<HTMLAudioElement | null>(null);
  const videoPosByKeyRef = useRef<Record<TrackKey, number>>({
    orig: 0,
    "slot-0": 0,
    "slot-1": 0,
    "slot-2": 0,
  });
  const [activeVideoKey, setActiveVideoKey] = useState<TrackKey>("orig");
  const activeVideoKeyRef = useRef<TrackKey>("orig");
  activeVideoKeyRef.current = activeVideoKey;
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoTime, setVideoTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoError, setVideoError] = useState("");

  const switchVideoKey = useCallback(
    (nextKey: TrackKey, forceTime?: number) => {
      const prevKey = activeVideoKeyRef.current;
      const mediaEl = videoRef.current || stageAudioRef.current;
      if (prevKey !== nextKey) {
        if (mediaEl) {
          videoPosByKeyRef.current[prevKey] = mediaEl.currentTime || 0;
          mediaEl.pause();
        }
        setVideoPlaying(false);
        setVideoError("");
        activeVideoKeyRef.current = nextKey;
        setActiveVideoKey(nextKey);
      }
      if (typeof forceTime === "number") {
        videoPosByKeyRef.current[nextKey] = Math.max(0, forceTime);
      }
      const nextPos = videoPosByKeyRef.current[nextKey] || 0;
      setVideoTime(nextPos);
      if (nextKey === "orig") {
        const origDur = (probe?.duration || 0) > 0 ? probe!.duration : fallbackDuration;
        setVideoDuration(origDur);
      } else {
        const sl = slotsRef.current[Number(nextKey.slice(5))];
        setVideoDuration(sl?.preview.durationSec || 0);
      }
    },
    [fallbackDuration, probe],
  );

  useEffect(() => {
    if (playerVolume > 0.02) setVolume(playerVolume);
  }, [playerVolume]);

  useEffect(() => {
    setProbe(null);
    onProbeChange?.(null);
    setFallbackDuration(0);
    setSlots([null, null, null]);
    setPendingOverwrite(null);
    setAppliedSlot(null);
    setError("");
    videoPosByKeyRef.current = { orig: 0, "slot-0": 0, "slot-1": 0, "slot-2": 0 };
    activeVideoKeyRef.current = "orig";
    setActiveVideoKey("orig");
    setVideoPlaying(false);
    setVideoTime(0);
    setVideoDuration(0);
    setVideoError("");
    for (const k of ALL_TRACK_KEYS) {
      const el = audioRefs.current[k];
      if (el) {
        el.pause();
        el.currentTime = 0;
      }
    }
    setTrackStates(EMPTY_TRACK_STATES);
    lastPausedSetRef.current = [];

    if (!file) return;
    let cancelled = false;
    void api
      .probeMedia(file.path)
      .then((info) => {
        if (!cancelled) {
          setProbe(info);
          onProbeChange?.(info);
          if (activeVideoKeyRef.current === "orig" && info.duration > 0) {
            setVideoDuration(info.duration);
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [file, onProbeChange]);

  const attachCompletedToSlot = useCallback(
    (result: CompletedForgeMedia, chosenIdx: number) => {
      if (!file) return;
      const opts = result.options;
      const prev = result.preview;
      const nextSlot: VariantSlot = {
        slotIndex: chosenIdx,
        label: `${t.forge.convertedSlotLabel} (${SLOT_LETTERS[chosenIdx]})`,
        summary: summarizeOptions(opts, file.kind === "audio", prev.appliedBitrate),
        trimStartSec:
          opts.mode === "trim" && opts.trimAction === "remove"
            ? (!opts.trimStart.trim() && opts.trimEnd.trim() ? (parseTimestampSeconds(opts.trimEnd) ?? 0) : 0)
            : opts.trimStart.trim()
              ? (parseTimestampSeconds(opts.trimStart) ?? 0)
              : 0,
        speed: opts.speed ?? 1,
        options: { ...opts },
        preview: prev,
        fromSaved: true,
        savedName: prev.savedName,
      };
      const nextSlots = [...slotsRef.current];
      nextSlots[chosenIdx] = nextSlot;
      slotsRef.current = nextSlots;
      setSlots(nextSlots);
      setPendingOverwrite(null);

      const tk = `slot-${chosenIdx}` as TrackKey;
      const el = audioRefs.current[tk];
      if (el) {
        el.pause();
        el.currentTime = 0;
      }
      setTrackStates((s) => ({
        ...s,
        [tk]: { playing: false, time: 0, dur: prev.durationSec || 0 },
      }));
      setAppliedSlot(chosenIdx);
      if (file.kind === "video") {
        if (videoRef.current) videoRef.current.pause();
        if (stageAudioRef.current) stageAudioRef.current.pause();
        videoPosByKeyRef.current[tk] = 0;
        activeVideoKeyRef.current = tk;
        setActiveVideoKey(tk);
        setVideoPlaying(false);
        setVideoTime(0);
        setVideoDuration(prev.durationSec || 0);
        setVideoError("");
      }
    },
    [file, t.forge.convertedSlotLabel],
  );

  // Auto-attach completed Convert output file: fills A -> B -> C first, respects pinned target slot, never silently overwrites when full
  useEffect(() => {
    if (!completedResult || !file || completedResult.srcPath !== file.path) return;
    if (lastAttachedJobRef.current === completedResult.jobId) return;
    lastAttachedJobRef.current = completedResult.jobId;

    const pinned = targetSlotRef.current;
    if (pinned !== "auto") {
      attachCompletedToSlot(completedResult, pinned);
      return;
    }

    const emptyIdx = slotsRef.current.findIndex((s) => s === null);
    if (emptyIdx !== -1) {
      attachCompletedToSlot(completedResult, emptyIdx);
    } else {
      // All 3 slots A/B/C are occupied — let the user pick which slot to replace so their best version stays safe
      setPendingOverwrite(completedResult);
    }
  }, [attachCompletedToSlot, completedResult, file]);

  useEffect(() => {
    for (const k of ALL_TRACK_KEYS) {
      const el = audioRefs.current[k];
      if (!el) continue;
      el.volume = muted ? 0 : volume;
      el.loop = loop;
    }
    if (videoRef.current) {
      videoRef.current.volume = muted ? 0 : volume;
      videoRef.current.muted = muted;
      videoRef.current.loop = loop;
    }
    if (stageAudioRef.current) {
      stageAudioRef.current.volume = muted ? 0 : volume;
      stageAudioRef.current.muted = muted;
      stageAudioRef.current.loop = loop;
    }
  }, [volume, muted, loop]);

  // Pause active playback cleanly when leaving the Convert Media tab
  useEffect(() => {
    if (isActive) return;
    if (videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
      setVideoPlaying(false);
    }
    if (stageAudioRef.current && !stageAudioRef.current.paused) {
      stageAudioRef.current.pause();
      setVideoPlaying(false);
    }
    let pausedAny = false;
    for (const k of ALL_TRACK_KEYS) {
      const el = audioRefs.current[k];
      if (el && !el.paused) {
        el.pause();
        pausedAny = true;
      }
    }
    if (pausedAny) {
      setTrackStates((prev) => {
        const next = { ...prev };
        for (const k of ALL_TRACK_KEYS) {
          const el = audioRefs.current[k];
          next[k] = { ...next[k], playing: false, time: el ? el.currentTime : next[k].time };
        }
        return next;
      });
    }
  }, [isActive]);

  const anyAudioPlaying = ALL_TRACK_KEYS.some((k) => trackStates[k].playing);

  const toOrigTimelineSec = useCallback(
    (key: TrackKey, localSec: number): number => {
      if (key === "orig") return localSec;
      const slot = slots[Number(key.slice(5))];
      if (!slot) return localSec;
      return slot.trimStartSec + localSec * (slot.speed || 1);
    },
    [slots],
  );

  const fromOrigTimelineSec = useCallback(
    (key: TrackKey, origSec: number, targetDur: number): number => {
      if (key === "orig") {
        return targetDur > 0 ? Math.max(0, Math.min(origSec, Math.max(0, targetDur - 0.05))) : Math.max(0, origSec);
      }
      const slot = slots[Number(key.slice(5))];
      if (!slot) return 0;
      const rel = (origSec - slot.trimStartSec) / (slot.speed || 1);
      if (rel < 0) return 0;
      return targetDur > 0 ? Math.min(rel, Math.max(0, targetDur - 0.05)) : rel;
    },
    [slots],
  );

  const toggleAudioTrack = useCallback(
    (key: TrackKey) => {
      const el = audioRefs.current[key];
      if (!el) return;

      if (!el.paused) {
        // Pause in place without resetting playback position
        el.pause();
        setTrackStates((prev) => ({
          ...prev,
          [key]: { ...prev[key], playing: false, time: el.currentTime },
        }));
        return;
      }

      // If switching in A/B mode, pause other playing tracks IN PLACE and convert source time via trimStartSec
      let syncOrigSec: number | null = null;
      if (compareMode === "ab") {
        for (const other of ALL_TRACK_KEYS) {
          if (other === key) continue;
          const otherEl = audioRefs.current[other];
          if (otherEl && !otherEl.paused) {
            if (syncOrigSec === null) {
              syncOrigSec = toOrigTimelineSec(other, otherEl.currentTime);
            }
            otherEl.pause();
          }
        }
        setTrackStates((prev) => {
          const next = { ...prev };
          for (const other of ALL_TRACK_KEYS) {
            if (other !== key && next[other].playing) {
              const otherEl = audioRefs.current[other];
              next[other] = {
                ...next[other],
                playing: false,
                time: otherEl ? otherEl.currentTime : next[other].time,
              };
            }
          }
          return next;
        });
      }

      if (compareMode === "ab" && syncTime && syncOrigSec !== null) {
        const targetDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        el.currentTime = fromOrigTimelineSec(key, syncOrigSec, targetDur);
      }

      el.volume = muted ? 0 : volume;
      el.loop = loop;
      void el
        .play()
        .then(() => {
          setTrackStates((prev) => ({
            ...prev,
            [key]: { ...prev[key], playing: true, time: el.currentTime },
          }));
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
        });
    },
    [compareMode, fromOrigTimelineSec, loop, muted, syncTime, toOrigTimelineSec, volume],
  );

  const seekAudioTrack = useCallback((key: TrackKey, sec: number) => {
    const el = audioRefs.current[key];
    if (!el) return;
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    const target = dur > 0 ? Math.max(0, Math.min(dur, sec)) : Math.max(0, sec);
    el.currentTime = target;
    setTrackStates((prev) => ({
      ...prev,
      [key]: { ...prev[key], time: target },
    }));
  }, []);

  const pauseAllAudio = useCallback(() => {
    const playingNow: TrackKey[] = [];
    for (const k of ALL_TRACK_KEYS) {
      const el = audioRefs.current[k];
      if (el && !el.paused) {
        playingNow.push(k);
        el.pause();
      }
    }
    if (playingNow.length > 0) lastPausedSetRef.current = playingNow;
    setTrackStates((prev) => {
      const next = { ...prev };
      for (const k of ALL_TRACK_KEYS) {
        const el = audioRefs.current[k];
        next[k] = { ...next[k], playing: false, time: el ? el.currentTime : next[k].time };
      }
      return next;
    });
  }, []);

  const playSelectedAudio = useCallback(() => {
    const activeKeys = ALL_TRACK_KEYS.filter((k) => {
      if (!selectedTracks[k]) return false;
      if (k === "orig") return Boolean(file);
      return Boolean(slots[Number(k.slice(5))]);
    });
    if (activeKeys.length === 0) return;

    // Align all selected tracks on the shared original timeline when Sync is enabled
    let anchorOrigSec: number | null = null;
    if (syncTime) {
      const selectedSlotStarts = activeKeys
        .filter((k) => k !== "orig")
        .map((k) => slots[Number(k.slice(5))]?.trimStartSec ?? 0);
      const maxTrimStart = selectedSlotStarts.length > 0 ? Math.max(...selectedSlotStarts) : 0;
      const origEl = audioRefs.current.orig;
      const currentOrig = origEl ? origEl.currentTime : 0;
      // If Original sits before the trimmed clip start, jump Original right to the clip start so tracks align in phase
      anchorOrigSec = currentOrig < maxTrimStart ? maxTrimStart : currentOrig;
    }

    for (const k of activeKeys) {
      const el = audioRefs.current[k];
      if (!el) continue;
      if (anchorOrigSec !== null) {
        const d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        el.currentTime = fromOrigTimelineSec(k, anchorOrigSec, d);
      }
      el.volume = muted ? 0 : volume;
      el.loop = loop;
      void el.play().catch(() => {});
    }
    setTrackStates((prev) => {
      const next = { ...prev };
      for (const k of activeKeys) {
        const el = audioRefs.current[k];
        next[k] = { ...next[k], playing: true, time: el ? el.currentTime : next[k].time };
      }
      return next;
    });
  }, [file, fromOrigTimelineSec, loop, muted, selectedTracks, slots, syncTime, volume]);

  const rewindAllAudio = useCallback(() => {
    for (const k of ALL_TRACK_KEYS) {
      const el = audioRefs.current[k];
      if (el) el.currentTime = 0;
    }
    setTrackStates((prev) => {
      const next = { ...prev };
      for (const k of ALL_TRACK_KEYS) {
        next[k] = { ...next[k], time: 0 };
      }
      return next;
    });
  }, []);

  // Keyboard shortcuts: 1-4 toggle tracks, Space pauses/resumes without resetting (only when Convert Media tab is visible)
  useEffect(() => {
    if (!file || !isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (file.kind === "audio") {
        if (e.key === "1") {
          e.preventDefault();
          toggleAudioTrack("orig");
        } else if (e.key === "2" || e.key === "3" || e.key === "4") {
          const idx = Number(e.key) - 2;
          if (slots[idx]) {
            e.preventDefault();
            toggleAudioTrack(`slot-${idx}` as TrackKey);
          }
        } else if (e.key === " ") {
          e.preventDefault();
          if (anyAudioPlaying) {
            pauseAllAudio();
          } else {
            const validPaused = lastPausedSetRef.current.filter((k) => Boolean(audioRefs.current[k]));
            const toResume = validPaused.length > 0 ? validPaused : (["orig"] as TrackKey[]);
            for (const k of toResume) {
              const el = audioRefs.current[k];
              if (el) {
                el.volume = muted ? 0 : volume;
                el.loop = loop;
                void el.play().catch(() => {});
              }
            }
            setTrackStates((prev) => {
              const next = { ...prev };
              for (const k of toResume) {
                if (audioRefs.current[k]) next[k] = { ...next[k], playing: true };
              }
              return next;
            });
          }
        }
      } else {
        if (e.key === "1") {
          e.preventDefault();
          switchVideoKey("orig");
        } else if (e.key === "2" || e.key === "3" || e.key === "4") {
          const idx = Number(e.key) - 2;
          if (slots[idx]) {
            e.preventDefault();
            switchVideoKey(`slot-${idx}` as TrackKey);
          }
        } else if (e.key === " ") {
          const mediaEl = videoRef.current || stageAudioRef.current;
          if (mediaEl) {
            e.preventDefault();
            if (mediaEl.paused) void mediaEl.play().catch(() => {});
            else mediaEl.pause();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [anyAudioPlaying, file, isActive, loop, muted, pauseAllAudio, slots, switchVideoKey, toggleAudioTrack, volume]);

  const handleRenderSlot = async (slotIdx: number) => {
    if (!file || renderingSlot !== null) return;
    setError("");
    setRenderingSlot(slotIdx);
    try {
      const snapshotOpts: VideoForgeOptions = { ...vidOpts };
      const preview = await api.forgeMediaPreview(file.path, snapshotOpts, fullClip);
      const nextSlot: VariantSlot = {
        slotIndex: slotIdx,
        label: `${t.forge.compareVariant} ${SLOT_LETTERS[slotIdx]}`,
        summary: summarizeOptions(snapshotOpts, file.kind === "audio", preview.appliedBitrate),
        trimStartSec:
          snapshotOpts.mode === "trim" && snapshotOpts.trimAction === "remove"
            ? (!snapshotOpts.trimStart.trim() && snapshotOpts.trimEnd.trim()
                ? (parseTimestampSeconds(snapshotOpts.trimEnd) ?? 0)
                : 0)
            : snapshotOpts.trimStart.trim()
              ? (parseTimestampSeconds(snapshotOpts.trimStart) ?? 0)
              : 0,
        speed: snapshotOpts.speed ?? 1,
        options: snapshotOpts,
        preview,
        fromSaved: false,
      };
      const tk = `slot-${slotIdx}` as TrackKey;
      const nextSlots = [...slotsRef.current];
      nextSlots[slotIdx] = nextSlot;
      slotsRef.current = nextSlots;
      setSlots(nextSlots);
      setTrackStates((prev) => ({
        ...prev,
        [tk]: { playing: false, time: 0, dur: preview.durationSec || 0 },
      }));
      setAppliedSlot(slotIdx);
      if (file.kind === "video") {
        if (videoRef.current) videoRef.current.pause();
        if (stageAudioRef.current) stageAudioRef.current.pause();
        videoPosByKeyRef.current[tk] = 0;
        activeVideoKeyRef.current = tk;
        setActiveVideoKey(tk);
        setVideoPlaying(false);
        setVideoTime(0);
        setVideoDuration(preview.durationSec || 0);
        setVideoError("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenderingSlot(null);
    }
  };

  const handleClearSlot = (slotIdx: number) => {
    const tk = `slot-${slotIdx}` as TrackKey;
    const el = audioRefs.current[tk];
    if (el) {
      el.pause();
      el.currentTime = 0;
    }
    videoPosByKeyRef.current[tk] = 0;
    setTrackStates((prev) => ({ ...prev, [tk]: { playing: false, time: 0, dur: 0 } }));
    const nextSlots = [...slotsRef.current];
    nextSlots[slotIdx] = null;
    slotsRef.current = nextSlots;
    setSlots(nextSlots);
    if (activeVideoKey === tk) switchVideoKey("orig");
    if (appliedSlot === slotIdx) setAppliedSlot(null);
  };

  const handleApplySlot = (slot: VariantSlot) => {
    setAppliedSlot(slot.slotIndex);
    onApplyVariantOptions({ ...slot.options });
  };

  const handleVolumeChange = (pct: number) => {
    const v = Math.max(0, Math.min(1, pct / 100));
    setVolume(v);
    setMuted(v <= 0.001);
    onPlayerAudioChange(v > 0.001, v > 0.001 ? v : 0.15);
  };

  if (!file) {
    return (
      <div className="flex-1 min-h-[340px] rounded-[8px] wolf-stage-well flex flex-col items-center justify-center text-center px-10 gap-2.5">
        <Film className="w-9 h-9 text-[var(--wm-gold)]/70" />
        <p className="text-[14px] font-semibold text-[var(--wm-text)]">{t.forge.mediaStageTitle}</p>
        {mediaCount > 0 ? (
          <p className="font-tech text-[12.5px] text-[var(--wm-gold)] font-medium">
            {mediaCount} {t.forge.mediaStageReady}
          </p>
        ) : (
          <p className="text-[12.5px] text-[var(--wm-text-muted)] max-w-md leading-relaxed">
            {t.forge.mediaStageEmpty}
          </p>
        )}
      </div>
    );
  }

  const duration = (probe?.duration || 0) > 0 ? probe!.duration : fallbackDuration;
  const volPct = muted ? 0 : Math.round(volume * 100);
  const isAudioFile = file.kind === "audio";
  const fps = probe?.fps && probe.fps > 1 ? probe.fps : 25;
  const stepSec = isAudioFile ? 0.05 : Math.round((1 / fps) * 1000) / 1000;

  const activeSlotObj =
    activeVideoKey.startsWith("slot-") ? slots[Number(activeVideoKey.slice(5))] || null : null;

  const activeMediaDur =
    videoDuration > 0
      ? videoDuration
      : activeSlotObj
        ? activeSlotObj.preview.durationSec || 0
        : duration;

  // Map the currently visible clip's playhead onto Original's trim bar so it stays visible and accurate on every slot
  const trimPlayheadSec =
    activeVideoKey === "orig"
      ? videoTime
      : activeSlotObj && activeSlotObj.preview.format !== "gif"
        ? Math.max(0, Math.min(duration, activeSlotObj.trimStartSec + videoTime * (activeSlotObj.speed || 1)))
        : undefined;

  const playheadNow = isAudioFile ? trackStates.orig.time : videoTime;

  const seekActiveVideoMedia = (targetSec: number) => {
    const mediaEl = videoRef.current || stageAudioRef.current;
    const maxDur =
      mediaEl && Number.isFinite(mediaEl.duration) && mediaEl.duration > 0
        ? mediaEl.duration
        : activeMediaDur;
    const clamped = maxDur > 0 ? Math.max(0, Math.min(maxDur, targetSec)) : Math.max(0, targetSec);
    if (mediaEl) {
      mediaEl.currentTime = clamped;
    }
    videoPosByKeyRef.current[activeVideoKey] = clamped;
    setVideoTime(clamped);
  };

  const nudgePlayhead = (delta: number) => {
    if (isAudioFile) {
      if (duration <= 0) return;
      const next = Math.max(0, Math.min(duration, Math.round((playheadNow + delta) * 1000) / 1000));
      seekAudioTrack("orig", next);
      return;
    }
    const maxDur = activeMediaDur > 0 ? activeMediaDur : duration;
    if (maxDur <= 0) return;
    const next = Math.max(0, Math.min(maxDur, Math.round((videoTime + delta) * 1000) / 1000));
    const mediaEl = videoRef.current || stageAudioRef.current;
    if (mediaEl) {
      mediaEl.pause();
      mediaEl.currentTime = next;
    }
    videoPosByKeyRef.current[activeVideoKey] = next;
    setVideoPlaying(false);
    setVideoTime(next);
  };

  const hasTrim = Boolean(vidOpts.trimStart.trim() || vidOpts.trimEnd.trim());
  const activeTrimAction: "keep" | "remove" =
    vidOpts.mode === "trim" && vidOpts.trimAction === "remove" ? "remove" : "keep";
  const readySlotCount = slots.filter(Boolean).length;

  const setSmartTrimStart = (pos: number) => {
    const nextStart = pos <= 0.02 ? "" : formatTrimTimestamp(pos);
    const curEndSec = vidOpts.trimEnd.trim() ? parseTimestampSeconds(vidOpts.trimEnd) : null;
    const nextEnd = curEndSec !== null && pos >= curEndSec - 0.04 ? "" : vidOpts.trimEnd;
    onChangeTrim(nextStart, nextEnd);
  };

  const setSmartTrimEnd = (pos: number) => {
    const nextEnd = pos >= duration - 0.02 ? "" : formatTrimTimestamp(pos);
    const curStartSec = vidOpts.trimStart.trim() ? parseTimestampSeconds(vidOpts.trimStart) : null;
    const nextStart = curStartSec !== null && pos <= curStartSec + 0.04 ? "" : vidOpts.trimStart;
    onChangeTrim(nextStart, nextEnd);
  };

  const renderSlotTargetBar = () => (
    <div className="space-y-2 shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <span className="text-[11px] text-[var(--wm-text-muted)]">{t.forge.compareTargetSlot}</span>
        <div className="p-[2px] rounded-[5px] wolf-segmented inline-flex gap-[2px]">
          {(["auto", 0, 1, 2] as const).map((opt) => {
            const active = targetSlot === opt;
            const occupied = opt !== "auto" && Boolean(slots[opt]);
            return (
              <button
                key={String(opt)}
                type="button"
                onClick={() => setTargetSlot(opt)}
                className={`font-tech h-6 px-2.5 rounded-[3px] text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  active
                    ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)]"
                    : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
                }`}
              >
                {opt === "auto" ? t.forge.compareTargetAuto : SLOT_LETTERS[opt]}
                {occupied && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      active ? "bg-[var(--wm-accent-fg)]/80" : "bg-[var(--wm-gold)]"
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {pendingOverwrite && (
        <div className="px-3 py-2.5 rounded-[8px] bg-[var(--wm-accent-soft)] border border-[var(--wm-gold-border)] flex flex-wrap items-center justify-between gap-2.5">
          <p className="text-[11.5px] text-[var(--wm-text)] leading-snug">
            {t.forge.compareOverwritePrompt
              .replace("{name}", pendingOverwrite.preview.savedName || file.name)
              .replace("{size}", pendingOverwrite.preview.sizeText)}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {([0, 1, 2] as const).map((idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => attachCompletedToSlot(pendingOverwrite, idx)}
                className="font-tech h-7 px-2.5 rounded-[5px] wolf-btn-primary text-[11px] font-semibold cursor-pointer"
              >
                {t.forge.compareReplaceSlot} {SLOT_LETTERS[idx]}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPendingOverwrite(null)}
              className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary text-[11px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] cursor-pointer"
            >
              {t.forge.compareDismiss}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 min-w-0">
      {/* Top playback & sample bar */}
      <div className="px-3.5 py-2.5 rounded-[8px] wolf-card flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="w-8 h-8 rounded-[6px] bg-[var(--wm-accent-soft)] border border-[var(--wm-accent-border)] flex items-center justify-center shrink-0">
            {isAudioFile ? (
              <AudioLines className="w-4 h-4 text-[var(--wm-gold)]" />
            ) : (
              <Film className="w-4 h-4 text-[var(--wm-gold)]" />
            )}
          </div>
          <div className="min-w-0">
            <p className="text-[12.5px] font-semibold text-[var(--wm-text)] truncate" title={file.name}>
              {file.name}
            </p>
            <p className="font-tech text-[10.5px] text-[var(--wm-text-muted)]">
              {file.ext.toUpperCase()}
              {probe?.audioLossless
                ? " · Lossless"
                : probe?.audioBitrateKbps
                  ? ` · ${probe.audioBitrateKbps} kbps`
                  : ""}
              {" · "}
              {file.sizeText}
              {duration > 0 ? ` · ${formatTrimTimestamp(duration)}` : ""}
              {probe?.width && probe?.height ? ` · ${probe.width}×${probe.height}` : ""}
              {probe?.fps ? ` · ${Math.round(probe.fps)}fps` : ""}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="p-[2px] rounded-[5px] wolf-segmented inline-flex gap-[2px]">
            <button
              type="button"
              onClick={() => setFullClip(false)}
              className={`h-6 px-2 rounded-[3px] text-[10.5px] font-semibold cursor-pointer ${
                !fullClip
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              {t.forge.compareQuickSample}
            </button>
            <button
              type="button"
              onClick={() => setFullClip(true)}
              className={`h-6 px-2 rounded-[3px] text-[10.5px] font-semibold cursor-pointer ${
                fullClip
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              {t.forge.compareFullClip}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setLoop((v) => !v)}
            className={`h-7 px-2.5 rounded-[5px] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
              loop ? "wolf-tile-active text-[var(--wm-gold)]" : "wolf-btn-secondary"
            }`}
          >
            <Repeat className="w-3 h-3" />
            {t.forge.compareLoop}
          </button>

          <div className="h-7 px-2 rounded-[5px] wolf-segmented inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="text-[var(--wm-gold)] cursor-pointer"
            >
              {muted || volume <= 0.001 ? (
                <VolumeX className="w-3.5 h-3.5 text-rose-300" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={volPct}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              style={{ "--slider-pct": `${volPct}%` } as React.CSSProperties}
              className="wolf-slider !w-16"
            />
            <span className="font-tech text-[10px] w-7 text-right text-[var(--wm-gold)]">
              {volPct}%
            </span>
          </div>
        </div>
      </div>

      {error && (
        <div className="px-3.5 py-2 rounded-[6px] bg-rose-500/12 border border-rose-500/30 text-[11.5px] text-rose-200 shrink-0">
          {error}
        </div>
      )}

      {isAudioFile ? (
        /* ================= AUDIO 4-TRACK INDEPENDENT COMPARATOR ================= */
        <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-y-auto overflow-x-hidden pr-0.5">
          {duration > 0.1 && (
            <div className="px-3.5 py-2.5 rounded-[8px] wolf-card space-y-2 shrink-0">
              <TrimRangeSlider
                duration={duration}
                startText={vidOpts.trimStart}
                endText={vidOpts.trimEnd}
                trimAction={activeTrimAction}
                playheadSec={trackStates.orig.time}
                clipLabel={t.forge.trimClipLen}
                removeLabel={t.forge.trimCutOutLabel}
                outputLabel={t.forge.trimOutputLabel}
                onChangeStart={(ts) => onChangeTrim(ts, vidOpts.trimEnd)}
                onChangeEnd={(ts) => onChangeTrim(vidOpts.trimStart, ts)}
                onSeekPlayhead={(sec) => seekAudioTrack("orig", sec)}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--wm-border)]/70">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => nudgePlayhead(-stepSec)}
                    className="font-tech h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <ChevronLeft className="w-3 h-3 text-[var(--wm-gold)]" />
                    {t.forge.compareStepBack}
                  </button>
                  <button
                    type="button"
                    onClick={() => nudgePlayhead(stepSec)}
                    className="font-tech h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    {t.forge.compareStepFwd}
                    <ChevronRight className="w-3 h-3 text-[var(--wm-gold)]" />
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSmartTrimStart(playheadNow)}
                    className="h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Scissors className="w-3 h-3 text-[var(--wm-gold)]" />
                    {t.forge.compareSetStart}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSmartTrimEnd(playheadNow)}
                    className="h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Scissors className="w-3 h-3 text-[var(--wm-gold)]" />
                    {t.forge.compareSetEnd}
                  </button>
                  {hasTrim && (
                    <button
                      type="button"
                      onClick={() => onChangeTrim("", "")}
                      className="h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] cursor-pointer"
                    >
                      {t.forge.compareClearTrim}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Multi-play / Switch A-B / Sync control bar */}
          <div className="px-3 py-2 rounded-[8px] wolf-card flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <div className="p-[2px] rounded-[5px] wolf-segmented inline-flex gap-[2px]">
                <button
                  type="button"
                  onClick={() => setCompareMode("ab")}
                  className={`h-6 px-2.5 rounded-[3px] text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    compareMode === "ab"
                      ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)]"
                      : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
                  }`}
                >
                  <ArrowLeftRight className="w-3 h-3" />
                  {t.forge.compareModeAB}
                </button>
                <button
                  type="button"
                  onClick={() => setCompareMode("multi")}
                  className={`h-6 px-2.5 rounded-[3px] text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    compareMode === "multi"
                      ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)]"
                      : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
                  }`}
                >
                  <Layers className="w-3 h-3" />
                  {t.forge.compareModeMulti}
                </button>
              </div>

              <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncTime}
                  onChange={(e) => setSyncTime(e.target.checked)}
                />
                {t.forge.compareSyncAB}
              </label>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={readySlotCount === 0 && !selectedTracks.orig}
                onClick={anyAudioPlaying ? pauseAllAudio : playSelectedAudio}
                className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary disabled:opacity-40 text-[11px] font-semibold text-[var(--wm-gold)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                {anyAudioPlaying ? (
                  <>
                    <Pause className="w-3 h-3" />
                    {t.forge.comparePauseAll}
                  </>
                ) : (
                  <>
                    <Play className="w-3 h-3 fill-current" />
                    {t.forge.comparePlaySelected}
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={rewindAllAudio}
                title={t.forge.compareRewindAll}
                className="h-7 px-2 rounded-[5px] wolf-btn-secondary text-[11px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] inline-flex items-center gap-1 cursor-pointer"
              >
                <SkipBack className="w-3 h-3" />
              </button>
            </div>
          </div>

          {renderSlotTargetBar()}

          {/* Slot 1: Original */}
          {(() => {
            const st = trackStates.orig;
            const d = st.dur > 0 ? st.dur : duration;
            const pct = d > 0 ? Math.min(100, (st.time / d) * 100) : 0;
            return (
              <div
                className={`p-3 rounded-[8px] border flex items-center gap-2.5 transition-colors ${
                  st.playing
                    ? "bg-[var(--wm-accent-soft)] border-[var(--wm-accent-border)]"
                    : "wolf-card hover:border-[var(--wm-border-strong)]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={selectedTracks.orig}
                  onChange={(e) =>
                    setSelectedTracks((prev) => ({ ...prev, orig: e.target.checked }))
                  }
                  title={t.forge.compareSelectTrack}
                />

                <button
                  type="button"
                  onClick={() => toggleAudioTrack("orig")}
                  className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer ${
                    st.playing ? "wolf-btn-primary" : "wolf-btn-secondary text-[var(--wm-gold)]"
                  }`}
                >
                  {st.playing ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={st.time <= 0.05}
                  onClick={() => seekAudioTrack("orig", 0)}
                  title={t.forge.compareRewindTrack}
                  className="w-6 h-6 rounded-[4px] wolf-btn-secondary disabled:opacity-30 flex items-center justify-center text-[var(--wm-text-muted)] hover:text-[var(--wm-gold)] shrink-0 cursor-pointer"
                >
                  <SkipBack className="w-3 h-3" />
                </button>

                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-tech text-[10px] px-1.5 py-[1px] rounded-[4px] bg-[var(--wm-input)] border border-[var(--wm-border-strong)] text-[var(--wm-text-muted)]">
                      1
                    </span>
                    <span className="text-[13px] font-semibold text-[var(--wm-text)]">
                      {t.forge.compareOriginal}
                    </span>
                    <span className="font-tech text-[10.5px] px-2 py-[1px] rounded-[4px] bg-white/[0.05] border border-[var(--wm-border)] text-[var(--wm-gold)]">
                      {file.ext.toUpperCase()}
                      {probe?.audioBitrateKbps && !probe?.audioLossless ? ` · ${probe.audioBitrateKbps}k` : ""}
                      {" · "}
                      {file.sizeText}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={0.1}
                      value={pct}
                      onChange={(e) => {
                        if (d <= 0) return;
                        seekAudioTrack("orig", (Number(e.target.value) / 100) * d);
                      }}
                      style={{ "--slider-pct": `${pct}%` } as React.CSSProperties}
                      className="wolf-scrub flex-1"
                    />
                    <span className="font-tech text-[10.5px] text-[var(--wm-text-muted)] w-[94px] text-right shrink-0">
                      {formatTrimTimestamp(st.time)} / {formatTrimTimestamp(d)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Slots 2, 3, 4: Modified Effect Variants A / B / C */}
          {slots.map((slot, idx) => {
            const keyNum = idx + 2;
            const trackKey = `slot-${idx}` as TrackKey;
            const isRendering = renderingSlot === idx;
            const st = trackStates[trackKey];
            const isApplied = appliedSlot === idx && Boolean(slot);
            const d = st.dur > 0 ? st.dur : slot?.preview.durationSec || 0;
            const pct = d > 0 ? Math.min(100, (st.time / d) * 100) : 0;

            if (!slot) {
              return (
                <div
                  key={idx}
                  className="p-3 rounded-[8px] border border-dashed border-[var(--wm-border-strong)] bg-white/[0.012] flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-tech w-9 h-9 rounded-full bg-[var(--wm-input)] border border-[var(--wm-border)] text-[12px] text-[var(--wm-text-dim)] flex items-center justify-center shrink-0">
                      {keyNum}
                    </span>
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-semibold text-[var(--wm-text-muted)]">
                        {t.forge.compareVariant} {SLOT_LETTERS[idx]}
                      </p>
                      <p className="text-[11px] text-[var(--wm-text-dim)] truncate">
                        {t.forge.compareEmptySlot}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={renderingSlot !== null}
                    onClick={() => void handleRenderSlot(idx)}
                    className="h-8 px-3 rounded-[6px] wolf-btn-secondary disabled:opacity-45 text-[11.5px] font-medium text-[var(--wm-gold)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    {isRendering ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {isRendering ? t.forge.compareRendering : t.forge.compareRender}
                  </button>
                </div>
              );
            }

            return (
              <div
                key={idx}
                className={`p-3 rounded-[8px] border flex items-center gap-2.5 transition-colors ${
                  st.playing
                    ? "bg-[var(--wm-accent-soft)] border-[var(--wm-accent-border)]"
                    : isApplied
                      ? "bg-emerald-500/[0.06] border-emerald-400/40"
                      : "wolf-card hover:border-[var(--wm-border-strong)]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={selectedTracks[trackKey]}
                  onChange={(e) =>
                    setSelectedTracks((prev) => ({ ...prev, [trackKey]: e.target.checked }))
                  }
                  title={t.forge.compareSelectTrack}
                />

                <button
                  type="button"
                  onClick={() => toggleAudioTrack(trackKey)}
                  className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer ${
                    st.playing ? "wolf-btn-primary" : "wolf-btn-secondary text-[var(--wm-gold)]"
                  }`}
                >
                  {st.playing ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={st.time <= 0.05}
                  onClick={() => seekAudioTrack(trackKey, 0)}
                  title={t.forge.compareRewindTrack}
                  className="w-6 h-6 rounded-[4px] wolf-btn-secondary disabled:opacity-30 flex items-center justify-center text-[var(--wm-text-muted)] hover:text-[var(--wm-gold)] shrink-0 cursor-pointer"
                >
                  <SkipBack className="w-3 h-3" />
                </button>

                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-tech text-[10px] px-1.5 py-[1px] rounded-[4px] bg-[var(--wm-input)] border border-[var(--wm-border-strong)] text-[var(--wm-text-muted)]">
                      {keyNum}
                    </span>
                    <span className="text-[13px] font-semibold text-[var(--wm-text)]">
                      {slot.label}
                    </span>
                    {slot.fromSaved && (
                      <span className="font-tech text-[9.5px] px-1.5 py-[1px] rounded-[4px] bg-emerald-500/20 border border-emerald-400/45 text-emerald-300 font-semibold">
                        {t.forge.savedOutputBadge}
                      </span>
                    )}
                    <span
                      className="font-tech text-[10.5px] px-2 py-[1px] rounded-[4px] bg-white/[0.05] border border-[var(--wm-border)] text-[var(--wm-gold)]"
                      title={
                        slot.preview.isPartial && slot.preview.clipDurationSec
                          ? `${formatTrimTimestamp(slot.preview.clipDurationSec)} -> ~${slot.preview.estFullSizeText}`
                          : slot.savedName || undefined
                      }
                    >
                      {slot.preview.isPartial
                        ? t.forge.sampleEstimateLabel
                            .replace("{dur}", String(Math.round(slot.preview.durationSec)))
                            .replace("{size}", slot.preview.estFullSizeText)
                        : slot.preview.sizeText}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--wm-text-muted)] truncate" title={slot.summary}>
                    {slot.summary}
                  </p>
                  <div className="flex items-center gap-2.5 pt-0.5">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={0.1}
                      value={pct}
                      onChange={(e) => {
                        if (d <= 0) return;
                        seekAudioTrack(trackKey, (Number(e.target.value) / 100) * d);
                      }}
                      style={{ "--slider-pct": `${pct}%` } as React.CSSProperties}
                      className="wolf-scrub flex-1"
                    />
                    <span className="font-tech text-[10.5px] text-[var(--wm-text-muted)] w-[94px] text-right shrink-0">
                      {formatTrimTimestamp(st.time)} / {formatTrimTimestamp(d)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleApplySlot(slot)}
                    className={`h-8 px-2.5 rounded-[5px] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                      isApplied
                        ? "bg-emerald-500/20 border border-emerald-400/45 text-emerald-300"
                        : "wolf-btn-secondary text-[var(--wm-text)]"
                    }`}
                  >
                    <Check className="w-3 h-3" />
                    {isApplied ? t.forge.compareApplied : t.forge.compareApply}
                  </button>
                  <button
                    type="button"
                    disabled={renderingSlot !== null}
                    onClick={() => void handleRenderSlot(idx)}
                    title={t.forge.compareRefresh}
                    className="w-7 h-8 rounded-[5px] wolf-btn-secondary flex items-center justify-center text-[var(--wm-gold)] disabled:opacity-40 cursor-pointer"
                  >
                    {isRendering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCw className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleClearSlot(idx)}
                    className="w-7 h-8 rounded-[5px] wolf-btn-secondary flex items-center justify-center text-[var(--wm-text-dim)] hover:text-rose-300 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}

          <p className="text-[11px] text-[var(--wm-text-dim)] text-center pt-0.5">
            {t.forge.compareAudioHint} · <span className="font-tech">{t.forge.compareShortcuts}</span>
          </p>

          {/* 4 independent hidden <audio> elements for true pause & multi-play */}
          <audio
            key={file.previewUrl}
            ref={(el) => {
              audioRefs.current.orig = el;
            }}
            src={file.previewUrl}
            preload="auto"
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration || 0;
              if (d > 0 && !fallbackDuration) setFallbackDuration(d);
              setTrackStates((prev) => ({ ...prev, orig: { ...prev.orig, dur: d } }));
            }}
            onTimeUpdate={(e) => {
              const ct = e.currentTarget.currentTime;
              setTrackStates((prev) => ({ ...prev, orig: { ...prev.orig, time: ct } }));
            }}
            onEnded={() => {
              if (!loop) {
                setTrackStates((prev) => ({ ...prev, orig: { ...prev.orig, playing: false } }));
              }
            }}
          />

          {slots.map((slot, idx) => {
            const tk = `slot-${idx}` as TrackKey;
            if (!slot) return null;
            return (
              <audio
                key={slot.preview.previewUrl}
                ref={(el) => {
                  audioRefs.current[tk] = el;
                }}
                src={slot.preview.previewUrl}
                preload="auto"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration || 0;
                  setTrackStates((prev) => ({ ...prev, [tk]: { ...prev[tk], dur: d } }));
                }}
                onTimeUpdate={(e) => {
                  const ct = e.currentTarget.currentTime;
                  setTrackStates((prev) => ({ ...prev, [tk]: { ...prev[tk], time: ct } }));
                }}
                onEnded={() => {
                  if (!loop) {
                    setTrackStates((prev) => ({ ...prev, [tk]: { ...prev[tk], playing: false } }));
                  }
                }}
              />
            );
          })}
        </div>
      ) : (
        /* ================= VIDEO STAGE + FRAME-ACCURATE TRIM SLIDER + 3 COMPARE SLOTS ================= */
        <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-y-auto overflow-x-hidden pr-0.5">
          <div className="relative w-full aspect-video max-h-[42vh] rounded-[8px] overflow-hidden bg-[#050507] border border-[var(--wm-border-strong)] flex items-center justify-center shrink-0">
            {activeSlotObj && activeSlotObj.preview.format === "gif" ? (
              <img
                src={activeSlotObj.preview.previewUrl}
                alt={activeSlotObj.label}
                className="w-full h-full object-contain"
              />
            ) : activeSlotObj && activeSlotObj.preview.isAudio ? (
              <div className="w-full max-w-md flex flex-col items-center gap-3 p-6 text-center">
                <div className="w-11 h-11 rounded-[8px] wolf-card flex items-center justify-center">
                  <AudioLines className="w-5 h-5 text-[var(--wm-gold)]" />
                </div>
                <div>
                  <p className="text-[13px] font-semibold text-[var(--wm-text)]">{activeSlotObj.label}</p>
                  <p className="text-[11.5px] text-[var(--wm-text-muted)] mt-0.5">{activeSlotObj.summary}</p>
                </div>
                <audio
                  ref={stageAudioRef}
                  key={activeSlotObj.preview.previewUrl}
                  src={activeSlotObj.preview.previewUrl}
                  loop={loop}
                  onPlay={() => setVideoPlaying(true)}
                  onPause={() => setVideoPlaying(false)}
                  onEnded={() => setVideoPlaying(false)}
                  onLoadedMetadata={(e) => {
                    const a = e.currentTarget;
                    a.volume = muted ? 0 : volume;
                    a.muted = muted;
                    if (Number.isFinite(a.duration) && a.duration > 0) {
                      setVideoDuration(a.duration);
                      const saved = videoPosByKeyRef.current[activeVideoKey] || 0;
                      if (saved > 0.01) {
                        const clamped = Math.min(saved, Math.max(0, a.duration - 0.05));
                        a.currentTime = clamped;
                        setVideoTime(clamped);
                      }
                    }
                  }}
                  onTimeUpdate={(e) => {
                    const ct = e.currentTarget.currentTime;
                    videoPosByKeyRef.current[activeVideoKey] = ct;
                    setVideoTime(ct);
                  }}
                />
                <div className="w-full flex items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      const a = stageAudioRef.current;
                      if (!a) return;
                      if (a.paused) void a.play().catch(() => {});
                      else a.pause();
                    }}
                    className="w-8 h-8 rounded-[6px] wolf-btn-primary flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    {videoPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
                  </button>
                  <button
                    type="button"
                    disabled={videoTime <= 0.05}
                    onClick={() => seekActiveVideoMedia(0)}
                    title={t.forge.compareRewindTrack}
                    className="w-7 h-7 rounded-[5px] wolf-btn-secondary disabled:opacity-35 flex items-center justify-center text-[var(--wm-text-muted)] hover:text-[var(--wm-gold)] shrink-0 cursor-pointer"
                  >
                    <SkipBack className="w-3 h-3" />
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={0.1}
                    value={activeMediaDur > 0 ? Math.min(100, (videoTime / activeMediaDur) * 100) : 0}
                    onChange={(e) => {
                      if (activeMediaDur <= 0) return;
                      seekActiveVideoMedia((Number(e.target.value) / 100) * activeMediaDur);
                    }}
                    style={{
                      "--slider-pct": `${activeMediaDur > 0 ? Math.min(100, (videoTime / activeMediaDur) * 100) : 0}%`,
                    } as React.CSSProperties}
                    className="wolf-scrub flex-1"
                  />
                  <span className="font-tech text-[10.5px] text-[var(--wm-text-muted)] shrink-0">
                    {formatTrimTimestamp(videoTime)} / {formatTrimTimestamp(activeMediaDur)}
                  </span>
                </div>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  key={activeSlotObj ? activeSlotObj.preview.previewUrl : file.previewUrl}
                  src={activeSlotObj ? activeSlotObj.preview.previewUrl : file.previewUrl}
                  loop={loop}
                  muted={muted}
                  playsInline
                  onClick={() => {
                    const v = videoRef.current;
                    if (!v) return;
                    if (v.paused) void v.play().catch(() => {});
                    else v.pause();
                  }}
                  onPlay={() => setVideoPlaying(true)}
                  onPause={() => setVideoPlaying(false)}
                  onEnded={() => setVideoPlaying(false)}
                  onError={() => {
                    setVideoPlaying(false);
                    setVideoError(t.forge.videoPreviewUnsupported);
                  }}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    v.volume = muted ? 0 : volume;
                    v.muted = muted;
                    setVideoError("");
                    if (Number.isFinite(v.duration) && v.duration > 0) {
                      setVideoDuration(v.duration);
                      if (!activeSlotObj) {
                        setFallbackDuration(v.duration);
                      }
                      const saved = videoPosByKeyRef.current[activeVideoKey] || 0;
                      if (saved > 0.01) {
                        const clamped = Math.min(saved, Math.max(0, v.duration - 0.05));
                        v.currentTime = clamped;
                        setVideoTime(clamped);
                      } else {
                        setVideoTime(0);
                      }
                    }
                  }}
                  onTimeUpdate={(e) => {
                    const ct = e.currentTarget.currentTime;
                    videoPosByKeyRef.current[activeVideoKey] = ct;
                    setVideoTime(ct);
                  }}
                  className="w-full h-full object-contain cursor-pointer"
                />

                {videoError && (
                  <div className="absolute inset-0 bg-black/75 flex items-center justify-center p-6 text-center pointer-events-none">
                    <p className="text-[12px] text-[var(--wm-text-muted)] max-w-sm">{videoError}</p>
                  </div>
                )}

                {/* Unified bottom playback bar for both Original and Converted/Variant video */}
                <div className="absolute inset-x-0 bottom-0 px-3 pt-7 pb-2.5 bg-gradient-to-t from-black/92 via-black/70 to-transparent flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const v = videoRef.current;
                      if (!v) return;
                      if (v.paused) void v.play().catch(() => {});
                      else v.pause();
                    }}
                    className="h-7 w-7 rounded-[5px] bg-black/75 hover:bg-[var(--wm-accent)] border border-white/15 text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                  >
                    {videoPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
                  </button>
                  <button
                    type="button"
                    disabled={videoTime <= 0.05}
                    onClick={() => seekActiveVideoMedia(0)}
                    title={t.forge.compareRewindTrack}
                    className="h-7 w-7 rounded-[5px] bg-black/70 hover:bg-white/15 disabled:opacity-35 border border-white/12 text-white/80 hover:text-[var(--wm-gold)] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                  >
                    <SkipBack className="w-3 h-3" />
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={0.1}
                    value={activeMediaDur > 0 ? Math.min(100, (videoTime / activeMediaDur) * 100) : 0}
                    onChange={(e) => {
                      if (activeMediaDur <= 0) return;
                      seekActiveVideoMedia((Number(e.target.value) / 100) * activeMediaDur);
                    }}
                    style={{
                      "--slider-pct": `${activeMediaDur > 0 ? Math.min(100, (videoTime / activeMediaDur) * 100) : 0}%`,
                    } as React.CSSProperties}
                    className="wolf-scrub flex-1"
                  />
                  <span className="font-tech text-[10.5px] text-white/90 shrink-0 tabular-nums">
                    {formatTrimTimestamp(videoTime)}{" "}
                    <span className="text-white/50">/ {formatTrimTimestamp(activeMediaDur)}</span>
                  </span>
                </div>
              </>
            )}

            <span className="font-tech absolute top-2.5 left-2.5 px-2 py-0.5 rounded-[4px] bg-black/80 border border-white/12 text-[10.5px] font-semibold text-[var(--wm-gold)]">
              {activeSlotObj
                ? `${activeSlotObj.label}${activeSlotObj.fromSaved ? ` · ${t.forge.savedOutputBadge}` : ""} · ${
                    activeSlotObj.preview.isPartial
                      ? t.forge.sampleEstimateLabel
                          .replace("{dur}", String(Math.round(activeSlotObj.preview.durationSec)))
                          .replace("{size}", activeSlotObj.preview.estFullSizeText)
                      : activeSlotObj.preview.sizeText
                  }`
                : `${t.forge.compareOriginal} · ${file.sizeText}`}
            </span>
          </div>

          {duration > 0.1 && (
            <div className="px-3.5 py-2.5 rounded-[8px] wolf-card space-y-2 shrink-0">
              <TrimRangeSlider
                duration={duration}
                startText={vidOpts.trimStart}
                endText={vidOpts.trimEnd}
                trimAction={activeTrimAction}
                playheadSec={trimPlayheadSec}
                clipLabel={t.forge.trimClipLen}
                removeLabel={t.forge.trimCutOutLabel}
                outputLabel={t.forge.trimOutputLabel}
                onChangeStart={(ts) => onChangeTrim(ts, vidOpts.trimEnd)}
                onChangeEnd={(ts) => onChangeTrim(vidOpts.trimStart, ts)}
                onSeekPlayhead={(sec) => {
                  if (activeVideoKey === "orig") {
                    seekActiveVideoMedia(sec);
                  } else {
                    // Clicking anywhere on the full source trim bar switches cleanly to Original at that exact timestamp
                    switchVideoKey("orig", sec);
                  }
                }}
                onScrubPreview={(sec) => {
                  // Always scrub the Original source video when dragging Trim handles so the exact cut frame is visible
                  if (activeVideoKey !== "orig") {
                    switchVideoKey("orig", sec);
                    return;
                  }
                  if (videoRef.current) {
                    videoRef.current.pause();
                    videoRef.current.currentTime = sec;
                  }
                  videoPosByKeyRef.current.orig = sec;
                  setVideoPlaying(false);
                  setVideoTime(sec);
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--wm-border)]/70">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => nudgePlayhead(-stepSec)}
                    className="font-tech h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <ChevronLeft className="w-3 h-3 text-[var(--wm-gold)]" />
                    {t.forge.comparePrevFrame}
                  </button>
                  <button
                    type="button"
                    onClick={() => nudgePlayhead(stepSec)}
                    className="font-tech h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    {t.forge.compareNextFrame}
                    <ChevronRight className="w-3 h-3 text-[var(--wm-gold)]" />
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const pos = trimPlayheadSec ?? videoTime;
                      setSmartTrimStart(pos);
                    }}
                    className="h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Scissors className="w-3 h-3 text-[var(--wm-gold)]" />
                    {t.forge.compareSetStart}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const pos = trimPlayheadSec ?? videoTime;
                      setSmartTrimEnd(pos);
                    }}
                    className="h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Scissors className="w-3 h-3 text-[var(--wm-gold)]" />
                    {t.forge.compareSetEnd}
                  </button>
                  {hasTrim && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangeTrim("", "");
                        if (activeVideoKey !== "orig") switchVideoKey("orig");
                      }}
                      className="h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] cursor-pointer"
                    >
                      {t.forge.compareClearTrim}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {renderSlotTargetBar()}

          {/* 4-slot comparator strip (Original + 3 Variants A/B/C) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => switchVideoKey("orig")}
              className={`p-2.5 rounded-[7px] text-left flex items-center justify-between gap-2 cursor-pointer ${
                activeVideoKey === "orig" ? "wolf-tile-active" : "wolf-tile"
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-tech text-[10px] px-1.5 rounded-[3px] bg-[var(--wm-input)] border border-[var(--wm-border-strong)] text-[var(--wm-text-muted)]">
                    1
                  </span>
                  <span className="text-[12px] font-semibold text-[var(--wm-text)]">
                    {t.forge.compareOriginal}
                  </span>
                </div>
                <p className="font-tech text-[10.5px] text-[var(--wm-text-muted)] mt-0.5 truncate">
                  {file.ext.toUpperCase()} · {file.sizeText}
                </p>
              </div>
              <Play className="w-3.5 h-3.5 text-[var(--wm-gold)] shrink-0" />
            </button>

            {slots.map((slot, idx) => {
              const keyNum = idx + 2;
              const tk = `slot-${idx}` as TrackKey;
              const isSelected = activeVideoKey === tk;
              const isRendering = renderingSlot === idx;
              const isApplied = appliedSlot === idx && Boolean(slot);

              if (!slot) {
                return (
                  <div
                    key={idx}
                    className="p-2.5 rounded-[7px] border border-dashed border-[var(--wm-border-strong)] bg-white/[0.012] flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-tech text-[10px] px-1.5 rounded-[3px] bg-[var(--wm-input)] border border-[var(--wm-border)] text-[var(--wm-text-dim)]">
                        {keyNum}
                      </span>
                      <span className="text-[12px] font-medium text-[var(--wm-text-muted)] truncate">
                        {t.forge.compareVariant} {SLOT_LETTERS[idx]}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={renderingSlot !== null}
                      onClick={() => void handleRenderSlot(idx)}
                      className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary disabled:opacity-45 text-[11px] font-medium text-[var(--wm-gold)] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      {isRendering ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3" />
                      )}
                      {isRendering ? t.forge.compareRendering : t.forge.compareRender}
                    </button>
                  </div>
                );
              }

              return (
                <div
                  key={idx}
                  onClick={() => switchVideoKey(tk)}
                  className={`p-2.5 rounded-[7px] flex items-center justify-between gap-2 cursor-pointer ${
                    isSelected ? "wolf-tile-active" : "wolf-tile"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-tech text-[10px] px-1.5 rounded-[3px] bg-[var(--wm-input)] border border-[var(--wm-border-strong)] text-[var(--wm-text-muted)]">
                        {keyNum}
                      </span>
                      <span className="text-[12px] font-semibold text-[var(--wm-text)] truncate">
                        {slot.label}
                      </span>
                      {slot.fromSaved && (
                        <span className="font-tech text-[9px] px-1.5 rounded-[3px] bg-emerald-500/20 border border-emerald-400/45 text-emerald-300 font-semibold shrink-0">
                          {t.forge.savedOutputBadge}
                        </span>
                      )}
                      <span className="font-tech text-[10px] text-[var(--wm-gold)] shrink-0">
                        {slot.preview.isPartial
                          ? t.forge.sampleEstimateLabel
                              .replace("{dur}", String(Math.round(slot.preview.durationSec)))
                              .replace("{size}", slot.preview.estFullSizeText)
                          : slot.preview.sizeText}
                      </span>
                    </div>
                    <p className="text-[10.5px] text-[var(--wm-text-muted)] truncate mt-0.5" title={slot.summary}>
                      {slot.summary}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => handleApplySlot(slot)}
                      title={t.forge.compareApply}
                      className={`h-7 px-2 rounded-[4px] text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                        isApplied
                          ? "bg-emerald-500/20 border border-emerald-400/45 text-emerald-300"
                          : "wolf-btn-secondary text-[var(--wm-text)]"
                      }`}
                    >
                      <Check className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={renderingSlot !== null}
                      onClick={() => void handleRenderSlot(idx)}
                      title={t.forge.compareRefresh}
                      className="w-7 h-7 rounded-[4px] wolf-btn-secondary flex items-center justify-center text-[var(--wm-gold)] disabled:opacity-40 cursor-pointer"
                    >
                      {isRendering ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCw className="w-3 h-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleClearSlot(idx)}
                      className="w-7 h-7 rounded-[4px] wolf-btn-secondary flex items-center justify-center text-[var(--wm-text-dim)] hover:text-rose-300 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <p className="text-[11px] text-[var(--wm-text-dim)] text-center">
            {t.forge.compareVideoHint}
          </p>
        </div>
      )}
    </div>
  );
}
