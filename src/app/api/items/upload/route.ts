import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  DEFAULT_TIMEZONE,
  MAX_OCR_TEXT_LENGTH,
  STORAGE_BUCKET,
} from "@/lib/constants";
import { parseDocumentDeterministically } from "@/lib/extraction/deterministic-parser";
import { getTodayIsoInTimeZone } from "@/lib/format";
import { sanitizeOcrText } from "@/lib/security/file-validation";
import {
  ImageValidationError,
  sanitizeUploadedImage,
} from "@/lib/security/image-sanitize";
import {
  acquireIdempotencyKey,
  completeIdempotencyKey,
} from "@/lib/security/idempotency";
import { logError, logInfo } from "@/lib/security/safe-log";
import { sha256Hex } from "@/lib/security/sha256";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Server-scoped rate limit (no victim spoofing)
  const { data: allowed } = await supabase.rpc("check_my_rate_limit", {
    p_scope: "upload",
  });
  if (allowed === false) {
    return NextResponse.json(
      { error: "Too many uploads right now. Please wait a minute and try again." },
      { status: 429 }
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid multipart form data." }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Please attach an image file." }, { status: 400 });
  }

  const ocrText = sanitizeOcrText(formData.get("ocrText"), MAX_OCR_TEXT_LENGTH);
  const rawBuffer = Buffer.from(await file.arrayBuffer());
  const contentSha256 = sha256Hex(rawBuffer);

  const idemKey = request.headers.get("Idempotency-Key");
  const requestHash = sha256Hex(`${contentSha256}:${ocrText ?? ""}`);
  const idem = await acquireIdempotencyKey(supabase, user.id, "upload", idemKey, requestHash);
  if (idem.state === "replay") {
    return NextResponse.json(idem.body, { status: idem.status });
  }
  if (idem.state === "conflict") {
    return NextResponse.json(
      { error: "Duplicate upload already in progress." },
      { status: 409 }
    );
  }
  if (idem.state === "mismatch") {
    return NextResponse.json(
      { error: "Idempotency key was reused with a different upload." },
      { status: 422 }
    );
  }

  // Defense-in-depth image validation + EXIF/GPS strip via sharp
  let sanitized;
  try {
    sanitized = await sanitizeUploadedImage(rawBuffer);
  } catch (err) {
    if (err instanceof ImageValidationError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid image file." }, { status: 400 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("timezone, data_retention_days, account_status")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile || profile.account_status !== "active") {
    return NextResponse.json({ error: "Account is not active." }, { status: 403 });
  }

  const itemId = crypto.randomUUID();
  const storagePath = `${user.id}/${itemId}/${crypto.randomUUID()}.${sanitized.extension}`;
  const retentionDays = profile.data_retention_days ?? 365;
  const retentionUntil = new Date(Date.now() + retentionDays * 86_400_000).toISOString();

  // 1. Upload sanitized image to private Storage bucket
  const { error: uploadError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(storagePath, sanitized.buffer, {
      contentType: sanitized.mimeType,
      upsert: false,
    });

  if (uploadError) {
    logError({ event: "upload.storage_failed", errorCode: "storage_upload_error" });
    return NextResponse.json(
      { error: "Could not save your image right now. Please try again." },
      { status: 500 }
    );
  }

  // 2. Insert item row (roll back Storage object on DB failure!)
  const { error: insertError } = await supabase.from("items").insert({
    id: itemId,
    user_id: user.id,
    source_type: "screenshot",
    mime_type: sanitized.mimeType,
    file_size_bytes: sanitized.buffer.length,
    image_width: sanitized.width,
    image_height: sanitized.height,
    storage_path: storagePath,
    content_sha256: contentSha256,
    raw_text: ocrText,
    status: "uploaded",
    retention_until: retentionUntil,
  });

  if (insertError) {
    await supabase.storage.from(STORAGE_BUCKET).remove([storagePath]);
    logError({ event: "upload.db_insert_failed", errorCode: "db_insert_error" });
    return NextResponse.json(
      { error: "Could not save document record." },
      { status: 500 }
    );
  }

  // 3. Local-first deterministic extraction immediately (zero external AI dependency!)
  const timeZone = profile.timezone ?? DEFAULT_TIMEZONE;
  const todayIso = getTodayIsoInTimeZone(timeZone);
  const draft = parseDocumentDeterministically(ocrText, {
    timeZone,
    referenceDateIso: todayIso,
    verifierName: ocrText ? "tesseract-client" : "manual-only",
  });

  const processingToken = crypto.randomUUID();
  const admin = createAdminSupabaseClient();

  const { data: claimState } = await admin.rpc("begin_item_extraction", {
    p_user_id: user.id,
    p_item_id: itemId,
    p_processing_token: processingToken,
    p_lease_seconds: 60,
    p_quota_type: "ocr",
  });

  if (claimState === "ok") {
    const itemStatus = draft.needs_clarification ? "needs_clarification" : "extracted";
    await admin.rpc("save_extraction_result", {
      p_user_id: user.id,
      p_item_id: itemId,
      p_processing_token: processingToken,
      p_item_title: draft.title,
      p_item_status: itemStatus,
      p_extracted: {
        category: draft.category,
        summary: draft.summary,
        sender_or_vendor: draft.sender_or_vendor,
        reference_number: draft.reference_number,
        document_date: draft.document_date,
        due_date: draft.due_date,
        renewal_date: draft.renewal_date,
        amount: draft.amount,
        currency: draft.currency,
        location: draft.location,
        people: draft.people,
        required_documents: draft.required_documents,
        important_instructions: draft.important_instructions,
        field_metadata: draft.field_metadata,
        ocr_verifier_name: draft.ocr_verifier_name,
        is_readable: draft.is_readable,
        document_detected: draft.document_detected,
        needs_clarification: draft.needs_clarification,
        clarification_questions: draft.clarification_questions,
        schema_version: draft.schema_version,
        prompt_version: draft.prompt_version,
      },
      p_suggested_actions: draft.suggested_actions,
      p_extraction_engine: "deterministic_ocr",
      p_model_used: "deterministic-parser-v3",
      p_prompt_tokens: 0,
      p_output_tokens: 0,
      p_estimated_cost_usd: 0,
    });
  }

  const responseBody = {
    itemId,
    status: claimState === "quota_exceeded" ? "uploaded" : draft.needs_clarification ? "needs_clarification" : "extracted",
    engine: "deterministic_ocr",
    needsClarification: draft.needs_clarification,
  };

  await completeIdempotencyKey(supabase, user.id, "upload", idemKey, 201, responseBody);
  logInfo({ event: "upload.completed", itemId, engine: "deterministic_ocr", status: responseBody.status });

  return NextResponse.json(responseBody, { status: 201 });
}
