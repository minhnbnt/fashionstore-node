export interface UploadGcMessage {
  msgId: string;
  readCt: number;
  uploadId: string;
  s3Key: string;
}

export class StorageError extends Error {
  override name = "StorageError";
}

/** Ném ra khi xoá row upload bị FK chặn (23503): upload vừa được attach, coi như còn tham chiếu. */
export class ReferencedError extends Error {
  override name = "ReferencedError";
}

export interface GcQueue {
  readBatch(qty: number, visibilityTimeoutS: number): Promise<UploadGcMessage[]>;
  delete(msgId: string): Promise<void>;
  archive(msgId: string): Promise<void>;
}

export interface ObjectStore {
  delete(key: string): Promise<void>;
}

export interface UploadGcRepository {
  isReferenced(uploadId: string): Promise<boolean>;
  deleteRow(uploadId: string): Promise<void>;
}
