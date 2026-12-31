import type { AIExtractionResult, AIProvider, DocumentInput } from "../types";

/**
 * Always-available zero-network fallback provider.
 * Ensures Niva remains functional when external AI APIs are unconfigured,
 * rate-limited, down, or disabled.
 */
export class DeterministicFallbackProvider implements AIProvider {
  name = "deterministic";

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async extractDocument(input: DocumentInput): Promise<AIExtractionResult> {
    return {
      provider: this.name,
      model: "deterministic-parser-v3",
      extraction: input.deterministicDraft,
      usage: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 },
      latencyMs: 0,
      isFallback: true,
    };
  }
}
