import cors from "cors";
import express from "express";

import { registerChatRoute } from "./lib/ai/chatRoute";
import { registerErrorMiddleware } from "./lib/http/errorHandler";
import { registerAuth } from "./lib/auth/registerAuth";
import { registerTryOnRoute } from "./lib/api/tryOnRoute";
import { registerTryOnEtaRoute } from "./lib/api/tryOnEtaRoute";

import { loadEnvFile } from "node:process";

try {
  loadEnvFile();
} catch {}

const app = express();

app.use(express.json());
app.use(cors({ origin: process.env.CORS_ORIGIN ?? "*" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "ai-backend" });
});

registerAuth(app);

registerChatRoute(app);

registerTryOnRoute(app);

registerTryOnEtaRoute(app);

registerErrorMiddleware(app);

const port = Number(process.env.PORT) || 3000;

app.listen(port, () => {
  console.log(`ai-backend listening on http://localhost:${port}`);
});
