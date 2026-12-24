import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import sharp from "sharp";

const { mockConnect, mockPredict, mockUpload } = vi.hoisted(function () {
  return { mockConnect: vi.fn(), mockPredict: vi.fn(), mockUpload: vi.fn() };
});

vi.mock("@gradio/client", function () {
  return {
    Client: {
      connect: mockConnect,
    },
  };
});

vi.mock("../../storage/s3", function () {
  return {
    uploadImage: mockUpload,
  };
});

import { createTryOnTool, DEFAULT_VTON_API_URL, tryOnInputSchema } from "./tryOn";

function executeOptions() {
  return { toolCallId: "tc-test", messages: [] } as never;
}

function validInput() {
  return {
    personImageUrl: "https://assets.test/person.png",
    garmentImageUrl: "https://assets.test/garment.jpg",
    outfitDescription: "a long-sleeve black blazer",
  };
}

async function pngResponse(): Promise<Response> {
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#ff0000" } })
    .png()
    .toBuffer();
  return new Response(new Uint8Array(png), {
    status: 200,
    headers: { "content-type": "image/png" },
  });
}

async function jpegResponse(): Promise<Response> {
  const jpeg = await sharp({
    create: { width: 32, height: 32, channels: 3, background: "#00ff00" },
  })
    .jpeg()
    .toBuffer();
  return new Response(new Uint8Array(jpeg), {
    status: 200,
    headers: { "content-type": "image/jpeg" },
  });
}

function stubFetch() {
  const mockFetch = vi.fn(function (url: unknown) {
    if (
      url === "https://assets.test/person.png" ||
      url === "http://localhost:10200/file=out.png" ||
      url === "http://localhost:10200/gradio_api/file=tmp/gradio/out.png"
    ) {
      return Promise.resolve(pngResponse());
    }
    if (url === "https://assets.test/garment.jpg") {
      return Promise.resolve(jpegResponse());
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  });
  vi.stubGlobal("fetch", mockFetch);
  return mockFetch;
}

afterEach(function () {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  mockConnect.mockReset();
  mockPredict.mockReset();
  mockUpload.mockReset();
});

function vtonApp(predictResult: { data: unknown }) {
  mockConnect.mockResolvedValue({ predict: mockPredict });
  mockPredict.mockResolvedValue(predictResult);
}

describe("tryOnInputSchema", function () {
  it("nhận link http/https kèm outfitDescription và từ chối scheme lạ, mô tả rỗng hoặc quá 200 ký tự", function () {
    expect(
      tryOnInputSchema.safeParse({
        personImageUrl: "http://fashionstore.web.localhost:3902/uploads/x.png",
        garmentImageUrl: "http://localhost:9000/fashionstore/garment.png",
        outfitDescription: "a long-sleeve black blazer",
      }).success,
    ).toBe(true);
    expect(
      tryOnInputSchema.safeParse({
        personImageUrl: "ftp://assets.test/person.png",
        garmentImageUrl: "https://assets.test/garment.png",
        outfitDescription: "a black blazer",
      }).success,
    ).toBe(false);
    expect(
      tryOnInputSchema.safeParse({
        personImageUrl: "https://assets.test/person.png",
        garmentImageUrl: "https://assets.test/garment.png",
        outfitDescription: "",
      }).success,
    ).toBe(false);
    expect(
      tryOnInputSchema.safeParse({
        personImageUrl: "https://assets.test/person.png",
        garmentImageUrl: "https://assets.test/garment.png",
        outfitDescription: "a".repeat(201),
      }).success,
    ).toBe(false);
    expect(
      tryOnInputSchema.safeParse({
        personImageUrl: "https://assets.test/person.png",
        garmentImageUrl: "https://assets.test/garment.png",
        outfitDescription: "a".repeat(200),
      }).success,
    ).toBe(true);
    expect(
      tryOnInputSchema.safeParse({
        personImageUrl: "https://assets.test/person.png",
        garmentImageUrl: "https://assets.test/garment.png",
        outfitDescription: "a black blazer",
        extraRequest: "Keep the jeans they are wearing.",
      }).success,
    ).toBe(true);
    expect(
      tryOnInputSchema.safeParse({
        personImageUrl: "https://assets.test/person.png",
        garmentImageUrl: "https://assets.test/garment.png",
        outfitDescription: "a black blazer",
        extraRequest: "a".repeat(151),
      }).success,
    ).toBe(false);
  });
});

describe("createTryOnTool", function () {
  beforeEach(function () {
    vi.stubEnv("VTON_API_KEY", "test-key-123");
  });

  it("fetch ảnh khách + garment dạng File, gọi /process_images với image_paths + outfit_description + extra_request rồi upload kết quả lên S3", async function () {
    const mockFetch = stubFetch();
    vtonApp({
      data: [[{ image: { url: "http://localhost:10200/file=out.png" }, caption: null }]],
    });
    mockUpload.mockResolvedValue({
      key: "tryon/abc.png",
      url: "https://assets.test/tryon/abc.png",
    });
    const tool = createTryOnTool();

    const result = await tool.execute(validInput(), executeOptions());

    expect(DEFAULT_VTON_API_URL).toBe("http://localhost:10200");
    expect(mockConnect).toHaveBeenCalledWith("http://localhost:10200", { token: "test-key-123" });
    const calls = mockFetch.mock.calls.map(function (call) {
      return call[0];
    });
    expect(calls).toEqual([
      "https://assets.test/person.png",
      "https://assets.test/garment.jpg",
      "http://localhost:10200/file=out.png",
    ]);
    expect(mockPredict).toHaveBeenCalledWith(
      "/process_images",
      expect.objectContaining({
        outfit_description: validInput().outfitDescription,
        extra_request: "",
      }),
    );
    const predictInput = mockPredict.mock.calls[0][1] as {
      image_paths: unknown[];
      outfit_description: string;
      extra_request: string;
    };
    expect(predictInput.outfit_description).toBe(validInput().outfitDescription);
    expect(predictInput.extra_request).toBe("");
    expect(predictInput.image_paths).toHaveLength(2);
    const personFile = predictInput.image_paths[0] as File;
    const garmentFile = predictInput.image_paths[1] as File;
    expect(personFile).toBeInstanceOf(File);
    expect(personFile.name).toBe("person.png");
    expect(personFile.type).toBe("image/png");
    expect(garmentFile).toBeInstanceOf(File);
    expect(garmentFile.name).toBe("garment.jpg");
    expect(garmentFile.type).toBe("image/jpeg");
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });
  });

  it("truyền extraRequest vào payload extra_request khi khách muốn giữ một phần đồ đang mặc", async function () {
    stubFetch();
    vtonApp({
      data: [[{ image: { url: "http://localhost:10200/file=out.png" }, caption: null }]],
    });
    mockUpload.mockResolvedValue({
      key: "tryon/abc.png",
      url: "https://assets.test/tryon/abc.png",
    });
    const tool = createTryOnTool();

    await tool.execute(
      { ...validInput(), extraRequest: "Keep the jeans they are wearing." },
      executeOptions(),
    );

    const predictInput = mockPredict.mock.calls[0][1] as { extra_request: string };
    expect(predictInput.extra_request).toBe("Keep the jeans they are wearing.");
  });

  it("dùng VTON_API_URL khi env được cấu hình và fallback mặc định khi rỗng", async function () {
    stubFetch();
    vtonApp({
      data: [[{ image: { url: "http://localhost:10200/file=out.png" }, caption: null }]],
    });
    mockUpload.mockResolvedValue({
      key: "tryon/abc.png",
      url: "https://assets.test/tryon/abc.png",
    });
    const tool = createTryOnTool();

    vi.stubEnv("VTON_API_URL", "http://vton.internal:9000");
    await tool.execute(validInput(), executeOptions());
    expect(mockConnect).toHaveBeenLastCalledWith("http://vton.internal:9000", {
      token: "test-key-123",
    });

    vi.stubEnv("VTON_API_URL", "   ");
    await tool.execute(validInput(), executeOptions());
    expect(mockConnect).toHaveBeenLastCalledWith("http://localhost:10200", {
      token: "test-key-123",
    });
  });

  it("thiếu VTON_API_KEY thì vẫn kết nối nhưng không gửi token", async function () {
    vi.unstubAllEnvs();
    delete process.env.VTON_API_KEY;
    stubFetch();
    vtonApp({
      data: [[{ image: { url: "http://localhost:10200/file=out.png" }, caption: null }]],
    });
    mockUpload.mockResolvedValue({
      key: "tryon/abc.png",
      url: "https://assets.test/tryon/abc.png",
    });
    const tool = createTryOnTool();

    await tool.execute(validInput(), executeOptions());

    expect(mockConnect).toHaveBeenCalledWith("http://localhost:10200", {});
  });

  it("VTON_API_KEY rỗng hoặc chỉ khoảng trắng thì coi như thiếu và không gửi token", async function () {
    stubFetch();
    vtonApp({
      data: [[{ image: { url: "http://localhost:10200/file=out.png" }, caption: null }]],
    });
    mockUpload.mockResolvedValue({
      key: "tryon/abc.png",
      url: "https://assets.test/tryon/abc.png",
    });
    const tool = createTryOnTool();

    vi.stubEnv("VTON_API_KEY", "   ");
    await tool.execute(validInput(), executeOptions());
    expect(mockConnect).toHaveBeenLastCalledWith("http://localhost:10200", {});

    vi.stubEnv("VTON_API_KEY", "");
    await tool.execute(validInput(), executeOptions());
    expect(mockConnect).toHaveBeenLastCalledWith("http://localhost:10200", {});
  });

  it("hỗ trợ các định dạng Gallery và phẳng thay thế từ Gradio", async function () {
    stubFetch();
    mockUpload.mockResolvedValue({
      key: "tryon/abc.png",
      url: "https://assets.test/tryon/abc.png",
    });
    const tool = createTryOnTool();

    vtonApp({ data: [[{ url: "http://localhost:10200/file=out.png" }]] });
    expect(await tool.execute(validInput(), executeOptions())).toEqual({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });

    vtonApp({ data: [["http://localhost:10200/file=out.png"]] });
    expect(await tool.execute(validInput(), executeOptions())).toEqual({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });

    vtonApp({ data: [{ url: "http://localhost:10200/file=out.png" }] });
    expect(await tool.execute(validInput(), executeOptions())).toEqual({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });

    vtonApp({ data: [{ image: { url: "http://localhost:10200/file=out.png" } }] });
    expect(await tool.execute(validInput(), executeOptions())).toEqual({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });

    vtonApp({ data: ["http://localhost:10200/file=out.png"] });
    expect(await tool.execute(validInput(), executeOptions())).toEqual({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });
  });

  it("Gradio chỉ trả path (không có url) thì tự ghép /gradio_api/file= từ base URL", async function () {
    const mockFetch = stubFetch();
    mockUpload.mockResolvedValue({
      key: "tryon/abc.png",
      url: "https://assets.test/tryon/abc.png",
    });
    const tool = createTryOnTool();

    vtonApp({ data: [[{ image: { path: "tmp/gradio/out.png" }, caption: null }]] });
    expect(await tool.execute(validInput(), executeOptions())).toEqual({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });
    const calls = mockFetch.mock.calls.map(function (call) {
      return call[0];
    });
    expect(calls).toContain("http://localhost:10200/gradio_api/file=tmp/gradio/out.png");
  });

  it("gán đúng đuôi file từ MIME type webp/gif và fallback png khi thiếu content-type", async function () {
    const mockFetch = vi.fn(function (url: unknown) {
      if (url === "https://assets.test/person.webp") {
        return Promise.resolve(
          new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "content-type": "image/webp" },
          }),
        );
      }
      if (url === "https://assets.test/garment.gif") {
        return Promise.resolve(
          new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "content-type": "image/gif" },
          }),
        );
      }
      if (url === "https://assets.test/garment-notype") {
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
      }
      if (url === "http://localhost:10200/file=out.png") {
        return Promise.resolve(pngResponse());
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    });
    vi.stubGlobal("fetch", mockFetch);
    vtonApp({
      data: [[{ image: { url: "http://localhost:10200/file=out.png" }, caption: null }]],
    });
    mockUpload.mockResolvedValue({
      key: "tryon/abc.png",
      url: "https://assets.test/tryon/abc.png",
    });
    const tool = createTryOnTool();

    await tool.execute(
      {
        personImageUrl: "https://assets.test/person.webp",
        garmentImageUrl: "https://assets.test/garment.gif",
        outfitDescription: "a long flowy red dress",
      },
      executeOptions(),
    );
    const firstInput = mockPredict.mock.calls[0][1] as { image_paths: File[] };
    expect(firstInput.image_paths[0].name).toBe("person.webp");
    expect(firstInput.image_paths[0].type).toBe("image/webp");
    expect(firstInput.image_paths[1].name).toBe("garment.gif");
    expect(firstInput.image_paths[1].type).toBe("image/gif");

    await tool.execute(
      {
        personImageUrl: "https://assets.test/person.webp",
        garmentImageUrl: "https://assets.test/garment-notype",
        outfitDescription: "blue straight-leg jeans",
      },
      executeOptions(),
    );
    const secondInput = mockPredict.mock.calls[1][1] as { image_paths: File[] };
    expect(secondInput.image_paths[1].name).toBe("garment.png");
    expect(secondInput.image_paths[1].type).toBe("image/png");
  });

  it("fetch ảnh khách thất bại (404 hoặc lỗi mạng) thì báo lỗi đúng ngữ cảnh", async function () {
    stubFetch();
    const tool = createTryOnTool();

    await expect(
      tool.execute(
        { ...validInput(), personImageUrl: "https://assets.test/missing.png" },
        executeOptions(),
      ),
    ).rejects.toThrow("Không tải được ảnh khách đính kèm");
    expect(mockConnect).not.toHaveBeenCalled();

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    await expect(tool.execute(validInput(), executeOptions())).rejects.toThrow(
      "Không tải được ảnh khách đính kèm",
    );
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("fetch ảnh sản phẩm thất bại thì báo lỗi đúng ngữ cảnh", async function () {
    stubFetch();
    const tool = createTryOnTool();

    await expect(
      tool.execute(
        { ...validInput(), garmentImageUrl: "https://assets.test/missing.png" },
        executeOptions(),
      ),
    ).rejects.toThrow("Không tải được ảnh sản phẩm");
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("Gradio lỗi hoặc trả dữ liệu lạ thì báo tạo ảnh thất bại", async function () {
    stubFetch();
    const tool = createTryOnTool();

    mockConnect.mockRejectedValue(new Error("connection refused"));
    await expect(tool.execute(validInput(), executeOptions())).rejects.toThrow(
      "Tạo ảnh thử đồ thất bại",
    );

    mockConnect.mockResolvedValue({ predict: mockPredict });
    mockPredict.mockRejectedValue(new Error("predict failed"));
    await expect(tool.execute(validInput(), executeOptions())).rejects.toThrow(
      "Tạo ảnh thử đồ thất bại",
    );

    const malformedOutputs: unknown[] = [
      [],
      [[]],
      [[{ nope: true }]],
      [[{ image: {} }]],
      [[{ image: { url: "" } }]],
      [[{ image: { path: "" } }]],
      "not-an-array",
    ];
    for (const data of malformedOutputs) {
      vtonApp({ data });
      await expect(tool.execute(validInput(), executeOptions())).rejects.toThrow(
        "Tạo ảnh thử đồ thất bại",
      );
    }
  });

  it("fetch ảnh kết quả thất bại thì báo lỗi riêng", async function () {
    stubFetch();
    vtonApp({
      data: [[{ image: { url: "http://localhost:10200/file=missing.png" }, caption: null }]],
    });
    const tool = createTryOnTool();

    await expect(tool.execute(validInput(), executeOptions())).rejects.toThrow(
      "Không tải được ảnh kết quả thử đồ",
    );
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it("Client.connect/predict lỗi thì log scope vton kèm url server rồi ném FAILED_MESSAGE", async function () {
    stubFetch();
    mockConnect.mockRejectedValue(new Error("connect refused"));
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});
    const tool = createTryOnTool();

    await expect(tool.execute(validInput(), executeOptions())).rejects.toThrow(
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
    vtonApp({
      data: [[{ image: { url: "http://localhost:10200/file=out.png" }, caption: null }]],
    });
    mockUpload.mockRejectedValue(new Error("S3 bucket exploded"));
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});
    const tool = createTryOnTool();

    await expect(tool.execute(validInput(), executeOptions())).rejects.toThrow(
      "Tạo ảnh thử đồ thất bại, vui lòng thử lại sau.",
    );

    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("[s3]");
    expect(line).toContain("S3 bucket exploded");
  });
});
