import "server-only";
import { getServerEnv } from "../../env";
import { buildExtractionSystemPrompt } from "../prompts";
import { extractJsonObject, normalizeAndVerifyAiOutput } from "../schema";
import type { AIExtractionResult, AIProvider, DocumentInput } from "../types";

/**
 * Optional local development Ollama provider (http://localhost:11434).
 */
export class OllamaProvider implements AIProvider {
  name = "ollama";

  async isAvailable(): Promise<boolean> {
    const env = getServerEnv();
    return Boolean(env.ollamaBaseUrl && env.ollamaModel);
  }

  async extractDocument(input: DocumentInput): Promise<AIExtractionResult> {
    const env = getServerEnv();
    const started = performance.now();
    const ocrText = (input.ocrText ?? "").trim();
    if (!ocrText) throw new Error("missing_ocr_text");

    const base = env.ollamaBaseUrl.replace(/\/+$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);

    try {
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: env.ollamaModel,
          stream: false,
          format: "json",
          options: { temperature: 0 },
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
        }),
        signal: controller.signal,
      });

      if (!res.ok) throw new Error(`http_${res.status}`);
      const data = (await res.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };
      const content = data.message?.content;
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
        model: env.ollamaModel,
        extraction,
        usage: {
          promptTokens: data.prompt_eval_count ?? 0,
          completionTokens: data.eval_count ?? 0,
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
