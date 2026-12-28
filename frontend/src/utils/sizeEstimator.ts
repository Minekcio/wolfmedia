import { parseTimestampSeconds } from "./filenamePreview";
import type { GrabAdvancedOptions, GrabInspectResult } from "../types/api";

export const DEFAULT_GRAB_ADVANCED: GrabAdvancedOptions = {
  enabled: false,
  mediaKind: "video",
  container: "mp4",
  videoCodec: "auto",
  audioFormat: "mp3",
  audioBitrate: "0",
  maxHeight: 0,
  maxFps: 0,
};

export function formatApproxBytes(bytes: number, prefix = "~"): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${prefix}${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${prefix}${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${prefix}${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${prefix}${gb.toFixed(2)} GB`;
}

export function formatShortDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.max(1, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function computeEffectiveDuration(
  totalDuration: number,
  trimEnabled: boolean,
  trimStart: string,
  trimEnd: string,
): { effSec: number; ratio: number; isTrimmed: boolean } {
  const safeTotal = Number.isFinite(totalDuration) && totalDuration > 0 ? totalDuration : 0;
  if (!trimEnabled) {
    return { effSec: safeTotal, ratio: 1, isTrimmed: false };
  }

  const sRaw = trimStart.trim();
  const eRaw = trimEnd.trim();
  if (!sRaw && !eRaw) {
    return { effSec: safeTotal, ratio: 1, isTrimmed: false };
  }

  const startSec = sRaw ? (parseTimestampSeconds(sRaw) ?? 0) : 0;
  const endSec = eRaw ? parseTimestampSeconds(eRaw) : safeTotal > 0 ? safeTotal : null;

  if (endSec === null || endSec <= startSec) {
    return { effSec: safeTotal, ratio: 1, isTrimmed: false };
  }

  const clampedEnd = safeTotal > 0 ? Math.min(endSec, safeTotal) : endSec;
  const effSec = Math.max(1, clampedEnd - startSec);
  const ratio = safeTotal > 0 ? Math.min(1, Math.max(0.01, effSec / safeTotal)) : 1;
  const isTrimmed = safeTotal > 0 ? effSec < safeTotal - 0.5 : true;
  return { effSec, ratio, isTrimmed };
}

function estimateAudioBytes(
  audioFormat: string,
  audioBitrate: string,
  effSec: number,
  embedCover = true,
): number {
  if (effSec <= 0) return 0;
  const fmt = audioFormat.toLowerCase();
  if (fmt === "wav") return effSec * 176_400 + 8_192; // 44.1 kHz 16-bit stereo PCM
  if (fmt === "flac") return effSec * 112_500 + 16_384; // ~900 kbps typical lossless

  // Cover art + metadata headers embedded by yt-dlp on MP3 / M4A / OPUS add ~220 KB
  const coverOverhead = embedCover && (fmt === "mp3" || fmt === "m4a" || fmt === "opus") ? 225_000 : 12_000;

  const numericKbps = parseInt(audioBitrate.replace(/[^0-9]/g, ""), 10);
  if (Number.isFinite(numericKbps) && numericKbps > 0) {
    return (numericKbps * 1000 / 8) * effSec + coverOverhead;
  }

  // "0" (Auto / Highest) defaults per codec
  if (fmt === "opus") return effSec * 21_000 + coverOverhead; // ~168 kbps
  if (fmt === "m4a" || fmt === "aac" || fmt === "vorbis") return effSec * 25_000 + coverOverhead; // ~200 kbps
  return effSec * 34_500 + coverOverhead; // mp3 VBR 0 (~276 kbps) + cover art
}

function pickVideoBaseBytes(
  info: GrabInspectResult | null,
  formatSelector: string,
  maxHeight = 0,
): number {
  if (!info) return 0;
  const qualities = info.qualities || [];

  if (maxHeight > 0 && qualities.length > 0) {
    const matched = qualities.find((q) => q.id !== "best" && q.height > 0 && q.height <= maxHeight);
    if (matched && matched.estBytes > 0) return matched.estBytes;
    const lowest = qualities[qualities.length - 1];
    if (lowest && lowest.estBytes > 0) return lowest.estBytes;
  }

  if (formatSelector && formatSelector !== "best") {
    const exact = qualities.find((q) => q.id === formatSelector);
    if (exact && exact.estBytes > 0) return exact.estBytes;
  }

  const bestOpt = qualities.find((q) => q.id === "best") || qualities[0];
  if (bestOpt && bestOpt.estBytes > 0) return bestOpt.estBytes;
  return info.estBytes || 0;
}

export interface DownloadEstimate {
  bytes: number;
  label: string;
  isTrimmed: boolean;
  effDurationText: string;
  isCapped: boolean;
}

function estimateAnimatedBytes(
  fmt: "gif" | "webp",
  effSec: number,
  maxHeight = 0,
  maxFps = 0,
): number {
  if (effSec <= 0) return 0;
  const fps = maxFps > 0 ? Math.max(5, Math.min(30, maxFps)) : 15;
  const fpsFactor = Math.pow(fps / 15, 0.85);
  if (fmt === "gif") {
    // Baseline: 540px wide (~304p 16:9) @ 15 fps palettegen+bayer ~= 480 KB/s
    const baseH = 304;
    const targetH = maxHeight > 0 ? Math.max(120, Math.min(1080, maxHeight)) : baseH;
    const resFactor = Math.pow(targetH / baseH, 1.45);
    return effSec * 480_000 * resFactor * fpsFactor + 12_000;
  }
  // Animated WebP baseline: 720px wide (~405p 16:9) @ 15 fps q=75 ~= 210 KB/s
  const baseH = 405;
  const targetH = maxHeight > 0 ? Math.max(120, Math.min(1080, maxHeight)) : baseH;
  const resFactor = Math.pow(targetH / baseH, 1.35);
  return effSec * 210_000 * resFactor * fpsFactor + 8_000;
}

function estimateImageConvertBytes(
  srcBytes: number,
  srcExt: string,
  targetFmt: "" | "gif" | "webp",
): number {
  if (!srcBytes || srcBytes <= 0) return 0;
  const src = (srcExt || "").toLowerCase();
  if (!targetFmt || targetFmt === src) return srcBytes;
  if (targetFmt === "gif") {
    if (src === "webp") return srcBytes * 2.3;
    return srcBytes * 1.15;
  }
  if (targetFmt === "webp") {
    if (src === "gif") return srcBytes * 0.42;
    return srcBytes * 0.65;
  }
  return srcBytes;
}

export function estimateDownloadSize(params: {
  info: GrabInspectResult | null;
  preset: string;
  formatSelector: string;
  trimEnabled: boolean;
  trimStart: string;
  trimEnd: string;
  stripMetadata?: boolean;
  advanced?: GrabAdvancedOptions;
}): DownloadEstimate {
  const {
    info,
    preset,
    formatSelector,
    trimEnabled,
    trimStart,
    trimEnd,
    stripMetadata = false,
    advanced,
  } = params;
  if (!info) {
    return { bytes: 0, label: "", isTrimmed: false, effDurationText: "", isCapped: false };
  }

  if (info.mediaType === "image") {
    let targetFmt: "" | "gif" | "webp" = "";
    if (advanced?.enabled) {
      if (advanced.mediaKind === "video" && (advanced.container === "gif" || advanced.container === "webp")) {
        targetFmt = advanced.container;
      }
    } else if (preset === "gif" || preset === "webp") {
      targetFmt = preset;
    }
    const bytes = estimateImageConvertBytes(info.estBytes || 0, info.sourceExt || "", targetFmt);
    return {
      bytes,
      label: formatApproxBytes(bytes),
      isTrimmed: false,
      effDurationText: "",
      isCapped: false,
    };
  }

  const { effSec, ratio, isTrimmed } = computeEffectiveDuration(
    info.duration || 0,
    trimEnabled,
    trimStart,
    trimEnd,
  );
  const effDurationText = isTrimmed ? formatShortDuration(effSec) : "";

  if (advanced?.enabled) {
    if (advanced.mediaKind === "audio") {
      const bytes = estimateAudioBytes(
        advanced.audioFormat,
        advanced.audioBitrate,
        effSec,
        !stripMetadata,
      );
      return {
        bytes,
        label: formatApproxBytes(bytes),
        isTrimmed,
        effDurationText,
        isCapped: false,
      };
    }

    if (advanced.container === "gif" || advanced.container === "webp") {
      const bytes = estimateAnimatedBytes(
        advanced.container,
        effSec,
        advanced.maxHeight,
        advanced.maxFps,
      );
      return {
        bytes,
        label: formatApproxBytes(bytes),
        isTrimmed,
        effDurationText,
        isCapped: false,
      };
    }

    let base = pickVideoBaseBytes(info, formatSelector, advanced.maxHeight);
    const codecs = info.availableCodecs;
    const hasCodec = (c: string) => (Array.isArray(codecs) && codecs.length > 0 ? codecs.includes(c) : true);
    if (base > 0) {
      if (advanced.videoCodec === "av1" && hasCodec("av1")) base *= 0.72;
      else if (advanced.videoCodec === "h265" && hasCodec("h265")) base *= 0.76;
      else if (advanced.videoCodec === "vp9" && hasCodec("vp9")) base *= 0.85;
      if (advanced.maxFps === 30) base *= 0.82;
      else if (advanced.maxFps === 24) base *= 0.76;
    }
    const scaled = base * ratio;
    return {
      bytes: scaled,
      label: formatApproxBytes(scaled),
      isTrimmed,
      effDurationText,
      isCapped: false,
    };
  }

  if (preset === "gif" || preset === "webp") {
    const bytes = estimateAnimatedBytes(preset, effSec, 0, 15);
    return { bytes, label: formatApproxBytes(bytes), isTrimmed, effDurationText, isCapped: false };
  }
  if (preset === "audio_mp3") {
    const bytes = estimateAudioBytes("mp3", "0", effSec, !stripMetadata);
    return { bytes, label: formatApproxBytes(bytes), isTrimmed, effDurationText, isCapped: false };
  }
  if (preset === "audio_flac") {
    const bytes = estimateAudioBytes("flac", "0", effSec, false);
    return { bytes, label: formatApproxBytes(bytes), isTrimmed, effDurationText, isCapped: false };
  }
  if (preset === "audio_wav") {
    const bytes = estimateAudioBytes("wav", "0", effSec, false);
    return { bytes, label: formatApproxBytes(bytes), isTrimmed, effDurationText, isCapped: false };
  }

  if (
    preset === "discord_10" ||
    preset === "discord_20" ||
    preset === "discord_25" ||
    preset === "discord_50"
  ) {
    const capMap: Record<string, { mb: number; label: string; res: number }> = {
      discord_10: { mb: 9.5, label: "≤ 9.5 MB", res: 720 },
      discord_20: { mb: 19, label: "≤ 19 MB", res: 1080 },
      discord_25: { mb: 24, label: "≤ 24 MB", res: 1080 },
      discord_50: { mb: 48, label: "≤ 48 MB", res: 1080 },
    };
    const spec = capMap[preset];
    const capBytes = spec.mb * 1024 * 1024;
    const base = pickVideoBaseBytes(info, "best", spec.res);
    const scaled = base > 0 ? base * ratio : 0;
    if (scaled > 0 && scaled < capBytes) {
      return {
        bytes: scaled,
        label: formatApproxBytes(scaled),
        isTrimmed,
        effDurationText,
        isCapped: false,
      };
    }
    return {
      bytes: capBytes,
      label: spec.label,
      isTrimmed,
      effDurationText,
      isCapped: true,
    };
  }

  const base = pickVideoBaseBytes(info, formatSelector, 0);
  const scaled = base * ratio;
  return {
    bytes: scaled,
    label: formatApproxBytes(scaled),
    isTrimmed,
    effDurationText,
    isCapped: false,
  };
}

export function scaleQualityBytes(
  estBytes: number,
  totalDuration: number,
  trimEnabled: boolean,
  trimStart: string,
  trimEnd: string,
): number {
  if (!estBytes || estBytes <= 0) return 0;
  const { ratio } = computeEffectiveDuration(totalDuration, trimEnabled, trimStart, trimEnd);
  return estBytes * ratio;
}
