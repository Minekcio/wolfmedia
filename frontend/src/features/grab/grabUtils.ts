import type { GrabInspectResult } from "../../types/api";

export interface BatchPreviewEntry {
  status: "loading" | "ready" | "error";
  info?: GrabInspectResult;
  error?: string;
}

export const MAX_BATCH_PREVIEW = 10;

export function isInspectableUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.includes(".");
  } catch {
    return false;
  }
}

export function getUrlHostLabel(value: string): string {
  try {
    return new URL(value.trim()).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

export function isPurePlaylistUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (
      (host.endsWith("youtube.com") || host === "youtu.be") &&
      path.replace(/\/$/, "") === "/playlist" &&
      parsed.searchParams.has("list")
    ) {
      return true;
    }
    if (host.endsWith("soundcloud.com") && path.includes("/sets/")) return true;
    if (host.endsWith("bandcamp.com") && path.includes("/album/")) return true;
    return false;
  } catch {
    return false;
  }
}

export function hasPlaylistHint(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return isPurePlaylistUrl(value) || parsed.searchParams.has("list");
  } catch {
    return false;
  }
}
