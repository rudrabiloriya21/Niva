import "server-only";

export function getPublicEnv() {
  return {
    appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
    firebaseProjectId:
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ??
      process.env.FIREBASE_PROJECT_ID ??
      "niva-e5471",
    firebaseStorageBucket:
      process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ??
      process.env.FIREBASE_STORAGE_BUCKET ??
      "niva-e5471.firebasestorage.app",
    vapidPublicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "",
  };
}

export function getServerEnv() {
  const pub = getPublicEnv();
  return {
    ...pub,
    firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? "",
    enableServerOcr: process.env.ENABLE_SERVER_OCR === "true",
    aiProviderOrder: (process.env.AI_PROVIDER_ORDER ?? "cloudflare,groq,deterministic")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
    cloudflareApiToken: process.env.CLOUDFLARE_API_TOKEN ?? "",
    cloudflareModel:
      process.env.CLOUDFLARE_AI_MODEL ?? "@cf/meta/llama-3.1-8b-instruct",
    groqApiKey: process.env.GROQ_API_KEY ?? "",
    groqTextModel: process.env.GROQ_TEXT_MODEL ?? "openai/gpt-oss-20b",
    groqVisionModel: process.env.GROQ_VISION_MODEL ?? "qwen/qwen3.8-27b",
    aiCompatBaseUrl: process.env.AI_COMPAT_BASE_URL ?? "",
    aiCompatApiKey: process.env.AI_COMPAT_API_KEY ?? "",
    aiCompatModel: process.env.AI_COMPAT_MODEL ?? "",
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? "",
    ollamaModel: process.env.OLLAMA_MODEL ?? "",
    vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? "",
    vapidSubject: process.env.VAPID_SUBJECT ?? "mailto:support@niva.app",
    cronSecret: process.env.CRON_SECRET ?? "",
    auditHashSalt: process.env.AUDIT_HASH_SALT ?? "niva-default-audit-salt",
  };
}
