import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { mockSend, mockClientOptions } = vi.hoisted(function () {
  return {
    mockSend: vi.fn(),
    mockClientOptions: vi.fn(),
  };
});

vi.mock("@aws-sdk/client-s3", function () {
  return {
    S3Client: vi.fn().mockImplementation(function (options: Record<string, unknown>) {
      mockClientOptions(options);
      return { send: mockSend };
    }),
    DeleteObjectCommand: class DeleteObjectCommand {
      input: Record<string, unknown>;
      constructor(input: Record<string, unknown>) {
        this.input = input;
      }
    },
  };
});

import { loadSettings } from "../config";
import { StorageError } from "../types";
import { S3ObjectStore } from "./s3";

afterEach(function () {
  mockSend.mockReset();
  mockClientOptions.mockReset();
});

describe("S3ObjectStore.delete", function () {
  it("gửi DeleteObjectCommand đúng bucket và key, client dựng từ settings", async function () {
    mockSend.mockResolvedValue({});
    const store = new S3ObjectStore(loadSettings({}));

    await store.delete("abc/photo.jpg");

    expect(mockClientOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: "http://localhost:9000",
        region: "us-east-1",
        forcePathStyle: true,
        credentials: { accessKeyId: "fashionstore", secretAccessKey: "passwordpassword" },
      }),
    );
    expect(mockSend).toHaveBeenCalledTimes(1);
    const command = mockSend.mock.calls[0][0] as { input: Record<string, unknown> };
    expect(command.input.Bucket).toBe("fashionstore");
    expect(command.input.Key).toBe("abc/photo.jpg");
  });

  it("lỗi S3 bọc thành StorageError kèm key để processor quyết định retry", async function () {
    mockSend.mockRejectedValue(new Error("gateway down"));
    const store = new S3ObjectStore(loadSettings({}));

    await expect(store.delete("abc/photo.jpg")).rejects.toBeInstanceOf(StorageError);
    await expect(store.delete("abc/photo.jpg")).rejects.toThrow(
      "S3 delete failed for abc/photo.jpg",
    );
  });

  it("object không tồn tại (NoSuchKey) coi như xoá xong", async function () {
    mockSend.mockRejectedValue(
      Object.assign(new Error("The specified key does not exist."), { name: "NoSuchKey" }),
    );
    const store = new S3ObjectStore(loadSettings({}));

    await expect(store.delete("abc/photo.jpg")).resolves.toBeUndefined();
  });

  it("gateway trả 404 qua $metadata cũng coi như xoá xong", async function () {
    mockSend.mockRejectedValue(
      Object.assign(new Error("not found"), { $metadata: { httpStatusCode: 404 } }),
    );
    const store = new S3ObjectStore(loadSettings({}));

    await expect(store.delete("abc/photo.jpg")).resolves.toBeUndefined();
  });
});
