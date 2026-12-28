import { getDict } from "./lib/i18n.js";
import {
  addToStash,
  buildStashDocument,
  clearStash,
  fetchPresets,
  loadSettings,
  loadStash,
  normalizeTheme,
  probeWolfMedia,
  removeFromStash,
  saveSettings,
  sendToInspector,
  sendToQueue,
  setDesktopPrefs,
  setDesktopTheme,
  updateActionBadgeAndIcon,
  validateHttpUrl,
} from "./lib/shared.js";

const SIMPLE_PRESETS = [
  { id: "best", key: "presetBest" },
  { id: "gif", key: "presetGif" },
  { id: "webp", key: "presetWebp" },
  { id: "discord_10", key: "presetDiscord10" },
  { id: "discord_20", key: "presetDiscord20" },
  { id: "discord_50", key: "presetDiscord50" },
  { id: "audio_mp3", key: "presetMp3" },
  { id: "audio_flac", key: "presetFlac" },
  { id: "audio_wav", key: "presetWav" },
];

const state = {
  settings: null,
  stash: [],
  online: false,
  authError: false,
  activePort: 47821,
  customPresets: [],
  activeTabUrl: "",
  activeTabTitle: "",
  userEditedUrl: false,
  settingsOpen: false,
  busy: false,
  themeEpoch: 0,
  lastLocalThemeAt: 0,
  prefsEpoch: 0,
  lastLocalPrefsAt: 0,
};

const els = {
  brandIcon: document.getElementById("brandIcon"),
  statusPill: document.getElementById("statusPill"),
  statusText: document.getElementById("statusText"),
  langBtn: document.getElementById("langBtn"),
  settingsBtn: document.getElementById("settingsBtn"),
  toastBar: document.getElementById("toastBar"),
  settingsView: document.getElementById("settingsView"),
  mainView: document.getElementById("mainView"),
  tokenInput: document.getElementById("tokenInput"),
  segInspector: document.getElementById("segInspector"),
  segQueue: document.getElementById("segQueue"),
  syncThemeChk: document.getElementById("syncThemeChk"),
  autoBatchChk: document.getElementById("autoBatchChk"),
  cancelSettingsBtn: document.getElementById("cancelSettingsBtn"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
  authWarnBar: document.getElementById("authWarnBar"),
  offlineNoticeBar: document.getElementById("offlineNoticeBar"),
  tabTitleEl: document.getElementById("tabTitleEl"),
  urlInput: document.getElementById("urlInput"),
  resetTabBtn: document.getElementById("resetTabBtn"),
  formatSection: document.getElementById("formatSection"),
  simplePresetGrid: document.getElementById("simplePresetGrid"),
  customPresetSection: document.getElementById("customPresetSection"),
  customPresetList: document.getElementById("customPresetList"),
  onlineActions: document.getElementById("onlineActions"),
  offlineActions: document.getElementById("offlineActions"),
  inspectBtn: document.getElementById("inspectBtn"),
  queueBtn: document.getElementById("queueBtn"),
  stashQuickBtn: document.getElementById("stashQuickBtn"),
  stashMainBtn: document.getElementById("stashMainBtn"),
  stashCountBadge: document.getElementById("stashCountBadge"),
  stashEmptyText: document.getElementById("stashEmptyText"),
  stashList: document.getElementById("stashList"),
  stashFooter: document.getElementById("stashFooter"),
  syncAllBtn: document.getElementById("syncAllBtn"),
  exportStashBtn: document.getElementById("exportStashBtn"),
  clearStashBtn: document.getElementById("clearStashBtn"),
};

let toastTimer = null;

function showToast(text, tone = "ok") {
  if (toastTimer) clearTimeout(toastTimer);
  els.toastBar.textContent = text;
  els.toastBar.className = `notice-bar is-${tone}`;
  els.toastBar.classList.remove("hidden");
  toastTimer = setTimeout(() => {
    els.toastBar.classList.add("hidden");
  }, 2600);
}

function applyThemeToDom(theme) {
  const norm = normalizeTheme(theme);
  document.documentElement.setAttribute("data-theme", norm);
  const iconName =
    norm === "wms-amber"
      ? "icons/amber-48.png"
      : norm === "midnight-violet"
        ? "icons/violet-48.png"
        : "icons/crimson-48.png";
  els.brandIcon.src = iconName;

  for (const dot of document.querySelectorAll(".theme-dot")) {
    dot.classList.toggle("active", dot.dataset.themeOpt === norm);
  }
}

function renderI18n() {
  const t = getDict(state.settings.lang);
  document.documentElement.lang = state.settings.lang;
  els.langBtn.textContent = state.settings.lang.toUpperCase();

  document.getElementById("lblSettingsTitle").textContent = t.settingsTitle;
  document.getElementById("lblToken").textContent = t.tokenLabel;
  els.tokenInput.placeholder = t.tokenPlaceholder;
  document.getElementById("lblTokenHint").textContent = t.tokenHint;
  els.saveSettingsBtn.textContent = t.saveConnect;
  els.cancelSettingsBtn.textContent = t.cancel;
  document.getElementById("lblDefaultAction").textContent = t.defaultActionLabel;
  els.segInspector.textContent = t.actionInspector;
  els.segQueue.textContent = t.actionQueue;
  document.getElementById("lblSyncTheme").textContent = t.syncThemeLabel;
  document.getElementById("lblAutoBatch").textContent = t.autoBatchLabel;

  document.getElementById("lblActiveLink").textContent = t.activeLinkSection;
  els.urlInput.placeholder = t.urlPlaceholder;
  els.resetTabBtn.title = t.resetToTab;
  document.getElementById("lblFormat").textContent = t.formatSection;
  document.getElementById("lblMyPresets").textContent = t.myPresetsSection;
  document.getElementById("lblSendInspect").textContent = t.sendToInspector;
  document.getElementById("lblDownloadQueue").textContent = t.downloadToQueue;
  document.getElementById("lblSaveStash").textContent = t.saveToStash;
  els.stashQuickBtn.title = t.stashSaveTitle;

  els.authWarnBar.textContent = t.authErrorHint;
  els.offlineNoticeBar.textContent = state.settings.token ? t.offlineHint : t.unpairedHint;
  document.getElementById("lblStashSection").textContent = t.stashSection;
  els.stashEmptyText.textContent = t.stashEmpty;
  els.exportStashBtn.textContent = t.exportStash;
  els.clearStashBtn.textContent = t.clearStash;
  document.getElementById("footerText").textContent = t.footerText;
}

function renderStatus() {
  const t = getDict(state.settings.lang);
  els.statusPill.className = "status-pill";
  if (!state.settings.token) {
    els.statusPill.classList.add("is-offline");
    els.statusText.textContent = t.statusPair;
  } else if (state.online) {
    els.statusPill.classList.add("is-online");
    els.statusText.textContent = t.statusOnline;
  } else if (state.authError) {
    els.statusPill.classList.add("is-error");
    els.statusText.textContent = t.statusPair;
  } else {
    els.statusPill.classList.add("is-offline");
    els.statusText.textContent = t.statusOffline;
  }
}

function renderPresets() {
  const t = getDict(state.settings.lang);
  els.simplePresetGrid.textContent = "";
  const activeCustom = state.settings.selectedCustomPresetId;

  for (const item of SIMPLE_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wolf-tile";
    if (!activeCustom && state.settings.selectedPreset === item.id) {
      btn.classList.add("active");
    }
    btn.textContent = t[item.key];
    btn.addEventListener("click", () => {
      void (async () => {
        state.settings = await saveSettings({
          selectedPreset: item.id,
          selectedCustomPresetId: "",
        });
        renderPresets();
      })();
    });
    els.simplePresetGrid.appendChild(btn);
  }

  els.customPresetList.textContent = "";
  if (state.online && state.customPresets.length > 0) {
    els.customPresetSection.classList.remove("hidden");
    for (const cp of state.customPresets) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wolf-tile";
      if (activeCustom === cp.id) btn.classList.add("active");
      btn.textContent = cp.name;
      btn.title = cp.name;
      btn.addEventListener("click", () => {
        void (async () => {
          state.settings = await saveSettings({ selectedCustomPresetId: cp.id });
          renderPresets();
        })();
      });
      els.customPresetList.appendChild(btn);
    }
  } else {
    els.customPresetSection.classList.add("hidden");
  }
}

function renderActions() {
  const validUrl = Boolean(validateHttpUrl(els.urlInput.value));
  const isInspectDefault = state.settings.defaultAction === "inspect";

  els.inspectBtn.className = isInspectDefault ? "wolf-btn-primary" : "wolf-btn-secondary";
  els.queueBtn.className = isInspectDefault ? "wolf-btn-secondary" : "wolf-btn-primary";

  els.inspectBtn.disabled = state.busy || !validUrl;
  els.queueBtn.disabled = state.busy || !validUrl;
  els.stashQuickBtn.disabled = state.busy || !validUrl;
  els.stashMainBtn.disabled = state.busy || !validUrl;

  els.authWarnBar.classList.toggle("hidden", !state.authError);
  els.offlineNoticeBar.classList.toggle("hidden", state.online || state.authError);

  els.onlineActions.classList.toggle("hidden", !state.online);
  els.offlineActions.classList.toggle("hidden", state.online);
  els.formatSection.classList.toggle("hidden", !state.online);
}

function renderStash() {
  const t = getDict(state.settings.lang);
  const count = state.stash.length;
  els.stashCountBadge.textContent = String(count);
  els.stashEmptyText.classList.toggle("hidden", count > 0);
  els.stashList.classList.toggle("hidden", count === 0);
  els.stashFooter.classList.toggle("hidden", count === 0);

  els.syncAllBtn.classList.toggle("hidden", !state.online || count === 0);
  els.syncAllBtn.textContent = `${t.syncAll} (${count})`;
  els.syncAllBtn.disabled = state.busy;

  els.stashList.textContent = "";
  for (const item of state.stash) {
    const row = document.createElement("div");
    row.className = "stash-item";

    const meta = document.createElement("div");
    meta.className = "stash-item-meta";

    if (item.title) {
      const titleEl = document.createElement("div");
      titleEl.className = "stash-item-title";
      titleEl.textContent = item.title;
      titleEl.title = item.title;
      meta.appendChild(titleEl);
    }

    const urlEl = document.createElement("div");
    urlEl.className = "stash-item-url font-tech";
    urlEl.textContent = item.url;
    urlEl.title = item.url;
    meta.appendChild(urlEl);

    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "stash-remove";
    rmBtn.title = t.removeItem;
    rmBtn.textContent = "×";
    rmBtn.addEventListener("click", () => {
      void (async () => {
        state.stash = await removeFromStash(item.url);
        await updateActionBadgeAndIcon(state.stash.length, state.settings.theme);
        renderStash();
      })();
    });

    row.appendChild(meta);
    row.appendChild(rmBtn);
    els.stashList.appendChild(row);
  }
}

function renderViews() {
  const showSettings = state.settingsOpen;
  els.settingsView.classList.toggle("hidden", !showSettings);
  els.mainView.classList.toggle("hidden", showSettings);
  els.settingsBtn.classList.toggle("active", showSettings);
  els.cancelSettingsBtn.classList.remove("hidden");

  els.tokenInput.value = state.settings.token || "";
  els.syncThemeChk.checked = Boolean(state.settings.syncTheme);
  els.autoBatchChk.checked = Boolean(state.settings.extAutoBatch ?? true);
  els.segInspector.classList.toggle("active", state.settings.defaultAction === "inspect");
  els.segQueue.classList.toggle("active", state.settings.defaultAction !== "inspect");
}

function renderAll() {
  applyThemeToDom(state.settings.theme);
  renderI18n();
  renderStatus();
  renderViews();
  renderPresets();
  renderActions();
  renderStash();
}

async function refreshConnection() {
  const probe = await probeWolfMedia(state.settings.token, state.settings.lastPort);
  state.online = probe.online;
  state.authError = probe.authError;
  state.activePort = probe.port;

  if (probe.online) {
    const patch = {};
    if (probe.port !== state.settings.lastPort) patch.lastPort = probe.port;
    if (state.settings.syncTheme && probe.info?.theme) {
      const desktopTheme = normalizeTheme(probe.info.theme);
      if (desktopTheme !== state.settings.theme) patch.theme = desktopTheme;
    }
    if (typeof probe.info?.extAutoBatch === "boolean" && probe.info.extAutoBatch !== Boolean(state.settings.extAutoBatch ?? true)) {
      patch.extAutoBatch = probe.info.extAutoBatch;
    }
    if (Object.keys(patch).length > 0) {
      state.settings = await saveSettings(patch);
      await updateActionBadgeAndIcon(state.stash.length, state.settings.theme);
    }

    try {
      const presetsRes = await fetchPresets(probe.port, state.settings.token);
      state.customPresets = Array.isArray(presetsRes.custom) ? presetsRes.custom : [];
      if (
        state.settings.selectedCustomPresetId &&
        !state.customPresets.some((p) => p.id === state.settings.selectedCustomPresetId)
      ) {
        state.settings = await saveSettings({ selectedCustomPresetId: "" });
      }
    } catch {
      state.customPresets = [];
    }
  } else {
    state.customPresets = [];
  }

  renderAll();
}

async function loadActiveTab({ forceInput = true } = {}) {
  let nextUrl = "";
  let nextTitle = "";
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    const candidate = tab?.pendingUrl || tab?.url || "";
    nextUrl = validateHttpUrl(candidate) || "";
    nextTitle = (tab?.title || "").trim();
  } catch {
    nextUrl = "";
    nextTitle = "";
  }

  const changed = nextUrl !== state.activeTabUrl || nextTitle !== state.activeTabTitle;
  state.activeTabUrl = nextUrl;
  state.activeTabTitle = nextTitle;

  if (forceInput || !state.userEditedUrl) {
    if (forceInput) state.userEditedUrl = false;
    els.urlInput.value = state.activeTabUrl;
    if (state.activeTabTitle && state.activeTabUrl) {
      els.tabTitleEl.textContent = state.activeTabTitle;
      els.tabTitleEl.classList.remove("hidden");
    } else {
      els.tabTitleEl.classList.add("hidden");
    }
    renderActions();
  }
  return { url: nextUrl, title: nextTitle, changed };
}

async function handleSend(mode) {
  if (state.busy) return;
  const t = getDict(state.settings.lang);
  const url = validateHttpUrl(els.urlInput.value);
  if (!url) {
    showToast(t.noValidUrl, "error");
    return;
  }
  const title = url === state.activeTabUrl ? state.activeTabTitle : "";
  state.busy = true;
  renderActions();
  try {
    state.settings = await saveSettings({ defaultAction: mode });
    if (mode === "inspect") {
      await sendToInspector(state.activePort, state.settings.token, [{ url, title }]);
      showToast(t.toastSentInspector, "ok");
    } else {
      await sendToQueue(
        state.activePort,
        state.settings.token,
        [{ url, title }],
        state.settings.selectedPreset,
        state.settings.selectedCustomPresetId
      );
      showToast(t.toastQueued, "ok");
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), "error");
    await refreshConnection();
  } finally {
    state.busy = false;
    renderActions();
  }
}

async function handleStashCurrent() {
  if (state.busy) return;
  const t = getDict(state.settings.lang);
  const url = validateHttpUrl(els.urlInput.value);
  if (!url) {
    showToast(t.noValidUrl, "error");
    return;
  }
  const title = url === state.activeTabUrl ? state.activeTabTitle : "";
  const res = await addToStash(url, title);
  state.stash = res.items;
  await updateActionBadgeAndIcon(state.stash.length, state.settings.theme);
  renderStash();
  showToast(res.added ? t.toastStashed : t.toastAlreadyStashed, res.added ? "ok" : "gold");
}

async function handleSyncAll() {
  if (state.busy || !state.online || state.stash.length === 0) return;
  const t = getDict(state.settings.lang);
  state.busy = true;
  renderActions();
  renderStash();
  try {
    const items = state.stash.map((it) => ({ url: it.url, title: it.title || "" }));
    if (state.settings.defaultAction === "inspect") {
      await sendToInspector(state.activePort, state.settings.token, items);
    } else {
      await sendToQueue(
        state.activePort,
        state.settings.token,
        items,
        state.settings.selectedPreset,
        state.settings.selectedCustomPresetId
      );
    }
    const syncedCount = items.length;
    state.stash = await clearStash();
    await updateActionBadgeAndIcon(0, state.settings.theme);
    showToast(t.toastSynced.replace("{n}", String(syncedCount)), "ok");
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), "error");
    await refreshConnection();
  } finally {
    state.busy = false;
    renderActions();
    renderStash();
  }
}

async function handleExportStash() {
  if (state.busy || state.stash.length === 0) return;
  const t = getDict(state.settings.lang);
  const doc = await buildStashDocument(state.stash);
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
  const blobUrl = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = `wolfmedia-stash-${stamp}.wmqueue.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
  showToast(t.toastExported.replace("{n}", String(doc.items.length)), "ok");
}

function wireEvents() {
  for (const dot of document.querySelectorAll(".theme-dot")) {
    dot.addEventListener("click", () => {
      void (async () => {
        const picked = normalizeTheme(dot.dataset.themeOpt);
        state.themeEpoch += 1;
        state.lastLocalThemeAt = Date.now();
        state.settings = await saveSettings({ theme: picked });
        await updateActionBadgeAndIcon(state.stash.length, picked);
        renderAll();
        if (state.settings.syncTheme && state.online && state.settings.token) {
          try {
            await setDesktopTheme(state.activePort, state.settings.token, picked);
          } catch {
            // desktop may have just closed
          }
        }
      })();
    });
  }

  els.langBtn.addEventListener("click", () => {
    void (async () => {
      const nextLang = state.settings.lang === "pl" ? "en" : "pl";
      state.settings = await saveSettings({ lang: nextLang });
      renderAll();
    })();
  });

  els.settingsBtn.addEventListener("click", () => {
    state.settingsOpen = !state.settingsOpen;
    renderViews();
  });

  els.statusPill.style.cursor = "pointer";
  els.statusPill.addEventListener("click", () => {
    if (!state.settings.token || state.authError) {
      state.settingsOpen = true;
      renderViews();
    } else {
      void refreshConnection();
    }
  });

  els.cancelSettingsBtn.addEventListener("click", () => {
    state.settingsOpen = false;
    renderViews();
  });

  els.segInspector.addEventListener("click", () => {
    els.segInspector.classList.add("active");
    els.segQueue.classList.remove("active");
  });

  els.segQueue.addEventListener("click", () => {
    els.segQueue.classList.add("active");
    els.segInspector.classList.remove("active");
  });

  els.autoBatchChk.addEventListener("change", () => {
    void (async () => {
      const nextVal = els.autoBatchChk.checked;
      state.prefsEpoch += 1;
      state.lastLocalPrefsAt = Date.now();
      state.settings = await saveSettings({ extAutoBatch: nextVal });
      if (state.online && state.settings.token) {
        try {
          await setDesktopPrefs(state.activePort, state.settings.token, { extAutoBatch: nextVal });
        } catch {
          // desktop may have just closed
        }
      }
    })();
  });

  els.saveSettingsBtn.addEventListener("click", () => {
    void (async () => {
      const t = getDict(state.settings.lang);
      const tok = els.tokenInput.value.trim();
      if (!tok) {
        showToast(t.toastTokenEmpty, "error");
        return;
      }
      const nextAction = els.segInspector.classList.contains("active") ? "inspect" : "queue";
      const nextAutoBatch = els.autoBatchChk.checked;
      state.prefsEpoch += 1;
      state.lastLocalPrefsAt = Date.now();
      state.settings = await saveSettings({
        token: tok,
        defaultAction: nextAction,
        syncTheme: els.syncThemeChk.checked,
        extAutoBatch: nextAutoBatch,
      });
      state.settingsOpen = false;
      await refreshConnection();
      if (state.online) {
        try {
          await setDesktopPrefs(state.activePort, state.settings.token, { extAutoBatch: nextAutoBatch });
        } catch {
          // ignore
        }
        showToast(t.toastPaired, "ok");
      } else if (state.authError) {
        showToast(t.authErrorHint, "error");
      } else {
        showToast(t.toastPairOffline, "gold");
      }
    })();
  });

  els.urlInput.addEventListener("input", () => {
    state.userEditedUrl = els.urlInput.value.trim() !== state.activeTabUrl;
    renderActions();
  });

  els.resetTabBtn.addEventListener("click", () => {
    void (async () => {
      const t = getDict(state.settings.lang);
      els.resetTabBtn.classList.remove("is-spinning");
      void els.resetTabBtn.offsetWidth;
      els.resetTabBtn.classList.add("is-spinning");
      const res = await loadActiveTab({ forceInput: true });
      if (!res.url) {
        showToast(t.toastNoTabUrl, "gold");
      } else {
        showToast(t.toastTabRefreshed, "ok");
      }
      setTimeout(() => els.resetTabBtn.classList.remove("is-spinning"), 400);
    })();
  });

  els.inspectBtn.addEventListener("click", () => void handleSend("inspect"));
  els.queueBtn.addEventListener("click", () => void handleSend("queue"));
  els.stashQuickBtn.addEventListener("click", () => void handleStashCurrent());
  els.stashMainBtn.addEventListener("click", () => void handleStashCurrent());
  els.syncAllBtn.addEventListener("click", () => void handleSyncAll());
  els.exportStashBtn.addEventListener("click", () => void handleExportStash());

  els.clearStashBtn.addEventListener("click", () => {
    void (async () => {
      state.stash = await clearStash();
      await updateActionBadgeAndIcon(0, state.settings.theme);
      renderStash();
    })();
  });
}

async function init() {
  state.settings = await loadSettings();
  state.stash = await loadStash();
  await loadActiveTab({ forceInput: true });
  wireEvents();
  renderAll();
  await updateActionBadgeAndIcon(state.stash.length, state.settings.theme);
  await refreshConnection();

  // Immediately track SPA URL changes (Instagram Reels, Facebook, YouTube Shorts, TikTok) while popup is open
  if (chrome.tabs?.onUpdated?.addListener) {
    chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
      if (tab?.active && (changeInfo.url || changeInfo.title || changeInfo.status === "complete")) {
        void loadActiveTab({ forceInput: false });
      }
    });
  }

  // Keep status, active tab SPA URL, and two-way theme sync live while the popup stays open
  let pollInFlight = false;
  setInterval(() => {
    void loadActiveTab({ forceInput: false });
    if (pollInFlight || state.busy || !state.settings?.token) return;
    pollInFlight = true;
    const reqEpoch = state.themeEpoch;
    const reqPrefsEpoch = state.prefsEpoch;
    void (async () => {
      try {
        const probe = await probeWolfMedia(state.settings.token, state.settings.lastPort);
        const changedConn = probe.online !== state.online || probe.authError !== state.authError;
        state.online = probe.online;
        state.authError = probe.authError;
        if (probe.online) {
          state.activePort = probe.port;
          const patch = {};
          const canAcceptRemoteTheme =
            state.settings.syncTheme &&
            reqEpoch === state.themeEpoch &&
            Date.now() - state.lastLocalThemeAt > 400;
          if (canAcceptRemoteTheme && probe.info?.theme) {
            const desktopTheme = normalizeTheme(probe.info.theme);
            if (desktopTheme !== state.settings.theme) {
              patch.theme = desktopTheme;
            }
          }
          const canAcceptRemotePrefs =
            reqPrefsEpoch === state.prefsEpoch &&
            Date.now() - state.lastLocalPrefsAt > 400;
          if (
            canAcceptRemotePrefs &&
            typeof probe.info?.extAutoBatch === "boolean" &&
            probe.info.extAutoBatch !== Boolean(state.settings.extAutoBatch ?? true)
          ) {
            patch.extAutoBatch = probe.info.extAutoBatch;
          }
          if (Object.keys(patch).length > 0) {
            state.settings = await saveSettings(patch);
            if (patch.theme) {
              await updateActionBadgeAndIcon(state.stash.length, patch.theme);
            }
            renderAll();
            return;
          }
        }
        if (changedConn) {
          await refreshConnection();
        }
      } finally {
        pollInFlight = false;
      }
    })();
  }, 350);
}

void init();
