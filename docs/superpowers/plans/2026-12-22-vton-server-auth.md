# VTON Server Auth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Khoá server model try-on (:10200) bằng API key (`Authorization: Bearer`) — với ai-backend truyền key tự động; server luôn bind `0.0.0.0` (ruling owner).

**Architecture:** `script.py` dùng `auth_dependency` của `gr.mount_gradio_app` (trả `None` → 401 cả mounted app) khi CÓ key, không key thì API không xác thực; luôn bind `0.0.0.0` (ruling owner 2026-12-22: chấp nhận lộ port khi chưa đặt key). ai-backend đọc `VTON_API_KEY` — có key thì truyền vào `Client.connect(url, { token })`, thiếu thì connect không token (ruling owner) — đã xác minh source `@gradio/client` v2.8: header `Authorization: Bearer <token>` gửi ở config/view_api/upload/predict.

**Tech Stack:** Gradio (`mount_gradio_app` + `auth_dependency`), Python 3 + uvicorn, `@gradio/client` 2.8, vitest (`vite-plus/test`).

**Spec:** `docs/superpowers/specs/2026-12-22-vton-server-auth-design.md`

## Global Constraints

- Không đổi protocol Gradio (`/process_images`, `image_paths` + `prompt`), tool schema, `MODE_PROMPTS`, message lỗi cũ.
- pnpm only; lint phải 0 warning; conventional commit tiếng Việt.
- Key env đặt không có khoảng trắng đầu/cuối (backend trim, server so sánh exact).
- `~/script.py` nằm ngoài git — không commit, backup trước khi sửa.
- TDD RED→GREEN cho phần TypeScript; phần Python verify bằng spike + py_compile.

## Review Focus

1. Header phải phủ handshake của client (resolve_config/view_api/upload/predict), nếu không connect gãy — **đã xác minh source `@gradio/client` v2.8 cài tại repo**; owner bỏ spike e2e → verify tay lần đầu deploy (curl không key → 401).
2. GET `/` (UI Gradio) không key khi server có key → 401 — từ `auth_dependency` (docs Gradio); verify tay khi deploy.
3. Key phải truyền nguyên văn, không mutate — **Task 1** test assert exact string.
4. `VTON_API_KEY` rỗng/khoảng trắng ở backend phải coi là thiếu → không gửi token — **Task 1** test.
5. Luôn bind `0.0.0.0` kể cả khi không key (ruling owner 2026-12-22: "kệ") — logic ở `script.py`, log trạng thái auth lúc start; verify tay khi deploy.

---

### Task 1: Backend — `VTON_API_KEY` vào `Client.connect` (TDD)

**Files:**
- Modify: `apps/ai-backend/src/lib/ai/tools/tryOn.ts` (thêm `resolveVtonApiKey()` cạnh `resolveVtonApiUrl()`; đổi dòng `Client.connect(resolveVtonApiUrl())` trong `createTryOnImage`)
- Test: `apps/ai-backend/src/lib/ai/tools/tryOn.test.ts`
- Modify: `apps/ai-backend/.env.example`

**Interfaces:**
- Consumes: `createTryOnImage` hiện tại (Task này sửa nội bộ, signature không đổi).
- Produces: `Client.connect(resolveVtonApiUrl(), resolveVtonAuthOptions())`; `resolveVtonAuthOptions(): { token?: string }` (module-private) — có `VTON_API_KEY` (sau trim) → `{ token: <key> }`, thiếu/rỗng → `{}` tức kết nối không token (ruling của owner, bỏ throw).

- [ ] **Step 1: RED — thêm test + stub env chung**

Trong `tryOn.test.ts`: `beforeEach` của `describe("createTryOnTool")` thêm `vi.stubEnv("VTON_API_KEY", "test-key-123")` (để các test cũ không vỡ). Thêm 2 test:

```ts
it("truyền VTON_API_KEY vào Client.connect qua option token", async function () {
  // stubFetch + vtonApp như test happy-path hiện có
  // ...execute tool với validInput()...
  expect(mockConnect).toHaveBeenCalledWith(DEFAULT_VTON_API_URL, { token: "test-key-123" });
});

it("thiếu VTON_API_KEY thì vẫn kết nối nhưng không gửi token", async function () {
  // gỡ env: vi.unstubAllEnvs() rồi delete process.env.VTON_API_KEY (nếu có)
  // vtonApp(...) như happy-path; execute trọn vẹn;
  // expect(mockConnect).toHaveBeenCalledWith(DEFAULT_VTON_API_URL, {});
});
```

Kiểm tra: nếu test cũ nào assert `mockConnect` với đúng 1 tham số → cập nhật kèm option token.

- [ ] **Step 2: Run để thấy FAIL**

Run: `pnpm --filter ai-backend test src/lib/ai/tools/tryOn.test.ts`
Expected: FAIL — `mockConnect` nhận 1 tham số / thiếu-key test không throw đúng message.

- [ ] **Step 3: Implement trong `tryOn.ts`**

```ts
function resolveVtonAuthOptions(): { token?: `hf_${string}` } {
  const key = process.env.VTON_API_KEY?.trim();
  const options: { token?: `hf_${string}` } = {};
  if (key) {
    // @gradio/client ràng buộc token dạng `hf_...` chỉ ở cấp type; runtime gửi
    // nguyên văn giá trị còn server model so sánh exact — key tự đặt nên cast.
    options.token = key as `hf_${string}`;
  }
  return options;
}
```

Và trong `createTryOnImage`: `const app = await Client.connect(resolveVtonApiUrl(), resolveVtonAuthOptions());`

- [ ] **Step 4: Run để thấy PASS** — same command, toàn bộ file PASS.

- [ ] **Step 5: `.env.example` — thêm sau block VTON_API_URL:**

```
# API key server model thử đồ — phải trùng VTON_API_KEY phía ~/script.py
# Sinh key: openssl rand -hex 32
VTON_API_KEY=
```

- [ ] **Step 6: Full check**

Run: `cd apps/ai-backend && pnpm format && pnpm lint && pnpm test && pnpm build`
Expected: lint 0 warning; test 97/97 (95 cũ + 2 mới); build xanh.

- [ ] **Step 7: Commit**

```bash
git add apps/ai-backend/src/lib/ai/tools/tryOn.ts apps/ai-backend/src/lib/ai/tools/tryOn.test.ts apps/ai-backend/.env.example
git commit -m "feat(tryon): truyền VTON_API_KEY tới server model qua Bearer token"
```

### Task 2: `script.py` — auth theo key + luôn bind 0.0.0.0

**Files:**
- Modify: `/home/minhnbnt/script.py` (block cuối, từ `from fastapi import FastAPI` tới hết `uvicorn.run`)

**Interfaces:**
- Consumes: `space` (gr.Interface sẵn có, `api_name="process_images"`).
- Produces: có key → mọi request thiếu/sai `Authorization: Bearer $VTON_API_KEY` → 401; không key → API không xác thực; luôn bind `0.0.0.0` (ruling owner).

- [ ] **Step 1: Backup** — `cp /home/minhnbnt/script.py /tmp/opencode/script.py.bak`

- [ ] **Step 2: Sửa block cuối thành:**

```python
import os
from fastapi import FastAPI, Request
import uvicorn

# Có key -> bắt Authorization: Bearer <key>; không key -> API không xác thực (dev).
# Luôn bind 0.0.0.0 (ruling owner 2026-12-22: server deploy máy khác, kệ lộ port).
VTON_API_KEY = os.environ.get("VTON_API_KEY", "").strip()

def _check_api_key(request: Request):
    if not VTON_API_KEY:
        return "anonymous"
    if request.headers.get("authorization") == f"Bearer {VTON_API_KEY}":
        return "ai-backend"
    return None

app = FastAPI()
app = gr.mount_gradio_app(app, space, path="/", auth_dependency=_check_api_key)

if VTON_API_KEY:
    print("vton server: auth BẬT — bind 0.0.0.0:10200, request phải mang Bearer key")
else:
    print("vton server: auth TẮT — bind 0.0.0.0:10200, API KHÔNG xác thực; đặt VTON_API_KEY để bật auth")

uvicorn.run(
    app,
    host="0.0.0.0",
    port=10200,
    reload=False
)
```

- [ ] **Step 3: Syntax check** — `python3 -m py_compile /home/minhnbnt/script.py` → exit 0 (py_compile chỉ compile, không chạy tải model).

### Task 3: Spike E2E pattern — **BỎ theo chỉ định owner (2026-12-22)**

Owner xác nhận server model sẽ deploy trên máy khác và không cần verify e2e;
trên máy dev không có env gradio. Thay thế: đã xác minh source `@gradio/client`
bản cài (header Bearer phủ config/view_api/upload/predict) + docs `auth_dependency`
của Gradio + `py_compile`; verify tay khi deploy (curl không key → 401, có key → 200).
Nội dung spike gốc giữ lại dưới đây làm tài liệu tham khảo.

**Files:**
- Create: `/tmp/opencode/spike-vton-auth/server.py` (app gradio echo nhỏ, cùng pattern auth, port 10201)
- Create: `apps/ai-backend/spike-client.mjs` (tạm, xoá sau — đặt trong đây để resolve `@gradio/client`)
- Xoá cả hai sau khi xong.

**Interfaces:**
- Consumes: python env có `gradio` + `fastapi` (cùng env chạy `script.py`); `@gradio/client` của ai-backend.
- Produces: bằng chứng pattern 401/200 đúng trước khi tin vào Task 2.

- [ ] **Step 1: Tìm python env** — `python3 -c "import gradio, fastapi; print(gradio.__version__)"` (nếu fail, tìm env đã chạy script.py).

- [ ] **Step 2: Viết `server.py`** — như Task 2 nhưng: `gr.Interface(fn=lambda t: t, inputs="text", outputs="text", api_name="echo")`, env `SPIKE_KEY`, port 10201, host 127.0.0.1, fail-fast khi thiếu key.

- [ ] **Step 3: Chạy kiểm chứng** (server chạy nền với `SPIKE_KEY=spike-key-1`):

- Node client từ `apps/ai-backend`: connect **không** token khi server CÓ key → phải FAIL (401); connect `{ token: "spike-key-1" }` + predict `"ping"` → `data[0] === "ping"`.
- `fetch("http://127.0.0.1:10201/")` không header (server CÓ key) → status 401; với `Authorization: Bearer spike-key-1` → 200.
- Chạy `server.py` **không set** SPIKE_KEY → server vẫn lên, GET `/` không header → 200, predict không token → OK (chế độ không xác thực).
Expected: cả 4 đúng. Sai bất kỳ → DỪNG, báo lại trước khi làm gì thêm.

- [ ] **Step 4: Dọn dẹp** — kill server, xoá `server.py` + `spike-client.mjs`.

### Task 4: Sinh key, wire env, regression, handoff

**Files:**
- Modify: `apps/ai-backend/.env` (gitignored — thêm key thật)
- Commit docs: `docs/superpowers/specs/2026-12-22-vton-server-auth-design.md` + `docs/superpowers/plans/2026-12-22-vton-server-auth.md`

- [ ] **Step 1: Sinh key + wire** — `openssl rand -hex 32`, append vào `apps/ai-backend/.env` kèm comment; in lệnh chạy `script.py` cho owner: `VTON_API_KEY=<key> python ~/script.py`. KHÔNG tự khởi động model server (GPU, load nặng) — owner tự chạy lại khi muốn.

- [ ] **Step 2: Regression** — `pnpm --filter ai-backend test && pnpm --filter ai-backend lint && pnpm --filter ai-backend build` → 97/97, 0 warning, build xanh. Frontend không đụng nên không chạy lại.

- [ ] **Step 3: Commit docs + ledger** — `git add docs/ && git commit -m "docs(tryon): thiết kế + plan khóa API server model"`; cập nhật `/tmp/opencode/tryon-rest-ledger.md` (rulings, spike kết quả, key đã wire vào .env).
