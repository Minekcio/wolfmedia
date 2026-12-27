import { useEffect, useState } from "react";
import { X, Download, RefreshCw, CheckCircle2, AlertTriangle, FolderOpen, ShieldCheck, Trash2, Sparkles, Play } from "lucide-react";
import { useI18n } from "../i18n";
import { api, pickNativeOutputDir } from "../api/client";
import { ThemedSelect } from "./ThemedSelect";
import type { AppConfig, EnhanceModel, ToolsStatus } from "../types/api";

interface ToolsModalProps {
  open: boolean;
  onClose: () => void;
  tools: ToolsStatus | null;
  config: AppConfig | null;
  onRefreshTools: () => void;
  onConfigUpdated: (cfg: AppConfig) => void;
  onModelsChanged?: () => void;
  onPreviewIntro?: () => void;
}

export function ToolsModal({
  open,
  onClose,
  tools,
  config,
  onRefreshTools,
  onConfigUpdated,
  onModelsChanged,
  onPreviewIntro,
}: ToolsModalProps) {
  const { t } = useI18n();
  const [outputDir, setOutputDir] = useState(config?.output_dir || "");
  const [overwrite, setOverwrite] = useState(Boolean(config?.overwrite_existing));
  const [stripExif, setStripExif] = useState(Boolean(config?.strip_exif_default ?? true));
  const [introAlways, setIntroAlways] = useState(Boolean(config?.intro_always_show));
  const [autoUpdateYtdlp, setAutoUpdateYtdlp] = useState(Boolean(config?.auto_update_ytdlp ?? true));
  const [maxConcurrent, setMaxConcurrent] = useState<number>(config?.max_concurrent_jobs ?? 2);
  const [savedFlag, setSavedFlag] = useState(false);
  const [busyMsg, setBusyMsg] = useState("");
  const [aiModels, setAiModels] = useState<EnhanceModel[]>([]);
  const [confirmModel, setConfirmModel] = useState<EnhanceModel | null>(null);
  const [deletingModel, setDeletingModel] = useState(false);

  useEffect(() => {
    if (config) {
      setOutputDir(config.output_dir || "");
      setOverwrite(Boolean(config.overwrite_existing));
      setStripExif(Boolean(config.strip_exif_default));
      setIntroAlways(Boolean(config.intro_always_show));
      setAutoUpdateYtdlp(Boolean(config.auto_update_ytdlp ?? true));
      setMaxConcurrent(config.max_concurrent_jobs || 2);
    }
  }, [config]);

  useEffect(() => {
    if (!open) return;
    onRefreshTools();
    void api
      .getEnhanceModels()
      .then((res) => setAiModels(res.models))
      .catch(() => {});
    if (!config) {
      void api
        .getConfig()
        .then((cfg) => onConfigUpdated(cfg))
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleConfirmDeleteModel = async () => {
    if (!confirmModel) return;
    setDeletingModel(true);
    try {
      await api.removeEnhanceModel(confirmModel.id);
      const res = await api.getEnhanceModels();
      setAiModels(res.models);
      onModelsChanged?.();
      setConfirmModel(null);
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingModel(false);
    }
  };

  if (!open) return null;

  const handleInstall = async (targets: string[]) => {
    setBusyMsg("");
    try {
      await api.installTools(targets);
      onRefreshTools();
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSave = async () => {
    const updated = await api.updateConfig({
      output_dir: outputDir,
      overwrite_existing: overwrite,
      strip_exif_default: stripExif,
      intro_always_show: introAlways,
      auto_update_ytdlp: autoUpdateYtdlp,
      max_concurrent_jobs: maxConcurrent,
    });
    onConfigUpdated(updated);
    setSavedFlag(true);
    setTimeout(() => setSavedFlag(false), 1800);
  };

  const handleBrowse = async () => {
    const picked = await pickNativeOutputDir();
    if (picked) setOutputDir(picked);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-[10px] wolf-popover overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--wm-border)] bg-[var(--wm-panel)] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[var(--wm-gold)]" />
            <h3 className="text-[14.5px] font-semibold text-[var(--wm-text)]">{t.toolsModal.title}</h3>
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 rounded-[5px] hover:bg-white/[0.08] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-6 max-h-[78vh] overflow-y-auto">
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <span className="wolf-section-label">{t.toolsModal.enginesSection}</span>
                <p className="text-[11.5px] text-[var(--wm-text-dim)] mt-1">{t.toolsModal.enginesHint}</p>
              </div>
              {tools?.toolsDir && (
                <button
                  onClick={() => api.openInExplorer(tools.toolsDir)}
                  className="h-8 px-2.5 rounded-[6px] wolf-btn-secondary text-[11.5px] font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
                  {t.toolsModal.openToolsDir}
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              {[
                { key: "ytdlp", label: "yt-dlp", info: tools?.ytdlp },
                { key: "ffmpeg", label: "FFmpeg + FFprobe", info: tools?.ffmpeg },
              ].map((row) => (
                <div
                  key={row.key}
                  className="p-3.5 rounded-[8px] wolf-card space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[13px] text-[var(--wm-text)]">{row.label}</span>
                    {!tools ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--wm-text-muted)]">
                        {t.toolsModal.checking}
                      </span>
                    ) : row.info?.installed ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {t.toolsModal.installed}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-300">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        {t.toolsModal.missing}
                      </span>
                    )}
                  </div>
                  <p className="font-tech text-[10.5px] text-[var(--wm-text-muted)] truncate" title={row.info?.version || row.info?.path}>
                    {row.info?.version || row.info?.path || "Data/tools/"}
                  </p>
                </div>
              ))}
            </div>

            {tools?.install?.active && (
              <div className="p-3 rounded-[8px] wolf-card !border-[var(--wm-gold-border)] space-y-2">
                <div className="flex justify-between text-[12px]">
                  <span className="text-[var(--wm-gold)] font-medium">{tools.install.message}</span>
                  <span className="font-tech text-[var(--wm-text)] font-semibold">{Math.round(tools.install.progress)}%</span>
                </div>
                <div className="w-full h-[4px] wolf-progress-track">
                  <div
                    className="h-full bg-gradient-to-r from-[var(--wm-accent)] to-[var(--wm-gold)] transition-all"
                    style={{ width: `${tools.install.progress}%` }}
                  />
                </div>
              </div>
            )}

            {(tools?.install?.error || busyMsg) && (
              <p className="text-[12px] text-rose-200 bg-rose-500/10 border border-rose-500/25 rounded-[6px] px-3 py-2 break-words">
                {tools?.install?.error || busyMsg}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                disabled={Boolean(tools?.install?.active)}
                onClick={() => handleInstall(["ytdlp", "ffmpeg"])}
                className="h-9 px-4 rounded-[6px] wolf-btn-primary disabled:opacity-45 text-[12.5px] font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {t.toolsModal.installAll}
              </button>
              <button
                disabled={Boolean(tools?.install?.active)}
                onClick={() => handleInstall(["ytdlp"])}
                className="h-9 px-4 rounded-[6px] wolf-btn-secondary disabled:opacity-45 text-[12.5px] font-medium inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
                {t.toolsModal.updateYtdlp}
              </button>
            </div>
          </section>

          <section className="space-y-3.5 pt-2">
            <span className="wolf-section-label">{t.toolsModal.settingsSection}</span>

            <div className="space-y-1.5">
              <label className="text-[11.5px] text-[var(--wm-text-muted)] block">{t.toolsModal.defaultOutput}</label>
              <div className="flex gap-2">
                <input
                  value={outputDir}
                  onChange={(e) => setOutputDir(e.target.value)}
                  className="flex-1 h-9 px-3 rounded-[6px] wolf-input text-[12px]"
                />
                <button
                  onClick={handleBrowse}
                  className="h-9 px-3.5 rounded-[6px] wolf-btn-secondary text-[12px] font-medium cursor-pointer"
                >
                  {t.toolsModal.browse}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11.5px] text-[var(--wm-text-muted)] block">{t.toolsModal.concurrentJobs}</label>
              <ThemedSelect
                value={String(maxConcurrent)}
                onChange={(v) => setMaxConcurrent(Math.max(1, Math.min(4, Number(v) || 2)))}
                options={[
                  { value: "1", label: t.toolsModal.concurrentOpt1 },
                  { value: "2", label: t.toolsModal.concurrentOpt2 },
                  { value: "3", label: t.toolsModal.concurrentOpt3 },
                  { value: "4", label: t.toolsModal.concurrentOpt4 },
                ]}
              />
              <p className="text-[11px] text-[var(--wm-text-dim)] leading-snug">
                {t.toolsModal.concurrentHint}
              </p>
            </div>

            <div className="space-y-2.5 pt-0.5">
              <label className="flex items-center gap-2.5 text-[12.5px] text-[var(--wm-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={overwrite}
                  onChange={(e) => setOverwrite(e.target.checked)}
                />
                {t.toolsModal.overwrite}
              </label>

              <label className="flex items-center gap-2.5 text-[12.5px] text-[var(--wm-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={stripExif}
                  onChange={(e) => setStripExif(e.target.checked)}
                />
                {t.toolsModal.stripExifDefault}
              </label>

              <div className="pt-1 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2.5 text-[12.5px] text-[var(--wm-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={introAlways}
                      onChange={(e) => setIntroAlways(e.target.checked)}
                    />
                    {t.toolsModal.showIntroAlways}
                  </label>
                  {onPreviewIntro && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onPreviewIntro();
                      }}
                      className="h-7 px-2.5 rounded-[5px] wolf-btn-secondary text-[11px] font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <Play className="w-3 h-3 text-[var(--wm-gold)]" />
                      {t.toolsModal.previewIntroBtn}
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-[var(--wm-text-dim)] pl-6 leading-snug">
                  {t.toolsModal.showIntroHint}
                </p>
              </div>

              <div className="pt-1 space-y-1">
                <label className="flex items-center gap-2.5 text-[12.5px] text-[var(--wm-text)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoUpdateYtdlp}
                    onChange={(e) => setAutoUpdateYtdlp(e.target.checked)}
                  />
                  {t.toolsModal.autoUpdateYtdlp}
                </label>
                <p className="text-[11px] text-[var(--wm-text-dim)] pl-6 leading-snug">
                  {t.toolsModal.autoUpdateYtdlpHint}
                </p>
              </div>
            </div>
          </section>

          {aiModels.length > 0 && (
            <section className="space-y-2.5 pt-2">
              <div>
                <span className="wolf-section-label">{t.toolsModal.aiModelsSection}</span>
                <p className="text-[11.5px] text-[var(--wm-text-dim)] mt-1">{t.toolsModal.aiModelsHint}</p>
              </div>
              <div className="space-y-1.5">
                {aiModels.map((m) => {
                  const mbDisk = m.diskBytes > 0 ? `${(m.diskBytes / (1024 * 1024)).toFixed(1)} MB` : `~${m.sizeMb} MB`;
                  return (
                    <div
                      key={m.id}
                      className="px-3 py-2.5 rounded-[7px] wolf-card flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Sparkles className="w-3.5 h-3.5 text-[var(--wm-gold)] shrink-0" />
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-medium text-[var(--wm-text)] truncate">{m.name}</p>
                          <p className="font-tech text-[10.5px] text-[var(--wm-text-muted)]">
                            {m.installed ? `${t.enhance.installed} · ${mbDisk}` : `${t.enhance.notInstalled} · ~${m.sizeMb} MB`}
                          </p>
                        </div>
                      </div>
                      {m.installed && (
                        <button
                          type="button"
                          onClick={() => setConfirmModel(m)}
                          className="h-7 px-2.5 rounded-[5px] bg-rose-500/12 hover:bg-rose-500/24 border border-rose-500/30 text-rose-200 text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          {t.toolsModal.removeModelBtn}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[var(--wm-border)] bg-[var(--wm-panel)] flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="h-9 px-4 rounded-[6px] wolf-btn-secondary text-[12.5px] font-medium cursor-pointer"
          >
            {t.toolsModal.close}
          </button>
          <button
            onClick={handleSave}
            className="h-9 px-4 rounded-[6px] wolf-btn-primary text-[12.5px] font-semibold cursor-pointer"
          >
            {savedFlag ? t.toolsModal.saved : t.toolsModal.saveSettings}
          </button>
        </div>
      </div>

      {confirmModel && (
        <div
          className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !deletingModel) setConfirmModel(null);
          }}
        >
          <div className="w-full max-w-md rounded-[10px] wolf-popover p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-[7px] bg-rose-500/15 border border-rose-500/30 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4 text-rose-300" />
              </div>
              <div className="min-w-0 space-y-1">
                <h4 className="text-[14px] font-semibold text-[var(--wm-text)]">
                  {t.toolsModal.confirmRemoveTitle}
                </h4>
                <p className="text-[12px] font-medium text-[var(--wm-gold)] truncate">{confirmModel.name}</p>
                <p className="text-[12px] text-[var(--wm-text-muted)] leading-relaxed pt-0.5">
                  {t.toolsModal.confirmRemoveBody}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deletingModel}
                onClick={() => setConfirmModel(null)}
                className="h-8 px-3.5 rounded-[6px] wolf-btn-secondary text-[12px] font-medium cursor-pointer"
              >
                {t.toolsModal.confirmRemoveCancel}
              </button>
              <button
                type="button"
                disabled={deletingModel}
                onClick={() => void handleConfirmDeleteModel()}
                className="h-8 px-3.5 rounded-[6px] bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t.toolsModal.confirmRemoveYes}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
