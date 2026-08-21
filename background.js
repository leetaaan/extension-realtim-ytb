// background.js - Service worker to run SMM order syncing in background
importScripts(
  "channel-name-utils.js",
  "telegram-alert-format.js",
  "auth-logout-utils.js",
  "studio-tab-registry.js",
  "telegram.js",
  "api-call-state.js",
);

/**
 * Giữ service worker sống trong khi chạy task async (MV3 keepAlive trick).
 * Tạo một WebSocket dummy để Chrome không kill SW trước khi task xong.
 */
function withKeepAlive(fn) {
  return new Promise((resolve, reject) => {
    let keepAliveInterval = null;
    // Ping alarm để giữ SW không bị kill
    function startPing() {
      keepAliveInterval = setInterval(() => {
        chrome.storage.local.get("__ping__", () => {});
      }, 20000);
    }
    function stopPing() {
      if (keepAliveInterval) {
        clearInterval(keepAliveInterval);
        keepAliveInterval = null;
      }
    }
    startPing();
    Promise.resolve()
      .then(() => fn())
      .then((result) => { stopPing(); resolve(result); })
      .catch((err) => { stopPing(); reject(err); });
  });
}

const AUTH_LOGOUT_DEDUP_MS = 60 * 1000;
const recentAuthLogoutAt = new Map();

// Fallback bot + chat (giống bridge.js) — dùng khi API key chưa cấu hình.
const BG_STAGING_BOT_TOKEN = "8776691837:AAHvCsQs49XVWXGuMsvG8Jx3sBar4oN7T4w";
const BG_PRODUCTION_BOT_TOKEN = "8813241112:AAE7W7sHzoQBVdRGoYFnLjUBHKOrWjjAHDA";
const BG_STAGING_LOGOUT_CHAT_ID = "-5067591202";
const BG_PRODUCTION_LOGOUT_CHAT_ID = "-5143804608";

function isProductionApiEndpoint(endpoint) {
  return String(endpoint || "").toLowerCase().includes("seeding-api.gmasocial.net");
}

async function sendLogoutTelegramDirect(message) {
  // Chỉ production khi user ghi đúng host gmasocial. Endpoint trống / staging → nhóm staging.
  let production = false;
  try {
    const stored = await chrome.storage.local.get({ apiEndpoint: "" });
    production = isProductionApiEndpoint(stored.apiEndpoint);
  } catch {
    production = false;
  }
  const botToken = production ? BG_PRODUCTION_BOT_TOKEN : BG_STAGING_BOT_TOKEN;
  const chatId = production ? BG_PRODUCTION_LOGOUT_CHAT_ID : BG_STAGING_LOGOUT_CHAT_ID;
  console.warn("[BG-LOGOUT] telegram target:", production ? "production" : "staging", chatId);
  if (!botToken || !chatId) return false;
  try {
    const resp = await fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: message,
          parse_mode: "HTML",
        }),
      },
    );
    const body = await resp.json().catch(() => ({}));
    console.warn("[BG-LOGOUT] telegram direct status:", resp.status, "ok:", body.ok, body.description || "");
    return Boolean(body.ok);
  } catch (err) {
    console.error("[BG-LOGOUT] telegram direct failed:", err.message);
    return false;
  }
}

const STUDIO_TAB_URL_PATTERNS = ["*://studio.youtube.com/*"];
const CHANNEL_RECENT_ACTIVE_MS = 600000;

async function getOpenStudioChannelIds() {
  const tabLists = await Promise.all(
    STUDIO_TAB_URL_PATTERNS.map((url) => chrome.tabs.query({ url })),
  );
  const allTabs = tabLists.flat();
  const ids = new Set();
  let hasVideoDetailTab = false;

  for (const tab of allTabs) {
    const url = tab.url || "";
    if (!AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(url)) continue;
    if (AuthLogoutUtils.isVideoDetailAnalyticsUrl(url)) {
      hasVideoDetailTab = true;
    }
    const channelId =
      AuthLogoutUtils.resolveChannelIdFromStudioUrl(url) ||
      StudioTabRegistry.studioTabById.get(tab.id)?.channelId;
    if (channelId) ids.add(channelId);
  }

  for (const registeredId of StudioTabRegistry.getRegisteredChannelIds()) {
    ids.add(registeredId);
  }

  // Tab video detail: URL không có UC — tin registry hoặc kênh vừa active trong storage
  if (hasVideoDetailTab && ids.size === 0) {
    const stored = await chrome.storage.local.get({ channels: {} });
    for (const [id, ch] of Object.entries(stored.channels || {})) {
      if (!id.startsWith("UC")) continue;
      const lastActive = ch.lastActive ? new Date(ch.lastActive) : null;
      if (
        lastActive &&
        Date.now() - lastActive.getTime() < CHANNEL_RECENT_ACTIVE_MS
      ) {
        ids.add(id);
      }
    }
  }

  return [...ids];
}

async function markChannelTabClosed(channelId, at) {
  const id = AuthLogoutUtils.normalizeChannelId(channelId);
  if (!id) return;
  const result = await chrome.storage.local.get({ channels: {} });
  const channels = result.channels || {};
  if (!channels[id]) {
    channels[id] = {
      channelId: id,
      channelName: "",
      history: [],
      lastActive: null,
    };
  }
  channels[id].studioTabClosedAt = at || new Date().toISOString();
  await chrome.storage.local.set({ channels });
}

/**
 * Tab analytics chi tiết video: /analytics/.../explore?entity_type=VIDEO
 * Không phải tab overview kênh → không đánh dấu kênh offline khi đóng.
 * Delegate sang AuthLogoutUtils để tránh logic bị tách đôi.
 */
function isVideoDetailAnalyticsUrl(url) {
  return AuthLogoutUtils.isVideoDetailAnalyticsUrl(url);
}

const tabCloseNotifyInFlight = new Set();

async function handleStudioTabClosed(studioInfo, options = {}) {
  const channelId = AuthLogoutUtils.normalizeChannelId(studioInfo?.channelId);
  if (!channelId) return;

  // Tab analytics chi tiết video (entity_type=VIDEO):
  // Nếu kênh còn tab khác (overview) đang mở → chỉ log, không đánh dấu offline.
  // Nếu là tab cuối cùng → fall-through để đánh dấu kênh offline như bình thường.
  if (isVideoDetailAnalyticsUrl(studioInfo?.url || "")) {
    if (tabCloseNotifyInFlight.has(channelId)) return;

    if (options.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }

    const stored = await chrome.storage.local.get({ channels: {}, realtimeTasks: [] });
    const channels = stored.channels || {};
    const realtimeTasksVideo = stored.realtimeTasks || [];

    let videoId = "";
    try {
      videoId =
        new URL(studioInfo.url).searchParams.get("entity_id") || "";
    } catch {
      /* ignore */
    }

    // Tên kênh: ưu tiên task.channel_name (chính xác) → storage → fallback UC ID
    // Không dùng studioInfo.channelName vì có thể là tên video
    const taskForChannel = realtimeTasksVideo.find((t) => t.channel_id === channelId);
    const channelName =
      taskForChannel?.channel_name ||
      channels[channelId]?.channelName ||
      channelId;

    const history = channels[channelId]?.history || [];
    const videosSummary = history[0]?.videosSummary || [];
    const videoEntry = videoId
      ? videosSummary.find((v) => v.videoId === videoId)
      : null;
    const videoTitle = videoEntry?.title || "";

    // Chỉ notify nếu video này có đơn cụ thể
    function videoHasTask() {
      if (!videoId) return false;
      return realtimeTasksVideo.some(
        (t) =>
          t.channel_id === channelId &&
          (t.videos || []).some((v) => v.video_id === videoId),
      );
    }

    const openIds = await getOpenStudioChannelIds();
    if (openIds.includes(channelId)) {
      // Kênh vẫn còn tab khác đang theo dõi — log + notify riêng (nếu video có đơn)
      await StudioTabRegistry.writeExtensionDebugLog({
        kind: "video_detail_tab_closed",
        channelId,
        channelName,
        videoId,
        videoTitle,
        url: studioInfo.url,
        stillOpen: true,
      });
      console.warn(
        `[YT Background] Tab chi tiết video đóng — ${channelName} (${channelId}), videoId=${videoId}; kênh vẫn còn tab khác`,
      );
      // if (videoHasTask()) {
      //   await notifyVideoDetailTabClosed({ channelId, channelName, videoId, videoTitle });
      // }
      return;
    }

    // Không còn tab nào cho kênh này — log + notify (nếu video có đơn) rồi fall-through
    await StudioTabRegistry.writeExtensionDebugLog({
      kind: "video_detail_tab_closed",
      channelId,
      channelName,
      videoId,
      videoTitle,
      url: studioInfo.url,
      stillOpen: false,
    });
    console.warn(
      `[YT Background] Tab chi tiết video đóng (tab cuối) — ${channelName} (${channelId}), videoId=${videoId}; đánh dấu kênh offline`,
    );
    // if (videoHasTask()) {
    //   await notifyVideoDetailTabClosed({ channelId, channelName, videoId, videoTitle });
    // }
    // fall-through → xử lý offline bên dưới
  }

  if (tabCloseNotifyInFlight.has(channelId)) {
    return;
  }
  tabCloseNotifyInFlight.add(channelId);

  try {
    if (options.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }

    const openIds = await getOpenStudioChannelIds();
    if (openIds.includes(channelId)) {
      await StudioTabRegistry.writeExtensionDebugLog({
        kind: "tab_closed_skipped",
        channelId,
        reason: "still_open",
        openIds,
      });
      return;
    }

    const stored = await chrome.storage.local.get({
      channels: {},
      realtimeTasks: [],
    });
    const channels = stored.channels || {};

    if (!channels[channelId]) {
      channels[channelId] = {
        channelId,
        channelName: studioInfo.channelName || "",
        history: [],
        lastActive: null,
      };
    }

    const channelName =
      studioInfo.channelName || channels[channelId].channelName || "";

    await chrome.storage.local.set({ channels });
    await markChannelTabClosed(channelId);

    await StudioTabRegistry.writeExtensionDebugLog({
      kind: "tab_closed",
      channelId,
      source: options.source || "tabs",
    });

    const affectedOrders = TelegramAlertFormat.buildAffectedOrdersFromTasks(
      stored.realtimeTasks || [],
      channels,
      [channelId],
    );

    console.warn(
      `[YT Background] Studio tab closed for ${channelName || channelId}; đã đánh dấu, không gửi Telegram`,
    );

    // await notifyChannelTabClosed({ channelId, channelName, affectedOrders });
  } finally {
    tabCloseNotifyInFlight.delete(channelId);
  }
}

const API_LABEL_A = "API A — GET realtime-view-orders";
const API_LABEL_B = "API B — POST realtime-view-data/batch";
const API_BASE_FINGERPRINT_KEY = "apiBaseFingerprint";

/** Heartbeat ping — 60s/lần. Alarm 1 phút + content script trigger (debounce 55s). */
const HEARTBEAT_RETRY_ATTEMPTS = 3;
const HEARTBEAT_RETRY_DELAY_MS = 5 * 1000;
/** Debounce: tránh ping 2 lần cùng lúc khi alarm + content script cùng fire. */
const HEARTBEAT_MIN_INTERVAL_MS = 55 * 1000;

/** Video-heartbeat — ping 1 phút/lần, tương tự channel-heartbeat. */
const VIDEO_HEARTBEAT_MIN_INTERVAL_MS = 55 * 1000;

/**
 * Persist heartbeat timestamps vào session storage — survive service worker restart.
 * chrome.storage.session tồn tại suốt browser session, xóa khi browser đóng.
 */
async function getHeartbeatTimestamps() {
  const { lastHeartbeatSubmitAt = 0, lastVideoHeartbeatAt = 0 } =
    await chrome.storage.session.get({
      lastHeartbeatSubmitAt: 0,
      lastVideoHeartbeatAt: 0,
    });
  return { lastHeartbeatSubmitAt, lastVideoHeartbeatAt };
}

async function maybeSubmitChannelHeartbeat(reason = "alarm") {
  const now = Date.now();
  const { lastHeartbeatSubmitAt } = await getHeartbeatTimestamps();
  if (now - lastHeartbeatSubmitAt < HEARTBEAT_MIN_INTERVAL_MS) {
    const ago = Math.round((now - lastHeartbeatSubmitAt) / 1000);
    console.warn(
      `[heartbeat] skipped (${reason}) — too soon (last ${ago}s ago)`,
    );
    return;
  }
  await chrome.storage.session.set({ lastHeartbeatSubmitAt: now });
  await submitChannelHeartbeat(reason);
}

const SYNC_REASON = {
  NO_API_CONFIG: "no_api_config",
  NO_TASKS: "no_tasks",
  NO_ACTIVE_CHANNELS: "no_active_channels",
  NO_PAYLOAD: "no_payload",
  SUCCESS: "success",
  ERROR: "error",
};

async function writeSyncStatus(reason, detail = "") {
  await chrome.storage.local.set({
    syncStatus: {
      reason,
      detail: String(detail || "").slice(0, 200),
      updatedAt: new Date().toISOString(),
    },
  });
}

/** Host mặc định — khớp host_permissions trong manifest.json */
const DEFAULT_API_ENDPOINT = "https://seeding-api.gmasocial.net";
const API_PUBLIC_PATH = "/ytb-like/api/v1/public";

function normalizeApiEndpoint(raw) {
  const text = String(raw || "").trim() || DEFAULT_API_ENDPOINT;
  return text.replace(/\/+$/, "");
}

function buildApiBase(endpoint) {
  const normalized = normalizeApiEndpoint(endpoint);
  if (!/^https?:\/\//i.test(normalized)) {
    return "";
  }
  return `${normalized}${API_PUBLIC_PATH}`;
}

/** Cache config trong memory — tránh đọc storage mỗi lần gọi API. */
let _apiConfigCache = null;
let _apiConfigCachedAt = 0;
const API_CONFIG_CACHE_TTL_MS = 30 * 1000;

function _invalidateApiConfigCache() {
  _apiConfigCache = null;
  _apiConfigCachedAt = 0;
}

async function getApiConfig() {
  const now = Date.now();
  if (_apiConfigCache && now - _apiConfigCachedAt < API_CONFIG_CACHE_TTL_MS) {
    return _apiConfigCache;
  }
  const stored = await chrome.storage.local.get({
    apiEndpoint: "",
    apiKey: "",
  });
  const apiEndpoint = normalizeApiEndpoint(stored.apiEndpoint);
  const apiBase = buildApiBase(apiEndpoint);
  const apiKey = String(stored.apiKey || "").trim();
  let apiHost = "";
  try {
    apiHost = new URL(apiEndpoint).host;
  } catch {
    apiHost = "";
  }
  _apiConfigCache = { apiEndpoint, apiBase, apiKey, apiHost };
  _apiConfigCachedAt = now;
  return _apiConfigCache;
}

/** Đổi API base → reset state để test lại được cảnh báo ok→error. */
async function ensureApiBaseFingerprintSync() {
  const { apiEndpoint } = await getApiConfig();
  const fp = apiEndpoint || "";
  const stored = await chrome.storage.local.get({
    [API_BASE_FINGERPRINT_KEY]: "",
  });
  if (stored[API_BASE_FINGERPRINT_KEY] === fp) return;
  await ApiCallState.resetAllToOk();
  await chrome.storage.local.set({ [API_BASE_FINGERPRINT_KEY]: fp });
  console.warn("[YT Background] API base đổi — đã reset apiCallState:", fp);
}

async function getActiveChannelIds(channels) {
  const openSet = new Set(await getOpenStudioChannelIds());
  const registeredSet = new Set(StudioTabRegistry.getRegisteredChannelIds());

  return Object.keys(channels).filter((id) => {
    if (!id.startsWith("UC")) return false;
    const channel = channels[id];
    const lastActiveTime = channel.lastActive
      ? new Date(channel.lastActive)
      : null;
    if (
      !lastActiveTime ||
      Date.now() - lastActiveTime.getTime() >= CHANNEL_RECENT_ACTIVE_MS
    ) {
      return false;
    }
    // Tab đã đóng (studioTabClosedAt mới hơn lastActive) → không active
    const tabClosedAt = channel.studioTabClosedAt
      ? new Date(channel.studioTabClosedAt)
      : null;
    if (tabClosedAt && tabClosedAt >= lastActiveTime) return false;

    return openSet.has(id) || registeredSet.has(id);
  });
}

/** Kênh còn lastActive gần đây nhưng không còn tab Studio → đóng tab + Telegram. */
async function reconcileChannelsWithoutOpenTabs() {
  const openSet = new Set(await getOpenStudioChannelIds());
  const stored = await chrome.storage.local.get({ channels: {} });
  const channels = stored.channels || {};

  for (const [channelId, channel] of Object.entries(channels)) {
    if (openSet.has(channelId)) continue;

    const lastActiveTime = channel.lastActive
      ? new Date(channel.lastActive)
      : null;
    if (
      !lastActiveTime ||
      Date.now() - lastActiveTime > CHANNEL_RECENT_ACTIVE_MS
    ) {
      continue;
    }

    const tabClosedAt = channel.studioTabClosedAt
      ? new Date(channel.studioTabClosedAt)
      : null;
    if (tabClosedAt && tabClosedAt >= lastActiveTime) continue;

    await handleStudioTabClosed(
      { channelId, url: "" },
      { source: "reconcile" },
    );
  }
}

/**
 * Xóa channels không active quá 7 ngày khỏi storage.
 * Chạy mỗi giờ qua alarm "pruneStorage" — tránh storage phình to khi treo lâu dài.
 */
async function pruneStaleChannels() {
  const STALE_MS = 7 * 24 * 60 * 60 * 1000;
  const { channels } = await chrome.storage.local.get({ channels: {} });
  let pruned = 0;
  for (const [id, ch] of Object.entries(channels)) {
    const lastActive = ch.lastActive ? new Date(ch.lastActive).getTime() : 0;
    if (Date.now() - lastActive > STALE_MS) {
      delete channels[id];
      pruned++;
    }
  }
  if (pruned > 0) {
    await chrome.storage.local.set({ channels });
    console.warn(`[pruneStorage] Đã xóa ${pruned} kênh không active > 7 ngày`);
  }
}

function buildApiAFailureContext(channels, channelIds, realtimeTasks) {
  return {
    activeChannels: TelegramAlertFormat.buildActiveChannelSummaries(
      channels,
      channelIds,
    ),
    affectedOrders: TelegramAlertFormat.buildAffectedOrdersFromTasks(
      realtimeTasks,
      channels,
      channelIds,
    ),
  };
}

function buildApiBFailureContext(channels, payloadChannels) {
  const channelIds = [
    ...new Set((payloadChannels || []).map((ch) => ch.channel_id)),
  ];
  return {
    activeChannels: TelegramAlertFormat.buildActiveChannelSummaries(
      channels,
      channelIds,
    ),
    affectedOrders: TelegramAlertFormat.buildAffectedOrdersFromPayload(
      payloadChannels,
      channels,
    ),
  };
}

async function getTelegramTestContext(apiKind) {
  const stored = await chrome.storage.local.get({
    channels: {},
    realtimeTasks: [],
  });
  const channels = stored.channels || {};
  let channelIds = await getActiveChannelIds(channels);

  if (channelIds.length === 0) {
    const sample = TelegramAlertFormat.getSampleAlertContext();
    return {
      activeChannels: sample.activeChannels,
      affectedOrders:
        apiKind === "A" ? sample.ordersFromTasks : sample.ordersFromPayload,
      usedSample: true,
    };
  }

  if (apiKind === "A") {
    return {
      ...buildApiAFailureContext(channels, channelIds, stored.realtimeTasks),
      usedSample: false,
    };
  }

  const payloadChannels = [];
  (stored.realtimeTasks || []).forEach((task) => {
    if (!channelIds.includes(task.channel_id)) return;
    const channel = channels[task.channel_id];
    const latestHistory = channel?.history?.[0];
    const videosSummary = latestHistory?.videosSummary || [];
    const videoById = new Map(
      videosSummary.map((item) => [item.videoId, item]),
    );
    const videos = [];
    (task.videos || []).forEach((v) => {
      if (!videoById.has(v.video_id)) return;
      videos.push({
        order_id: v.order_id,
        video_id: v.video_id,
      });
    });
    if (videos.length > 0) {
      payloadChannels.push({ channel_id: task.channel_id, videos });
    }
  });

  if (payloadChannels.length === 0) {
    const sample = TelegramAlertFormat.getSampleAlertContext();
    return {
      activeChannels: TelegramAlertFormat.buildActiveChannelSummaries(
        channels,
        channelIds,
      ),
      affectedOrders: sample.ordersFromPayload,
      usedSample: true,
    };
  }

  return {
    ...buildApiBFailureContext(channels, payloadChannels),
    usedSample: false,
  };
}

function buildAuthLogoutAlertContext(channels, channelId, realtimeTasks) {
  const channelIds = channelId ? [channelId] : [];
  return {
    activeChannels: TelegramAlertFormat.buildActiveChannelSummaries(
      channels,
      channelIds,
    ),
    affectedOrders: TelegramAlertFormat.buildAffectedOrdersFromTasks(
      realtimeTasks,
      channels,
      channelIds,
    ),
  };
}

async function markChannelAuthLogout(channelId, reason, at) {
  const result = await chrome.storage.local.get({ channels: {} });
  const channels = result.channels || {};
  if (!channels[channelId]) {
    channels[channelId] = {
      channelId,
      channelName: "",
      history: [],
      lastActive: null,
    };
  }

  channels[channelId].authLogoutAt = at || new Date().toISOString();
  channels[channelId].authLogoutReason = reason || "unknown";
  delete channels[channelId].studioPageErrorAt;
  delete channels[channelId].studioPageErrorSnippet;
  await chrome.storage.local.set({ channels });
}

async function markChannelStudioPageError(channelId, snippet, at) {
  const result = await chrome.storage.local.get({ channels: {} });
  const channels = result.channels || {};
  if (!channels[channelId]) {
    channels[channelId] = {
      channelId,
      channelName: "",
      history: [],
      lastActive: null,
    };
  }
  channels[channelId].studioPageErrorAt = at || new Date().toISOString();
  channels[channelId].studioPageErrorSnippet = String(snippet || "").slice(0, 160);
  await chrome.storage.local.set({ channels });
}

async function handleAuthLogoutEvent(payload) {
  let channelId = payload.channelId;
  const fromBridge = Boolean(payload.fromBridge);
  console.warn("[DBG-LOGOUT] handleAuthLogoutEvent called:", { channelId, reason: payload.reason, fromBridge });

  const stored = await chrome.storage.local.get({
    channels: {},
    realtimeTasks: [],
    lastAuthLogoutNotifyAt: 0,
  });
  const channels = stored.channels || {};

  if (!channelId || channelId === "unknown") {
    const fallback = pickLatestTrackedChannel(channels);
    channelId = fallback?.channelId || "";
    console.warn("[DBG-LOGOUT] channelId fallback:", channelId || "(none)");
  }

  if (!channelId) {
    console.warn("[DBG-LOGOUT] SKIP — no tracked channel to report");
    return { ok: false, error: "no_channel" };
  }

  const lastAt = Math.max(
    recentAuthLogoutAt.get(channelId) || 0,
    Number(stored.lastAuthLogoutNotifyAt) || 0,
  );
  if (Date.now() - lastAt < AUTH_LOGOUT_DEDUP_MS) {
    console.warn("[DBG-LOGOUT] SKIP — dedup (last sent", Math.round((Date.now() - lastAt) / 1000), "s ago)");
    return { ok: true, skipped: "dedup" };
  }

  const channelName =
    payload.channelName || channels[channelId]?.channelName || channelId;

  await markChannelAuthLogout(channelId, payload.reason, payload.at);
  await chrome.storage.local.set({ youtubeSessionAlive: false });

  // Gửi thẳng Telegram từ service worker (có host_permissions, không bị CORS).
  // Không dựa BE: production server có thể chưa deploy chat ID nhóm mới.
  const reasonLabel = AuthLogoutUtils.formatAuthLogoutReason(payload.reason);
  const message = TelegramAlertFormat.buildLogoutNotifyMessage(
    channelId, channelName, reasonLabel, { source: fromBridge ? "bridge" : "background" },
  );

  console.warn(`[YT Background] Auth logout — gửi Telegram: ${channelName} (${channelId}): ${payload.reason}`);
  const sent = await sendLogoutTelegramDirect(message);
  if (!sent) {
    console.warn("[YT Background] Auth logout Telegram failed");
    return { ok: false, error: "telegram_failed" };
  }

  const now = Date.now();
  recentAuthLogoutAt.set(channelId, now);
  const stored2 = await chrome.storage.local.get({ logoutNotifySentAt: {} });
  const sentMap = stored2.logoutNotifySentAt || {};
  sentMap[channelId] = now;
  await chrome.storage.local.set({
    lastAuthLogoutNotifyAt: now,
    logoutNotifySentAt: sentMap,
  });
  console.warn(`[YT Background] Auth logout Telegram sent OK: ${channelName} (${channelId})`);
  return { ok: true };
}

const STUDIO_PAGE_ERROR_DEDUP_MS = 5 * 60 * 1000;
const recentStudioPageErrorAt = new Map();

async function handleStudioPageErrorEvent(payload) {
  const channelId = AuthLogoutUtils.normalizeChannelId(payload.channelId);
  if (!channelId || channelId === "unknown") return;

  const lastAt = recentStudioPageErrorAt.get(channelId) || 0;
  if (Date.now() - lastAt < STUDIO_PAGE_ERROR_DEDUP_MS) return;
  recentStudioPageErrorAt.set(channelId, Date.now());

  const stored = await chrome.storage.local.get({
    channels: {},
    realtimeTasks: [],
  });
  const channels = stored.channels || {};
  const channelName =
    payload.channelName || channels[channelId]?.channelName || channelId;

  await markChannelStudioPageError(
    channelId,
    payload.snippet,
    payload.at,
  );

  const affectedOrders = TelegramAlertFormat.buildAffectedOrdersFromTasks(
    stored.realtimeTasks || [],
    channels,
    [channelId],
  );

  // await notifyStudioPageError({
  //   channelId,
  //   channelName,
  //   pageUrl: payload.pageUrl || "",
  //   snippet: payload.snippet || "",
  //   videoId: payload.videoId || "",
  //   tabKind: payload.tabKind || "",
  //   affectedOrders,
  // });

  console.warn(
    `[YT Background] Studio page error for ${channelName} (${channelId})`,
  );
}

function collectChannelIdsFromStudioTabs(tabs) {
  const ids = new Set();
  for (const tab of tabs || []) {
    const url = tab.url || "";
    const fromUrl = AuthLogoutUtils.resolveChannelIdFromStudioUrl(url);
    const fromReg = StudioTabRegistry.studioTabById.get(tab.id)?.channelId;
    if (fromUrl) ids.add(fromUrl);
    if (fromReg) ids.add(fromReg);
  }
  for (const id of StudioTabRegistry.getRegisteredChannelIds()) ids.add(id);
  return [...ids];
}

/** Chạy từ background — không cần content.js / bridge.js còn sống. */
function detectSignedOutInPage() {
  const phrases = [
    "bạn hiện đã đăng xuất",
    "you have been signed out",
    "you've been signed out",
  ];
  function walk(node, parts) {
    if (!node) return;
    const t = node.innerText || node.textContent || "";
    if (t) parts.push(t);
    const els = node.querySelectorAll ? node.querySelectorAll("*") : [];
    for (const el of els) {
      if (el.shadowRoot) walk(el.shadowRoot, parts);
    }
  }
  const parts = [];
  walk(document.body || document.documentElement, parts);
  const text = parts.join(" ").toLowerCase();
  return phrases.some((p) => text.includes(p));
}

async function studioTabsHaveSignedOutDialog(tabs) {
  for (const tab of tabs || []) {
    if (!tab.id) continue;
    try {
      const injected = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: detectSignedOutInPage,
      });
      if (injected?.[0]?.result) return true;
    } catch (err) {
      console.warn("[SESSION] executeScript failed tab", tab.id, err.message);
    }
  }
  return false;
}

async function notifyLogoutForChannelIds(channelIds, reason, signInUrl) {
  const stored = await chrome.storage.local.get({ channels: {} });
  const channels = stored.channels || {};
  const targets = channelIds.length > 0
    ? channelIds
    : [pickLatestTrackedChannel(channels)?.channelId].filter(Boolean);
  console.warn("[SESSION] notify logout:", { reason, targets, signInUrl: String(signInUrl || "").slice(0, 120) });
  for (const channelId of targets) {
    await handleAuthLogoutEvent({
      channelId,
      channelName: channels[channelId]?.channelName || channelId,
      reason,
      signInUrl: signInUrl || "",
      at: new Date().toISOString(),
    });
  }
}

function detectGoogleAccountSignedOutInPage() {
  const t = String(
    document.body?.innerText || document.body?.textContent || "",
  ).toLowerCase();
  return (
    t.includes("đã đăng xuất") ||
    t.includes("da dang xuat") ||
    t.includes("signed out") ||
    t.includes("you are signed out")
  );
}

const googleSignInInspectAt = new Map();
const GOOGLE_SIGNIN_INSPECT_DEDUP_MS = 20 * 1000;

async function inspectGoogleSignInTab(tabId, signInUrl) {
  const last = googleSignInInspectAt.get(tabId) || 0;
  if (Date.now() - last < GOOGLE_SIGNIN_INSPECT_DEDUP_MS) return;

  let signedOut = false;
  try {
    const injected = await chrome.scripting.executeScript({
      target: { tabId },
      func: detectGoogleAccountSignedOutInPage,
    });
    signedOut = Boolean(injected?.[0]?.result);
  } catch (err) {
    console.warn("[SESSION] google sign-in inspect failed:", err.message);
  }

  if (!signedOut) {
    console.warn("[SESSION] google sign-in tab — chưa thấy chữ đăng xuất, bỏ qua");
    return;
  }
  googleSignInInspectAt.set(tabId, Date.now());

  const { channelIds } = await resolveLogoutTargets();
  if (channelIds.length === 0) {
    console.warn("[SESSION] google sign-in signed-out nhưng không có kênh tracked");
    return;
  }

  console.warn("[SESSION] google account signed-out — gửi logout ngay, không chờ tab Studio");
  await notifyLogoutForChannelIds(
    channelIds,
    AuthLogoutUtils.AUTH_LOGOUT_REASON.TAB_REDIRECT,
    signInUrl,
  );
}

async function scanOpenGoogleSignInTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: "*://accounts.google.com/*" });
    for (const tab of tabs) {
      if (!tab.id || !AuthLogoutUtils.isGoogleSignInUrl(tab.url || "")) continue;
      await inspectGoogleSignInTab(tab.id, tab.url);
    }
  } catch (err) {
    console.warn("[SESSION] scanOpenGoogleSignInTabs failed:", err.message);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || tab?.url || "";

  if (
    (changeInfo.status === "complete" || changeInfo.url) &&
    AuthLogoutUtils.isGoogleSignInUrl(url || tab?.url || "")
  ) {
    const signInUrl = url || tab?.url || "";
    withKeepAlive(() => inspectGoogleSignInTab(tabId, signInUrl)).catch((err) => {
      console.error("[SESSION] inspectGoogleSignInTab failed:", err);
    });
    // Account chooser render chữ "Đã đăng xuất" sau complete — kiểm tra lại 1.5s.
    chrome.alarms.create(`inspectGoogleSignIn:${tabId}`, { delayInMinutes: 0.03 });
  }

  if (url && AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(url)) {
    StudioTabRegistry.registerStudioTab(tabId, url);
    return;
  }

  if (
    changeInfo.status === "complete" &&
    tab?.url &&
    AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(tab.url)
  ) {
    StudioTabRegistry.registerStudioTab(tabId, tab.url);
    return;
  }

  if (
    url &&
    url.includes("studio.youtube.com/") &&
    !AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(url) &&
    StudioTabRegistry.studioTabById.has(tabId)
  ) {
    StudioTabRegistry.forgetStudioTab(tabId).catch(() => {});
    return;
  }

  if (
    url &&
    !url.includes("studio.youtube.com/") &&
    StudioTabRegistry.studioTabById.has(tabId)
  ) {
    StudioTabRegistry.forgetStudioTab(tabId).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  StudioTabRegistry.getStudioTabInfo(tabId)
    .then(async (studioInfo) => {
      await StudioTabRegistry.forgetStudioTab(tabId);
      if (!studioInfo?.channelId) {
        await StudioTabRegistry.writeExtensionDebugLog({
          kind: "tab_removed_untracked",
          tabId,
        });
        return;
      }
      await handleStudioTabClosed(studioInfo, { source: "onRemoved" });
    })
    .catch((err) => {
      console.error("[YT Background] onRemoved handler failed:", err);
    });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "RECONCILE_STUDIO_TABS") {
    reconcileChannelsWithoutOpenTabs()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "STUDIO_TAB_CLOSED") {
    const channelId = message.channelId;
    if (!channelId) {
      sendResponse({ ok: false, error: "missing channelId" });
      return true;
    }
    handleStudioTabClosed(
      {
        channelId,
        url: message.url || "",
        channelName: message.channelName || "",
      },
      { source: message.source || "content", delayMs: 150 },
    )
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "YOUTUBE_AUTH_LOGOUT") {
    withKeepAlive(() => handleAuthLogoutEvent({ ...message, fromBridge: true }))
      .then((result) => sendResponse({ ok: result?.ok !== false, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "YOUTUBE_STUDIO_PAGE_ERROR") {
    handleStudioPageErrorEvent(message)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "SUBMIT_HEARTBEAT_NOW") {
    maybeSubmitChannelHeartbeat("content_script")
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "STUDIO_CHANNEL_REGISTERED") {
    const channelId = AuthLogoutUtils.normalizeChannelId(message.channelId);
    let tabId = sender.tab?.id;

    (async () => {
      if (!tabId && channelId) {
        const tabs = await chrome.tabs.query({ url: "*://studio.youtube.com/*" });
        const byUrl = tabs.find(
          (t) => message.url && (t.url || "") === message.url,
        );
        const videoTab = tabs.find((t) =>
          AuthLogoutUtils.isVideoDetailAnalyticsUrl(t.url || ""),
        );
        tabId = byUrl?.id || videoTab?.id;
      }
      if (tabId && channelId) {
        StudioTabRegistry.registerStudioTabChannel(
          tabId,
          channelId,
          message.url || sender.tab?.url || "",
        );
      }
      if (channelId) {
        // Tab mới mở — bypass guard 2 phút, fetch task ngay sau 2s debounce
        lastFetchTasksAt = 0;
        scheduleFetchRealtimeTasks(2000);
        markYoutubeSessionAlive().catch(() => {});
      }
    })()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "GET_OPEN_STUDIO_CHANNEL_IDS") {
    getOpenStudioChannelIds()
      .then((ids) => sendResponse({ ok: true, channelIds: ids }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "GET_STUDIO_TAB_ENTRIES") {
    (async () => {
      const tabLists = await Promise.all(
        STUDIO_TAB_URL_PATTERNS.map((p) => chrome.tabs.query({ url: p })),
      );
      const allTabs = tabLists.flat();
      const stored = await chrome.storage.local.get({ channels: {} });
      const channels = stored.channels || {};
      const entries = [];
      for (const tab of allTabs) {
        const url = tab.url || "";
        if (!AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(url)) continue;
        const isVideo = AuthLogoutUtils.isVideoDetailAnalyticsUrl(url);
        const videoId = isVideo
          ? (AuthLogoutUtils.extractVideoIdFromStudioUrl(url) || "")
          : "";

        // Lấy channelId: URL → registry memory → session storage → storage channels
        let channelId =
          AuthLogoutUtils.resolveChannelIdFromStudioUrl(url) ||
          StudioTabRegistry.studioTabById.get(tab.id)?.channelId || "";

        if (!channelId) {
          // Session storage fallback (service worker restart)
          const info = await StudioTabRegistry.getStudioTabInfo(tab.id);
          channelId = info?.channelId || "";
        }

        if (!channelId && isVideo) {
          // Cuối cùng: tìm kênh nào gần nhất có history chứa videoId này
          for (const [id, ch] of Object.entries(channels)) {
            if (!id.startsWith("UC")) continue;
            const videos = ch.history?.[0]?.videosSummary || [];
            if (!videoId || videos.some((v) => v.videoId === videoId)) {
              channelId = id;
              break;
            }
          }
        }

        const ch = channelId ? channels[channelId] : null;
        entries.push({
          tabId: tab.id,
          channelId,
          channelName: ch?.channelName || "",
          url,
          isVideo,
          videoId,
          lastActive: ch?.lastActive || null,
        });
      }
      sendResponse({ ok: true, entries });
    })().catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "FETCH_REALTIME_TASKS_NOW") {
    fetchRealtimeTasks()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "PROBE_API_TELEGRAM") {
    probeSeedingApiHealth({ forceTelegram: !!message.force })
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "TELEGRAM_SEND_TEST") {
    sendTelegramTestMessage()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "TELEGRAM_TEST_SERVER_ERROR") {
    const status = Number(message.status) || 500;
    const apiKind = message.api === "A" ? "A" : "B";
    const apiLabel = apiKind === "A" ? API_LABEL_A : API_LABEL_B;

    getTelegramTestContext(apiKind)
      .then(async (ctx) => {
        const { apiHost } = await getApiConfig();
        await sendTelegramServerErrorTest({
          apiLabel,
          status,
          message:
            message.message ||
            `HTTP ${status} — mô phỏng lỗi kết nối server (test)`,
          host: apiHost,
          activeChannels: ctx.activeChannels,
          affectedOrders: ctx.affectedOrders,
        });
        sendResponse({
          ok: true,
          status,
          api: apiKind,
          usedSample: ctx.usedSample,
        });
      })
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});

function reloadOpenStudioTabs(reason) {
  Promise.all(
    STUDIO_TAB_URL_PATTERNS.map((url) =>
      chrome.tabs.query({ url }).then((tabs) => tabs || []),
    ),
  ).then((tabLists) => {
    const list = tabLists.flat();
    if (list.length === 0) return;
    console.warn(
      `[YT Background] Reload ${list.length} tab Studio sau ${reason} extension`,
    );
    for (const tab of list) {
      chrome.tabs.reload(tab.id).catch(() => {});
    }
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "update") {
    ApiCallState.resetAllToOk().catch((err) =>
      console.error("[YT Background] resetAllToOk on update:", err),
    );
    StudioTabRegistry.clearTabClosedNotifyDedup().catch(() => {});
    reloadOpenStudioTabs("cập nhật");
  }
  setupAlarms();
  StudioTabRegistry.syncStudioTabRegistryFromBrowser()
    .then(() => reconcileChannelsWithoutOpenTabs())
    .catch((err) =>
      console.error("[YT Background] syncStudioTabRegistry onInstalled:", err),
    );
  probeSeedingApiHealth().catch((err) =>
    console.error("[YT Background] probeSeedingApiHealth onInstalled:", err),
  );
  fetchRealtimeTasks().catch((err) =>
    console.error("[YT Background] fetchRealtimeTasks onInstalled:", err),
  );
  maybeSubmitChannelHeartbeat("onInstalled").catch((err) =>
    console.error("[YT Background] submitChannelHeartbeat onInstalled:", err),
  );
  probeYoutubeSession("onInstalled").catch((err) =>
    console.error("[YT Background] probeYoutubeSession onInstalled:", err),
  );
  chrome.storage.local.remove(["lastAuthLogoutNotifyAt"]).catch(() => {});
  recentAuthLogoutAt.clear();
  withKeepAlive(() => scanOpenGoogleSignInTabs()).catch((err) =>
    console.error("[SESSION] scanOpenGoogleSignInTabs onInstalled:", err),
  );

  if (
    chrome.sidePanel &&
    typeof chrome.sidePanel.setPanelBehavior === "function"
  ) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((error) =>
        console.error(
          "[YT Background] Failed to set sidePanel behavior:",
          error,
        ),
      );
  }
});

chrome.runtime.onStartup.addListener(() => {
  setupAlarms();
  StudioTabRegistry.syncStudioTabRegistryFromBrowser()
    .then(() => reconcileChannelsWithoutOpenTabs())
    .catch((err) =>
      console.error("[YT Background] syncStudioTabRegistry onStartup:", err),
    );
  probeSeedingApiHealth().catch((err) =>
    console.error("[YT Background] probeSeedingApiHealth onStartup:", err),
  );
  fetchRealtimeTasks().catch((err) =>
    console.error("[YT Background] fetchRealtimeTasks onStartup:", err),
  );
  maybeSubmitChannelHeartbeat("onStartup").catch((err) =>
    console.error("[YT Background] submitChannelHeartbeat onStartup:", err),
  );
  probeYoutubeSession("onStartup").catch((err) =>
    console.error("[YT Background] probeYoutubeSession onStartup:", err),
  );
  withKeepAlive(() => scanOpenGoogleSignInTabs()).catch((err) =>
    console.error("[SESSION] scanOpenGoogleSignInTabs onStartup:", err),
  );

  if (
    chrome.sidePanel &&
    typeof chrome.sidePanel.setPanelBehavior === "function"
  ) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((error) =>
        console.error(
          "[YT Background] Failed to set sidePanel behavior on startup:",
          error,
        ),
      );
  }
});

function setupAlarms() {
  chrome.alarms.clearAll(() => {
    chrome.alarms.create("fetchTasks", { periodInMinutes: 2 });
    chrome.alarms.create("submitBatch", { periodInMinutes: 1 });
    chrome.alarms.create("channelHeartbeat", { periodInMinutes: 1 });
    chrome.alarms.create("videoHeartbeat", { periodInMinutes: 1 });
    chrome.alarms.create("autoCycle", { periodInMinutes: 5 });
    chrome.alarms.create("reconcileStudioTabs", { periodInMinutes: 5 });
    chrome.alarms.create("pruneStorage", { periodInMinutes: 60 });
    chrome.alarms.create("sessionWatch", { periodInMinutes: 1 });
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  const run = async () => {
    if (alarm.name === "submitBatch") {
      await submitRealtimeData();
    } else if (alarm.name === "fetchTasks") {
      lastFetchTasksAt = Date.now();
      await fetchRealtimeTasks();
    } else if (alarm.name === "channelHeartbeat") {
      await maybeSubmitChannelHeartbeat("alarm");
    } else if (alarm.name === "videoHeartbeat") {
      await maybeSubmitVideoHeartbeat("alarm");
    } else if (alarm.name === "autoCycle") {
      await handleAutoCycle();
    } else if (alarm.name === "reconcileStudioTabs") {
      await reconcileChannelsWithoutOpenTabs();
    } else if (alarm.name === "pruneStorage") {
      await pruneStaleChannels();
    } else if (alarm.name === "sessionWatch" || alarm.name === "confirmSessionLoss") {
      await probeYoutubeSession(alarm.name);
    } else if (alarm.name.startsWith("inspectGoogleSignIn:")) {
      const tabId = Number(alarm.name.split(":")[1]);
      if (!tabId) return;
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      const signInUrl = tab?.url || "";
      if (!AuthLogoutUtils.isGoogleSignInUrl(signInUrl)) return;
      await inspectGoogleSignInTab(tabId, signInUrl);
    }
  };
  run().catch((err) =>
    console.error(`[YT Background] alarm ${alarm.name}:`, err),
  );
});

let fetchTasksDebounceTimer = null;
let fetchTasksScheduledAt = Infinity;
let lastFetchTasksAt = 0;
/** Tránh trigger fetchRealtimeTasks quá thường khi nhiều tab cùng write storage. */
const FETCH_TASKS_MIN_INTERVAL_MS = 2 * 60 * 1000;

/**
 * Debounce fetchRealtimeTasks.
 * Chỉ rút ngắn delay (nếu timer đang chờ lâu hơn), không kéo dài.
 * Guard minimum interval 2 phút để tránh bị trigger liên tục bởi storage.onChanged.
 */
function scheduleFetchRealtimeTasks(delayMs = 60000) {
  // Không schedule nếu vừa chạy trong khoảng FETCH_TASKS_MIN_INTERVAL_MS
  if (Date.now() - lastFetchTasksAt < FETCH_TASKS_MIN_INTERVAL_MS) return;
  const targetTime = Date.now() + delayMs;
  // Không overwrite nếu timer hiện tại sẽ fire sớm hơn
  if (fetchTasksDebounceTimer && targetTime >= fetchTasksScheduledAt) return;
  if (fetchTasksDebounceTimer) clearTimeout(fetchTasksDebounceTimer);
  fetchTasksScheduledAt = targetTime;
  fetchTasksDebounceTimer = setTimeout(() => {
    fetchTasksDebounceTimer = null;
    fetchTasksScheduledAt = Infinity;
    lastFetchTasksAt = Date.now();
    fetchRealtimeTasks().catch((err) =>
      console.error("[YT Background] fetchRealtimeTasks debounced:", err),
    );
  }, delayMs);
}

chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace !== "local") return;
  if (changes.apiEndpoint || changes.apiKey) {
    _invalidateApiConfigCache();
  }
  if (changes.channels) {
    scheduleFetchRealtimeTasks(8000);
  }
});

async function parseApiJsonResponse(response) {
  const text = await response.text();
  try {
    return { json: JSON.parse(text), raw: text };
  } catch {
    return { json: null, raw: text };
  }
}

function apiFailureMessage(json, response, raw) {
  if (json?.message) return json.message;
  if (json?.error_code !== undefined) return `error_code=${json.error_code}`;
  if (!response.ok) {
    const body = String(raw || "").trim();
    return body
      ? `HTTP ${response.status}: ${body.slice(0, 200)}`
      : `HTTP ${response.status}`;
  }
  if (raw) return raw.slice(0, 200);
  return "Phản hồi API không hợp lệ";
}

/**
 * Ghi kết quả gọi API vào state (apiA / apiB). Telegram chỉ khi phase đổi ok→error.
 * @param {string} apiHost - Truyền từ caller để tránh đọc storage lần thứ 3.
 */
async function recordApiCallResult(apiLabel, failureCtx, result, { apiHost = "" } = {}) {
  const ok = !!result.ok;
  let message = "";
  let status = 0;
  let errorCode;

  if (result.error) {
    message = result.error.message || String(result.error);
    status = 0;
  } else if (!ok) {
    message = apiFailureMessage(result.json, result.response, result.raw);
    status = result.response?.status ?? 0;
    errorCode = result.json?.error_code;
  } else {
    status = result.response?.status ?? 200;
  }

  console.warn(
    `[YT Background] ${apiLabel} ${ok ? "OK" : "FAIL"}:`,
    ok ? `HTTP ${status}` : message,
  );

  if (!apiHost) {
    ({ apiHost } = await getApiConfig());
  }
  const stateResult = await ApiCallState.applyFromApiLabel(
    apiLabel,
    {
      ok,
      status,
      message,
      apiLabel,
      errorCode,
      notifyOnTransition: result.notifyOnTransition !== false,
      forceNotify: !!result.forceNotify,
      isTest: !!result.isTest,
    },
    {
      message,
      status,
      host: apiHost,
      errorCode,
      ...failureCtx,
    },
  );

  if (!ok) {
    await StudioTabRegistry.writeExtensionDebugLog({
      kind: "api_failure",
      apiLabel,
      message,
      status,
      phase: stateResult.newPhase,
      transitioned: stateResult.transitioned,
      telegram: stateResult.telegram,
    });
  }

  return stateResult.telegram || { sent: false, skipped: true };
}

/**
 * Gọi API A tối thiểu — luôn chạy kể cả không có kênh active (để bắt 404 / mất mạng).
 */
async function probeSeedingApiHealth(options = {}) {
  const { apiBase, apiKey, apiHost } = await getApiConfig();
  if (!apiBase || !apiKey) {
    return {
      ok: false,
      status: 0,
      message: "Chưa cấu hình API URL hoặc API Key (tab Cài đặt)",
      telegram: { sent: false, skipped: true },
    };
  }

  const url = `${apiBase}/realtime-view-orders?format=channels&page=1&limit=1`;
  console.warn("[YT Background] API health probe GET", url);

  const stored = await chrome.storage.local.get({
    channels: {},
    realtimeTasks: [],
  });
  const channels = stored.channels || {};
  const channelIds = await getActiveChannelIds(channels);
  const failureCtx = buildApiAFailureContext(
    channels,
    channelIds,
    stored.realtimeTasks || [],
  );

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "X-Api-Key": apiKey,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    });
    const { json, raw } = await parseApiJsonResponse(response);

    if (!json || !response.ok || json.error_code !== 0 || !json.data) {
      const message = apiFailureMessage(json, response, raw);
      const status = response.status ?? 0;
      if (options.forceTelegram) {
        const telegram = await recordApiCallResult(API_LABEL_A, failureCtx, {
          ok: false,
          response,
          json,
          raw,
          forceNotify: true,
        }, { apiHost });
        return { ok: false, status, message, telegram };
      }
      console.warn("[YT Background] API health probe failed:", message);
      return {
        ok: false,
        status,
        message,
        telegram: { sent: false, skipped: true },
      };
    }

    return { ok: true, status: response.status, telegram: { sent: false } };
  } catch (err) {
    if (options.forceTelegram) {
      const telegram = await recordApiCallResult(API_LABEL_A, failureCtx, {
        ok: false,
        error: err,
        forceNotify: true,
      }, { apiHost });
      return {
        ok: false,
        status: 0,
        message: err.message || String(err),
        telegram,
      };
    }
    console.warn("[YT Background] API health probe error:", err);
    return {
      ok: false,
      status: 0,
      message: err.message || String(err),
      telegram: { sent: false, skipped: true },
    };
  }
}

/**
 * API A: Fetch active Realtime View Tasks (realtime-view-orders)
 */
async function fetchRealtimeTasks() {
  let channelIds = [];
  let channels = {};
  let realtimeTasks = [];

  try {
    await ensureApiBaseFingerprintSync();
    const { apiBase, apiKey, apiHost } = await getApiConfig();
    if (!apiBase || !apiKey) {
      return;
    }

    const result = await chrome.storage.local.get({
      channels: {},
      realtimeTasks: [],
    });
    channels = result.channels || {};
    realtimeTasks = result.realtimeTasks || [];
    channelIds = await getActiveChannelIds(channels);

    if (channelIds.length === 0) {
      await chrome.storage.local.set({
        realtimeTasks: [],
        lastTaskFetch: new Date().toISOString(),
      });
      await writeSyncStatus(
        SYNC_REASON.NO_ACTIVE_CHANNELS,
        "Cần tab Studio analytics trong 10 phút",
      );
      return;
    }

    const failureCtx = buildApiAFailureContext(
      channels,
      channelIds,
      realtimeTasks,
    );

    const params = new URLSearchParams();
    params.append("format", "channels");
    params.append("page", "1");
    params.append("limit", "100");
    params.append("channel_ids", channelIds.join(","));

    const url = `${apiBase}/realtime-view-orders?${params.toString()}`;
    console.warn("[YT Background] API A GET", url);

    const response = await fetch(url, {
      method: "GET",
      headers: {
        "X-Api-Key": apiKey,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    });

    const { json, raw } = await parseApiJsonResponse(response);

    if (!json || !response.ok || json.error_code !== 0 || !json.data) {
      await recordApiCallResult(API_LABEL_A, failureCtx, {
        ok: false,
        response,
        json,
        raw,
      }, { apiHost });
      return;
    }

    await recordApiCallResult(API_LABEL_A, failureCtx, {
      ok: true,
      response,
      json,
      raw,
    }, { apiHost });

    const tasks = json.data.channels || [];
    const activeSet = new Set(channelIds);
    const filteredTasks = tasks.filter((task) => {
      const id =
        AuthLogoutUtils.normalizeChannelId(task.channel_id) || task.channel_id;
      return id && activeSet.has(id);
    });

    let channelsUpdated = false;
    for (const task of filteredTasks) {
      const id =
        AuthLogoutUtils.normalizeChannelId(task.channel_id) || task.channel_id;
      if (!id || !String(id).startsWith("UC")) continue;
      if (channels[id]) {
        const name = task.channel_name || task.name || "";
        if (name && name !== id && channels[id].channelName !== name) {
          channels[id].channelName = name;
          channelsUpdated = true;
        }
      }
    }

    const storagePayload = {
      realtimeTasks: filteredTasks,
      lastTaskFetch: new Date().toISOString(),
    };
    if (channelsUpdated) {
      storagePayload.channels = channels;
    }
    await chrome.storage.local.set(storagePayload);

    if (filteredTasks.length === 0) {
      await writeSyncStatus(
        SYNC_REASON.NO_TASKS,
        "API A OK nhưng không có đơn realtime cho kênh đang active",
      );
    }
  } catch (err) {
    console.error(
      "[YT Background] Failed to fetch realtime-view-orders (API A):",
      err,
    );
    const failureCtx = buildApiAFailureContext(
      channels,
      channelIds,
      realtimeTasks,
    );
    await recordApiCallResult(API_LABEL_A, failureCtx, {
      ok: false,
      error: err,
    }, { apiHost });
  }
}

/**
 * API B: Submit matched realtime views to batch endpoint
 */
async function submitRealtimeData() {
  let failureCtx = { activeChannels: [], affectedOrders: [] };

  try {
    await ensureApiBaseFingerprintSync();
    const { apiBase, apiKey, apiHost } = await getApiConfig();
    if (!apiBase || !apiKey) {
      await writeSyncStatus(
        SYNC_REASON.NO_API_CONFIG,
        "Chưa cấu hình API Endpoint hoặc API Key",
      );
      return;
    }

    const result = await chrome.storage.local.get({
      channels: {},
      realtimeTasks: [],
    });
    const channels = result.channels || {};
    const tasks = result.realtimeTasks || [];

    if (tasks.length === 0) {
      await writeSyncStatus(
        SYNC_REASON.NO_TASKS,
        "Chưa có đơn realtime — kiểm tra API A hoặc kênh active",
      );
      return;
    }

    const openStudioIds = new Set(await getOpenStudioChannelIds());
    const payloadChannels = [];

    tasks.forEach((task) => {
      const channelId = task.channel_id;
      const channel = channels[channelId];
      if (!channel) return;

      if (!openStudioIds.has(channelId)) return;

      const lastActiveTime = channel.lastActive
        ? new Date(channel.lastActive)
        : null;
      const isOnline = lastActiveTime
        ? Date.now() - lastActiveTime < CHANNEL_RECENT_ACTIVE_MS
        : false;
      if (!isOnline) return;

      const latestHistory = channel.history && channel.history[0];
      const videosSummary = latestHistory
        ? latestHistory.videosSummary || []
        : [];

      const videosPayload = [];
      const videoById = new Map(
        videosSummary.map((item) => [item.videoId, item]),
      );

      task.videos.forEach((v) => {
        const matchedVideo = videoById.get(v.video_id);
        const viewCount48h = matchedVideo ? matchedVideo.views48h || 0 : 0;
        const views60m = matchedVideo ? matchedVideo.views60m || 0 : 0;

        videosPayload.push({
          order_id: v.order_id,
          video_id: v.video_id,
          view_count: viewCount48h,
          hourly_views: views60m,
        });
      });

      if (videosPayload.length > 0) {
        payloadChannels.push({
          channel_id: channelId,
          videos: videosPayload,
        });
      }
    });

    if (payloadChannels.length === 0) {
      await writeSyncStatus(
        SYNC_REASON.NO_PAYLOAD,
        "Chưa có view từ Studio (mở đúng trang analytics explore LATEST_ACTIVITY)",
      );
      return;
    }

    const payload = { channels: payloadChannels };
    failureCtx = buildApiBFailureContext(channels, payloadChannels);

    const response = await fetch(`${apiBase}/realtime-view-data/batch`, {
      method: "POST",
      headers: {
        "X-Api-Key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const { json, raw } = await parseApiJsonResponse(response);

    if (!json || !response.ok || json.error_code !== 0) {
      const failMessage = apiFailureMessage(json, response, raw);
      await chrome.storage.local.set({
        lastSubmitTime: new Date().toISOString(),
        lastSubmitStatus: failMessage,
      });
      await writeSyncStatus(SYNC_REASON.ERROR, failMessage);
      await recordApiCallResult(API_LABEL_B, failureCtx, {
        ok: false,
        response,
        json,
        raw,
      }, { apiHost });
      return;
    }

    await recordApiCallResult(API_LABEL_B, failureCtx, {
      ok: true,
      response,
      json,
      raw,
    }, { apiHost });

    const successMessage =
      json.message || (json.error_code === 0 ? "Success" : "Failed");
    await chrome.storage.local.set({
      lastSubmitTime: new Date().toISOString(),
      lastSubmitStatus: successMessage,
      lastSubmitPayload: payload,
    });
    await writeSyncStatus(SYNC_REASON.SUCCESS, successMessage);
  } catch (err) {
    console.error(
      "[YT Background] Failed to submit realtime batch data (API B):",
      err,
    );
    const failMessage = err.message || String(err);
    await chrome.storage.local.set({
      lastSubmitTime: new Date().toISOString(),
      lastSubmitStatus: failMessage,
    });
    await writeSyncStatus(SYNC_REASON.ERROR, failMessage);
    await recordApiCallResult(API_LABEL_B, failureCtx, {
      ok: false,
      error: err,
    }, { apiHost });
  }
}

/**
 * API C: POST video-heartbeat — ping định kỳ khi tab video detail đang mở.
 * Chỉ gửi video ID của tab video đang mở, không gửi toàn bộ task.
 * - Alarm "videoHeartbeat" mỗi 1 phút → gọi maybeSubmitVideoHeartbeat("alarm")
 */
async function maybeSubmitVideoHeartbeat(reason = "alarm") {
  const now = Date.now();
  const { lastVideoHeartbeatAt } = await getHeartbeatTimestamps();
  if (now - lastVideoHeartbeatAt < VIDEO_HEARTBEAT_MIN_INTERVAL_MS) return;

  // Chỉ lấy video ID từ tab video analytics chuyên biệt (/video/VIDEO_ID/analytics/)
  // Không dùng isVideoDetailAnalyticsUrl vì nó match cả channel analytics có entity_type=VIDEO
  const allTabs = await chrome.tabs.query({ url: "*://studio.youtube.com/video/*" });
  const openVideoIds = new Set();
  for (const t of allTabs) {
    const url = t.url || "";
    try {
      const path = new URL(url).pathname;
      if (!/^\/video\/[^/]+\/analytics\//i.test(path)) continue;
    } catch {
      continue;
    }
    const videoId = AuthLogoutUtils.extractVideoIdFromStudioUrl(url);
    if (videoId) openVideoIds.add(videoId);
  }
  if (openVideoIds.size === 0) return;

  const { apiBase, apiKey } = await getApiConfig();
  if (!apiBase || !apiKey) return;

  // Match video ID trong tab với orders để lấy order_id
  const { realtimeTasks } = await chrome.storage.local.get({
    realtimeTasks: [],
  });
  const videos = (realtimeTasks || []).flatMap((t) =>
    (t.videos || [])
      .filter((v) => openVideoIds.has(v.video_id))
      .map((v) => ({ order_id: v.order_id, video_id: v.video_id })),
  );
  if (videos.length === 0) return;

  // Persist timestamp vào session storage — survive service worker restart
  await chrome.storage.session.set({ lastVideoHeartbeatAt: now });

  console.warn(
    `[video-heartbeat] ${reason}: ping ${videos.length} video(s):`,
    videos.map((v) => v.video_id).join(", "),
  );

  try {
    const response = await fetch(`${apiBase}/video-heartbeat`, {
      method: "POST",
      headers: {
        "X-Api-Key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ videos }),
    });
    const { json } = await parseApiJsonResponse(response);
    if (!response.ok || (json?.error_code != null && json.error_code !== 0)) {
      console.warn("[video-heartbeat] failed:", response.status, json);
    }
  } catch (err) {
    console.warn("[video-heartbeat] error:", err.message);
  }
}

/**
 * POST channel-heartbeat — báo server các kênh extension đang theo dõi (60s/lần).
 * Gọi qua maybeSubmitChannelHeartbeat() để tránh ping trùng.
 */
async function submitChannelHeartbeat(reason = "alarm") {
  try {
    await ensureApiBaseFingerprintSync();
    const { apiBase, apiKey } = await getApiConfig();
    if (!apiBase || !apiKey) {
      return;
    }

    // Chỉ ping khi có tab channel thực sự — không ping khi chỉ mở tab video
    const allTabs = await chrome.tabs.query({ url: "*://studio.youtube.com/*" });
    const hasChannelTab = allTabs.some(
      (t) =>
        AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(t.url || "") &&
        !isVideoDetailAnalyticsUrl(t.url || ""),
    );
    if (!hasChannelTab) {
      console.warn("[heartbeat] skipped — no channel tab open (only video tabs)");
      return;
    }

    const stored = await chrome.storage.local.get({ channels: {}, realtimeTasks: [] });
    const channels = stored.channels || {};
    const realtimeTasks = stored.realtimeTasks || [];
    const channelsWithTasks = new Set(realtimeTasks.map((t) => t.channel_id).filter(Boolean));
    const allActiveIds = await getActiveChannelIds(channels);
    // Chỉ ping kênh đang có đơn — kênh không có task không cần heartbeat
    const channelIds = allActiveIds.filter((id) => channelsWithTasks.has(id));
    if (channelIds.length === 0) {
      console.warn("[heartbeat] skipped — no channels with tasks");
      return;
    }

    const url = `${apiBase}/channel-heartbeat`;
    console.warn(
      `[heartbeat] sent count=${channelIds.length} channels=[${channelIds.join(",")}] at ${new Date().toISOString()} reason=${reason}`,
    );

    let lastErr = null;
    for (let attempt = 1; attempt <= HEARTBEAT_RETRY_ATTEMPTS; attempt++) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "X-Api-Key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ channel_ids: channelIds }),
        });

        const { json, raw } = await parseApiJsonResponse(response);
        if (
          !response.ok ||
          (json?.error_code != null && json.error_code !== 0)
        ) {
          const msg = apiFailureMessage(json, response, raw);
          console.warn(
            `[heartbeat] FAILED retry ${attempt}/${HEARTBEAT_RETRY_ATTEMPTS}: ${msg}`,
          );
          lastErr = new Error(msg);
        } else {
          await chrome.storage.local.set({
            lastHeartbeatTime: new Date().toISOString(),
            lastHeartbeatChannelIds: channelIds,
          });
          console.warn(
            `[heartbeat] OK count=${channelIds.length} kênh (attempt ${attempt})`,
          );
          return;
        }
      } catch (err) {
        lastErr = err;
        console.warn(
          `[heartbeat] FAILED retry ${attempt}/${HEARTBEAT_RETRY_ATTEMPTS}: ${err.message}`,
        );
      }

      if (attempt < HEARTBEAT_RETRY_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, HEARTBEAT_RETRY_DELAY_MS));
      }
    }

    console.error(
      `[heartbeat] all ${HEARTBEAT_RETRY_ATTEMPTS} attempts failed:`,
      lastErr?.message,
    );
  } catch (err) {
    console.error("[YT Background] channel-heartbeat error:", err);
  }
}

async function handleAutoCycle() {
  try {
    const result = await chrome.storage.local.get({
      autoCycleEnabled: false,
      lastCycleIndex: 0,
    });
    if (!result.autoCycleEnabled) return;

    const allTabs = await chrome.tabs.query({ url: "*://studio.youtube.com/*" });
    const tabs = (allTabs || []).filter((tab) =>
      AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(tab.url || ""),
    );

    if (tabs.length === 0) return;

    let nextIndex = (result.lastCycleIndex + 1) % tabs.length;
    if (nextIndex >= tabs.length || nextIndex < 0) nextIndex = 0;

    const tab = tabs[nextIndex];

    if (tab.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.tabs.reload(tab.id);
    await chrome.storage.local.set({ lastCycleIndex: nextIndex });
  } catch (err) {
    console.error("[YT Background] Auto-Cycle failed:", err);
  }
}

// ─── Session logout detection (background-only) ─────────────────────────────
// Content script / bridge chết khi Chrome profile bị sign out.
// Background SW vẫn sống — bắt cookie Google/YouTube + alarm xác nhận.

const AUTH_COOKIE_NAMES = new Set([
  "SID",
  "HSID",
  "SSID",
  "SAPISID",
  "APISID",
  "LOGIN_INFO",
  "__Secure-1PSID",
  "__Secure-3PSID",
  "__Secure-1PAPISID",
  "__Secure-3PAPISID",
]);

function isAuthCookieDomain(domain) {
  const d = String(domain || "").replace(/^\./, "").toLowerCase();
  return (
    d === "youtube.com" ||
    d.endsWith(".youtube.com") ||
    d === "google.com" ||
    d.endsWith(".google.com")
  );
}

function pickLatestTrackedChannel(channels) {
  let best = null;
  let bestTime = -1;
  for (const [id, info] of Object.entries(channels || {})) {
    if (!id.startsWith("UC")) continue;
    const t = new Date(info?.lastActive || 0).getTime() || 0;
    if (t >= bestTime) {
      bestTime = t;
      best = { channelId: id, channelName: info?.channelName || id };
    }
  }
  return best;
}

async function hasYoutubeAuthCookies() {
  const checks = [
    { url: "https://www.youtube.com/", name: "LOGIN_INFO" },
    { url: "https://www.youtube.com/", name: "SID" },
    { url: "https://www.youtube.com/", name: "SAPISID" },
    { url: "https://www.youtube.com/", name: "__Secure-3PSID" },
    { url: "https://www.google.com/", name: "SID" },
    { url: "https://www.google.com/", name: "SAPISID" },
    { url: "https://www.google.com/", name: "__Secure-3PSID" },
  ];
  for (const spec of checks) {
    try {
      const cookie = await chrome.cookies.get(spec);
      if (cookie?.value) return true;
    } catch (err) {
      console.warn("[SESSION] cookie get failed:", spec.name, spec.url, err.message);
    }
  }
  return false;
}

async function markYoutubeSessionAlive() {
  await chrome.storage.local.set({ youtubeSessionAlive: true });
}

async function resolveLogoutTargets() {
  const ids = new Set(StudioTabRegistry.getRegisteredChannelIds());
  try {
    const studioTabs = await chrome.tabs.query({ url: "*://studio.youtube.com/*" });
    for (const tab of studioTabs) {
      const fromUrl = AuthLogoutUtils.extractChannelIdFromStudioUrl(tab.url || "");
      const fromReg = StudioTabRegistry.studioTabById.get(tab.id)?.channelId;
      if (fromUrl) ids.add(fromUrl);
      if (fromReg) ids.add(fromReg);
    }
  } catch {
    /* ignore */
  }

  const stored = await chrome.storage.local.get({ channels: {} });
  const channels = stored.channels || {};
  if (ids.size === 0) {
    const latest = pickLatestTrackedChannel(channels);
    if (latest) ids.add(latest.channelId);
  }
  return { channelIds: [...ids], channels };
}

async function handleYoutubeSessionLost(reason) {
  const { channelIds, channels } = await resolveLogoutTargets();
  const targets = channelIds.length > 0 ? channelIds : [""];
  console.warn("[SESSION] session lost:", { reason, targets });
  for (const channelId of targets) {
    await handleAuthLogoutEvent({
      channelId,
      channelName: channels[channelId]?.channelName || channelId,
      reason,
      signInUrl: "",
      at: new Date().toISOString(),
    });
  }
}

const RECENT_CHANNEL_ACTIVE_FOR_SESSION_MS = 24 * 60 * 60 * 1000; // 24h

function hasRecentlyActiveChannel(channels) {
  const now = Date.now();
  return Object.values(channels || {}).some((ch) => {
    if (!String(ch.channelId || "").startsWith("UC")) return false;
    const lastActive = ch.lastActive ? new Date(ch.lastActive).getTime() : 0;
    return now - lastActive < RECENT_CHANNEL_ACTIVE_FOR_SESSION_MS;
  });
}

async function probeYoutubeSession(source) {
  const alive = await hasYoutubeAuthCookies();
  const stored = await chrome.storage.local.get({
    youtubeSessionAlive: false,
    channels: {},
  });
  console.warn("[SESSION] probe:", {
    source,
    alive,
    wasAlive: stored.youtubeSessionAlive,
    hasRecentChannel: hasRecentlyActiveChannel(stored.channels),
  });

  if (alive) {
    if (!stored.youtubeSessionAlive) await markYoutubeSessionAlive();
    return;
  }

  // Báo logout nếu: (a) session đã được đánh dấu alive trước đó, HOẶC
  // (b) có channel active gần đây (≤24h) — bắt trường hợp youtubeSessionAlive chưa được
  // set (storage mới, extension vừa cài, alarm confirmSessionLoss trước khi flag được ghi).
  const recentChannel = hasRecentlyActiveChannel(stored.channels);
  if (!stored.youtubeSessionAlive && !recentChannel) {
    console.warn("[SESSION] cookies gone — skip (session not alive + no recent channel)");
    return;
  }

  await withKeepAlive(() => handleYoutubeSessionLost(
    source === "confirmSessionLoss" ? "cookie_removed" : "session_lost",
  ));
}

chrome.cookies.onChanged.addListener((changeInfo) => {
  if (!changeInfo.removed) return;
  const { cookie, cause } = changeInfo;
  if (!isAuthCookieDomain(cookie.domain)) return;
  if (!AUTH_COOKIE_NAMES.has(cookie.name)) return;

  console.warn("[SESSION] auth cookie removed:", cookie.name, cookie.domain, cause);
  withKeepAlive(() => probeYoutubeSession("cookie_event")).catch((err) => {
    console.error("[SESSION] cookie_event probe failed:", err);
  });
  // Alarm sống qua SW sleep — xác nhận lại sau ~3s nếu cookie xóa hàng loạt.
  chrome.alarms.create("confirmSessionLoss", { delayInMinutes: 0.05 });
});
