import type { Settings } from "../config";

import { ImageStoreError, type ImageStore } from "../types";

const GET_TIMEOUT_MS = 30_000;

export class S3ImageStore implements ImageStore {
  private readonly baseUrl: string;

  constructor(settings: Settings) {
    // Bucket đọc công khai qua proxy (cùng đường client browser GET ảnh),
    // path-style <endpoint>/<bucket>/<key>. Không ký SigV4: proxy phía server
    // rewrite Host sang upstream nên chữ ký client không bao giờ khớp, còn GET
    // nặc danh thì server không có gì để xác thực.
    this.baseUrl = `${settings.s3EndpointUrl.replace(/\/+$/, "")}/${settings.s3Bucket}`;
  }

  async get(key: string): Promise<Buffer> {
    try {
      const response = await fetch(`${this.baseUrl}/${key}`, {
        signal: AbortSignal.timeout(GET_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new ImageStoreError(`S3 get failed for ${key}: HTTP ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (cause) {
      if (cause instanceof ImageStoreError) {
        throw cause;
      }
      throw new ImageStoreError(`S3 get failed for ${key}: ${String(cause)}`);
    }
  }
}
