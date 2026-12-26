import type { Express } from "express";

import { getLatestVtonEta } from "../ai/tools/tryOn";

/** Fallback trước lần try-on đầu tiên (chưa có eta nào gradio client ghi lại). */
export const DEFAULT_VTON_ETA_SECONDS = 75;

/** VTON_ETA_DEFAULT_SECONDS — số giây dự kiến fallback; chữ/âm/0 thì dùng mặc định. */
export function resolveVtonEtaDefaultSeconds(): number {
  const parsed = Number(process.env.VTON_ETA_DEFAULT_SECONDS);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.round(parsed);
  }
  return DEFAULT_VTON_ETA_SECONDS;
}

/** Đăng ký GET /api/try-on/eta: trả thời gian dự kiến tạo ảnh thử đồ (giây) cho
 *  frontend hiển thị ngay khi khách bấm nút. Ưu tiên eta gần nhất mà gradio client
 *  báo qua status event (source "gradio"); chưa có lần chạy nào thì fallback env
 *  (source "fallback"). KHÔNG tự kiểm tra Authorization: middleware /api (nếu bật)
 *  đã xác thực, cùng cơ chế với POST /api/try-on. */
export function registerTryOnEtaRoute(app: Express): void {
  app.get("/api/try-on/eta", function (_req, res) {
    const recorded = getLatestVtonEta();
    if (recorded !== null) {
      res.status(200).json({
        estimatedSeconds: recorded.etaSeconds,
        source: "gradio",
        updatedAt: recorded.updatedAt,
      });
      return;
    }
    res.status(200).json({
      estimatedSeconds: resolveVtonEtaDefaultSeconds(),
      source: "fallback",
      updatedAt: null,
    });
  });
}
