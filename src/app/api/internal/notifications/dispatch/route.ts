import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getServerEnv } from "@/lib/env";
import { sendSecureWebPush } from "@/lib/notifications/web-push";
import { logInfo, logWarn } from "@/lib/security/safe-log";
import { verifyBearerSecret } from "@/lib/security/timing";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const maxDuration = 30;

interface ClaimedNotification {
  id: string;
  user_id: string;
  action_id: string;
  claim_token: string;
  attempt_count: number;
  max_attempts: number;
  scheduled_for: string;
  action_title: string;
  action_type: string;
  is_delayed: boolean;
}

export async function POST(request: Request) {
  const env = getServerEnv();
  if (!verifyBearerSecret(request.headers.get("Authorization"), env.cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createAdminSupabaseClient();
  const workerId = `dispatch-${crypto.randomUUID().slice(0, 8)}`;

  const { data: claimed, error: claimError } = await admin.rpc(
    "claim_due_notifications",
    {
      p_batch_size: 25,
      p_worker_id: workerId,
      p_lease_seconds: 120,
    }
  );

  if (claimError) {
    logWarn({ event: "dispatch.claim_failed", errorCode: "rpc_claim_error" });
    return NextResponse.json({ error: "Claim failed" }, { status: 500 });
  }

  const rows = (claimed ?? []) as ClaimedNotification[];
  let sentCount = 0;
  let retryCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  for (const notif of rows) {
    const { data: subs } = await admin
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth, failure_count")
      .eq("user_id", notif.user_id)
      .eq("is_active", true);

    if (!subs || subs.length === 0) {
      await admin.rpc("finalize_notification_delivery", {
        p_notification_id: notif.id,
        p_claim_token: notif.claim_token,
        p_status: "skipped_no_subscription",
        p_next_retry_at: null,
        p_error_code: "no_active_subscription",
      });
      skippedCount++;
      continue;
    }

    let anySent = false;
    let anyRetryable = false;
    let anyAmbiguous = false;
    let lastErrorCode: string | null = null;

    const payload = {
      notificationId: notif.id,
      actionId: notif.action_id,
      title: notif.is_delayed ? `Missed reminder: ${notif.action_title}` : notif.action_title,
      body: "Open Niva to view or mark done.",
      delayed: notif.is_delayed,
    };

    for (const sub of subs) {
      const result = await sendSecureWebPush(
        { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
        payload
      );

      await admin.from("notification_attempts").insert({
        notification_id: notif.id,
        user_id: notif.user_id,
        subscription_id: sub.id,
        attempt_number: notif.attempt_count,
        outcome: result.outcome,
        http_status: result.httpStatus ?? null,
        error_code: result.errorCode ?? null,
      });

      if (result.outcome === "sent") {
        anySent = true;
        await admin
          .from("push_subscriptions")
          .update({ failure_count: 0, last_success_at: new Date().toISOString() })
          .eq("id", sub.id);
      } else if (result.outcome === "gone") {
        await admin
          .from("push_subscriptions")
          .update({ is_active: false, deactivated_reason: result.errorCode ?? "http_410_gone" })
          .eq("id", sub.id);
      } else if (result.outcome === "ambiguous") {
        anyAmbiguous = true;
        lastErrorCode = result.errorCode ?? "ambiguous_timeout";
      } else if (result.outcome === "retryable_error") {
        anyRetryable = true;
        lastErrorCode = result.errorCode ?? "retryable_error";
      } else {
        lastErrorCode = result.errorCode ?? "permanent_error";
        const newFailures = (sub.failure_count ?? 0) + 1;
        await admin
          .from("push_subscriptions")
          .update({
            failure_count: newFailures,
            is_active: newFailures < 5,
            deactivated_reason: newFailures >= 5 ? "repeated_errors" : null,
          })
          .eq("id", sub.id);
      }
    }

    if (anySent) {
      await admin.rpc("finalize_notification_delivery", {
        p_notification_id: notif.id,
        p_claim_token: notif.claim_token,
        p_status: "sent",
        p_next_retry_at: null,
        p_error_code: null,
      });
      sentCount++;
    } else if (
      (anyRetryable && notif.attempt_count < notif.max_attempts) ||
      (anyAmbiguous && notif.attempt_count < 2) // Retry ambiguous timeout at most once!
    ) {
      const backoffMs = notif.attempt_count === 1 ? 2 * 60_000 : 10 * 60_000;
      await admin.rpc("finalize_notification_delivery", {
        p_notification_id: notif.id,
        p_claim_token: notif.claim_token,
        p_status: "retry_pending",
        p_next_retry_at: new Date(Date.now() + backoffMs).toISOString(),
        p_error_code: lastErrorCode,
      });
      retryCount++;
    } else {
      await admin.rpc("finalize_notification_delivery", {
        p_notification_id: notif.id,
        p_claim_token: notif.claim_token,
        p_status: "failed",
        p_next_retry_at: null,
        p_error_code: lastErrorCode,
      });
      failedCount++;
    }
  }

  logInfo({
    event: "dispatch.batch_completed",
    count: rows.length,
    status: `sent:${sentCount},retry:${retryCount},fail:${failedCount},skip:${skippedCount}`,
  });

  return NextResponse.json({
    ok: true,
    claimed: rows.length,
    sent: sentCount,
    retry: retryCount,
    failed: failedCount,
    skipped: skippedCount,
  });
}
