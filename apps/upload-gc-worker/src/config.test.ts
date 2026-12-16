import { describe, expect, it } from "vite-plus/test";

import { loadSettings } from "./config";

describe("loadSettings", () => {
  it("giữ default khớp embed-worker và queue upload_gc", () => {
    const settings = loadSettings({});

    expect(settings.databaseUrl).toBe("postgresql://postgres:postgres@localhost:5432/fashionstore");
    expect(settings.s3Bucket).toBe("fashionstore");
    expect(settings.queueName).toBe("upload_gc");
    expect(settings.gcBatchSize).toBe(10);
    expect(settings.maxAttempts).toBe(5);
    expect(settings.visibilityTimeoutS).toBe(120);
    expect(settings.pollMaxSeconds).toBe(5);
    expect(settings.pollIntervalMs).toBe(1000);
  });

  it("đọc override từ env với kiểu đúng", () => {
    const settings = loadSettings({
      DATABASE_URL: "postgres://other/db",
      S3_ENDPOINT_URL: "http://s3:9000",
      GC_BATCH_SIZE: "4",
      MAX_ATTEMPTS: "9",
      VISIBILITY_TIMEOUT_S: "30",
      POLL_INTERVAL_MS: "250",
    });

    expect(settings.databaseUrl).toBe("postgres://other/db");
    expect(settings.s3EndpointUrl).toBe("http://s3:9000");
    expect(settings.gcBatchSize).toBe(4);
    expect(settings.maxAttempts).toBe(9);
    expect(settings.visibilityTimeoutS).toBe(30);
    expect(settings.pollIntervalMs).toBe(250);
  });
});
