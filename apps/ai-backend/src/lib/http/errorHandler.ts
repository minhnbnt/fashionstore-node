import type { Express, NextFunction, Request, Response } from "express";
import { UnauthorizedError } from "express-oauth2-jwt-bearer";

import { logError } from "../logger";

/** Middleware lỗi cuối của app: 401 JWT đi thẳng, còn lại log rồi trả 500 chung. */
export function registerErrorMiddleware(app: Express): void {
  app.use(function (err: unknown, _req: Request, res: Response, _next: NextFunction) {
    if (err instanceof UnauthorizedError) {
      res.status(err.status).set(err.headers).json({ message: err.message });
      return;
    }
    logError("http", "unhandled request error", err);
    res.status(500).json({ message: "internal server error" });
  });
}
