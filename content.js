(function () {
  const JOIN_URL = "youtubei/v1/yta_web/join";
  const ATT_URL = "youtubei/v1/att/get";
  const HEARTBEAT_MS = 30000;
  const AUTH_CHECK_MS = 2000;

  let authLogoutEmitted = false;
  let studioPageErrorEmitted = false;
  let pageIsUnloading = false;

  function emitAuthLogout(reason, extra) {
    if (authLogoutEmitted || pageIsUnloading) return;
    const info = getChannelInfo();
    // Vẫn emit khi channelId unknown — bridge fallback lastKnown / URL / storage.

    authLogoutEmitted = true;
    stopHeartbeat();
    console.warn("[CONTENT-LOGOUT] detect=signed_out send=postMessage", reason, info.channelId);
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

  function emitStudioPageError(snippet, meta = {}) {
    if (studioPageErrorEmitted || pageIsUnloading) return;
    const info = getChannelInfo();
    // Vẫn emit khi channelId unknown — bridge fallback lastKnown / URL / storage.

    studioPageErrorEmitted = true;
    stopHeartbeat();
    console.warn("[CONTENT-STUDIO-ERR] detect=error_section send=postMessage", info.channelId);
    window.postMessage(
      {
        type: "YOUTUBE_STUDIO_PAGE_ERROR",
        channelId: info.channelId,
        channelName: info.channelName,
        pageUrl: window.location.href,
        snippet: String(snippet || "").slice(0, 160),
        videoId: meta.videoId || "",
        tabKind: meta.tabKind || "channel",
        at: new Date().toISOString(),
      },
      "*",
    );
  }

  function getPageProbeText() {
    try {
      const title = document.title || "";
      // Advanced mode: error nằm vùng content lớn — lấy đủ text
      const bodyText = (document.body?.innerText || "").slice(0, 12000);
      return `${title}\n${bodyText}`;
    } catch {
      return document.title || "";
    }
  }

  function querySelectorAllDeep(selector, root, depth, acc) {
    if (!root || depth > 12) return acc;
    try {
      if (root.querySelectorAll) {
        acc.push(...root.querySelectorAll(selector));
      }
    } catch {
      /* ignore */
    }
    const els = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of els) {
      if (el.shadowRoot) {
        querySelectorAllDeep(selector, el.shadowRoot, depth + 1, acc);
      }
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

  /**
   * Chỉ báo khi UI lỗi đang vẽ trên màn hình.
   * ytcp-error-section + enable-retry luôn có trong DOM dù trang bình thường.
   */
  function findYtcpErrorSectionSnippet() {
    try {
      const sections = querySelectorAllDeep(
        "ytcp-error-section",
        document,
        0,
        [],
      );
      for (const section of sections) {
        if (!isPaintedOnScreen(section)) continue;
        const box = section.getBoundingClientRect();
        if (box.height < 80) continue;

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
          return (visibleMsg.innerText || "").trim() || "Rất tiếc, đã xảy ra lỗi.";
        }
        const paintedText = String(
          section.innerText || document.body?.innerText || "",
        ).toLowerCase();
        if (
          isStudioErrorText(paintedText) &&
          (paintedText.includes("thử lại") || paintedText.includes("retry"))
        ) {
          return (visibleMsg?.innerText || "").trim() || "Rất tiếc, đã xảy ra lỗi.";
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  /**
   * Chỉ nhận khi có nút Retry visible + text Oops gần đó.
   * Không scan cả body (tránh false positive khi đóng tab).
   */
  function findStudioOopsErrorSnippet() {
    try {
      const fromSection = findYtcpErrorSectionSnippet();
      if (fromSection) return fromSection;

      // Fast path: detect trực tiếp qua id cố định của ytcp-error-section
      const errorMsg = document.getElementById("error-message");
      const retryById = document.getElementById("error-retry-button");
      if (
        errorMsg &&
        retryById &&
        isPaintedOnScreen(errorMsg) &&
        isPaintedOnScreen(retryById)
      ) {
        const msgText = (errorMsg.innerText || "").trim();
        if (isStudioErrorText(msgText)) {
          return msgText || "Rất tiếc, đã xảy ra lỗi.";
        }
      }

      // Fallback: tìm nút Retry visible rồi traverse lên
      const buttons = Array.from(
        document.querySelectorAll("button, ytcp-button, tp-yt-paper-button"),
      );
      const retryBtn = buttons.find((el) => {
        if (el.offsetParent === null && el.getClientRects().length === 0) {
          return false;
        }
        const label = (el.textContent || el.getAttribute("aria-label") || "")
          .trim()
          .toLowerCase();
        return label === "retry" || label === "thử lại";
      });
      if (!retryBtn) return null;

      let root = retryBtn.parentElement;
      for (let i = 0; i < 8 && root; i++) {
        const text = (root.innerText || root.textContent || "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();
        if (text.includes("oops") && text.includes("something went wrong")) {
          return "Oops, something went wrong.";
        }
        if (text.includes("something went wrong") && text.length < 400) {
          return "Oops, something went wrong.";
        }
        // Tiếng Việt: "Rất tiếc, đã xảy ra lỗi"
        if (
          (text.includes("rất tiếc") || text.includes("rat tiec")) &&
          (text.includes("xảy ra lỗi") || text.includes("xay ra loi"))
        ) {
          return "Rất tiếc, đã xảy ra lỗi.";
        }
        if (
          (text.includes("đã xảy ra lỗi") || text.includes("xảy ra lỗi")) &&
          text.length < 400
        ) {
          return "Rất tiếc, đã xảy ra lỗi.";
        }
        root = root.parentElement;
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  function hasVisiblePasswordInput() {
    try {
      const inputs = document.querySelectorAll('input[type="password"]');
      for (const el of inputs) {
        if (el.offsetParent !== null || el.getClientRects().length > 0) {
          return true;
        }
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  /**
   * body.innerText đi qua layout tree — đọc được chữ trong closed shadow
   * (querySelector h1.dialog-title thì không). Chỉ exact phrase, không match
   * nút "Đăng xuất" của account switcher.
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
      return (
        t.includes("bạn hiện đã đăng xuất") ||
        t.includes("you have been signed out") ||
        t.includes("you've been signed out")
      );
    } catch {
      return false;
    }
  }

  /**
   * Detect dialog overlay "Bạn hiện đã đăng xuất" / "You have been signed out"
   * bằng CSS selector trực tiếp — tránh phụ thuộc vào innerText qua Shadow DOM.
   * Cấu trúc: tp-yt-paper-dialog[with-backdrop] > h1.dialog-title + button[aria-label="Đăng nhập"]
   */
  function findSignedOutDialog() {
    if (pageHasSignedOutPhrase()) return true;
    try {
      const dialogs = document.querySelectorAll(
        'tp-yt-paper-dialog[with-backdrop][role="dialog"], tp-yt-paper-dialog[with-backdrop][aria-modal="true"]',
      );
      for (const dialog of dialogs) {
        if (dialog.hidden || dialog.getAttribute("aria-hidden") === "true") continue;

        const titleEl = dialog.querySelector(
          'h1.dialog-title, [class*="dialog-title"]',
        );
        const titleText = (titleEl?.textContent || titleEl?.innerText || "")
          .trim()
          .toLowerCase();

        if (
          titleText.includes("đã đăng xuất") ||
          titleText.includes("đăng xuất") ||
          titleText.includes("signed out")
        ) {
          return true;
        }

        // Fallback: tìm class ytcp-auth-confirmation-dialog
        const authMsg = dialog.querySelector(".ytcp-auth-confirmation-dialog");
        if (authMsg) {
          const msgText = (authMsg.textContent || authMsg.innerText || "")
            .trim()
            .toLowerCase();
          if (
            msgText.includes("đăng nhập vào kênh") ||
            msgText.includes("sign in to your channel")
          ) {
            return true;
          }
        }
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  function checkAuthFromLocation() {
    if (pageIsUnloading) return;

    const href = window.location.href;
    if (AuthLogoutUtils.isGoogleSignInUrl(href)) {
      emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.PAGE_REDIRECT, {
        signInUrl: href,
      });
      return;
    }

    const channelId = AuthLogoutUtils.extractChannelIdFromStudioUrl(href);
    const probe = getPageProbeText();

    try {
      const title = (document.title || "").toLowerCase();
      if (
        title.includes("sign in") ||
        title.includes("đăng nhập") ||
        title.includes("log in")
      ) {
        emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.SIGN_IN_DOM);
        return;
      }
    } catch {
      /* ignore */
    }

    if (
      AuthLogoutUtils.isPasswordChallengeText(probe) ||
      (hasVisiblePasswordInput() &&
        /password|mật khẩu|mat khau/i.test(probe))
    ) {
      if (channelId || getChannelInfo().channelId !== "unknown") {
        emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.PASSWORD_CHALLENGE, {
          signInUrl: href,
        });
        return;
      }
    }

    // Detect overlay dialog "Bạn hiện đã đăng xuất" / "You have been signed out"
    // xuất hiện ngay trên trang Studio mà không redirect URL
    if (findSignedOutDialog()) {
      emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.SIGNED_OUT_DIALOG, {
        signInUrl: href,
      });
      return;
    }

    // TH2: bắt buộc Retry + Oops gần nút — không loose-match cả trang
    const oopsSnippet = findStudioOopsErrorSnippet();
    if (oopsSnippet) {
      emitStudioPageError(oopsSnippet, {
        tabKind: isVideoDetailPage(href) ? "video" : "channel",
        videoId: pageVideoId(href) || "",
      });
    } else if (studioPageErrorEmitted) {
      studioPageErrorEmitted = false;
    }
  }

  function startAuthWatch() {
    checkAuthFromLocation();
    setInterval(checkAuthFromLocation, AUTH_CHECK_MS);

    // MutationObserver: bắt ngay khi dialog "Bạn hiện đã đăng xuất" xuất hiện
    // thay vì chờ interval 2 giây.
    try {
      const observer = new MutationObserver((mutations) => {
        if (authLogoutEmitted || pageIsUnloading) return;
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            // Kiểm tra chính node được thêm vào
            if (isSignedOutDialogNode(node)) {
              emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.SIGNED_OUT_DIALOG, {
                signInUrl: window.location.href,
              });
              return;
            }
            // Kiểm tra descendants (dialog có thể thêm vào wrapper)
            const inner = node.querySelector &&
              node.querySelector('tp-yt-paper-dialog[with-backdrop], h1.dialog-title');
            if (inner && findSignedOutDialog()) {
              emitAuthLogout(AuthLogoutUtils.AUTH_LOGOUT_REASON.SIGNED_OUT_DIALOG, {
                signInUrl: window.location.href,
              });
              return;
            }
            const tag = (node.tagName || "").toLowerCase();
            if (
              tag === "ytcp-error-section" ||
              (node.querySelector && node.querySelector("ytcp-error-section"))
            ) {
              const oopsSnippet = findStudioOopsErrorSnippet();
              if (oopsSnippet) {
                emitStudioPageError(oopsSnippet, {
                  tabKind: isVideoDetailPage(window.location.href)
                    ? "video"
                    : "channel",
                  videoId: pageVideoId(window.location.href) || "",
                });
                return;
              }
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    } catch {
      /* ignore — interval fallback vẫn hoạt động */
    }
  }

  /**
   * Kiểm tra một DOM node có phải dialog "Bạn hiện đã đăng xuất" không.
   */
  function isSignedOutDialogNode(node) {
    try {
      const tag = (node.tagName || "").toLowerCase();
      // Node chính là tp-yt-paper-dialog
      if (tag === "tp-yt-paper-dialog" && node.hasAttribute("with-backdrop")) {
        const title = node.querySelector('h1.dialog-title, [class*="dialog-title"]');
        const titleText = (title?.textContent || "").trim().toLowerCase();
        if (titleText.includes("đăng xuất") || titleText.includes("signed out")) {
          return true;
        }
        const authMsg = node.querySelector(".ytcp-auth-confirmation-dialog");
        if (authMsg) {
          const t = (authMsg.textContent || "").trim().toLowerCase();
          if (t.includes("đăng nhập vào kênh") || t.includes("sign in to your channel")) {
            return true;
          }
        }
      }
    } catch {
      /* ignore */
    }
    return false;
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
  let cachedJoinRequestChannelId = "";
  let cachedJoinRequestBody = "";

  function isVideoDetailPage(href) {
    return AuthLogoutUtils.isVideoDetailAnalyticsUrl(href || window.location.href);
  }

  function pageVideoId(href) {
    return AuthLogoutUtils.extractVideoIdFromStudioUrl(href || window.location.href);
  }

  function isExcludedChannelElement(el) {
    return Boolean(
      el?.closest?.("ytcp-navigation-drawer, ytcp-channel-picker, ytcp-account-switcher"),
    );
  }

  function normalizeUc(raw) {
    const resolved = AuthLogoutUtils.normalizeChannelId(raw);
    return resolved && String(resolved).startsWith("UC") ? resolved : "";
  }

  function forEachShadowRoot(root, visit, depth = 0) {
    if (!root || depth > 12) return;
    visit(root, depth);
    const elements = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of elements) {
      if (el.shadowRoot) {
        forEachShadowRoot(el.shadowRoot, visit, depth + 1);
      }
    }
  }

  function readChannelIdFromElement(el) {
    if (!el || isExcludedChannelElement(el)) return "";
    const attrs = [
      el.getAttribute?.("channel-id"),
      el.getAttribute?.("data-channel-id"),
      el.getAttribute?.("channel_id"),
      el.channelId,
      el.externalChannelId,
    ];
    for (const raw of attrs) {
      const resolved = normalizeUc(raw);
      if (resolved) return resolved;
    }
    return "";
  }

  function readChannelIdFromDomDeep() {
    let found = "";
    forEachShadowRoot(document, (root) => {
      if (found) return;
      const scopedSelectors = [
        "ytcp-entity-page-header",
        "ytcp-video-metadata",
        "ytcp-analytics-screen",
        "ytcp-app-header",
        "ytcp-app",
      ];
      for (const selector of scopedSelectors) {
        const el = root.querySelector?.(selector);
        const resolved = readChannelIdFromElement(el);
        if (resolved) {
          found = resolved;
          return;
        }
      }
      const nodes = root.querySelectorAll?.(
        "[channel-id], [data-channel-id], [channel_id]",
      );
      if (!nodes) return;
      for (const el of nodes) {
        const resolved = readChannelIdFromElement(el);
        if (resolved) {
          found = resolved;
          return;
        }
      }
    });
    return found;
  }

  function readChannelIdFromDomForVideoPage() {
    const fromDeep = readChannelIdFromDomDeep();
    if (fromDeep) return fromDeep;
    return "";
  }

  function readChannelIdFromDomForChannelPage() {
    const fromDeep = readChannelIdFromDomDeep();
    if (fromDeep) return fromDeep;

    const selectors = [
      "ytcp-app[channel-id]",
      "ytcp-app-header[channel-id]",
      "ytcp-navigation-drawer [channel-id]",
      "ytcp-app-header [channel-id]",
      "#channel-id",
    ];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      const resolved = readChannelIdFromElement(el);
      if (resolved) return resolved;
    }
    return "";
  }

  function subtreeHasVideoId(node, videoId, depth, seen) {
    if (!node || !videoId || depth > 12) return false;
    if (typeof node !== "object") return false;
    if (seen.has(node)) return false;
    seen.add(node);

    const nodeVideoId = node.videoId || node.externalVideoId || node.entityId;
    if (nodeVideoId === videoId) return true;

    const values = Array.isArray(node) ? node : Object.values(node);
    for (const child of values) {
      if (subtreeHasVideoId(child, videoId, depth + 1, seen)) return true;
    }
    return false;
  }

  function walkJsonForChannel(node, depth, videoId, seen, nearVideo) {
    if (!node || depth > 14) return "";
    if (typeof node !== "object") return "";
    if (seen.has(node)) return "";
    seen.add(node);

    const nodeVideoId = node.videoId || node.externalVideoId || node.entityId;
    const inVideoContext =
      nearVideo || !videoId || nodeVideoId === videoId;

    if (inVideoContext) {
      for (const key of [
        "channelId",
        "externalChannelId",
        "externalId",
        "browseId",
        "ucid",
      ]) {
        const resolved = normalizeUc(node[key]);
        if (resolved) return resolved;
      }
    }

    const values = Array.isArray(node) ? node : Object.values(node);
    for (const child of values) {
      if (!child || typeof child !== "object") continue;
      const childNearVideo =
        inVideoContext || (videoId && subtreeHasVideoId(child, videoId, 0, new Set()));
      const found = walkJsonForChannel(
        child,
        depth + 1,
        videoId,
        seen,
        childNearVideo,
      );
      if (found) return found;
    }
    return "";
  }

  function parseJoinRequestText(bodyText) {
    if (!bodyText || typeof bodyText !== "string") return "";
    try {
      const parsed = JSON.parse(bodyText);
      const videoId = pageVideoId(window.location.href);

      if (videoId || isVideoDetailPage(window.location.href)) {
        const fromVideoJoin = extractChannelFromVideoJoinRequest(parsed, videoId);
        if (fromVideoJoin) return fromVideoJoin;
      }

      const fromWalk = walkJsonForChannel(parsed, 0, videoId, new Set(), false);
      if (fromWalk) return fromWalk;

      const connectors = parsed.connectors || [];
      if (connectors.length === 1) {
        const only = normalizeUc(
          connectors[0].channelId || connectors[0].externalChannelId,
        );
        if (only) return only;
      }
    } catch {
      return "";
    }
    return "";
  }

  /** join request trên tab video detail — screenConfig / connectors / nodes. */
  function extractChannelFromVideoJoinRequest(parsed, videoId) {
    const screens = [
      parsed.screenConfig,
      parsed.screenContext,
      parsed.screen,
    ].filter(Boolean);

    for (const screen of screens) {
      const entity =
        screen.entityId || screen.videoId || screen.externalVideoId;
      if (videoId && entity && entity !== videoId) continue;
      const fromScreen = normalizeUc(
        screen.channelId ||
          screen.externalChannelId ||
          screen.selectedChannelId ||
          screen.injectedChannelId,
      );
      if (fromScreen) return fromScreen;
    }

    if (videoId) {
      for (const node of parsed.nodes || []) {
        const blob = JSON.stringify(node);
        if (!blob.includes(videoId)) continue;
        const fromNode = normalizeUc(
          node.channelId ||
            node.externalChannelId ||
            node.actor?.channelId ||
            node.actor?.externalChannelId,
        );
        if (fromNode) return fromNode;
      }

      for (const connector of parsed.connectors || []) {
        const blob = JSON.stringify(connector);
        if (!blob.includes(videoId) && connector.entityType !== "VIDEO") {
          continue;
        }
        const fromConnector = normalizeUc(
          connector.channelId || connector.externalChannelId,
        );
        if (fromConnector) return fromConnector;
      }
    }

    if (videoId && (parsed.entityId === videoId || parsed.videoId === videoId)) {
      return normalizeUc(parsed.channelId || parsed.externalChannelId);
    }

    return "";
  }

  async function readFetchJoinRequestBody(args) {
    const init = args[1] || {};
    if (typeof init.body === "string") return init.body;

    const req = args[0];
    if (req instanceof Request && req.body) {
      try {
        return await req.clone().text();
      } catch {
        return "";
      }
    }
    return "";
  }

  function extractChannelIdFromRequestBody(body) {
    if (!body) return "";
    if (typeof body === "string") {
      return parseJoinRequestText(body);
    }
    if (body instanceof URLSearchParams) {
      return normalizeUc(body.get("channelId") || body.get("channel_id"));
    }
    if (typeof body === "object") {
      return walkJsonForChannel(body, 0, pageVideoId(window.location.href), new Set(), false);
    }
    return "";
  }

  function readChannelIdFromYtDataForVideo(videoId) {
    if (!videoId) return "";
    const roots = [window.ytInitialData, window.ytcfg?.data_].filter(Boolean);
    const seen = new Set();

    function nodeHasVideoId(node) {
      if (!node || typeof node !== "object") return false;
      if (node.videoId === videoId || node.externalVideoId === videoId) {
        return true;
      }
      return Object.values(node).some(
        (child) =>
          typeof child === "object" &&
          child &&
          (child.videoId === videoId || child.externalVideoId === videoId),
      );
    }

    function walk(node, depth, nearVideo) {
      if (!node || depth > 16 || seen.has(node)) return "";
      if (typeof node !== "object") return "";
      seen.add(node);

      const inVideoContext = nearVideo || nodeHasVideoId(node);
      if (inVideoContext) {
        for (const key of ["channelId", "externalId", "browseId", "ucid"]) {
          const resolved = normalizeUc(node[key]);
          if (resolved) return resolved;
        }
      }

      const values = Array.isArray(node) ? node : Object.values(node);
      for (const child of values) {
        const found = walk(child, depth + 1, inVideoContext);
        if (found) return found;
      }
      return "";
    }

    for (const root of roots) {
      const found = walk(root, 0, false);
      if (found) return found;
    }
    return "";
  }

  function readChannelIdFromYtDataForChannelPage() {
    const roots = [window.ytInitialData].filter(Boolean);
    const seen = new Set();

    function walk(node, depth) {
      if (!node || depth > 10 || seen.has(node)) return "";
      if (typeof node !== "object") return "";
      seen.add(node);

      for (const key of ["channelId", "externalId", "browseId", "ucid"]) {
        const resolved = normalizeUc(node[key]);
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

  function readChannelIdFromYtCfg() {
    const data = window.ytcfg?.data_;
    if (!data) return "";
    const candidates = [
      data.DELEGATED_CHANNEL_ID,
      data.CLIENT_CANONICAL_CHANNEL_ID,
    ];
    for (const raw of candidates) {
      const resolved = normalizeUc(raw);
      if (resolved) return resolved;
    }
    return "";
  }

  function rememberJoinRequestChannel(body) {
    if (typeof body === "string" && body) {
      cachedJoinRequestBody = body;
    }
    // Tab video detail: UC chỉ lấy từ response join (TOP_VIDEO_META), không parse request.
    if (isVideoDetailPage(window.location.href)) {
      return;
    }
    const fromRequest = extractChannelIdFromRequestBody(body);
    if (!fromRequest) return;
    cachedJoinRequestChannelId = fromRequest;
    cachedChannelInfo = null;
  }

  function extractChannelFromDelegationContext(encoded) {
    if (!encoded) return "";
    try {
      const decoded = atob(String(encoded));
      const match = decoded.match(/UC[A-Za-z0-9_-]{10,28}/);
      if (match) return normalizeUc(match[0]);
    } catch {
      /* ignore */
    }
    return "";
  }

  /** UC từ response join — TOP_VIDEO_META / RECENT_VIDEOS (chính xác nhất cho tab video). */
  function extractChannelIdFromJoinResponse(data, videoId) {
    if (!data?.results) return "";

    const metaKeys = [
      {
        key: "0__TOP_VIDEO_META",
        getVideos: (value) => value?.getCreatorVideos?.videos,
      },
      {
        key: "0__RECENT_VIDEOS",
        getVideos: (value) => value?.listCreatorVideos?.videos,
      },
    ];

    for (const { key, getVideos } of metaKeys) {
      const result = data.results.find((r) => r.key === key);
      if (!result) continue;
      const videos = getVideos(result.value) || [];
      for (const video of videos) {
        if (videoId && video.videoId !== videoId) continue;
        const id = normalizeUc(video.channelId);
        if (id) return id;
      }
      if (videoId && videos.length === 1) {
        const id = normalizeUc(videos[0].channelId);
        if (id) return id;
      }
    }

    const tracking =
      data.responseContext?.serviceTrackingParams ||
      data.responseContext?.trackingParams ||
      [];
    for (const svc of tracking) {
      for (const param of svc.params || []) {
        if (param.key === "serializedDelegationContext") {
          const id = extractChannelFromDelegationContext(param.value);
          if (id) return id;
        }
      }
    }

    return "";
  }

  function readChannelMetaFromJoinResponse(data, videoId) {
    if (!data?.results) return null;
    for (const key of ["0__TOP_VIDEO_META", "0__RECENT_VIDEOS"]) {
      const result = data.results.find((r) => r.key === key);
      if (!result) continue;
      const videos =
        result.value?.getCreatorVideos?.videos ||
        result.value?.listCreatorVideos?.videos ||
        [];
      for (const video of videos) {
        if (videoId && video.videoId !== videoId) continue;
        const channelId = normalizeUc(video.channelId);
        if (!channelId) continue;
        // Không dùng video.title làm tên kênh — đó là tên video
        const channelName = readChannelNameFromDom(channelId) || "";
        return { channelId, channelName };
      }
    }
    return null;
  }

  function applyJoinResponseChannel(data) {
    const pageVid = pageVideoId(window.location.href);
    const meta = readChannelMetaFromJoinResponse(data, pageVid);
    const fromJoin =
      meta?.channelId || extractChannelIdFromJoinResponse(data, pageVid);
    if (!fromJoin) return null;

    // Trang video: #entity-name chứa tên video, không phải tên kênh
    // → ưu tiên đọc từ Shadow DOM (navigation drawer), fallback để trống
    const channelName = pageVid
      ? (readChannelNameFromShadowDom(fromJoin) || "")
      : resolveChannelName(fromJoin);

    const channelInfo = {
      channelId: fromJoin,
      channelName,
    };
    cachedChannelInfo = channelInfo;
    cachedChannelHref = window.location.href;
    cachedJoinRequestChannelId = fromJoin;
    sendChannelActive(channelInfo);
    return channelInfo;
  }

  function channelIdFromJoinResponse(data, videoId) {
    if (!data) return "";
    return extractChannelIdFromJoinResponse(data, videoId);
  }

  function extractChannelIdFromPayload(data, videoId) {
    if (videoId) {
      const fromRoot = walkJsonForChannel(data, 0, videoId, new Set(), false);
      if (fromRoot) return fromRoot;

      const results = data?.results || [];
      for (const result of results) {
        const blob = JSON.stringify(result.value || {});
        if (!blob.includes(videoId)) continue;
        const seen = new Set();

        function walk(node, depth) {
          if (!node || depth > 10 || seen.has(node)) return "";
          if (typeof node !== "object") return "";
          seen.add(node);
          for (const key of ["channelId", "externalId", "browseId", "ucid"]) {
            const resolved = normalizeUc(node[key]);
            if (resolved) return resolved;
          }
          const values = Array.isArray(node) ? node : Object.values(node);
          for (const child of values) {
            const found = walk(child, depth + 1);
            if (found) return found;
          }
          return "";
        }

        const fromResult = walk(result.value, 0);
        if (fromResult) return fromResult;
      }

      const fromVideoScope = readChannelIdFromYtDataForVideo(videoId);
      if (fromVideoScope) return fromVideoScope;
    }

    const seen = new Set();
    function walk(node, depth) {
      if (!node || depth > 8 || seen.has(node)) return "";
      if (typeof node !== "object") return "";
      seen.add(node);
      for (const key of ["channelId", "externalId", "browseId", "ucid"]) {
        const resolved = normalizeUc(node[key]);
        if (resolved) return resolved;
      }
      const values = Array.isArray(node) ? node : Object.values(node);
      for (const child of values) {
        const found = walk(child, depth + 1);
        if (found) return found;
      }
      return "";
    }
    return walk(data, 0);
  }

  function resolveChannelIdForPage(href, payload) {
    const videoId = pageVideoId(href);

    if (videoId || isVideoDetailPage(href)) {
      if (payload) {
        const fromJoin = extractChannelIdFromJoinResponse(payload, videoId);
        if (fromJoin) return fromJoin;
      }
      if (
        cachedJoinRequestChannelId &&
        cachedChannelInfo?.channelId === cachedJoinRequestChannelId
      ) {
        return cachedJoinRequestChannelId;
      }
      return AuthLogoutUtils.resolveChannelIdFromStudioUrl(href) || "unknown";
    }

    return (
      AuthLogoutUtils.resolveChannelIdFromStudioUrl(href) ||
      readChannelIdFromDomForChannelPage() ||
      readChannelIdFromYtCfg() ||
      normalizeUc(window.ytcfg?.data_?.CHANNEL_ID) ||
      readChannelIdFromYtDataForChannelPage() ||
      (payload ? extractChannelIdFromPayload(payload, null) : "") ||
      "unknown"
    );
  }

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

  /**
   * Tìm tên kênh trong Shadow DOM của ytcp-navigation-drawer / ytcp-channel-picker.
   * Studio render các element này bằng Shadow DOM nên querySelector thường không vào được.
   */
  function readChannelNameFromShadowDom(channelId) {
    const TITLE_SELECTORS = ["#channel-title", ".channel-title", "[id='channel-title']"];
    const CONTAINER_TAGS = ["ytcp-navigation-drawer", "ytcp-channel-picker", "ytcp-account-item"];
    let found = "";

    forEachShadowRoot(document, (root) => {
      if (found) return;
      // Ưu tiên tìm trong container tag của navigation drawer
      for (const tag of CONTAINER_TAGS) {
        const containers = root.querySelectorAll ? root.querySelectorAll(tag) : [];
        for (const container of containers) {
          for (const sel of TITLE_SELECTORS) {
            const el = container.querySelector?.(sel);
            const text = el?.textContent?.trim();
            if (text) {
              const candidate = normalizeResolvedName(text, channelId);
              if (candidate) { found = candidate; return; }
            }
          }
        }
      }
      // Fallback: bất kỳ #channel-title nào trong shadow root
      for (const sel of TITLE_SELECTORS) {
        const el = root.querySelector?.(sel);
        const text = el?.textContent?.trim();
        if (text) {
          const candidate = normalizeResolvedName(text, channelId);
          if (candidate) { found = candidate; return; }
        }
      }
    });

    return found;
  }

  function readChannelNameFromDom(channelId) {
    // Shadow DOM trước (navigation drawer dùng shadow DOM)
    const fromShadow = readChannelNameFromShadowDom(channelId);
    if (fromShadow) return fromShadow;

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

  function getChannelInfo(payload) {
    const href = window.location.href;
    const videoId = pageVideoId(href);
    const resolvedId = resolveChannelIdForPage(href, payload);

    if (
      cachedChannelInfo &&
      cachedChannelHref === href &&
      cachedChannelInfo.channelId !== "unknown" &&
      resolvedId === cachedChannelInfo.channelId
    ) {
      return cachedChannelInfo;
    }

    // Khi YouTube xóa ytcfg/DOM lúc logout (dialog overlay, không đổi URL),
    // resolvedId có thể = "unknown" dù URL không thay đổi.
    // Giữ nguyên cache last-known-good để emitAuthLogout() không bị drop silently.
    if (
      resolvedId === "unknown" &&
      cachedChannelInfo?.channelId &&
      cachedChannelInfo.channelId !== "unknown" &&
      cachedChannelHref === href
    ) {
      return cachedChannelInfo;
    }

    if (
      videoId &&
      resolvedId !== "unknown" &&
      cachedChannelInfo?.channelId &&
      cachedChannelInfo.channelId !== resolvedId
    ) {
      cachedChannelInfo = null;
    }

    const channelId = resolvedId;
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
    if (authLogoutEmitted && (findSignedOutDialog() || pageHasSignedOutPhrase())) {
      return;
    }
    authLogoutEmitted = false;
    studioPageErrorEmitted = false;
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
    if (targetUrl.includes(JOIN_URL)) {
      if (!AuthLogoutUtils.isStudioAnalyticsCaptureUrl(window.location.href)) {
        return;
      }

      const channelInfo =
        applyJoinResponseChannel(data) || getChannelInfo(data);

      if (channelInfo.channelId !== "unknown") {
        startHeartbeat(channelInfo);
      }

      const videosSummary = extractVideosSummary(data);
      if (videosSummary.length === 0) return;
      if (channelInfo.channelId === "unknown") return;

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

    const channelInfo = getChannelInfo(data);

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
    const url = typeof args[0] === "string" ? args[0] : args[0]?.url;

    if (url?.includes(JOIN_URL)) {
      const bodyText = await readFetchJoinRequestBody(args);
      rememberJoinRequestChannel(bodyText || args[1]?.body);
    }

    const response = await originalFetch(...args);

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
  XMLHttpRequest.prototype.send = function (body) {
    if (this._url?.includes(JOIN_URL)) {
      rememberJoinRequestChannel(body);
    }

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

  function stopHeartbeat() {
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
  }

  function startHeartbeat(initialInfo) {
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    // Không chặn ở đây — cho phép extension phục hồi sau khi user đăng nhập lại
    // trên cùng tab mà không reload. sendChannelActive() bên dưới sẽ reset flags.
    const info = initialInfo || getChannelInfo();
    if (!info.channelId || info.channelId === "unknown") return;
    sendChannelActive(info);
    sendHeartbeatTrigger(info);
    heartbeatInterval = setInterval(() => {
      if (authLogoutEmitted || studioPageErrorEmitted) {
        stopHeartbeat();
        return;
      }
      const currentInfo = getChannelInfo();
      if (currentInfo.channelId === "unknown") return;
      sendChannelActive(currentInfo);
      sendHeartbeatTrigger(currentInfo);
    }, HEARTBEAT_MS);
  }

  function detectAndRegisterChannel() {
    if (isVideoDetailPage(window.location.href)) {
      return;
    }

    let attempts = 0;
    let heartbeatStarted = false;
    let nameResolved = false;

    function tryRegister() {
      attempts++;
      cachedChannelInfo = null;
      const info = getChannelInfo();
      if (info.channelId === "unknown") {
        return false;
      }

      if (!heartbeatStarted) {
        heartbeatStarted = true;
        startHeartbeat();
      }

      // Tiếp tục poll cho đến khi lấy được tên kênh
      if (!nameResolved && info.channelName) {
        nameResolved = true;
        sendChannelActive(info);
      }

      return nameResolved;
    }

    const interval = setInterval(() => {
      if (tryRegister()) {
        clearInterval(interval);
        return;
      }
      if (attempts > 120) clearInterval(interval);
    }, 500);

    const observer = new MutationObserver(() => {
      if (tryRegister()) observer.disconnect();
    });
    if (document.documentElement) {
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["channel-id", "data-channel-id"],
      });
    }
    setTimeout(() => observer.disconnect(), 120000);
  }

  function reportTabClosing() {
    pageIsUnloading = true;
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
