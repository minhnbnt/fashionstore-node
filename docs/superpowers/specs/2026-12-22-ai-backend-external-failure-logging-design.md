# Thiết kế: thêm log khi dịch vụ ngoài lỗi (ai-backend)

Ngày: 2026-12-22

## Intent & why

`fashionstore-node/apps/ai-backend` gọi 4 dịch vụ ngoài (store API, LLM qua
`AI_BASE_URL`, server vton-ai Gradio, S3) và tải ảnh ngoài về — nhưng khi các
dịch vụ này lỗi, toàn bộ catch block chỉ ném message tiếng Việt chung cho client
hoặc nuốt im lặng: **không một dòng log nào** in ra để chẩn đoán. `embed-worker`
(app còn lại trong monorepo) thì đã log đủ bằng `console.*` thuần. Mục tiêu: mỗi
lỗi dịch vụ ngoài đều để lại một dòng log có nguyên nhân gốc, không đổi behavior
gì với client.

## Goals

- Mỗi failure site của dịch vụ ngoài log được: scope dịch vụ, hành động, URL
  (path store API / link ảnh), status HTTP khi có, và nguyên nhân gốc (`error`
  + `cause`).
- Message trả client, test, contract route/tool: **không đổi**.
- Không thêm dependency; cùng phong cách `console.*` với embed-worker.

## Non-goals

- Không pino/winston, không log level theo env, không request-id/rotation.
- Không log thành công của từng request (giữ startup log hiện tại).
- Không log header Authorization/api key, body ảnh, hay message người dùng.
- Không thêm log cho embed-worker (đã có sẵn).
- Lỗi input client của route try-on (multer, validate) không phải lỗi dịch vụ
  ngoài — không đụng.

## Approaches đã cân nhắc

1. **`logger.ts` nhỏ bọc console + log tại từng failure site (CHỌN)** — đồng bộ
   với embed-worker (console thuần, log text tiếng Anh, comment tiếng Việt), phổ
   biến 0 dep, chạm đúng 7 chỗ đang nuốt lỗi.
2. pino (JSON structured) — tốt cho prod query lớn nhưng thêm dependency mới,
   lệch style repo, cấu hình transport không cần thiết cho quy mô hiện tại.
3. Chỉ thêm logging middleware ở express — không giải được vì vấn đề chính là
   lỗi bị nuốt trong catch block sâu (tryOn, fetchImageBlob, readImage) không
   bao giờ nổi tới middleware.

## Decided

- **`src/lib/logger.ts` (mới)**: export `logError(scope, message, error?)` — in
  `console.error` với prefix `ai-backend [scope] message: <error + cause>`
  (chuỗi hoá `Error.message` kèm `error.cause`, an toàn với non-Error).
- Log tại 7 chỗ (message client giữ nguyên, chỉ thêm log):
  1. `lib/api/apiFetch.ts` — bọc `fetch` bằng try/catch: lỗi mạng → log + rethrow;
     response non-ok → log path, method, status.
  2. `lib/ai/chatRoute.ts` — thêm `onError` cho `streamText` → log lỗi LLM/stream.
  3. `lib/ai/tools/tryOn.ts` `createTryOnImage` — catch Gradio → log url vton +
     cause; catch S3 → log cause (key/bucket không log credential).
  4. `lib/net/fetchImageBlob.ts` — log lỗi mạng/timeout, status non-ok, vượt
     15MB (kèm url).
  5. `lib/ai/tools/readImage.ts` — catch fetch → log url + cause.
  6. `server.ts` global error handler — log `err` trước khi trả 500
     (không log `UnauthorizedError` đã trả 401 riêng).
- Scope names: `store-api`, `llm`, `vton`, `s3`, `image-fetch`, `http`.

## Left to builder

- TDD: test mới dùng `vi.spyOn(console, "error")` khẳng định log được in ở các
  site trên (apiFetch non-ok + lỗi mạng, fetchImageBlob, tryOn Gradio/S3,
  chatRoute onError, handler 500); test cũ phải pass không sửa.
- Verify chữ ký `onError` của `streamText` với bản `ai` 7.0.156 đang cài qua
  Context7 trước khi code.
- Chạy `pnpm --filter ai-backend test` + `vp check` (lint/format) trong app.
