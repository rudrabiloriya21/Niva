import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  CURRENT_AI_CONSENT_VERSION,
  DEFAULT_LOCALE,
  DEFAULT_TIMEZONE,
  STORAGE_BUCKET,
} from "@/lib/constants";
import {
  hasExternalAiProviderConfigured,
  runWithAiProviderFallback,
} from "@/lib/ai/registry";
import { parseDocumentDeterministically } from "@/lib/extraction/deterministic-parser";
import { getTodayIsoInTimeZone } from "@/lib/format";
import {
  acquireIdempotencyKey,
  completeIdempotencyKey,
} from "@/lib/security/idempotency";
import { logInfo, logWarn } from "@/lib/security/safe-log";
import { sha256Hex } from "@/lib/security/sha256";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 30;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: itemId } = await context.params;
  if (!UUID_RE.test(itemId)) {
    return NextResponse.json({ error: "Invalid item ID." }, { status: 400 });
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let mode: "deterministic" | "ai" = "ai";
  try {
    const body = (await request.json()) as { mode?: string };
    if (body?.mode === "deterministic") mode = "deterministic";
  } catch {
    // default mode = 'ai'
  }

  const { data: allowed } = await supabase.rpc("check_my_rate_limit", {
    p_scope: "extract",
  });
  if (allowed === false) {
    return NextResponse.json(
      { error: "Too many extraction requests. Please wait a minute." },
      { status: 429 }
    );
  }

  const idemKey = request.headers.get("Idempotency-Key");
  const requestHash = sha256Hex(`${itemId}:${mode}`);
  const idem = await acquireIdempotencyKey(supabase, user.id, "extract", idemKey, requestHash);
  if (idem.state === "replay") return NextResponse.json(idem.body, { status: idem.status });
  if (idem.state === "conflict") {
    return NextResponse.json({ error: "Extraction already in progress." }, { status: 409 });
  }
  if (idem.state === "mismatch") {
    return NextResponse.json({ error: "Idempotency key mismatch." }, { status: 422 });
  }

  const [{ data: item }, { data: profile }] = await Promise.all([
    supabase
      .from("items")
      .select("id, storage_path, mime_type, raw_text")
      .eq("id", itemId)
      .eq("user_id", user.id)
      .maybeSingle(),
    supabase
      .from("profiles")
      .select("timezone, locale, account_status, ai_consent_at, ai_consent_version, ai_consent_withdrawn_at")
      .eq("id", user.id)
      .maybeSingle(),
  ]);

  if (!item || !profile || profile.account_status !== "active") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Enforce explicit AI consent ONLY when calling optional external AI
  if (mode === "ai") {
    const hasConfigured = await hasExternalAiProviderConfigured();
    if (!hasConfigured) {
      return NextResponse.json(
        {
          error: "No external AI provider is configured. You can review the OCR extraction or edit details manually.",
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
          error: "Please accept external AI processing consent before enhancing with AI.",
          code: "consent_required",
        },
        { status: 403 }
      );
    }
  }

  const processingToken = crypto.randomUUID();
  const admin = createAdminSupabaseClient();

  const { data: claimState } = await admin.rpc("begin_item_extraction", {
    p_user_id: user.id,
    p_item_id: itemId,
    p_processing_token: processingToken,
    p_lease_seconds: 90,
    p_quota_type: mode === "ai" ? "ai" : "ocr",
  });

  if (claimState === "already_processing") {
    return NextResponse.json(
      { error: "This item is already being processed." },
      { status: 409 }
    );
  }
  if (claimState === "quota_exceeded") {
    return NextResponse.json(
      {
        error:
          mode === "ai"
            ? "Monthly AI enhancement limit reached. Local OCR extraction and manual editing remain available."
            : "Monthly capture limit reached.",
        code: "quota_exceeded",
      },
      { status: 429 }
    );
  }
  if (claimState !== "ok") {
    return NextResponse.json({ error: "Could not start extraction." }, { status: 400 });
  }

  const timeZone = profile.timezone ?? DEFAULT_TIMEZONE;
  const locale = profile.locale ?? DEFAULT_LOCALE;
  const todayIso = getTodayIsoInTimeZone(timeZone);
  const deterministicDraft = parseDocumentDeterministically(item.raw_text, {
    timeZone,
    referenceDateIso: todayIso,
    verifierName: item.raw_text ? "tesseract-client" : "manual-only",
  });

  if (mode === "deterministic") {
    const itemStatus = deterministicDraft.needs_clarification ? "needs_clarification" : "extracted";
    await admin.rpc("save_extraction_result", {
      p_user_id: user.id,
      p_item_id: itemId,
      p_processing_token: processingToken,
      p_item_title: deterministicDraft.title,
      p_item_status: itemStatus,
      p_extracted: { ...deterministicDraft },
      p_suggested_actions: deterministicDraft.suggested_actions,
      p_extraction_engine: "deterministic_ocr",
      p_model_used: "deterministic-parser-v3",
      p_prompt_tokens: 0,
      p_output_tokens: 0,
      p_estimated_cost_usd: 0,
    });
    const body = { ok: true, engine: "deterministic_ocr", status: itemStatus };
    await completeIdempotencyKey(supabase, user.id, "extract", idemKey, 200, body);
    return NextResponse.json(body);
  }

  // Optional AI mode: load bytes only if OCR text is too short (saves 2,048 visual tokens!)
  let imageBytes: Buffer | undefined;
  const ocrTooShort = (item.raw_text ?? "").replace(/\s+/g, "").length < 40;
  if (ocrTooShort && item.storage_path) {
    const { data: blob } = await supabase.storage
      .from(STORAGE_BUCKET)
      .download(item.storage_path);
    if (blob) {
      imageBytes = Buffer.from(await blob.arrayBuffer());
    }
  }

  try {
    const aiResult = await runWithAiProviderFallback({
      itemId,
      ocrText: item.raw_text,
      imageBytes,
      mimeType: (item.mime_type as "image/jpeg" | "image/png" | "image/webp") ?? "image/webp",
      userTimezone: timeZone,
      referenceDateIso: todayIso,
      locale,
      deterministicDraft,
    });

    const engine = aiResult.isFallback ? "deterministic_ocr" : "hybrid_ocr_ai";
    const itemStatus = aiResult.extraction.needs_clarification ? "needs_clarification" : "extracted";

    const { data: saved } = await admin.rpc("save_extraction_result", {
      p_user_id: user.id,
      p_item_id: itemId,
      p_processing_token: processingToken,
      p_item_title: aiResult.extraction.title,
      p_item_status: itemStatus,
      p_extracted: { ...aiResult.extraction },
      p_suggested_actions: aiResult.extraction.suggested_actions,
      p_extraction_engine: engine,
      p_model_used: aiResult.model,
      p_prompt_tokens: aiResult.usage.promptTokens,
      p_output_tokens: aiResult.usage.completionTokens,
      p_estimated_cost_usd: aiResult.usage.estimatedCostUsd,
    });

    if (!saved) {
      return NextResponse.json({ error: "Stale extraction lease rejected." }, { status: 409 });
    }

    // If every external provider failed and we fell back to deterministic, release AI quota!
    if (aiResult.isFallback) {
      await admin
        .from("quota_reservations")
        .update({ status: "released", resolved_at: new Date().toISOString() })
        .eq("user_id", user.id)
        .eq("item_id", itemId)
        .eq("processing_token", processingToken);
      logWarn({ event: "ai.all_providers_fallback", itemId });
    } else {
      logInfo({
        event: "ai.enhancement_completed",
        itemId,
        provider: aiResult.provider,
        engine,
        durationMs: aiResult.latencyMs,
        promptTokens: aiResult.usage.promptTokens,
        completionTokens: aiResult.usage.completionTokens,
      });
    }

    const body = {
      ok: true,
      provider: aiResult.provider,
      model: aiResult.model,
      engine,
      isFallback: aiResult.isFallback,
      status: itemStatus,
    };
    await completeIdempotencyKey(supabase, user.id, "extract", idemKey, 200, body);
    return NextResponse.json(body);
  } catch (err) {
    const code = err instanceof Error ? err.message.slice(0, 64) : "extraction_failed";
    await admin.rpc("fail_item_extraction", {
      p_user_id: user.id,
      p_item_id: itemId,
      p_processing_token: processingToken,
      p_error_code: code,
      p_error_message: "AI enhancement failed. Your local OCR extraction is still safe.",
      p_release_quota: true,
    });
    return NextResponse.json(
      { error: "AI enhancement failed. Local OCR details remain available.", code },
      { status: 502 }
    );
  }
}
