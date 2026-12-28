import type {
  ABPreviewResult,
  AppConfig,
  BrowserOption,
  EnhanceInstallState,
  EnhanceModel,
  EnhancePreviewResult,
  ExtInspectEvent,
  GrabAdvancedOptions,
  GrabInspectResult,
  HardwareProfile,
  HealthInfo,
  ImageForgeOptions,
  MediaFileItem,
  MediaPreviewResult,
  MediaProbeInfo,
  PlaylistExpandResult,
  QueueJob,
  QueueState,
  StashImportResult,
  ToolsStatus,
  UserPreset,
  VideoForgeOptions,
} from "../types/api";

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  health: () => apiFetch<HealthInfo>("/api/health"),
  getConfig: () => apiFetch<AppConfig>("/api/config"),
  updateConfig: (patch: Partial<AppConfig>) =>
    apiFetch<AppConfig>("/api/config", { method: "POST", body: JSON.stringify(patch) }),
  regenerateExtensionToken: () =>
    apiFetch<AppConfig>("/api/config/regenerate-token", { method: "POST" }),
  drainExtInbox: () => apiFetch<{ events: ExtInspectEvent[] }>("/api/desktop/ext-inbox"),
  importStash: (path: string) =>
    apiFetch<StashImportResult>("/api/stash/import", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),

  getPresets: () => apiFetch<{ presets: UserPreset[] }>("/api/presets"),
  savePreset: (
    name: string,
    category: "image" | "video" | "audio" | "grab",
    options: Record<string, unknown>,
  ) =>
    apiFetch<{ preset: UserPreset }>("/api/presets", {
      method: "POST",
      body: JSON.stringify({ name, category, options }),
    }),
  deletePreset: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/presets/${encodeURIComponent(id)}`, { method: "DELETE" }),

  getHardware: (refresh = false) =>
    apiFetch<HardwareProfile>(`/api/hardware?refresh=${refresh ? "1" : "0"}`),

  getBrowsers: () => apiFetch<{ browsers: BrowserOption[] }>("/api/browsers"),

  getToolsStatus: (quick = false) =>
    apiFetch<ToolsStatus>(`/api/tools/status?quick=${quick ? "1" : "0"}`),
  installTools: (targets?: string[]) =>
    apiFetch<{ started: boolean; reason?: string }>("/api/tools/install", {
      method: "POST",
      body: JSON.stringify({ targets }),
    }),

  getEnhanceModels: () =>
    apiFetch<{ models: EnhanceModel[]; install?: EnhanceInstallState }>("/api/enhance/models"),
  installEnhanceModel: (id: string) =>
    apiFetch<{ started: boolean; reason?: string }>("/api/enhance/install", {
      method: "POST",
      body: JSON.stringify({ id }),
    }),
  removeEnhanceModel: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/enhance/models/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  enhancePreview: (payload: { path: string; modelId: string; options: Record<string, unknown> }) =>
    apiFetch<EnhancePreviewResult>("/api/enhance/preview", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  enhanceCompare: (payload: { beforePath: string; outputPaths: string[]; modelId: string }) =>
    apiFetch<EnhancePreviewResult>("/api/enhance/compare", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  enhanceRun: (payload: {
    files: string[];
    modelId: string;
    options: Record<string, unknown>;
    outputDir?: string;
  }) =>
    apiFetch<{ job: QueueJob }>("/api/enhance/run", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  scanPaths: (paths: string[]) =>
    apiFetch<{ items: MediaFileItem[]; skipped?: string[] }>("/api/files/scan", {
      method: "POST",
      body: JSON.stringify({ paths }),
    }),
  openInExplorer: (path: string) =>
    apiFetch<{ ok: boolean }>("/api/files/open", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  probeMedia: (path: string) =>
    apiFetch<MediaProbeInfo>("/api/media/probe", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),

  grabInspect: (url: string, cookiesBrowser: string, cookiesFile = "") =>
    apiFetch<GrabInspectResult>("/api/grab/inspect", {
      method: "POST",
      body: JSON.stringify({ url, cookiesBrowser, cookiesFile }),
    }),
  grabExpand: (url: string, cookiesBrowser: string, cookiesFile = "", maxItems = 200) =>
    apiFetch<PlaylistExpandResult>("/api/grab/expand", {
      method: "POST",
      body: JSON.stringify({ url, cookiesBrowser, cookiesFile, maxItems }),
    }),
  grabStart: (payload: {
    url: string;
    title: string;
    preset: string;
    formatSelector: string;
    trimStart: string;
    trimEnd: string;
    cookiesBrowser: string;
    cookiesFile: string;
    sponsorblock: boolean;
    subtitles: boolean;
    stripMetadata?: boolean;
    outputDir: string;
    advanced?: GrabAdvancedOptions;
  }) =>
    apiFetch<{ job: QueueJob }>("/api/grab/start", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  forgeImagePreview: (path: string, options: ImageForgeOptions) =>
    apiFetch<ABPreviewResult>("/api/forge/image/preview", {
      method: "POST",
      body: JSON.stringify({ path, options }),
    }),
  forgeImageRun: (files: string[], options: ImageForgeOptions, outputDir?: string) =>
    apiFetch<{ job: QueueJob }>("/api/forge/image/run", {
      method: "POST",
      body: JSON.stringify({ files, options, outputDir }),
    }),
  forgeMediaPreview: (path: string, options: VideoForgeOptions, fullClip = false) =>
    apiFetch<MediaPreviewResult>("/api/forge/media/preview", {
      method: "POST",
      body: JSON.stringify({ path, options, fullClip }),
    }),
  forgeMediaRun: (files: string[], options: VideoForgeOptions, outputDir?: string) =>
    apiFetch<{ job: QueueJob }>("/api/forge/media/run", {
      method: "POST",
      body: JSON.stringify({ files, options, outputDir }),
    }),
  forgeCompareImage: (payload: {
    beforePath: string;
    outputPaths: string[];
    outputMap?: Record<string, string>;
  }) =>
    apiFetch<ABPreviewResult>("/api/forge/compare", {
      method: "POST",
      body: JSON.stringify({ kind: "image", ...payload }),
    }),
  forgeCompareMedia: (payload: {
    beforePath: string;
    outputPaths: string[];
    outputMap?: Record<string, string>;
  }) =>
    apiFetch<MediaPreviewResult>("/api/forge/compare", {
      method: "POST",
      body: JSON.stringify({ kind: "media", ...payload }),
    }),

  getQueue: () => apiFetch<QueueState>("/api/queue"),
  pauseQueue: () => apiFetch<QueueState>("/api/queue/pause", { method: "POST" }),
  resumeQueue: () => apiFetch<QueueState>("/api/queue/resume", { method: "POST" }),
  cancelJob: (id: string) =>
    apiFetch<{ cancelled: boolean }>("/api/queue/cancel", {
      method: "POST",
      body: JSON.stringify({ id }),
    }),
  removeJob: (id: string) =>
    apiFetch<{ removed: boolean }>("/api/queue/remove", {
      method: "POST",
      body: JSON.stringify({ id }),
    }),
  clearQueue: () => apiFetch<{ removed: number }>("/api/queue/clear", { method: "POST" }),
};

export async function pickNativeFiles(kind: "all" | "image" | "video" = "all"): Promise<string[]> {
  if (window.pywebview?.api?.pick_files) {
    return window.pywebview.api.pick_files(kind);
  }
  return [];
}

export async function pickNativeFolder(): Promise<string[]> {
  if (window.pywebview?.api?.pick_folder) {
    return window.pywebview.api.pick_folder();
  }
  return [];
}

export async function pickNativeOutputDir(): Promise<string> {
  if (window.pywebview?.api?.pick_output_dir) {
    return window.pywebview.api.pick_output_dir();
  }
  return "";
}

export async function pickNativeCookiesFile(): Promise<string> {
  if (window.pywebview?.api?.pick_cookies_file) {
    return window.pywebview.api.pick_cookies_file();
  }
  return "";
}

export async function pickNativeStashFile(): Promise<string> {
  if (window.pywebview?.api?.pick_stash_file) {
    return window.pywebview.api.pick_stash_file();
  }
  return "";
}
