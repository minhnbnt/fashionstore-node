import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { fetchImageBlob, MAX_IMAGE_BYTES } from "./fetchImageBlob";

const FAILED_MESSAGE = "Không tải được ảnh sản phẩm, vui lòng thử lại sau.";

afterEach(function () {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubFetchWith(response: Response | Error): ReturnType<typeof vi.fn> {
  const mockFetch = vi.fn(function () {
    if (response instanceof Error) {
      return Promise.reject(response);
    }
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", mockFetch);
  return mockFetch;
}

describe("fetchImageBlob", function () {
  it("tải ảnh 2xx trả Blob đúng type và nội dung, kèm signal timeout khi gọi fetch", async function () {
    const mockFetch = stubFetchWith(
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );

    const blob = await fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE);

    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBe(4);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const init = mockFetch.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("status không 2xx thì ném failureMessage", async function () {
    stubFetchWith(new Response("nope", { status: 404 }));

    await expect(fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE)).rejects.toThrow(
      FAILED_MESSAGE,
    );
  });

  it("fetch ném lỗi (mạng, timeout) thì ném failureMessage", async function () {
    stubFetchWith(new Error("network down"));

    await expect(fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE)).rejects.toThrow(
      FAILED_MESSAGE,
    );
  });

  it("content-length khai báo vượt MAX_IMAGE_BYTES thì chặn ngay, không đọc body", async function () {
    const mockFetch = stubFetchWith(
      new Response("tiny", {
        status: 200,
        headers: {
          "content-type": "image/jpeg",
          "content-length": String(MAX_IMAGE_BYTES + 1),
        },
      }),
    );

    await expect(fetchImageBlob("https://assets.test/a.jpg", FAILED_MESSAGE)).rejects.toThrow(
      FAILED_MESSAGE,
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("body stream vượt MAX_IMAGE_BYTES dù không có content-length thì vẫn chặn", async function () {
    const oversized = new ReadableStream({
      start: function (controller) {
        controller.enqueue(new Uint8Array(MAX_IMAGE_BYTES + 1));
        controller.close();
      },
    });
    stubFetchWith(
      new Response(oversized, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );

    await expect(fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE)).rejects.toThrow(
      FAILED_MESSAGE,
    );
  });

  it("body stream trong giới hạn không có content-length thì trả Blob đầy đủ", async function () {
    const chunk = new Uint8Array(1024).fill(7);
    const stream = new ReadableStream({
      start: function (controller) {
        controller.enqueue(chunk);
        controller.close();
      },
    });
    stubFetchWith(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "image/webp" },
      }),
    );

    const blob = await fetchImageBlob("https://assets.test/a.webp", FAILED_MESSAGE);

    expect(blob.size).toBe(1024);
    expect(blob.type).toBe("image/webp");
  });

  it("body đúng ranh giới MAX_IMAGE_BYTES thì vẫn tải được (không chặn oan)", async function () {
    stubFetchWith(
      new Response(new Uint8Array(MAX_IMAGE_BYTES), {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );

    const blob = await fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE);

    expect(blob.size).toBe(MAX_IMAGE_BYTES);
  });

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

  it("body stream lỗi giữa chừng thì log body read failed và ném nguyên văn lỗi stream", async function () {
    const broken = new ReadableStream({
      start: function (controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.error(new Error("connection reset"));
      },
    });
    stubFetchWith(new Response(broken, { status: 200, headers: { "content-type": "image/png" } }));
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});

    await expect(fetchImageBlob("https://assets.test/a.png", FAILED_MESSAGE)).rejects.toThrow(
      "connection reset",
    );

    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("[image-fetch]");
    expect(line).toContain("body read failed");
    expect(line).toContain("https://assets.test/a.png");
    expect(line).toContain("connection reset");
  });
});
