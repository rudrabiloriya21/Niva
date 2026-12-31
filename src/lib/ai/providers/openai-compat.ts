import "server-only";
import { getServerEnv } from "../../env";
import { buildExtractionSystemPrompt } from "../prompts";
import { extractJsonObject, normalizeAndVerifyAiOutput } from "../schema";
import type { AIExtractionResult, AIProvider, DocumentInput } from "../types";

/**
 * Generic OpenAI-compatible provider (e.g. OpenRouter, Together, vLLM, Gemini compat).
 */
export class OpenAICompatibleProvider implements AIProvider {
  name = "openai_compat";

  async isAvailable(): Promise<boolean> {
    const env = getServerEnv();
    return Boolean(env.aiCompatBaseUrl && env.aiCompatApiKey && env.aiCompatModel);
  }

  async extractDocument(input: DocumentInput): Promise<AIExtractionResult> {
    const env = getServerEnv();
    const started = performance.now();
    const ocrText = (input.ocrText ?? "").trim();
    if (!ocrText) throw new Error("missing_ocr_text");

    const base = env.aiCompatBaseUrl.replace(/\/+$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);

    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.aiCompatApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: env.aiCompatModel,
          temperature: 0,
          max_tokens: 1200,
          response_format: { type: "json_object" },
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
              content: `OCR TEXT:\n"""\n${ocrText.slice(0, 14_000)}\n"""`,
            },
          ],
        }),
        signal: controller.signal,
      });

      if (!res.ok) throw new Error(`http_${res.status}`);

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error("empty_response");

      const parsed = extractJsonObject(content);
      const extraction = normalizeAndVerifyAiOutput(parsed, {
        ocrText,
        timeZone: input.userTimezone,
        referenceDateIso: input.referenceDateIso,
        verifierName: "tesseract-client",
      });

      return {
        provider: this.name,
        model: env.aiCompatModel,
        extraction,
        usage: {
          promptTokens: data.usage?.prompt_tokens ?? 0,
          completionTokens: data.usage?.completion_tokens ?? 0,
          estimatedCostUsd: 0,
        },
        latencyMs: Math.round(performance.now() - started),
        isFallback: false,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
