# Privacy Policy

**Product:** YT Studio Realtime Tracker (Chrome extension)  
**Last updated:** 21 August 2026

This is the privacy policy for the Chrome extension **YT Studio Realtime Tracker**. It describes what data the extension handles, why, where it is stored, and how you can delete it.

We do not sell user data. We do not use data for advertising, credit scoring, or unrelated analytics.

---

## English

### 1. Who this extension is for

This extension is an operator tool. It reads **YouTube Studio Analytics** on pages you open and syncs realtime view counts to a **seeding API you configure** (API Endpoint + API Key in Settings).

### 2. Data we collect

The extension runs on **YouTube Studio** (`studio.youtube.com`) and, for session-loss detection, may inspect **Google sign-in** pages (`accounts.google.com`).

| Data | Purpose | Stored where |
|------|---------|--------------|
| YouTube channel ID and channel name | Identify tracked channels | `chrome.storage.local` on your device |
| Video ID, 60-minute / 48-hour view counts | Sync realtime metrics to your seeding API | Local storage and your configured API |
| Order ID (from your seeding API) | Match views to active orders | Local storage |
| API Endpoint and API Key (you enter) | Authenticate calls to your seeding server | Local storage (`X-Api-Key` header to that host only) |
| Presence/absence of YouTube/Google session cookies | Detect when a Studio session expires | **Not stored.** Only presence/removal is checked |
| On-page “signed out” / “Đã đăng xuất” text | Detect logout so operators can be alerted | **Not stored.** Read-only check on the open tab |

We do **not** collect: personal name, email, phone, address, payment data, browsing history outside Studio/sign-in detection, or Google cookie **values**.

### 3. Data sent off the device

1. **Your seeding API** (the host you enter in Settings, which must match a host declared in the extension manifest): channel ID, order ID, video ID, realtime view counts, heartbeats, and operational alert messages.
2. **Operational alerts:** session-lost / Studio UI error / API error messages may be sent to your seeding API (`/realtime-notify`) and, if that call cannot complete, as a fallback to **Telegram Bot API** (`api.telegram.org`) for operator alert groups. Alert text may include channel name, channel ID, video ID, error snippet, and logout reason. It is not used for advertising.
3. **No data is sent to the extension developer** unless you yourself set the API Endpoint to a server they operate.

### 4. Chrome permissions

| Permission | Why we use it |
|------------|----------------|
| `storage` | Save channel state, orders, and Settings (endpoint, API key) |
| `alarms` | Periodic fetch/submit while Studio tabs run in the background |
| `sidePanel` | Operator dashboard |
| `tabs` | Know which YouTube Studio tabs are open or closed |
| `cookies` | Detect whether a YouTube/Google login session still exists (cookie **names** such as SID, SAPISID, LOGIN_INFO). Values are not stored or uploaded |
| `scripting` | Run a short **read-only** check on open Studio or Google sign-in tabs for “signed out” / “Đã đăng xuất” text so alerts can fire when Chrome has focused the Google tab. The script does not change the page or read passwords |
| `studio.youtube.com` / `*.youtube.com` | Read analytics already shown on Studio pages you open |
| `accounts.google.com` / `*.google.com` | Detect Google sign-in / signed-out UI when a Studio session expires |
| Seeding API hosts (in the manifest) | Fetch orders, submit views, send alerts |
| `api.telegram.org` | Fallback operator alerts if the seeding notify API is unavailable |

### 5. How long we keep data

Local data stays until you clear it or uninstall the extension. The extension does not run its own cloud database of users. Retention on your seeding API or Telegram groups is controlled by those services.

### 6. Sharing and selling

We do not sell or rent data. Data leaves the device only to the API host you configure and, for fallback alerts, Telegram as described above.

### 7. Security

- The API Key is stored locally and sent only to your configured API host.
- Do not share your API Key with untrusted parties.
- Keep Chrome and the extension updated.

### 8. Delete your data

- Side panel → **Xóa Dữ Liệu** (Clear Data), or  
- Uninstall the extension (Chrome removes that extension’s `chrome.storage.local` data).

Data already sent to your seeding API or Telegram must be deleted there if you need it removed from those systems.

### 9. Children’s privacy

This product is for business operators, not directed at children.

### 10. Changes

We may update this policy when the extension’s data practices change. The “Last updated” date at the top will change. Continued use after an update means you accept the revised policy.

### 11. Contact

Privacy questions: contact the administrator of the **seeding API** that issued your API Key (the organization whose host you enter in Settings, for example the operator of `seeding-api.gmasocial.net` if that is your endpoint).

If this listing is published on the Chrome Web Store, you may also use the store’s support / contact details for the item.

---

## Tiếng Việt

### 1. Extension này dùng cho ai

Công cụ vận hành: đọc **YouTube Studio Analytics** trên trang bạn mở và đồng bộ view realtime lên **API seeding do bạn cấu hình** (API Endpoint + API Key trong Cài đặt).

### 2. Dữ liệu thu thập

Chạy trên **YouTube Studio** (`studio.youtube.com`). Để phát hiện mất phiên, có thể kiểm tra trang **đăng nhập Google** (`accounts.google.com`).

| Dữ liệu | Mục đích | Lưu ở đâu |
|--------|----------|-----------|
| Channel ID, tên kênh | Nhận diện kênh đang theo dõi | `chrome.storage.local` trên máy bạn |
| Video ID, view 60 phút / 48 giờ | Đồng bộ realtime lên API seeding | Storage local + API bạn cấu hình |
| Order ID (từ API seeding) | Ghép view với đơn đang chạy | Storage local |
| API Endpoint, API Key (bạn nhập) | Gọi server seeding | Storage local (header `X-Api-Key` chỉ tới host đó) |
| Cookie phiên YouTube/Google còn hay đã bị xóa | Phát hiện hết phiên Studio | **Không lưu giá trị cookie** |
| Chữ “Đã đăng xuất” / “signed out” trên trang | Cảnh báo logout | **Không lưu.** Chỉ đọc trên tab đang mở |

**Không** thu: họ tên, email, SĐT, địa chỉ, thanh toán, lịch sử duyệt ngoài Studio/sign-in, hay **giá trị** cookie Google.

### 3. Dữ liệu gửi ra ngoài

1. **API seeding** (host bạn nhập, khớp host trong manifest): channel ID, order ID, video ID, view realtime, heartbeat, tin cảnh báo vận hành.
2. **Cảnh báo vận hành:** mất phiên / lỗi UI Studio / lỗi API có thể gửi qua API seeding (`/realtime-notify`) và, nếu không gửi được, fallback **Telegram Bot API** (`api.telegram.org`) tới nhóm cảnh báo vận hành. Nội dung có thể gồm tên kênh, channel ID, video ID, đoạn lỗi, lý do logout. Không dùng cho quảng cáo.
3. **Không gửi về developer extension** trừ khi bạn tự trỏ API Endpoint tới server của họ.

### 4. Quyền Chrome

| Quyền | Lý do |
|-------|--------|
| `storage` | Lưu trạng thái kênh, đơn, Cài đặt |
| `alarms` | Đồng bộ định kỳ khi tab Studio chạy nền |
| `sidePanel` | Bảng điều khiển |
| `tabs` | Biết tab Studio nào đang mở/đóng |
| `cookies` | Kiểm tra phiên YouTube/Google còn sống (tên cookie như SID, SAPISID, LOGIN_INFO). Không lưu/upload giá trị |
| `scripting` | Script **chỉ đọc** trên tab Studio hoặc Google sign-in để tìm chữ “Đã đăng xuất”. Không sửa trang, không đọc mật khẩu |
| `studio.youtube.com` / `*.youtube.com` | Đọc analytics trên trang Studio bạn mở |
| `accounts.google.com` / `*.google.com` | Phát hiện UI đăng nhập / đã đăng xuất khi hết phiên Studio |
| Host API seeding (manifest) | Lấy đơn, gửi view, gửi cảnh báo |
| `api.telegram.org` | Fallback cảnh báo nếu API notify không dùng được |

### 5. Thời gian lưu

Dữ liệu local giữ đến khi bạn xóa hoặc gỡ extension. Extension không có database user riêng. Thời gian lưu trên API seeding / Telegram do các dịch vụ đó quyết định.

### 6. Chia sẻ và bán

Không bán dữ liệu. Dữ liệu rời máy chỉ tới API bạn cấu hình và Telegram (fallback cảnh báo) như trên.

### 7. Bảo mật

API Key lưu local, chỉ gửi tới host API bạn cấu hình. Không chia sẻ key cho bên không tin cậy.

### 8. Xóa dữ liệu

Side panel → **Xóa Dữ Liệu**, hoặc gỡ extension (Chrome xóa `chrome.storage.local` của extension). Dữ liệu đã nằm trên API seeding / Telegram phải xóa tại đó.

### 9. Trẻ em

Sản phẩm dành cho vận hành doanh nghiệp, không hướng tới trẻ em.

### 10. Thay đổi chính sách

Cập nhật khi cách xử lý dữ liệu đổi. Ngày “Last updated” ở đầu trang sẽ đổi.

### 11. Liên hệ

Hỏi về quyền riêng tư: liên hệ quản trị **API seeding** đã cấp API Key (tổ chức của host bạn nhập trong Cài đặt, ví dụ đơn vị vận hành `seeding-api.gmasocial.net` nếu đó là endpoint của bạn).

Nếu extension đăng trên Chrome Web Store, dùng kênh hỗ trợ / liên hệ trên listing.
