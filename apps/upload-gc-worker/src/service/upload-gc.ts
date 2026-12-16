import {
  ReferencedError,
  type GcQueue,
  type ObjectStore,
  type UploadGcMessage,
  type UploadGcRepository,
} from "../types";

interface ProcessorOptions {
  maxAttempts: number;
  visibilityTimeoutS: number;
}

export class UploadGcProcessor {
  private readonly queue: GcQueue;
  private readonly objects: ObjectStore;
  private readonly uploads: UploadGcRepository;
  private readonly maxAttempts: number;
  private readonly visibilityTimeoutS: number;

  constructor(
    queue: GcQueue,
    objects: ObjectStore,
    uploads: UploadGcRepository,
    options: ProcessorOptions,
  ) {
    this.queue = queue;
    this.objects = objects;
    this.uploads = uploads;
    this.maxAttempts = options.maxAttempts;
    this.visibilityTimeoutS = options.visibilityTimeoutS;
  }

  async processBatch(batchSize: number): Promise<number> {
    const messages = await this.queue.readBatch(batchSize, this.visibilityTimeoutS);
    for (const message of messages) {
      try {
        await this.processOne(message);
      } catch (cause) {
        await this.handleFailure(message, cause);
      }
    }
    return messages.length;
  }

  private async processOne(message: UploadGcMessage): Promise<void> {
    if (await this.uploads.isReferenced(message.uploadId)) {
      console.info(
        `upload ${message.uploadId} (${message.s3Key}) still referenced, acking gc message ${message.msgId}`,
      );
      await this.queue.delete(message.msgId);
      return;
    }
    try {
      await this.uploads.deleteRow(message.uploadId);
    } catch (cause) {
      if (cause instanceof ReferencedError) {
        console.info(
          `upload ${message.uploadId} became referenced while deleting, acking gc message ${message.msgId}`,
        );
        await this.queue.delete(message.msgId);
        return;
      }
      throw cause;
    }
    await this.objects.delete(message.s3Key);
    console.info(`deleted orphan upload ${message.uploadId} (${message.s3Key})`);
    await this.queue.delete(message.msgId);
  }

  private async handleFailure(message: UploadGcMessage, cause: unknown): Promise<void> {
    if (message.readCt >= this.maxAttempts) {
      console.error(
        `gc message ${message.msgId} upload ${message.uploadId} failed ${message.readCt} times, archiving: ${String(cause)}`,
      );
      await this.queue.archive(message.msgId);
      return;
    }
    console.warn(
      `gc message ${message.msgId} upload ${message.uploadId} failed (attempt ${message.readCt}/${this.maxAttempts}), will retry: ${String(cause)}`,
    );
  }
}
