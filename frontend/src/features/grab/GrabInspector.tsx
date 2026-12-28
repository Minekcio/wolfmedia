import { useState } from "react";
import {
  Scissors,
  Cookie,
  Film,
  Image as ImageIcon,
  Music,
  Sparkles,
  FolderOpen,
  FileKey2,
  SlidersHorizontal,
  BookmarkPlus,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { ThemedSelect } from "../../components/ThemedSelect";
import { TrimRangeSlider } from "../../components/TrimRangeSlider";
import { DEFAULT_GRAB_ADVANCED, estimateDownloadSize } from "../../utils/sizeEstimator";
import type {
  BrowserOption,
  GrabAdvancedOptions,
  GrabInspectResult,
  UserPreset,
} from "../../types/api";

const PRESETS = [
  { id: "best", labelKey: "presetBest", icon: Film },
  { id: "gif", labelKey: "presetGif", icon: ImageIcon },
  { id: "webp", labelKey: "presetWebp", icon: ImageIcon },
  { id: "discord_10", labelKey: "presetDiscord10", icon: Sparkles },
  { id: "discord_20", labelKey: "presetDiscord20", icon: Sparkles },
  { id: "discord_50", labelKey: "presetDiscord50", icon: Sparkles },
  { id: "audio_mp3", labelKey: "presetMp3", icon: Music },
  { id: "audio_flac", labelKey: "presetFlac", icon: Music },
  { id: "audio_wav", labelKey: "presetWav", icon: Music },
] as const;

const MAX_CUSTOM_GRID_PRESETS = 6;

interface GrabInspectorProps {
  preset: string;
  activeCustomPresetId: string;
  formatSelector: string;
  activeInfo: GrabInspectResult | null;
  advanced: GrabAdvancedOptions;
  customPresets: UserPreset[];
  trimEnabled: boolean;
  trimStart: string;
  trimEnd: string;
  sponsorblock: boolean;
  subtitles: boolean;
  stripMetadata: boolean;
  cookiesBrowser: string;
  cookiesFile: string;
  browsers: BrowserOption[];
  outputDir: string;
  defaultOutputDir: string;
  onChangePreset: (id: string) => void;
  onChangeAdvanced: (next: GrabAdvancedOptions) => void;
  onSaveGrabPreset: (name: string) => Promise<void>;
  onApplyGrabPreset: (preset: UserPreset) => void;
  onDeleteGrabPreset: (id: string) => Promise<void>;
  onChangeTrimEnabled: (v: boolean) => void;
  onChangeTrimStart: (v: string) => void;
  onChangeTrimEnd: (v: string) => void;
  onResetTrim: () => void;
  onChangeSponsorblock: (v: boolean) => void;
  onChangeSubtitles: (v: boolean) => void;
  onChangeStripMetadata: (v: boolean) => void;
  onChangeCookiesMode: (v: string) => void;
  onChangeCookiesFile: (v: string) => void;
  onPickCookiesFile: () => void;
  onChangeOutputDir: (v: string) => void;
  onBrowseOutput: () => void;
}

export function GrabInspector({
  preset,
  activeCustomPresetId,
  formatSelector,
  activeInfo,
  advanced,
  customPresets,
  trimEnabled,
  trimStart,
  trimEnd,
  sponsorblock,
  subtitles,
  stripMetadata,
  cookiesBrowser,
  cookiesFile,
  browsers,
  outputDir,
  defaultOutputDir,
  onChangePreset,
  onChangeAdvanced,
  onSaveGrabPreset,
  onApplyGrabPreset,
  onDeleteGrabPreset,
  onChangeTrimEnabled,
  onChangeTrimStart,
  onChangeTrimEnd,
  onResetTrim,
  onChangeSponsorblock,
  onChangeSubtitles,
  onChangeStripMetadata,
  onChangeCookiesMode,
  onChangeCookiesFile,
  onPickCookiesFile,
  onChangeOutputDir,
  onBrowseOutput,
}: GrabInspectorProps) {
  const { t } = useI18n();
  const [presetName, setPresetName] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  const selectedBrowserInfo = browsers.find((b) => b.id === cookiesBrowser);
  const showTileSizes = Boolean(activeInfo && activeInfo.mediaType !== "image");
  const isImageSource = Boolean(activeInfo && activeInfo.mediaType === "image");
  const isLosslessAudio = advanced.audioFormat === "flac" || advanced.audioFormat === "wav";
  const isAnimContainer = advanced.container === "gif" || advanced.container === "webp";

  const gridCustomPresets = customPresets.slice(0, MAX_CUSTOM_GRID_PRESETS);
  const overflowCustomPresets = customPresets.slice(MAX_CUSTOM_GRID_PRESETS);
  const activeOverflowPreset = overflowCustomPresets.find((p) => p.id === activeCustomPresetId);

  const handleSave = async () => {
    const clean = presetName.trim();
    if (!clean) return;
    setSavingPreset(true);
    try {
      await onSaveGrabPreset(clean);
      setPresetName("");
    } finally {
      setSavingPreset(false);
    }
  };

  return (
    <div className="lg:col-span-5 lg:border-l lg:border-[var(--wm-border)] lg:pl-7 pr-1 flex flex-col gap-5 overflow-y-auto overflow-x-hidden">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="wolf-section-label">{t.grab.presets}</span>
          <div className="p-[2px] rounded-[6px] wolf-segmented inline-flex gap-[2px] shrink-0">
            <button
              type="button"
              onClick={() => onChangeAdvanced({ ...advanced, enabled: false })}
              className={`h-6 px-2.5 rounded-[4px] text-[11px] font-semibold transition-all cursor-pointer ${
                !advanced.enabled
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              {t.grab.modeSimple}
            </button>
            <button
              type="button"
              onClick={() => onChangeAdvanced({ ...advanced, enabled: true })}
              className={`h-6 px-2.5 rounded-[4px] text-[11px] font-semibold inline-flex items-center gap-1 transition-all cursor-pointer ${
                advanced.enabled
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" />
              {t.grab.modeAdvanced}
            </button>
          </div>
        </div>

        {!advanced.enabled ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {PRESETS.map((card) => {
              const Icon = card.icon;
              const selected = !activeCustomPresetId && preset === card.id;
              const shouldEstTile =
                showTileSizes || (isImageSource && (card.id === "gif" || card.id === "webp"));
              const tileEst = shouldEstTile
                ? estimateDownloadSize({
                    info: activeInfo,
                    preset: card.id,
                    formatSelector: card.id === "best" ? formatSelector : "best",
                    trimEnabled,
                    trimStart,
                    trimEnd,
                    stripMetadata,
                  })
                : null;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onChangePreset(card.id)}
                  className={`min-h-[42px] px-2.5 py-1.5 rounded-[6px] text-left flex items-center justify-between gap-1.5 cursor-pointer ${
                    selected ? "wolf-tile-active" : "wolf-tile"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        selected ? "text-[var(--wm-gold)]" : "text-[var(--wm-text-dim)]"
                      }`}
                    />
                    <span className="text-[12px] font-medium truncate">{t.grab[card.labelKey]}</span>
                  </span>
                  {tileEst?.label && (
                    <span
                      className={`font-tech text-[9.5px] shrink-0 ${
                        selected ? "text-[var(--wm-gold)]" : "text-[var(--wm-text-dim)]"
                      }`}
                    >
                      {tileEst.label}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="p-3 rounded-[8px] wolf-card space-y-3">
            <div className="grid grid-cols-2 gap-1.5">
              {(["video", "audio"] as const).map((kind) => {
                const active = advanced.mediaKind === kind;
                const Icon = kind === "video" ? Film : Music;
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => onChangeAdvanced({ ...advanced, mediaKind: kind })}
                    className={`h-8 px-3 rounded-[6px] text-[12px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                      active ? "wolf-tile-active text-[var(--wm-gold)]" : "wolf-tile"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {kind === "video" ? t.grab.advKindVideo : t.grab.advKindAudio}
                  </button>
                );
              })}
            </div>

            {advanced.mediaKind === "video" ? (
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.grab.advContainer}
                  </label>
                  <ThemedSelect
                    compact
                    value={advanced.container}
                    onChange={(val) =>
                      onChangeAdvanced({
                        ...advanced,
                        container: val as GrabAdvancedOptions["container"],
                      })
                    }
                    options={[
                      { value: "mp4", label: "MP4" },
                      { value: "mkv", label: "MKV" },
                      { value: "webm", label: "WebM" },
                      { value: "mov", label: "MOV" },
                      { value: "avi", label: "AVI" },
                      { value: "flv", label: "FLV" },
                      { value: "gif", label: "GIF" },
                      { value: "webp", label: "WebP" },
                    ]}
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.grab.advCodec}
                  </label>
                  <ThemedSelect
                    compact
                    disabled={isAnimContainer}
                    value={isAnimContainer ? "auto" : advanced.videoCodec}
                    onChange={(val) =>
                      onChangeAdvanced({
                        ...advanced,
                        videoCodec: val as GrabAdvancedOptions["videoCodec"],
                      })
                    }
                    options={
                      isAnimContainer
                        ? [
                            {
                              value: "auto",
                              label:
                                advanced.container === "gif"
                                  ? t.grab.advCodecGif
                                  : t.grab.advCodecWebp,
                            },
                          ]
                        : [
                            { value: "auto", label: t.grab.advCodecAuto },
                            { value: "h264", label: "H.264 (AVC)" },
                            { value: "h265", label: "H.265 (HEVC)" },
                            { value: "vp9", label: "VP9" },
                            { value: "av1", label: "AV1" },
                          ]
                    }
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.grab.advMaxRes}
                  </label>
                  <ThemedSelect
                    compact
                    value={String(advanced.maxHeight)}
                    onChange={(val) =>
                      onChangeAdvanced({ ...advanced, maxHeight: Number(val) || 0 })
                    }
                    options={
                      isAnimContainer
                        ? [
                            { value: "0", label: advanced.container === "gif" ? "Auto (540px)" : "Auto (720px)" },
                            { value: "1080", label: "1080p" },
                            { value: "720", label: "720p" },
                            { value: "480", label: "480p" },
                            { value: "360", label: "360p" },
                          ]
                        : [
                            { value: "0", label: t.grab.advResAuto },
                            { value: "2160", label: "2160p (4K)" },
                            { value: "1440", label: "1440p (2K)" },
                            { value: "1080", label: "1080p" },
                            { value: "720", label: "720p" },
                            { value: "480", label: "480p" },
                          ]
                    }
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.grab.advMaxFps}
                  </label>
                  <ThemedSelect
                    compact
                    value={String(advanced.maxFps)}
                    onChange={(val) => onChangeAdvanced({ ...advanced, maxFps: Number(val) || 0 })}
                    options={
                      isAnimContainer
                        ? [
                            { value: "0", label: t.grab.advFpsAutoAnim },
                            { value: "30", label: "30 fps" },
                            { value: "24", label: "24 fps" },
                            { value: "15", label: "15 fps" },
                            { value: "12", label: "12 fps" },
                            { value: "10", label: "10 fps" },
                          ]
                        : [
                            { value: "0", label: t.grab.advFpsAuto },
                            { value: "60", label: "60 fps" },
                            { value: "48", label: "48 fps" },
                            { value: "30", label: "30 fps" },
                            { value: "24", label: "24 fps" },
                          ]
                    }
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.grab.advAudioFmt}
                  </label>
                  <ThemedSelect
                    compact
                    value={advanced.audioFormat}
                    onChange={(val) =>
                      onChangeAdvanced({
                        ...advanced,
                        audioFormat: val as GrabAdvancedOptions["audioFormat"],
                      })
                    }
                    options={[
                      { value: "mp3", label: "MP3" },
                      { value: "flac", label: "FLAC (Lossless)" },
                      { value: "wav", label: "WAV (PCM)" },
                      { value: "opus", label: "OPUS" },
                      { value: "m4a", label: "M4A (AAC)" },
                      { value: "aac", label: "AAC" },
                      { value: "vorbis", label: "OGG Vorbis" },
                    ]}
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">
                    {t.grab.advAudioBitrate}
                  </label>
                  <ThemedSelect
                    compact
                    disabled={isLosslessAudio}
                    value={isLosslessAudio ? "0" : advanced.audioBitrate}
                    onChange={(val) => onChangeAdvanced({ ...advanced, audioBitrate: val })}
                    options={[
                      { value: "0", label: isLosslessAudio ? t.forge.losslessLabel : t.grab.advBitrateBest },
                      { value: "320K", label: "320 kbps" },
                      { value: "256K", label: "256 kbps" },
                      { value: "192K", label: "192 kbps" },
                      { value: "128K", label: "128 kbps" },
                    ]}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center gap-1.5 pt-2 border-t border-[var(--wm-border)]/80">
              <input
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSave();
                }}
                placeholder={t.grab.advPresetPlaceholder}
                className="flex-1 h-8 px-2.5 rounded-[6px] wolf-input text-[11.5px]"
              />
              <button
                type="button"
                disabled={!presetName.trim() || savingPreset}
                onClick={() => void handleSave()}
                className="h-8 px-2.5 rounded-[6px] wolf-btn-secondary disabled:opacity-40 text-[var(--wm-gold)] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                {t.forge.savePreset}
              </button>
            </div>
          </div>
        )}

        {customPresets.length > 0 && (
          <div className="pt-2.5 space-y-2">
            <div className="flex items-center gap-2.5">
              <div className="h-[1px] flex-1 bg-gradient-to-r from-transparent via-[var(--wm-border-strong)] to-transparent" />
              <span className="text-[9.5px] uppercase tracking-[0.14em] font-semibold text-[var(--wm-text-dim)]">
                {t.grab.advSavedPresets}
              </span>
              <div className="h-[1px] flex-1 bg-gradient-to-r from-transparent via-[var(--wm-border-strong)] to-transparent" />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {gridCustomPresets.map((cp) => {
                const cpAdv: GrabAdvancedOptions = {
                  ...DEFAULT_GRAB_ADVANCED,
                  ...((cp.options?.advanced as Partial<GrabAdvancedOptions> | undefined) || {}),
                  enabled: true,
                };
                const selected = activeCustomPresetId === cp.id;
                const Icon = cpAdv.mediaKind === "audio" ? Music : Film;
                const tileEst = showTileSizes
                  ? estimateDownloadSize({
                      info: activeInfo,
                      preset: "best",
                      formatSelector,
                      trimEnabled,
                      trimStart,
                      trimEnd,
                      stripMetadata,
                      advanced: cpAdv,
                    })
                  : null;
                return (
                  <div
                    key={cp.id}
                    className={`group relative min-h-[42px] rounded-[6px] flex items-center cursor-pointer ${
                      selected ? "wolf-tile-active" : "wolf-tile"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onApplyGrabPreset(cp)}
                      className="flex-1 min-w-0 h-full px-2.5 py-1.5 text-left flex items-center justify-between gap-1.5 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <Icon
                          className={`w-3.5 h-3.5 shrink-0 ${
                            selected ? "text-[var(--wm-gold)]" : "text-[var(--wm-text-dim)]"
                          }`}
                        />
                        <span className="text-[12px] font-medium truncate" title={cp.name}>
                          {cp.name}
                        </span>
                      </span>
                      {tileEst?.label && (
                        <span
                          className={`font-tech text-[9.5px] shrink-0 group-hover:opacity-0 transition-opacity ${
                            selected ? "text-[var(--wm-gold)]" : "text-[var(--wm-text-dim)]"
                          }`}
                        >
                          {tileEst.label}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeleteGrabPreset(cp.id);
                      }}
                      title={t.forge.deletePreset}
                      className="absolute right-1 top-1/2 -translate-y-1/2 w-5 h-5 rounded-[4px] bg-[var(--wm-card)]/90 border border-[var(--wm-border)] text-[var(--wm-text-dim)] hover:text-rose-300 hover:border-rose-400/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>

            {overflowCustomPresets.length > 0 && (
              <div className="flex items-center gap-1.5">
                <ThemedSelect
                  compact
                  className="flex-1"
                  ariaLabel={t.grab.advMorePresets}
                  value={activeOverflowPreset?.id || "__more__"}
                  onChange={(val) => {
                    const found = overflowCustomPresets.find((p) => p.id === val);
                    if (found) onApplyGrabPreset(found);
                  }}
                  options={[
                    {
                      value: "__more__",
                      label: `${t.grab.advMorePresets} (+${overflowCustomPresets.length})`,
                    },
                    ...overflowCustomPresets.map((cp) => ({
                      value: cp.id,
                      label: cp.name,
                    })),
                  ]}
                />
                {activeOverflowPreset && (
                  <button
                    type="button"
                    onClick={() => void onDeleteGrabPreset(activeOverflowPreset.id)}
                    title={t.forge.deletePreset}
                    className="h-8 w-8 rounded-[6px] wolf-btn-secondary text-[var(--wm-text-muted)] hover:text-rose-300 flex items-center justify-center cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="pt-4 border-t border-[var(--wm-border)] space-y-3">
        <div className="flex items-center justify-between">
          <label className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[var(--wm-text)] cursor-pointer">
            <input
              type="checkbox"
              checked={trimEnabled}
              onChange={(e) => onChangeTrimEnabled(e.target.checked)}
            />
            <Scissors className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
            <span>{t.grab.trimEnable}</span>
          </label>
          {(trimStart || trimEnd) && (
            <button
              type="button"
              onClick={onResetTrim}
              className="h-6 px-2 rounded-[4px] wolf-btn-secondary text-[10.5px] font-medium cursor-pointer"
            >
              {t.grab.trimReset}
            </button>
          )}
        </div>

        {activeInfo && activeInfo.duration > 0 && activeInfo.mediaType !== "image" && (
          <TrimRangeSlider
            duration={activeInfo.duration}
            startText={trimStart}
            endText={trimEnd}
            disabled={!trimEnabled}
            clipLabel={t.forge.trimClipLen}
            onChangeStart={(ts) => {
              onChangeTrimStart(ts);
              if (!trimEnabled) onChangeTrimEnabled(true);
            }}
            onChangeEnd={(ts) => {
              onChangeTrimEnd(ts);
              if (!trimEnabled) onChangeTrimEnabled(true);
            }}
          />
        )}

        <div className={`grid grid-cols-2 gap-2.5 transition-opacity ${trimEnabled ? "opacity-100" : "opacity-45"}`}>
          <div>
            <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.grab.start}</label>
            <input
              value={trimStart}
              onChange={(e) => onChangeTrimStart(e.target.value)}
              placeholder="0:00"
              className="font-tech w-full h-9 px-3 rounded-[6px] wolf-input text-[12px]"
            />
          </div>
          <div>
            <label className="text-[11px] text-[var(--wm-text-muted)] block mb-1">{t.grab.end}</label>
            <input
              value={trimEnd}
              onChange={(e) => onChangeTrimEnd(e.target.value)}
              placeholder="1:00"
              className="font-tech w-full h-9 px-3 rounded-[6px] wolf-input text-[12px]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1">
          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] transition-colors cursor-pointer">
            <input
              type="checkbox"
              checked={sponsorblock}
              onChange={(e) => onChangeSponsorblock(e.target.checked)}
            />
            {t.grab.sponsorblock}
          </label>
          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] transition-colors cursor-pointer">
            <input
              type="checkbox"
              checked={subtitles}
              onChange={(e) => onChangeSubtitles(e.target.checked)}
            />
            {t.grab.subtitles}
          </label>
          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] transition-colors cursor-pointer">
            <input
              type="checkbox"
              checked={stripMetadata}
              onChange={(e) => onChangeStripMetadata(e.target.checked)}
            />
            {t.grab.stripMetadata}
          </label>
        </div>
      </div>

      <div className="pt-4 border-t border-[var(--wm-border)] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[var(--wm-text)]">
            <Cookie className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
            {t.grab.cookies}
          </span>
          {selectedBrowserInfo?.chromium_lock_warning && (
            <span className="text-[10.5px] text-[var(--wm-text-dim)]" title={t.grab.cookiesHint}>
              {t.grab.cookiesShortTip}
            </span>
          )}
        </div>

        <ThemedSelect
          value={cookiesBrowser}
          onChange={onChangeCookiesMode}
          options={[
            { value: "none", label: t.grab.cookiesNone },
            { value: "file", label: t.grab.cookiesFileOption },
            ...browsers.map((b) => ({
              value: b.id,
              label: b.label,
              badge: b.installed ? t.grab.detectedTag : undefined,
            })),
          ]}
        />

        {cookiesBrowser === "file" && (
          <div className="flex gap-1.5">
            <input
              value={cookiesFile}
              onChange={(e) => onChangeCookiesFile(e.target.value)}
              placeholder="cookies.txt"
              className="flex-1 h-9 px-3 rounded-[6px] wolf-input text-[12px]"
            />
            <button
              type="button"
              onClick={onPickCookiesFile}
              className="h-9 px-3 rounded-[6px] wolf-btn-secondary text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <FileKey2 className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
              {t.grab.cookiesFilePick}
            </button>
          </div>
        )}
      </div>

      <div className="pt-4 border-t border-[var(--wm-border)] space-y-2">
        <span className="wolf-section-label">{t.topbar.outputDir}</span>
        <div className="flex gap-2">
          <input
            value={outputDir || defaultOutputDir}
            onChange={(e) => onChangeOutputDir(e.target.value)}
            className="flex-1 h-9 px-3 rounded-[6px] wolf-input text-[12px]"
          />
          <button
            type="button"
            onClick={onBrowseOutput}
            className="h-9 px-3.5 rounded-[6px] wolf-btn-secondary text-[var(--wm-gold)] cursor-pointer"
            title={t.toolsModal.browse}
          >
            <FolderOpen className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
