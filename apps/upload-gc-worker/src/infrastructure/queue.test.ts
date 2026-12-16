import type { Pool } from "pg";
import { describe, expect, it, vi } from "vite-plus/test";

import { PgmqGcQueue } from "./queue";

function message(overrides: Record<string, unknown> = {}) {
  return {
    upload_id: "upload-1",
    s3_key: "images/a.jpg",
    ...overrides,
  };
}

function fakePool(...results: Array<{ rows: unknown[] }>) {
  const query = vi.fn();
  for (const result of results) {
    query.mockResolvedValueOnce(result);
  }
  query.mockResolvedValue({ rows: [] });
  return { pool: { query } as unknown as Pool, query };
}

describe("PgmqGcQueue", () => {
  it("map payload pgmq sang UploadGcMessage, giữ msgId bigint dạng string", async () => {
    const { pool } = fakePool({
      rows: [{ msg_id: "9007199254740993", read_ct: 2, message: message() }],
    });
    const queue = new PgmqGcQueue(pool, "upload_gc", 5, 1000);

    const messages = await queue.readBatch(10, 120);

    expect(messages).toEqual([
      { msgId: "9007199254740993", readCt: 2, uploadId: "upload-1", s3Key: "images/a.jpg" },
    ]);
  });

  it("message hỏng bị archive riêng, message tốt vẫn trả về", async () => {
    const { pool, query } = fakePool({
      rows: [
        { msg_id: "10", read_ct: 1, message: message({ s3_key: undefined }) },
        { msg_id: "11", read_ct: 1, message: message({ upload_id: "upload-2" }) },
      ],
    });
    const queue = new PgmqGcQueue(pool, "upload_gc", 5, 1000);

    const messages = await queue.readBatch(10, 120);

    expect(messages.map((item) => item.msgId)).toEqual(["11"]);
    expect(query).toHaveBeenCalledWith("SELECT pgmq.archive($1, $2)", ["upload_gc", "10"]);
  });

  it("long-poll hỏi lại mỗi interval rồi trả khi có message", async () => {
    const { pool } = fakePool(
      { rows: [] },
      { rows: [] },
      { rows: [{ msg_id: "12", read_ct: 1, message: message() }] },
    );
    const sleep = vi.fn().mockResolvedValue(undefined);
    const queue = new PgmqGcQueue(pool, "upload_gc", 5, 1000, sleep);

    const messages = await queue.readBatch(10, 120);

    expect(messages).toHaveLength(1);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it("delete gửi pgmq.delete để ack, archive gửi pgmq.archive", async () => {
    const { pool, query } = fakePool();
    const queue = new PgmqGcQueue(pool, "upload_gc", 5, 1000);

    await queue.delete("42");
    await queue.archive("43");

    expect(query).toHaveBeenCalledWith("SELECT pgmq.delete($1, $2)", ["upload_gc", "42"]);
    expect(query).toHaveBeenCalledWith("SELECT pgmq.archive($1, $2)", ["upload_gc", "43"]);
  });
});
