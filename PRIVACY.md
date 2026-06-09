# Privacy Policy — YT Studio Realtime Tracker

**Last updated:** June 2026

## English

### Overview

YT Studio Realtime Tracker is a Chrome extension that reads YouTube Studio Analytics data from pages you open, stores metrics locally on your device, and sends matched realtime view counts to a seeding API server **you configure**. Operational alerts (API errors, closed Studio tabs) are sent through the same backend API — the extension does not call Telegram directly.

We do not sell user data. Data stays on your device except when sent to endpoints you configure.

### Data we collect

The extension only runs when you open **YouTube Studio** (`studio.youtube.com`):

| Data | Purpose | Stored where |
|------|---------|--------------|
| Channel ID, channel name | Identify tracked channels | `chrome.storage.local` on your device |
| Video ID, 60-minute / 48-hour views | Sync realtime metrics to your seeding API | Local storage + sent to your configured API |
| Order ID (from seeding API) | Match views to orders | Local storage |
| API Endpoint, API Key (you enter) | Call your seeding server | Local storage |

### Data sent externally

1. **Your seeding API (you configure):** channel ID, order ID, video ID, realtime view counts, and operational alert messages.
2. **No data is sent to the extension developer** unless you configure a third-party API URL yourself.

### Chrome permissions

| Permission | Why |
|------------|-----|
| `storage` | Save channel state, orders, and settings |
| `alarms` | Periodic sync when tabs run in background |
| `sidePanel` | Operator dashboard |
| `tabs` | Detect open/closed YouTube Studio tabs |
| `studio.youtube.com` | Read analytics from pages you open |
| `accounts.google.com` | Detect Google sign-in when Studio session expires |
| Seeding API host (in manifest) | Fetch orders, submit views, send alerts |

### Security

- API Key is entered by you and stored locally; it is sent only to your configured API host.
- Do not share your API Key with untrusted parties.

### Delete your data

In the extension side panel → **Xóa Dữ Liệu** (Clear Data), or uninstall the extension (Chrome removes extension storage).

### Contact

Support: [YOUR_EMAIL_OR_SUPPORT_URL]

---

## Tiếng Việt

### Tổng quan

YT Studio Realtime Tracker là extension Chrome đọc dữ liệu YouTube Studio Analytics trên trang bạn mở, lưu cục bộ trên máy, và gửi view realtime khớp đơn hàng lên server seeding **do bạn cấu hình**. Cảnh báo vận hành (lỗi API, đóng tab Studio) gửi qua cùng backend API — extension **không** gọi Telegram trực tiếp.

Chúng tôi không bán dữ liệu người dùng. Dữ liệu ở trên máy bạn, trừ khi gửi tới endpoint do bạn cấu hình.

### Dữ liệu thu thập

Extension chỉ hoạt động khi bạn mở **YouTube Studio** (`studio.youtube.com`):

| Dữ liệu | Mục đích | Lưu ở đâu |
|--------|----------|-----------|
| Channel ID, tên kênh | Nhận diện kênh đang theo dõi | `chrome.storage.local` trên máy bạn |
| Video ID, view 60 phút / 48 giờ | Đồng bộ realtime lên server seeding | Storage local + gửi tới API bạn cấu hình |
| Order ID (từ API seeding) | Ghép view với đơn hàng | Storage local |
| API Endpoint, API Key (bạn nhập) | Gọi server seeding | Storage local |

### Dữ liệu gửi ra ngoài

1. **Server seeding (do bạn cấu hình):** channel ID, order ID, video ID, số view realtime, và tin cảnh báo vận hành.
2. **Không gửi dữ liệu về developer extension** trừ khi bạn tự cấu hình URL API bên thứ ba.

### Quyền Chrome

| Quyền | Lý do |
|-------|-------|
| `storage` | Lưu trạng thái kênh, đơn, cấu hình |
| `alarms` | Đồng bộ định kỳ khi tab nền |
| `sidePanel` | Bảng điều khiển theo dõi |
| `tabs` | Biết tab Studio nào đang mở/đóng |
| `studio.youtube.com` | Đọc analytics từ trang bạn mở |
| `accounts.google.com` | Phát hiện phiên đăng nhập Google hết hạn |
| Host API seeding (trong manifest) | Lấy đơn, gửi view, gửi cảnh báo |

### Bảo mật

- API Key do bạn nhập, lưu local, chỉ gửi tới host API bạn cấu hình.
- Không chia sẻ API Key cho bên không tin cậy.

### Xóa dữ liệu

Trong side panel → **Xóa Dữ Liệu**, hoặc gỡ extension (Chrome xóa storage của extension).

### Liên hệ

Hỗ trợ: [YOUR_EMAIL_OR_SUPPORT_URL]
