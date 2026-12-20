import { decodeImage } from "../infrastructure/image";
import {
  InvalidImageError,
  MODEL_NAME,
  type DecodedImage,
  type EmbeddingModel,
  ImageStoreError,
  type ImageStore,
  type JobQueue,
  type ProductImageRepository,
  type QueuedJob,
} from "../types";

interface ProcessorOptions {
  maxAttempts?: number;
  visibilityTimeoutS?: number;
}

const PREPARE_CONCURRENCY = 8;

// Worker-pool: chạy fn đồng thời tối đa `limit` item, giữ nguyên thứ tự kết quả
// (kết quả[i] tương ứng items[i] — vector ghép đúng ảnh khi model trả theo mảng).
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export class EmbeddingJobProcessor {
  private readonly jobs: JobQueue;
  private readonly images: ImageStore;
  private readonly model: EmbeddingModel;
  private readonly repository: ProductImageRepository;
  private readonly maxAttempts: number;
  private readonly visibilityTimeoutS: number;

  constructor(
    jobs: JobQueue,
    images: ImageStore,
    model: EmbeddingModel,
    repository: ProductImageRepository,
    options: ProcessorOptions = {},
  ) {
    this.jobs = jobs;
    this.images = images;
    this.model = model;
    this.repository = repository;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.visibilityTimeoutS = options.visibilityTimeoutS ?? 60;
  }

  async processBatch(batchSize: number): Promise<number> {
    const jobs = await this.jobs.readBatch(batchSize, this.visibilityTimeoutS);
    if (jobs.length === 0) {
      return 0;
    }

    const prepared = await mapLimit(jobs, PREPARE_CONCURRENCY, (job) => this.prepare(job));
    const ready = prepared
      .filter((entry): entry is { job: QueuedJob; image: DecodedImage } => entry.image !== null)
      .map((entry) => [entry.job, entry.image] as [QueuedJob, DecodedImage]);

    if (ready.length > 0) {
      let vectors: Float32Array[];
      try {
        vectors = await this.model.embedImages(ready.map(([, image]) => image));
      } catch (cause) {
        const reason = String(cause);
        console.error(`model failed for ${ready.length} image(s): ${reason}`);
        await this.failPending(
          ready.map(([job]) => job),
          `model failed: ${reason}`,
        );
        return jobs.length;
      }
      if (vectors.length !== ready.length) {
        throw new Error(`model returned ${vectors.length} vectors for ${ready.length} images`);
      }
      for (let i = 0; i < ready.length; i += 1) {
        const [job] = ready[i];
        if (!(await this.repository.upsertEmbedding(job, vectors[i], MODEL_NAME))) {
          console.info(`job ${job.msgId}: stale at write time, dropped`);
        }
        await this.jobs.archive(job);
      }
      console.info(`embedded ${ready.length} image(s)`);
    }
    return jobs.length;
  }

  // Chuẩn bị từng job: kiểm tra row còn sống + đúng upload, fetch + decode ảnh.
  // Side effect (archive/setEmbedError) giữ nguyên ngữ nghĩa cũ, chỉ chạy song song.
  private async prepare(job: QueuedJob): Promise<{ job: QueuedJob; image: DecodedImage | null }> {
    const current = await this.repository.getImage(job.productImageId);
    if (current === null) {
      console.info(`job ${job.msgId}: image row is gone, archiving`);
      await this.jobs.archive(job);
      return { job, image: null };
    }
    if (current.uploadId !== job.uploadId) {
      console.info(`job ${job.msgId}: image was replaced, archiving stale job`);
      await this.jobs.archive(job);
      return { job, image: null };
    }

    const image = await this.openImage(job);
    if (image !== null) {
      return { job, image };
    }
    if (job.readCt < this.maxAttempts) {
      return { job, image: null };
    }
    const error = `embedding failed after ${job.readCt} attempts: image missing or undecodable`;
    await this.repository.setEmbedError(job, error);
    await this.jobs.archive(job);
    console.warn(`job ${job.msgId} failed permanently: ${error}`);
    return { job, image: null };
  }

  private async failPending(jobs: QueuedJob[], reason: string): Promise<void> {
    for (const job of jobs) {
      if (job.readCt < this.maxAttempts) {
        continue;
      }
      const error = `embedding failed after ${job.readCt} attempts: ${reason}`;
      await this.repository.setEmbedError(job, error);
      await this.jobs.archive(job);
      console.warn(`job ${job.msgId} failed permanently: ${error}`);
    }
  }

  private async openImage(job: QueuedJob): Promise<DecodedImage | null> {
    try {
      const data = await this.images.get(job.s3Key);
      return await decodeImage(data);
    } catch (cause: unknown) {
      if (cause instanceof InvalidImageError || cause instanceof ImageStoreError) {
        console.warn(`job ${job.msgId}: cannot open ${job.s3Key}: ${String(cause)}`);
        return null;
      }
      throw cause;
    }
  }
}
