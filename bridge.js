// bridge.js (Isolated World)
// Bridge between MAIN world (content.js) and extension APIs (storage).

const HEARTBEAT_STORAGE_DEBOUNCE_MS = 5000;
const ANALYTICS_STORAGE_DEBOUNCE_MS = 1500;
const MERGE_WINDOW_MS = 5 * 60 * 1000;
const HEARTBEAT_TRIGGER_DEBOUNCE_MS = 1000;
const logoutNotifiedIds = new Set();
const logoutClearedIds = new Set();
const studioErrorNotifiedKeys = new Set();
const studioErrorPageLocked = new Set();
const STUDIO_ERROR_RECOVER_POLLS = 3;
const LOGOUT_RECOVER_POLLS = 3;
const LOGOUT_CROSS_TAB_DEDUP_MS = 90 * 1000;
let studioErrorKeysReady = false;
let studioErrorAbsentPolls = 0;
let studioErrorCheckPending = false;
let pendingStudioError = null;
let logoutNotifiedIdsReady = false;
let logoutAbsentPolls = 0;
let pendingLogout = null;
let logoutPageLocked = false;

let heartbeatWriteTimer = null;
let analyticsWriteTimer = null;
let heartbeatTriggerTimer = null;
let pendingHeartbeat = null;
let pendingAnalytics = null;
let extensionInvalidated = false;

// Theo dõi channel đang active để dùng khi phát hiện logout dialog
let lastKnownChannelId = null;
let lastKnownChannelName = null;
let cachedApiBase = "";
let cachedApiKey = "";

const DEFAULT_API_ENDPOINT = "https://seeding-api.gmasocial.net";
const API_PUBLIC_PATH = "/ytb-like/api/v1/public";
const DEFAULT_LOGOUT_BOT_TOKEN = "8776691837:AAHvCsQs49XVWXGuMsvG8Jx3sBar4oN7T4w";
const DEFAULT_CHANNEL_CHAT_ID = "-5067591202";
const DEFAULT_VIDEO_CHAT_ID = "-5432095835";
const DEFAULT_LOGOUT_CHAT_ID = DEFAULT_CHANNEL_CHAT_ID;

function cacheApiConfig() {
  try {
    if (!chrome.runtime?.id) return;
    chrome.storage.local.get({ apiEndpoint: "", apiKey: "" }, (result) => {
      if (chrome.runtime.lastError) return;
      const endpoint = String(result.apiEndpoint || DEFAULT_API_ENDPOINT)
        .trim()
        .replace(/\/+$/, "") || DEFAULT_API_ENDPOINT;
      cachedApiBase = `${endpoint}${API_PUBLIC_PATH}`;
      cachedApiKey = String(result.apiKey || "").trim();
    });
  } catch {
    /* ignore */
  }
}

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
      delete existing.studioPageErrorAt;
      delete existing.studioPageErrorSnippet;
      delete existing.studioTabClosedAt;
      if (!isLogoutDialogVisible()) {
        clearLogoutEpisode(channelId, "heartbeat_flush");
      }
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

function noteChannelAlive(channelId, channelName) {
  if (!channelId || channelId === "unknown") return;
  lastKnownChannelId = channelId;
  if (channelName && channelName !== channelId) lastKnownChannelName = channelName;
  // Heartbeat/JOIN còn in-flight lúc dialog logout — không mở khóa episode.
  if (isLogoutDialogVisible()) return;
  if (logoutNotifiedIds.has(channelId) || logoutPageLocked) {
    clearLogoutEpisode(channelId, "heartbeat");
  }
}

function scheduleHeartbeatWrite(channelId, channelName) {
  noteChannelAlive(channelId, channelName);
  cacheApiConfig();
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
  noteChannelAlive(channelId, channelName);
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
    let channelId = event.data.channelId;
    // Fallback về last-known nếu content.js không resolve được (DOM đã bị clear)
    if (!channelId || channelId === "unknown") channelId = lastKnownChannelId;
    const reason = event.data.reason || "unknown";
    const name = event.data.channelName || lastKnownChannelName || channelId;

    try {
      if (!channelId || channelId === "unknown") {
        console.warn("[BRIDGE-LOGOUT] detect=content_emit skip=no_channelId — fallback storage");
        getChannelIdFallback((ch) => {
          fireBridgeLogout(ch, name || ch || "", reason);
        });
        return;
      }
      fireBridgeLogout(channelId, name, reason);
    } catch (err) {
      console.error("[YT Interceptor] Failed to report auth logout:", err);
    }
    return;
  }

  if (event.data.type === "YOUTUBE_STUDIO_PAGE_ERROR") {
    let channelId = event.data.channelId;
    if (!channelId || channelId === "unknown") channelId = lastKnownChannelId;
    const details = {
      channelId,
      channelName: event.data.channelName || lastKnownChannelName || channelId,
      pageUrl: event.data.pageUrl || window.location.href,
      snippet: event.data.snippet || "",
      videoId: event.data.videoId || "",
      tabKind: event.data.tabKind || "",
    };
    if (!channelId || channelId === "unknown") {
      console.warn("[BRIDGE-STUDIO-ERR] detect=content_emit skip=no_channelId — fallback storage");
      getChannelIdFallback((ch) => {
        fireBridgeStudioPageError({ ...details, channelId: ch, channelName: details.channelName || ch || "" });
      });
      return;
    }
    fireBridgeStudioPageError(details);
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

// ─── Bridge-level logout watcher ────────────────────────────────────────────
// Chạy trực tiếp trong ISOLATED world — không phụ thuộc content.js còn sống,
// không cần window.postMessage relay. Khi thấy dialog logout, gửi thẳng lên
// background.js qua chrome.runtime.sendMessage.

const SIGNED_OUT_PHRASES = [
  "bạn hiện đã đăng xuất",
  "you have been signed out",
  "you've been signed out",
];

// Selectors cho dialog/modal của YouTube Studio
const DIALOG_SELECTORS = [
  'ytcp-dialog',
  'tp-yt-paper-dialog',
  'yt-confirm-dialog-renderer',
  '[role="dialog"]',
  '[role="alertdialog"]',
];

function collectShadowText(node, parts, depth) {
  if (!node || depth > 8) return;
  const t = node.innerText || node.textContent || "";
  if (t) parts.push(t);
  const els = node.querySelectorAll ? node.querySelectorAll("*") : [];
  for (const el of els) {
    if (el.shadowRoot) collectShadowText(el.shadowRoot, parts, depth + 1);
  }
}

function isDialogPainted(el) {
  try {
    if (!el || el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    if (el.getClientRects().length === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 8 && r.height >= 8;
  } catch {
    return false;
  }
}

function hasLogoutText(el) {
  if (!el) return false;
  const parts = [];
  collectShadowText(el, parts, 0);
  const text = parts.join(" ").toLowerCase();
  return SIGNED_OUT_PHRASES.some((p) => text.includes(p));
}

function findLogoutDialog() {
  for (const sel of DIALOG_SELECTORS) {
    try {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (!el || el.hidden || el.getAttribute("aria-hidden") === "true") continue;
        if (isDialogPainted(el)) {
          // Tab active: paint khả dụng — kiểm tra text qua shadow DOM.
          if (hasLogoutText(el)) return el;
        } else {
          // Tab background: Chrome không compute layout → getClientRects = 0 → isDialogPainted = false.
          // hasLogoutText dùng collectShadowText (innerText || textContent + open shadow root traversal).
          if (hasLogoutText(el)) return el;
        }
      }
    } catch { /* ignore */ }
  }
  return null;
}

/**
 * Isolated world không đọc được closed shadow qua querySelector / shadowRoot.
 * body.innerText đi qua layout tree — thấy "Bạn hiện đã đăng xuất".
 * Exact phrase: không dính nút "Đăng xuất" của account switcher.
 *
 * Fallback sang textContent khi innerText empty (tab background — Chrome không
 * compute layout cho tab không active, innerText trả về rỗng).
 */
function pageHasSignedOutPhrase() {
  try {
    const body = document.body || document.documentElement;
    const innerText = String(body?.innerText || "");
    // textContent không phụ thuộc layout — luôn sẵn kể cả khi tab background.
    const t = (innerText || String(body?.textContent || "")).toLowerCase();
    return SIGNED_OUT_PHRASES.some((p) => t.includes(p));
  } catch {
    return false;
  }
}

function isLogoutDialogVisible() {
  if (pageHasSignedOutPhrase()) return true;
  return Boolean(findLogoutDialog());
}

/** Lấy channelId: memory → URL → storage (theo thứ tự ưu tiên) */
function getChannelIdFromUrl() {
  try {
    const m = window.location.href.match(/\/channel\/(UC[a-zA-Z0-9_-]{10,})/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function getChannelIdFallback(callback) {
  if (lastKnownChannelId) { callback(lastKnownChannelId); return; }
  const fromUrl = getChannelIdFromUrl();
  if (fromUrl) { callback(fromUrl); return; }
  // Fallback: đọc từ storage (lấy channel active gần nhất)
  try {
    chrome.storage.local.get({ channels: {} }, (result) => {
      if (chrome.runtime.lastError) { callback(null); return; }
      const chs = result.channels || {};
      let best = null, bestTime = 0;
      for (const [id, info] of Object.entries(chs)) {
        if (!id.startsWith("UC")) continue;
        const t = new Date(info.lastActive || 0).getTime();
        if (t > bestTime) { bestTime = t; best = id; }
      }
      callback(best);
    });
  } catch {
    callback(null);
  }
}

const LOGOUT_REASON_LABELS = {
  tab_redirect: "Tab Studio bị chuyển sang trang đăng nhập Google",
  page_redirect: "Trang Studio chuyển hướng sang đăng nhập Google",
  api_unauthorized: "API YouTube trả về chưa xác thực",
  sign_in_dom: "Phát hiện giao diện đăng nhập trên YouTube Studio",
  password_challenge: "Google yêu cầu nhập lại mật khẩu",
  signed_out_dialog: "Phát hiện dialog đã đăng xuất trên YouTube Studio",
  cookie_removed: "Cookie phiên YouTube bị xóa",
  session_lost: "Mất phiên đăng nhập YouTube",
};

function formatLogoutReason(reason) {
  const code = String(reason || "signed_out_dialog").trim() || "signed_out_dialog";
  try {
    const utils = globalThis.AuthLogoutUtils;
    if (typeof utils?.formatAuthLogoutReason === "function") {
      return utils.formatAuthLogoutReason(code);
    }
  } catch {
    /* isolated world chưa load utils */
  }
  const label = LOGOUT_REASON_LABELS[code];
  return label ? `${label} (${code})` : code;
}

function buildLogoutNotifyMessage(channelId, channelName, reason) {
  const name = channelName && channelName !== channelId ? channelName : channelId;
  const time = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  return [
    "🔐 <b>[YT Extension] Studio logout / cần đăng nhập lại</b>",
    "",
    `🕐 Thời gian: ${time}`,
    `📺 Kênh: ${name}`,
    `🆔 Channel ID: <code>${channelId}</code>`,
    `⚠️ Lý do: ${formatLogoutReason(reason)}`,
    "",
  ].join("\n");
}

function backendNotifyDelivered(resp, body) {
  if (!resp || !resp.ok) return false;
  if (body && body.ok === false) return false;
  if (body && body.error_code != null && Number(body.error_code) !== 0) return false;
  const sent = body?.sent ?? body?.data?.sent;
  if (sent === false) return false;
  return true;
}

function readApiConfigFromStorage() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get({ apiEndpoint: "", apiKey: "" }, (result) => {
        if (!chrome.runtime.lastError) {
          const endpoint = String(result.apiEndpoint || DEFAULT_API_ENDPOINT)
            .trim()
            .replace(/\/+$/, "") || DEFAULT_API_ENDPOINT;
          cachedApiBase = `${endpoint}${API_PUBLIC_PATH}`;
          cachedApiKey = String(result.apiKey || "").trim();
        }
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

async function postLogoutToBackend(message, notifyType = "channel") {
  if (!cachedApiKey) await readApiConfigFromStorage();
  const apiBase = cachedApiBase || `${DEFAULT_API_ENDPOINT}${API_PUBLIC_PATH}`;
  if (!cachedApiKey) {
    console.warn("[BRIDGE-LOGOUT] skip=no_api_key — Telegram fallback");
    return false;
  }
  const url = `${apiBase}/realtime-notify`;
  console.warn("[BRIDGE-LOGOUT] send=backend", url, "type=", notifyType || "channel");
  const resp = await fetch(url, {
    method: "POST",
    keepalive: true,
    headers: {
      "Content-Type": "application/json",
      "X-Api-Key": cachedApiKey,
    },
    body: JSON.stringify({ message, type: notifyType || "channel" }),
  });
  const body = await resp.json().catch(() => ({}));
  const ok = backendNotifyDelivered(resp, body);
  console.warn("[BRIDGE-LOGOUT] send=backend status=", resp.status, "delivered=", ok, body);
  return ok;
}

async function postTelegramDirect(message, chatId, label) {
  if (!chatId) {
    console.warn(`[${label}] telegram skip — chưa cấu hình chat id`);
    return false;
  }
  const url = `https://api.telegram.org/bot${DEFAULT_LOGOUT_BOT_TOKEN}/sendMessage`;
  console.warn(`[${label}] POST telegram direct`);
  const resp = await fetch(url, {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: message,
      parse_mode: "HTML",
    }),
  });
  const body = await resp.json().catch(() => ({}));
  console.warn(`[${label}] telegram status:`, resp.ok, body.description || "ok");
  return Boolean(body.ok);
}

function studioNotifyType(details) {
  return details.tabKind === "video" || details.videoId ? "video" : "channel";
}

function fallbackChatIdForType(notifyType) {
  return notifyType === "video" ? DEFAULT_VIDEO_CHAT_ID : DEFAULT_CHANNEL_CHAT_ID;
}

async function postLogoutToTelegram(message) {
  return postTelegramDirect(message, DEFAULT_LOGOUT_CHAT_ID, "BRIDGE-LOGOUT");
}

async function postStudioErrorToTelegram(message, notifyType) {
  return postTelegramDirect(
    message,
    fallbackChatIdForType(notifyType),
    "BRIDGE-STUDIO-ERR",
  );
}

function persistLogoutNotifiedIds() {
  if (!logoutNotifiedIdsReady) return;
  try {
    chrome.storage.local.set({ logoutNotifiedIds: [...logoutNotifiedIds] });
  } catch {
    /* ignore */
  }
}

function releaseLogoutClaim(channelId) {
  logoutPageLocked = false;
  if (channelId) logoutNotifiedIds.delete(channelId);
  persistLogoutNotifiedIds();
}

function markLogoutDelivered(channelId) {
  if (!channelId) return;
  try {
    chrome.storage.local.get({ logoutNotifySentAt: {} }, (result) => {
      if (chrome.runtime.lastError) return;
      const map = result.logoutNotifySentAt || {};
      map[channelId] = Date.now();
      chrome.storage.local.set({ logoutNotifySentAt: map });
    });
  } catch {
    /* ignore */
  }
}

function clearLogoutDelivered(channelId) {
  if (!channelId) return;
  try {
    chrome.storage.local.get({ logoutNotifySentAt: {} }, (result) => {
      if (chrome.runtime.lastError) return;
      const map = result.logoutNotifySentAt || {};
      if (map[channelId] == null) return;
      delete map[channelId];
      chrome.storage.local.set({ logoutNotifySentAt: map });
    });
  } catch {
    /* ignore */
  }
}

function clearLogoutEpisode(channelId, reason, keepSentAt) {
  if (!channelId) return;
  const had = logoutNotifiedIds.delete(channelId);
  logoutPageLocked = false;
  logoutClearedIds.add(channelId);
  persistLogoutNotifiedIds();
  if (!keepSentAt) clearLogoutDelivered(channelId);
  if (had) {
    console.warn("[BRIDGE-LOGOUT] recovered — cleared episode:", reason || "login", channelId);
  }
}

function recoverStaleLogoutIfIdle(reason) {
  if (isLogoutDialogVisible()) return;
  logoutPageLocked = false;
  const channelId = lastKnownChannelId || getChannelIdFromUrl();
  if (!channelId || !logoutNotifiedIds.has(channelId)) return;
  // Giữ sentAt < 90s làm cầu chì reload/cross-tab; xóa ID để không mute vĩnh viễn.
  clearLogoutEpisode(channelId, reason, true);
  try {
    chrome.storage.local.get({ logoutNotifySentAt: {} }, (result) => {
      if (chrome.runtime.lastError) return;
      const map = result.logoutNotifySentAt || {};
      const at = Number(map[channelId]) || 0;
      if (at && Date.now() - at >= LOGOUT_CROSS_TAB_DEDUP_MS) {
        delete map[channelId];
        chrome.storage.local.set({ logoutNotifySentAt: map });
      }
    });
  } catch {
    /* ignore */
  }
}

function flushPendingLogout() {
  const pending = pendingLogout;
  pendingLogout = null;
  if (pending) sendClaimedLogout(pending.channelId, pending.channelName, pending.reason);
}

function loadLogoutNotifiedIds() {
  const finish = () => {
    logoutNotifiedIdsReady = true;
    if (document.body && !pendingLogout) recoverStaleLogoutIfIdle("load_no_dialog");
    persistLogoutNotifiedIds();
    flushPendingLogout();
  };
  finish();
}

function watchLogoutNotifiedStorage() {
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.logoutNotifiedIds) return;
      const next = changes.logoutNotifiedIds.newValue;
      if (!Array.isArray(next)) return;
      for (const id of next) {
        if (!id || logoutClearedIds.has(id)) continue;
        logoutNotifiedIds.add(id);
        if (id === lastKnownChannelId || id === getChannelIdFromUrl()) {
          logoutPageLocked = true;
        }
      }
    });
  } catch {
    /* ignore */
  }
}

function persistStudioErrorNotifiedKeys() {
  try {
    chrome.storage.local.set({
      studioErrorNotifiedKeys: [...studioErrorNotifiedKeys],
    });
  } catch {
    /* ignore */
  }
}

function flushPendingStudioError() {
  const pending = pendingStudioError;
  pendingStudioError = null;
  if (pending) fireBridgeStudioPageError(pending);
}

function loadStudioErrorNotifiedKeys() {
  studioErrorKeysReady = true;
  flushPendingStudioError();
}

/** One-shot: stale storage keys mute forever across reloads. Wipe then detect fresh. */
function wipeStaleAlertLocksOnce(done) {
  logoutNotifiedIds.clear();
  logoutPageLocked = false;
  studioErrorNotifiedKeys.clear();
  studioErrorPageLocked.clear();
  const finish = () => {
    console.warn("[BRIDGE-LOGOUT] skip=none wiped stale logout locks on load");
    if (typeof done === "function") done();
  };
  try {
    // logoutNotifySentAt KHÔNG wipe — background có thể đã set để dedup khi user quay lại Studio.
    // Timestamp TTL 90s (LOGOUT_CROSS_TAB_DEDUP_MS) tự hết hạn, không mute vĩnh viễn.
    chrome.storage.local.remove(
      ["logoutNotifiedIds", "studioErrorNotifiedKeys"],
      () => {
        void chrome.runtime.lastError;
        finish();
      },
    );
  } catch {
    finish();
  }
}

function querySelectorAllDeep(selector, root, depth, acc) {
  if (!root || depth > 12) return acc;
  try {
    if (root.querySelectorAll) acc.push(...root.querySelectorAll(selector));
  } catch {
    /* ignore */
  }
  const els = root.querySelectorAll ? root.querySelectorAll("*") : [];
  for (const el of els) {
    if (el.shadowRoot) querySelectorAllDeep(selector, el.shadowRoot, depth + 1, acc);
  }
  return acc;
}

function isPaintedOnScreen(el) {
  try {
    if (!el || el.hidden || el.hasAttribute("hidden")) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.getClientRects().length === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    if (
      r.bottom < 0 ||
      r.right < 0 ||
      r.top > window.innerHeight ||
      r.left > window.innerWidth
    ) {
      return false;
    }
    const style = window.getComputedStyle(el);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      style.opacity !== "0"
    );
  } catch {
    return false;
  }
}

function isStudioErrorText(text) {
  const t = String(text || "").toLowerCase();
  return (
    t.includes("xảy ra lỗi") ||
    t.includes("went wrong") ||
    t.includes("rất tiếc") ||
    t.includes("an error occurred")
  );
}

function isRetryLabel(el) {
  const label = (
    el.innerText ||
    el.textContent ||
    el.getAttribute("aria-label") ||
    ""
  )
    .trim()
    .toLowerCase();
  return label === "retry" || label === "thử lại" || label.includes("thử lại");
}

/** Chỉ khi error-section đang vẽ + message + nút Thử lại visible. */
function findStudioErrorSection() {
  const sections = querySelectorAllDeep("ytcp-error-section", document, 0, []);
  for (const section of sections) {
    if (!isPaintedOnScreen(section)) continue;
    if (section.getBoundingClientRect().height < 80) continue;

    const messages = querySelectorAllDeep(
      "#error-message",
      section.shadowRoot || section,
      0,
      [],
    );
    const retries = querySelectorAllDeep(
      "#error-retry-button",
      section.shadowRoot || section,
      0,
      [],
    );
    const visibleMsg = messages.find(
      (el) => isPaintedOnScreen(el) && isStudioErrorText(el.innerText || ""),
    );
    const visibleRetry = retries.find(
      (el) => isPaintedOnScreen(el) && isRetryLabel(el),
    );
    if (visibleMsg && visibleRetry) {
      return {
        section,
        snippet: (visibleMsg.innerText || "").trim() || "Rất tiếc, đã xảy ra lỗi.",
      };
    }
    // Closed shadow: #error-message không query được — host.innerText / body vẫn thấy chữ đã vẽ.
    const paintedText = String(
      section.innerText || document.body?.innerText || "",
    ).toLowerCase();
    if (
      isStudioErrorText(paintedText) &&
      (paintedText.includes("thử lại") || paintedText.includes("retry"))
    ) {
      return {
        section,
        snippet: (visibleMsg?.innerText || "").trim() || "Rất tiếc, đã xảy ra lỗi.",
      };
    }
  }
  return null;
}

function getStudioErrorTabMeta() {
  const href = window.location.href;
  let videoId = "";
  let tabKind = "channel";
  try {
    if (AuthLogoutUtils.isVideoDetailAnalyticsUrl(href)) {
      tabKind = "video";
      videoId = AuthLogoutUtils.extractVideoIdFromStudioUrl(href) || "";
    }
  } catch {
    /* ignore */
  }
  return { href, videoId, tabKind };
}

function studioErrorDedupKey(channelId, tabKind, videoId) {
  return `${channelId}:${tabKind || "channel"}:${videoId || ""}`;
}

function studioErrorPageLockKey(tabKind, videoId) {
  return `${tabKind || "channel"}:${videoId || ""}`;
}

function currentStudioErrorKey(channelId) {
  const meta = getStudioErrorTabMeta();
  return studioErrorDedupKey(channelId, meta.tabKind, meta.videoId);
}

function releaseStudioErrorClaim(key, pageLock, keepNotified) {
  if (pageLock) studioErrorPageLocked.delete(pageLock);
  if (!keepNotified && key) {
    studioErrorNotifiedKeys.delete(key);
    persistStudioErrorNotifiedKeys();
  }
}

function clearStudioErrorEpisode(key, reason) {
  if (!key || !studioErrorNotifiedKeys.has(key)) return;
  studioErrorNotifiedKeys.delete(key);
  const parts = String(key).split(":");
  if (parts.length >= 2) {
    studioErrorPageLocked.delete(
      studioErrorPageLockKey(parts[1], parts.slice(2).join(":")),
    );
  }
  persistStudioErrorNotifiedKeys();
  console.warn("[BRIDGE-STUDIO-ERR] recovered — cleared episode:", reason, key);
}

function recoverStaleStudioErrorIfIdle(reason) {
  const channelId = lastKnownChannelId || getChannelIdFromUrl();
  if (!channelId || findStudioErrorSection()) return;
  const prefix = `${channelId}:`;
  const stale = [...studioErrorNotifiedKeys].filter((k) => k.startsWith(prefix));
  if (stale.length === 0) return;
  for (const key of stale) {
    clearStudioErrorEpisode(key, reason);
  }
}

function noteStudioErrorAbsent() {
  const channelId = lastKnownChannelId || getChannelIdFromUrl();
  if (!channelId) return;
  const prefix = `${channelId}:`;
  const stale = [...studioErrorNotifiedKeys].filter((k) => k.startsWith(prefix));
  if (stale.length === 0) {
    studioErrorAbsentPolls = 0;
    return;
  }
  studioErrorAbsentPolls += 1;
  if (studioErrorAbsentPolls < STUDIO_ERROR_RECOVER_POLLS) return;
  studioErrorAbsentPolls = 0;
  recoverStaleStudioErrorIfIdle("error_section_gone");
}

function buildStudioPageErrorMessage(details) {
  const isVideo = details.tabKind === "video" || details.videoId;
  const name =
    details.channelName && details.channelName !== details.channelId
      ? details.channelName
      : details.channelId;
  const time = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  const lines = [
    isVideo
      ? "💥 <b>[YT Extension] Studio VIDEO — Something went wrong</b>"
      : "💥 <b>[YT Extension] Studio CHANNEL — Something went wrong</b>",
    "",
    `🕐 Thời gian: ${time}`,
    `📺 Kênh: ${name}`,
    `🆔 Channel ID: <code>${details.channelId || "?"}</code>`,
  ];
  if (details.videoId) {
    lines.push(`🎬 Video ID: <code>${details.videoId}</code>`);
  }
  lines.push(`📑 Tab: ${isVideo ? "Video analytics" : "Channel analytics"}`);
  if (details.pageUrl) {
    lines.push(`🔗 URL: <code>${String(details.pageUrl).slice(0, 180)}</code>`);
  }
  if (details.snippet) {
    lines.push(`📝 Chi tiết: ${String(details.snippet).slice(0, 160)}`);
  }
  lines.push("");
  lines.push(
    isVideo
      ? "<i>Tab analytics video đang lỗi UI. Reload/Retry tab video nếu cần sync.</i>"
      : "<i>Tab Studio channel đang lỗi UI (ytcp-error-section) — reload hoặc bấm Thử lại.</i>",
  );
  return lines.join("\n");
}

function fireBridgeStudioPageError(details) {
  let channelId = details.channelId;
  if (!channelId || channelId === "unknown") {
    console.warn("[BRIDGE-STUDIO-ERR] detect=error_section skip=no_channelId — send as unknown");
    channelId = "unknown";
  }

  const meta = getStudioErrorTabMeta();
  const tabKind = meta.tabKind;
  const videoId = meta.videoId;
  const pageLock = studioErrorPageLockKey(tabKind, videoId);
  const key = studioErrorDedupKey(channelId, tabKind, videoId);
  const sendDetails = {
    ...details,
    channelId,
    tabKind,
    videoId,
    pageUrl: details.pageUrl || meta.href,
  };

  if (!studioErrorKeysReady) {
    pendingStudioError = sendDetails;
    return;
  }

  if (studioErrorPageLocked.has(pageLock) || studioErrorNotifiedKeys.has(key)) {
    console.warn("[BRIDGE-STUDIO-ERR] detect=error_section skip=already_notified", key);
    return;
  }

  // Claim BEFORE async send — content.js + poll share this key
  studioErrorPageLocked.add(pageLock);
  studioErrorNotifiedKeys.add(key);
  persistStudioErrorNotifiedKeys();
  studioErrorAbsentPolls = 0;

  const message = buildStudioPageErrorMessage(sendDetails);
  const notifyType = studioNotifyType(sendDetails);
  console.warn("[BRIDGE-STUDIO-ERR] detect=error_section send=start", {
    channelId,
    snippet: sendDetails.snippet,
    tabKind,
    notifyType,
    chat: fallbackChatIdForType(notifyType),
  });

  if (isExtensionContextValid()) {
    try {
      chrome.runtime.sendMessage({
        type: "YOUTUBE_STUDIO_PAGE_ERROR",
        channelId,
        channelName: sendDetails.channelName || channelId,
        pageUrl: sendDetails.pageUrl || "",
        snippet: sendDetails.snippet || "",
        videoId,
        tabKind,
        at: new Date().toISOString(),
      });
    } catch (err) {
      console.error("[BRIDGE-STUDIO-ERR] sendMessage failed:", err);
    }
  }

  postLogoutToBackend(message, notifyType)
    .then((ok) => {
      if (ok) {
        console.warn("[BRIDGE-STUDIO-ERR] send=backend_ok");
        return true;
      }
      console.warn("[BRIDGE-STUDIO-ERR] send=telegram_fallback chat=", fallbackChatIdForType(notifyType));
      return postStudioErrorToTelegram(message, notifyType);
    })
    .then((ok) => {
      console.warn("[BRIDGE-STUDIO-ERR] send=", ok ? "ok" : "failed");
      if (!ok) releaseStudioErrorClaim(key, pageLock, false);
    })
    .catch((err) => {
      console.error("[BRIDGE-STUDIO-ERR] notify error:", err);
      postStudioErrorToTelegram(message, notifyType)
        .then((ok) => {
          if (!ok) releaseStudioErrorClaim(key, pageLock, false);
        })
        .catch(() => releaseStudioErrorClaim(key, pageLock, false));
    });
}

function triggerStudioErrorCheck(trigger) {
  const found = findStudioErrorSection();
  if (!found) {
    studioErrorCheckPending = false;
    if (trigger !== "poll") {
      console.warn("[BRIDGE-STUDIO-ERR] detect=none trigger=", trigger);
    }
    if (trigger === "poll") noteStudioErrorAbsent();
    return;
  }
  studioErrorAbsentPolls = 0;

  const meta = getStudioErrorTabMeta();
  const pageLock = studioErrorPageLockKey(meta.tabKind, meta.videoId);
  if (studioErrorPageLocked.has(pageLock)) {
    console.warn("[BRIDGE-STUDIO-ERR] detect=error_section skip=in_flight", pageLock);
    return;
  }
  const guessId = lastKnownChannelId || getChannelIdFromUrl();
  if (
    guessId &&
    studioErrorNotifiedKeys.has(
      studioErrorDedupKey(guessId, meta.tabKind, meta.videoId),
    )
  ) {
    console.warn("[BRIDGE-STUDIO-ERR] skip — already notified this episode:", guessId);
    return;
  }
  if (studioErrorCheckPending) return;
  studioErrorCheckPending = true;

  console.warn("[BRIDGE-STUDIO-ERR] ytcp-error-section detected via:", trigger, found.snippet);
  getChannelIdFallback((ch) => {
    studioErrorCheckPending = false;
    fireBridgeStudioPageError({
      channelId: ch,
      channelName: lastKnownChannelName || ch || "",
      pageUrl: meta.href,
      snippet: found.snippet,
      videoId: meta.videoId,
      tabKind: meta.tabKind,
    });
  });
}

let lastLogoutSendAt = 0;

function sendClaimedLogout(channelId, channelName, reason) {
  let message;
  try {
    message = buildLogoutNotifyMessage(channelId, channelName, reason);
  } catch (err) {
    console.error("[BRIDGE-LOGOUT] build message failed:", err);
    releaseLogoutClaim(channelId);
    return;
  }

  if (Date.now() - lastLogoutSendAt < 1000) {
    console.warn("[BRIDGE-LOGOUT] detect=signed_out skip=dup_1s", channelId);
    return;
  }
  lastLogoutSendAt = Date.now();

  console.warn("[BRIDGE-LOGOUT] detect=signed_out send=start", { channelId, reason });

  const send = () =>
    postLogoutToBackend(message)
      .catch((err) => {
        console.error("[BRIDGE-LOGOUT] backend error:", err);
        return false;
      })
      .then((ok) => {
        if (ok) {
          console.warn("[BRIDGE-LOGOUT] send=backend_ok");
          return true;
        }
        console.warn("[BRIDGE-LOGOUT] send=telegram_fallback chat=", DEFAULT_LOGOUT_CHAT_ID);
        return postLogoutToTelegram(message);
      });

  const runSend = () => {
    const locks = navigator.locks;
    if (!locks?.request) return send();
    return locks.request(
      `yt-studio-logout-notify:${channelId}`,
      { ifAvailable: true },
      (lock) => {
        if (!lock) {
          console.warn("[BRIDGE-LOGOUT] detect=signed_out skip=lock_busy", channelId);
          return "busy";
        }
        return send();
      },
    );
  };

  const startSend = () =>
    runSend()
      .then((ok) => {
        if (ok === "busy") {
          console.warn("[BRIDGE-LOGOUT] skip=lock_busy — keep claim, no mark delivered");
          return;
        }
        console.warn("[BRIDGE-LOGOUT] send=", ok ? "ok" : "failed");
        if (ok) markLogoutDelivered(channelId);
        else releaseLogoutClaim(channelId);
      })
      .catch((err) => {
        console.error("[BRIDGE-LOGOUT] notify error:", err);
        releaseLogoutClaim(channelId);
      });

  try {
    chrome.storage.local.get({ logoutNotifySentAt: {} }, (result) => {
      if (chrome.runtime.lastError) {
        startSend();
        return;
      }
      const at = Number(result.logoutNotifySentAt?.[channelId]) || 0;
      if (at && Date.now() - at < LOGOUT_CROSS_TAB_DEDUP_MS) {
        console.warn("[BRIDGE-LOGOUT] detect=signed_out skip=already_delivered", channelId);
        return;
      }
      startSend();
    });
  } catch {
    startSend();
  }
}

function fireBridgeLogout(channelId, channelName, reason) {
  if (!channelId || channelId === "unknown") {
    console.warn("[BRIDGE-LOGOUT] detect=signed_out skip=no_channelId — send as unknown");
    channelId = "unknown";
  }
  if (logoutPageLocked || logoutNotifiedIds.has(channelId)) {
    console.warn("[BRIDGE-LOGOUT] detect=signed_out skip=already_claimed", channelId);
    return;
  }

  // Claim SYNCHRONOUSLY before storage-ready wait / fetch / telegram.
  logoutPageLocked = true;
  logoutClearedIds.delete(channelId);
  logoutNotifiedIds.add(channelId);
  persistLogoutNotifiedIds();
  logoutAbsentPolls = 0;

  if (!logoutNotifiedIdsReady) {
    pendingLogout = { channelId, channelName, reason };
    return;
  }

  sendClaimedLogout(channelId, channelName, reason);
}

function noteLogoutAbsent() {
  if (logoutNotifiedIds.size === 0) {
    logoutAbsentPolls = 0;
    logoutPageLocked = false;
    return;
  }
  logoutAbsentPolls += 1;
  if (logoutAbsentPolls < LOGOUT_RECOVER_POLLS) return;
  logoutAbsentPolls = 0;
  const channelId = lastKnownChannelId || getChannelIdFromUrl();
  if (channelId) {
    clearLogoutEpisode(channelId, "dialog_gone");
    return;
  }
  logoutPageLocked = false;
}

let logoutCheckPending = false;

function runLogoutCheckBody(trigger) {
  logoutCheckPending = false;
  const visible = isLogoutDialogVisible();
  if (!visible) {
    if (trigger !== "poll") {
      console.warn("[BRIDGE-LOGOUT] detect=none trigger=", trigger);
    }
    if (trigger === "init") recoverStaleLogoutIfIdle("init_no_dialog");
    else if (trigger === "poll") noteLogoutAbsent();
    return;
  }
  logoutAbsentPolls = 0;
  if (logoutPageLocked) {
    if (trigger !== "poll") {
      console.warn("[BRIDGE-LOGOUT] detect=signed_out skip=page_locked trigger=", trigger);
    }
    return;
  }
  const guessId = lastKnownChannelId || getChannelIdFromUrl();
  if (guessId && logoutNotifiedIds.has(guessId)) {
    if (trigger !== "poll") {
      console.warn("[BRIDGE-LOGOUT] detect=signed_out skip=already_notified", guessId);
    }
    return;
  }
  console.warn("[BRIDGE-LOGOUT] detect=signed_out send=claim trigger=", trigger);
  getChannelIdFallback((ch) => {
    const name = lastKnownChannelName || ch || "";
    fireBridgeLogout(ch, name, "signed_out_dialog");
  });
}

function triggerLogoutCheck(trigger) {
  if (logoutCheckPending) return;
  logoutCheckPending = true;
  setTimeout(() => runLogoutCheckBody(trigger), 150);
}

/**
 * Kiểm tra logout ngay qua microtask — không bị Chrome timer throttle khi tab background.
 * Dùng khi MutationObserver phát hiện dialog: YouTube có thể vừa mở tab accounts.google.com
 * và Chrome focus sang tab đó, khiến Studio tab vào background trước khi setTimeout(150ms) chạy.
 * Microtask không bị throttle (chạy trong cùng task queue với MutationObserver callback).
 */
function triggerLogoutCheckImmediate() {
  Promise.resolve().then(() => {
    if (logoutPageLocked) return;
    const guessId = lastKnownChannelId || getChannelIdFromUrl();
    if (guessId && logoutNotifiedIds.has(guessId)) return;
    if (!isLogoutDialogVisible()) return;
    logoutAbsentPolls = 0;
    console.warn("[BRIDGE-LOGOUT] detect=signed_out send=claim trigger=dialog_immediate");
    getChannelIdFallback((ch) => {
      const name = lastKnownChannelName || ch || "";
      fireBridgeLogout(ch, name, "signed_out_dialog");
    });
  });
}

function startBridgeLogoutWatch() {
  // MutationObserver: chỉ trigger khi có element dialog-type được thêm vào DOM
  const dialogSelectorStr = DIALOG_SELECTORS.join(",");
  const observer = new MutationObserver((mutations) => {
    let needCheck = false;
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        try {
          // Node chính là dialog
          if (node.matches && node.matches(dialogSelectorStr)) {
            needCheck = true;
            break;
          }
          // Node chứa dialog bên trong
          if (node.querySelector && node.querySelector(dialogSelectorStr)) {
            needCheck = true;
            break;
          }
          const tag = (node.tagName || "").toLowerCase();
          if (
            tag === "ytcp-error-section" ||
            tag === "yta-explore-page" ||
            (node.querySelector &&
              node.querySelector("ytcp-error-section, yta-explore-page"))
          ) {
            triggerStudioErrorCheck("error_section_added");
          }
        } catch { /* ignore */ }
      }
      if (needCheck) break;
    }
    if (needCheck) {
      // Immediate: microtask không bị timer throttle — gửi ngay kể cả khi tab vừa vào background.
      triggerLogoutCheckImmediate();
      // Delayed 150ms: bắt content render async của custom element (content chưa có khi observer fires).
      triggerLogoutCheck("dialog_added");
    }
  });

  function attachObserver() {
    const target = document.body || document.documentElement;
    observer.observe(target, { childList: true, subtree: true });
    // Check ngay lần đầu (dialog / error-section có thể đã visible)
    triggerLogoutCheck("init");
    triggerStudioErrorCheck("init");
  }

  if (document.body) {
    attachObserver();
  } else {
    document.addEventListener("DOMContentLoaded", attachObserver);
  }

  // visibilitychange: tab vừa trở thành active → check ngay, không chờ poll tiếp theo.
  // Bắt dialog đã xuất hiện khi tab đang background mà throttle làm poll bị chậm.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    console.warn("[BRIDGE] tab visible — checking logout/error immediately");
    triggerLogoutCheckImmediate();
    triggerLogoutCheck("visibility_visible");
    triggerStudioErrorCheck("visibility_visible");
  });

  // Polling 2s — fallback cho trường hợp dialog re-use (không add node mới, chỉ đổi nội dung)
  let pollCount = 0;
  setInterval(() => {
    pollCount++;
    if (pollCount % 5 === 1) {
      console.warn("[BRIDGE] alive — lastKnownChannelId:", lastKnownChannelId || "(none yet)", "apiKey:", cachedApiKey ? "yes" : "no");
    }
    triggerLogoutCheck("poll");
    triggerStudioErrorCheck("poll");
  }, 2000);
}

cacheApiConfig();
wipeStaleAlertLocksOnce(() => {
  loadLogoutNotifiedIds();
  watchLogoutNotifiedStorage();
  loadStudioErrorNotifiedKeys();
  startBridgeLogoutWatch();
});
