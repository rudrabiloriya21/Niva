import type { NormalizedExtraction } from "../extraction/deterministic-parser";

export interface DocumentInput {
  itemId: string;
  ocrText: string | null;
  imageBytes?: Buffer;
  mimeType?: "image/jpeg" | "image/png" | "image/webp";
  userTimezone: string;
  referenceDateIso: string;
  locale: string;
  deterministicDraft: NormalizedExtraction;
}

export interface AIExtractionResult {
  provider: string;
  model: string;
  extraction: NormalizedExtraction;
  usage: {
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
  };
  latencyMs: number;
  isFallback: boolean;
}

export interface AIProvider {
  name: string;
  isAvailable(): Promise<boolean>;
  extractDocument(input: DocumentInput): Promise<AIExtractionResult>;
}
