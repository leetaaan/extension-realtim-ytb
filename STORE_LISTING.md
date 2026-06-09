# Chrome Web Store — YT Studio Realtime Tracker

Copy-paste vào [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole).  
Giới hạn short description: **132 ký tự**.

---

## Short description (English) — 132 chars max

```
Sync YouTube Studio realtime views to your seeding API. Multi-channel dashboard, backend alerts on errors.
```

*(103 ký tự)*

---

## Short description (Tiếng Việt) — 132 ký tự max

```
Đồng bộ view realtime YouTube Studio lên API seeding. Dashboard nhiều kênh, cảnh báo backend khi lỗi/mất tab.
```

*(102 ký tự)*

---

## Long description (English)

```
YT Studio Realtime Tracker helps operators sync live view counts from YouTube Studio Analytics to a seeding / SMM backend you configure.

SINGLE PURPOSE
This extension reads realtime channel analytics from YouTube Studio pages you open and pushes matched view metrics to your API for active realtime orders.

HOW IT WORKS
1. Install the extension and open the side panel (click the extension icon).
2. Go to Settings and enter your API Endpoint (host only) and API Key.
3. Open YouTube Studio → Channel analytics → Realtime (Explore / Latest activity) for each channel you want to track.
4. The extension detects active channels, fetches your realtime orders from the API, and submits 60-minute and 48-hour view counts on a schedule—even when Studio tabs run in the background.

FEATURES
• Multi-channel dashboard: see which Studio tabs are open, offline, or closed
• Realtime orders view: order ID, video ID, and latest captured views
• Background sync via Chrome alarms (fetch orders + submit views)
• Operational alerts via your backend API when the server errors or a Studio tab closes (only if the channel still has active realtime orders)
• Manual tab wake-up and optional auto tab cycling every 5 minutes

WHAT DATA IS USED
The extension only runs on studio.youtube.com pages you visit. It reads channel/video analytics already shown in Studio and stores state locally in Chrome. Your API Endpoint and API Key stay on your device.

PERMISSIONS
• YouTube Studio: read analytics from pages you open
• Your seeding API host (declared in manifest): sync view data and send alert messages
• Google Accounts: detect sign-in redirects when a Studio session expires
• Tabs: detect when Studio tabs are opened or closed

SETUP REQUIRED
You need an API Endpoint and API Key from your seeding service provider. The API host must match the host permission bundled with this extension build.

Privacy policy: [ADD YOUR PUBLIC PRIVACY POLICY URL]

Support: [ADD YOUR SUPPORT EMAIL OR URL]
```

---

## Long description (Tiếng Việt)

```
YT Studio Realtime Tracker giúp đồng bộ số view realtime từ YouTube Studio Analytics lên server seeding / SMM do bạn cấu hình.

MỤC ĐÍCH SỬ DỤNG
Extension đọc số liệu analytics realtime trên các trang YouTube Studio bạn mở và gửi view khớp với đơn hàng realtime đang chạy lên API của bạn.

CÁCH DÙNG
1. Cài extension, mở side panel (bấm icon extension).
2. Vào tab Cài đặt: nhập API Endpoint (chỉ host, không kèm route) và API Key.
3. Mở YouTube Studio → Analytics kênh → Realtime (Explore / Hoạt động mới nhất) cho từng kênh cần theo dõi.
4. Extension tự nhận kênh active, lấy đơn realtime từ API và gửi view 60 phút / 48 giờ theo lịch — kể cả khi tab Studio chạy nền.

TÍNH NĂNG
• Bảng theo dõi nhiều kênh: đang mở, ngoại tuyến, đã đóng tab
• Tab Đơn hàng: order ID, video ID, view mới nhất
• Đồng bộ nền qua Chrome alarms (lấy đơn + gửi view)
• Cảnh báo vận hành qua backend API: lỗi server; đóng tab kênh còn đơn realtime
• Kích hoạt / đảo tab thủ công hoặc tự động (5 phút)

DỮ LIỆU
Chỉ chạy trên studio.youtube.com do bạn mở. Đọc analytics Studio hiển thị trên trang; lưu cục bộ trong Chrome. API Endpoint và API Key do bạn nhập, lưu trên máy.

QUYỀN
• YouTube Studio: đọc analytics trang bạn mở
• Host API seeding (khai báo trong manifest): gửi view và cảnh báo vận hành
• Google Accounts: phát hiện phiên đăng nhập hết hạn
• Tabs: biết tab Studio mở/đóng

YÊU CẦU
Cần API Endpoint và API Key từ nhà cung cấp dịch vụ. Host API phải khớp host permission trong bản extension.

Chính sách quyền riêng tư: [ĐIỀN URL PRIVACY POLICY CÔNG KHAI]

Hỗ trợ: [ĐIỀN EMAIL HOẶC URL HỖ TRỢ]
```

---

## Single purpose justification (for review form)

**English:**
```
Synchronize realtime YouTube Studio channel analytics view counts to a user-configured seeding API for active realtime view orders.
```

**Tiếng Việt:**
```
Đồng bộ số view realtime từ YouTube Studio Analytics lên API seeding do người dùng cấu hình, cho các đơn view realtime đang chạy.
```

---

## Permission justifications (copy per field)

Chrome Web Store form — paste **English** below (reviewers read English). Mỗi ô tối đa 1000 ký tự.

### storage justification

```
The extension stores operator data locally on the user's device: API Endpoint and API Key (user-entered settings), per-channel analytics state (channel ID, name, last view counts, online/offline status), active realtime order list from the seeding API, tab-cycle index, alert dedup timestamps, and optional debug logs. This data is required so the side panel dashboard works after reload, background sync can continue, and the user can clear data from the panel. No data is uploaded to the developer — only to the user's configured API.
```

### alarms justification

```
Chrome alarms wake the service worker on a schedule so realtime sync continues when YouTube Studio tabs run in the background: fetch realtime orders every 2 minutes, submit view batch backup every 1 minute, optional auto tab cycling every 5 minutes, API health probe every 1 minute, and Studio tab reconciliation every 1 minute. Alarms are the only reliable way to run periodic tasks in MV3 when the browser throttles inactive tabs.
```

### sidePanel justification

```
The side panel is the main operator UI: channel list with online/offline status, realtime orders with latest views, and Settings (API Endpoint + API Key). Clicking the extension icon opens this panel so users can monitor multiple YouTube Studio channels without leaving Studio pages.
```

### tabs justification

```
The extension tracks which YouTube Studio channel tabs are open or closed (query/update/reload studio.youtube.com/channel/* URLs). This is required to: (1) map each channel to its Studio tab, (2) detect when a tracked channel tab is closed and alert the operator, (3) optionally rotate focus across open Studio tabs for background data collection, and (4) reload tabs during manual or scheduled wake-up. The extension does not read tab content outside YouTube Studio channel pages.
```

### Host permission justification

```
• studio.youtube.com — Content scripts run only on YouTube Studio channel pages the user opens, to read realtime analytics already displayed in Studio and forward metrics to the extension.

• accounts.google.com — Detect when Google redirects the user to sign-in (session expired) while on Studio, so the operator knows the channel stopped syncing.

• staging.mksoft.io:8887 — User-configured seeding API host (bundled in this build). The extension calls this host only to: fetch realtime view orders, submit matched view counts, and POST operational alert messages. All calls use the user's API Key header. No other domains are contacted.
```

### Remote code — chọn **No, I am not using remote code**

Extension **không** tải hoặc thực thi JS từ server/CDN. Mọi file (`background.js`, `content.js`, `telegram.js`, …) đều đóng gói trong zip. `importScripts` trong service worker chỉ load file local trong package.

Nếu form bắt buộc giải thích khi chọn No, để trống hoặc không cần điền thêm.

---

## Permission justifications (bảng tham khảo)

| Permission / Host | Justification |
|-------------------|---------------|
| `storage` | Save channel state, order list, and API settings locally. |
| `alarms` | Periodic fetch/submit when Studio tabs run in background. |
| `sidePanel` | Operator dashboard for channels, orders, and settings. |
| `tabs` | Detect open/closed YouTube Studio tabs per channel. |
| `studio.youtube.com` | Read realtime analytics from Studio pages the user opens. |
| `accounts.google.com` | Detect Google sign-in redirects when Studio session expires. |
| Seeding API host | Sync view data and send operational alert messages via backend relay. |

---

## Data usage disclosure (Chrome Web Store form)

### Tick các ô sau

| Category | Tick? | Lý do |
|----------|-------|-------|
| Personally identifiable information | **Không** | Không thu name, email, địa chỉ, tuổi, số ID cá nhân |
| Health information | **Không** | — |
| Financial and payment information | **Không** | — |
| Authentication information | **Có** | User nhập API Key (credential) → lưu `chrome.storage.local`, gửi header `X-Api-Key` tới API do user cấu hình |
| Personal communications | **Không** | Không đọc email, chat, tin nhắn |
| Location | **Không** | Không thu GPS/IP để lưu trữ |
| Web history | **Không** | Không lưu lịch sử duyệt web; chỉ query tab Studio đang mở |
| User activity | **Có** | Theo dõi tab Studio mở/đóng (`tabs` API) — phục vụ đồng bộ và cảnh báo mất tab |
| Website content | **Có** | Đọc analytics trên trang YouTube Studio user mở: channel ID, tên kênh, video ID, view realtime |

### Certifications — tick cả 3

1. ✅ I do not sell or transfer user data to third parties, outside of the approved use cases  
2. ✅ I do not use or transfer user data for purposes unrelated to my item's single purpose  
3. ✅ I do not use or transfer user data to determine creditworthiness or for lending purposes  

**Ghi chú:** Dữ liệu chỉ gửi tới server seeding do **người dùng** cấu hình (API Endpoint + Key), không gửi về developer extension.

---

## Category & keywords

- **Category:** Productivity (hoặc Developer Tools)
- **Language:** Vietnamese, English
- **Keywords (EN):** youtube studio, analytics, realtime, smm, seeding, multi channel
- **Keywords (VI):** youtube studio, analytics, realtime, đồng bộ view, nhiều kênh

---

## Screenshots checklist (bạn tự chụp)

1. Side panel — tab Danh sách kênh (có kênh đang hoạt động)
2. Tab Đơn hàng — order + view 60p/48h
3. Tab Cài đặt — API + Telegram
4. (Optional) Telegram alert mẫu (che token/chat id)

Kích thước: **1280×800** hoặc **640×400** PNG/JPEG.
