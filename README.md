# YT Studio Realtime Tracker

Chrome extension (MV3) đồng bộ **view realtime** từ YouTube Studio Analytics lên server seeding, theo dõi nhiều kênh qua side panel, và gửi **cảnh báo vận hành** (Telegram qua backend API).

---

## Tính năng

- Đọc analytics realtime từ trang YouTube Studio bạn đang mở
- Đồng bộ lên API seeding (lấy đơn + gửi view batch)
- Dashboard side panel: danh sách kênh, trạng thái online/offline
- Tự động đảo tab Studio mỗi 5 phút (có thể bật/tắt)
- Cảnh báo khi:
  - API server lỗi / phục hồi

---

## Yêu cầu

- Google Chrome (hoặc Chromium hỗ trợ MV3 + Side Panel)
- Tài khoản có quyền truy cập YouTube Studio của các kênh cần theo dõi
- **API Endpoint** và **API Key** do nhà cung cấp cấp

---

## Cài đặt (development)

1. Mở Chrome → `chrome://extensions`
2. Bật **Developer mode**
3. Chọn **Load unpacked**
4. Chọn thư mục gốc repo extension này (`yt-studio-realtime-tracker-extension/`)
5. Click icon extension → mở **Side Panel**

Sau khi sửa code, bấm **Reload** trên `chrome://extensions`.

---

## Cấu hình lần đầu

1. Mở Side Panel → tab **Cài đặt**
2. Nhập:

| Field | Mô tả | Ví dụ |
|---|---|---|
| **API Endpoint** | Host only, **không** kèm route | `https://staging.mksoft.io:8887` |
| **API Key** | Header `X-Api-Key` | do backend cấp |

3. Bấm **Lưu**

Extension tự ghép route API:

```
{API Endpoint}/ytb-like/api/v1/public
```

> **Lưu ý publish:** host trong Cài đặt phải khớp `host_permissions` trong `manifest.json`. Đổi production URL thì sửa cả `manifest.json` trước khi build zip.

---

## Cách sử dụng

### Kết nối kênh

1. Mở trang analytics realtime của từng kênh trên YouTube Studio, ví dụ:
   ```
   https://studio.youtube.com/channel/UCxxxx/analytics/tab-overview/period-default/explore?entity_type=CHANNEL&time_period=4_hours&explore_type=TABLE_AND_CHART&metric=SUBSCRIBERS&granularity=HOUR
   ```
2. Extension tự nhận kênh và hiển thị trong tab **Danh Sách Kênh**
3. Giữ tab Studio mở (hoặc bật **Tự động đảo tab**) để tiếp tục thu thập view

### Side panel

| Thành phần | Chức năng |
|---|---|
| **Danh Sách Kênh** | Kênh đang theo dõi, view 48h/60m, trạng thái online |
| **Cài đặt** | API Endpoint + API Key |
| **Tự động đảo tab** | Mỗi 5 phút chuyển sang tab Studio kênh khác |
| **Kích Hoạt & Tải Lại Thủ Công** | Đảo tab ngay + fetch lại đơn |
| **Xóa Dữ Liệu** | Xóa storage local (kênh, đơn, cài đặt) |

### Kênh được coi là "online"

Kênh có dữ liệu analytics trong **10 phút** gần nhất (`CHANNEL_RECENT_ACTIVE_MS`).

---

## Luồng hoạt động

```
YouTube Studio (tab trình duyệt)
        │
        ▼
content.js (MAIN world) — chặn/bắt response analytics
        │
        ▼
bridge.js (ISOLATED) — chuyển tiếp sang extension
        │
        ▼
background.js (Service Worker)
   ├─ API A: GET realtime-view-orders
   ├─ API B: POST realtime-view-data/batch
   ├─ Alert API: POST realtime-notify { message }
   └─ Alarms: fetch / submit / probe / đảo tab
        │
        ▼
popup.html (Side Panel) — hiển thị trạng thái
```

### Chu kỳ nền (alarms)

| Alarm | Chu kỳ | Việc làm |
|---|---|---|
| `fetchTasks` | 2 phút | Gọi API A — lấy danh sách đơn realtime |
| `submitInterval` | 30 giây | Gọi API B — gửi view batch |
| `channelHeartbeat` | 1 phút | POST `/channel-heartbeat` — báo kênh đang active |
| `apiHealthProbe` | 1 phút | Probe health API A |
| `autoCycle` | 5 phút | Đảo tab Studio |
| `reconcileStudioTabs` | 1 phút | Kiểm tra tab đóng nhưng chưa báo |

---

## API tích hợp

Base URL (sau khi cấu hình):

```
https://staging.mksoft.io:8887/ytb-like/api/v1/public
```

### API A — Lấy đơn realtime

```
GET /realtime-view-orders?format=channels&page=1&limit=1
Header: X-Api-Key: <apiKey>
```

### API B — Gửi view batch

```
POST /realtime-view-data/batch
Header: X-Api-Key: <apiKey>
Body: { channels: [{ channel_id, videos: [{ order_id, video_id, view_count, hourly_views }] }] }
```

Chu kỳ gửi: **30 giây** (bỏ qua nếu payload trùng lần trước).

### Channel heartbeat

```
POST /channel-heartbeat
Header: X-Api-Key: <apiKey>
Body: { "channel_ids": ["UC...", "..."] }
```

Chu kỳ: **1 phút** — gửi danh sách kênh đang active (tab Studio mở + analytics trong 10 phút).

### Alert API — Cảnh báo Telegram (relay backend)

```
POST /realtime-notify
Header: X-Api-Key: <apiKey>
Body: { "message": "<nội dung HTML đã format sẵn>" }
```

Extension **không** gọi `api.telegram.org` trực tiếp. Backend nhận `message` → gửi Telegram (`parse_mode: HTML`).

Route alert trong `telegram.js`:

```js
const REALTIME_NOTIFY_PATH = "/realtime-notify";
```

**Response mong đợi:** HTTP 2xx, `{ "error_code": 0, "message": "Success", "data": { "sent": true } }`.

### Mẫu payload alert

```json
{
  "message": "🚨 <b>[YT Extension] Server realtime lỗi</b>\n\n📡 API: <code>API B — POST realtime-view-data/batch</code>\n..."
}
```

Emoji (`🚨`, `📡`, `✅`…) là UTF-8 — gửi nguyên trong JSON, Telegram hiển thị bình thường.

---

## Cảnh báo

| Loại | Khi gửi | Dedup |
|---|---|---|
| Server lỗi | API A/B chuyển ok → error | HTTP: 3 phút; app error: 90 giây |
| Server phục hồi | error → ok | 3 phút / API |
| Gmail logout / nhập lại PW | Studio redirect login hoặc challenge password | 5–10 phút / kênh |
| Studio Something went wrong | UI Studio báo lỗi | 1 lần / episode (hết khi UI recovered hoặc đổi video/kênh) |

Template message nằm trong `telegram-alert-format.js`.

---

## Cấu trúc thư mục

| File | Vai trò |
|---|---|
| `manifest.json` | Cấu hình extension MV3 |
| `background.js` | Service worker: API, alarms, tab registry |
| `content.js` | Inject MAIN world — bắt analytics Studio |
| `bridge.js` | Inject ISOLATED — bridge storage/message |
| `popup.html` / `popup.js` | Side panel UI |
| `telegram.js` | Gửi alert qua backend API |
| `telegram-alert-format.js` | Build nội dung message HTML |
| `api-call-state.js` | State API A/B, trigger alert khi đổi phase |
| `studio-tab-registry.js` | Theo dõi tab Studio, dedup đóng tab |
| `auth-logout-utils.js` | Phát hiện logout Gmail |
| `channel-name-utils.js` | Xử lý tên kênh placeholder |
| `build-store-zip.ps1` | Đóng gói zip Chrome Web Store |
| `PRIVACY.md` | Chính sách quyền riêng tư |
| `STORE_LISTING.md` | Mô tả listing store |

---

## Build zip Chrome Web Store (`build-store-zip.ps1`)

Script `build-store-zip.ps1` đóng gói extension thành file zip để upload Chrome Web Store. Chỉ gồm file runtime cần thiết — **không** đưa README, test script, file dev.

### Cách 1 — qua npm (khuyến nghị)

Mở terminal tại **thư mục gốc extension** (`yt-studio-realtime-tracker-extension/`):

```bash
npm run build:extension
```

Lệnh này chạy:

```powershell
powershell -ExecutionPolicy Bypass -File ./build-store-zip.ps1
```

> Không cần `npm install` — repo không có dependency npm, chỉ dùng script trên để gọi PowerShell cho tiện.

### Cách 2 — chạy PowerShell trực tiếp

**PowerShell** (Windows):

```powershell
cd D:\reup\yt-studio-realtime-tracker-extension
powershell -ExecutionPolicy Bypass -File .\build-store-zip.ps1
```

### Kết quả

| | |
|---|---|
| **File output** | `../dist/yt-studio-realtime-tracker.zip` (thư mục `dist/` cùng cấp với repo extension) |
| **Upload** | [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) |

Khi thành công, terminal in:

```
Created: ...\dist\yt-studio-realtime-tracker.zip
Upload this zip at https://chrome.google.com/webstore/devconsole
```

### File được đóng gói

`manifest.json`, `background.js`, `content.js`, `bridge.js`, `popup.html`, `popup.js`, `icon-16.png`, `icon-48.png`, `icon-128.png`, `telegram.js`, `telegram-alert-format.js`, `api-call-state.js`, `studio-tab-registry.js`, `auth-logout-utils.js`, `channel-name-utils.js`

### File không đóng gói (cố ý)

`README.md`, `PRIVACY.md`, `STORE_LISTING.md`, `build-store-zip.ps1`, file test/dev khác.

### Lỗi thường gặp

| Lỗi | Cách xử lý |
|---|---|
| `execution of scripts is disabled` | Thêm `-ExecutionPolicy Bypass` như ví dụ trên |
| `Missing required file: icon-*.png` | Đảm bảo có đủ 3 icon PNG trong `extension/` |
| `Missing required file: ...` | Kiểm tra file runtime còn trong `$include` của script |
| Zip cũ không cập nhật | Script tự xóa zip cũ trước khi tạo mới — chạy lại lệnh build |

### Trước khi publish

1. Cập nhật `host_permissions` trong `manifest.json` nếu đổi API host
2. Host `PRIVACY.md` (URL public cho store)
3. Chuẩn bị screenshot theo `STORE_LISTING.md`
4. Chạy build → upload `dist/yt-studio-realtime-tracker.zip`

---

## Xử lý sự cố

| Triệu chứng | Gợi ý |
|---|---|
| Không thấy kênh | Mở đúng trang analytics realtime Studio của kênh |
| Không gửi được view | Kiểm tra API Key, tab Studio còn mở, kênh online (< 10 phút) |
| Không nhận cảnh báo | Kiểm tra API Endpoint/Key; backend đã bật `/realtime-notify` |
| Lỗi CORS / blocked | Host API phải có trong `manifest.json` |
| Đổi API host mà không báo lỗi | Extension reset state khi đổi endpoint — thử tạo lỗi để test |
| Side panel trống | Reload extension; mở lại side panel |

### Debug

- Service worker log: `chrome://extensions` → extension → **Service worker**
- Storage: DevTools → Application → Local Storage → extension ID

---

## Quyền extension

| Permission | Lý do |
|---|---|
| `storage` | Lưu kênh, đơn, cài đặt API |
| `alarms` | Fetch/submit/probe định kỳ |
| `sidePanel` | Giao diện dashboard |
| `tabs` | Đảo tab Studio, phát hiện đóng tab |
| `studio.youtube.com` | Đọc analytics, inject script |
| `staging.mksoft.io:8887` | Gọi API seeding + alert |
| `accounts.google.com` | Phát hiện redirect đăng nhập |

---

## Liên hệ / phát triển thêm

- Đổi route alert: sửa `REALTIME_NOTIFY_PATH` trong `telegram.js`
- Đổi host API production: sửa `manifest.json` + default trong `background.js`
- Test format message: `npm run test:telegram:tab-closed:dry` (script ở `scripts/extension-tests/`)
