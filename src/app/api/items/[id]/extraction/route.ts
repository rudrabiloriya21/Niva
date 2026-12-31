import { NextResponse } from "next/server";
import { z } from "zod";
import { ITEM_CATEGORIES } from "@/lib/constants";
import { getAdminDb } from "@/lib/firebase/admin";
import { getServerUser } from "@/lib/firebase/server-auth";
import { isValidCalendarDate } from "@/lib/format";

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
  const user = await getServerUser();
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

  const db = getAdminDb();
  const extRef = db.collection("extracted_data").doc(id);
  const snap = await extRef.get();
  if (!snap.exists || snap.data()?.user_id !== user.uid) {
    return NextResponse.json({ error: "Extraction not found." }, { status: 404 });
  }

  const current = snap.data()!;
  const nowIso = new Date().toISOString();
  const input = parsed.data;
  const fieldMetadata = { ...(current.field_metadata ?? {}) } as Record<
    string,
    { verification_status: string; evidence: string | null; suspected_fabrication?: boolean; ambiguity_note?: string | null }
  >;
  const history = Array.isArray(current.correction_history)
    ? [...current.correction_history]
    : [];

  const trackable = [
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
    updated_at: nowIso,
  };

  for (const field of trackable) {
    const newVal = input[field];
    if (newVal !== undefined) {
      updatePayload[field] = newVal;
      const oldVal = current[field] ?? null;
      if (String(oldVal ?? "") !== String(newVal ?? "")) {
        history.push({ field, old_value: oldVal, new_value: newVal, corrected_at: nowIso });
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

  await extRef.update(updatePayload);
  await db.collection("items").doc(id).update({ status: "reviewed", updated_at: nowIso });

  return NextResponse.json({ extracted: { ...current, ...updatePayload } });
}
