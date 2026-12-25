import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import express from "express";
import type { AddressInfo } from "node:net";

const { mockCreateTryOnImage } = vi.hoisted(function () {
  return { mockCreateTryOnImage: vi.fn() };
});

vi.mock("../ai/tools/tryOn", async function (importOriginal) {
  const actual = await importOriginal<typeof import("../ai/tools/tryOn")>();
  return { ...actual, createTryOnImage: mockCreateTryOnImage };
});

import { MODE_PROMPTS, registerTryOnRoute } from "./tryOnRoute";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(function (err: unknown, _req: unknown, res: unknown, next: unknown) {
    // Không lọt lỗi nào tới đây trong test; bắt để lỗi ngoài mong muốn trả 500 thay vì crash.
    void err;
    (res as import("express").Response).status(500).json({ message: "internal" });
    void next;
  } as never);
  registerTryOnRoute(app);
  return app;
}

let server: ReturnType<ReturnType<typeof express>["listen"]> | null = null;
let routeUrl = "";

beforeEach(async function () {
  mockCreateTryOnImage.mockReset();
  const app = makeApp();
  const currentServer = app.listen(0);
  server = currentServer;
  await new Promise(function (resolve) {
    currentServer.once("listening", resolve);
  });
  const address = currentServer.address() as AddressInfo;
  routeUrl = `http://127.0.0.1:${address.port}/api/try-on`;
});
afterEach(async function () {
  await new Promise(function (resolve) {
    if (server !== null) {
      server.closeAllConnections();
      server.close(() => resolve(null));
    } else {
      resolve(null);
    }
  });
  server = null;
  vi.unstubAllGlobals();
});

/** Stub fetch cho fetch gọi ra ngoài (tải garmentUrl) nhưng cho request POST tới
 *  chính route trong test đi xuyên qua fetch thật tới express server. */
function stubOutboundFetch(handler: (url: unknown) => Response | undefined) {
  const realFetch = globalThis.fetch.bind(globalThis);
  const mockFetch = vi.fn(function (url: unknown, init?: RequestInit) {
    if (url === routeUrl) {
      return realFetch(url, init);
    }
    const response = handler(url);
    if (response !== undefined) {
      return Promise.resolve(response);
    }
    return realFetch(url as string, init);
  });
  vi.stubGlobal("fetch", mockFetch);
  return mockFetch;
}

function personBlob(): Blob {
  return new Blob(["person-bytes"], { type: "image/png" });
}

function makeForm(overrides?: {
  dropPerson?: boolean;
  person?: Blob;
  extraRequest?: string;
}): FormData {
  const form = new FormData();
  if (overrides?.dropPerson !== true) {
    form.append("person", overrides?.person ?? personBlob(), "person.png");
  }
  form.append("garmentUrl", "https://assets.test/garment.jpg");
  form.append("mode", "top");
  if (overrides?.extraRequest !== undefined) {
    form.append("extraRequest", overrides.extraRequest);
  }
  return form;
}

function formWithMode(mode: string): FormData {
  const form = new FormData();
  form.append("person", personBlob(), "person.png");
  form.append("garmentUrl", "https://assets.test/garment.jpg");
  form.append("mode", mode);
  return form;
}

function garmentResponse(): Response {
  return new Response(new Blob(["garment-bytes"], { type: "image/jpeg" }), {
    status: 200,
    headers: { "content-type": "image/jpeg" },
  });
}

function stubGarmentOk() {
  return stubOutboundFetch(function (url) {
    if (url === "https://assets.test/garment.jpg") {
      return garmentResponse();
    }
    return undefined;
  });
}

describe("MODE_PROMPTS", function () {
  it("chứa câu prompt trực tiếp hoàn chỉnh cho từng mode, gửi thẳng cho server không qua template", function () {
    const entries = Object.entries(MODE_PROMPTS);
    expect(entries).toHaveLength(3);
    expect(MODE_PROMPTS.top).toBe(
      "Replace the top the person in image 1 is wearing with the garment shown in image 2, and keep the trousers or skirt and shoes they are wearing. Keep their face, hair, hands, pose and the background exactly the same.",
    );
    expect(MODE_PROMPTS.bottom).toBe(
      "Replace the trousers or skirt the person in image 1 is wearing with the garment shown in image 2, and keep the top and shoes they are wearing. Keep their face, hair, hands, pose and the background exactly the same.",
    );
    expect(MODE_PROMPTS.full).toBe(
      "Remove all the clothes the person in image 1 is wearing and dress them in the outfit shown in image 2. Keep their face, hair, hands, pose and the background exactly the same.",
    );
  });
});

describe("POST /api/try-on", function () {
  it("nhận multipart person + garmentUrl + mode, gọi lõi createTryOnImage với prompt trực tiếp theo mode và trả URL ảnh S3", async function () {
    stubGarmentOk();
    mockCreateTryOnImage.mockResolvedValue({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });

    const response = await fetch(routeUrl, { method: "POST", body: makeForm() });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });
    expect(mockCreateTryOnImage).toHaveBeenCalledTimes(1);
    const [personFile, garmentFile, prompt] = mockCreateTryOnImage.mock.calls[0] as [
      File,
      File,
      string,
    ];
    expect(personFile).toBeInstanceOf(File);
    expect(personFile.name).toBe("person.png");
    expect(personFile.type).toBe("image/png");
    expect(garmentFile).toBeInstanceOf(File);
    expect(garmentFile.name).toBe("garment.jpg");
    expect(garmentFile.type).toBe("image/jpeg");
    expect(prompt).toBe(MODE_PROMPTS.top);
  });

  it("map đúng prompt cho từng mode bottom và full", async function () {
    stubGarmentOk();
    mockCreateTryOnImage.mockResolvedValue({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });

    await fetch(routeUrl, { method: "POST", body: formWithMode("top") });
    await fetch(routeUrl, { method: "POST", body: formWithMode("bottom") });
    await fetch(routeUrl, { method: "POST", body: formWithMode("full") });

    expect(mockCreateTryOnImage).toHaveBeenCalledTimes(3);
    expect(mockCreateTryOnImage.mock.calls[0]?.[2]).toBe(MODE_PROMPTS.top);
    expect(mockCreateTryOnImage.mock.calls[1]?.[2]).toBe(MODE_PROMPTS.bottom);
    expect(mockCreateTryOnImage.mock.calls[2]?.[2]).toBe(MODE_PROMPTS.full);
    expect(MODE_PROMPTS.bottom).not.toBe(MODE_PROMPTS.top);
    expect(MODE_PROMPTS.full).not.toBe(MODE_PROMPTS.top);
  });

  it("khách nhập chỉ dẫn thêm thì nối extraRequest vào sau prompt của mode", async function () {
    stubGarmentOk();
    mockCreateTryOnImage.mockResolvedValue({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });

    await fetch(routeUrl, {
      method: "POST",
      body: makeForm({ extraRequest: "thêm giày trắng" }),
    });

    expect(mockCreateTryOnImage).toHaveBeenCalledTimes(1);
    const prompt = mockCreateTryOnImage.mock.calls[0]?.[2] as string;
    expect(prompt).toBe(MODE_PROMPTS.top + " thêm giày trắng");
  });

  it("extraRequest rỗng hoặc chỉ khoảng trắng thì prompt giữ nguyên câu của mode", async function () {
    stubGarmentOk();
    mockCreateTryOnImage.mockResolvedValue({
      image: { key: "tryon/abc.png", url: "https://assets.test/tryon/abc.png" },
    });

    await fetch(routeUrl, {
      method: "POST",
      body: makeForm({ extraRequest: "   " }),
    });
    await fetch(routeUrl, { method: "POST", body: makeForm() });

    expect(mockCreateTryOnImage).toHaveBeenCalledTimes(2);
    expect(mockCreateTryOnImage.mock.calls[0]?.[2]).toBe(MODE_PROMPTS.top);
    expect(mockCreateTryOnImage.mock.calls[1]?.[2]).toBe(MODE_PROMPTS.top);
  });

  it("trả 400 khi extraRequest vượt quá 200 ký tự", async function () {
    stubGarmentOk();

    const response = await fetch(routeUrl, {
      method: "POST",
      body: makeForm({ extraRequest: "a".repeat(201) }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toHaveProperty("message");
    expect(mockCreateTryOnImage).not.toHaveBeenCalled();
  });

  it("trả 400 khi thiếu file person", async function () {
    const response = await fetch(routeUrl, {
      method: "POST",
      body: makeForm({ dropPerson: true }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toHaveProperty("message");
    expect(mockCreateTryOnImage).not.toHaveBeenCalled();
  });

  it("trả 400 khi mode không hợp lệ hoặc garmentUrl không phải http(s)", async function () {
    stubGarmentOk();

    const modeResponse = await fetch(routeUrl, { method: "POST", body: formWithMode("side") });
    expect(modeResponse.status).toBe(400);

    const badUrlForm = new FormData();
    badUrlForm.append("person", personBlob(), "person.png");
    badUrlForm.append("garmentUrl", "ftp://assets.test/garment.jpg");
    badUrlForm.append("mode", "top");
    const urlResponse = await fetch(routeUrl, { method: "POST", body: badUrlForm });
    expect(urlResponse.status).toBe(400);

    const noUrlForm = new FormData();
    noUrlForm.append("person", personBlob(), "person.png");
    noUrlForm.append("mode", "top");
    const missingResponse = await fetch(routeUrl, { method: "POST", body: noUrlForm });
    expect(missingResponse.status).toBe(400);

    expect(mockCreateTryOnImage).not.toHaveBeenCalled();
  });

  it("trả 400 kèm message tiếng Việt khi file person không phải ảnh", async function () {
    const notImage = await fetch(routeUrl, {
      method: "POST",
      body: makeForm({ person: new Blob(["pdf"], { type: "application/pdf" }) }),
    });
    expect(notImage.status).toBe(400);
    expect(await notImage.json()).toEqual({ message: "File person phải là ảnh." });
    expect(mockCreateTryOnImage).not.toHaveBeenCalled();
  });

  it("trả 400 kèm message tiếng Việt khi person vượt quá 15MB thay vì message gốc của multer", async function () {
    const tooBig = await fetch(routeUrl, {
      method: "POST",
      body: makeForm({
        person: new Blob([new Uint8Array(16 * 1024 * 1024)], { type: "image/png" }),
      }),
    });
    expect(tooBig.status).toBe(400);
    expect(await tooBig.json()).toEqual({
      message: "Ảnh vượt quá 15MB, vui lòng chọn ảnh nhỏ hơn.",
    });
    expect(mockCreateTryOnImage).not.toHaveBeenCalled();
  });

  it("trả 400 kèm message tiếng Việt khi có file ở field lạ thay vì message gốc của multer", async function () {
    const extraFieldForm = makeForm();
    extraFieldForm.append("extra", personBlob(), "extra.png");

    const response = await fetch(routeUrl, { method: "POST", body: extraFieldForm });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      message: "Trường upload không hợp lệ, chỉ chấp nhận ảnh ở field 'person'.",
    });
    expect(mockCreateTryOnImage).not.toHaveBeenCalled();
  });

  it("lõi tạo ảnh thất bại thì trả 502 kèm message tiếng Việt", async function () {
    stubGarmentOk();
    mockCreateTryOnImage.mockRejectedValue(
      new Error("Tạo ảnh thử đồ thất bại, vui lòng thử lại sau."),
    );

    const response = await fetch(routeUrl, { method: "POST", body: makeForm() });

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      message: "Tạo ảnh thử đồ thất bại, vui lòng thử lại sau.",
    });
  });

  it("tải ảnh garment từ URL thất bại thì trả 502 kèm message riêng", async function () {
    stubOutboundFetch(function (url) {
      if (url === "https://assets.test/garment.jpg") {
        return new Response("not found", { status: 404 });
      }
      return undefined;
    });

    const response = await fetch(routeUrl, { method: "POST", body: makeForm() });

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      message: "Không tải được ảnh sản phẩm, vui lòng thử lại sau.",
    });
    expect(mockCreateTryOnImage).not.toHaveBeenCalled();
  });

  it("không chuyển tiếp message lỗi nội bộ (host, kết nối) từ lõi tạo ảnh ra body 502", async function () {
    stubGarmentOk();
    mockCreateTryOnImage.mockRejectedValue(
      new Error("ECONNREFUSED 10.0.0.5:9000 - connect failed"),
    );

    const response = await fetch(routeUrl, { method: "POST", body: makeForm() });

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      message: "Tạo ảnh thử đồ thất bại, vui lòng thử lại sau.",
    });
  });

  it("trả 502 khi garment khai báo content-length vượt 15MB và không gọi lõi tạo ảnh", async function () {
    stubOutboundFetch(function (url) {
      if (url === "https://assets.test/garment.jpg") {
        return new Response("tiny", {
          status: 200,
          headers: {
            "content-type": "image/jpeg",
            "content-length": String(16 * 1024 * 1024),
          },
        });
      }
      return undefined;
    });

    const response = await fetch(routeUrl, { method: "POST", body: makeForm() });

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      message: "Không tải được ảnh sản phẩm, vui lòng thử lại sau.",
    });
    expect(mockCreateTryOnImage).not.toHaveBeenCalled();
  });
});
