import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  CURRENT_AI_CONSENT_VERSION,
  DEFAULT_LOCALE,
  DEFAULT_TIMEZONE,
} from "@/lib/constants";
import {
  hasExternalAiProviderConfigured,
  runWithAiProviderFallback,
} from "@/lib/ai/registry";
import { parseDocumentDeterministically } from "@/lib/extraction/deterministic-parser";
import { getAdminDb, getAdminStorage } from "@/lib/firebase/admin";
import {
  acquireIdempotency,
  beginItemExtraction,
  checkRateLimit,
  completeIdempotency,
  failItemExtraction,
  saveExtractionResult,
} from "@/lib/firebase/ops";
import { ensureUserProfile, getServerUser } from "@/lib/firebase/server-auth";
import { getTodayIsoInTimeZone } from "@/lib/format";
import { logInfo, logWarn } from "@/lib/security/safe-log";
import { sha256Hex } from "@/lib/security/sha256";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: itemId } = await context.params;
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let mode: "deterministic" | "ai" = "ai";
  try {
    const body = (await request.json()) as { mode?: string };
    if (body?.mode === "deterministic") mode = "deterministic";
  } catch {
    // default mode = 'ai'
  }

  if (!(await checkRateLimit(user.uid, "extract"))) {
    return NextResponse.json(
      { error: "Too many extraction requests. Please wait a minute." },
      { status: 429 }
    );
  }

  const idemKey = request.headers.get("Idempotency-Key");
  const requestHash = sha256Hex(`${itemId}:${mode}`);
  const idem = await acquireIdempotency(user.uid, "extract", idemKey, requestHash);
  if (idem.state === "replay") return NextResponse.json(idem.body, { status: idem.status });
  if (idem.state === "conflict") {
    return NextResponse.json({ error: "Extraction already in progress." }, { status: 409 });
  }
  if (idem.state === "mismatch") {
    return NextResponse.json({ error: "Idempotency key mismatch." }, { status: 422 });
  }

  const db = getAdminDb();
  const [itemSnap, profile] = await Promise.all([
    db.collection("items").doc(itemId).get(),
    ensureUserProfile(user),
  ]);

  if (!itemSnap.exists || itemSnap.data()?.user_id !== user.uid || profile.account_status !== "active") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const item = itemSnap.data()!;

  if (mode === "ai") {
    if (!(await hasExternalAiProviderConfigured())) {
      return NextResponse.json(
        {
          error:
            "No external AI provider is configured. You can review the OCR extraction or edit details manually.",
          code: "ai_unconfigured",
        },
        { status: 400 }
      );
    }
    const consentGranted = Boolean(
      profile.ai_consent_at &&
        profile.ai_consent_version === CURRENT_AI_CONSENT_VERSION &&
        (!profile.ai_consent_withdrawn_at ||
          new Date(profile.ai_consent_at).getTime() >
            new Date(profile.ai_consent_withdrawn_at).getTime())
    );
    if (!consentGranted) {
      return NextResponse.json(
        {
          error: "Please grant external AI processing consent in Settings before enhancing with AI.",
          code: "consent_required",
        },
        { status: 403 }
      );
    }
  }

  const processingToken = crypto.randomUUID();
  const claimState = await beginItemExtraction(
    user.uid,
    itemId,
    processingToken,
    mode === "ai" ? "ai" : "ocr",
    90
  );

  if (claimState === "already_processing") {
    return NextResponse.json({ error: "This item is already being processed." }, { status: 409 });
  }
  if (claimState === "quota_exceeded") {
    return NextResponse.json(
      {
        error:
          mode === "ai"
            ? "Monthly AI enhancement limit reached. Local OCR extraction remains available."
            : "Monthly capture limit reached.",
        code: "quota_exceeded",
      },
      { status: 429 }
    );
  }
  if (claimState !== "ok") {
    return NextResponse.json({ error: "Could not start extraction." }, { status: 400 });
  }

  const timeZone = String(profile.timezone ?? DEFAULT_TIMEZONE);
  const locale = String(profile.locale ?? DEFAULT_LOCALE);
  const todayIso = getTodayIsoInTimeZone(timeZone);
  const deterministicDraft = parseDocumentDeterministically(item.raw_text, {
    timeZone,
    referenceDateIso: todayIso,
    verifierName: item.raw_text ? "tesseract-client" : "manual-only",
  });

  if (mode === "deterministic") {
    await saveExtractionResult({
      userId: user.uid,
      itemId,
      processingToken,
      extraction: deterministicDraft,
      engine: "deterministic_ocr",
      modelUsed: "deterministic-parser-v3",
      promptTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    });
    const body = { ok: true, engine: "deterministic_ocr" };
    await completeIdempotency(user.uid, "extract", idemKey, 200, body);
    return NextResponse.json(body);
  }

  let imageBytes: Buffer | undefined;
  const ocrTooShort = String(item.raw_text ?? "").replace(/\s+/g, "").length < 40;
  if (ocrTooShort && item.storage_path) {
    try {
      const [buf] = await getAdminStorage().bucket().file(item.storage_path).download();
      imageBytes = buf;
    } catch {
      imageBytes = undefined;
    }
  }

  try {
    const aiResult = await runWithAiProviderFallback({
      itemId,
      ocrText: item.raw_text ?? null,
      imageBytes,
      mimeType: item.mime_type ?? "image/webp",
      userTimezone: timeZone,
      referenceDateIso: todayIso,
      locale,
      deterministicDraft,
    });

    const engine = aiResult.isFallback ? "deterministic_ocr" : "hybrid_ocr_ai";
    const saved = await saveExtractionResult({
      userId: user.uid,
      itemId,
      processingToken,
      extraction: aiResult.extraction,
      engine,
      modelUsed: aiResult.model,
      promptTokens: aiResult.usage.promptTokens,
      outputTokens: aiResult.usage.completionTokens,
      estimatedCostUsd: aiResult.usage.estimatedCostUsd,
    });

    if (!saved) {
      return NextResponse.json({ error: "Stale extraction lease rejected." }, { status: 409 });
    }

    if (aiResult.isFallback) {
      logWarn({ event: "ai.all_providers_fallback", itemId });
    } else {
      logInfo({
        event: "ai.enhancement_completed",
        itemId,
        provider: aiResult.provider,
        engine,
        durationMs: aiResult.latencyMs,
      });
    }

    const body = {
      ok: true,
      provider: aiResult.provider,
      model: aiResult.model,
      engine,
      isFallback: aiResult.isFallback,
    };
    await completeIdempotency(user.uid, "extract", idemKey, 200, body);
    return NextResponse.json(body);
  } catch (err) {
    const code = err instanceof Error ? err.message.slice(0, 64) : "extraction_failed";
    await failItemExtraction(
      user.uid,
      itemId,
      processingToken,
      code,
      "AI enhancement failed. Your local OCR extraction is still safe.",
      true
    );
    return NextResponse.json(
      { error: "AI enhancement failed. Local OCR details remain available.", code },
      { status: 502 }
    );
  }
}
