import { useCallback, useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { I18nProvider } from "./i18n";
import { api } from "./api/client";
import { TopNav } from "./components/TopNav";
import { QueuePanel } from "./components/QueuePanel";
import { ToolsModal } from "./components/ToolsModal";
import { GuideModal } from "./components/GuideModal";
import { InputContextMenu } from "./components/InputContextMenu";
import { WolfIntroOverlay } from "./components/WolfIntroOverlay";
import { GrabView } from "./features/grab/GrabView";
import { ForgeView } from "./features/forge/ForgeView";
import { EnhanceView } from "./features/enhance/EnhanceView";
import type {
  AppConfig,
  BrowserOption,
  ExtInspectEvent,
  HardwareProfile,
  Lang,
  MediaFileItem,
  QueueState,
  TabId,
  ThemeId,
  ToolsStatus,
} from "./types/api";

function normalizeTheme(raw: string | undefined | null): ThemeId {
  if (raw === "wms-amber" || raw === "midnight-violet") return raw;
  return "crimson-wheat";
}

interface BootPayload {
  theme?: string;
  lang?: string;
  version?: string;
  outputDir?: string;
  showIntro?: boolean;
}

function getBootPayload(): BootPayload | undefined {
  return (window as unknown as { __WOLFMEDIA_BOOT__?: BootPayload }).__WOLFMEDIA_BOOT__;
}

function getBootTheme(): ThemeId {
  const boot = getBootPayload();
  if (boot?.theme) return normalizeTheme(boot.theme);
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr) return normalizeTheme(attr);
  try {
    return normalizeTheme(localStorage.getItem("wolfmedia_theme"));
  } catch {
    return "crimson-wheat";
  }
}

function getBootLang(): Lang {
  const boot = getBootPayload();
  return boot?.lang === "pl" ? "pl" : "en";
}

function getBootVersion(): string {
  return getBootPayload()?.version || "1.1.0";
}

function getBootOutputDir(): string {
  return getBootPayload()?.outputDir || "";
}

function getBootShowIntro(): boolean {
  const boot = getBootPayload();
  if (typeof boot?.showIntro === "boolean") return boot.showIntro;
  return false;
}

export function App() {
  const [lang, setLang] = useState<Lang>(getBootLang);
  const [theme, setTheme] = useState<ThemeId>(getBootTheme);
  const [activeTab, setActiveTab] = useState<TabId>("grab");
  const [queueOpen, setQueueOpen] = useState(true);
  const [toolsModalOpen, setToolsModalOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  const [showIntro, setShowIntro] = useState<boolean>(getBootShowIntro);
  const [introRunKey, setIntroRunKey] = useState(0);
  const [bootDataReady, setBootDataReady] = useState<boolean>(() => !getBootShowIntro());
  const appVersion = getBootVersion();
  const bootOutputDir = getBootOutputDir();

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [browsers, setBrowsers] = useState<BrowserOption[]>([]);
  const [hardware, setHardware] = useState<HardwareProfile | null>(null);
  const [queue, setQueue] = useState<QueueState>({ paused: false, activeCount: 0, jobs: [] });
  const [forgeFiles, setForgeFiles] = useState<MediaFileItem[]>([]);
  const [enhanceFiles, setEnhanceFiles] = useState<MediaFileItem[]>([]);
  const [extInspectSignal, setExtInspectSignal] = useState<{ seq: number; event: ExtInspectEvent } | null>(null);
  const [osDragActive, setOsDragActive] = useState(false);
  const [skippedFiles, setSkippedFiles] = useState<string[]>([]);
  const osDragDepthRef = useRef(0);
  const [playerUnmuted, setPlayerUnmuted] = useState(false);
  const [playerVolume, setPlayerVolume] = useState(0.15);
  const activeTabRef = useRef<TabId>("grab");
  activeTabRef.current = activeTab;
  const wasInstallingRef = useRef(false);
  const audioSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uiStateRef = useRef<Record<string, unknown>>({});
  const uiStateSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skippedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const appliedNativeThemeRef = useRef<ThemeId>(getBootTheme());
  const userPickedThemeRef = useRef(false);
  const userPickedLangRef = useRef(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("wolfmedia_theme", theme);
    } catch {
      // ignore storage errors
    }
    const favicon = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (favicon) {
      favicon.href =
        theme === "wms-amber"
          ? "./icon-amber.png"
          : theme === "midnight-violet"
            ? "./icon-violet.png"
            : "./icon-crimson.png";
    }
    if (appliedNativeThemeRef.current !== theme) {
      appliedNativeThemeRef.current = theme;
      if (window.pywebview?.api?.apply_theme) {
        void window.pywebview.api.apply_theme(theme);
      }
    }
  }, [theme]);

  const refreshQueue = useCallback(async () => {
    try {
      const q = await api.getQueue();
      setQueue(q);
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshTools = useCallback(async (quick = false) => {
    try {
      const status = await api.getToolsStatus(quick);
      setTools(status);
      if (wasInstallingRef.current && !status.install.active) {
        wasInstallingRef.current = false;
        const full = await api.getToolsStatus(false);
        setTools(full);
      } else if (status.install.active) {
        wasInstallingRef.current = true;
      }
    } catch {
      // ignore
    }
  }, []);

  const scanAndAddFiles = useCallback(
    async (
      paths: string[],
      setter: React.Dispatch<React.SetStateAction<MediaFileItem[]>>,
    ) => {
      if (paths.length === 0) return;
      const res = await api.scanPaths(paths);
      setter((prev) => {
        const map = new Map(prev.map((item) => [item.path, item]));
        for (const item of res.items) {
          map.set(item.path, item);
        }
        return Array.from(map.values());
      });
      if (Array.isArray(res.skipped) && res.skipped.length > 0) {
        setSkippedFiles(res.skipped);
        if (skippedTimerRef.current) clearTimeout(skippedTimerRef.current);
        skippedTimerRef.current = setTimeout(() => setSkippedFiles([]), 7000);
      }
    },
    [],
  );

  const addForgePaths = useCallback(
    (paths: string[]) => scanAndAddFiles(paths, setForgeFiles),
    [scanAndAddFiles],
  );

  const addEnhancePaths = useCallback(
    (paths: string[]) => scanAndAddFiles(paths, setEnhanceFiles),
    [scanAndAddFiles],
  );

  const handleSaveUiSection = useCallback(
    (section: "grab" | "forge" | "enhance", patch: Record<string, unknown>) => {
      uiStateRef.current = {
        ...uiStateRef.current,
        [section]: patch,
      };
      if (uiStateSaveTimerRef.current) clearTimeout(uiStateSaveTimerRef.current);
      uiStateSaveTimerRef.current = setTimeout(() => {
        const snapshot = { ...uiStateRef.current };
        void api.updateConfig({ ui_state: snapshot }).catch(() => {});
      }, 450);
    },
    [],
  );

  const handleSaveGrabUi = useCallback(
    (patch: Record<string, unknown>) => handleSaveUiSection("grab", patch),
    [handleSaveUiSection],
  );
  const handleSaveForgeUi = useCallback(
    (patch: Record<string, unknown>) => handleSaveUiSection("forge", patch),
    [handleSaveUiSection],
  );
  const handleSaveEnhanceUi = useCallback(
    (patch: Record<string, unknown>) => handleSaveUiSection("enhance", patch),
    [handleSaveUiSection],
  );

  // Defer all startup API fetches and hydration until the intro finishes so Run #1 stays locked at 60+ FPS
  useEffect(() => {
    if (!bootDataReady) return;
    void api
      .getConfig()
      .then((cfg) => {
        setConfig(cfg);
        if (cfg.ui_state && typeof cfg.ui_state === "object") {
          uiStateRef.current = { ...cfg.ui_state, ...uiStateRef.current };
        }
        if (!userPickedLangRef.current) setLang(cfg.language);
        if (!userPickedThemeRef.current) setTheme(normalizeTheme(cfg.theme_accent));
        setPlayerUnmuted(Boolean(cfg.player_unmuted));
        setPlayerVolume(typeof cfg.player_volume === "number" ? cfg.player_volume : 0.15);
      })
      .catch(() => {});

    void api
      .getToolsStatus(true)
      .then((quickStatus) => {
        setTools(quickStatus);
        return api.getToolsStatus(false);
      })
      .then((fullStatus) => setTools(fullStatus))
      .catch(() => {});

    void api
      .getBrowsers()
      .then((br) => setBrowsers(br.browsers))
      .catch(() => {});

    void api
      .getQueue()
      .then((q) => setQueue(q))
      .catch(() => {});

    void api
      .getHardware(false)
      .then((hw) => setHardware(hw))
      .catch(() => {});

    void api
      .drainExtInbox()
      .then((res) => {
        if (Array.isArray(res.events) && res.events.length > 0) {
          const latest = res.events[res.events.length - 1];
          if (latest && Array.isArray(latest.urls) && latest.urls.length > 0) {
            setActiveTab("grab");
            setExtInspectSignal((prev) => ({ seq: (prev?.seq || 0) + 1, event: latest }));
          }
        }
      })
      .catch(() => {});
  }, [bootDataReady]);

  useEffect(() => {
    const onExtInspect = (ev: Event) => {
      const custom = ev as CustomEvent<ExtInspectEvent>;
      const detail = custom.detail;
      if (detail && Array.isArray(detail.urls) && detail.urls.length > 0) {
        setActiveTab("grab");
        setExtInspectSignal((prev) => ({ seq: (prev?.seq || 0) + 1, event: detail }));
      }
    };
    const onExtQueue = () => {
      setQueueOpen(true);
      void refreshQueue();
    };
    const onExtTheme = (ev: Event) => {
      const custom = ev as CustomEvent<string>;
      const next = normalizeTheme(custom.detail);
      userPickedThemeRef.current = true;
      appliedNativeThemeRef.current = next;
      setTheme(next);
      setConfig((prev) => (prev ? { ...prev, theme_accent: next } : prev));
    };
    const onExtPrefs = (ev: Event) => {
      const custom = ev as CustomEvent<{ extAutoBatch?: boolean }>;
      if (typeof custom.detail?.extAutoBatch === "boolean") {
        const nextVal = custom.detail.extAutoBatch;
        setConfig((prev) => (prev ? { ...prev, ext_auto_batch: nextVal } : prev));
      }
    };
    window.addEventListener("wolfmedia:ext-inspect", onExtInspect);
    window.addEventListener("wolfmedia:ext-queue-updated", onExtQueue);
    window.addEventListener("wolfmedia:ext-theme", onExtTheme);
    window.addEventListener("wolfmedia:ext-prefs", onExtPrefs);
    return () => {
      window.removeEventListener("wolfmedia:ext-inspect", onExtInspect);
      window.removeEventListener("wolfmedia:ext-queue-updated", onExtQueue);
      window.removeEventListener("wolfmedia:ext-theme", onExtTheme);
      window.removeEventListener("wolfmedia:ext-prefs", onExtPrefs);
    };
  }, [refreshQueue]);

  // Prevent accidental internal text/element dragging without interfering with OS file drops
  useEffect(() => {
    const onDragStart = (ev: DragEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      ev.preventDefault();
    };
    window.addEventListener("dragstart", onDragStart);
    return () => window.removeEventListener("dragstart", onDragStart);
  }, []);

  useEffect(() => {
    if (!bootDataReady) return;
    const id = setInterval(() => {
      void refreshQueue();
      if (tools?.install?.active || wasInstallingRef.current) {
        void refreshTools(true);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [bootDataReady, refreshQueue, refreshTools, tools?.install?.active]);

  // Global OS file/folder drag-and-drop bridge for Edge WebView2 (zero DOM serialization overhead)
  useEffect(() => {
    const hasOsFiles = (ev: DragEvent): boolean => {
      const types = ev.dataTransfer?.types;
      if (!types) return false;
      for (let i = 0; i < types.length; i++) {
        if (types[i] === "Files") return true;
      }
      return false;
    };

    const onDragEnter = (ev: DragEvent) => {
      if (!hasOsFiles(ev)) return;
      ev.preventDefault();
      osDragDepthRef.current += 1;
      setOsDragActive(true);
    };

    const onDragOver = (ev: DragEvent) => {
      if (!hasOsFiles(ev)) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
      setOsDragActive(true);
    };

    const onDragLeave = (ev: DragEvent) => {
      if (!hasOsFiles(ev)) return;
      osDragDepthRef.current = Math.max(0, osDragDepthRef.current - 1);
      if (osDragDepthRef.current === 0) {
        setOsDragActive(false);
      }
    };

    const onDrop = (ev: DragEvent) => {
      if (!hasOsFiles(ev)) return;
      ev.preventDefault();
      osDragDepthRef.current = 0;
      setOsDragActive(false);

      const wv = (
        window as unknown as {
          chrome?: {
            webview?: {
              postMessageWithAdditionalObjects?: (msg: unknown, objs: unknown) => void;
            };
          };
        }
      ).chrome?.webview;
      if (!wv?.postMessageWithAdditionalObjects) return;

      const rawFiles = ev.dataTransfer?.files;
      const rawItems = ev.dataTransfer?.items;
      const fileArr = rawFiles ? Array.from(rawFiles) : [];

      if (fileArr.length > 0) {
        try {
          wv.postMessageWithAdditionalObjects("FilesDropped", fileArr);
          return;
        } catch {
          try {
            wv.postMessageWithAdditionalObjects("FilesDropped", rawFiles);
            return;
          } catch {
            // Fall through to FileSystemHandle extraction (e.g. mixed folder drops)
          }
        }
      }

      if (rawItems && rawItems.length > 0) {
        const handlePromises: Array<Promise<unknown>> = [];
        for (let i = 0; i < rawItems.length; i++) {
          const item = rawItems[i] as DataTransferItem & {
            getAsFileSystemHandle?: () => Promise<unknown>;
          };
          if (item.kind === "file" && typeof item.getAsFileSystemHandle === "function") {
            handlePromises.push(item.getAsFileSystemHandle().catch(() => null));
          }
        }
        if (handlePromises.length > 0) {
          void Promise.all(handlePromises).then((handles) => {
            const valid = handles.filter(Boolean);
            if (valid.length > 0) {
              try {
                wv.postMessageWithAdditionalObjects?.("FilesDropped", valid);
              } catch {
                // ignore non-disk virtual drags
              }
            }
          });
        }
      }
    };

    const onBlur = () => {
      osDragDepthRef.current = 0;
      setOsDragActive(false);
    };

    window.addEventListener("dragenter", onDragEnter, true);
    window.addEventListener("dragover", onDragOver, true);
    window.addEventListener("dragleave", onDragLeave, true);
    window.addEventListener("drop", onDrop, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("dragenter", onDragEnter, true);
      window.removeEventListener("dragover", onDragOver, true);
      window.removeEventListener("dragleave", onDragLeave, true);
      window.removeEventListener("drop", onDrop, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useEffect(() => {
    const handler = (ev: Event) => {
      const custom = ev as CustomEvent<string[]>;
      if (Array.isArray(custom.detail) && custom.detail.length > 0) {
        osDragDepthRef.current = 0;
        setOsDragActive(false);
        if (activeTabRef.current === "enhance") {
          void addEnhancePaths(custom.detail);
        } else {
          setActiveTab("forge");
          void addForgePaths(custom.detail);
        }
      }
    };
    window.addEventListener("wolfmedia:os-drop", handler);
    return () => window.removeEventListener("wolfmedia:os-drop", handler);
  }, [addEnhancePaths, addForgePaths]);

  const handleChangeLang = async (next: Lang) => {
    userPickedLangRef.current = true;
    setLang(next);
    try {
      const updated = await api.updateConfig({ language: next });
      setConfig(updated);
    } catch {
      // ignore
    }
  };

  const handleChangeTheme = async (next: ThemeId) => {
    userPickedThemeRef.current = true;
    setTheme(next);
    try {
      const updated = await api.updateConfig({ theme_accent: next });
      setConfig(updated);
    } catch {
      // ignore
    }
  };

  const handlePlayerAudioChange = useCallback((unmuted: boolean, volume: number) => {
    setPlayerUnmuted(unmuted);
    setPlayerVolume(volume);
    if (audioSaveTimerRef.current) clearTimeout(audioSaveTimerRef.current);
    audioSaveTimerRef.current = setTimeout(() => {
      void api
        .updateConfig({ player_unmuted: unmuted, player_volume: Number(volume.toFixed(3)) })
        .then((updated) => setConfig(updated))
        .catch(() => {});
    }, 250);
  }, []);

  const handleSendToForge = async (paths: string[]) => {
    await addForgePaths(paths);
    setActiveTab("forge");
  };

  const handleSendToEnhance = async (paths: string[]) => {
    await addEnhancePaths(paths);
    setActiveTab("enhance");
  };

  const handleIntroComplete = useCallback(() => {
    setBootDataReady(true);
    setShowIntro(false);
    void api
      .updateConfig({ intro_last_seen_version: appVersion })
      .then((updated) => setConfig(updated))
      .catch(() => {});
  }, [appVersion]);

  const handlePreviewIntro = useCallback(() => {
    setIntroRunKey((k) => k + 1);
    setShowIntro(true);
  }, []);

  return (
    <I18nProvider lang={lang} setLang={handleChangeLang}>
      <div className="h-screen w-screen overflow-hidden wolf-canvas text-[var(--wm-text)] flex flex-col">
        <TopNav
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          tools={tools}
          activeJobCount={queue.activeCount}
          totalJobs={queue.jobs.length}
          queueOpen={queueOpen}
          theme={theme}
          onToggleQueue={() => setQueueOpen((v) => !v)}
          onOpenGuide={() => setGuideOpen(true)}
          onOpenTools={() => setToolsModalOpen(true)}
          onChangeTheme={(th) => void handleChangeTheme(th)}
          onChangeLang={(l) => void handleChangeLang(l)}
        />

        <div className="flex-1 min-h-0 flex">
          <main className="flex-1 min-w-0 min-h-0 overflow-y-auto px-6 py-5">
            <div className={activeTab === "grab" ? "h-full" : "hidden"}>
              <GrabView
                tools={tools}
                browsers={browsers}
                defaultOutputDir={config?.output_dir || bootOutputDir}
                defaultStripMetadata={config?.strip_exif_default ?? true}
                initialCookiesBrowser={config?.default_cookies_browser || "none"}
                initialCookiesFile={config?.cookies_file || ""}
                savedUiState={
                  config?.ui_state?.grab as Record<string, unknown> | undefined
                }
                deferInit={!bootDataReady}
                extInspectSignal={extInspectSignal}
                extAutoBatch={config?.ext_auto_batch ?? true}
                playerUnmuted={playerUnmuted}
                playerVolume={playerVolume}
                onPlayerAudioChange={handlePlayerAudioChange}
                onSaveUiState={handleSaveGrabUi}
                onOpenTools={() => setToolsModalOpen(true)}
                onJobCreated={() => {
                  setQueueOpen(true);
                  void refreshQueue();
                }}
              />
            </div>

            {bootDataReady && (
              <div className={activeTab === "forge" ? "h-full" : "hidden"}>
                <ForgeView
                  isActive={activeTab === "forge"}
                  files={forgeFiles}
                  queueJobs={queue.jobs}
                  defaultOutputDir={config?.output_dir || bootOutputDir}
                  defaultStripExif={config?.strip_exif_default ?? true}
                  playerVolume={playerVolume}
                  onPlayerAudioChange={handlePlayerAudioChange}
                  configLoaded={Boolean(config)}
                  savedUiState={
                    config?.ui_state?.forge as Record<string, unknown> | undefined
                  }
                  skippedFiles={skippedFiles}
                  onDismissSkipped={() => setSkippedFiles([])}
                  onSaveUiState={handleSaveForgeUi}
                  onAddPaths={addForgePaths}
                  onRemoveFile={(p) => setForgeFiles((prev) => prev.filter((item) => item.path !== p))}
                  onClearFiles={(kind) =>
                    setForgeFiles((prev) =>
                      kind === "image"
                        ? prev.filter((item) => item.kind !== "image")
                        : kind === "media"
                          ? prev.filter((item) => item.kind === "image")
                          : [],
                    )
                  }
                  onJobCreated={() => {
                    setQueueOpen(true);
                    void refreshQueue();
                  }}
                />
              </div>
            )}

            {bootDataReady && (
              <div className={activeTab === "enhance" ? "h-full" : "hidden"}>
                <EnhanceView
                  isActive={activeTab === "enhance"}
                  hardware={hardware}
                  files={enhanceFiles}
                  queueJobs={queue.jobs}
                  modelsRefreshKey={modelsRefreshKey}
                  defaultOutputDir={config?.output_dir || bootOutputDir}
                  playerVolume={playerVolume}
                  configLoaded={Boolean(config)}
                  savedUiState={
                    config?.ui_state?.enhance as Record<string, unknown> | undefined
                  }
                  skippedFiles={skippedFiles}
                  onDismissSkipped={() => setSkippedFiles([])}
                  onSaveUiState={handleSaveEnhanceUi}
                  onAddPaths={addEnhancePaths}
                  onRemoveFile={(p) => setEnhanceFiles((prev) => prev.filter((item) => item.path !== p))}
                  onClearFiles={(kind) =>
                    setEnhanceFiles((prev) =>
                      kind === "image"
                        ? prev.filter((item) => item.kind !== "image")
                        : kind === "media"
                          ? prev.filter((item) => item.kind === "image")
                          : [],
                    )
                  }
                  onJobCreated={() => {
                    setQueueOpen(true);
                    void refreshQueue();
                  }}
                />
              </div>
            )}
          </main>

          {queueOpen && (
            <QueuePanel
              queue={queue}
              onPause={async () => setQueue(await api.pauseQueue())}
              onResume={async () => setQueue(await api.resumeQueue())}
              onCancel={async (id) => {
                await api.cancelJob(id);
                await refreshQueue();
              }}
              onRemove={async (id) => {
                await api.removeJob(id);
                await refreshQueue();
              }}
              onClear={async () => {
                await api.clearQueue();
                await refreshQueue();
              }}
              onOpenPath={(p) => void api.openInExplorer(p)}
              onSendToForge={(paths) => void handleSendToForge(paths)}
              onSendToEnhance={(paths) => void handleSendToEnhance(paths)}
            />
          )}
        </div>

        <footer className="h-7 shrink-0 px-5 border-t border-[var(--wm-border)] bg-[var(--wm-topbar)] flex items-center justify-center select-none">
          <span className="text-[11px] tracking-wide text-[var(--wm-text-dim)]">
            Created by{" "}
            <span className="text-[var(--wm-text-muted)] hover:text-[var(--wm-gold)] font-medium transition-colors">
              Minekcio
            </span>
          </span>
        </footer>

        <ToolsModal
          open={toolsModalOpen}
          onClose={() => setToolsModalOpen(false)}
          tools={tools}
          config={config}
          onRefreshTools={() => void refreshTools(false)}
          onConfigUpdated={(cfg) => setConfig(cfg)}
          onModelsChanged={() => setModelsRefreshKey((n) => n + 1)}
          onPreviewIntro={handlePreviewIntro}
        />

        <GuideModal
          open={guideOpen}
          initialTab={activeTab}
          onClose={() => setGuideOpen(false)}
        />

        {showIntro && (
          <WolfIntroOverlay
            key={introRunKey}
            theme={theme}
            appName="WolfMedia"
            appVersion={`v${appVersion}`}
            onComplete={handleIntroComplete}
          />
        )}

        {osDragActive && (
          <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[3px] flex items-center justify-center p-8 pointer-events-none">
            <div className="px-10 py-8 rounded-[12px] wolf-popover border-2 border-dashed border-[var(--wm-gold)] flex flex-col items-center gap-3 text-center shadow-[0_20px_60px_rgba(0,0,0,0.85)]">
              <div className="w-12 h-12 rounded-[10px] bg-[var(--wm-accent-soft)] border border-[var(--wm-accent-border)] flex items-center justify-center">
                <Upload className="w-6 h-6 text-[var(--wm-gold)]" />
              </div>
              <p className="text-[16px] font-semibold text-[var(--wm-text)]">
                {lang === "pl"
                  ? activeTab === "enhance"
                    ? "Upuść pliki lub foldery do Ulepszania (AI)"
                    : "Upuść pliki lub foldery do Konwersji"
                  : activeTab === "enhance"
                    ? "Drop files or folders into Enhance (AI)"
                    : "Drop files or folders into Convert"}
              </p>
              <p className="text-[12px] text-[var(--wm-text-muted)]">
                PNG, JPG, WebP, AVIF, HEIC · MP4, MKV, MOV, WebM · MP3, WAV, FLAC, OGG
              </p>
            </div>
          </div>
        )}

        <InputContextMenu />
      </div>
    </I18nProvider>
  );
}
