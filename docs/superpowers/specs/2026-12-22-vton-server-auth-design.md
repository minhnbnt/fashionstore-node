# Thiết kế: khóa API cho server model thử đồ (vton :10200)

Ngày: 2026-12-22

## Intent & why

Server model try-on (`~/script.py`, Gradio API `/process_images` ở port 10200) đang
bind `0.0.0.0` và không có auth: mọi máy trong LAN/Tailscale (và mọi process trên
cùng máy) đều gọi được endpoint GPU. Server này sẽ được đem chạy trên máy khác,
ai-backend gọi qua mạng — nên API key là lớp bảo vệ chính, còn bind thì đi theo
key: có key → `0.0.0.0` (được bảo vệ bởi Bearer), không key → `127.0.0.1` (dev
local, không bao giờ có GPU endpoint không mật khẩu mở ra mạng).

## Goals

- Thiếu hoặc sai key → 401 trước khi chạm GPU; ai-backend truyền key tự động
- Key nằm trong env cả 2 phía, không hardcode
- Protocol Gradio không đổi: `/process_images`, `image_paths` (person, garment) + `prompt`
- Bind theo key: có key → `0.0.0.0` (bảo vệ bằng Bearer); không key → `127.0.0.1` (dev local)

## Non-goals

- Không fix SSRF `garmentUrl` (ruling đã chốt trong đợt review try-on)
- Auth người dùng cuối vẫn là JWT middleware `/api` của ai-backend — lớp này
  chỉ là server-to-server giữa ai-backend và model server
- Không rotate/multi-key, không UI quản lý key

## Approaches đã cân nhắc

1. **API key qua `auth_dependency` + bind theo key (CHỌN)** — key là lớp bảo vệ
   chính khi server chạy trên máy khác; bind `0.0.0.0` khi có key (bảo vệ bằng
   Bearer), `127.0.0.1` khi dev không key (không bao giờ mở GPU không mật khẩu ra
   mạng). ~20 dòng, hook Gradio có sẵn. Đã xác minh: `auth_dependency` của
   `mount_gradio_app` trả `None` → 401 toàn mounted app; `@gradio/client` bản cài
   (v2.8) gửi `Authorization: Bearer <token>` ở config/view_api/upload/predict —
   client chỉ cần option `token`.
2. Chỉ bind 127.0.0.1 — loại sau khi owner xác nhận server deploy trên máy khác:
   ai-backend sẽ không gọi được.
3. Chỉ API key, luôn bind 0.0.0.0 — chấp nhận được nhưng quên key là mở GPU
   endpoint cho cả mạng; bind theo key an toàn hơn.
4. Reverse proxy (caddy) check header — thêm thành phần hạ tầng cho 1 endpoint,
   không đáng.

## Decided

- **script.py**: đọc `VTON_API_KEY` từ env — *có* key: `auth_dependency` so sánh
  `Authorization: Bearer <key>` → trả `"ai-backend"` hoặc `None` (401), bind
  `0.0.0.0` để gọi từ máy khác; *không đặt key*: API chạy **không xác thực**
  (chế độ dev, trả user id cho mọi request), bind `127.0.0.1` — log lúc khởi
  động nói rõ auth đang bật/tắt. *Bind theo key là ruling của owner sau khi xác
  nhận server sẽ deploy trên máy khác (2026-12-22).*
- **ai-backend `tryOn.ts`**: đọc `process.env.VTON_API_KEY` — *có* key thì truyền
  vào `Client.connect(url, { token })` (client gửi `Authorization: Bearer` ở mọi
  request); *thiếu/rỗng* thì kết nối **không token** (fallback cho dev chưa bật
  auth phía model server) — *đổi theo chỉ đích thân của owner ngày 2026-12-22,
  bỏ phương án throw lazy ban đầu*.
- **`.env.example` (ai-backend)**: thêm `VTON_API_KEY=` kèm comment sinh key
  (`openssl rand -hex 32`).
- Contract route/tool, MODE_PROMPTS, message lỗi, test cũ: không đổi.

## Left to builder

- TDD: `tryOn.test.ts` thêm case `Client.connect` nhận đúng `{ token }` từ env;
  case thiếu env → lỗi tiếng Việt. Test route/tool không đổi (đi qua mock
  `createTryOnImage`, không chạm token).
- `script.py` là Python ngoài repo: verify thủ công — gọi không key → 401, gọi
  với key → 200 (client thật).
- Khi triển khai: sinh key thật (`openssl rand -hex 32`), đặt vào env cả 2 phía.
