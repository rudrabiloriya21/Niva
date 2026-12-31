import "server-only";
import { getServerEnv } from "../env";
import { logWarn } from "../security/safe-log";
import {
  canCallProvider,
  recordProviderFailure,
  recordProviderSuccess,
} from "./circuit-breaker";
import { CloudflareProvider } from "./providers/cloudflare";
import { DeterministicFallbackProvider } from "./providers/deterministic-fallback";
import { GroqProvider } from "./providers/groq";
import { OllamaProvider } from "./providers/ollama";
import { OpenAICompatibleProvider } from "./providers/openai-compat";
import type { AIExtractionResult, AIProvider, DocumentInput } from "./types";

const PROVIDER_MAP: Record<string, AIProvider> = {
  cloudflare: new CloudflareProvider(),
  groq: new GroqProvider(),
  openai_compat: new OpenAICompatibleProvider(),
  ollama: new OllamaProvider(),
  deterministic: new DeterministicFallbackProvider(),
};

const fallback = new DeterministicFallbackProvider();

/**
 * Checks whether at least one external AI provider is configured (used by UI
 * to decide whether to show the optional "Enhance with AI" button).
 */
export async function hasExternalAiProviderConfigured(): Promise<boolean> {
  const env = getServerEnv();
  for (const key of env.aiProviderOrder) {
    if (key === "deterministic") continue;
    const provider = PROVIDER_MAP[key];
    if (provider && (await provider.isAvailable())) return true;
  }
  return false;
}

/**
 * Runs extraction through the configured provider chain with DB-backed
 * circuit breakers and guaranteed fallback to DeterministicFallbackProvider.
 */
export async function runWithAiProviderFallback(
  input: DocumentInput
): Promise<AIExtractionResult> {
  const env = getServerEnv();
  const order = env.aiProviderOrder;

  for (const key of order) {
    if (key === "deterministic") {
      return fallback.extractDocument(input);
    }

    const provider = PROVIDER_MAP[key];
    if (!provider) continue;
    if (!(await provider.isAvailable())) continue;
    if (!(await canCallProvider(provider.name))) {
      logWarn({
        event: "ai.circuit_open_skip",
        provider: provider.name,
        itemId: input.itemId,
      });
      continue;
    }

    try {
      const result = await provider.extractDocument(input);
      await recordProviderSuccess(provider.name);
      return result;
    } catch (err) {
      const code = err instanceof Error ? err.message.slice(0, 64) : "unknown_error";
      const is429 = code.includes("429");
      const is404 = code.includes("404");
      await recordProviderFailure(
        provider.name,
        code,
        is429 ? 2 * 60_000 : is404 ? 30 * 60_000 : undefined
      );
      logWarn({
        event: "ai.provider_failed",
        provider: provider.name,
        itemId: input.itemId,
        errorCode: code,
      });
    }
  }

  return fallback.extractDocument(input);
}
