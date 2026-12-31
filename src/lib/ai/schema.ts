import { z } from "zod";
import {
  ACTION_TYPES,
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  ITEM_CATEGORIES,
  PROMPT_VERSION,
  SCHEMA_VERSION,
} from "../constants";
import {
  addDaysToIsoDate,
  isValidCalendarDate,
  localDateTimeToUtcIso,
} from "../format";
import type {
  FieldEvidence,
  NormalizedExtraction,
  SuggestedActionDraft,
} from "../extraction/deterministic-parser";
import { verifyEvidenceAgainstOcr } from "../extraction/evidence-matcher";

const nullableIsoDate = z
  .string()
  .nullable()
  .optional()
  .transform((val) => {
    if (!val) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val.trim());
    if (!m) return null;
    return isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3])) ? val.trim() : null;
  });

const evidenceEntrySchema = z
  .object({
    quote: z.string().nullable().optional(),
    source: z.enum(["printed", "inferred"]).optional(),
  })
  .optional();

export const RawAiExtractionSchema = z.object({
  category: z.enum(ITEM_CATEGORIES).default("other"),
  title: z.string().min(1).max(200).default("Captured Document"),
  summary: z.string().min(1).max(600).default("Details extracted from document."),
  sender_or_vendor: z.string().max(150).nullable().optional(),
  reference_number: z.string().max(80).nullable().optional(),
  document_date: nullableIsoDate,
  due_date: nullableIsoDate,
  renewal_date: nullableIsoDate,
  amount: z.number().nonnegative().max(100_000_000).nullable().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default(DEFAULT_CURRENCY),
  location: z.string().max(200).nullable().optional(),
  people: z.array(z.string().max(100)).max(10).default([]),
  required_documents: z.array(z.string().max(150)).max(10).default([]),
  important_instructions: z.array(z.string().max(250)).max(10).default([]),
  is_readable: z.boolean().default(true),
  document_detected: z.boolean().default(true),
  ambiguities: z.array(z.string().max(250)).max(10).default([]),
  evidence: z
    .object({
      amount: evidenceEntrySchema,
      due_date: evidenceEntrySchema,
      document_date: evidenceEntrySchema,
      renewal_date: evidenceEntrySchema,
      sender_or_vendor: evidenceEntrySchema,
      reference_number: evidenceEntrySchema,
    })
    .optional(),
  suggested_actions: z
    .array(
      z.object({
        action_type: z.enum(ACTION_TYPES).default("reminder"),
        title: z.string().min(1).max(200),
        description: z.string().max(1000).nullable().optional(),
        due_date: nullableIsoDate,
        due_time: z
          .string()
          .regex(/^\d{2}:\d{2}$/)
          .nullable()
          .optional(),
        priority: z.enum(["low", "normal", "high"]).default("normal"),
      })
    )
    .max(3)
    .default([]),
});

export function extractJsonObject(raw: string): unknown {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("no_json_object");
  }
  return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
}

export function normalizeAndVerifyAiOutput(
  rawJson: unknown,
  options: {
    ocrText: string | null;
    timeZone?: string;
    referenceDateIso: string;
    verifierName: string;
  }
): NormalizedExtraction {
  const parsed = RawAiExtractionSchema.parse(rawJson);
  const timeZone = options.timeZone ?? DEFAULT_TIMEZONE;
  const clarifs = [...parsed.ambiguities];

  const fieldMetadata: Record<string, FieldEvidence> = {};
  const checkField = (
    name: string,
    val: string | number | null | undefined,
    ev?: { quote?: string | null; source?: "printed" | "inferred" }
  ) => {
    if (val === null || val === undefined || val === "") return;
    if (ev?.source === "inferred") {
      fieldMetadata[name] = {
        verification_status: "ai_inferred",
        evidence: ev.quote ? ev.quote.slice(0, 140) : null,
        suspected_fabrication: false,
        ambiguity_note: "AI inferred this value — please confirm.",
      };
      return;
    }
    const verified = verifyEvidenceAgainstOcr(name, val, ev?.quote, options.ocrText);
    fieldMetadata[name] = verified;
    if (verified.suspected_fabrication) {
      clarifs.push(`Please double-check "${name}": the quoted text did not match the OCR scan.`);
    }
  };

  checkField("amount", parsed.amount ?? null, parsed.evidence?.amount);
  checkField("due_date", parsed.due_date ?? null, parsed.evidence?.due_date);
  checkField("document_date", parsed.document_date ?? null, parsed.evidence?.document_date);
  checkField("renewal_date", parsed.renewal_date ?? null, parsed.evidence?.renewal_date);
  checkField("sender_or_vendor", parsed.sender_or_vendor ?? null, parsed.evidence?.sender_or_vendor);
  checkField("reference_number", parsed.reference_number ?? null, parsed.evidence?.reference_number);

  if (parsed.category === "bill" && (parsed.amount === null || parsed.amount === undefined)) {
    clarifs.push("No payable amount found. Please confirm the bill amount.");
  }
  if (parsed.category === "bill" && !parsed.due_date) {
    clarifs.push("No due date found. Please pick a due date if you need a reminder.");
  }

  const suggestedActions: SuggestedActionDraft[] = parsed.suggested_actions.map((a) => {
    const dueDate = a.due_date ?? parsed.due_date ?? null;
    const dueAt = dueDate ? localDateTimeToUtcIso(dueDate, a.due_time ?? "18:00", timeZone) : null;
    let remindAt: string | null = null;
    if (dueDate) {
      const daysDiff =
        (Date.parse(`${dueDate}T12:00:00Z`) - Date.parse(`${options.referenceDateIso}T12:00:00Z`)) /
        86_400_000;
      const targetDate =
        daysDiff >= 2 ? addDaysToIsoDate(dueDate, -1) ?? dueDate : dueDate;
      remindAt = localDateTimeToUtcIso(targetDate, a.due_time ?? "09:00", timeZone);
    }
    return {
      suggestion_key: `${a.action_type}:${dueDate ?? "nodate"}:${a.title.slice(0, 24).toLowerCase()}`,
      action_type: a.action_type,
      title: a.title,
      description: a.description ?? null,
      priority: a.priority,
      due_at: dueAt,
      remind_at: remindAt,
    };
  });

  return {
    category: parsed.category,
    title: parsed.title,
    summary: parsed.summary,
    sender_or_vendor: parsed.sender_or_vendor ?? null,
    reference_number: parsed.reference_number ?? null,
    document_date: parsed.document_date ?? null,
    due_date: parsed.due_date ?? null,
    renewal_date: parsed.renewal_date ?? null,
    amount: parsed.amount ?? null,
    currency: parsed.currency,
    location: parsed.location ?? null,
    people: parsed.people,
    required_documents: parsed.required_documents,
    important_instructions: parsed.important_instructions,
    field_metadata: fieldMetadata,
    ocr_verifier_name: options.verifierName,
    is_readable: parsed.is_readable,
    document_detected: parsed.document_detected,
    needs_clarification:
      !parsed.is_readable || !parsed.document_detected || clarifs.length > 0,
    clarification_questions: [...new Set(clarifs)].slice(0, 6),
    schema_version: SCHEMA_VERSION,
    prompt_version: PROMPT_VERSION,
    suggested_actions: suggestedActions,
  };
}
