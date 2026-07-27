// Persist Studio tab ↔ channel mapping (importScripts-safe IIFE).

(function () {
  const STUDIO_TAB_SESSION_KEY = "studioTabRegistry";
  const TAB_CLOSED_DEDUP_SESSION_KEY = "tabClosedNotifyDedup";

  const studioTabById = new Map();
  const tabStudioUrls = new Map();

  function extractChannelIdFromStudioUrl(url) {
    if (globalThis.AuthLogoutUtils?.extractChannelIdFromStudioUrl) {
      return globalThis.AuthLogoutUtils.extractChannelIdFromStudioUrl(url);
    }
    const m = String(url || "").match(
      /studio\.youtube\.com\/channel\/([^/?#]+)/i,
    );
    return m ? m[1] : null;
  }

  async function persistStudioTabRegistry() {
    const registry = {};
    studioTabById.forEach((info, tabId) => {
      registry[String(tabId)] = info;
    });
    await chrome.storage.session.set({ [STUDIO_TAB_SESSION_KEY]: registry });
  }

  function registerStudioTab(tabId, url, channelIdOverride) {
    if (
      !url ||
      !globalThis.AuthLogoutUtils?.isStudioRealtimeAnalyticsUrl?.(url)
    ) {
      return null;
    }
    tabStudioUrls.set(tabId, url);
    const channelId =
      globalThis.AuthLogoutUtils?.normalizeChannelId?.(channelIdOverride) ||
      extractChannelIdFromStudioUrl(url) ||
      globalThis.AuthLogoutUtils?.resolveChannelIdFromStudioUrl?.(url);
    if (!channelId) return null;
    const info = { channelId, url };
    studioTabById.set(tabId, info);
    persistStudioTabRegistry().catch((err) => {
      console.error("[YT TabRegistry] persist failed:", err);
    });
    return info;
  }

  function registerStudioTabChannel(tabId, channelId, url) {
    const id = globalThis.AuthLogoutUtils?.normalizeChannelId?.(channelId);
    if (!id || !tabId) return null;
    const resolvedUrl = url || tabStudioUrls.get(tabId) || "";
    if (resolvedUrl) tabStudioUrls.set(tabId, resolvedUrl);
    const info = { channelId: id, url: resolvedUrl };
    studioTabById.set(tabId, info);
    persistStudioTabRegistry().catch((err) => {
      console.error("[YT TabRegistry] persist failed:", err);
    });
    return info;
  }

  function getRegisteredChannelIds() {
    const ids = new Set();
    studioTabById.forEach((info) => {
      if (info?.channelId) ids.add(info.channelId);
    });
    return [...ids];
  }

  async function getStudioTabInfo(tabId) {
    const fromMemory = studioTabById.get(tabId);
    if (fromMemory?.channelId) return fromMemory;

    const rememberedUrl = tabStudioUrls.get(tabId);
    if (rememberedUrl) {
      const channelId = extractChannelIdFromStudioUrl(rememberedUrl);
      if (channelId) return { channelId, url: rememberedUrl };
    }

    const data = await chrome.storage.session.get(STUDIO_TAB_SESSION_KEY);
    const registry = data[STUDIO_TAB_SESSION_KEY] || {};
    return registry[String(tabId)] || null;
  }

  async function forgetStudioTab(tabId) {
    tabStudioUrls.delete(tabId);
    studioTabById.delete(tabId);
    const data = await chrome.storage.session.get(STUDIO_TAB_SESSION_KEY);
    const registry = { ...(data[STUDIO_TAB_SESSION_KEY] || {}) };
    delete registry[String(tabId)];
    await chrome.storage.session.set({ [STUDIO_TAB_SESSION_KEY]: registry });
  }

  async function syncStudioTabRegistryFromBrowser() {
    studioTabById.clear();
    tabStudioUrls.clear();
    const tabs = await chrome.tabs.query({ url: "*://studio.youtube.com/*" });
    for (const tab of tabs) {
      const url = tab.url || "";
      if (globalThis.AuthLogoutUtils?.isStudioRealtimeAnalyticsUrl?.(url)) {
        registerStudioTab(tab.id, url);
      }
    }
    await persistStudioTabRegistry();
  }

  async function wasTabClosedNotifyRecent(channelId, windowMs = 90 * 1000) {
    const data = await chrome.storage.session.get(TAB_CLOSED_DEDUP_SESSION_KEY);
    const dedup = data[TAB_CLOSED_DEDUP_SESSION_KEY] || {};
    const last = dedup[channelId] || 0;
    return Date.now() - last < windowMs;
  }

  async function markTabClosedNotifySent(channelId) {
    const data = await chrome.storage.session.get(TAB_CLOSED_DEDUP_SESSION_KEY);
    const dedup = data[TAB_CLOSED_DEDUP_SESSION_KEY] || {};
    dedup[channelId] = Date.now();
    await chrome.storage.session.set({ [TAB_CLOSED_DEDUP_SESSION_KEY]: dedup });
  }

  async function clearTabClosedNotifyDedup(channelId) {
    const data = await chrome.storage.session.get(TAB_CLOSED_DEDUP_SESSION_KEY);
    const dedup = data[TAB_CLOSED_DEDUP_SESSION_KEY] || {};
    if (channelId) {
      delete dedup[channelId];
    } else {
      Object.keys(dedup).forEach((k) => delete dedup[k]);
    }
    await chrome.storage.session.set({ [TAB_CLOSED_DEDUP_SESSION_KEY]: dedup });
  }

  /** @deprecated use wasTabClosedNotifyRecent */
  async function shouldSkipTabClosedNotify(channelId) {
    return wasTabClosedNotifyRecent(channelId);
  }

  async function writeExtensionDebugLog(entry) {
    try {
      const { extensionDebugLog = [] } = await chrome.storage.local.get({
        extensionDebugLog: [],
      });
      extensionDebugLog.unshift({
        ...entry,
        at: new Date().toISOString(),
      });
      if (extensionDebugLog.length > 30) extensionDebugLog.length = 30;
      await chrome.storage.local.set({ extensionDebugLog });
    } catch {
      /* ignore */
    }
  }

  globalThis.StudioTabRegistry = {
    STUDIO_TAB_SESSION_KEY,
    studioTabById,
    tabStudioUrls,
    extractChannelIdFromStudioUrl,
    registerStudioTab,
    registerStudioTabChannel,
    getRegisteredChannelIds,
    getStudioTabInfo,
    forgetStudioTab,
    syncStudioTabRegistryFromBrowser,
    shouldSkipTabClosedNotify,
    wasTabClosedNotifyRecent,
    markTabClosedNotifySent,
    clearTabClosedNotifyDedup,
    writeExtensionDebugLog,
  };
})();
