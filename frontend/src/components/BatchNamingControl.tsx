import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { ThemedSelect } from "./ThemedSelect";
import {
  detectNamingMode,
  extractStemAndFolder,
  renderPreviewFilename,
  type NamingModeId,
} from "../utils/filenamePreview";

interface BatchNamingControlProps {
  kind: "image" | "media";
  pattern: string;
  startIndex: number;
  outputExt: string;
  actionMode?: string;
  samplePaths: string[];
  onChange: (next: { namePattern: string; startIndex: number }) => void;
}

export function BatchNamingControl({
  kind,
  pattern,
  startIndex,
  outputExt,
  actionMode,
  samplePaths,
  onChange,
}: BatchNamingControlProps) {
  const { t } = useI18n();
  const detected = detectNamingMode(pattern);
  const [mode, setMode] = useState<NamingModeId>(detected.mode);
  const [seqPrefix, setSeqPrefix] = useState(
    detected.mode === "sequence" ? detected.prefix : kind === "image" ? "image" : "clip",
  );

  useEffect(() => {
    const next = detectNamingMode(pattern);
    setMode(next.mode);
    if (next.mode === "sequence") {
      setSeqPrefix(next.prefix);
    }
  }, [pattern]);

  const handleModeChange = (nextMode: NamingModeId) => {
    setMode(nextMode);
    if (nextMode === "original") {
      onChange({ namePattern: "{name}", startIndex });
    } else if (nextMode === "numbered") {
      onChange({ namePattern: "{name}_{index}", startIndex });
    } else if (nextMode === "sequence") {
      const cleanPrefix = seqPrefix.trim() || (kind === "image" ? "image" : "clip");
      onChange({ namePattern: `${cleanPrefix}_{index}`, startIndex });
    } else if (nextMode === "folder_seq") {
      onChange({ namePattern: "{folder}_{index}", startIndex });
    } else if (nextMode === "date_name") {
      onChange({ namePattern: "{date}_{name}", startIndex });
    }
  };

  const handlePrefixChange = (nextPrefix: string) => {
    setSeqPrefix(nextPrefix);
    const clean = nextPrefix.trim() || (kind === "image" ? "image" : "clip");
    onChange({ namePattern: `${clean}_{index}`, startIndex });
  };

  const insertToken = (tok: string) => {
    const base = pattern.trim();
    const sep = base && !base.endsWith("_") && !base.endsWith("-") ? "_" : "";
    onChange({ namePattern: `${base}${sep}${tok}`, startIndex });
  };

  const totalCount = Math.max(1, samplePaths.length);
  const firstSample = extractStemAndFolder(samplePaths[0], kind === "image" ? "photo" : "clip");
  const secondSample =
    samplePaths.length >= 2
      ? extractStemAndFolder(samplePaths[1], kind === "image" ? "photo_2" : "clip_2")
      : null;

  const previewFirst = renderPreviewFilename({
    stem: firstSample.stem,
    folder: firstSample.folder,
    ext: outputExt,
    index: 0,
    total: totalCount,
    pattern,
    startIndex,
    mode: actionMode,
  });

  const previewSecond =
    secondSample
      ? renderPreviewFilename({
          stem: secondSample.stem,
          folder: secondSample.folder,
          ext: outputExt,
          index: 1,
          total: totalCount,
          pattern,
          startIndex,
          mode: actionMode,
        })
      : null;

  const showStartIndex =
    mode === "numbered" ||
    mode === "sequence" ||
    mode === "folder_seq" ||
    (mode === "custom" && (pattern.includes("{index}") || pattern.includes("{n}")));

  const customTokens =
    kind === "image"
      ? ["{name}", "{index}", "{folder}", "{date}", "{dims}"]
      : ["{name}", "{index}", "{folder}", "{date}", "{mode}"];

  return (
    <div className="space-y-2">
      <label className="text-[11px] text-[var(--wm-text-muted)] block">{t.forge.namePattern}</label>
      <ThemedSelect
        value={mode}
        onChange={(v) => handleModeChange(v as NamingModeId)}
        options={[
          { value: "original", label: t.forge.nameModeOriginal },
          { value: "numbered", label: t.forge.nameModeNumbered },
          { value: "sequence", label: t.forge.nameModeSequence },
          { value: "folder_seq", label: t.forge.nameModeFolderSeq },
          { value: "date_name", label: t.forge.nameModeDate },
          { value: "custom", label: t.forge.nameModeCustom },
        ]}
      />

      {mode === "sequence" && (
        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2">
            <label className="text-[10.5px] text-[var(--wm-text-dim)] block mb-1">{t.forge.namePrefix}</label>
            <input
              value={seqPrefix}
              onChange={(e) => handlePrefixChange(e.target.value)}
              placeholder={kind === "image" ? "image" : "clip"}
              className="font-tech w-full h-8 px-2.5 rounded-[6px] wolf-input text-[11.5px]"
            />
          </div>
          <div>
            <label className="text-[10.5px] text-[var(--wm-text-dim)] block mb-1">{t.forge.nameStartAt}</label>
            <input
              type="number"
              min={0}
              max={99999}
              value={startIndex}
              onChange={(e) => onChange({ namePattern: pattern, startIndex: Math.max(0, Number(e.target.value) || 0) })}
              className="font-tech w-full h-8 px-2 rounded-[6px] wolf-input text-[11.5px]"
            />
          </div>
        </div>
      )}

      {mode !== "sequence" && showStartIndex && (
        <div className="flex items-center justify-between gap-2">
          <label className="text-[10.5px] text-[var(--wm-text-dim)]">{t.forge.nameStartAt}</label>
          <input
            type="number"
            min={0}
            max={99999}
            value={startIndex}
            onChange={(e) => onChange({ namePattern: pattern, startIndex: Math.max(0, Number(e.target.value) || 0) })}
            className="font-tech w-20 h-8 px-2 rounded-[6px] wolf-input text-[11.5px]"
          />
        </div>
      )}

      {mode === "custom" && (
        <div className="space-y-1.5">
          <input
            value={pattern}
            onChange={(e) => onChange({ namePattern: e.target.value, startIndex })}
            placeholder="{name}_{index}"
            className="font-tech w-full h-8 px-2.5 rounded-[6px] wolf-input text-[11.5px]"
          />
          <div className="flex flex-wrap gap-1">
            {customTokens.map((tok) => (
              <button
                key={tok}
                type="button"
                onClick={() => insertToken(tok)}
                className="font-tech px-1.5 py-0.5 rounded-[4px] bg-[var(--wm-card-2)] hover:bg-[var(--wm-accent-soft)] border border-[var(--wm-border)] hover:border-[var(--wm-accent-border)] text-[10px] text-[var(--wm-text-muted)] hover:text-[var(--wm-gold)] transition-colors cursor-pointer"
              >
                {tok}
              </button>
            ))}
          </div>
        </div>
      )}

      <p
        className="font-tech text-[10.5px] text-[var(--wm-gold)]/90 truncate"
        title={previewSecond ? `${previewFirst}, ${previewSecond}` : previewFirst}
      >
        → {previewFirst}
        {previewSecond ? `, ${previewSecond}${samplePaths.length > 2 ? "…" : ""}` : ""}
      </p>
    </div>
  );
}
