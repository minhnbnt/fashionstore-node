import { logError } from "../logger";

/** Giới hạn dung lượng ảnh tải từ URL ngoài — khớp giới hạn ảnh person của route (15MB). */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

const TIMEOUT_MS = 30_000;

/** Dấu hiệu nội bộ: body vượt giới hạn — đã log riêng ở điểm ném, catch ngoài không log đúp. */
class BodyTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BodyTooLargeError";
  }
}

/** Đọc body có giới hạn: chặn sớm theo content-length nếu server khai báo, và vẫn
 *  đọc theo stream có đếm để bắt trường hợp server khai báo sai hoặc không khai báo. */
async function readCappedBody(
  response: globalThis.Response,
  url: string,
  failureMessage: string,
): Promise<Blob> {
  const contentType = response.headers.get("content-type") ?? "";
  const body = response.body;
  if (body === null) {
    return new Blob([], { type: contentType });
  }
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of body as unknown as AsyncIterable<unknown>) {
      if (chunk instanceof Uint8Array === false) {
        continue;
      }
      total += chunk.byteLength;
      if (total > MAX_IMAGE_BYTES) {
        logError("image-fetch", `failed to download ${url}: body exceeds ${MAX_IMAGE_BYTES} bytes`);
        throw new BodyTooLargeError(failureMessage);
      }
      chunks.push(new Uint8Array(chunk));
    }
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      throw error;
    }
    logError("image-fetch", `failed to download ${url}: body read failed`, error);
    throw error;
  }
  return new Blob(chunks, { type: contentType });
}

/** Tải ảnh từ URL ngoài về Blob với timeout 30s và giới hạn 15MB. Mọi lỗi
 *  (mạng, timeout, status lạ, quá dung lượng) đều ném failureMessage của caller
 *  để message tới người dùng thống nhất, không lộ chi tiết lỗi nội bộ. */
export async function fetchImageBlob(url: string, failureMessage: string): Promise<Blob> {
  let response: globalThis.Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    logError("image-fetch", `failed to download ${url}`, error);
    throw new Error(failureMessage);
  }
  if (response.ok === false) {
    logError("image-fetch", `failed to download ${url}: status ${response.status}`);
    throw new Error(failureMessage);
  }
  const contentLength = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
    logError(
      "image-fetch",
      `failed to download ${url}: content-length ${contentLength} exceeds ${MAX_IMAGE_BYTES} bytes`,
    );
    throw new Error(failureMessage);
  }
  return readCappedBody(response, url, failureMessage);
}
