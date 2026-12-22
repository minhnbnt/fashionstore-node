import type { Express, NextFunction, Request, Response as ExpressResponse } from "express";
import multer from "multer";
import { z } from "zod";

import { blobToImageFile, createTryOnImage } from "../ai/tools/tryOn";
import { fetchImageBlob } from "../net/fetchImageBlob";

export type TryOnMode = "top" | "bottom" | "full";

const GARMENT_FETCH_FAILED_MESSAGE = "Không tải được ảnh sản phẩm, vui lòng thử lại sau.";
const TRYON_FAILED_MESSAGE = "Tạo ảnh thử đồ thất bại, vui lòng thử lại sau.";
const PERSON_UPLOAD_DEFAULT_MESSAGE = "Ảnh người dùng không hợp lệ, vui lòng thử lại với ảnh khác.";

/** Message 502 an toàn để trả thẳng cho client — chỉ dùng cho các lỗi sinh tại
 *  đây hoặc được bọc tiếng Việt sẵn ở lõi createTryOnImage. Lỗi khác (SDK S3,
 *  kết nối nội bộ...) phải đổi về message chung, tránh lộ topology. */
const SAFE_UPSTREAM_MESSAGES = new Set([
  TRYON_FAILED_MESSAGE,
  GARMENT_FETCH_FAILED_MESSAGE,
  "Không tải được ảnh kết quả thử đồ, vui lòng thử lại sau.",
]);

/** Prompt sinh sẵn cho đường gọi trực tiếp (trang /try-on): ảnh 1 là người,
 *  ảnh 2 là trang phục. Chốt rõ chi tiết nhỏ để model không tự sáng tạo lung tung. */
export const MODE_PROMPTS: Record<TryOnMode, string> = {
  top: "Replace the top worn by the person in the first image with the garment shown in the second image. Match the garment's design details exactly: sleeve length (long or short), neckline, collar, buttons, hem length, prints and colour. Keep the person's pose, face, hair, skin tone and the trousers or skirt they are wearing, and keep the background and lighting unchanged.",
  bottom:
    "Replace the bottom wear worn by the person in the first image with the garment shown in the second image. Match the garment's design details exactly: length, waistline, pleats, pockets, prints and colour. Keep the person's pose, face, hair, skin tone and the top they are wearing, and keep the background and lighting unchanged.",
  full: "Replace the entire outfit of the person in the first image with the garment shown in the second image. Match the garment's design details exactly: sleeve length (long or short), neckline, hem length, buttons, prints and colour. Keep the person's pose, face, hair, skin tone and footwear, and keep the background and lighting unchanged.",
};

const MAX_PERSON_IMAGE_BYTES = 15 * 1024 * 1024;

const tryOnRouteInputSchema = z.object({
  garmentUrl: z.url().refine(
    function (value) {
      return value.startsWith("http://") || value.startsWith("https://");
    },
    { message: "garmentUrl chỉ nhận link ảnh http(s)." },
  ),
  mode: z.enum(["top", "bottom", "full"]),
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PERSON_IMAGE_BYTES },
  fileFilter: function (_req, file, callback) {
    if (file.mimetype.split(";")[0].trim().toLowerCase().startsWith("image/") === false) {
      callback(new Error("File person phải là ảnh."));
      return;
    }
    callback(null, true);
  },
});

/** Multer ném MulterError với message gốc tiếng Anh ("File too large", "Unexpected field")
 *  — map sang tiếng Việt; lỗi khác (fileFilter) đã là tiếng Việt thì giữ nguyên. */
function personUploadErrorMessage(error: unknown): string {
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return "Ảnh vượt quá 15MB, vui lòng chọn ảnh nhỏ hơn.";
    }
    if (error.code === "LIMIT_UNEXPECTED_FILE") {
      return "Trường upload không hợp lệ, chỉ chấp nhận ảnh ở field 'person'.";
    }
    return PERSON_UPLOAD_DEFAULT_MESSAGE;
  }
  if (error instanceof Error && error.message !== "") {
    return error.message;
  }
  return PERSON_UPLOAD_DEFAULT_MESSAGE;
}

async function fetchGarmentFile(garmentUrl: string): Promise<File> {
  const blob = await fetchImageBlob(garmentUrl, GARMENT_FETCH_FAILED_MESSAGE);
  return blobToImageFile(blob, "garment");
}

/** Đọc field string từ req.body (multer gắn text fields vào đây) mà không đụng vào `any`. */
function readBodyField(source: unknown, field: string): unknown {
  if (source !== null && typeof source === "object" && field in source) {
    return (source as Record<string, unknown>)[field];
  }
  return undefined;
}

/** Đăng ký POST /api/try-on. KHÔNG tự kiểm tra Authorization: middleware /api (nếu bật)
 *  đã xác thực, cùng cơ chế với /api/chat. Input multipart: person (File ảnh),
 *  garmentUrl (http(s)), mode (top|bottom|full). Trả { image: { key, url } } ảnh S3. */
export function registerTryOnRoute(app: Express): void {
  app.post(
    "/api/try-on",
    function (req: Request, res: ExpressResponse, next: NextFunction) {
      upload.single("person")(req, res, function (error: unknown) {
        if (error !== null && error !== undefined) {
          res.status(400).json({ message: personUploadErrorMessage(error) });
          return;
        }
        next();
      });
    },
    async function (req: Request, res: ExpressResponse) {
      const personUpload = req.file;
      if (personUpload === undefined) {
        res.status(400).json({ message: "Thiếu file ảnh người dùng (field 'person')." });
        return;
      }

      const parsed = tryOnRouteInputSchema.safeParse({
        garmentUrl: readBodyField(req.body, "garmentUrl"),
        mode: readBodyField(req.body, "mode"),
      });
      if (parsed.success === false) {
        res
          .status(400)
          .json({ message: "garmentUrl phải là link http(s) và mode là top, bottom hoặc full." });
        return;
      }

      const personFile = new File(
        [new Uint8Array(personUpload.buffer)],
        personUpload.originalname,
        {
          type: personUpload.mimetype,
        },
      );
      try {
        const garmentFile = await fetchGarmentFile(parsed.data.garmentUrl);
        const result = await createTryOnImage(
          personFile,
          garmentFile,
          MODE_PROMPTS[parsed.data.mode],
        );
        res.status(200).json(result);
      } catch (error) {
        const message =
          error instanceof Error && SAFE_UPSTREAM_MESSAGES.has(error.message)
            ? error.message
            : TRYON_FAILED_MESSAGE;
        res.status(502).json({ message });
      }
    },
  );
}
