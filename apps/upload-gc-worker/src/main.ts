import { loadSettings } from "./config";
import { createContainer } from "./container";
import type { UploadGcProcessor } from "./service/upload-gc";

export interface Worker {
  runOnce(): Promise<number>;
  runForever(stop: () => boolean): Promise<void>;
}

type Sleep = (ms: number) => Promise<void>;

export function createWorker(
  processor: UploadGcProcessor,
  batchSize: number,
  options: { errorBackoffMs?: number; sleep?: Sleep } = {},
): Worker {
  const backoff = options.errorBackoffMs ?? 1000;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  return {
    runOnce: () => processor.processBatch(batchSize),
    runForever: async (stop) => {
      while (!stop()) {
        try {
          const processed = await processor.processBatch(batchSize);
          if (processed > 0) {
            console.info(`batch processed: ${processed} gc message(s)`);
          }
        } catch (cause) {
          console.error(`batch failed, backing off: ${String(cause)}`);
          await sleep(backoff);
        }
      }
    },
  };
}

export async function main(): Promise<void> {
  const settings = loadSettings();
  const container = createContainer(settings);

  let stopping = false;
  const requestStop = () => {
    stopping = true;
  };
  process.on("SIGTERM", requestStop);
  process.on("SIGINT", requestStop);

  console.info(
    "upload gc worker starting: queue=%s batch_size=%d",
    settings.queueName,
    settings.gcBatchSize,
  );

  try {
    await createWorker(container.processor, settings.gcBatchSize).runForever(() => stopping);
  } finally {
    process.off("SIGTERM", requestStop);
    process.off("SIGINT", requestStop);
    await container.close();
  }
}

if (import.meta.main) {
  void main();
}
