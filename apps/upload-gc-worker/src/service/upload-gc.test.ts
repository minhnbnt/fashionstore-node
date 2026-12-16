import { describe, expect, it, vi } from "vite-plus/test";

import type { GcQueue, ObjectStore, UploadGcMessage, UploadGcRepository } from "../types";
import { ReferencedError } from "../types";
import { UploadGcProcessor } from "./upload-gc";

const message: UploadGcMessage = {
  msgId: "7",
  readCt: 1,
  uploadId: "upload-1",
  s3Key: "images/a.jpg",
};

function fakeDeps() {
  const calls: string[] = [];
  const readBatch = vi.fn().mockResolvedValue([message]);
  const queueDelete = vi.fn().mockImplementation(async () => {
    calls.push("ack");
  });
  const queueArchive = vi.fn().mockImplementation(async () => {
    calls.push("archive");
  });
  const queue: GcQueue = { readBatch, delete: queueDelete, archive: queueArchive };
  const objectDelete = vi.fn().mockImplementation(async () => {
    calls.push("s3delete");
  });
  const objects: ObjectStore = { delete: objectDelete };
  const isReferenced = vi.fn().mockResolvedValue(false);
  const deleteRow = vi.fn().mockImplementation(async () => {
    calls.push("deleteRow");
  });
  const uploads: UploadGcRepository = { isReferenced, deleteRow };
  const processor = new UploadGcProcessor(queue, objects, uploads, {
    maxAttempts: 5,
    visibilityTimeoutS: 120,
  });
  return {
    calls,
    processor,
    readBatch,
    queueDelete,
    queueArchive,
    objectDelete,
    isReferenced,
    deleteRow,
  };
}

describe("UploadGcProcessor", () => {
  it("upload không được tham chiếu: xoá row rồi xoá S3 rồi ack, đúng thứ tự", async () => {
    const { calls, processor } = fakeDeps();

    expect(await processor.processBatch(10)).toBe(1);
    expect(calls).toEqual(["deleteRow", "s3delete", "ack"]);
  });

  it("upload còn được tham chiếu: chỉ ack, không xoá row lẫn object", async () => {
    const { calls, isReferenced, deleteRow, processor } = fakeDeps();
    isReferenced.mockResolvedValue(true);

    await processor.processBatch(10);

    expect(calls).toEqual(["ack"]);
    expect(deleteRow).not.toHaveBeenCalled();
  });

  it("deleteRow dính FK 23503 (vừa bị attach): coi như referenced, ack và không xoá S3", async () => {
    const { calls, deleteRow, objectDelete, processor } = fakeDeps();
    deleteRow.mockRejectedValue(new ReferencedError("upload still referenced"));

    await processor.processBatch(10);

    expect(calls).toEqual(["ack"]);
    expect(objectDelete).not.toHaveBeenCalled();
  });

  it("xoá S3 lỗi khi chưa chạm maxAttempts: không ack để message hiện lại sau VT", async () => {
    const { calls, queueDelete, queueArchive, objectDelete, processor } = fakeDeps();
    objectDelete.mockRejectedValue(new Error("gateway down"));

    await processor.processBatch(10);

    expect(calls).toEqual(["deleteRow"]);
    expect(queueDelete).not.toHaveBeenCalled();
    expect(queueArchive).not.toHaveBeenCalled();
  });

  it("retry vòng sau: row đã mất vẫn xoá được S3 nhờ s3_key trong message rồi ack", async () => {
    const { calls, queueDelete, objectDelete, processor } = fakeDeps();
    objectDelete.mockRejectedValueOnce(new Error("gateway down")).mockImplementation(async () => {
      calls.push("s3delete");
    });

    await processor.processBatch(10);
    await processor.processBatch(10);

    expect(calls).toEqual(["deleteRow", "deleteRow", "s3delete", "ack"]);
    expect(queueDelete).toHaveBeenCalledTimes(1);
  });

  it("lỗi lặp lại tới maxAttempts: archive message thay vì lặp vô hạn", async () => {
    const { calls, readBatch, queueDelete, queueArchive, objectDelete, processor } = fakeDeps();
    readBatch.mockResolvedValue([{ ...message, readCt: 5 }]);
    objectDelete.mockRejectedValue(new Error("gateway down"));

    await processor.processBatch(10);

    expect(queueArchive).toHaveBeenCalledWith("7");
    expect(queueDelete).not.toHaveBeenCalled();
    expect(calls).not.toContain("ack");
  });

  it("deleteRow lỗi thường (không phải FK): không xoá S3, không ack", async () => {
    const { calls, queueDelete, deleteRow, objectDelete, processor } = fakeDeps();
    deleteRow.mockRejectedValue(new Error("db gone"));

    await processor.processBatch(10);

    expect(objectDelete).not.toHaveBeenCalled();
    expect(queueDelete).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
});
