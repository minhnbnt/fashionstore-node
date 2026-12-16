import type { Settings } from "./config";
import { Database, PostgresUploadGcRepository } from "./infrastructure/db";
import { PgmqGcQueue } from "./infrastructure/queue";
import { S3ObjectStore } from "./infrastructure/s3";
import { UploadGcProcessor } from "./service/upload-gc";

export interface Container {
  db: Database;
  processor: UploadGcProcessor;
  close(): Promise<void>;
}

export function createContainer(settings: Settings): Container {
  const db = new Database(settings.databaseUrl);
  const objects = new S3ObjectStore(settings);
  const uploads = new PostgresUploadGcRepository(db);
  const queue = new PgmqGcQueue(
    db.connection,
    settings.queueName,
    settings.pollMaxSeconds,
    settings.pollIntervalMs,
  );
  const processor = new UploadGcProcessor(queue, objects, uploads, {
    maxAttempts: settings.maxAttempts,
    visibilityTimeoutS: settings.visibilityTimeoutS,
  });

  return {
    db,
    processor,
    close: async () => {
      await db.close();
    },
  };
}
