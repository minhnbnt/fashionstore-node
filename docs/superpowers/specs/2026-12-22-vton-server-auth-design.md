# Thiết kế: khóa API cho server model thử đồ (vton :10200)

Ngày: 2026-12-22

## Intent & why

Server model try-on (`~/script.py`, Gradio API `/process_images` ở port 10200) đang
bind `0.0.0.0` và không có auth: mọi máy trong LAN/Tailscale (và mọi process trên
cùng máy) đều gọi được endpoint GPU. Server này sẽ được đem chạy trên máy khác,
ai-backend gọi qua mạng — nên API key là lớp bảo vệ chính. Bind luôn `0.0.0.0`
cả khi có lẫn không có key (ruling owner 2026-12-22: chấp nhận lộ port kể cả khi
chưa đặt key, "kệ").

## Goals

- Thiếu hoặc sai key → 401 trước khi chạm GPU; ai-backend truyền key tự động
- Key nằm trong env cả 2 phía, không hardcode
- Protocol Gradio không đổi: `/process_images`, `image_paths` (person, garment) + `prompt`
- Bind luôn `0.0.0.0` (ruling owner: kệ rủi ro lộ port khi chưa đặt key)

## Non-goals

- Không fix SSRF `garmentUrl` (ruling đã chốt trong đợt review try-on)
- Auth người dùng cuối vẫn là JWT middleware `/api` của ai-backend — lớp này
  chỉ là server-to-server giữa ai-backend và model server
- Không rotate/multi-key, không UI quản lý key

## Approaches đã cân nhắc

1. **API key qua `auth_dependency`, luôn bind `0.0.0.0` (CHỌN)** — key là lớp bảo
   vệ chính khi server chạy trên máy khác; bind `0.0.0.0` để ai-backend gọi qua
   mạng được, owner chấp nhận lộ port kể cả khi chưa đặt key. ~20 dòng, hook
   Gradio có sẵn. Đã xác minh: `auth_dependency` của
   `mount_gradio_app` trả `None` → 401 toàn mounted app; `@gradio/client` bản cài
   (v2.8) gửi `Authorization: Bearer <token>` ở config/view_api/upload/predict —
   client chỉ cần option `token`.
2. Chỉ bind 127.0.0.1 — loại sau khi owner xác nhận server deploy trên máy khác:
   ai-backend sẽ không gọi được.
3. Bind theo key (có key → 0.0.0.0, không key → 127.0.0.1) — đã làm một thời gian,
   owner rồi chốt "không đặt key vẫn để 0.0.0.0, kệ" → rút về phương án 1.
4. Reverse proxy (caddy) check header — thêm thành phần hạ tầng cho 1 endpoint,
   không đáng.

## Decided

- **script.py**: đọc `VTON_API_KEY` từ env — *có* key: `auth_dependency` so sánh
  `Authorization: Bearer <key>` → trả `"ai-backend"` hoặc `None` (401); *không
  đặt key*: API chạy **không xác thực** (chế độ dev, trả user id cho mọi request).
  Cả hai trường hợp **luôn bind `0.0.0.0`** — ruling owner 2026-12-22 ("không đặt
  API key vẫn để 0.0.0.0, kệ") — log lúc khởi động nói rõ auth đang bật/tắt.
- **ai-backend `tryOn.ts`**: đọc `process.env.VTON_API_KEY` — *có* key thì truyền
  vào `Client.connect(url, { token })` (client gửi `Authorization: Bearer` ở mọi
  request); *thiếu/rỗng* thì kết nối **không token** (fallback cho dev chưa bật
  auth phía model server) — *đổi theo chỉ đích thân của owner ngày 2026-12-22,
  bỏ phương án throw lazy ban đầu*.
- **`.env.example` (ai-backend)**: thêm `VTON_API_KEY=` kèm comment sinh key
  (`hf_$(openssl rand -hex 24)` — prefix `hf_` khớp ràng buộc type của
  `@gradio/client`, runtime thì gửi nguyên văn bất kỳ giá trị nào).
- Contract route/tool, MODE_PROMPTS, message lỗi, test cũ: không đổi.

## Left to builder

- TDD: `tryOn.test.ts` thêm case `Client.connect` nhận đúng `{ token }` từ env;
  case thiếu env → lỗi tiếng Việt. Test route/tool không đổi (đi qua mock
  `createTryOnImage`, không chạm token).
- `script.py` là Python ngoài repo: verify thủ công — gọi không key → 401, gọi
  với key → 200 (client thật).
- Khi triển khai: sinh key thật (`openssl rand -hex 32`), đặt vào env cả 2 phía.
