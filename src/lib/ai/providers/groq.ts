import "server-only";
import Groq from "groq-sdk";
import { MAX_GROQ_RAW_BYTES } from "../../constants";
import { getServerEnv } from "../../env";
import { buildExtractionSystemPrompt } from "../prompts";
import { extractJsonObject, normalizeAndVerifyAiOutput } from "../schema";
import type { AIExtractionResult, AIProvider, DocumentInput } from "../types";

/**
 * Optional Groq provider.
 * Uses TEXT-OVER-OCR whenever readable OCR text exists (skips 2,048 visual
 * tokens/image and unlocks higher RPD free limits). Falls back to vision only
 * if OCR text is missing/too short and image bytes fit within Groq's 4 MB base64 cap.
 */
export class GroqProvider implements AIProvider {
  name = "groq";

  async isAvailable(): Promise<boolean> {
    const env = getServerEnv();
    return Boolean(env.groqApiKey);
  }

  async extractDocument(input: DocumentInput): Promise<AIExtractionResult> {
    const env = getServerEnv();
    const started = performance.now();
    const client = new Groq({ apiKey: env.groqApiKey, timeout: 22_000, maxRetries: 1 });

    const ocrText = (input.ocrText ?? "").trim();
    const useTextOnly = ocrText.replace(/\s+/g, "").length >= 40;
    const systemPrompt = buildExtractionSystemPrompt(
      input.referenceDateIso,
      input.userTimezone,
      input.locale
    );

    const model = useTextOnly ? env.groqTextModel : env.groqVisionModel;
    if (!useTextOnly && (!input.imageBytes || input.imageBytes.length > MAX_GROQ_RAW_BYTES)) {
      throw new Error("payload_too_large_for_vision");
    }

    const userContent = useTextOnly
      ? `OCR TEXT:\n"""\n${ocrText.slice(0, 14_000)}\n"""`
      : [
          { type: "text" as const, text: "Extract structured details from this image." },
          {
            type: "image_url" as const,
            image_url: {
              url: `data:${input.mimeType ?? "image/webp"};base64,${input.imageBytes!.toString("base64")}`,
            },
          },
        ];

    const completion = await client.chat.completions.create({
      model,
      temperature: 0,
      max_completion_tokens: 1200,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    });

    const content = completion.choices[0]?.message?.content;
    if (!content) throw new Error("empty_response");

    const parsed = extractJsonObject(content);
    const extraction = normalizeAndVerifyAiOutput(parsed, {
      ocrText: ocrText || null,
      timeZone: input.userTimezone,
      referenceDateIso: input.referenceDateIso,
      verifierName: useTextOnly ? "tesseract-client" : "vision-unverified",
    });

    const promptTokens = completion.usage?.prompt_tokens ?? 0;
    const completionTokens = completion.usage?.completion_tokens ?? 0;
    // Estimate cost using verified Groq paid rates (vision: $0.80/$4.00, text: $0.17/$0.36 per 1M)
    const inRate = useTextOnly ? 0.17 : 0.8;
    const outRate = useTextOnly ? 0.36 : 4.0;
    const estimatedCostUsd =
      (promptTokens / 1_000_000) * inRate + (completionTokens / 1_000_000) * outRate;

    return {
      provider: this.name,
      model,
      extraction,
      usage: { promptTokens, completionTokens, estimatedCostUsd },
      latencyMs: Math.round(performance.now() - started),
      isFallback: false,
    };
  }
}
