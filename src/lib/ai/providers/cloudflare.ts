import "server-only";
import { getServerEnv } from "../../env";
import { buildExtractionSystemPrompt } from "../prompts";
import { extractJsonObject, normalizeAndVerifyAiOutput } from "../schema";
import type { AIExtractionResult, AIProvider, DocumentInput } from "../types";

/**
 * Cloudflare Workers AI provider (10,000 Neurons/day free, Zero Data Retention,
 * no model training on stateless requests).
 */
export class CloudflareProvider implements AIProvider {
  name = "cloudflare";

  async isAvailable(): Promise<boolean> {
    const env = getServerEnv();
    return Boolean(env.cloudflareAccountId && env.cloudflareApiToken);
  }

  async extractDocument(input: DocumentInput): Promise<AIExtractionResult> {
    const env = getServerEnv();
    const started = performance.now();
    const ocrText = (input.ocrText ?? "").trim();
    if (!ocrText) {
      throw new Error("missing_ocr_text");
    }

    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${env.cloudflareAccountId}/ai/run/${env.cloudflareModel}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.cloudflareApiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: [
            {
              role: "system",
              content: buildExtractionSystemPrompt(
                input.referenceDateIso,
                input.userTimezone,
                input.locale
              ),
            },
            {
              role: "user",
              content: `OCR TEXT:\n"""\n${ocrText.slice(0, 12_000)}\n"""`,
            },
          ],
          temperature: 0,
          max_tokens: 1200,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`http_${res.status}`);
      }

      const json = (await res.json()) as {
        result?: { response?: string };
        success?: boolean;
      };
      const rawText = json.result?.response;
      if (!rawText) throw new Error("empty_response");

      const parsed = extractJsonObject(rawText);
      const extraction = normalizeAndVerifyAiOutput(parsed, {
        ocrText,
        timeZone: input.userTimezone,
        referenceDateIso: input.referenceDateIso,
        verifierName: "tesseract-client",
      });

      return {
        provider: this.name,
        model: env.cloudflareModel,
        extraction,
        usage: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 },
        latencyMs: Math.round(performance.now() - started),
        isFallback: false,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
