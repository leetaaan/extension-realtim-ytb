(function () {
  const JOIN_URL = "youtubei/v1/yta_web/join";
  const ATT_URL = "youtubei/v1/att/get";
  const HEARTBEAT_MS = 30000;
  const AUTH_CHECK_MS = 2000;

  let authLogoutEmitted = false;

  function emitAuthLogout(reason, extra) {
    if (authLogoutEmitted) return;
    const info = getChannelInfo();
    if (!info.channelId || info.channelId === "unknown") return;

    authLogoutEmitted = true;
    window.postMessage(
      {
        type: "YOUTUBE_AUTH_LOGOUT",
        channelId: info.channelId,
        channelName: info.channelName,
        reason,
        signInUrl: extra?.signInUrl || "",
        at: new Date().toISOString(),
      },
      "*",
    );
  }

  function checkAuthFromLocation() {
    const href = window.location.href;
    if (AuthLogoutUtils.isGoogleSignInUrl(href)) {
      emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.PAGE_REDIRECT, {
        signInUrl: href,
      });
      return;
    }

    const channelId = AuthLogoutUtils.extractChannelIdFromStudioUrl(href);
    if (!channelId) return;

    try {
      const title = (document.title || "").toLowerCase();
      if (
        title.includes("sign in") ||
        title.includes("đăng nhập") ||
        title.includes("log in")
      ) {
        emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.SIGN_IN_DOM);
      }
    } catch {
      /* ignore */
    }
  }

  function startAuthWatch() {
    checkAuthFromLocation();
    setInterval(checkAuthFromLocation, AUTH_CHECK_MS);
  }

  // Trick YouTube Studio into thinking the tab is always visible/active
  Object.defineProperty(document, "visibilityState", {
    get: () => "visible",
    configurable: true,
  });
  Object.defineProperty(document, "hidden", {
    get: () => false,
    configurable: true,
  });
  window.addEventListener(
    "visibilitychange",
    (e) => e.stopImmediatePropagation(),
    true,
  );
  window.addEventListener("blur", (e) => e.stopImmediatePropagation(), true);
  window.addEventListener(
    "focusout",
    (e) => e.stopImmediatePropagation(),
    true,
  );

  const GENERIC_TERMS = [
    "channel analytics",
    "số liệu phân tích của kênh",
    "số liệu phân tích về kênh",
    "số liệu phân tích",
    "phân tích kênh",
    "trang tổng quan",
    "bảng điều khiển",
    "nội dung",
    "content",
    "dashboard",
    "youtube studio",
    "studio",
    "analytics",
    "explore",
    "xem thêm",
  ];

  function isGenericTitle(text) {
    if (!text) return true;
    const lower = text.toLowerCase().trim();
    return GENERIC_TERMS.some(
      (term) => lower === term || (lower.includes(term) && lower.length < 30),
    );
  }

  let cachedChannelInfo = null;
  let cachedChannelHref = "";

  function normalizeResolvedName(name, channelId) {
    const text = String(name || "").trim();
    if (!text || text === channelId || isGenericTitle(text)) return "";
    return text;
  }

  function readTextFromSelectors(selectors) {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      const text = el?.textContent?.trim();
      if (text) return text;
    }
    return "";
  }

  function readChannelNameFromDom(channelId) {
    const fromSelectors = readTextFromSelectors([
      "ytcp-navigation-drawer #channel-title",
      "ytcp-channel-picker #channel-title",
      "ytcp-account-item[selected] #channel-title",
      "ytcp-app-header #entity-name",
      "#entity-name",
      "#channel-title",
      ".channel-title",
      "ytcp-entity-title",
    ]);
    let channelName = normalizeResolvedName(fromSelectors, channelId);

    if (!channelName) {
      const avatarImg =
        document.querySelector("ytcp-navigation-drawer #avatar-container img") ||
        document.querySelector("#avatar-container img");
      if (avatarImg) {
        const altText =
          avatarImg.getAttribute("alt") || avatarImg.getAttribute("title");
        if (altText?.trim()) {
          const name = altText
            .trim()
            .replace(
              /^(Ảnh hồ sơ của kênh|Ảnh đại diện của kênh|Channel profile picture|Profile picture for)\s+/i,
              "",
            );
          channelName = normalizeResolvedName(name, channelId);
        }
      }
    }

    if (!channelName) {
      const ogTitle = document
        .querySelector('meta[property="og:title"]')
        ?.getAttribute("content");
      if (ogTitle) {
        const parts = ogTitle.split(/ - | — /);
        for (const part of parts) {
          const candidate = normalizeResolvedName(part.trim(), channelId);
          if (candidate) {
            channelName = candidate;
            break;
          }
        }
      }
    }

    if (!channelName) {
      try {
        const titleParts = document.title.split(/ - | — /);
        const candidates =
          titleParts.length >= 3
            ? [titleParts[1], titleParts[0]]
            : [titleParts[0]];
        for (const part of candidates) {
          const candidate = normalizeResolvedName(part?.trim(), channelId);
          if (candidate) {
            channelName = candidate;
            break;
          }
        }
      } catch (e) {
        console.error("[YT Interceptor] Error reading document.title:", e);
      }
    }

    return channelName;
  }

  function readChannelNameFromYtData(channelId) {
    const roots = [window.ytInitialData, window.ytcfg?.data_].filter(Boolean);
    const seen = new Set();

    function walk(node, depth) {
      if (!node || depth > 14 || seen.has(node)) return "";
      if (typeof node !== "object") return "";
      seen.add(node);

      const nodeId =
        node.channelId ||
        node.externalId ||
        node.browseId ||
        node.ucid ||
        node.id;
      if (nodeId === channelId) {
        const candidate =
          node.title?.simpleText ||
          node.title?.runs?.[0]?.text ||
          node.name?.simpleText ||
          node.channelName ||
          (typeof node.title === "string" ? node.title : "");
        const resolved = normalizeResolvedName(candidate, channelId);
        if (resolved) return resolved;
      }

      const values = Array.isArray(node) ? node : Object.values(node);
      for (const child of values) {
        const found = walk(child, depth + 1);
        if (found) return found;
      }
      return "";
    }

    for (const root of roots) {
      const found = walk(root, 0);
      if (found) return found;
    }
    return "";
  }

  function resolveChannelName(channelId) {
    return (
      readChannelNameFromDom(channelId) ||
      readChannelNameFromYtData(channelId) ||
      ""
    );
  }

  function getChannelInfo() {
    const href = window.location.href;
    if (
      cachedChannelInfo &&
      cachedChannelHref === href &&
      cachedChannelInfo.channelName
    ) {
      return cachedChannelInfo;
    }

    const channelId =
      AuthLogoutUtils.extractChannelIdFromStudioUrl(href) || "unknown";
    const channelName =
      channelId === "unknown" ? "" : resolveChannelName(channelId);

    cachedChannelInfo = { channelId, channelName };
    cachedChannelHref = href;
    return cachedChannelInfo;
  }

  function extractVideosSummary(rawData) {
    const resultsData = rawData.results || [];
    const videoTitleMap = {};
    const viewStats = {};

    resultsData.forEach((result) => {
      const key = result.key;
      const val = result.value || {};

      if (key === "0__TOP_VIDEO_META" && val.getCreatorVideos) {
        (val.getCreatorVideos.videos || []).forEach((v) => {
          if (v.videoId) videoTitleMap[v.videoId] = v.title;
        });
        return;
      }

      const metricKey =
        key === "0__MINUTELY_PER_VIDEO"
          ? "views60m"
          : key === "0__HOURLY_PER_VIDEO"
            ? "views48h"
            : null;
      if (!metricKey) return;

      const resultTable = val.resultTable || {};
      let videoIds = [];
      (resultTable.dimensionColumns || []).forEach((col) => {
        if (col.dimension?.type === "VIDEO") {
          videoIds = col.strings?.values || [];
        }
      });
      if (videoIds.length === 0) return;

      const viewCounts = resultTable.metricColumns?.[0]?.counts?.values || [];
      videoIds.forEach((id, idx) => {
        if (!viewStats[id]) viewStats[id] = {};
        viewStats[id][metricKey] =
          (viewStats[id][metricKey] || 0) + (viewCounts[idx] || 0);
      });
    });

    return Object.keys(viewStats)
      .sort()
      .map((videoId) => ({
        videoId,
        title: videoTitleMap[videoId] || "Untitled Video",
        ...viewStats[videoId],
      }))
      .filter((s) => s.views60m !== undefined || s.views48h !== undefined);
  }

  function sendChannelActive(info) {
    authLogoutEmitted = false;
    window.postMessage(
      {
        type: "YOUTUBE_CHANNEL_ACTIVE",
        channelId: info.channelId,
        channelName: info.channelName,
      },
      "*",
    );
  }

  function handleIntercept(targetUrl, data) {
    const channelInfo = getChannelInfo();

    if (targetUrl.includes(JOIN_URL)) {
      if (
        !window.location.href.includes("/analytics/") ||
        !window.location.href.includes("explore")
      ) {
        return;
      }

      const videosSummary = extractVideosSummary(data);
      if (videosSummary.length === 0) return;

      window.postMessage(
        {
          type: "YOUTUBE_ANALYTICS_DATA",
          channelId: channelInfo.channelId,
          channelName: channelInfo.channelName,
          videosSummary,
        },
        "*",
      );
      return;
    }

    if (targetUrl.includes(ATT_URL)) {
      sendChannelActive(channelInfo);
    }
  }

  function matchTargetUrl(url) {
    if (!url || !url.includes("youtubei/v1/")) return null;
    if (url.includes(JOIN_URL)) return JOIN_URL;
    if (url.includes(ATT_URL)) return ATT_URL;
    return null;
  }

  const originalFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await originalFetch(...args);
    const url = typeof args[0] === "string" ? args[0] : args[0]?.url;

    if (
      url &&
      url.includes("youtubei/v1/") &&
      (response.status === 401 || response.status === 403)
    ) {
      emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.API_UNAUTHORIZED, {
        signInUrl: window.location.href,
      });
    }

    const matchedTarget = matchTargetUrl(url);
    if (matchedTarget) {
      response
        .clone()
        .json()
        .then((data) => handleIntercept(matchedTarget, data))
        .catch((err) => {
          console.error(
            `[YT Interceptor] Fetch JSON error on ${matchedTarget}:`,
            err,
          );
        });
    }
    return response;
  };

  const originalXHROpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this._url = url;
    return originalXHROpen.apply(this, arguments);
  };

  const originalXHRSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    this.addEventListener("load", function () {
      const matchedTarget = matchTargetUrl(this._url);
      if (!matchedTarget) return;
      try {
        handleIntercept(matchedTarget, JSON.parse(this.responseText));
      } catch (err) {
        console.error(
          `[YT Interceptor] XHR JSON error on ${matchedTarget}:`,
          err,
        );
      }
    });
    return originalXHRSend.apply(this, arguments);
  };

  function sendHeartbeatTrigger(info) {
    if (!info.channelId || info.channelId === "unknown") return;
    window.postMessage(
      {
        type: "YOUTUBE_HEARTBEAT_TRIGGER",
        channelId: info.channelId,
        channelName: info.channelName || "",
      },
      "*",
    );
  }

  let heartbeatInterval = null;

  function startHeartbeat() {
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    const info = getChannelInfo();
    sendChannelActive(info);
    sendHeartbeatTrigger(info);
    heartbeatInterval = setInterval(() => {
      const currentInfo = getChannelInfo();
      sendChannelActive(currentInfo);
      sendHeartbeatTrigger(currentInfo);
    }, HEARTBEAT_MS);
  }

  function detectAndRegisterChannel() {
    let attempts = 0;
    let heartbeatStarted = false;
    const interval = setInterval(() => {
      attempts++;
      cachedChannelInfo = null;
      const info = getChannelInfo();
      if (info.channelId === "unknown") return;

      if (info.channelName && !heartbeatStarted) {
        heartbeatStarted = true;
        clearInterval(interval);
        startHeartbeat();
        return;
      }

      if (!heartbeatStarted && attempts > 60) {
        heartbeatStarted = true;
        clearInterval(interval);
        startHeartbeat();
      }
    }, 500);
  }

  function reportTabClosing() {
    const info = getChannelInfo();
    if (!info.channelId || info.channelId === "unknown") return;
    window.postMessage(
      {
        type: "YOUTUBE_STUDIO_TAB_CLOSING",
        channelId: info.channelId,
        channelName: info.channelName || "",
        url: window.location.href,
      },
      "*",
    );
  }

  window.addEventListener("pagehide", reportTabClosing);
  window.addEventListener("beforeunload", reportTabClosing);

  detectAndRegisterChannel();
  startAuthWatch();
})();
