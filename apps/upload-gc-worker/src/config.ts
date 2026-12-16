import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().default("postgresql://postgres:postgres@localhost:5432/fashionstore"),
  S3_ENDPOINT_URL: z.string().default("http://localhost:9000"),
  S3_BUCKET: z.string().default("fashionstore"),
  S3_ACCESS_KEY: z.string().default("fashionstore"),
  S3_SECRET_KEY: z.string().default("passwordpassword"),
  S3_REGION: z.string().default("us-east-1"),
  QUEUE_NAME: z.string().default("upload_gc"),
  GC_BATCH_SIZE: z.coerce.number().int().positive().default(10),
  MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  VISIBILITY_TIMEOUT_S: z.coerce.number().int().positive().default(120),
  POLL_MAX_SECONDS: z.coerce.number().int().nonnegative().default(5),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
});

export interface Settings {
  databaseUrl: string;
  s3EndpointUrl: string;
  s3Bucket: string;
  s3AccessKey: string;
  s3SecretKey: string;
  s3Region: string;
  queueName: string;
  gcBatchSize: number;
  maxAttempts: number;
  visibilityTimeoutS: number;
  pollMaxSeconds: number;
  pollIntervalMs: number;
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const values = schema.parse(env);
  return {
    databaseUrl: values.DATABASE_URL,
    s3EndpointUrl: values.S3_ENDPOINT_URL,
    s3Bucket: values.S3_BUCKET,
    s3AccessKey: values.S3_ACCESS_KEY,
    s3SecretKey: values.S3_SECRET_KEY,
    s3Region: values.S3_REGION,
    queueName: values.QUEUE_NAME,
    gcBatchSize: values.GC_BATCH_SIZE,
    maxAttempts: values.MAX_ATTEMPTS,
    visibilityTimeoutS: values.VISIBILITY_TIMEOUT_S,
    pollMaxSeconds: values.POLL_MAX_SECONDS,
    pollIntervalMs: values.POLL_INTERVAL_MS,
  };
}
