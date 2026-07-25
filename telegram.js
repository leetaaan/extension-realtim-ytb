// Loaded via importScripts in background.js — alerts via backend API (Telegram relay server-side)



/** POST path sau apiBase — relay cảnh báo lên Telegram. */

const REALTIME_NOTIFY_PATH = "/realtime-notify";



/** Chỉ gửi khi call API server (A/B) lỗi (logout Gmail vẫn tắt). */

const TELEGRAM_ONLY_API_SERVER_ERRORS = true;

const DEFAULT_ALERT_COOLDOWN_MS = 10 * 60 * 1000;

/** Dedup lỗi API chung (error_code, message lặp). */

const API_ERROR_DEDUP_MS = 90 * 1000;

/** Dedup riêng HTTP 4xx/5xx — fingerprint theo status, window dài hơn. */

const API_HTTP_ERROR_DEDUP_MS = 3 * 60 * 1000;



/** Dedup trong RAM (tránh race khi probe + fetch + submit chạy song song). */

const apiAlertMemoryDedup = new Map();



let notifyServerFailureTail = Promise.resolve();



function healthKeyForApiLabel(apiLabel) {

  return apiLabel.includes("API A") ? "apiA" : "apiB";

}



async function getAlertSettings() {

  return chrome.storage.local.get({

    telegramAlertsEnabled: true,

    telegramAlertCooldownMs: DEFAULT_ALERT_COOLDOWN_MS,

    telegramLastAlerts: {},

    serverHealth: { apiA: "ok", apiB: "ok" },

    lastServerError: null,

  });

}



async function isAlertsConfigured() {

  if (typeof getApiConfig !== "function") return false;

  const { apiBase, apiKey } = await getApiConfig();

  return Boolean(apiBase && apiKey);

}



/**

 * POST { message } tới backend — backend relay lên Telegram.

 * getApiConfig() định nghĩa trong background.js (cùng service worker).

 */

async function sendAlertViaApi(message) {

  if (typeof getApiConfig !== "function") {

    throw new Error("getApiConfig chưa sẵn sàng");

  }



  const { apiBase, apiKey } = await getApiConfig();

  if (!apiBase || !apiKey) {

    throw new Error("Chưa cấu hình API Endpoint hoặc API Key (tab Cài đặt)");

  }



  const url = `${apiBase}${REALTIME_NOTIFY_PATH}`;

  const response = await fetch(url, {

    method: "POST",

    headers: {

      "Content-Type": "application/json",

      "X-Api-Key": apiKey,

    },

    body: JSON.stringify({ message }),

  });



  let body;

  try {

    body = await response.json();

  } catch {

    throw new Error(`Alert API HTTP ${response.status}: invalid JSON response`);

  }



  if (!response.ok) {

    throw new Error(

      body.error || body.message || `Alert API HTTP ${response.status}`,

    );

  }



  if (body.ok === false || (body.error_code != null && body.error_code !== 0)) {

    throw new Error(

      body.error || body.message || `Alert API error_code ${body.error_code}`,

    );

  }



  return body;

}



async function isAlertThrottled(alertKey, cooldownMs) {

  const { telegramLastAlerts } = await chrome.storage.local.get({

    telegramLastAlerts: {},

  });

  const lastSent = telegramLastAlerts[alertKey] || 0;

  return Date.now() - lastSent < cooldownMs;

}



async function markAlertSent(alertKey) {

  const { telegramLastAlerts } = await chrome.storage.local.get({

    telegramLastAlerts: {},

  });

  telegramLastAlerts[alertKey] = Date.now();

  await chrome.storage.local.set({ telegramLastAlerts });

}



/**

 * Call when seeding API fails (network, HTTP, or error_code).

 */

function apiErrorFingerprint(apiLabel, details) {

  const status = Number(details.status) || 0;

  const host = String(details.host || "").trim() || "unknown-host";

  if (status === 0 || status >= 400) {

    return `${host}|http|${status || "net"}`;

  }

  const code = details.errorCode ?? details.error_code ?? "";

  return `${host}|${healthKeyForApiLabel(apiLabel)}|app|${code}`;

}



function dedupMsForApiError(details) {

  const status = Number(details.status) || 0;

  if (status === 0 || status >= 400) {

    return API_HTTP_ERROR_DEDUP_MS;

  }

  return API_ERROR_DEDUP_MS;

}



function hashAlertKey(input) {

  let h = 0;

  const s = String(input);

  for (let i = 0; i < s.length; i++) {

    h = ((h << 5) - h + s.charCodeAt(i)) | 0;

  }

  return `h${Math.abs(h)}`;

}



async function shouldSkipApiAlert(alertKey, dedupMs) {

  const memAt = apiAlertMemoryDedup.get(alertKey);

  if (memAt != null && Date.now() - memAt < dedupMs) {

    return true;

  }

  if (await isAlertThrottled(alertKey, dedupMs)) {

    return true;

  }

  apiAlertMemoryDedup.set(alertKey, Date.now());

  await markAlertSent(alertKey);

  return false;

}



async function notifyServerFailureImpl(apiLabel, details = {}) {

  const healthKey = healthKeyForApiLabel(apiLabel);

  let telegramResult = { sent: false, skipped: false, error: null };



  try {

    const settings = await getAlertSettings();



    if (!settings.telegramAlertsEnabled || !(await isAlertsConfigured())) {

      telegramResult.skipped = true;

      telegramResult.error = "alerts_disabled_or_missing_api_config";

      console.warn(

        "[YT Alert] Bỏ qua lỗi API — chưa bật cảnh báo hoặc thiếu API Endpoint/Key:",

        {

          enabled: settings.telegramAlertsEnabled,

          apiConfigured: await isAlertsConfigured(),

          api: apiLabel,

        },

      );

      return telegramResult;

    }



    const fingerprint = apiErrorFingerprint(apiLabel, details);

    const alertKey = hashAlertKey(`api_err_${fingerprint}`);

    const dedupMs = dedupMsForApiError(details);



    if (!details.isTest && !details.skipStateHealthWrite) {

      if (await shouldSkipApiAlert(alertKey, dedupMs)) {

        telegramResult.skipped = true;

        telegramResult.error = "throttled";

        console.warn(

          "[YT Alert] Throttled — bỏ qua lỗi API:",

          apiLabel,

          fingerprint,

        );

        return telegramResult;

      }

      await markAlertSent(alertKey);

    }



    const text = TelegramAlertFormat.buildServerFailureAlertText(

      apiLabel,

      details,

    );



    console.warn("[YT Alert] Gửi lỗi API server:", apiLabel, details.message);

    await sendAlertViaApi(text);



    if (!details.isTest) {

      const patch = {

        lastServerError: {

          api: apiLabel,

          ...details,

          at: new Date().toISOString(),

        },

        lastTelegramApiAlert: {

          api: apiLabel,

          message: details.message,

          status: details.status,

          sentAt: new Date().toISOString(),

          ok: true,

        },

      };

      if (!details.skipStateHealthWrite) {

        const serverHealth = settings.serverHealth || { apiA: "ok", apiB: "ok" };

        serverHealth[healthKey] = "down";

        patch.serverHealth = serverHealth;

      }

      await chrome.storage.local.set(patch);

    }



    telegramResult.sent = true;

    console.warn("[YT Alert] Đã gửi lỗi API server:", apiLabel);

  } catch (err) {

    telegramResult.error = err.message || String(err);

    console.error("[YT Alert] Failed to send API error alert:", err);

    await chrome.storage.local.set({

      lastTelegramApiAlert: {

        api: apiLabel,

        message: details.message,

        status: details.status,

        sentAt: new Date().toISOString(),

        ok: false,

        error: telegramResult.error,

      },

    });

  }



  return telegramResult;

}



async function notifyServerFailure(apiLabel, details = {}) {

  const job = notifyServerFailureTail.then(() =>

    notifyServerFailureImpl(apiLabel, details),

  );

  notifyServerFailureTail = job.catch(() => {});

  return job;

}



/**

 * Call when a previously failing API succeeds again (error → ok, một lần / API).

 */

async function notifyServerRecovered(apiLabel, details = {}) {

  try {

    const settings = await getAlertSettings();

    const healthKey = healthKeyForApiLabel(apiLabel);



    if (!settings.telegramAlertsEnabled || !(await isAlertsConfigured())) {

      return;

    }



    if (!details.isTest) {

      const alertKey = hashAlertKey(`api_ok_${healthKey}`);

      if (await isAlertThrottled(alertKey, API_HTTP_ERROR_DEDUP_MS)) {

        console.warn("[YT Alert] Throttled — bỏ qua tin phục hồi:", apiLabel);

        return;

      }

      await markAlertSent(alertKey);

    }



    const text = TelegramAlertFormat.buildServerRecoveryAlertText(apiLabel, {

      activeChannels: details.activeChannels,

      affectedOrders: details.affectedOrders,

      isTest: details.isTest,

    });



    console.warn("[YT Alert] Gửi phục hồi API server:", apiLabel);

    await sendAlertViaApi(text);



    if (!details.isTest && !details.skipStateHealthWrite) {

      const serverHealth = settings.serverHealth || { apiA: "ok", apiB: "ok" };

      serverHealth[healthKey] = "ok";

      await chrome.storage.local.set({

        serverHealth,

        lastTelegramApiAlert: {

          api: apiLabel,

          message: "recovered",

          status: 200,

          sentAt: new Date().toISOString(),

          ok: true,

        },

      });

    }

  } catch (err) {

    console.error("[YT Alert] Failed to send recovery alert:", err);

  }

}



const AUTH_LOGOUT_ALERT_COOLDOWN_MS = 10 * 60 * 1000;



function authLogoutAlertKey(channelId) {

  return `auth_logout_${channelId || "unknown"}`;

}



/**

 * Gmail / YouTube session ended on a Studio channel tab.

 */

async function notifyAuthLogout(details = {}) {

  if (TELEGRAM_ONLY_API_SERVER_ERRORS) return;



  try {

    const settings = await getAlertSettings();

    if (!settings.telegramAlertsEnabled || !(await isAlertsConfigured())) {

      return;

    }



    const channelId = details.channelId || "unknown";

    const alertKey = authLogoutAlertKey(channelId);

    const cooldownMs =

      settings.telegramAlertCooldownMs || AUTH_LOGOUT_ALERT_COOLDOWN_MS;



    if (!details.isTest) {

      if (await isAlertThrottled(alertKey, cooldownMs)) {

        return;

      }

    }



    const text = TelegramAlertFormat.buildAuthLogoutAlertText(details);

    await sendAlertViaApi(text);

    await markAlertSent(alertKey);

  } catch (err) {

    console.error("[YT Alert] Failed to send auth logout alert:", err);

  }

}



const CHANNEL_TAB_CLOSED_COOLDOWN_MS = 5 * 60 * 1000;

function channelTabClosedAlertKey(channelId) {
  return `channel_tab_closed_${channelId || "unknown"}`;
}

/**
 * Gửi Telegram khi tab channel overview Studio đóng (kênh mất tracking).
 * Cooldown 5 phút / kênh để tránh spam.
 */
async function notifyChannelTabClosed(details = {}) {
  try {
    const settings = await getAlertSettings();
    if (!settings.telegramAlertsEnabled || !(await isAlertsConfigured())) {
      return;
    }

    const channelId = details.channelId || "unknown";
    const alertKey = channelTabClosedAlertKey(channelId);

    if (!details.isTest) {
      if (await isAlertThrottled(alertKey, CHANNEL_TAB_CLOSED_COOLDOWN_MS)) {
        return;
      }
    }

    const text = TelegramAlertFormat.buildChannelTabClosedAlertText(details);
    await sendAlertViaApi(text);
    await markAlertSent(alertKey);
  } catch (err) {
    console.error("[YT Alert] Failed to send channel tab closed alert:", err);
  }
}

const VIDEO_DETAIL_TAB_CLOSED_COOLDOWN_MS = 5 * 60 * 1000;

function videoDetailTabClosedAlertKey(channelId, videoId) {
  return `video_detail_closed_${channelId || "unknown"}_${videoId || "unknown"}`;
}

/**
 * Gửi Telegram khi tab analytics chi tiết video đóng.
 * Cooldown 5 phút / video để tránh spam khi đóng mở liên tục.
 */
async function notifyVideoDetailTabClosed(details = {}) {
  try {
    const settings = await getAlertSettings();
    if (!settings.telegramAlertsEnabled || !(await isAlertsConfigured())) {
      return;
    }

    const channelId = details.channelId || "unknown";
    const videoId = details.videoId || "unknown";
    const alertKey = videoDetailTabClosedAlertKey(channelId, videoId);

    const text = TelegramAlertFormat.buildVideoDetailTabClosedAlertText(details);
    await sendAlertViaApi(text);
  } catch (err) {
    console.error("[YT Alert] Failed to send video detail tab closed alert:", err);
  }
}

async function sendTelegramServerErrorTest(options = {}) {

  const apiLabel =

    options.apiLabel || "API B — POST realtime-view-data/batch";

  const status = options.status || 500;

  const message =

    options.message ||

    `HTTP ${status} — mô phỏng lỗi kết nối server (kiểm tra cảnh báo)`;



  await notifyServerFailure(apiLabel, {

    isTest: true,

    status,

    message,

    host: options.host || "seeding-api.gmasocial.net",

    activeChannels: options.activeChannels || [],

    affectedOrders: options.affectedOrders || [],

  });

}



async function sendTelegramTestMessage() {

  if (!(await isAlertsConfigured())) {

    throw new Error("Chưa cấu hình API Endpoint hoặc API Key (tab Cài đặt)");

  }



  const text = [

    "🧪 <b>[YT Extension] Test Telegram</b>",

    "",

    "Cấu hình alert API hoạt động bình thường.",

    `🕐 ${TelegramAlertFormat.formatVietnamTime()}`,

  ].join("\n");



  await sendAlertViaApi(text);

}


