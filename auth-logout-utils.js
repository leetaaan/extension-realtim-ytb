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
    if (/^UC[A-Za-z0-9_-]{10,28}$/.test(text)) return text;
    const m = text.match(/(UC[A-Za-z0-9_-]{10,28})/);
    return m ? m[1] : null;
  }

  function extractChannelIdFromStudioUrl(url) {
    if (!url) return null;
    try {
      const u = new URL(url);
      const pathMatch = u.pathname.match(/\/channel\/([^/]+)/i);
      if (pathMatch) {
        const segment = decodeURIComponent(pathMatch[1]);
        return normalizeChannelId(segment) || (segment.startsWith("UC") ? segment : null);
      }
    } catch {
      /* fall through */
    }
    const m = String(url).match(STUDIO_CHANNEL_RE);
    if (!m) return null;
    const segment = decodeURIComponent(m[1]);
    return normalizeChannelId(segment) || (segment.startsWith("UC") ? segment : null);
  }

  /** Channel ID từ path /channel/UC… hoặc query ?c=UC… (trang /video/…/analytics). */
  function resolveChannelIdFromStudioUrl(url) {
    const fromPath = extractChannelIdFromStudioUrl(url);
    if (fromPath) return fromPath;
    try {
      const u = new URL(url);
      return normalizeChannelId(u.searchParams.get("c"));
    } catch {
      return null;
    }
  }

  /**
   * Tab Studio hợp lệ cho realtime / theo dõi tab.
   * Mọi trang có /analytics/ trên studio.youtube.com (overview, detail, Advanced mode, Realtime).
   */
  function isStudioRealtimeAnalyticsUrl(url) {
    if (!url || !String(url).includes("studio.youtube.com")) {
      return false;
    }
    try {
      const path = new URL(url).pathname || "";
      if (/^\/video\/[^/]+\/analytics\//i.test(path)) {
        return true;
      }
      return path.includes("/analytics/");
    } catch {
      return false;
    }
  }

  function isVideoDetailAnalyticsUrl(url) {
    if (!url || !String(url).includes("studio.youtube.com")) {
      return false;
    }
    try {
      const u = new URL(url);
      const path = u.pathname || "";
      if (/^\/video\/[^/]+\/analytics\//i.test(path)) return true;
      if (!path.includes("/analytics/")) return false;
      if (u.searchParams.get("entity_type") === "VIDEO") return true;
      if (/\/video\/[^/]+/i.test(path)) return true;
      const entityId = u.searchParams.get("entity_id");
      if (entityId && !normalizeChannelId(entityId)) return true;
      return false;
    } catch {
      return false;
    }
  }

  function extractVideoIdFromStudioUrl(url) {
    if (!url) return null;
    try {
      const u = new URL(url);
      const pathMatch = u.pathname.match(/\/video\/([^/]+)\/analytics\//i);
      if (pathMatch) return decodeURIComponent(pathMatch[1]);
      if (isVideoDetailAnalyticsUrl(url)) {
        return u.searchParams.get("entity_id") || null;
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  function isStudioAnalyticsCaptureUrl(url) {
    return isStudioRealtimeAnalyticsUrl(url);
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
    resolveChannelIdFromStudioUrl,
    extractVideoIdFromStudioUrl,
    isStudioRealtimeAnalyticsUrl,
    isStudioAnalyticsCaptureUrl,
    isVideoDetailAnalyticsUrl,
    isGoogleSignInUrl,
    extractChannelIdFromSignInContinue,
    isStudioLogoutNavigation,
    AUTH_LOGOUT_REASON,
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.AuthLogoutUtils;
}
