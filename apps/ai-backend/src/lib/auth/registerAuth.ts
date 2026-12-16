import { auth } from "express-oauth2-jwt-bearer";

import type { Express } from "express";

export interface AuthConfig {
  issuerBaseURL: string;
  audience: string;
}

/**
 * GOTRUE_URL rỗng → null (tắt xác thực). Có URL mà thiếu GOTRUE_JWT_AUD → throw
 * để server fail ngay lúc khởi động thay vì chạy với audience đoán mò.
 */
export function resolveAuthConfig(env: NodeJS.ProcessEnv): AuthConfig | null {
  const issuerBaseURL = env.GOTRUE_URL;
  if (issuerBaseURL === undefined || issuerBaseURL === "") {
    return null;
  }

  const audience = env.GOTRUE_JWT_AUD;
  if (audience === undefined || audience === "") {
    throw new Error("GOTRUE_JWT_AUD is required when GOTRUE_URL is set");
  }

  return { issuerBaseURL, audience };
}

/** Chỉ gắn middleware auth khi có GOTRUE_URL; để rỗng = tắt xác thực cho /api. */
export function registerAuth(app: Express): void {
  const config = resolveAuthConfig(process.env);
  if (config === null) {
    console.warn("ai-backend: GOTRUE_URL rỗng — tắt xác thực JWT cho /api");
    return;
  }

  app.use("/api", auth(config));
}
