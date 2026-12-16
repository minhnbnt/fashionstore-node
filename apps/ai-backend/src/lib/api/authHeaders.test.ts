import { describe, expect, it } from "vite-plus/test";

import { authHeaders } from "./authHeaders";

describe("authHeaders", function () {
  it("bỏ hẳn header khi không có token", function () {
    expect(authHeaders(undefined)).toStrictEqual({});
  });

  it("gắn Authorization khi có token", function () {
    expect(authHeaders("Bearer t-1")).toStrictEqual({ authorization: "Bearer t-1" });
  });
});
