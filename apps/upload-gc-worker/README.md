# Upload GC worker

Consumer của pgmq queue `upload_gc` phía backend Java, có hai producer:

- Trigger `trg_upload_gc` (migration `V37__upload_centralization.sql`): mỗi INSERT
  vào `upload.upload` bắn một message `{upload_id, s3_key}` với delay 24h.
- Trigger `trg_upload_gc_delete` (migration `V69__upload_gc.sql`): mỗi
  DELETE row `upload.upload` bắn ngay một message cùng hình dạng, để object S3
  vẫn được dọn kể cả khi message 24h lúc INSERT đã bị ack/archive từ trước.

Mỗi message đã tới hạn:

1. Hỏi `upload.upload_is_referenced($1)` (hàm ở migration `V69` phía backend,
   check mọi FK `*_upload_id`) — còn được tham chiếu thì chỉ ack, giữ nguyên
   file.
2. Không được tham chiếu → xoá row `upload` trước (FK không CASCADE chặn race
   attach, lỗi `23503` được coi như còn tham chiếu), xoá object S3 theo
   `s3_key` trong message, cuối cùng `pgmq.delete` ack. Lỗi giữa chừng thì
   không ack để message hiện lại sau visibility timeout và thử tiếp; chạm
   `MAX_ATTEMPTS` thì archive message.
3. Vòng thứ hai (message do chính worker xoá row sinh ra): row đã mất nên bước
   xoá row là no-op, `DeleteObject` gặp object missing được coi là xong —
   message được ack, không retry vô ích.

Ảnh `tryon/` do ai-backend PUT thẳng (không có row `upload`) nằm ngoài phạm
vi của worker này.

```bash
pnpm install
pnpm --filter upload-gc-worker-node dev     # chạy trực tiếp từ source
pnpm --filter upload-gc-worker-node test
pnpm --filter upload-gc-worker-node build   # -> dist/main.mjs
podman build -f apps/upload-gc-worker/Dockerfile -t fashionstore-upload-gc-worker .
```

Cấu hình qua env, xem `.env.example` (cùng bộ `DATABASE_URL`/`S3_*` với
embed-worker).
