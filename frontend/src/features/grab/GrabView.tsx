import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Download, Loader2, PlaySquare, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  api,
  pickNativeCookiesFile,
  pickNativeOutputDir,
  pickNativeStashFile,
} from "../../api/client";
import { MediaPreviewPlayer } from "../../components/MediaPreviewPlayer";
import { PlaylistModal } from "../../components/PlaylistModal";
import { ThemedSelect } from "../../components/ThemedSelect";
import { isTrimRangeInvalid } from "../../utils/filenamePreview";
import {
  DEFAULT_GRAB_ADVANCED,
  estimateDownloadSize,
  formatApproxBytes,
  scaleQualityBytes,
} from "../../utils/sizeEstimator";
import { BatchPreviewStage } from "./BatchPreviewStage";
import { GrabInspector } from "./GrabInspector";
import { GrabUrlBar } from "./GrabUrlBar";
import {
  hasPlaylistHint,
  isInspectableUrl,
  MAX_BATCH_PREVIEW,
  type BatchPreviewEntry,
} from "./grabUtils";
import type {
  BrowserOption,
  ExtInspectEvent,
  GrabAdvancedOptions,
  GrabInspectResult,
  PlaylistEntry,
  StashImportResult,
  ToolsStatus,
  UserPreset,
} from "../../types/api";

interface GrabViewProps {
  tools: ToolsStatus | null;
  browsers: BrowserOption[];
  defaultOutputDir: string;
  defaultStripMetadata: boolean;
  initialCookiesBrowser: string;
  initialCookiesFile: string;
  savedUiState?: Record<string, unknown>;
  deferInit?: boolean;
  extInspectSignal?: { seq: number; event: ExtInspectEvent } | null;
  extAutoBatch?: boolean;
  playerUnmuted: boolean;
  playerVolume: number;
  onPlayerAudioChange: (unmuted: boolean, volume: number) => void;
  onSaveUiState: (patch: Record<string, unknown>) => void;
  onOpenTools: () => void;
  onJobCreated: () => void;
}

export function GrabView({
  tools,
  browsers,
  defaultOutputDir,
  defaultStripMetadata,
  initialCookiesBrowser,
  initialCookiesFile,
  savedUiState,
  deferInit = false,
  extInspectSignal = null,
  extAutoBatch = true,
  playerUnmuted,
  playerVolume,
  onPlayerAudioChange,
  onSaveUiState,
  onOpenTools,
  onJobCreated,
}: GrabViewProps) {
  const { t } = useI18n();
  const [batchMode, setBatchMode] = useState(false);
  const [url, setUrl] = useState("");
  const [batchUrls, setBatchUrls] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [expandingPlaylist, setExpandingPlaylist] = useState(false);
  const [playlistBanner, setPlaylistBanner] = useState("");
  const [stashBanner, setStashBanner] = useState("");
  const [stashReview, setStashReview] = useState<StashImportResult | null>(null);
  const [extInspectNonce, setExtInspectNonce] = useState(0);
  const [playlistModal, setPlaylistModal] = useState<{
    open: boolean;
    title: string;
    entries: PlaylistEntry[];
    totalCount: number;
    sourceUrl: string;
    openedFromBatch: boolean;
  }>({ open: false, title: "", entries: [], totalCount: 0, sourceUrl: "", openedFromBatch: false });
  const [info, setInfo] = useState<GrabInspectResult | null>(null);
  const [error, setError] = useState("");

  const [batchIndex, setBatchIndex] = useState(0);
  const [batchCache, setBatchCache] = useState<Record<string, BatchPreviewEntry>>({});
  const [batchFormats, setBatchFormats] = useState<Record<string, string>>({});

  const [preset, setPreset] = useState<string>("best");
  const [activeCustomPresetId, setActiveCustomPresetId] = useState<string>("");
  const [advanced, setAdvanced] = useState<GrabAdvancedOptions>(DEFAULT_GRAB_ADVANCED);
  const [customPresets, setCustomPresets] = useState<UserPreset[]>([]);
  const [formatSelector, setFormatSelector] = useState<string>("best");
  const [trimEnabled, setTrimEnabled] = useState(false);
  const [trimStart, setTrimStart] = useState("");
  const [trimEnd, setTrimEnd] = useState("");
  const [cookiesBrowser, setCookiesBrowser] = useState(initialCookiesBrowser || "none");
  const [cookiesFile, setCookiesFile] = useState(initialCookiesFile || "");
  const [sponsorblock, setSponsorblock] = useState(false);
  const [subtitles, setSubtitles] = useState(false);
  const [stripMetadata, setStripMetadata] = useState(false);
  const [outputDir, setOutputDir] = useState(defaultOutputDir);
  const [submitting, setSubmitting] = useState(false);
  const [submittingOne, setSubmittingOne] = useState(false);

  const inspectReqIdRef = useRef(0);
  const lastInspectedKeyRef = useRef("");
  const batchCacheRef = useRef<Record<string, BatchPreviewEntry>>({});
  const batchPrefetchingRef = useRef(false);
  const batchEpochRef = useRef(0);
  const hydratedRef = useRef(false);
  const userTouchedRef = useRef(false);

  batchCacheRef.current = batchCache;

  const refreshGrabPresets = useCallback(async () => {
    try {
      const res = await api.getPresets();
      setCustomPresets(res.presets.filter((p) => p.category === "grab"));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (deferInit) return;
    void refreshGrabPresets();
  }, [deferInit, refreshGrabPresets]);

  useEffect(() => {
    if (hydratedRef.current || userTouchedRef.current) return;
    if (!savedUiState) {
      setStripMetadata(defaultStripMetadata);
      return;
    }
    hydratedRef.current = true;
    if (typeof savedUiState.preset === "string" && savedUiState.preset) {
      setPreset(savedUiState.preset === "discord_25" ? "discord_20" : savedUiState.preset);
    }
    if (typeof savedUiState.sponsorblock === "boolean") {
      setSponsorblock(savedUiState.sponsorblock);
    }
    if (typeof savedUiState.subtitles === "boolean") {
      setSubtitles(savedUiState.subtitles);
    }
    if (typeof savedUiState.stripMetadata === "boolean") {
      setStripMetadata(savedUiState.stripMetadata);
    } else {
      setStripMetadata(defaultStripMetadata);
    }
    if (typeof savedUiState.activeCustomPresetId === "string") {
      setActiveCustomPresetId(savedUiState.activeCustomPresetId);
    }
    if (typeof savedUiState.outputDir === "string" && savedUiState.outputDir) {
      setOutputDir(savedUiState.outputDir);
    }
    if (savedUiState.advanced && typeof savedUiState.advanced === "object") {
      setAdvanced({
        ...DEFAULT_GRAB_ADVANCED,
        ...(savedUiState.advanced as Partial<GrabAdvancedOptions>),
      });
    }
  }, [savedUiState, defaultStripMetadata]);

  const persistGrabState = useCallback(
    (next: {
      preset?: string;
      activeCustomPresetId?: string;
      sponsorblock?: boolean;
      subtitles?: boolean;
      stripMetadata?: boolean;
      outputDir?: string;
      advanced?: GrabAdvancedOptions;
    }) => {
      userTouchedRef.current = true;
      onSaveUiState({
        preset: next.preset ?? preset,
        activeCustomPresetId: next.activeCustomPresetId ?? activeCustomPresetId,
        sponsorblock: next.sponsorblock ?? sponsorblock,
        subtitles: next.subtitles ?? subtitles,
        stripMetadata: next.stripMetadata ?? stripMetadata,
        outputDir: next.outputDir ?? outputDir,
        advanced: next.advanced ?? advanced,
      });
    },
    [activeCustomPresetId, advanced, onSaveUiState, outputDir, preset, sponsorblock, stripMetadata, subtitles],
  );

  useEffect(() => {
    if (defaultOutputDir && !outputDir) setOutputDir(defaultOutputDir);
  }, [defaultOutputDir, outputDir]);

  useEffect(() => {
    if (initialCookiesBrowser) setCookiesBrowser(initialCookiesBrowser);
  }, [initialCookiesBrowser]);

  useEffect(() => {
    if (initialCookiesFile) setCookiesFile(initialCookiesFile);
  }, [initialCookiesFile]);

  // Apply URLs sent from the Browser Extension (Inspect mode)
  const lastExtSeqRef = useRef(0);
  useEffect(() => {
    if (!extInspectSignal || extInspectSignal.seq === lastExtSeqRef.current) return;
    lastExtSeqRef.current = extInspectSignal.seq;
    const incoming = extInspectSignal.event.urls
      .map((u) => u.trim())
      .filter((u) => isInspectableUrl(u));
    if (incoming.length === 0) return;
    setError("");
    setPlaylistBanner("");
    setStashBanner("");

    if (extAutoBatch) {
      const existing: string[] = [];
      if (batchMode) {
        for (const raw of batchUrls.split(/\r?\n/)) {
          const clean = raw.trim();
          if (isInspectableUrl(clean)) existing.push(clean);
        }
      } else {
        const curSingle = url.trim();
        if (isInspectableUrl(curSingle)) existing.push(curSingle);
      }

      if (existing.length > 0) {
        // Re-sending the exact same single URL refreshes it cleanly in Single mode
        if (!batchMode && existing.length === 1 && incoming.length === 1 && incoming[0] === existing[0]) {
          setInfo(null);
          lastInspectedKeyRef.current = "";
          setExtInspectNonce((n) => n + 1);
          return;
        }
        const merged: string[] = [];
        const seen = new Set<string>();
        for (const u of [...existing, ...incoming]) {
          if (!seen.has(u)) {
            seen.add(u);
            merged.push(u);
          }
        }
        if (merged.length > 1) {
          const focusTarget = incoming[0];
          const focusIdx = merged.indexOf(focusTarget);
          setBatchMode(true);
          setBatchUrls(merged.join("\n"));
          setBatchIndex(focusIdx >= 0 ? Math.min(focusIdx, MAX_BATCH_PREVIEW - 1) : 0);
          return;
        }
      }
    }

    if (incoming.length === 1) {
      setBatchMode(false);
      setUrl(incoming[0]);
      setInfo(null);
      lastInspectedKeyRef.current = "";
      setExtInspectNonce((n) => n + 1);
    } else {
      setBatchMode(true);
      setBatchUrls(incoming.join("\n"));
      setBatchIndex(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extInspectSignal]);

  const parsedBatchLinks = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of batchUrls.split(/\r?\n/)) {
      const clean = raw.trim();
      if (!isInspectableUrl(clean) || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  }, [batchUrls]);

  const batchPreviewLinks = useMemo(
    () => parsedBatchLinks.slice(0, MAX_BATCH_PREVIEW),
    [parsedBatchLinks],
  );

  useEffect(() => {
    if (batchPreviewLinks.length === 0) {
      setBatchIndex(0);
    } else if (batchIndex >= batchPreviewLinks.length) {
      setBatchIndex(batchPreviewLinks.length - 1);
    }
  }, [batchPreviewLinks.length, batchIndex]);

  const makeCacheKey = useCallback(
    (link: string, browser = cookiesBrowser, cfile = cookiesFile) => `${link}|${browser}|${cfile}`,
    [cookiesBrowser, cookiesFile],
  );

  const inspectSingleBatchItem = useCallback(
    async (link: string, force = false) => {
      if (cookiesBrowser === "file" && !cookiesFile.trim()) return;
      const key = makeCacheKey(link);
      const existing = batchCacheRef.current[key];
      if (!force && existing && (existing.status === "ready" || existing.status === "loading")) {
        return;
      }
      setBatchCache((prev) => ({ ...prev, [key]: { status: "loading" } }));
      try {
        const res = await api.grabInspect(link, cookiesBrowser, cookiesFile);
        setBatchCache((prev) => ({ ...prev, [key]: { status: "ready", info: res } }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBatchCache((prev) => ({ ...prev, [key]: { status: "error", error: msg } }));
      }
    },
    [cookiesBrowser, cookiesFile, makeCacheKey],
  );

  const openPlaylistPicker = useCallback(
    async (
      sourceUrl: string,
      openedFromBatch = false,
      preloaded?: { title: string; entries: PlaylistEntry[]; totalCount?: number },
      maxItems = 200,
    ) => {
      const clean = sourceUrl.trim();
      if (preloaded && preloaded.entries.length > 0) {
        setPlaylistModal({
          open: true,
          title: preloaded.title,
          entries: preloaded.entries,
          totalCount: preloaded.totalCount ?? preloaded.entries.length,
          sourceUrl: clean,
          openedFromBatch,
        });
        return;
      }
      if (!isInspectableUrl(clean)) return;
      setExpandingPlaylist(true);
      setError("");
      try {
        const expanded = await api.grabExpand(clean, cookiesBrowser, cookiesFile, maxItems);
        if (!expanded.entries || expanded.entries.length === 0) {
          setError("No downloadable entries found in playlist.");
          return;
        }
        setPlaylistModal({
          open: true,
          title: expanded.playlistTitle,
          entries: expanded.entries,
          totalCount: expanded.totalCount,
          sourceUrl: clean,
          openedFromBatch,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setExpandingPlaylist(false);
      }
    },
    [cookiesBrowser, cookiesFile],
  );

  const handlePlaylistConfirm = (selectedUrls: string[], plTitle: string) => {
    if (selectedUrls.length === 0) return;
    if (!playlistModal.openedFromBatch && selectedUrls.length === 1) {
      setBatchMode(false);
      setUrl(selectedUrls[0]);
      setInfo(null);
      setPlaylistBanner("");
      return;
    }

    if (playlistModal.openedFromBatch) {
      setBatchUrls((prev) => {
        const lines = prev.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const next: string[] = [];
        const seen = new Set<string>();
        for (const line of lines) {
          const items = line === playlistModal.sourceUrl ? selectedUrls : [line];
          for (const u of items) {
            if (!seen.has(u)) {
              seen.add(u);
              next.push(u);
            }
          }
        }
        return (next.length > 0 ? next : selectedUrls).join("\n");
      });
    } else {
      setBatchUrls(selectedUrls.join("\n"));
    }
    setBatchMode(true);
    setBatchIndex(0);
    setPlaylistBanner(`${plTitle} (${selectedUrls.length})`);
  };

  const runInspect = useCallback(
    async (targetUrl: string, browser: string, cfile: string) => {
      const clean = targetUrl.trim();
      if (!isInspectableUrl(clean)) return;
      const reqId = ++inspectReqIdRef.current;
      const key = `${clean}|${browser}|${cfile}`;
      setError("");
      setPlaylistBanner("");
      setInspecting(true);
      try {
        const result = await api.grabInspect(clean, browser, cfile);
        if (inspectReqIdRef.current !== reqId) return;
        lastInspectedKeyRef.current = key;
        setInfo(result);
        setFormatSelector(result.qualities[0]?.id || "best");
      } catch (err) {
        if (inspectReqIdRef.current !== reqId) return;
        setInfo(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (inspectReqIdRef.current === reqId) setInspecting(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (batchMode) return;
    const clean = url.trim();
    if (!clean) {
      inspectReqIdRef.current += 1;
      lastInspectedKeyRef.current = "";
      setInfo(null);
      setError("");
      setInspecting(false);
      return;
    }
    if (!isInspectableUrl(clean)) {
      if (info && info.url !== clean) setInfo(null);
      return;
    }
    if (cookiesBrowser === "file" && !cookiesFile.trim()) return;
    const key = `${clean}|${cookiesBrowser}|${cookiesFile}`;
    if (key === lastInspectedKeyRef.current && info && info.url === clean) return;
    if (info && info.url !== clean) setInfo(null);
    const timer = setTimeout(() => void runInspect(clean, cookiesBrowser, cookiesFile), 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, cookiesBrowser, cookiesFile, batchMode, extInspectNonce, runInspect]);

  useEffect(() => {
    if (!batchMode || batchPreviewLinks.length === 0) return;
    if (cookiesBrowser === "file" && !cookiesFile.trim()) return;

    const epoch = ++batchEpochRef.current;
    const timer = setTimeout(() => {
      void (async () => {
        if (batchEpochRef.current !== epoch) return;
        const activeLink = batchPreviewLinks[batchIndex];
        if (activeLink) await inspectSingleBatchItem(activeLink, false);
        if (batchPrefetchingRef.current || batchEpochRef.current !== epoch) return;
        batchPrefetchingRef.current = true;
        try {
          for (const link of batchPreviewLinks) {
            if (batchEpochRef.current !== epoch) break;
            if (!batchCacheRef.current[makeCacheKey(link)]) {
              await inspectSingleBatchItem(link, false);
              await new Promise((r) => setTimeout(r, 220));
            }
          }
        } finally {
          batchPrefetchingRef.current = false;
        }
      })();
    }, 400);

    return () => clearTimeout(timer);
  }, [batchMode, batchPreviewLinks, batchIndex, cookiesBrowser, cookiesFile, inspectSingleBatchItem, makeCacheKey]);

  const handleUrlChange = (next: string) => {
    setUrl(next);
    setError("");
    setPlaylistBanner("");
    setStashBanner("");
    if (info && info.url !== next.trim()) setInfo(null);
  };

  const formatStashSummary = (res: StashImportResult): string => {
    let msg = t.grab.stashImportedBanner
      .replace("{imported}", String(res.importedCount))
      .replace("{total}", String(res.totalCount));
    if (res.skippedCount > 0) {
      msg += ` (${t.grab.stashSkippedBanner.replace("{skipped}", String(res.skippedCount))})`;
    }
    return msg;
  };

  const applyImportedStashToBatch = (res: StashImportResult) => {
    const urls = res.items.map((it) => it.url).filter(Boolean);
    if (urls.length === 0) return;
    if (urls.length === 1) {
      setBatchMode(false);
      setUrl(urls[0]);
      setInfo(null);
      lastInspectedKeyRef.current = "";
      setExtInspectNonce((n) => n + 1);
    } else {
      setBatchMode(true);
      setBatchUrls(urls.join("\n"));
      setBatchIndex(0);
    }
    setStashBanner(formatStashSummary(res));
    setStashReview(null);
  };

  const handleQueueImportedStash = async (res: StashImportResult) => {
    setError("");
    if (trimEnabled && isTrimRangeInvalid(trimStart, trimEnd)) {
      setError(t.grab.trimInvalidRange);
      return;
    }
    setSubmitting(true);
    try {
      for (const item of res.items) {
        await queueSingleLink(item.url, item.title || "", "best");
      }
      setStashBanner(formatStashSummary(res));
      setStashReview(null);
      onJobCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportStash = async () => {
    setError("");
    setStashBanner("");
    const picked = await pickNativeStashFile();
    if (!picked) return;
    try {
      const res = await api.importStash(picked);
      if (res.importedCount === 0) {
        setError(t.grab.stashEmptyError);
        return;
      }
      if (res.integrity === "verified" && res.skippedCount === 0) {
        applyImportedStashToBatch(res);
      } else {
        setStashReview(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const queueSingleLink = async (link: string, resolvedTitle: string, chosenFmt: string) => {
    const effTrimStart = trimEnabled ? trimStart : "";
    const effTrimEnd = trimEnabled ? trimEnd : "";
    const useAdvanced = advanced.enabled || Boolean(activeCustomPresetId);
    await api.grabStart({
      url: link,
      title: resolvedTitle,
      preset,
      formatSelector: chosenFmt,
      trimStart: effTrimStart,
      trimEnd: effTrimEnd,
      cookiesBrowser,
      cookiesFile,
      sponsorblock,
      subtitles,
      stripMetadata,
      outputDir: outputDir || defaultOutputDir,
      advanced: useAdvanced ? { ...advanced, enabled: true } : undefined,
    });
  };

  const handleQueueCurrentBatchItem = async () => {
    const link = batchPreviewLinks[batchIndex];
    if (!link) return;
    setError("");
    if (trimEnabled && isTrimRangeInvalid(trimStart, trimEnd)) {
      setError(t.grab.trimInvalidRange);
      return;
    }
    setSubmittingOne(true);
    try {
      const cached = batchCacheRef.current[makeCacheKey(link)];
      const resolvedTitle = cached?.status === "ready" && cached.info ? cached.info.title : "";
      await queueSingleLink(link, resolvedTitle, batchFormats[link] || "best");
      onJobCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingOne(false);
    }
  };

  const handleStart = async () => {
    setError("");
    if (trimEnabled && isTrimRangeInvalid(trimStart, trimEnd)) {
      setError(t.grab.trimInvalidRange);
      return;
    }
    setSubmitting(true);
    try {
      if (batchMode) {
        if (parsedBatchLinks.length === 0) return;
        for (const link of parsedBatchLinks) {
          const cached = batchCacheRef.current[makeCacheKey(link)];
          const resolvedTitle = cached?.status === "ready" && cached.info ? cached.info.title : "";
          await queueSingleLink(link, resolvedTitle, batchFormats[link] || "best");
        }
      } else {
        const clean = url.trim();
        if (!clean) return;
        // Default to the first track when clicking Download on a raw playlist URL
        const isPurePl = Boolean(info && info.url === clean && info.isPlaylist && info.entries?.length);
        const downloadUrl = isPurePl && info?.entries?.[0]?.url ? info.entries[0].url : clean;
        const matchedTitle = isPurePl
          ? info?.entries?.[0]?.title || ""
          : info && info.url === clean
            ? info.title
            : "";
        await queueSingleLink(downloadUrl, matchedTitle, info && info.url === clean ? formatSelector : "best");
      }
      onJobCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePickCookiesFile = async () => {
    const picked = await pickNativeCookiesFile();
    if (picked) {
      setCookiesFile(picked);
      setCookiesBrowser("file");
      void api.updateConfig({ default_cookies_browser: "file", cookies_file: picked });
    }
  };

  const handleSaveGrabPreset = async (name: string) => {
    const saved = await api.savePreset(name, "grab", {
      advanced: { ...advanced, enabled: true },
      sponsorblock,
      subtitles,
      stripMetadata,
    });
    setActiveCustomPresetId(saved.preset.id);
    persistGrabState({ activeCustomPresetId: saved.preset.id });
    await refreshGrabPresets();
  };

  const handleApplyGrabPreset = (cp: UserPreset) => {
    const rawAdv = cp.options?.advanced as Partial<GrabAdvancedOptions> | undefined;
    const nextAdv: GrabAdvancedOptions = {
      ...DEFAULT_GRAB_ADVANCED,
      ...(rawAdv || {}),
      enabled: advanced.enabled,
    };
    const nextSb =
      typeof cp.options?.sponsorblock === "boolean" ? cp.options.sponsorblock : sponsorblock;
    const nextSubs =
      typeof cp.options?.subtitles === "boolean" ? cp.options.subtitles : subtitles;
    const nextStrip =
      typeof cp.options?.stripMetadata === "boolean" ? cp.options.stripMetadata : stripMetadata;
    setActiveCustomPresetId(cp.id);
    setAdvanced(nextAdv);
    setSponsorblock(nextSb);
    setSubtitles(nextSubs);
    setStripMetadata(nextStrip);
    persistGrabState({
      activeCustomPresetId: cp.id,
      advanced: nextAdv,
      sponsorblock: nextSb,
      subtitles: nextSubs,
      stripMetadata: nextStrip,
    });
  };

  const handleDeleteGrabPreset = async (id: string) => {
    await api.deletePreset(id);
    if (activeCustomPresetId === id) {
      setActiveCustomPresetId("");
      persistGrabState({ activeCustomPresetId: "" });
    }
    await refreshGrabPresets();
  };

  const canDownload = batchMode ? parsedBatchLinks.length > 0 : Boolean(url.trim());
  const batchHasPlaylistUrl = parsedBatchLinks.some((l) => hasPlaylistHint(l));
  const singleHasPlaylist =
    !batchMode && isInspectableUrl(url) && (Boolean(info?.hasPlaylist) || hasPlaylistHint(url));

  const activePreviewInfo: GrabInspectResult | null = useMemo(() => {
    if (!batchMode) return info;
    const link = batchPreviewLinks[batchIndex];
    if (!link) return null;
    const entry = batchCache[makeCacheKey(link)];
    return entry?.status === "ready" && entry.info ? entry.info : null;
  }, [batchCache, batchIndex, batchMode, batchPreviewLinks, info, makeCacheKey]);

  const activeFormatSelector = useMemo(() => {
    if (!batchMode) return formatSelector;
    const link = batchPreviewLinks[batchIndex];
    return (link && batchFormats[link]) || "best";
  }, [batchFormats, batchIndex, batchMode, batchPreviewLinks, formatSelector]);

  const effectiveAdvanced: GrabAdvancedOptions = useMemo(
    () => (activeCustomPresetId ? { ...advanced, enabled: true } : advanced),
    [activeCustomPresetId, advanced],
  );

  const singleEstimate = useMemo(
    () =>
      estimateDownloadSize({
        info,
        preset,
        formatSelector,
        trimEnabled,
        trimStart,
        trimEnd,
        stripMetadata,
        advanced: effectiveAdvanced,
      }),
    [effectiveAdvanced, formatSelector, info, preset, stripMetadata, trimEnabled, trimEnd, trimStart],
  );

  const showSingleQualityPicker = Boolean(
    info &&
      info.mediaType !== "image" &&
      info.qualities.length > 0 &&
      (effectiveAdvanced.enabled
        ? effectiveAdvanced.mediaKind === "video" &&
          effectiveAdvanced.maxHeight === 0 &&
          effectiveAdvanced.container !== "gif" &&
          effectiveAdvanced.container !== "webp"
        : preset === "best"),
  );

  const selectedAnimTarget = effectiveAdvanced.enabled
    ? effectiveAdvanced.mediaKind === "video" &&
      (effectiveAdvanced.container === "gif" || effectiveAdvanced.container === "webp")
      ? effectiveAdvanced.container
      : ""
    : preset === "gif" || preset === "webp"
      ? preset
      : "";

  return (
    <div className="h-full max-w-[1440px] mx-auto flex flex-col gap-5">
      {tools && !tools.ready && (
        <div className="px-4 py-2.5 rounded-[8px] bg-[var(--wm-accent-soft)] border border-[var(--wm-accent-border)] flex items-center justify-between gap-4 shrink-0">
          <span className="text-[12.5px] text-[var(--wm-text)] inline-flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[var(--wm-gold)]" />
            {t.grab.toolsBanner}
          </span>
          <button
            onClick={onOpenTools}
            className="h-8 px-3.5 rounded-[6px] wolf-btn-primary text-[12px] font-semibold cursor-pointer"
          >
            {t.grab.installNow}
          </button>
        </div>
      )}

      <GrabUrlBar
        batchMode={batchMode}
        url={url}
        batchUrls={batchUrls}
        parsedBatchCount={parsedBatchLinks.length}
        inspecting={inspecting}
        expandingPlaylist={expandingPlaylist}
        submitting={submitting}
        canDownload={canDownload}
        playlistBanner={playlistBanner}
        stashBanner={stashBanner}
        singleHasPlaylist={singleHasPlaylist}
        batchHasPlaylistUrl={batchHasPlaylistUrl}
        info={info}
        error={error}
        onUrlChange={handleUrlChange}
        onBatchUrlsChange={(next) => {
          setBatchUrls(next);
          setPlaylistBanner("");
          setStashBanner("");
        }}
        onSetBatchMode={setBatchMode}
        onPasteBatchLines={(lines) => {
          setBatchUrls(lines.join("\n"));
          setBatchMode(true);
          setBatchIndex(0);
        }}
        onRefreshSingle={() => void runInspect(url, cookiesBrowser, cookiesFile)}
        onStart={() => void handleStart()}
        onImportStash={() => void handleImportStash()}
        onOpenSinglePlaylist={() =>
          void openPlaylistPicker(
            info?.url || url,
            false,
            info?.entries?.length
              ? { title: info.playlistTitle || info.title, entries: info.entries, totalCount: info.totalCount }
              : undefined,
          )
        }
        onOpenBatchPlaylist={() => {
          const pl = parsedBatchLinks.find((l) => hasPlaylistHint(l));
          if (pl) void openPlaylistPicker(pl, true);
        }}
      />

      <div className="flex-1 min-h-0 pt-4 border-t border-[var(--wm-border)] grid grid-cols-1 lg:grid-cols-12 gap-7">
        <div className="lg:col-span-7 flex flex-col gap-3 min-h-0">
          {!batchMode ? (
            info ? (
              <>
                <MediaPreviewPlayer
                  title={info.isPlaylist && info.entries?.[0] ? info.entries[0].title : info.title}
                  thumbnail={info.thumbnail}
                  durationText={info.isPlaylist && info.entries?.[0] ? info.entries[0].durationText : info.durationText}
                  extractor={info.extractor}
                  mediaType={info.mediaType}
                  imageCount={info.imageCount}
                  streamUrl={info.previewStreamUrl}
                  hasAudio={info.previewHasAudio}
                  initialUnmuted={playerUnmuted}
                  initialVolume={playerVolume}
                  onAudioPrefChange={onPlayerAudioChange}
                  onSetTrimStart={(ts) => {
                    setTrimStart(ts);
                    setTrimEnabled(true);
                  }}
                  onSetTrimEnd={(ts) => {
                    setTrimEnd(ts);
                    setTrimEnabled(true);
                  }}
                />

                <div className="flex flex-wrap items-start justify-between gap-4 pt-1">
                  <div className="min-w-0 flex-1 space-y-1">
                    <h2 className="text-[15.5px] font-semibold text-[var(--wm-text)] leading-snug line-clamp-2">
                      {info.isPlaylist && info.entries?.[0] ? info.entries[0].title : info.title}
                    </h2>
                    <div className="flex flex-wrap items-center gap-2">
                      {(info.uploader || (info.isPlaylist && info.playlistTitle)) && (
                        <p className="text-[12px] text-[var(--wm-text-muted)]">
                          {info.isPlaylist ? info.playlistTitle : info.uploader}
                        </p>
                      )}
                      {info.mediaType === "image" && (
                        <span className="font-tech text-[10.5px] text-[var(--wm-gold)]">
                          {selectedAnimTarget
                            ? t.grab.imageConvertNote.replace("{fmt}", selectedAnimTarget.toUpperCase())
                            : t.grab.imageOriginalNote}
                        </span>
                      )}
                      {singleEstimate.label && (
                        <span className="font-tech text-[10.5px] px-2 py-0.5 rounded-[5px] wolf-card text-[var(--wm-gold)] shrink-0">
                          {t.grab.estSize}: {singleEstimate.label}
                          {singleEstimate.effDurationText ? ` · ${singleEstimate.effDurationText}` : ""}
                        </span>
                      )}
                    </div>
                  </div>

                  {showSingleQualityPicker && (
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11.5px] text-[var(--wm-text-muted)]">{t.grab.quality}</span>
                      <ThemedSelect
                        menuAlign="right"
                        className="min-w-[180px]"
                        value={formatSelector}
                        onChange={setFormatSelector}
                        options={info.qualities.map((q) => {
                          const scaled = scaleQualityBytes(
                            q.estBytes,
                            info.duration || 0,
                            trimEnabled,
                            trimStart,
                            trimEnd,
                          );
                          const sz = formatApproxBytes(scaled);
                          return {
                            value: q.id,
                            label: (q.id === "best" ? t.grab.bestAvailable : q.label) + (sz ? ` (${sz})` : ""),
                          };
                        })}
                      />
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="w-full aspect-video max-h-[56vh] rounded-[8px] wolf-stage-well flex flex-col items-center justify-center text-center px-10 gap-2.5">
                {inspecting || expandingPlaylist ? (
                  <>
                    <Loader2 className="w-8 h-8 text-[var(--wm-gold)] animate-spin" />
                    <p className="text-[13px] font-medium text-[var(--wm-text)]">
                      {expandingPlaylist ? t.grab.expandingPlaylist : t.grab.inspecting}
                    </p>
                  </>
                ) : (
                  <>
                    <PlaySquare className="w-9 h-9 text-[var(--wm-text-dim)]" />
                    <p className="text-[13.5px] font-medium text-[var(--wm-text-muted)]">{t.grab.previewEmptyTitle}</p>
                    <p className="text-[12px] text-[var(--wm-text-dim)] max-w-md leading-relaxed">
                      {t.grab.previewEmptyHint}
                    </p>
                  </>
                )}
              </div>
            )
          ) : (
            <BatchPreviewStage
              batchPreviewLinks={batchPreviewLinks}
              totalBatchLinks={parsedBatchLinks.length}
              batchIndex={batchIndex}
              batchCache={batchCache}
              batchFormats={batchFormats}
              preset={preset}
              advanced={effectiveAdvanced}
              stripMetadata={stripMetadata}
              trimEnabled={trimEnabled}
              trimStart={trimStart}
              trimEnd={trimEnd}
              submittingOne={submittingOne}
              playerUnmuted={playerUnmuted}
              playerVolume={playerVolume}
              makeCacheKey={makeCacheKey}
              onSelectIndex={setBatchIndex}
              onRefreshItem={(link) => void inspectSingleBatchItem(link, true)}
              onQueueCurrent={() => void handleQueueCurrentBatchItem()}
              onChangeFormat={(link, fmt) => setBatchFormats((prev) => ({ ...prev, [link]: fmt }))}
              onPlayerAudioChange={onPlayerAudioChange}
              onSetTrimStart={(ts) => {
                setTrimStart(ts);
                setTrimEnabled(true);
              }}
              onSetTrimEnd={(ts) => {
                setTrimEnd(ts);
                setTrimEnabled(true);
              }}
            />
          )}
        </div>

        <GrabInspector
          preset={preset}
          activeCustomPresetId={activeCustomPresetId}
          formatSelector={activeFormatSelector}
          activeInfo={activePreviewInfo}
          advanced={advanced}
          customPresets={customPresets}
          trimEnabled={trimEnabled}
          trimStart={trimStart}
          trimEnd={trimEnd}
          sponsorblock={sponsorblock}
          subtitles={subtitles}
          stripMetadata={stripMetadata}
          cookiesBrowser={cookiesBrowser}
          cookiesFile={cookiesFile}
          browsers={browsers}
          outputDir={outputDir}
          defaultOutputDir={defaultOutputDir}
          onChangePreset={(id) => {
            setPreset(id);
            setActiveCustomPresetId("");
            const nextAdv = { ...advanced, enabled: false };
            setAdvanced(nextAdv);
            persistGrabState({ preset: id, activeCustomPresetId: "", advanced: nextAdv });
          }}
          onChangeAdvanced={(next) => {
            const toggledOnly =
              next.enabled !== advanced.enabled &&
              next.mediaKind === advanced.mediaKind &&
              next.container === advanced.container &&
              next.videoCodec === advanced.videoCodec &&
              next.audioFormat === advanced.audioFormat &&
              next.audioBitrate === advanced.audioBitrate &&
              next.maxHeight === advanced.maxHeight &&
              next.maxFps === advanced.maxFps;
            const nextCustomId = toggledOnly ? activeCustomPresetId : "";
            setAdvanced(next);
            if (!toggledOnly) setActiveCustomPresetId("");
            persistGrabState({ advanced: next, activeCustomPresetId: nextCustomId });
          }}
          onSaveGrabPreset={handleSaveGrabPreset}
          onApplyGrabPreset={handleApplyGrabPreset}
          onDeleteGrabPreset={handleDeleteGrabPreset}
          onChangeTrimEnabled={setTrimEnabled}
          onChangeTrimStart={(v) => {
            setTrimStart(v);
            if (v.trim()) setTrimEnabled(true);
          }}
          onChangeTrimEnd={(v) => {
            setTrimEnd(v);
            if (v.trim()) setTrimEnabled(true);
          }}
          onResetTrim={() => {
            setTrimStart("");
            setTrimEnd("");
            setTrimEnabled(false);
          }}
          onChangeSponsorblock={(v) => {
            setSponsorblock(v);
            persistGrabState({ sponsorblock: v });
          }}
          onChangeSubtitles={(v) => {
            setSubtitles(v);
            persistGrabState({ subtitles: v });
          }}
          onChangeStripMetadata={(v) => {
            setStripMetadata(v);
            persistGrabState({ stripMetadata: v });
          }}
          onChangeCookiesMode={(val) => {
            setCookiesBrowser(val);
            void api.updateConfig({ default_cookies_browser: val });
          }}
          onChangeCookiesFile={(val) => {
            setCookiesFile(val);
            void api.updateConfig({ cookies_file: val });
          }}
          onPickCookiesFile={() => void handlePickCookiesFile()}
          onChangeOutputDir={(val) => {
            setOutputDir(val);
            persistGrabState({ outputDir: val });
          }}
          onBrowseOutput={() =>
            void pickNativeOutputDir().then((p) => {
              if (p) {
                setOutputDir(p);
                persistGrabState({ outputDir: p });
              }
            })
          }
        />
      </div>

      <PlaylistModal
        open={playlistModal.open}
        title={playlistModal.title}
        entries={playlistModal.entries}
        totalCount={playlistModal.totalCount}
        loadingMore={expandingPlaylist}
        onLoadMore={() =>
          void openPlaylistPicker(playlistModal.sourceUrl, playlistModal.openedFromBatch, undefined, 500)
        }
        onClose={() => setPlaylistModal((prev) => ({ ...prev, open: false }))}
        onConfirm={handlePlaylistConfirm}
      />

      {stashReview && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !submitting) setStashReview(null);
          }}
        >
          <div className="w-full max-w-xl rounded-[10px] wolf-popover overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--wm-border)] bg-[var(--wm-panel)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {stashReview.integrity === "verified" ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-300 shrink-0" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-[var(--wm-gold)] shrink-0" />
                )}
                <h3 className="text-[14px] font-semibold text-[var(--wm-text)] truncate">
                  {t.grab.stashReviewTitle}
                </h3>
                <span
                  className={`font-tech text-[10px] px-2 py-0.5 rounded-[4px] border shrink-0 ${
                    stashReview.integrity === "verified"
                      ? "bg-emerald-500/12 border-emerald-500/35 text-emerald-300"
                      : "bg-[var(--wm-gold-soft)] border-[var(--wm-gold-border)] text-[var(--wm-gold)]"
                  }`}
                >
                  {stashReview.integrity === "verified"
                    ? t.grab.stashVerifiedBadge
                    : t.grab.stashModifiedBadge}
                </span>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStashReview(null)}
                className="w-7 h-7 rounded-[5px] hover:bg-white/[0.08] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="p-3 rounded-[7px] wolf-card !border-[var(--wm-gold-border)]/60 space-y-1">
                <p className="text-[12.5px] font-medium text-[var(--wm-text)]">
                  {formatStashSummary(stashReview)}
                </p>
                <p className="text-[11.5px] text-[var(--wm-text-muted)] leading-relaxed">
                  {t.grab.stashModifiedBody}
                </p>
              </div>

              <div className="max-h-60 overflow-y-auto rounded-[7px] bg-[var(--wm-input)] border border-[var(--wm-border)] divide-y divide-[var(--wm-border)]">
                {stashReview.items.map((item, idx) => (
                  <div key={`${item.url}-${idx}`} className="px-3 py-2 space-y-0.5">
                    {item.title && (
                      <p className="text-[12px] font-medium text-[var(--wm-text)] truncate">
                        {item.title}
                      </p>
                    )}
                    <p className="font-tech text-[11px] text-[var(--wm-text-muted)] truncate">
                      {item.url}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[var(--wm-border)] bg-[var(--wm-panel)] flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStashReview(null)}
                className="h-9 px-3.5 rounded-[6px] wolf-btn-secondary text-[12.5px] font-medium cursor-pointer"
              >
                {t.grab.stashCancel}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => applyImportedStashToBatch(stashReview)}
                className="h-9 px-4 rounded-[6px] wolf-btn-secondary text-[12.5px] font-medium text-[var(--wm-gold)] cursor-pointer"
              >
                {t.grab.stashLoadBatch} ({stashReview.importedCount})
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleQueueImportedStash(stashReview)}
                className="h-9 px-4 rounded-[6px] wolf-btn-primary disabled:opacity-45 text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                {t.grab.stashQueueAll} ({stashReview.importedCount})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
