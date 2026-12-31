import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  DEFAULT_TIMEZONE,
  MAX_OCR_TEXT_LENGTH,
} from "@/lib/constants";
import { parseDocumentDeterministically } from "@/lib/extraction/deterministic-parser";
import { getAdminDb, getAdminStorage } from "@/lib/firebase/admin";
import {
  acquireIdempotency,
  beginItemExtraction,
  checkRateLimit,
  completeIdempotency,
  saveExtractionResult,
} from "@/lib/firebase/ops";
import { ensureUserProfile, getServerUser } from "@/lib/firebase/server-auth";
import { getTodayIsoInTimeZone } from "@/lib/format";
import { sanitizeOcrText } from "@/lib/security/file-validation";
import {
  ImageValidationError,
  sanitizeUploadedImage,
} from "@/lib/security/image-sanitize";
import { logError, logInfo } from "@/lib/security/safe-log";
import { sha256Hex } from "@/lib/security/sha256";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!(await checkRateLimit(user.uid, "upload"))) {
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
  const idem = await acquireIdempotency(user.uid, "upload", idemKey, requestHash);
  if (idem.state === "replay") return NextResponse.json(idem.body, { status: idem.status });
  if (idem.state === "conflict") {
    return NextResponse.json({ error: "Duplicate upload already in progress." }, { status: 409 });
  }
  if (idem.state === "mismatch") {
    return NextResponse.json({ error: "Idempotency key reused with a different upload." }, { status: 422 });
  }

  let sanitized;
  try {
    sanitized = await sanitizeUploadedImage(rawBuffer);
  } catch (err) {
    if (err instanceof ImageValidationError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid image file." }, { status: 400 });
  }

  const profile = await ensureUserProfile(user);
  if (profile.account_status !== "active") {
    return NextResponse.json({ error: "Account is not active." }, { status: 403 });
  }

  const db = getAdminDb();
  const itemRef = db.collection("items").doc();
  const itemId = itemRef.id;
  const storagePath = `captures/${user.uid}/${itemId}/${crypto.randomUUID()}.${sanitized.extension}`;
  const retentionDays = Number(profile.data_retention_days ?? 365);
  const nowIso = new Date().toISOString();
  const retentionUntil = new Date(Date.now() + retentionDays * 86_400_000).toISOString();

  // Optional Firebase Storage upload (fails gracefully if Storage isn't enabled on Spark plan)
  let storedPath: string | null = null;
  try {
    const bucket = getAdminStorage().bucket();
    await bucket.file(storagePath).save(sanitized.buffer, {
      contentType: sanitized.mimeType,
      resumable: false,
      metadata: { cacheControl: "private, max-age=300" },
    });
    storedPath = storagePath;
  } catch {
    logError({ event: "upload.storage_skipped_or_failed", errorCode: "firebase_storage_error" });
  }

  await itemRef.set({
    id: itemId,
    user_id: user.uid,
    source_type: "screenshot",
    title: "Captured document",
    mime_type: sanitized.mimeType,
    file_size_bytes: sanitized.buffer.length,
    image_width: sanitized.width,
    image_height: sanitized.height,
    storage_path: storedPath,
    content_sha256: contentSha256,
    raw_text: ocrText,
    status: "uploaded",
    processing_token: null,
    processing_lease_until: null,
    processing_attempts: 0,
    retention_until: retentionUntil,
    storage_deleted_at: null,
    captured_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  });

  // Immediate local-first deterministic extraction (zero external AI key needed!)
  const timeZone = String(profile.timezone ?? DEFAULT_TIMEZONE);
  const todayIso = getTodayIsoInTimeZone(timeZone);
  const draft = parseDocumentDeterministically(ocrText, {
    timeZone,
    referenceDateIso: todayIso,
    verifierName: ocrText ? "tesseract-client" : "manual-only",
  });

  const processingToken = crypto.randomUUID();
  const claimState = await beginItemExtraction(user.uid, itemId, processingToken, "ocr", 60);
  if (claimState === "ok") {
    await saveExtractionResult({
      userId: user.uid,
      itemId,
      processingToken,
      extraction: draft,
      engine: "deterministic_ocr",
      modelUsed: "deterministic-parser-v3",
      promptTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    });
  }

  const responseBody = {
    itemId,
    status:
      claimState === "quota_exceeded"
        ? "uploaded"
        : draft.needs_clarification
          ? "needs_clarification"
          : "extracted",
    engine: "deterministic_ocr",
    needsClarification: draft.needs_clarification,
    imageStored: Boolean(storedPath),
  };

  await completeIdempotency(user.uid, "upload", idemKey, 201, responseBody);
  logInfo({ event: "upload.completed", itemId, engine: "deterministic_ocr", status: responseBody.status });
  return NextResponse.json(responseBody, { status: 201 });
}
