import { NextResponse } from "next/server";
import { z } from "zod";
import { ITEM_CATEGORIES } from "@/lib/constants";
import { isValidCalendarDate } from "@/lib/format";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const nullableDate = z
  .string()
  .nullable()
  .optional()
  .refine(
    (v) => {
      if (!v) return true;
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      return Boolean(m && isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3])));
    },
    { message: "Invalid calendar date" }
  );

const PatchExtractionSchema = z.object({
  category: z.enum(ITEM_CATEGORIES).optional(),
  summary: z.string().min(1).max(600).optional(),
  sender_or_vendor: z.string().max(150).nullable().optional(),
  reference_number: z.string().max(80).nullable().optional(),
  document_date: nullableDate,
  due_date: nullableDate,
  renewal_date: nullableDate,
  amount: z.number().nonnegative().max(100_000_000).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  confirmAll: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid item ID." }, { status: 400 });
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = PatchExtractionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid field values." }, { status: 400 });
  }

  const { data: current } = await supabase
    .from("extracted_data")
    .select("*")
    .eq("item_id", id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!current) {
    return NextResponse.json({ error: "Extraction not found." }, { status: 404 });
  }

  const nowIso = new Date().toISOString();
  const input = parsed.data;
  const fieldMetadata = { ...(current.field_metadata ?? {}) } as Record<
    string,
    { verification_status: string; evidence: string | null; suspected_fabrication?: boolean; ambiguity_note?: string | null }
  >;
  const history = Array.isArray(current.correction_history)
    ? [...current.correction_history]
    : [];

  const trackableFields = [
    "category",
    "summary",
    "sender_or_vendor",
    "reference_number",
    "document_date",
    "due_date",
    "renewal_date",
    "amount",
    "currency",
  ] as const;

  const updatePayload: Record<string, unknown> = {
    user_corrected: true,
    user_corrected_at: nowIso,
    needs_clarification: false,
    clarification_questions: [],
  };

  for (const field of trackableFields) {
    const newVal = input[field];
    if (newVal !== undefined) {
      updatePayload[field] = newVal;
      const oldVal = current[field] ?? null;
      if (String(oldVal ?? "") !== String(newVal ?? "")) {
        history.push({
          field,
          old_value: oldVal,
          new_value: newVal,
          corrected_at: nowIso,
        });
      }
      fieldMetadata[field] = {
        verification_status: "user_confirmed",
        evidence: fieldMetadata[field]?.evidence ?? null,
        suspected_fabrication: false,
        ambiguity_note: null,
      };
    } else if (input.confirmAll && current[field] !== null && current[field] !== undefined) {
      fieldMetadata[field] = {
        verification_status: "user_confirmed",
        evidence: fieldMetadata[field]?.evidence ?? null,
        suspected_fabrication: false,
        ambiguity_note: null,
      };
    }
  }

  updatePayload.field_metadata = fieldMetadata;
  updatePayload.correction_history = history.slice(-50);

  const { data: updated, error } = await supabase
    .from("extracted_data")
    .update(updatePayload)
    .eq("item_id", id)
    .eq("user_id", user.id)
    .select("*")
    .single();

  if (error) {
    return NextResponse.json({ error: "Could not save edits." }, { status: 500 });
  }

  await supabase
    .from("items")
    .update({ status: "reviewed" })
    .eq("id", id)
    .eq("user_id", user.id);

  return NextResponse.json({ extracted: updated });
}
