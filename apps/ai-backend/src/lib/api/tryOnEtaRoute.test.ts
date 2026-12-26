import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import express from "express";
import type { AddressInfo } from "node:net";

const { mockGetLatestVtonEta } = vi.hoisted(function () {
  return { mockGetLatestVtonEta: vi.fn() };
});

vi.mock("../ai/tools/tryOn", function () {
  return { getLatestVtonEta: mockGetLatestVtonEta };
});

import { registerTryOnEtaRoute } from "./tryOnEtaRoute";

function makeApp() {
  const app = express();
  registerTryOnEtaRoute(app);
  return app;
}

let server: ReturnType<ReturnType<typeof express>["listen"]> | null = null;
let routeUrl = "";

beforeEach(async function () {
  mockGetLatestVtonEta.mockReset();
  mockGetLatestVtonEta.mockReturnValue(null);
  const app = makeApp();
  const currentServer = app.listen(0);
  server = currentServer;
  await new Promise(function (resolve) {
    currentServer.once("listening", resolve);
  });
  const address = currentServer.address() as AddressInfo;
  routeUrl = `http://127.0.0.1:${address.port}/api/try-on/eta`;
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
  vi.unstubAllEnvs();
});

async function getEta(): Promise<{ estimatedSeconds: number; source: string; updatedAt: unknown }> {
  const response = await fetch(routeUrl);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    estimatedSeconds: number;
    source: string;
    updatedAt: unknown;
  };
}

describe("GET /api/try-on/eta", function () {
  it("chưa có eta gradio thì trả fallback mặc định 75 giây", async function () {
    const payload = await getEta();
    expect(payload).toEqual({
      estimatedSeconds: 75,
      source: "fallback",
      updatedAt: null,
    });
  });

  it("VTON_ETA_DEFAULT_SECONDS hợp lệ thì dùng giá trị đó, source vẫn fallback", async function () {
    vi.stubEnv("VTON_ETA_DEFAULT_SECONDS", "120");
    const payload = await getEta();
    expect(payload.estimatedSeconds).toBe(120);
    expect(payload.source).toBe("fallback");
    expect(payload.updatedAt).toBeNull();
  });

  it("VTON_ETA_DEFAULT_SECONDS vô nghĩa (chữ, âm, 0, thập phân) thì làm tròn hoặc rơi về 75", async function () {
    vi.stubEnv("VTON_ETA_DEFAULT_SECONDS", "abc");
    expect((await getEta()).estimatedSeconds).toBe(75);

    vi.stubEnv("VTON_ETA_DEFAULT_SECONDS", "-5");
    expect((await getEta()).estimatedSeconds).toBe(75);

    vi.stubEnv("VTON_ETA_DEFAULT_SECONDS", "0");
    expect((await getEta()).estimatedSeconds).toBe(75);

    vi.stubEnv("VTON_ETA_DEFAULT_SECONDS", "90.6");
    expect((await getEta()).estimatedSeconds).toBe(91);
  });

  it("đã có eta gradio ghi lại thì trả eta thật kèm updatedAt, không dùng fallback", async function () {
    mockGetLatestVtonEta.mockReturnValue({
      etaSeconds: 42.4,
      updatedAt: "2026-12-26T00:00:00.000Z",
    });
    const payload = await getEta();
    expect(payload).toEqual({
      estimatedSeconds: 42.4,
      source: "gradio",
      updatedAt: "2026-12-26T00:00:00.000Z",
    });
  });
});
