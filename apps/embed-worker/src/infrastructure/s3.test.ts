import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { loadSettings, type Settings } from "../config";
import { S3ImageStore } from "./s3";

const settings: Settings = loadSettings({
  S3_ENDPOINT_URL: "https://net.tail7d52f9.ts.net",
  S3_BUCKET: "fashionstore",
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("S3ImageStore", () => {
  it("GET path-style <endpoint>/<bucket>/<key> không ký SigV4 và trả Buffer", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x42]);
    const fetchMock = vi.fn().mockResolvedValue(new Response(bytes, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const buf = await new S3ImageStore(settings).get("imports/images/uniqlo/1.jpg");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://net.tail7d52f9.ts.net/fashionstore/imports/images/uniqlo/1.jpg",
      expect.anything(),
    );
    expect(buf).toEqual(Buffer.from(bytes));
  });

  it("HTTP != 2xx throw ImageStoreError kèm key và status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 404 })));

    await expect(new S3ImageStore(settings).get("missing.jpg")).rejects.toThrow(
      "S3 get failed for missing.jpg: HTTP 404",
    );
  });

  it("Lỗi mạng được wrap thành ImageStoreError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    await expect(new S3ImageStore(settings).get("x.jpg")).rejects.toThrow(
      "S3 get failed for x.jpg",
    );
  });
});
