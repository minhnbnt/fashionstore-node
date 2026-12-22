# ai-backend external-failure logging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mỗi khi một dịch vụ ngoài của `apps/ai-backend` (store API, LLM, vton-ai, S3, ảnh ngoài) lỗi, in một dòng `console.error` có nguyên nhân gốc — không đổi gì behavior với client.

**Architecture:** Thêm `src/lib/logger.ts` (một hàm `logError` bọc `console.error`, chuỗi hoá `Error` + chuỗi `cause` có giới hạn độ sâu), rồi gọi nó tại đúng các catch block đang nuốt lỗi trong `apiFetch`, `fetchImageBlob`, `readImage`, `tryOn`, `chatRoute` và global error handler (tách middleware ra `src/lib/http/errorHandler.ts` để test được).

**Tech Stack:** TypeScript + Express + `ai` 7.0.156, test chạy `vite-plus/test`, package manager pnpm.

**Spec:** `docs/superpowers/specs/2026-12-22-ai-backend-external-failure-logging-design.md`

## Global Constraints

- Không thêm dependency nào.
- Message ném ra cho client và toàn bộ test cũ: **không đổi** (chỉ thêm log).
- Log text tiếng Anh, comment tiếng Việt — cùng style embed-worker.
- Không log header Authorization, API key, credential, body ảnh.
- Prefix log: `ai-backend [<scope>]`; scope chỉ được dùng các giá trị: `store-api`, `llm`, `vton`, `s3`, `image-fetch`, `http`.
- Mọi test import helper từ `"vite-plus/test"` (không phải `"vitest"`).
- Command chạy từ repo root `fashionstore-node/`: `pnpm --filter ai-backend test` (suite nhỏ, chạy full mỗi lần verify), `pnpm --filter ai-backend check` (lint+format+typecheck) ở task cuối.
- Commit theo convention repo (`feat(scope): mô tả tiếng Việt`), chạy trong `fashionstore-node/`.

## Review Focus

1. `Error` có chuỗi `cause` (fetch/SDK hay wrap nguyên nhân) → log phải in cả chuỗi cause, không chỉ `message` → pin ở Task 1 step 1 (test cause lồng).
2. Giá trị ném không phải `Error` (string, số, object lạ) → `logError` phải chuỗi hoá được, không crash → pin ở Task 1 step 1.
3. Cause tròn (A.cause = B, B.cause = A) → phải dừng ở giới hạn độ sâu, không stack overflow → pin ở Task 1 step 1.
4. Đường thành công phải im lặng (không log 2xx) → pin ở Task 2 step 1 (test 200 không log).
5. Lỗi JWT `UnauthorizedError` ở handler 500 không được log như lỗi hệ thống → pin ở Task 7 step 1.

---

### Task 1: `logError` logger + docs

**Files:**
- Create: `apps/ai-backend/src/lib/logger.ts`
- Test: `apps/ai-backend/src/lib/logger.test.ts`
- Commit kèm: `docs/superpowers/specs/2026-12-22-ai-backend-external-failure-logging-design.md` (đã có), `docs/superpowers/plans/2026-12-22-ai-backend-external-failure-logging.md` (file plan này)

**Interfaces:**
- Produces (mọi task sau consume): `logError(scope: string, message: string, error?: unknown): void` export từ `apps/ai-backend/src/lib/logger.ts`. In `console.error("ai-backend [<scope>] <message>[: <error>]")`; `error` là `Error` → `message` + đệ quy `cause` (tối đa 5 cấp, quá hạn in `…`, ngăn cách `; caused by `); không phải `Error` → `String(error)`; không truyền `error` → không có phần `: …`.

- [ ] **Step 1: Write the failing test** — `src/lib/logger.test.ts`, spy console.error (`vi.spyOn(console, "error").mockImplementation(function () {});`, `afterEach` gọi `vi.restoreAllMocks()`), 5 test:

```ts
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { logError } from "./logger";

afterEach(function () {
  vi.restoreAllMocks();
});

function spyConsole() {
  return vi.spyOn(console, "error").mockImplementation(function () {});
}

describe("logError", function () {
  it("in dòng ai-backend [scope] message khi không có error", function () {
    const spy = spyConsole();
    logError("store-api", "boom");
    expect(spy).toHaveBeenCalledWith("ai-backend [store-api] boom");
  });

  it("in message kèm error.message khi error là Error", function () {
    const spy = spyConsole();
    logError("vton", "predict failed", new Error("connect refused"));
    expect(spy).toHaveBeenCalledWith(
      "ai-backend [vton] predict failed: connect refused",
    );
  });

  it("in cả chuỗi cause lồng nhau của Error", function () {
    const spy = spyConsole();
    logError("s3", "upload failed", new Error("outer", { cause: new Error("inner") }));
    expect(spy).toHaveBeenCalledWith(
      "ai-backend [s3] upload failed: outer; caused by inner",
    );
  });

  it("chuỗi hoá được giá trị ném không phải Error", function () {
    const spy = spyConsole();
    logError("llm", "stream failed", "plain string");
    expect(spy).toHaveBeenCalledWith("ai-backend [llm] stream failed: plain string");
  });

  it("cause tròn thì dừng ở giới hạn độ sâu thay vì stack overflow", function () {
    const spy = spyConsole();
    const a: Error & { cause?: unknown } = new Error("a");
    const b: Error & { cause?: unknown } = new Error("b");
    a.cause = b;
    b.cause = a;
    expect(function () {
      logError("http", "cyclic", a);
    }).not.toThrow();
    expect(String(spy.mock.calls[0]?.[0])).toContain("…");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter ai-backend test`
Expected: FAIL — `logger` không tồn tại (resolve lỗi import ở logger.test.ts).

- [ ] **Step 3: Implement `logError` in `src/lib/logger.ts`**

```ts
const MAX_CAUSE_DEPTH = 5;

/** Chuỗi hoá error kèm chuỗi cause (giới hạn độ sâu để chịu được cause tròn). */
function describeError(error: unknown, depth = 0): string {
  if (depth >= MAX_CAUSE_DEPTH) {
    return "…";
  }
  if (error instanceof Error) {
    if (error.cause === undefined) {
      return error.message;
    }
    return `${error.message}; caused by ${describeError(error.cause, depth + 1)}`;
  }
  return String(error);
}

/** Log lỗi hệ thống/dịch vụ ngoài ra stderr: ai-backend [scope] message[: error]. */
export function logError(scope: string, message: string, error?: unknown): void {
  if (error === undefined) {
    console.error(`ai-backend [${scope}] ${message}`);
    return;
  }
  console.error(`ai-backend [${scope}] ${message}: ${describeError(error)}`);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter ai-backend test`
Expected: PASS toàn bộ (logger 5/5, test cũ không đổi).

- [ ] **Step 5: Commit**

```bash
git add apps/ai-backend/src/lib/logger.ts apps/ai-backend/src/lib/logger.test.ts \
  docs/superpowers/specs/2026-12-22-ai-backend-external-failure-logging-design.md \
  docs/superpowers/plans/2026-12-22-ai-backend-external-failure-logging.md
git commit -m "feat(logger): thêm logError bọc console.error cho log lỗi dịch vụ ngoài"
```

---

### Task 2: log lỗi store API trong `apiFetch`

**Files:**
- Modify: `apps/ai-backend/src/lib/api/apiFetch.ts`
- Test: `apps/ai-backend/src/lib/api/apiFetch.test.ts`

**Interfaces:**
- Consumes: `logError` (Task 1).
- Produces: không (endpoint nội bộ). Lỗi mạng vẫn rethrow nguyên văn error gốc; `ApiError` giữ nguyên message/status như cũ.

- [ ] **Step 1: Write the failing test** — thêm 3 test vào `describe("customFetch")` (thêm `vi.restoreAllMocks()` vào `afterEach` sẵn có). Dùng `stubFetch` sẵn có cho 2 case đầu; case lỗi mạng stub riêng:

```ts
it("status lỗi thì log path + method + status rồi vẫn ném ApiError như cũ", async function () {
  process.env.STORE_API_URL = BASE_URL;
  stubFetch({ title: "Not found" }, 404);
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await customFetch<Envelope>("/api/products/x").then(
    () => null,
    (e: unknown) => e,
  );

  expect(spy).toHaveBeenCalledTimes(1);
  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[store-api]");
  expect(line).toContain("GET /api/products/x");
  expect(line).toContain("404");
});

it("fetch lỗi mạng thì log nguyên nhân rồi rethrow nguyên văn error", async function () {
  process.env.STORE_API_URL = BASE_URL;
  const networkError = new TypeError("fetch failed");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(networkError));
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  const caught = await customFetch<Envelope>("/api/products").then(
    () => null,
    (e: unknown) => e,
  );

  expect(caught).toBe(networkError);
  expect(spy).toHaveBeenCalledTimes(1);
  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[store-api]");
  expect(line).toContain("GET /api/products");
  expect(line).toContain("fetch failed");
});

it("response 2xx thì không log gì", async function () {
  process.env.STORE_API_URL = BASE_URL;
  stubFetch([{ id: "p1" }], 200);
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await customFetch<Envelope>("/api/search/products?q=ao");

  expect(spy).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter ai-backend test`
Expected: FAIL — 2 test mới nhận `spy` không được gọi (chưa có log).

- [ ] **Step 3: Implement in `apiFetch.ts`**

Import `logError` từ `../logger`. Đổi dòng `const response = await fetch(...)` thành bọc try/catch (cần `let response`), và thêm 1 dòng log ngay đầu nhánh `response.ok === false`:

- try: `response = await fetch(`${baseUrl}${url}`, { ...options, headers });`
- catch `(error)`: `logError("store-api", `${options?.method ?? "GET"} ${url} failed before response`, error);` rồi `throw error;` (rethrow nguyên văn).
- Trong nhánh non-ok, trước khi đọc body: `logError("store-api", `${options?.method ?? "GET"} ${url} failed with status ${response.status}`);`
- Log path `url` (không ghép baseUrl), method lấy `options?.method ?? "GET"`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter ai-backend test`
Expected: PASS toàn bộ.

- [ ] **Step 5: Commit**

```bash
git add apps/ai-backend/src/lib/api/apiFetch.ts apps/ai-backend/src/lib/api/apiFetch.test.ts
git commit -m "feat(store-api): log lỗi mạng và status lỗi khi gọi store API"
```

---

### Task 3: log lỗi tải ảnh trong `fetchImageBlob`

**Files:**
- Modify: `apps/ai-backend/src/lib/net/fetchImageBlob.ts`
- Test: `apps/ai-backend/src/lib/net/fetchImageBlob.test.ts`

**Interfaces:**
- Consumes: `logError` (Task 1). Scope `image-fetch`.
- Produces: không đổi — `fetchImageBlob(url, failureMessage)` và `MAX_IMAGE_BYTES` giữ nguyên signature/behavior.

- [ ] **Step 1: Write the failing test** — thêm 4 test vào `describe("fetchImageBlob")` (dùng lại `stubFetchWith` + `FAILED_MESSAGE` sẵn có):

```ts
it("fetch lỗi mạng thì log url + nguyên nhân rồi vẫn ném failureMessage", async function () {
  stubFetchWith(new Error("network down"));
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await expect(fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE)).rejects.toThrow(
    FAILED_MESSAGE,
  );

  expect(spy).toHaveBeenCalledTimes(1);
  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[image-fetch]");
  expect(line).toContain("https://assets.test/a.png");
  expect(line).toContain("network down");
});

it("status không 2xx thì log url + status", async function () {
  stubFetchWith(new Response("nope", { status: 404 }));
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await expect(fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE)).rejects.toThrow(
    FAILED_MESSAGE,
  );

  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[image-fetch]");
  expect(line).toContain("https://assets.test/a.png");
  expect(line).toContain("404");
});

it("content-length vượt giới hạn thì log url + dung lượng", async function () {
  stubFetchWith(
    new Response("tiny", {
      status: 200,
      headers: { "content-length": String(MAX_IMAGE_BYTES + 1) },
    }),
  );
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await expect(fetchImageBlob("https://assets.test/a.jpg", FAILED_MESSAGE)).rejects.toThrow(
    FAILED_MESSAGE,
  );

  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[image-fetch]");
  expect(line).toContain("content-length");
});

it("body stream vượt giới hạn thì log url + lý do vượt dung lượng", async function () {
  const oversized = new ReadableStream({
    start: function (controller) {
      controller.enqueue(new Uint8Array(MAX_IMAGE_BYTES + 1));
      controller.close();
    },
  });
  stubFetchWith(
    new Response(oversized, { status: 200, headers: { "content-type": "image/png" } }),
  );
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await expect(fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE)).rejects.toThrow(
    FAILED_MESSAGE,
  );

  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[image-fetch]");
  expect(line).toContain("https://assets.test/a.png");
  expect(line).toContain("exceeds");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter ai-backend test`
Expected: FAIL — các `spy` không được gọi.

- [ ] **Step 3: Implement in `fetchImageBlob.ts`**

Import `logError` từ `../logger`. Đổi signature hàm private thành `readCappedBody(response: globalThis.Response, url: string, failureMessage: string)` (cập nhật 1 call site). Thêm log ngay trước mỗi `throw`:

- catch của `fetch`: `logError("image-fetch", `failed to download ${url}`, error);`
- `response.ok === false`: `logError("image-fetch", `failed to download ${url}: status ${response.status}`);`
- header content-length vượt: `logError("image-fetch", `failed to download ${url}: content-length ${contentLength} exceeds ${MAX_IMAGE_BYTES} bytes`);`
- trong `readCappedBody` khi `total > MAX_IMAGE_BYTES`: `logError("image-fetch", `failed to download ${url}: body exceeds ${MAX_IMAGE_BYTES} bytes`);`

Message ném giữ nguyên `failureMessage`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter ai-backend test`
Expected: PASS toàn bộ.

- [ ] **Step 5: Commit**

```bash
git add apps/ai-backend/src/lib/net/fetchImageBlob.ts apps/ai-backend/src/lib/net/fetchImageBlob.test.ts
git commit -m "feat(image): log lỗi tải ảnh ngoài với nguyên nhân gốc trong fetchImageBlob"
```

---

### Task 4: log lỗi tải ảnh trong tool `readImage`

**Files:**
- Modify: `apps/ai-backend/src/lib/ai/tools/readImage.ts`
- Test: `apps/ai-backend/src/lib/ai/tools/readImage.test.ts`

**Interfaces:**
- Consumes: `logError` (Task 1). Scope `image-fetch`.
- Produces: không đổi — tool giữ nguyên schema/output, message ném giữ nguyên.

- [ ] **Step 1: Write the failing test** — thêm 2 test vào `describe` của `readImage.test.ts`, theo đúng cách stub fetch sẵn có của file đó (mượn helper stub nếu có, không tự chế kiểu mới):

```ts
it("fetch lỗi thì log url + nguyên nhân trước khi ném message tiếng Việt", async function () {
  // stub fetch ném new Error("network down") theo style sẵn có của file
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await expect(executeReadImage("https://assets.test/broken.png")).rejects.toThrow(
    "Không tải được ảnh để xem, vui lòng thử lại sau.",
  );

  expect(spy).toHaveBeenCalledTimes(1);
  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[image-fetch]");
  expect(line).toContain("https://assets.test/broken.png");
  expect(line).toContain("network down");
});

it("status không 2xx thì log url + status", async function () {
  // stub fetch trả new Response("nope", { status: 404 }) theo style sẵn có của file
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await expect(executeReadImage("https://assets.test/broken.png")).rejects.toThrow(
    "Không tải được ảnh để xem, vui lòng thử lại sau.",
  );

  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[image-fetch]");
  expect(line).toContain("404");
});
```

(`executeReadImage(url)` là helper test gọi `createReadImageTool().execute({ url }, …)` với options tool chuẩn — kiểm tra file test hiện tại, nếu đã có cách gọi execute thì dùng lại nguyên văn.)

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter ai-backend test`
Expected: FAIL — `spy` không được gọi.

- [ ] **Step 3: Implement in `readImage.ts`**

Import `logError` từ `../../logger` (đường đi từ `src/lib/ai/tools/` lên `src/lib/`). Thêm log trước 2 chỗ ném "Không tải được ảnh để xem…":

- catch của `fetch`: `logError("image-fetch", `failed to download ${url}`, error);`
- nhánh `response.ok === false`: `logError("image-fetch", `failed to download ${url}: status ${response.status}`);`

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter ai-backend test`
Expected: PASS toàn bộ.

- [ ] **Step 5: Commit**

```bash
git add apps/ai-backend/src/lib/ai/tools/readImage.ts apps/ai-backend/src/lib/ai/tools/readImage.test.ts
git commit -m "feat(image): log lỗi đọc ảnh trong tool readImage"
```

---

### Task 5: log lỗi vton + S3 trong `createTryOnImage`

**Files:**
- Modify: `apps/ai-backend/src/lib/ai/tools/tryOn.ts`
- Test: `apps/ai-backend/src/lib/ai/tools/tryOn.test.ts`

**Interfaces:**
- Consumes: `logError` (Task 1), mock sẵn có `mockConnect`/`mockPredict`/`mockUpload` của `tryOn.test.ts`.
- Produces: không đổi — `createTryOnImage` giữ nguyên signature; 2 catch vẫn ném `FAILED_MESSAGE` ("Tạo ảnh thử đồ thất bại, vui lòng thử lại sau.").

- [ ] **Step 1: Write the failing test** — thêm 2 test (mượn fixture `validInput()`, `stubFetch()`, cách gọi execute sẵn có của file; case S3 cần `mockConnect` resolve thành app có `predict` trả url ảnh out.png như test happy-path hiện có):

```ts
it("Client.connect/predict lỗi thì log scope vton kèm url server rồi ném FAILED_MESSAGE", async function () {
  stubFetch();
  mockConnect.mockRejectedValue(new Error("connect refused"));
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await expect(executeTryOn()).rejects.toThrow(
    "Tạo ảnh thử đồ thất bại, vui lòng thử lại sau.",
  );

  expect(spy).toHaveBeenCalledTimes(1);
  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[vton]");
  expect(line).toContain("http://localhost:10200");
  expect(line).toContain("connect refused");
});

it("upload S3 lỗi thì log scope s3 kèm nguyên nhân rồi ném FAILED_MESSAGE", async function () {
  stubFetch();
  mockConnect.mockResolvedValue({ predict: mockPredict });
  mockPredict.mockResolvedValue({ data: ["http://localhost:10200/file=out.png"] });
  mockUpload.mockRejectedValue(new Error("S3 bucket exploded"));
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  await expect(executeTryOn()).rejects.toThrow(
    "Tạo ảnh thử đồ thất bại, vui lòng thử lại sau.",
  );

  expect(spy).toHaveBeenCalledTimes(1);
  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[s3]");
  expect(line).toContain("S3 bucket exploded");
});
```

(`executeTryOn()` là helper gọi `createTryOnTool().execute(validInput(), …)` — dùng lại nguyên văn cách gọi execute có sẵn trong file.)

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter ai-backend test`
Expected: FAIL — `spy` không được gọi.

- [ ] **Step 3: Implement in `tryOn.ts`**

Import `logError` từ `../../logger`. Thêm log vào 2 catch của `createTryOnImage`:

- catch Gradio: `logError("vton", `predict on ${resolveVtonApiUrl()} failed`, error);` rồi giữ nguyên `throw new Error(FAILED_MESSAGE);`
- catch S3 (giữ comment tiếng Việt hiện có): `logError("s3", "upload tryon image failed", error);` rồi giữ nguyên `throw new Error(FAILED_MESSAGE);`

Không log credential/key.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter ai-backend test`
Expected: PASS toàn bộ.

- [ ] **Step 5: Commit**

```bash
git add apps/ai-backend/src/lib/ai/tools/tryOn.ts apps/ai-backend/src/lib/ai/tools/tryOn.test.ts
git commit -m "feat(tryon): log lỗi vton-ai và S3 trong createTryOnImage"
```

---

### Task 6: log lỗi stream LLM trong `chatRoute`

**Files:**
- Modify: `apps/ai-backend/src/lib/ai/chatRoute.ts`
- Test: `apps/ai-backend/src/lib/ai/chatRoute.test.ts`

**Interfaces:**
- Consumes: `logError` (Task 1); fixture test sẵn có của `chatRoute.test.ts` (`holder`, `listen`, `makeApp`, `messagesFixture`, `contextFixture`).
- Produces: không đổi — route giữ nguyên behavior; `onError` chỉ log, không retry.

- [ ] **Step 1: Write the failing test** — thêm 1 test vào `describe("POST /api/chat")`:

```ts
it("model lỗi giữa stream thì log scope llm thay vì im lặng", async function () {
  holder.model = new MockLanguageModelV4({
    doStream: async function () {
      return {
        stream: simulateReadableStream({
          chunks: [{ type: "error", error: new Error("provider down") } as never],
        }),
      };
    },
  });
  const spy = vi.spyOn(console, "error").mockImplementation(function () {});

  const { url, close } = await listen(makeApp());
  try {
    const response = await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: messagesFixture(), context: contextFixture() }),
    });
    await response.text();
  } finally {
    await close();
  }

  expect(spy).toHaveBeenCalledTimes(1);
  const line = String(spy.mock.calls[0]?.[0]);
  expect(line).toContain("[llm]");
  expect(line).toContain("stream failed");
});
```

(Không assert message lỗi gốc nằm trong log — SDK có thể wrap error; chỉ pin scope + hành động.)

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter ai-backend test`
Expected: FAIL — `spy` không được gọi.

- [ ] **Step 3: Implement in `chatRoute.ts`**

Import `logError` từ `../logger`. Thêm option vào object `streamText({...})`:

```ts
onError: function ({ error }) {
  logError("llm", "stream failed", error);
},
```

(chữ ký đã verify với bản `ai` 7.0.156 cài trong repo: `onError?: Callback<{ error: unknown }>`.)

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter ai-backend test`
Expected: PASS toàn bộ.

- [ ] **Step 5: Commit**

```bash
git add apps/ai-backend/src/lib/ai/chatRoute.ts apps/ai-backend/src/lib/ai/chatRoute.test.ts
git commit -m "feat(chat): log lỗi stream LLM qua onError của streamText"
```

---

### Task 7: global error handler có log

**Files:**
- Create: `apps/ai-backend/src/lib/http/errorHandler.ts`
- Modify: `apps/ai-backend/src/server.ts`
- Test: `apps/ai-backend/src/lib/http/errorHandler.test.ts`

**Interfaces:**
- Consumes: `logError` (Task 1).
- Produces: `registerErrorMiddleware(app: Express): void` — middleware lỗi 4 đối số cuối app: `UnauthorizedError` → trả `err.status`/`err.headers`/`err.message` (không log); khác → `logError("http", "unhandled request error", err)` rồi 500 `{"message":"internal server error"}`. `server.ts` thay inline handler bằng hàm này.

- [ ] **Step 1: Write the failing test** — `errorHandler.test.ts` mới, dựng server thật trên port 0 như style `tryOnRoute.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import express from "express";
import type { AddressInfo } from "node:net";

import { UnauthorizedError } from "express-oauth2-jwt-bearer";

import { registerErrorMiddleware } from "./errorHandler";

function makeApp(boom: () => never) {
  const app = express();
  app.get("/boom", function () {
    boom();
  });
  app.get("/unauth", function (_req, res, next) {
    next(new UnauthorizedError("bad token"));
  });
  registerErrorMiddleware(app);
  return app;
}

let server: ReturnType<ReturnType<typeof express>["listen"]> | null = null;
let baseUrl = "";

beforeEach(async function () {
  const currentServer = makeApp(function (): never {
    throw new Error("boom");
  }).listen(0);
  server = currentServer;
  await new Promise(function (resolve) {
    currentServer.once("listening", resolve);
  });
  const address = currentServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async function () {
  vi.restoreAllMocks();
  await new Promise(function (resolve) {
    if (server !== null) {
      server.closeAllConnections();
      server.close(() => resolve(null));
    } else {
      resolve(null);
    }
  });
  server = null;
});

describe("registerErrorMiddleware", function () {
  it("lỗi không xử lý được thì log scope http rồi trả 500 chung", async function () {
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});

    const response = await fetch(`${baseUrl}/boom`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "internal server error" });
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("[http]");
    expect(line).toContain("boom");
  });

  it("UnauthorizedError thì trả 401 với message gốc và không log", async function () {
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});

    const response = await fetch(`${baseUrl}/unauth`);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ message: "bad token" });
    expect(spy).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter ai-backend test`
Expected: FAIL — `./errorHandler` không tồn tại.

- [ ] **Step 3: Implement `errorHandler.ts` + sửa `server.ts`**

`src/lib/http/errorHandler.ts` — chuyển nguyên logic handler hiện có của `server.ts` (đoạn `app.use((err…)…)`) vào `registerErrorMiddleware`, thêm `logError("http", "unhandled request error", err)` ngay trước nhánh 500; giữ nguyên behavior 401 (`err.status`, `err.headers`, `err.message`) và body 500.

`server.ts` — bỏ inline handler + các import thừa (`UnauthorizedError`, `NextFunction`/`Response` nếu không còn dùng), gọi `registerErrorMiddleware(app);` sau `registerTryOnRoute(app);`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter ai-backend test`
Expected: PASS toàn bộ.

- [ ] **Step 5: Commit**

```bash
git add apps/ai-backend/src/lib/http/errorHandler.ts apps/ai-backend/src/lib/http/errorHandler.test.ts apps/ai-backend/src/server.ts
git commit -m "feat(http): log lỗi không xử lý được ở global error handler"
```

---

### Task 8: verify tổng

**Files:** không đổi code (chỉ sửa nếu check bắt lỗi).

- [ ] **Step 1: Chạy full suite + check**

Run: `pnpm --filter ai-backend test && pnpm --filter ai-backend check`
Expected: PASS toàn bộ test; check không báo lỗi lint/format/type.

- [ ] **Step 2: Sửa nếu có finding**

Nếu `check` báo lỗi (vd import thừa ở server.ts, format), sửa tối thiểu rồi chạy lại Step 1 tới khi sạch.

- [ ] **Step 3: Commit nếu có sửa**

```bash
git add -A apps/ai-backend
git commit -m "chore(logging): fix lint/format sau đợt thêm log"
```

(Nếu không có gì sửa, bỏ qua commit.)
