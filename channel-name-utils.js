// Resolve YouTube channel display names (DOM / storage / Telegram).
// Chỉ export qua object — tránh trùng identifier khi importScripts.

const ChannelNameUtils = {
  isPlaceholderChannelName(channelName, channelId) {
    const name = String(channelName ?? "").trim();
    const id = String(channelId ?? "").trim();
    return !name || name === id;
  },

  resolveChannelLabel(channelName, channelId) {
    if (ChannelNameUtils.isPlaceholderChannelName(channelName, channelId)) {
      return null;
    }
    return String(channelName).trim();
  },
};

if (typeof globalThis !== "undefined") {
  globalThis.ChannelNameUtils = ChannelNameUtils;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = ChannelNameUtils;
}
