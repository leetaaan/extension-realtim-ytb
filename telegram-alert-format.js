// Shared Telegram alert text (background + test script)

function getChannelNameUtils() {
  if (typeof require !== "undefined") {
    return require("./channel-name-utils.js");
  }
  return (
    globalThis.ChannelNameUtils || {
      isPlaceholderChannelName: (name, id) => {
        const n = String(name ?? "").trim();
        const i = String(id ?? "").trim();
        return !n || n === i;
      },
      resolveChannelLabel: (name, id) => {
        const n = String(name ?? "").trim();
        const i = String(id ?? "").trim();
        if (!n || n === i) return null;
        return n;
      },
    }
  );
}

const MAX_CHANNELS_IN_ALERT = 8;
const MAX_ORDERS_IN_ALERT = 15;

function escapeTelegramHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatVietnamTime(date = new Date()) {
  return date.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
}

function storageChannelName(channels, id) {
  const raw = channels?.[id]?.channelName;
  const { isPlaceholderChannelName } = getChannelNameUtils();
  return isPlaceholderChannelName(raw, id) ? "" : String(raw).trim();
}

function buildActiveChannelSummaries(channels, channelIds) {
  return (channelIds || []).map((id) => ({
    channelId: id,
    channelName: storageChannelName(channels, id),
  }));
}

function formatChannelListLine(ch) {
  const { resolveChannelLabel } = getChannelNameUtils();
  const label = resolveChannelLabel(ch.channelName, ch.channelId);
  if (label) {
    return `• ${escapeTelegramHtml(label)} — <code>${escapeTelegramHtml(ch.channelId)}</code>`;
  }
  return `• <code>${escapeTelegramHtml(ch.channelId)}</code> <i>(chưa lấy được tên kênh)</i>`;
}

function formatOrderChannelSuffix(order) {
  const { resolveChannelLabel } = getChannelNameUtils();
  const label = resolveChannelLabel(order.channelName, order.channelId);
  if (label) return escapeTelegramHtml(label);
  return `<code>${escapeTelegramHtml(order.channelId)}</code>`;
}

function buildAffectedOrdersFromTasks(tasks, channels, filterChannelIds) {
  const idSet = filterChannelIds?.length
    ? new Set(filterChannelIds)
    : null;
  const orders = [];

  (tasks || []).forEach((task) => {
    if (idSet && !idSet.has(task.channel_id)) return;
    const channelName = storageChannelName(channels, task.channel_id);
    (task.videos || []).forEach((v) => {
      orders.push({
        orderId: v.order_id,
        videoId: v.video_id,
        channelId: task.channel_id,
        channelName,
      });
    });
  });

  return orders;
}

function buildAffectedOrdersFromPayload(payloadChannels, channels) {
  const orders = [];

  (payloadChannels || []).forEach((ch) => {
    const channelName = storageChannelName(channels, ch.channel_id);
    (ch.videos || []).forEach((v) => {
      orders.push({
        orderId: v.order_id,
        videoId: v.video_id,
        channelId: ch.channel_id,
        channelName,
      });
    });
  });

  return orders;
}

function appendChannelSection(lines, activeChannels) {
  const list = activeChannels || [];
  if (list.length === 0) return;

  lines.push("");
  lines.push(`📺 <b>Kênh đang active (${list.length}):</b>`);

  const shown = list.slice(0, MAX_CHANNELS_IN_ALERT);
  shown.forEach((ch) => {
    lines.push(formatChannelListLine(ch));
  });

  if (list.length > MAX_CHANNELS_IN_ALERT) {
    lines.push(
      `<i>… và ${list.length - MAX_CHANNELS_IN_ALERT} kênh khác</i>`,
    );
  }
}

function appendOrderSection(lines, affectedOrders) {
  const list = affectedOrders || [];
  if (list.length === 0) return;

  lines.push("");
  lines.push(`📦 <b>Đơn realtime bị ảnh hưởng (${list.length}):</b>`);

  const shown = list.slice(0, MAX_ORDERS_IN_ALERT);
  shown.forEach((o) => {
    const orderPart = o.orderId
      ? `Order <code>${escapeTelegramHtml(o.orderId)}</code>`
      : "Order ?";
    const videoPart = o.videoId
      ? `Video <code>${escapeTelegramHtml(o.videoId)}</code>`
      : "";
    lines.push(
      `• ${orderPart}${videoPart ? ` | ${videoPart}` : ""} | ${formatOrderChannelSuffix(o)}`,
    );
  });

  if (list.length > MAX_ORDERS_IN_ALERT) {
    lines.push(
      `<i>… và ${list.length - MAX_ORDERS_IN_ALERT} đơn khác</i>`,
    );
  }
}

/**
 * Same body as extension sends on real server failure.
 */
function buildServerFailureAlertText(apiLabel, details = {}) {
  const lines = [
    details.isTest
      ? "🧪 <b>[YT Extension] TEST — Server realtime lỗi</b>"
      : "🚨 <b>[YT Extension] Server realtime lỗi</b>",
    "",
    `📡 API: <code>${escapeTelegramHtml(apiLabel)}</code>`,
    `🕐 Thời gian: ${formatVietnamTime()}`,
    `❌ Lỗi: ${escapeTelegramHtml(details.message || "Không xác định")}`,
  ];

  if (details.status) {
    lines.push(`📶 HTTP: ${details.status}`);
  }
  if (details.host) {
    lines.push(`🌐 Host: <code>${escapeTelegramHtml(details.host)}</code>`);
  }

  appendChannelSection(lines, details.activeChannels);
  appendOrderSection(lines, details.affectedOrders);

  lines.push("");
  if (details.isTest) {
    lines.push(
      "<i>Đây là tin test — server thực tế có thể vẫn hoạt động bình thường.</i>",
    );
  } else {
    lines.push(
      "<i>Realtime có thể bị gián đoạn cho đến khi server phục hồi.</i>",
    );
  }

  return lines.join("\n");
}

function buildServerRecoveryAlertText(apiLabel, details = {}) {
  const lines = [
    details.isTest
      ? "✅ <b>[YT Extension] TEST — Server realtime đã phục hồi</b>"
      : "✅ <b>[YT Extension] Server realtime đã phục hồi</b>",
    "",
    `📡 API: <code>${escapeTelegramHtml(apiLabel)}</code>`,
    `🕐 Thời gian: ${formatVietnamTime()}`,
  ];

  appendChannelSection(lines, details.activeChannels);
  appendOrderSection(lines, details.affectedOrders);

  if (details.isTest) {
    lines.push("", "<i>Tin test phục hồi.</i>");
  }

  return lines.join("\n");
}

function buildStudioPageErrorAlertText(details = {}) {
  const isVideo = details.tabKind === "video" || details.videoId;
  const lines = [
    isVideo
      ? "💥 <b>[YT Extension] Studio VIDEO — Something went wrong</b>"
      : "💥 <b>[YT Extension] Studio CHANNEL — Something went wrong</b>",
    "",
    `🕐 Thời gian: ${formatVietnamTime()}`,
    `📺 Kênh: ${escapeTelegramHtml(details.channelName || details.channelId || "?")}`,
    `🆔 Channel ID: <code>${escapeTelegramHtml(details.channelId || "?")}</code>`,
  ];

  if (details.videoId) {
    lines.push(
      `🎬 Video ID: <code>${escapeTelegramHtml(details.videoId)}</code>`,
    );
  }
  lines.push(
    `📑 Tab: ${isVideo ? "Video analytics" : "Channel analytics"}`,
  );

  if (details.pageUrl) {
    lines.push(
      `🔗 URL: <code>${escapeTelegramHtml(String(details.pageUrl).slice(0, 180))}</code>`,
    );
  }
  if (details.snippet) {
    lines.push(
      `📝 Chi tiết: ${escapeTelegramHtml(String(details.snippet).slice(0, 160))}`,
    );
  }

  appendOrderSection(lines, details.affectedOrders);

  lines.push("");
  lines.push(
    isVideo
      ? "<i>Tab analytics video đang lỗi UI (không phải đóng tab channel). Reload/Retry tab video nếu cần sync video.</i>"
      : "<i>Tab Studio channel đang lỗi UI — reload trang hoặc mở lại analytics để tiếp tục sync.</i>",
  );

  return lines.join("\n");
}

function buildLogoutNotifyMessage(channelId, channelName, reason, options = {}) {
  const name =
    channelName && channelName !== channelId
      ? escapeTelegramHtml(String(channelName))
      : escapeTelegramHtml(String(channelId || "?"));
  const time = formatVietnamTime();

  const lines = [
    "🔐 <b>[YT Extension] Studio logout / cần đăng nhập lại</b>",
    "",
    `🕐 Thời gian: ${time}`,
    `📺 Kênh: ${name}`,
    `🆔 Channel ID: <code>${escapeTelegramHtml(String(channelId || "?"))}</code>`,
    `⚠️ Lý do: ${escapeTelegramHtml(String(reason || "unknown"))}`,
    "",
  ];

  return lines.join("\n");
}

/** Sample data for Node test script (same shape as chrome.storage). */
function getSampleAlertContext() {
  const channels = {
    UCsampleChannel001: {
      channelId: "UCsampleChannel001",
      channelName: "Kênh Demo Alpha",
    },
    UCsampleChannel002: {
      channelId: "UCsampleChannel002",
      channelName: "Kênh Demo Beta",
    },
  };

  const channelIds = Object.keys(channels);
  const realtimeTasks = [
    {
      channel_id: "UCsampleChannel001",
      videos: [
        { order_id: "ORD-10001", video_id: "dQw4w9WgXcQ" },
        { order_id: "ORD-10002", video_id: "abc123xyz00" },
      ],
    },
    {
      channel_id: "UCsampleChannel002",
      videos: [{ order_id: "ORD-20001", video_id: "vid99887766" }],
    },
  ];

  const payloadChannels = [
    {
      channel_id: "UCsampleChannel001",
      videos: [
        { order_id: "ORD-10001", video_id: "dQw4w9WgXcQ" },
        { order_id: "ORD-10002", video_id: "abc123xyz00" },
      ],
    },
    {
      channel_id: "UCsampleChannel002",
      videos: [{ order_id: "ORD-20001", video_id: "vid99887766" }],
    },
  ];

  return {
    channels,
    channelIds,
    activeChannels: buildActiveChannelSummaries(channels, channelIds),
    ordersFromTasks: buildAffectedOrdersFromTasks(
      realtimeTasks,
      channels,
      channelIds,
    ),
    ordersFromPayload: buildAffectedOrdersFromPayload(
      payloadChannels,
      channels,
    ),
  };
}

const TelegramAlertFormat = {
  escapeTelegramHtml,
  formatVietnamTime,
  buildActiveChannelSummaries,
  buildAffectedOrdersFromTasks,
  buildAffectedOrdersFromPayload,
  buildServerFailureAlertText,
  buildServerRecoveryAlertText,
  buildStudioPageErrorAlertText,
  buildLogoutNotifyMessage,
  getSampleAlertContext,
  MAX_CHANNELS_IN_ALERT,
  MAX_ORDERS_IN_ALERT,
};

if (typeof globalThis !== "undefined") {
  globalThis.TelegramAlertFormat = TelegramAlertFormat;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = TelegramAlertFormat;
}
