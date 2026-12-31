"use client";

export interface ClientOcrResult {
  text: string;
  language: string;
  durationMs: number;
}

/**
 * Lazy-loaded Tesseract.js v7 browser Web Worker OCR.
 * - Zero server CPU/RAM cost
 * - Downloads eng (~3–4.5 MB) once and caches in browser
 * - Loads hin/mar ONLY when explicitly requested
 */
export async function runClientOcr(
  source: HTMLCanvasElement | File,
  options: {
    languages?: string; // e.g. 'eng', 'eng+hin', 'eng+mar'
    onProgress?: (progress: number, status: string) => void;
    signal?: AbortSignal;
  } = {}
): Promise<ClientOcrResult> {
  const startedAt = performance.now();
  const languages = options.languages ?? "eng";

  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker(languages, 1, {
    logger: (msg) => {
      if (options.onProgress && typeof msg.progress === "number") {
        options.onProgress(Math.round(msg.progress * 100), msg.status ?? "Reading text…");
      }
    },
  });

  try {
    if (options.signal?.aborted) {
      throw new Error("ocr_aborted");
    }
    const {
      data: { text },
    } = await worker.recognize(source);
    return {
      text: (text ?? "").trim(),
      language: languages,
      durationMs: Math.round(performance.now() - startedAt),
    };
  } finally {
    await worker.terminate();
  }
}
