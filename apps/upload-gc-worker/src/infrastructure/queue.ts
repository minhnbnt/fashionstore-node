import type { Pool } from "pg";

import type { GcQueue, UploadGcMessage } from "../types";

type Sleep = (ms: number) => Promise<void>;

const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toMessage(row: Record<string, unknown>): UploadGcMessage | null {
  const message = row.message;
  if (!isRecord(message)) {
    return null;
  }
  const { upload_id, s3_key } = message;
  if (typeof upload_id !== "string" || typeof s3_key !== "string") {
    return null;
  }
  if (typeof row.msg_id !== "string" && typeof row.msg_id !== "number") {
    return null;
  }
  return {
    msgId: String(row.msg_id),
    readCt: Number(row.read_ct),
    uploadId: upload_id,
    s3Key: s3_key,
  };
}

export class PgmqGcQueue implements GcQueue {
  private readonly pool: Pool;
  private readonly queueName: string;
  private readonly pollMaxSeconds: number;
  private readonly pollIntervalMs: number;
  private readonly sleep: Sleep;

  constructor(
    pool: Pool,
    queueName: string,
    pollMaxSeconds: number,
    pollIntervalMs: number,
    sleep: Sleep = defaultSleep,
  ) {
    this.pool = pool;
    this.queueName = queueName;
    this.pollMaxSeconds = pollMaxSeconds;
    this.pollIntervalMs = pollIntervalMs;
    this.sleep = sleep;
  }

  async readBatch(qty: number, visibilityTimeoutS: number): Promise<UploadGcMessage[]> {
    const deadline = Date.now() + this.pollMaxSeconds * 1000;
    for (;;) {
      const { rows } = await this.pool.query(
        "SELECT msg_id, read_ct, message FROM pgmq.read($1, $2, $3)",
        [this.queueName, visibilityTimeoutS, qty],
      );
      const messages: UploadGcMessage[] = [];
      for (const row of rows) {
        const message = toMessage(row);
        if (message === null) {
          console.warn(`malformed message ${String(row.msg_id)}, archiving`);
          await this.pool.query("SELECT pgmq.archive($1, $2)", [
            this.queueName,
            String(row.msg_id),
          ]);
          continue;
        }
        messages.push(message);
      }
      if (messages.length > 0) {
        return messages;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return [];
      }
      await this.sleep(Math.min(this.pollIntervalMs, remaining));
    }
  }

  async delete(msgId: string): Promise<void> {
    await this.pool.query("SELECT pgmq.delete($1, $2)", [this.queueName, msgId]);
  }

  async archive(msgId: string): Promise<void> {
    await this.pool.query("SELECT pgmq.archive($1, $2)", [this.queueName, msgId]);
  }
}
