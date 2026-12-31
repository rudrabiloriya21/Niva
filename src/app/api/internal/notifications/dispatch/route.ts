import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getServerEnv } from "@/lib/env";
import { getAdminDb } from "@/lib/firebase/admin";
import { sendSecureWebPush } from "@/lib/notifications/web-push";
import { logInfo } from "@/lib/security/safe-log";
import { verifyBearerSecret } from "@/lib/security/timing";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const env = getServerEnv();
  if (!verifyBearerSecret(request.headers.get("Authorization"), env.cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getAdminDb();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const workerId = `dispatch-${crypto.randomUUID().slice(0, 8)}`;

  const dueSnap = await db
    .collection("notifications")
    .where("status", "in", ["scheduled", "retry_pending", "processing"])
    .limit(50)
    .get();

  let sentCount = 0;
  let retryCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  for (const doc of dueSnap.docs) {
    const n = doc.data();
    const isDue =
      (n.status === "scheduled" && n.scheduled_for <= nowIso) ||
      (n.status === "retry_pending" && n.next_retry_at && n.next_retry_at <= nowIso) ||
      (n.status === "processing" && n.lease_until && n.lease_until < nowIso);
    if (!isDue) continue;

    // Expire overdue > 24h
    if (nowMs - new Date(n.scheduled_for).getTime() > 24 * 3600_000) {
      await doc.ref.update({
        status: "expired_overdue",
        claim_token: null,
        lease_until: null,
        last_error_code: "overdue_24h",
        updated_at: nowIso,
      });
      continue;
    }

    const claimToken = crypto.randomUUID();
    const claimed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      if (!fresh.exists) return null;
      const fd = fresh.data()!;
      const stillDue =
        (fd.status === "scheduled" && fd.scheduled_for <= nowIso) ||
        (fd.status === "retry_pending" && fd.next_retry_at && fd.next_retry_at <= nowIso) ||
        (fd.status === "processing" && fd.lease_until && fd.lease_until < nowIso);
      if (!stillDue) return null;

      const actionSnap = await tx.get(db.collection("actions").doc(fd.action_id));
      if (!actionSnap.exists || actionSnap.data()?.status !== "pending") {
        tx.update(doc.ref, { status: "canceled", updated_at: nowIso });
        return null;
      }

      const attemptCount = Number(fd.attempt_count ?? 0) + 1;
      tx.update(doc.ref, {
        status: "processing",
        claim_token: claimToken,
        attempt_count: attemptCount,
        lease_until: new Date(nowMs + 120_000).toISOString(),
        locked_by: workerId,
        updated_at: nowIso,
      });
      return {
        id: doc.id,
        user_id: String(fd.user_id),
        action_id: String(fd.action_id),
        max_attempts: Number(fd.max_attempts ?? 3),
        attempt_count: attemptCount,
        action_title: String(actionSnap.data()?.title ?? "Reminder"),
        is_delayed: nowMs - new Date(fd.scheduled_for).getTime() > 15 * 60_000,
      };
    });

    if (!claimed) continue;

    const subsSnap = await db
      .collection("push_subscriptions")
      .where("user_id", "==", claimed.user_id)
      .where("is_active", "==", true)
      .get();

    if (subsSnap.empty) {
      await doc.ref.update({
        status: "skipped_no_subscription",
        claim_token: null,
        lease_until: null,
        last_error_code: "no_active_subscription",
        updated_at: new Date().toISOString(),
      });
      skippedCount++;
      continue;
    }

    let anySent = false;
    let anyRetryable = false;
    let anyAmbiguous = false;
    let lastErrorCode: string | null = null;

    const payload = {
      notificationId: claimed.id,
      actionId: claimed.action_id,
      title: claimed.is_delayed ? `Missed reminder: ${claimed.action_title}` : claimed.action_title,
      body: "Open Niva to view or mark done.",
      delayed: claimed.is_delayed,
    };

    for (const subDoc of subsSnap.docs) {
      const sub = subDoc.data();
      const result = await sendSecureWebPush(
        { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
        payload
      );

      await db.collection("notification_attempts").add({
        notification_id: claimed.id,
        user_id: claimed.user_id,
        subscription_id: subDoc.id,
        attempt_number: claimed.attempt_count,
        outcome: result.outcome,
        http_status: result.httpStatus ?? null,
        error_code: result.errorCode ?? null,
        created_at: new Date().toISOString(),
      });

      if (result.outcome === "sent") {
        anySent = true;
        await subDoc.ref.update({ failure_count: 0, last_success_at: new Date().toISOString() });
      } else if (result.outcome === "gone") {
        await subDoc.ref.update({ is_active: false, deactivated_reason: result.errorCode ?? "http_410_gone" });
      } else if (result.outcome === "ambiguous") {
        anyAmbiguous = true;
        lastErrorCode = result.errorCode ?? "ambiguous_timeout";
      } else if (result.outcome === "retryable_error") {
        anyRetryable = true;
        lastErrorCode = result.errorCode ?? "retryable_error";
      } else {
        lastErrorCode = result.errorCode ?? "permanent_error";
        const newFailures = Number(sub.failure_count ?? 0) + 1;
        await subDoc.ref.update({
          failure_count: newFailures,
          is_active: newFailures < 5,
          deactivated_reason: newFailures >= 5 ? "repeated_errors" : null,
        });
      }
    }

    const maxAttempts = Number(claimed.max_attempts ?? 3);
    if (anySent) {
      await doc.ref.update({ status: "sent", sent_at: new Date().toISOString(), claim_token: null, lease_until: null, last_error_code: null });
      sentCount++;
    } else if ((anyRetryable && claimed.attempt_count < maxAttempts) || (anyAmbiguous && claimed.attempt_count < 2)) {
      const backoffMs = claimed.attempt_count === 1 ? 2 * 60_000 : 10 * 60_000;
      await doc.ref.update({ status: "retry_pending", next_retry_at: new Date(Date.now() + backoffMs).toISOString(), claim_token: null, lease_until: null, last_error_code: lastErrorCode });
      retryCount++;
    } else {
      await doc.ref.update({ status: "failed", claim_token: null, lease_until: null, last_error_code: lastErrorCode });
      failedCount++;
    }
  }

  logInfo({ event: "dispatch.batch_completed", status: `sent:${sentCount},retry:${retryCount},fail:${failedCount},skip:${skippedCount}` });
  return NextResponse.json({ ok: true, sent: sentCount, retry: retryCount, failed: failedCount, skipped: skippedCount });
}
