import { describe, expect, it } from "vite-plus/test";

import { resolveAuthConfig } from "./registerAuth";

describe("resolveAuthConfig", function () {
  it("tắt auth khi GOTRUE_URL rỗng", function () {
    expect(resolveAuthConfig({ GOTRUE_URL: "" })).toBeNull();
  });

  it("tắt auth khi không có GOTRUE_URL", function () {
    expect(resolveAuthConfig({})).toBeNull();
  });

  it("trả config khi có GOTRUE_URL và GOTRUE_JWT_AUD", function () {
    expect(
      resolveAuthConfig({
        GOTRUE_URL: "http://localhost:9999",
        GOTRUE_JWT_AUD: "authenticated",
      }),
    ).toEqual({ issuerBaseURL: "http://localhost:9999", audience: "authenticated" });
  });

  it("throw khi có GOTRUE_URL nhưng thiếu GOTRUE_JWT_AUD", function () {
    expect(function () {
      resolveAuthConfig({ GOTRUE_URL: "http://localhost:9999" });
    }).toThrow("GOTRUE_JWT_AUD is required when GOTRUE_URL is set");
  });
});
