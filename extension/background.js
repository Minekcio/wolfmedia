import { getDict } from "./lib/i18n.js";
import {
  addToStash,
  loadSettings,
  loadStash,
  probeWolfMedia,
  saveSettings,
  sendToInspector,
  sendToQueue,
  STORAGE_KEYS,
  updateActionBadgeAndIcon,
  validateHttpUrl,
} from "./lib/shared.js";

const MENU_IDS = {
  INSPECT: "wolfmedia-inspect",
  QUEUE: "wolfmedia-queue",
  STASH: "wolfmedia-stash",
};

const MENU_CONTEXTS = ["page", "link", "video", "audio"];

async function rebuildContextMenus() {
  const settings = await loadSettings();
  const t = getDict(settings.lang);
  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: MENU_IDS.INSPECT,
      title: t.ctxInspect,
      contexts: MENU_CONTEXTS,
    });
    chrome.contextMenus.create({
      id: MENU_IDS.QUEUE,
      title: t.ctxQueue,
      contexts: MENU_CONTEXTS,
    });
    chrome.contextMenus.create({
      id: MENU_IDS.STASH,
      title: t.ctxStash,
      contexts: MENU_CONTEXTS,
    });
  } catch {
    // ignore duplicate creation races during startup
  }
}

async function syncVisualState() {
  const [settings, stash] = await Promise.all([loadSettings(), loadStash()]);
  await updateActionBadgeAndIcon(stash.length, settings.theme);
}

chrome.runtime.onInstalled.addListener(() => {
  void rebuildContextMenus();
  void syncVisualState();
});

chrome.runtime.onStartup.addListener(() => {
  void rebuildContextMenus();
  void syncVisualState();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[STORAGE_KEYS.STASH] || changes[STORAGE_KEYS.SETTINGS]) {
    void syncVisualState();
  }
  if (changes[STORAGE_KEYS.SETTINGS]) {
    const oldLang = changes[STORAGE_KEYS.SETTINGS].oldValue?.lang;
    const newLang = changes[STORAGE_KEYS.SETTINGS].newValue?.lang;
    if (oldLang !== newLang) {
      void rebuildContextMenus();
    }
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void (async () => {
    const candidate = info.linkUrl || info.srcUrl || info.pageUrl || tab?.url || "";
    const url = validateHttpUrl(candidate);
    if (!url) return;
    const title = (info.selectionText || tab?.title || "").trim().slice(0, 300);

    const settings = await loadSettings();

    if (info.menuItemId === MENU_IDS.STASH) {
      const res = await addToStash(url, title);
      await updateActionBadgeAndIcon(res.items.length, settings.theme);
      return;
    }

    const probe = await probeWolfMedia(settings.token, settings.lastPort);
    if (!probe.online) {
      // Seamless offline fallback: stash the link so it is never lost
      const res = await addToStash(url, title);
      await updateActionBadgeAndIcon(res.items.length, settings.theme);
      return;
    }

    const patch = {};
    if (probe.port !== settings.lastPort) patch.lastPort = probe.port;
    if (settings.syncTheme && probe.info?.theme && probe.info.theme !== settings.theme) {
      patch.theme = probe.info.theme;
    }
    if (Object.keys(patch).length > 0) {
      await saveSettings(patch);
    }

    const items = [{ url, title }];
    try {
      if (info.menuItemId === MENU_IDS.INSPECT) {
        await sendToInspector(probe.port, settings.token, items);
      } else if (info.menuItemId === MENU_IDS.QUEUE) {
        await sendToQueue(
          probe.port,
          settings.token,
          items,
          settings.selectedPreset,
          settings.selectedCustomPresetId
        );
      }
    } catch {
      const res = await addToStash(url, title);
      await updateActionBadgeAndIcon(res.items.length, settings.theme);
    }
  })();
});
