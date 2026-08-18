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
      const path = (u.pathname || "").toLowerCase();
      if (SIGN_IN_HOST_RE.test(u.hostname)) {
        return (
          path.includes("/signin") ||
          path.includes("/challenge") ||
          path.includes("/accountchooser") ||
          path.includes("/servicelogin") ||
          path.includes("/v3/signin") ||
          u.searchParams.has("continue") ||
          u.searchParams.get("service") === "youtube"
        );
      }
      if (YOUTUBE_SIGN_IN_HOST_RE.test(u.hostname)) {
        return (
          path.includes("/signin") &&
          (u.searchParams.has("next") ||
            u.searchParams.has("action_handle_signin"))
        );
      }
      return false;
    } catch {
      return false;
    }
  }

  /** UI Studio báo lỗi — khớp "Oops, something went wrong." + Retry (Advanced mode). */
  function isStudioSomethingWentWrongText(text) {
    const t = String(text || "").toLowerCase();
    if (!t) return false;
    const hasOopsWrong =
      t.includes("oops, something went wrong") ||
      t.includes("oops something went wrong") ||
      t.includes("something went wrong");
    const hasRetry = t.includes("retry") || t.includes("thử lại") || t.includes("thu lai");
    if (hasOopsWrong) return true;
    return (
      t.includes("đã xảy ra lỗi") ||
      t.includes("da xay ra loi") ||
      t.includes("có lỗi xảy ra") ||
      t.includes("co loi xay ra") ||
      t.includes("an error occurred") ||
      (t.includes("try again later") && hasRetry) ||
      t.includes("thử lại sau") ||
      t.includes("thu lai sau")
    );
  }

  function isPasswordChallengeText(text) {
    const t = String(text || "").toLowerCase();
    if (!t) return false;
    return (
      t.includes("enter your password") ||
      t.includes("nhập mật khẩu") ||
      t.includes("nhap mat khau") ||
      t.includes("confirm it's you") ||
      t.includes("xác nhận đó là bạn") ||
      t.includes("verify it's you") ||
      t.includes("to continue, first verify")
    );
  }

  /**
   * Detect dialog overlay "Bạn hiện đã đăng xuất" / "You have been signed out"
   * xuất hiện ngay trên trang Studio mà không redirect URL.
   */
  function isSignedOutDialogText(text) {
    const t = String(text || "").toLowerCase();
    if (!t) return false;
    return (
      t.includes("bạn hiện đã đăng xuất") ||
      t.includes("you have been signed out") ||
      t.includes("you've been signed out")
    );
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
    PASSWORD_CHALLENGE: "password_challenge",
    SIGNED_OUT_DIALOG: "signed_out_dialog",
    COOKIE_REMOVED: "cookie_removed",
    SESSION_LOST: "session_lost",
  };

  const AUTH_LOGOUT_REASON_LABEL = {
    [AUTH_LOGOUT_REASON.TAB_REDIRECT]:
      "Tab Studio bị chuyển sang trang đăng nhập Google",
    [AUTH_LOGOUT_REASON.PAGE_REDIRECT]:
      "Trang Studio chuyển hướng sang đăng nhập Google",
    [AUTH_LOGOUT_REASON.API_UNAUTHORIZED]:
      "API YouTube trả về chưa xác thực",
    [AUTH_LOGOUT_REASON.SIGN_IN_DOM]:
      "Phát hiện giao diện đăng nhập trên YouTube Studio",
    [AUTH_LOGOUT_REASON.PASSWORD_CHALLENGE]:
      "Google yêu cầu nhập lại mật khẩu",
    [AUTH_LOGOUT_REASON.SIGNED_OUT_DIALOG]:
      "Phát hiện dialog đã đăng xuất trên YouTube Studio",
    [AUTH_LOGOUT_REASON.COOKIE_REMOVED]:
      "Cookie phiên YouTube bị xóa",
    [AUTH_LOGOUT_REASON.SESSION_LOST]:
      "Mất phiên đăng nhập YouTube",
  };

  function formatAuthLogoutReason(reason) {
    const code = String(reason || "").trim() || AUTH_LOGOUT_REASON.SIGNED_OUT_DIALOG;
    const label = AUTH_LOGOUT_REASON_LABEL[code];
    if (label) return `${label} (${code})`;
    return code;
  }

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
    isStudioSomethingWentWrongText,
    isPasswordChallengeText,
    isSignedOutDialogText,
    AUTH_LOGOUT_REASON,
    AUTH_LOGOUT_REASON_LABEL,
    formatAuthLogoutReason,
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.AuthLogoutUtils;
}
