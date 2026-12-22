import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { logError } from "./logger";

afterEach(function () {
  vi.restoreAllMocks();
});

function spyConsole() {
  return vi.spyOn(console, "error").mockImplementation(function () {});
}

describe("logError", function () {
  it("in dòng ai-backend [scope] message khi không có error", function () {
    const spy = spyConsole();
    logError("store-api", "boom");
    expect(spy).toHaveBeenCalledWith("ai-backend [store-api] boom");
  });

  it("in message kèm error.message khi error là Error", function () {
    const spy = spyConsole();
    logError("vton", "predict failed", new Error("connect refused"));
    expect(spy).toHaveBeenCalledWith(
      "ai-backend [vton] predict failed: connect refused",
    );
  });

  it("in cả chuỗi cause lồng nhau của Error", function () {
    const spy = spyConsole();
    logError("s3", "upload failed", new Error("outer", { cause: new Error("inner") }));
    expect(spy).toHaveBeenCalledWith(
      "ai-backend [s3] upload failed: outer; caused by inner",
    );
  });

  it("chuỗi hoá được giá trị ném không phải Error", function () {
    const spy = spyConsole();
    logError("llm", "stream failed", "plain string");
    expect(spy).toHaveBeenCalledWith("ai-backend [llm] stream failed: plain string");
  });

  it("cause tròn thì dừng ở giới hạn độ sâu thay vì stack overflow", function () {
    const spy = spyConsole();
    const a: Error & { cause?: unknown } = new Error("a");
    const b: Error & { cause?: unknown } = new Error("b");
    a.cause = b;
    b.cause = a;
    expect(function () {
      logError("http", "cyclic", a);
    }).not.toThrow();
    expect(String(spy.mock.calls[0]?.[0])).toContain("…");
  });
});
