export const PORT_RANGE = [47821, 47822, 47823, 47824, 47825];
export const STASH_FORMAT = "wolfmedia-stash";
export const STASH_VERSION = 1;
export const MAX_STASH_ITEMS = 500;
export const MAX_URL_LENGTH = 2048;

export const STORAGE_KEYS = {
  SETTINGS: "wm_settings_v1",
  STASH: "wm_stash_v1",
};

export const DEFAULT_SETTINGS = {
  token: "",
  lastPort: 47821,
  theme: "crimson-wheat",
  lang: "en",
  syncTheme: true,
  extAutoBatch: true,
  defaultAction: "queue", // "queue" | "inspect"
  selectedPreset: "best",
  selectedCustomPresetId: "",
};

const THEME_ICON_PREFIX = {
  "crimson-wheat": "crimson",
  "wms-amber": "amber",
  "midnight-violet": "violet",
};

const THEME_BADGE_BG = {
  "crimson-wheat": "#d64559",
  "wms-amber": "#e69a3c",
  "midnight-violet": "#8b5cf6",
};

export function normalizeTheme(raw) {
  if (raw === "wms-amber" || raw === "midnight-violet") return raw;
  return "crimson-wheat";
}

const BLOCKED_LOOPBACK_HOSTS = new Set(["localhost", "0.0.0.0", "::1", "[::1]"]);

export function validateHttpUrl(raw) {
  if (typeof raw !== "string") return null;
  const url = raw.trim();
  if (!url || url.length > MAX_URL_LENGTH) return null;
  if (url.startsWith("-") || url.startsWith("\\\\") || url.startsWith("//")) return null;
  if (/[\x00-\x1f\x7f\s]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = (parsed.hostname || "").toLowerCase();
    if (!host || host.startsWith("-")) return null;
    if (BLOCKED_LOOPBACK_HOSTS.has(host) || host.startsWith("127.") || host.endsWith(".localhost")) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

const PRESET_ALIASES = {
  mp3: "audio_mp3",
  flac: "audio_flac",
  wav: "audio_wav",
  discord_25: "discord_20",
};

export async function loadSettings() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  const raw = res?.[STORAGE_KEYS.SETTINGS];
  const merged = {
    ...DEFAULT_SETTINGS,
    ...(raw && typeof raw === "object" ? raw : {}),
  };
  merged.selectedPreset = PRESET_ALIASES[merged.selectedPreset] || merged.selectedPreset;
  return merged;
}

export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  next.theme = normalizeTheme(next.theme);
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function loadStash() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.STASH);
  const list = res?.[STORAGE_KEYS.STASH];
  if (!Array.isArray(list)) return [];
  return list.filter((it) => it && typeof it.url === "string" && validateHttpUrl(it.url));
}

export async function saveStash(items) {
  const bounded = items.slice(0, MAX_STASH_ITEMS);
  await chrome.storage.local.set({ [STORAGE_KEYS.STASH]: bounded });
  return bounded;
}

export async function addToStash(rawUrl, rawTitle = "") {
  const url = validateHttpUrl(rawUrl);
  if (!url) return { added: false, reason: "invalid", items: await loadStash() };
  const items = await loadStash();
  if (items.some((it) => it.url === url)) {
    return { added: false, reason: "duplicate", items };
  }
  const entry = {
    url,
    title: String(rawTitle || "").trim().slice(0, 300),
    addedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  const next = await saveStash([entry, ...items]);
  return { added: true, reason: "", items: next };
}

export async function removeFromStash(url) {
  const items = await loadStash();
  const next = items.filter((it) => it.url !== url);
  return saveStash(next);
}

export async function clearStash() {
  return saveStash([]);
}

export async function computeItemsSha256(items) {
  const canonical = items.map((it) => ({
    addedAt: String(it.addedAt || ""),
    title: String(it.title || ""),
    url: String(it.url || ""),
  }));
  const json = JSON.stringify(canonical);
  const bytes = new TextEncoder().encode(json);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function buildStashDocument(items) {
  const normalized = [];
  for (const it of items.slice(0, MAX_STASH_ITEMS)) {
    const cleanUrl = validateHttpUrl(it?.url);
    if (!cleanUrl) continue;
    normalized.push({
      addedAt: String(it.addedAt || ""),
      title: String(it.title || "").trim().slice(0, 300),
      url: cleanUrl,
    });
  }
  const sha256 = await computeItemsSha256(normalized);
  return {
    format: STASH_FORMAT,
    version: STASH_VERSION,
    exportedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    sha256,
    items: normalized,
  };
}

export async function updateActionBadgeAndIcon(stashCount, theme) {
  const norm = normalizeTheme(theme);
  const prefix = THEME_ICON_PREFIX[norm] || "crimson";
  try {
    await chrome.action.setIcon({
      path: {
        16: `icons/${prefix}-16.png`,
        32: `icons/${prefix}-32.png`,
        48: `icons/${prefix}-48.png`,
        128: `icons/${prefix}-128.png`,
      },
    });
  } catch {
    // ignore icon update failures on restricted contexts
  }

  try {
    const count = Math.max(0, Number(stashCount) || 0);
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
    if (count > 0) {
      await chrome.action.setBadgeBackgroundColor({
        color: THEME_BADGE_BG[norm] || "#d64559",
      });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({
          color: norm === "wms-amber" ? "#140c06" : "#ffffff",
        });
      }
    }
  } catch {
    // ignore badge errors
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 180) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function probeWolfMedia(token, preferredPort = 47821) {
  if (!token || !token.trim()) {
    return { online: false, authError: false, port: preferredPort, info: null };
  }

  const orderedPorts = [
    preferredPort,
    ...PORT_RANGE.filter((p) => p !== preferredPort),
  ].filter((p) => Number.isInteger(p) && p >= 1024 && p <= 65535);

  let sawAuthError = false;
  let authPort = preferredPort;

  for (const port of orderedPorts) {
    try {
      const resp = await fetchWithTimeout(
        `http://127.0.0.1:${port}/api/ext/ping`,
        {
          method: "GET",
          headers: { "X-WolfMedia-Token": token.trim() },
          cache: "no-store",
        },
        160
      );
      if (resp.ok) {
        const info = await resp.json();
        if (info && info.ok && info.appName === "WolfMedia") {
          return { online: true, authError: false, port, info };
        }
      } else if (resp.status === 401 || resp.status === 403) {
        sawAuthError = true;
        authPort = port;
      }
    } catch {
      // Port not listening or timed out - try next candidate
    }
  }

  return { online: false, authError: sawAuthError, port: authPort, info: null };
}

export async function fetchPresets(port, token) {
  const resp = await fetchWithTimeout(
    `http://127.0.0.1:${port}/api/ext/presets`,
    {
      method: "GET",
      headers: { "X-WolfMedia-Token": token.trim() },
      cache: "no-store",
    },
    1500
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function sendToInspector(port, token, items) {
  const resp = await fetchWithTimeout(
    `http://127.0.0.1:${port}/api/ext/inspect`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-WolfMedia-Token": token.trim(),
      },
      body: JSON.stringify({ items }),
    },
    2500
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

export async function sendToQueue(port, token, items, preset, customPresetId = "") {
  const resp = await fetchWithTimeout(
    `http://127.0.0.1:${port}/api/ext/queue`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-WolfMedia-Token": token.trim(),
      },
      body: JSON.stringify({
        items,
        preset: preset || "best",
        customPresetId: customPresetId || "",
      }),
    },
    3500
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

export async function setDesktopTheme(port, token, theme) {
  const resp = await fetchWithTimeout(
    `http://127.0.0.1:${port}/api/ext/theme`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-WolfMedia-Token": token.trim(),
      },
      body: JSON.stringify({ theme: normalizeTheme(theme) }),
    },
    1200
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

export async function setDesktopPrefs(port, token, prefs) {
  const resp = await fetchWithTimeout(
    `http://127.0.0.1:${port}/api/ext/prefs`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-WolfMedia-Token": token.trim(),
      },
      body: JSON.stringify(prefs),
    },
    1200
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}
