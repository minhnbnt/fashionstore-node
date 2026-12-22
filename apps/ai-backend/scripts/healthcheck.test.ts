import { describe, expect, it } from "vite-plus/test";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";

const script = path.resolve(import.meta.dirname, "healthcheck.mjs");

interface HealthcheckRun {
  code: number;
  output: string;
}

function runScript(env: NodeJS.ProcessEnv): Promise<HealthcheckRun> {
  return new Promise(function (resolve) {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, ...env },
    });
    let output = "";
    child.stdout.on("data", function (chunk) {
      output += String(chunk);
    });
    child.stderr.on("data", function (chunk) {
      output += String(chunk);
    });
    child.on("error", function () {
      resolve({ code: -1, output });
    });
    child.on("close", function (code) {
      resolve({ code: code ?? -1, output });
    });
  });
}

function stubHealthServer(
  status: number,
  body: string,
): Promise<{ server: ReturnType<typeof createServer>; port: string }> {
  return new Promise(function (resolve) {
    const server = createServer(function (_req, res) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body);
    });
    server.listen(0, "127.0.0.1", function () {
      const address = server.address() as AddressInfo;
      resolve({ server, port: String(address.port) });
    });
  });
}

describe("scripts/healthcheck.mjs", function () {
  it("exit 0 khi /health trả 200 với status ok", async function () {
    const { server, port } = await stubHealthServer(
      200,
      JSON.stringify({ status: "ok", service: "ai-backend" }),
    );
    const result = await runScript({ PORT: port });
    server.close();
    expect(result.code).toBe(0);
  });

  it("exit 1 khi /health trả 200 nhưng body sai shape", async function () {
    const { server, port } = await stubHealthServer(200, JSON.stringify({ status: "not-ok" }));
    const result = await runScript({ PORT: port });
    server.close();
    expect(result.code).toBe(1);
  });

  it("exit 1 khi /health trả 5xx", async function () {
    const { server, port } = await stubHealthServer(
      500,
      JSON.stringify({ message: "internal server error" }),
    );
    const result = await runScript({ PORT: port });
    server.close();
    expect(result.code).toBe(1);
  });

  it("exit 1 khi không kết nối được server", async function () {
    const result = await runScript({ PORT: "1" });
    expect(result.code).toBe(1);
  });
});
