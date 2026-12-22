import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import express from "express";
import type { AddressInfo } from "node:net";

import { UnauthorizedError } from "express-oauth2-jwt-bearer";

import { registerErrorMiddleware } from "./errorHandler";

function makeApp(boom: () => never) {
  const app = express();
  app.get("/boom", function () {
    boom();
  });
  app.get("/unauth", function (_req, _res, next) {
    next(new UnauthorizedError("bad token"));
  });
  registerErrorMiddleware(app);
  return app;
}

let server: ReturnType<ReturnType<typeof express>["listen"]> | null = null;
let baseUrl = "";

beforeEach(async function () {
  const currentServer = makeApp(function (): never {
    throw new Error("boom");
  }).listen(0);
  server = currentServer;
  await new Promise(function (resolve) {
    currentServer.once("listening", resolve);
  });
  const address = currentServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async function () {
  vi.restoreAllMocks();
  await new Promise(function (resolve) {
    if (server !== null) {
      server.closeAllConnections();
      server.close(() => resolve(null));
    } else {
      resolve(null);
    }
  });
  server = null;
});

describe("registerErrorMiddleware", function () {
  it("lỗi không xử lý được thì log scope http rồi trả 500 chung", async function () {
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});

    const response = await fetch(`${baseUrl}/boom`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "internal server error" });
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("[http]");
    expect(line).toContain("boom");
  });

  it("UnauthorizedError thì trả 401 với message gốc và không log", async function () {
    const spy = vi.spyOn(console, "error").mockImplementation(function () {});

    const response = await fetch(`${baseUrl}/unauth`);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ message: "bad token" });
    expect(spy).not.toHaveBeenCalled();
  });
});
