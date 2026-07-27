// bridge.js (Isolated World)
// Bridge between MAIN world (content.js) and extension APIs (storage).

const HEARTBEAT_STORAGE_DEBOUNCE_MS = 5000;
const ANALYTICS_STORAGE_DEBOUNCE_MS = 1500;
const MERGE_WINDOW_MS = 5 * 60 * 1000;
const HEARTBEAT_TRIGGER_DEBOUNCE_MS = 1000;

let heartbeatWriteTimer = null;
let analyticsWriteTimer = null;
let heartbeatTriggerTimer = null;
let pendingHeartbeat = null;
let pendingAnalytics = null;
let extensionInvalidated = false;

function isExtensionContextValid() {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

/** Extension vừa reload — bỏ qua message; background sẽ refresh tab Studio. */
function handleExtensionInvalidated() {
  if (extensionInvalidated) return;
  extensionInvalidated = true;
  window.removeEventListener("message", messageListener);
  if (heartbeatWriteTimer) clearTimeout(heartbeatWriteTimer);
  if (analyticsWriteTimer) clearTimeout(analyticsWriteTimer);
  if (heartbeatTriggerTimer) clearTimeout(heartbeatTriggerTimer);
}

function flushHeartbeatWrite() {
  if (!isExtensionContextValid()) return;
  heartbeatWriteTimer = null;
  const msg = pendingHeartbeat;
  pendingHeartbeat = null;
  if (!msg) return;

  const { channelId, channelName } = msg;
  chrome.storage.local.get({ channels: {} }, (result) => {
    if (chrome.runtime.lastError) return;

    const channels = result.channels || {};
    const existing = channels[channelId];
    const now = new Date().toISOString();

    const resolvedName =
      channelName && channelName !== channelId ? channelName : "";

    if (existing) {
      const nameChanged =
        resolvedName &&
        resolvedName !== channelId &&
        existing.channelName !== resolvedName;
      const recentlyActive =
        existing.lastActive &&
        Date.now() - new Date(existing.lastActive).getTime() <
          HEARTBEAT_STORAGE_DEBOUNCE_MS;

      if (!nameChanged && recentlyActive) {
        if (existing.studioTabClosedAt) {
          delete existing.studioTabClosedAt;
        }
        existing.lastActive = now;
        chrome.storage.local.set({ channels });
        return;
      }

      if (nameChanged) existing.channelName = resolvedName;
      existing.lastActive = now;
      delete existing.authLogoutAt;
      delete existing.authLogoutReason;
      delete existing.studioTabClosedAt;
    } else {
      channels[channelId] = {
        channelId,
        channelName: resolvedName,
        history: [],
        lastActive: now,
      };
    }

    chrome.storage.local.set({ channels });
  });
}

function scheduleHeartbeatWrite(channelId, channelName) {
  pendingHeartbeat = { channelId, channelName };
  if (heartbeatWriteTimer) clearTimeout(heartbeatWriteTimer);

  if (!isExtensionContextValid()) return;

  chrome.storage.local.get({ channels: {} }, (result) => {
    if (chrome.runtime.lastError) return;
    const isNewChannel = !result.channels?.[channelId];
    const delay = isNewChannel ? 0 : HEARTBEAT_STORAGE_DEBOUNCE_MS;
    heartbeatWriteTimer = setTimeout(flushHeartbeatWrite, delay);
  });
}

function notifyStudioChannelRegistered(channelId, channelName) {
  if (!isExtensionContextValid()) return;
  try {
    chrome.runtime.sendMessage(
      {
        type: "STUDIO_CHANNEL_REGISTERED",
        channelId,
        channelName: channelName || "",
        url: window.location.href,
      },
      () => {
        void chrome.runtime.lastError;
      },
    );
  } catch {
    /* ignore */
  }
}

/**
 * Merge hai mảng videosSummary theo videoId.
 * Ưu tiên giá trị từ `incoming` cho các metric nó mang theo.
 * Giữ nguyên metric không có trong `incoming` từ `existing`.
 */
function mergeVideosSummary(existing, incoming) {
  const map = new Map(existing.map((v) => [v.videoId, { ...v }]));
  for (const v of incoming) {
    if (map.has(v.videoId)) {
      const entry = map.get(v.videoId);
      if (v.views60m !== undefined) entry.views60m = v.views60m;
      if (v.views48h !== undefined) entry.views48h = v.views48h;
      if (v.title && v.title !== "Untitled Video") entry.title = v.title;
    } else {
      map.set(v.videoId, { ...v });
    }
  }
  return [...map.values()].sort((a, b) =>
    a.videoId.localeCompare(b.videoId),
  );
}

function flushAnalyticsWrite() {
  if (!isExtensionContextValid()) return;
  analyticsWriteTimer = null;
  const msg = pendingAnalytics;
  pendingAnalytics = null;
  if (!msg) return;

  const { channelId, channelName, videosSummary } = msg;

  chrome.storage.local.get({ channels: {} }, (result) => {
    if (chrome.runtime.lastError) {
      console.error("[YT Interceptor] Storage error:", chrome.runtime.lastError);
      return;
    }

    const channels = result.channels || {};
    const resolvedName =
      channelName && channelName !== channelId ? channelName : "";

    if (!channels[channelId]) {
      channels[channelId] = {
        channelId,
        channelName: resolvedName,
        history: [],
        lastActive: new Date().toISOString(),
      };
    } else if (resolvedName) {
      channels[channelId].channelName = resolvedName;
    } else if (channels[channelId].channelName === channelId) {
      channels[channelId].channelName = "";
    }

    const history = channels[channelId].history || [];
    let finalVideosSummary = videosSummary;
    let mergedInPlace = false;

    if (videosSummary.length === 0 && history.length > 0) {
      finalVideosSummary = history[0].videosSummary || [];
    } else if (videosSummary.length > 0 && history.length > 0) {
      const lastTime = new Date(history[0].timestamp || 0).getTime();
      if (Date.now() - lastTime < MERGE_WINDOW_MS) {
        // Trong cửa sổ 5 phút: merge data từ nhiều tab (overview + detail video)
        // thay vì overwrite — giữ lại tất cả videoId đã biết.
        finalVideosSummary = mergeVideosSummary(
          history[0].videosSummary || [],
          videosSummary,
        );
        mergedInPlace = true;
      }
    }

    const summaryKey = JSON.stringify(finalVideosSummary);
    if (history.length > 0) {
      const prevKey = JSON.stringify(history[0].videosSummary || []);
      if (summaryKey === prevKey) {
        channels[channelId].lastActive = new Date().toISOString();
        chrome.storage.local.set({ channels });
        return;
      }
    }

    if (mergedInPlace && history.length > 0) {
      history[0] = {
        ...history[0],
        timestamp: new Date().toISOString(),
        videosSummary: finalVideosSummary,
      };
    } else {
      history.unshift({
        timestamp: new Date().toISOString(),
        videosSummary: finalVideosSummary,
      });
      if (history.length > 5) history.length = 5;
    }

    channels[channelId].history = history;
    channels[channelId].lastActive = new Date().toISOString();

    chrome.storage.local.set({ channels }, () => {
      if (chrome.runtime.lastError) {
        console.error(
          "[YT Interceptor] Storage write error:",
          chrome.runtime.lastError,
        );
      }
    });
  });
}

function scheduleAnalyticsWrite(channelId, channelName, videosSummary) {
  pendingAnalytics = { channelId, channelName, videosSummary };
  if (analyticsWriteTimer) clearTimeout(analyticsWriteTimer);
  analyticsWriteTimer = setTimeout(
    flushAnalyticsWrite,
    ANALYTICS_STORAGE_DEBOUNCE_MS,
  );
}

function messageListener(event) {
  if (event.source !== window || !event.data) return;

  if (!isExtensionContextValid()) {
    handleExtensionInvalidated();
    return;
  }

  if (event.data.type === "YOUTUBE_CHANNEL_ACTIVE") {
    const channelId = event.data.channelId;
    const channelName = event.data.channelName || "";
    if (!channelId || channelId === "unknown") return;

    try {
      notifyStudioChannelRegistered(channelId, channelName);
      scheduleHeartbeatWrite(channelId, channelName);
    } catch (err) {
      console.error("[YT Interceptor] Failed to register active channel:", err);
    }
    return;
  }

  if (event.data.type === "YOUTUBE_STUDIO_TAB_CLOSING") {
    const channelId = event.data.channelId;
    if (!channelId || channelId === "unknown") return;

    try {
      chrome.runtime.sendMessage(
        {
          type: "STUDIO_TAB_CLOSED",
          channelId,
          channelName: event.data.channelName || "",
          url: event.data.url || "",
          source: "pagehide",
        },
        () => {
          if (chrome.runtime.lastError) {
            /* tab đang đóng — có thể mất kết nối SW */
          }
        },
      );
    } catch (err) {
      console.error("[YT Interceptor] Failed to report tab closing:", err);
    }
    return;
  }

  if (event.data.type === "YOUTUBE_AUTH_LOGOUT") {
    const channelId = event.data.channelId;
    if (!channelId || channelId === "unknown") return;

    try {
      chrome.runtime.sendMessage({
        type: "YOUTUBE_AUTH_LOGOUT",
        channelId,
        channelName: event.data.channelName || channelId,
        reason: event.data.reason || "unknown",
        signInUrl: event.data.signInUrl || "",
        at: event.data.at || new Date().toISOString(),
      });
    } catch (err) {
      console.error("[YT Interceptor] Failed to report auth logout:", err);
    }
    return;
  }

  if (event.data.type === "YOUTUBE_HEARTBEAT_TRIGGER") {
    const channelId = event.data.channelId;
    if (!channelId || channelId === "unknown") return;

    if (heartbeatTriggerTimer) clearTimeout(heartbeatTriggerTimer);
    heartbeatTriggerTimer = setTimeout(() => {
      heartbeatTriggerTimer = null;
      if (!isExtensionContextValid()) return;
      try {
        chrome.runtime
          .sendMessage({ type: "SUBMIT_HEARTBEAT_NOW", channelId })
          .catch(() => {
            /* SW đang khởi động — alarm backup sẽ xử lý */
          });
      } catch (err) {
        console.error(
          "[YT Interceptor] Failed to send heartbeat trigger:",
          err,
        );
      }
    }, HEARTBEAT_TRIGGER_DEBOUNCE_MS);
    return;
  }

  if (event.data.type === "YOUTUBE_ANALYTICS_DATA") {
    const channelId = event.data.channelId || "unknown";
    const channelName = event.data.channelName || "";
    const videosSummary = event.data.videosSummary || [];
    if (channelId === "unknown") return;

    try {
      notifyStudioChannelRegistered(channelId, channelName);
      scheduleAnalyticsWrite(channelId, channelName, videosSummary);
    } catch (err) {
      console.error("[YT Interceptor] Failed to access storage:", err);
    }
  }
}

window.addEventListener("message", messageListener);
