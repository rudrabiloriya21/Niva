export const APP_NAME = "Niva";
export const APP_TAGLINE = "Life, handled.";

export const CURRENT_AI_CONSENT_VERSION = "2026-12-v1";
export const PROMPT_VERSION = "niva-extract-v1.0.0";
export const SCHEMA_VERSION = 3;

export const DEFAULT_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_LOCALE = "en-IN";
export const DEFAULT_CURRENCY = "INR";

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB (clears Vercel 4.5 MB limit)
export const MAX_GROQ_RAW_BYTES = 2.8 * 1024 * 1024; // <= ~3.7 MB base64 (under Groq 4 MB cap)
export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGE_PIXELS = 12_000_000;
export const MAX_OCR_TEXT_LENGTH = 32_000;

export const STORAGE_BUCKET = "captures";
export const SIGNED_URL_TTL_SECONDS = 300; // 5 minutes

export const ITEM_CATEGORIES = [
  "bill",
  "notice",
  "school",
  "medical",
  "travel",
  "insurance",
  "appointment",
  "document",
  "subscription",
  "government",
  "invoice",
  "other",
] as const;
export type ItemCategory = (typeof ITEM_CATEGORIES)[number];

export const ACTION_TYPES = [
  "reminder",
  "payment",
  "event",
  "follow_up",
  "save_info",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const ACTION_STATUSES = [
  "suggested",
  "pending",
  "snoozed",
  "completed",
  "dismissed",
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const ITEM_STATUSES = [
  "uploaded",
  "processing",
  "extracted",
  "needs_clarification",
  "reviewed",
  "failed",
  "retention_expired",
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const VERIFICATION_STATUSES = [
  "ocr_verified",
  "unverified_model_quote",
  "ai_inferred",
  "user_confirmed",
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const CATEGORY_LABELS: Record<ItemCategory, string> = {
  bill: "Bill",
  notice: "Notice",
  school: "School",
  medical: "Medical",
  travel: "Travel",
  insurance: "Insurance",
  appointment: "Appointment",
  document: "Document",
  subscription: "Subscription",
  government: "Government",
  invoice: "Invoice",
  other: "Other",
};
