import "server-only";
import sharp, { type Metadata } from "sharp";
import {
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  MAX_UPLOAD_BYTES,
  type AllowedImageMimeType,
} from "../constants";
import { sniffImageMagicBytes } from "./file-validation";

export interface SanitizedImage {
  buffer: Buffer;
  mimeType: AllowedImageMimeType;
  extension: "jpg" | "png" | "webp";
  width: number;
  height: number;
}

export class ImageValidationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "ImageValidationError";
  }
}

/**
 * Defense-in-depth upload sanitizer:
 * 1. Size ceiling
 * 2. Magic-byte sniffing (ignores browser MIME/extension)
 * 3. sharp decode + dimension/decompression-bomb bounds
 * 4. Auto-rotate via EXIF orientation, then strip ALL metadata (incl. GPS!)
 * 5. Safe re-encode to normalized WebP
 */
export async function sanitizeUploadedImage(rawBuffer: Buffer): Promise<SanitizedImage> {
  if (rawBuffer.length === 0) {
    throw new ImageValidationError("empty_file", "The uploaded file is empty.");
  }
  if (rawBuffer.length > MAX_UPLOAD_BYTES) {
    throw new ImageValidationError(
      "file_too_large",
      "Image exceeds the 4 MB upload limit. Please try a smaller photo."
    );
  }

  const sniffed = sniffImageMagicBytes(rawBuffer);
  if (!sniffed) {
    throw new ImageValidationError(
      "unsupported_type",
      "Only valid JPEG, PNG, or WebP images are supported."
    );
  }

  let metadata: Metadata;
  try {
    metadata = await sharp(rawBuffer, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
  } catch {
    throw new ImageValidationError(
      "corrupt_image",
      "Could not decode this image. Please upload a valid photo or screenshot."
    );
  }

  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width <= 0 || height <= 0) {
    throw new ImageValidationError("invalid_dimensions", "Image dimensions are invalid.");
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new ImageValidationError(
      "dimensions_too_large",
      "Image resolution is too large. Please upload a photo under 4096×4096."
    );
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new ImageValidationError(
      "pixels_too_large",
      "Image exceeds the maximum allowed pixel count."
    );
  }

  try {
    const pipeline = sharp(rawBuffer, { limitInputPixels: MAX_IMAGE_PIXELS })
      .rotate() // Applies EXIF orientation before metadata is stripped
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 84 });

    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return {
      buffer: data,
      mimeType: "image/webp",
      extension: "webp",
      width: info.width,
      height: info.height,
    };
  } catch {
    throw new ImageValidationError(
      "encode_failed",
      "Failed to safely process this image. Please try another photo."
    );
  }
}
