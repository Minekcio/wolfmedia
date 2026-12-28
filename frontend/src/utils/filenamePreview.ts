/** Batch filename preview renderer (mirrors backend core/naming.py) & trim timestamp helpers. */

const MODE_TAGS: Record<string, string> = {
  target_mb: "compressed",
  trim: "trim",
  webm: "webm",
  gif: "gif",
  extract_audio: "audio",
  normalize_audio: "norm",
};

export type NamingModeId = "original" | "numbered" | "sequence" | "folder_seq" | "date_name" | "custom";

export function detectNamingMode(pattern: string): { mode: NamingModeId; prefix: string } {
  const clean = (pattern || "{name}").trim();
  if (clean === "{name}") return { mode: "original", prefix: "item" };
  if (clean === "{name}_{index}") return { mode: "numbered", prefix: "item" };
  if (clean === "{folder}_{index}") return { mode: "folder_seq", prefix: "item" };
  if (clean === "{date}_{name}") return { mode: "date_name", prefix: "item" };
  const seqMatch = /^([^{}]+)_\{index\}$/.exec(clean);
  if (seqMatch) {
    return { mode: "sequence", prefix: seqMatch[1] };
  }
  return { mode: "custom", prefix: "item" };
}

export function extractStemAndFolder(filePath: string | undefined, fallbackStem: string): {
  stem: string;
  folder: string;
} {
  if (!filePath) return { stem: fallbackStem, folder: "folder" };
  const norm = filePath.replace(/\\/g, "/");
  const parts = norm.split("/").filter(Boolean);
  const fileName = parts[parts.length - 1] || fallbackStem;
  const folder = parts.length >= 2 ? parts[parts.length - 2] : "folder";
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  return { stem, folder };
}

export function renderPreviewFilename(opts: {
  stem: string;
  folder: string;
  ext: string;
  index: number;
  total: number;
  pattern: string;
  startIndex: number;
  mode?: string;
  dims?: string;
}): string {
  const cleanExt = opts.ext.replace(/^\./, "").toLowerCase() || "out";
  let tpl = (opts.pattern || "").trim() || "{name}";
  const start = Number.isFinite(opts.startIndex) && opts.startIndex >= 0 ? Math.floor(opts.startIndex) : 1;
  const seqNum = start + Math.max(0, opts.index);
  const maxNum = start + Math.max(0, opts.total - 1);
  const padWidth = Math.max(3, String(maxNum).length);
  const idxPadded = String(seqNum).padStart(padWidth, "0");

  const hasUnique = tpl.includes("{name}") || tpl.includes("{index}") || tpl.includes("{n}");
  if (opts.total > 1 && !hasUnique) {
    tpl = `${tpl}_{index}`;
  }

  const today = new Date().toISOString().slice(0, 10);
  const modeTag = (opts.mode && MODE_TAGS[opts.mode]) || opts.mode || cleanExt;
  const dims = opts.dims || "1920x1080";
  const [wStr = "1920", hStr = "1080"] = dims.split("x");

  let rendered = tpl
    .replaceAll("{name}", opts.stem)
    .replaceAll("{index}", idxPadded)
    .replaceAll("{n}", String(seqNum))
    .replaceAll("{folder}", opts.folder)
    .replaceAll("{date}", today)
    .replaceAll("{ext}", cleanExt)
    .replaceAll("{mode}", modeTag)
    .replaceAll("{dims}", dims)
    .replaceAll("{w}", wStr)
    .replaceAll("{h}", hStr)
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/^[\s_.-]+|[\s_.-]+$/g, "");

  if (!rendered) {
    rendered = opts.total > 1 ? `${opts.stem}_${idxPadded}` : opts.stem;
  }
  return `${rendered}.${cleanExt}`;
}

export function parseTimestampSeconds(ts: string): number | null {
  const text = ts.trim().replace(",", ".");
  if (!text) return null;
  const parts = text.split(":");
  if (parts.length > 3 || parts.some((p) => p.trim() === "")) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (nums.length === 1) return nums[0];
  if (nums.length === 2) return nums[0] * 60 + nums[1];
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

export function isTrimRangeInvalid(start: string, end: string): boolean {
  const s = start.trim();
  const e = end.trim();
  const sSec = s ? parseTimestampSeconds(s) : null;
  const eSec = e ? parseTimestampSeconds(e) : null;
  if (s && sSec === null) return true;
  if (e && eSec === null) return true;
  if (sSec !== null && eSec !== null) return eSec <= sSec;
  return false;
}
