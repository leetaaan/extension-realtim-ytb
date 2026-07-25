// Detect Google sign-in redirect away from YouTube Studio (importScripts-safe IIFE).

(function () {
  const STUDIO_CHANNEL_RE =
    /(?:https?:\/\/)?(?:www\.)?studio\.youtube\.com\/channel\/([^/?#]+)/i;
  const YT_CHANNEL_ID_RE = /^UC[\w-]{22}$/;

  const SIGN_IN_HOST_RE = /(^|\.)accounts\.google\.com$/i;
  const YOUTUBE_SIGN_IN_HOST_RE = /(^|\.)youtube\.com$/i;

  function decodeUrlChain(value, maxDepth = 6) {
    let decoded = String(value || "");
    for (let i = 0; i < maxDepth; i++) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      } catch {
        break;
      }
    }
    return decoded;
  }

  function collectContinueTargets(url) {
    const targets = [];
    try {
      const u = new URL(url);
      const cont = u.searchParams.get("continue");
      if (cont) targets.push(decodeUrlChain(cont));
      const nextParam = u.searchParams.get("next");
      if (nextParam) targets.push(decodeUrlChain(nextParam));
    } catch {
      /* ignore */
    }
    return targets;
  }

  function normalizeChannelId(raw) {
    const text = String(raw || "").trim();
    if (!text) return null;
    if (YT_CHANNEL_ID_RE.test(text)) return text;
    const m = text.match(/(UC[\w-]{22})/);
    return m && YT_CHANNEL_ID_RE.test(m[1]) ? m[1] : null;
  }

  function extractChannelIdFromStudioUrl(url) {
    if (!url) return null;
    try {
      const u = new URL(url);
      const pathMatch = u.pathname.match(/\/channel\/([^/]+)/i);
      if (pathMatch) {
        return normalizeChannelId(pathMatch[1]);
      }
    } catch {
      /* fall through */
    }
    const m = String(url).match(STUDIO_CHANNEL_RE);
    return m ? normalizeChannelId(m[1]) : null;
  }

  /**
   * Tab Studio hợp lệ cho realtime: analytics explore LATEST_ACTIVITY.
   * Loại URL chỉ tới tab-overview/period-default?c=... (không có /explore).
   */
  function isStudioRealtimeAnalyticsUrl(url) {
    if (!url || !String(url).includes("studio.youtube.com/channel/")) {
      return false;
    }
    try {
      const u = new URL(url);
      const path = u.pathname || "";
      if (!path.includes("/analytics/") || !path.includes("/explore")) {
        return false;
      }
      const exploreType = u.searchParams.get("explore_type");
      if (exploreType && exploreType !== "LATEST_ACTIVITY") {
        return false;
      }
      const entityType = u.searchParams.get("entity_type");
      if (entityType && entityType !== "CHANNEL" && entityType !== "VIDEO") {
        return false;
      }
      const pathChannelId = extractChannelIdFromStudioUrl(url);
      if (!pathChannelId) return false;
      const entityId = u.searchParams.get("entity_id");
      if (entityId) {
        const normalizedEntity = normalizeChannelId(entityId);
        if (normalizedEntity && normalizedEntity !== pathChannelId) {
          return false;
        }
      }
      const cParam = u.searchParams.get("c");
      if (cParam) {
        const normalizedC = normalizeChannelId(cParam);
        if (normalizedC && normalizedC !== pathChannelId) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  function isGoogleSignInUrl(url) {
    if (!url) return false;
    try {
      const u = new URL(url);
      if (SIGN_IN_HOST_RE.test(u.hostname)) {
        return (
          u.pathname.includes("/signin") ||
          u.searchParams.has("continue") ||
          u.searchParams.get("service") === "youtube"
        );
      }
      if (YOUTUBE_SIGN_IN_HOST_RE.test(u.hostname)) {
        return (
          u.pathname.includes("/signin") &&
          (u.searchParams.has("next") ||
            u.searchParams.has("action_handle_signin"))
        );
      }
      return false;
    } catch {
      return false;
    }
  }

  function extractChannelIdFromSignInContinue(url) {
    const visited = new Set();

    function walk(candidate) {
      if (!candidate || visited.has(candidate)) return null;
      visited.add(candidate);

      const direct = extractChannelIdFromStudioUrl(candidate);
      if (direct) return direct;

      const decoded = decodeUrlChain(candidate);
      const fromDecoded = extractChannelIdFromStudioUrl(decoded);
      if (fromDecoded) return fromDecoded;

      const reMatch = decoded.match(STUDIO_CHANNEL_RE);
      if (reMatch) return reMatch[1];

      for (const target of collectContinueTargets(candidate)) {
        const nested = walk(target);
        if (nested) return nested;
      }

      return null;
    }

    return walk(url);
  }

  function isStudioLogoutNavigation(fromUrl, toUrl) {
    const fromStudio =
      fromUrl && String(fromUrl).includes("studio.youtube.com/channel/");
    if (!fromStudio) return false;
    if (!isGoogleSignInUrl(toUrl)) return false;
    return Boolean(extractChannelIdFromSignInContinue(toUrl));
  }

  const AUTH_LOGOUT_REASON = {
    TAB_REDIRECT: "tab_redirect",
    PAGE_REDIRECT: "page_redirect",
    API_UNAUTHORIZED: "api_unauthorized",
    SIGN_IN_DOM: "sign_in_dom",
  };

  globalThis.AuthLogoutUtils = {
    STUDIO_CHANNEL_RE,
    normalizeChannelId,
    extractChannelIdFromStudioUrl,
    isStudioRealtimeAnalyticsUrl,
    isGoogleSignInUrl,
    extractChannelIdFromSignInContinue,
    isStudioLogoutNavigation,
    AUTH_LOGOUT_REASON,
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.AuthLogoutUtils;
}
