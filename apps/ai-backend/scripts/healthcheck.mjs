// HEALTHCHECK của container ai-backend: GET /health, ok thì exit 0, ngược lại exit 1.
// Dùng node fetch thay curl/wget vì image runtime (UBI nodejs) không cam kết có curl.
// HEALTHCHECK CMD gọi script này; pnpm --filter ai-backend healthcheck dùng ở local.
const port = process.env.PORT ?? "3000";
const url = `http://127.0.0.1:${port}/health`;

try {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (response.ok === false) {
    console.error(`healthcheck: ${url} trả HTTP ${response.status}`);
    process.exitCode = 1;
  } else {
    /** @type {unknown} */
    const body = await response.json();
    const ok =
      body !== null && typeof body === "object" && "status" in body && body.status === "ok";
    if (ok === false) {
      console.error(`healthcheck: ${url} trả body không mong muốn: ${JSON.stringify(body)}`);
      process.exitCode = 1;
    } else {
      const service =
        typeof body === "object" &&
        body !== null &&
        "service" in body &&
        typeof body.service === "string"
          ? body.service
          : "unknown";
      console.log(`healthcheck: ok (${service})`);
    }
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`healthcheck: ${url} không gọi được — ${message}`);
  process.exitCode = 1;
}
