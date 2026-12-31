import "server-only";
import crypto from "node:crypto";
import { getAdminDb } from "./admin";
import type { NormalizedExtraction } from "../extraction/deterministic-parser";

const RATE_LIMITS: Record<string, number> = {
  upload: 10,
  extract: 5,
  approve: 30,
  push_subscribe: 10,
  export: 3,
};

export function utcMonthKey(date: Date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export async function checkRateLimit(userId: string, scope: keyof typeof RATE_LIMITS): Promise<boolean> {
  const max = RATE_LIMITS[scope];
  const windowIdx = Math.floor(Date.now() / 60_000);
  const docId = `${userId}_${scope}_${windowIdx}`;
  const db = getAdminDb();
  const ref = db.collection("rate_limits").doc(docId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? Number(snap.data()?.count ?? 0) : 0;
    const next = current + 1;
    tx.set(ref, {
      user_id: userId,
      scope,
      count: next,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    return next <= max;
  });
}

export type IdempotencyResult =
  | { state: "acquired" }
  | { state: "replay"; status: number; body: unknown }
  | { state: "conflict" }
  | { state: "mismatch" }
  | { state: "skip" };

export async function acquireIdempotency(
  userId: string,
  scope: string,
  key: string | null,
  requestHash: string
): Promise<IdempotencyResult> {
  if (!key) return { state: "skip" };
  const trimmed = key.trim();
  if (trimmed.length < 8 || trimmed.length > 128) return { state: "skip" };

  const db = getAdminDb();
  const docId = `${userId}_${scope}_${crypto.createHash("sha256").update(trimmed).digest("hex").slice(0, 32)}`;
  const ref = db.collection("idempotency_keys").doc(docId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.set(ref, {
        user_id: userId,
        scope,
        request_hash: requestHash,
        status: "in_progress",
        locked_until: new Date(Date.now() + 60_000).toISOString(),
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
      });
      return { state: "acquired" as const };
    }
    const data = snap.data()!;
    if (data.request_hash !== requestHash) return { state: "mismatch" as const };
    if (data.status === "completed") {
      return {
        state: "replay" as const,
        status: Number(data.response_status ?? 200),
        body: data.response_body ?? {},
      };
    }
    if (data.locked_until && new Date(data.locked_until).getTime() > Date.now()) {
      return { state: "conflict" as const };
    }
    tx.update(ref, { locked_until: new Date(Date.now() + 60_000).toISOString() });
    return { state: "acquired" as const };
  });
}

export async function completeIdempotency(
  userId: string,
  scope: string,
  key: string | null,
  status: number,
  body: unknown
): Promise<void> {
  if (!key) return;
  const trimmed = key.trim();
  if (trimmed.length < 8 || trimmed.length > 128) return;
  const docId = `${userId}_${scope}_${crypto.createHash("sha256").update(trimmed).digest("hex").slice(0, 32)}`;
  await getAdminDb().collection("idempotency_keys").doc(docId).update({
    status: "completed",
    response_status: status,
    response_body: body,
  });
}

export async function beginItemExtraction(
  userId: string,
  itemId: string,
  processingToken: string,
  quotaType: "ocr" | "ai",
  leaseSeconds = 90
): Promise<"ok" | "quota_exceeded" | "already_processing" | "not_found"> {
  const db = getAdminDb();
  const itemRef = db.collection("items").doc(itemId);
  const profileRef = db.collection("profiles").doc(userId);
  const month = utcMonthKey();
  const usageRef = db.collection("usage_counters").doc(`${userId}_${month}`);
  const resRef = db.collection("quota_reservations").doc(processingToken);

  return db.runTransaction(async (tx) => {
    const [itemSnap, profileSnap, usageSnap] = await Promise.all([
      tx.get(itemRef),
      tx.get(profileRef),
      tx.get(usageRef),
    ]);

    if (!itemSnap.exists || !profileSnap.exists) return "not_found";
    const item = itemSnap.data()!;
    const profile = profileSnap.data()!;
    if (item.user_id !== userId || profile.account_status !== "active") return "not_found";

    const leaseActive =
      item.status === "processing" &&
      item.processing_lease_until &&
      new Date(item.processing_lease_until).getTime() > Date.now();
    if (leaseActive) return "already_processing";

    const usage = usageSnap.exists ? usageSnap.data()! : { captures_used: 0, ai_calls_used: 0 };
    const limit =
      quotaType === "ai"
        ? Number(profile.monthly_ai_limit ?? 10)
        : Number(profile.monthly_capture_limit ?? 100);
    const used =
      quotaType === "ai"
        ? Number(usage.ai_calls_used ?? 0)
        : Number(usage.captures_used ?? 0);

    if (used >= limit) {
      tx.update(itemRef, {
        status: "failed",
        processing_token: null,
        processing_lease_until: null,
        error_code: "quota_exceeded",
        error_message:
          quotaType === "ai"
            ? "Monthly AI enhancement limit reached."
            : "Monthly capture limit reached.",
        updated_at: new Date().toISOString(),
      });
      return "quota_exceeded";
    }

    const nowIso = new Date().toISOString();
    tx.update(itemRef, {
      status: "processing",
      processing_token: processingToken,
      processing_started_at: nowIso,
      processing_lease_until: new Date(Date.now() + leaseSeconds * 1000).toISOString(),
      processing_attempts: Number(item.processing_attempts ?? 0) + 1,
      error_code: null,
      error_message: null,
      updated_at: nowIso,
    });

    tx.set(
      usageRef,
      {
        user_id: userId,
        period_month: month,
        captures_used: quotaType === "ocr" ? Number(usage.captures_used ?? 0) + 1 : Number(usage.captures_used ?? 0),
        ai_calls_used: quotaType === "ai" ? Number(usage.ai_calls_used ?? 0) + 1 : Number(usage.ai_calls_used ?? 0),
        updated_at: nowIso,
      },
      { merge: true }
    );

    tx.set(resRef, {
      user_id: userId,
      item_id: itemId,
      processing_token: processingToken,
      period_month: month,
      quota_type: quotaType,
      status: "reserved",
      created_at: nowIso,
    });

    return "ok";
  });
}

export async function saveExtractionResult(params: {
  userId: string;
  itemId: string;
  processingToken: string;
  extraction: NormalizedExtraction;
  engine: "deterministic_ocr" | "ai_provider" | "hybrid_ocr_ai" | "manual";
  modelUsed: string;
  promptTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}): Promise<boolean> {
  const db = getAdminDb();
  const itemRef = db.collection("items").doc(params.itemId);
  const extractedRef = db.collection("extracted_data").doc(params.itemId);
  const resRef = db.collection("quota_reservations").doc(params.processingToken);

  return db.runTransaction(async (tx) => {
    const itemSnap = await tx.get(itemRef);
    if (!itemSnap.exists) return false;
    const item = itemSnap.data()!;
    if (item.user_id !== params.userId || item.processing_token !== params.processingToken) {
      return false; // Fencing check rejected stale worker!
    }

    const oldSuggestedSnap = await tx.get(
      db
        .collection("actions")
        .where("user_id", "==", params.userId)
        .where("source_item_id", "==", params.itemId)
        .where("status", "==", "suggested")
    );

    const nowIso = new Date().toISOString();
    const itemStatus = params.extraction.needs_clarification ? "needs_clarification" : "extracted";

    tx.update(itemRef, {
      status: itemStatus,
      title: params.extraction.title || item.title,
      processing_token: null,
      processing_lease_until: null,
      error_code: null,
      error_message: null,
      updated_at: nowIso,
    });

    tx.update(resRef, { status: "consumed", resolved_at: nowIso });

    const { suggested_actions, ...extractedFields } = params.extraction;
    tx.set(extractedRef, {
      item_id: params.itemId,
      user_id: params.userId,
      ...extractedFields,
      extraction_engine: params.engine,
      model_used: params.modelUsed,
      user_corrected: false,
      correction_history: [],
      updated_at: nowIso,
      created_at: nowIso,
    });

    for (const oldDoc of oldSuggestedSnap.docs) {
      tx.delete(oldDoc.ref);
    }

    for (const s of suggested_actions) {
      const actionRef = db.collection("actions").doc();
      tx.set(actionRef, {
        id: actionRef.id,
        user_id: params.userId,
        source_item_id: params.itemId,
        suggestion_key: s.suggestion_key,
        action_type: s.action_type,
        title: s.title,
        description: s.description,
        status: "suggested",
        priority: s.priority,
        due_at: s.due_at,
        remind_at: s.remind_at,
        schedule_version: 0,
        created_at: nowIso,
        updated_at: nowIso,
      });
      const relRef = db.collection("relationships").doc();
      tx.set(relRef, {
        id: relRef.id,
        user_id: params.userId,
        source_type: "item",
        source_id: params.itemId,
        target_type: "action",
        target_id: actionRef.id,
        relation_type: "generates",
        created_at: nowIso,
      });
    }

    const logRef = db.collection("activity_logs").doc();
    tx.set(logRef, {
      user_id: params.userId,
      entity_type: "item",
      entity_id: params.itemId,
      event_type: "extraction.completed",
      model_used: params.modelUsed,
      input_tokens: params.promptTokens,
      output_tokens: params.outputTokens,
      estimated_cost_usd: params.estimatedCostUsd,
      engine: params.engine,
      created_at: nowIso,
    });

    return true;
  });
}

export async function failItemExtraction(
  userId: string,
  itemId: string,
  processingToken: string,
  errorCode: string,
  errorMessage: string,
  releaseQuota = true
): Promise<void> {
  const db = getAdminDb();
  const itemRef = db.collection("items").doc(itemId);
  const resRef = db.collection("quota_reservations").doc(processingToken);

  await db.runTransaction(async (tx) => {
    const [itemSnap, resSnap] = await Promise.all([tx.get(itemRef), tx.get(resRef)]);
    if (!itemSnap.exists) return;
    const item = itemSnap.data()!;
    if (item.user_id !== userId || item.processing_token !== processingToken) return;

    const nowIso = new Date().toISOString();
    tx.update(itemRef, {
      status: "failed",
      processing_token: null,
      processing_lease_until: null,
      error_code: errorCode.slice(0, 64),
      error_message: errorMessage.slice(0, 300),
      updated_at: nowIso,
    });

    if (resSnap.exists && resSnap.data()?.status === "reserved") {
      const res = resSnap.data()!;
      if (releaseQuota) {
        tx.update(resRef, { status: "released", resolved_at: nowIso });
        const usageRef = db.collection("usage_counters").doc(`${userId}_${res.period_month}`);
        const usageSnap = await tx.get(usageRef);
        if (usageSnap.exists) {
          const field = res.quota_type === "ai" ? "ai_calls_used" : "captures_used";
          const next = Math.max(0, Number(usageSnap.data()?.[field] ?? 0) - 1);
          tx.update(usageRef, { [field]: next, updated_at: nowIso });
        }
      } else {
        tx.update(resRef, { status: "consumed", resolved_at: nowIso });
      }
    }
  });
}

export async function approveActionAndSchedule(params: {
  userId: string;
  actionId: string;
  title?: string;
  description?: string | null;
  remindAt?: string | null;
  dueAt?: string | null;
}) {
  const db = getAdminDb();
  const actionRef = db.collection("actions").doc(params.actionId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(actionRef);
    if (!snap.exists) return null;
    const current = snap.data()!;
    if (current.user_id !== params.userId) return null;
    if (!["suggested", "pending", "snoozed"].includes(current.status)) return null;

    const existingNotifs = await tx.get(
      db
        .collection("notifications")
        .where("user_id", "==", params.userId)
        .where("action_id", "==", params.actionId)
        .where("status", "in", ["scheduled", "retry_pending", "processing"])
    );

    const nowIso = new Date().toISOString();
    const nextVersion = Number(current.schedule_version ?? 0) + 1;
    const updated = {
      ...current,
      title: params.title?.trim() ? params.title.trim().slice(0, 200) : current.title,
      description: params.description !== undefined ? params.description : current.description,
      remind_at: params.remindAt !== undefined ? params.remindAt : current.remind_at,
      due_at: params.dueAt !== undefined ? params.dueAt : current.due_at,
      status: "pending",
      schedule_version: nextVersion,
      approved_at: current.approved_at ?? nowIso,
      updated_at: nowIso,
    };

    tx.set(actionRef, updated);

    for (const d of existingNotifs.docs) {
      tx.update(d.ref, { status: "canceled", claim_token: null, lease_until: null, updated_at: nowIso });
    }

    if (updated.remind_at) {
      const dedupeKey = `${params.actionId}:v${nextVersion}`;
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        id: notifRef.id,
        user_id: params.userId,
        action_id: params.actionId,
        channel: "web_push",
        dedupe_key: dedupeKey,
        scheduled_for: updated.remind_at,
        status: "scheduled",
        attempt_count: 0,
        max_attempts: 3,
        next_retry_at: null,
        claim_token: null,
        lease_until: null,
        locked_by: null,
        sent_at: null,
        last_error_code: null,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }

    return updated;
  });
}

export async function transitionAction(
  userId: string,
  actionId: string,
  newStatus: "completed" | "dismissed" | "pending",
  remindAt?: string | null
) {
  const db = getAdminDb();
  const actionRef = db.collection("actions").doc(actionId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(actionRef);
    if (!snap.exists) return null;
    const current = snap.data()!;
    if (current.user_id !== userId) return null;

    const existingNotifs = await tx.get(
      db
        .collection("notifications")
        .where("user_id", "==", userId)
        .where("action_id", "==", actionId)
        .where("status", "in", ["scheduled", "retry_pending", "processing"])
    );

    const nowIso = new Date().toISOString();
    const bump = newStatus === "pending" && Boolean(remindAt);
    const nextVersion = Number(current.schedule_version ?? 0) + (bump ? 1 : 0);

    const updated = {
      ...current,
      status: newStatus,
      completed_at: newStatus === "completed" ? nowIso : null,
      remind_at: newStatus === "pending" && remindAt ? remindAt : current.remind_at,
      schedule_version: nextVersion,
      updated_at: nowIso,
    };

    tx.set(actionRef, updated);

    for (const d of existingNotifs.docs) {
      tx.update(d.ref, { status: "canceled", claim_token: null, lease_until: null, updated_at: nowIso });
    }

    if (newStatus === "pending" && remindAt) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        id: notifRef.id,
        user_id: userId,
        action_id: actionId,
        channel: "web_push",
        dedupe_key: `${actionId}:v${nextVersion}`,
        scheduled_for: remindAt,
        status: "scheduled",
        attempt_count: 0,
        max_attempts: 3,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }

    return updated;
  });
}
