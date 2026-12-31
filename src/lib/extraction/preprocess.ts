"use client";

/**
 * Conditional client-side preprocessing before upload & Tesseract.js OCR:
 * - Resizes longest edge to max 1600px (saves RAM, upload bandwidth, & OCR time)
 * - Compresses cleanly for Vercel's 4.5 MB body limit
 * - Only applies grayscale/contrast stretch when image histogram is dim/low-contrast
 */
export interface PreprocessedResult {
  uploadFile: File;
  ocrCanvas: HTMLCanvasElement;
  appliedContrastEnhancement: boolean;
}

export async function preprocessImageFile(file: File): Promise<PreprocessedResult> {
  const bitmap = await createImageBitmap(file);
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const targetW = Math.max(1, Math.round(bitmap.width * scale));
  const targetH = Math.max(1, Math.round(bitmap.height * scale));

  // Color upload canvas (compressed WebP/JPEG for server storage & human viewing)
  const uploadCanvas = document.createElement("canvas");
  uploadCanvas.width = targetW;
  uploadCanvas.height = targetH;
  const uCtx = uploadCanvas.getContext("2d");
  if (!uCtx) throw new Error("Canvas context unavailable");
  uCtx.drawImage(bitmap, 0, 0, targetW, targetH);

  const blob = await new Promise<Blob>((resolve, reject) => {
    uploadCanvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Image compression failed"))),
      "image/webp",
      0.82
    );
  });
  const uploadFile = new File([blob], "capture.webp", { type: "image/webp" });

  // OCR canvas (conditional grayscale + contrast stretch only for dim/low-contrast photos)
  const ocrCanvas = document.createElement("canvas");
  ocrCanvas.width = targetW;
  ocrCanvas.height = targetH;
  const oCtx = ocrCanvas.getContext("2d");
  if (!oCtx) throw new Error("Canvas context unavailable");
  oCtx.drawImage(bitmap, 0, 0, targetW, targetH);
  bitmap.close?.();

  const imgData = oCtx.getImageData(0, 0, targetW, targetH);
  const d = imgData.data;

  // Sample brightness & contrast quickly
  let sum = 0;
  let sumSq = 0;
  let samples = 0;
  for (let i = 0; i < d.length; i += 64) {
    const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    sum += gray;
    sumSq += gray * gray;
    samples++;
  }
  const mean = sum / Math.max(1, samples);
  const variance = sumSq / Math.max(1, samples) - mean * mean;
  const stdDev = Math.sqrt(Math.max(0, variance));

  const needsEnhance = stdDev < 48 || mean < 105;
  if (needsEnhance) {
    // Grayscale + gentle linear contrast stretch (avoids destructive binarization on screenshots)
    const minVal = Math.max(0, mean - 2 * stdDev);
    const maxVal = Math.min(255, mean + 2 * stdDev);
    const span = Math.max(1, maxVal - minVal);
    for (let i = 0; i < d.length; i += 4) {
      const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const stretched = Math.max(0, Math.min(255, ((gray - minVal) / span) * 255));
      d[i] = stretched;
      d[i + 1] = stretched;
      d[i + 2] = stretched;
    }
    oCtx.putImageData(imgData, 0, 0);
  }

  return {
    uploadFile,
    ocrCanvas,
    appliedContrastEnhancement: needsEnhance,
  };
}
