import { DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";

import type { Settings } from "../config";
import { StorageError, type ObjectStore } from "../types";

function isMissingObject(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) {
    return false;
  }
  if ("name" in cause && (cause.name === "NoSuchKey" || cause.name === "NotFound")) {
    return true;
  }
  if ("$metadata" in cause) {
    const metadata = cause.$metadata as { httpStatusCode?: number } | undefined;
    return metadata?.httpStatusCode === 404;
  }
  return false;
}

export class S3ObjectStore implements ObjectStore {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(settings: Settings) {
    this.client = new S3Client({
      endpoint: settings.s3EndpointUrl,
      region: settings.s3Region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: settings.s3AccessKey,
        secretAccessKey: settings.s3SecretKey,
      },
    });
    this.bucket = settings.s3Bucket;
  }

  async delete(key: string): Promise<void> {
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (cause) {
      // Vòng GC thứ hai (message do trigger AFTER DELETE sinh ra) có thể gặp object
      // đã bị xoá: DeleteObject là idempotent, coi missing là xong, không retry vô ích.
      if (isMissingObject(cause)) {
        return;
      }
      throw new StorageError(`S3 delete failed for ${key}: ${String(cause)}`);
    }
  }
}
