import { tool } from "ai";
import { z } from "zod";

import { logError } from "../../logger";
import { fetchImageBlob } from "../../net/fetchImageBlob";
import { uploadImage } from "../../storage/s3";

export const DEFAULT_VTON_API_URL = "http://localhost:10200";

const FAILED_MESSAGE = "Tạo ảnh thử đồ thất bại, vui lòng thử lại sau.";

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

function resolveVtonApiUrl(): string {
  const configured = process.env.VTON_API_URL?.trim();
  if (configured) {
    return configured;
  }
  return DEFAULT_VTON_API_URL;
}

/** Option xác thực server-to-server với model server: có VTON_API_KEY thì client
 *  gửi Authorization: Bearer ở mọi request; thiếu thì kết nối không token để dev
 *  chưa bật auth phía model server vẫn chạy được. */
function resolveVtonAuthOptions(): { token?: `hf_${string}` } {
  const key = process.env.VTON_API_KEY?.trim();
  const options: { token?: `hf_${string}` } = {};
  if (key) {
    // @gradio/client ràng buộc token dạng `hf_...` chỉ ở cấp type; runtime gửi
    // nguyên văn giá trị còn server model so sánh exact — key tự đặt nên cast.
    options.token = key as `hf_${string}`;
  }
  return options;
}

export function blobToImageFile(blob: Blob, baseName: string): File {
  const mime = blob.type || "image/png";
  const normalizedMime = mime.split(";")[0].trim().toLowerCase();
  const ext = MIME_TO_EXT[normalizedMime] ?? "png";
  return new File([blob], `${baseName}.${ext}`, { type: mime });
}

function httpImage(message: string) {
  return z
    .url()
    .refine(
      function (value) {
        return value.startsWith("http://") || value.startsWith("https://");
      },
      { message: "Chỉ nhận link ảnh http(s)." },
    )
    .describe(message);
}

export const tryOnInputSchema = z.object({
  personImageUrl: httpImage("Link ảnh khách đính kèm, lấy từ ngữ cảnh hệ thống"),
  garmentImageUrl: httpImage(
    "Link ảnh garment thử đồ của sản phẩm, lấy từ getProductDetail (garmentUrl) hoặc ảnh trang phục khách cung cấp",
  ),
  prompt: z
    .string()
    .min(1)
    .max(350)
    .describe(
      "Câu lệnh trực tiếp HOÀN CHỈNH bằng TIẾNG ANH gửi thẳng cho model, viết theo ĐÚNG mẫu cố định: 'Replace the clothes in the first picture with the <mô tả trang phục vài từ> in the second picture.' — chỉ điền mô tả trang phục, không diễn đạt lại câu, KHÔNG tự thêm mệnh đề giữ nền/giày/chân. Chỉ khi khách yêu cầu đích danh (vd giữ quần jean, thêm giày) mới nối MỘT câu ngắn ở CUỐI, ví dụ 'Keep their own jeans.' Ví dụ hoàn chỉnh: 'Replace the clothes in the first picture with the black long-sleeve blazer in the second picture.'",
    ),
});

export type TryOnToolInput = z.infer<typeof tryOnInputSchema>;

export interface TryOnToolOutput {
  image: {
    key: string;
    url: string;
  };
}

/** Eta gần nhất (giây) mà gradio client báo qua status event của /process_images —
 *  GET /api/try-on/eta đọc để trả thời gian dự kiến. Chưa lần chạy nào thì null. */
export interface VtonEtaReading {
  etaSeconds: number;
  updatedAt: string;
}

let latestVtonEta: VtonEtaReading | null = null;

export function getLatestVtonEta(): VtonEtaReading | null {
  return latestVtonEta;
}

function recordVtonEta(seconds: number): void {
  latestVtonEta = { etaSeconds: seconds, updatedAt: new Date().toISOString() };
}

/** Gradio đôi khi chỉ trả path file cục bộ thay vì url hoàn chỉnh. */
function gradioPathToUrl(rawPath: string, baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "") + "/gradio_api/file=" + rawPath.replace(/^\/+/, "");
}

function extractUrlFromItem(item: unknown, baseUrl: string): string | null {
  if (typeof item === "string") {
    if (item !== "") {
      return item;
    }
    return null;
  }
  if (item === null || typeof item !== "object") {
    return null;
  }
  const record = item as { url?: unknown; path?: unknown; image?: unknown };
  if (typeof record.url === "string" && record.url !== "") {
    return record.url;
  }
  if (typeof record.path === "string" && record.path.trim() !== "") {
    return gradioPathToUrl(record.path.trim(), baseUrl);
  }
  if (record.image !== null && typeof record.image === "object") {
    const image = record.image as { url?: unknown; path?: unknown };
    if (typeof image.url === "string" && image.url !== "") {
      return image.url;
    }
    if (typeof image.path === "string" && image.path.trim() !== "") {
      return gradioPathToUrl(image.path.trim(), baseUrl);
    }
  }
  return null;
}

/** Kết quả Gradio trả về dạng dữ liệu lạ, hoặc thiếu url thì coi như tạo ảnh thất bại. */
function extractResultUrl(data: unknown, baseUrl: string): string {
  if (Array.isArray(data) === false || data.length === 0) {
    throw new Error(FAILED_MESSAGE);
  }
  const first = (data as unknown[])[0];
  let candidate: unknown = first;
  if (Array.isArray(first)) {
    candidate = first[0];
  }
  const url = extractUrlFromItem(candidate, baseUrl);
  if (url !== null) {
    return url;
  }
  throw new Error(FAILED_MESSAGE);
}

/** Lõi tạo ảnh thử đồ: gửi 2 File (ảnh người trước, ảnh trang phục sau) kèm prompt
 *  trực tiếp tới server vton Gradio rồi upload ảnh kết quả lên S3. Prompt là câu
 *  lệnh hoàn chỉnh, server dùng nguyên văn — không ghép template. Route POST
 *  /api/try-on tự ghép prompt theo mode + chỉ dẫn thêm của khách; tool chat nhận
 *  prompt do model soạn. Trong lúc chạy, eta từ status event của gradio được ghi
 *  lại cho route GET /api/try-on/eta. */
export async function createTryOnImage(
  personFile: File,
  garmentFile: File,
  prompt: string,
): Promise<TryOnToolOutput> {
  const { Client } = await import("@gradio/client");
  let resultUrl: string;
  try {
    const app = await Client.connect(resolveVtonApiUrl(), resolveVtonAuthOptions());
    // submit thay vì predict: predict() nội bộ cũng chạy submit(all_events) nhưng
    // vứt status event — eta chỉ nằm ở đó. Hành vi kết quả/error giữ y hệt predict.
    const submission = app.submit(
      "/process_images",
      {
        image_paths: [personFile, garmentFile],
        prompt,
      },
      null,
      null,
      true,
    );
    let resultData: unknown;
    for await (const message of submission) {
      if (message.type === "status") {
        if (typeof message.eta === "number") {
          recordVtonEta(message.eta);
        }
        if (message.stage === "error") {
          // Y hệt predict(): ném message gốc từ status, catch phía dưới đổi
          // thành FAILED_MESSAGE để không lộ chi tiết server ra ngoài.
          const detail =
            typeof message.message === "string"
              ? message.message
              : (message.message && JSON.stringify(message.message)) || undefined;
          throw new Error(detail || "gradio job failed");
        }
      }
      if (message.type === "data") {
        resultData = message.data;
      }
    }
    resultUrl = extractResultUrl(resultData, resolveVtonApiUrl());
  } catch (error) {
    logError("vton", `predict on ${resolveVtonApiUrl()} failed`, error);
    throw new Error(FAILED_MESSAGE);
  }

  const resultBlob = await fetchImageBlob(
    resultUrl,
    "Không tải được ảnh kết quả thử đồ, vui lòng thử lại sau.",
  );
  let uploaded: Awaited<ReturnType<typeof uploadImage>>;
  try {
    const buffer = Buffer.from(await resultBlob.arrayBuffer());
    uploaded = await uploadImage(buffer, resultBlob.type || "image/png");
  } catch (error) {
    // Lỗi SDK S3 (endpoint, bucket, credential) không được lộ ra ngoài client.
    logError("s3", "upload tryon image failed", error);
    throw new Error(FAILED_MESSAGE);
  }
  return { image: { key: uploaded.key, url: uploaded.url } };
}

/** Tool tạo ảnh thử đồ ảo qua server vton-ai local (Gradio API): ghép ảnh khách đính kèm
 *  (gửi trước) với ảnh trang phục của sản phẩm (gửi sau). prompt là câu lệnh trực tiếp
 *  hoàn chỉnh bằng TIẾNG ANH theo đúng mẫu "Replace..." nêu trong schema — model tự điền
 *  mô tả trang phục từ thông tin sản phẩm/ảnh đã xem qua readImage, không tự thêm mệnh đề
 *  giữ nền/giày; ý muốn riêng của khách (nếu có) là một câu ngắn ở cuối. Tool chỉ tạo và
 *  lưu ảnh, khách không thấy gì — muốn hiện kết quả thì model gọi tiếp showImage. */
export function createTryOnTool() {
  return tool({
    description:
      "Tạo ảnh thử đồ ảo qua vton-ai: ghép ảnh khách đính kèm (gửi trước) với ảnh trang phục của sản phẩm (gửi sau). prompt là câu lệnh trực tiếp hoàn chỉnh bằng TIẾNG ANH viết theo đúng mẫu cố định nêu trong mô tả schema (chỉ điền mô tả trang phục vài từ). Tool chỉ tạo và lưu ảnh, khách không thấy gì; sau khi tạo xong cần gọi showImage để hiện ảnh kết quả cho khách.",
    inputSchema: tryOnInputSchema,
    execute: async function (input): Promise<TryOnToolOutput> {
      const personBlob = await fetchImageBlob(
        input.personImageUrl,
        "Không tải được ảnh khách đính kèm, vui lòng thử lại sau.",
      );
      const garmentBlob = await fetchImageBlob(
        input.garmentImageUrl,
        "Không tải được ảnh sản phẩm, vui lòng thử lại sau.",
      );

      const personFile = blobToImageFile(personBlob, "person");
      const garmentFile = blobToImageFile(garmentBlob, "garment");
      return createTryOnImage(personFile, garmentFile, input.prompt);
    },
  });
}
