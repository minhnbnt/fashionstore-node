import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import sharp from "sharp";

import { createReadImageTool, readImageInputSchema } from "./readImage";

function executeOptions() {
  return { toolCallId: "tc-test", messages: [] } as never;
}

function plainOutput<T>(value: T | AsyncIterable<T>): T {
  if (Symbol.asyncIterator in Object(value)) {
    throw new Error("expected plain tool output");
  }
  return value as T;
}

async function imageResponse(width: number, height: number): Promise<Response> {
  const png = await sharp({ create: { width, height, channels: 3, background: "#ff0000" } })
    .png()
    .toBuffer();
  return new Response(new Uint8Array(png), {
    status: 200,
    headers: { "content-type": "image/png" },
  });
}

afterEach(function () {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readImageInputSchema", function () {
  it("chỉ nhận link http(s)", function () {
    expect(readImageInputSchema.safeParse({ url: "https://assets.test/a.png" }).success).toBe(true);
    expect(readImageInputSchema.safeParse({ url: "ftp://assets.test/a.png" }).success).toBe(false);
  });
});

describe("createReadImageTool", function () {
  it("fetch ảnh, thu nhỏ về 1024px và trả base64 cho model đọc", async function () {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(await imageResponse(2000, 1000)));
    const tool = createReadImageTool();

    const result = plainOutput(
      await tool.execute({ url: "https://assets.test/large.png" }, executeOptions()),
    );

    expect(result.url).toBe("https://assets.test/large.png");
    expect(result.mediaType).toBe("image/jpeg");
    const decoded = sharp(Buffer.from(result.data, "base64"));
    const metadata = await decoded.metadata();
    expect(metadata.format).toBe("jpeg");
    expect(metadata.width).toBe(1024);
    expect(metadata.height).toBe(512);
  });

  it("báo lỗi thân thiện khi fetch ảnh thất bại", async function () {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not found", { status: 404 })));
    const tool = createReadImageTool();

    await expect(
      tool.execute({ url: "https://assets.test/missing.png" }, executeOptions()),
    ).rejects.toThrow("Không tải được ảnh");
  });

  it("fetch lỗi mạng thì log url + nguyên nhân trước khi ném message tiếng Việt", async function () {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});
    const tool = createReadImageTool();

    await expect(
      tool.execute({ url: "https://assets.test/broken.png" }, executeOptions()),
    ).rejects.toThrow("Không tải được ảnh để xem, vui lòng thử lại sau.");

    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("[image-fetch]");
    expect(line).toContain("https://assets.test/broken.png");
    expect(line).toContain("network down");
  });

  it("status không 2xx thì log url + status", async function () {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 404 })));
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});
    const tool = createReadImageTool();

    await expect(
      tool.execute({ url: "https://assets.test/missing.png" }, executeOptions()),
    ).rejects.toThrow("Không tải được ảnh để xem, vui lòng thử lại sau.");

    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("[image-fetch]");
    expect(line).toContain("https://assets.test/missing.png");
    expect(line).toContain("404");
  });

  it("body lỗi giữa chừng thì log nguyên nhân và ném nguyên văn lỗi cho model", async function () {
    const broken = new ReadableStream({
      start: function (controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.error(new Error("connection reset"));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(broken, { status: 200, headers: { "content-type": "image/png" } }),
        ),
    );
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});
    const tool = createReadImageTool();

    await expect(
      tool.execute({ url: "https://assets.test/broken.png" }, executeOptions()),
    ).rejects.toThrow("connection reset");

    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("[image-fetch]");
    expect(line).toContain("body read failed");
    expect(line).toContain("https://assets.test/broken.png");
    expect(line).toContain("connection reset");
  });

  it("toModelOutput biến output thành content có file part để model nhìn thấy ảnh", async function () {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(await imageResponse(400, 200)));
    const tool = createReadImageTool();

    const result = plainOutput(
      await tool.execute({ url: "https://assets.test/small.png" }, executeOptions()),
    );
    const modelOutput = await Promise.resolve(
      tool.toModelOutput?.({
        toolCallId: "tc-test",
        input: { url: "https://assets.test/small.png" },
        output: result,
      }),
    );
    expect(modelOutput).toBeDefined();
    if (modelOutput === undefined || modelOutput.type !== "content") {
      throw new Error("expected content output");
    }
    const filePart = modelOutput.value.find(function (part) {
      return part.type === "file";
    });
    expect(filePart).toBeDefined();
    expect(filePart?.mediaType).toBe("image/jpeg");
    if (filePart === undefined || filePart.type !== "file") {
      throw new Error("expected file part");
    }
    expect(filePart.data).toEqual({ type: "data", data: result.data });
  });
});
