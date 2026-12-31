import { NextResponse } from "next/server";
import { STORAGE_BUCKET } from "@/lib/constants";
import { getServerEnv } from "@/lib/env";
import { logInfo } from "@/lib/security/safe-log";
import { verifyBearerSecret } from "@/lib/security/timing";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const env = getServerEnv();
  if (!verifyBearerSecret(request.headers.get("Authorization"), env.cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createAdminSupabaseClient();
  let deletionsProcessed = 0;
  let expiredPurged = 0;

  // 1. Retry pending/partial account deletion requests
  const { data: pendingDeletes } = await admin
    .from("deletion_requests")
    .select("*")
    .not("status", "in", "(completed,failed)")
    .lte("next_retry_at", new Date().toISOString())
    .limit(10);

  for (const req of pendingDeletes ?? []) {
    if (!req.user_id) {
      await admin
        .from("deletion_requests")
        .update({ status: "completed", completed_at: new Date().toISOString() })
        .eq("id", req.id);
      continue;
    }

    const attempts = (req.attempt_count ?? 0) + 1;
    const { data: items } = await admin
      .from("items")
      .select("storage_path")
      .eq("user_id", req.user_id)
      .not("storage_path", "is", null);

    const paths = (items ?? []).map((r) => r.storage_path).filter((p): p is string => Boolean(p));
    let remaining = 0;
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100);
      const { error } = await admin.storage.from(STORAGE_BUCKET).remove(batch);
      if (error) remaining += batch.length;
    }

    if (remaining > 0) {
      await admin
        .from("deletion_requests")
        .update({
          status: attempts >= req.max_attempts ? "failed" : "purging_storage",
          attempt_count: attempts,
          storage_files_remaining: remaining,
          last_error_code: "storage_purge_retry",
          next_retry_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        })
        .eq("id", req.id);
      continue;
    }

    const { error: authErr } = await admin.auth.admin.deleteUser(req.user_id);
    if (authErr) {
      await admin
        .from("deletion_requests")
        .update({
          status: attempts >= req.max_attempts ? "failed" : "deleting_auth",
          attempt_count: attempts,
          storage_files_remaining: 0,
          last_error_code: "auth_delete_retry",
          next_retry_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        })
        .eq("id", req.id);
      continue;
    }

    await admin
      .from("deletion_requests")
      .update({
        user_id: null,
        status: "completed",
        attempt_count: attempts,
        storage_files_remaining: 0,
        completed_at: new Date().toISOString(),
        last_error_code: null,
      })
      .eq("id", req.id);
    deletionsProcessed++;
  }

  // 2. Purge retention-expired item images via Storage API
  const { data: expiredItems } = await admin
    .from("items")
    .select("id, storage_path")
    .lte("retention_until", new Date().toISOString())
    .is("storage_deleted_at", null)
    .not("storage_path", "is", null)
    .limit(50);

  for (const item of expiredItems ?? []) {
    if (!item.storage_path) continue;
    const { error } = await admin.storage.from(STORAGE_BUCKET).remove([item.storage_path]);
    if (!error) {
      await admin
        .from("items")
        .update({
          storage_deleted_at: new Date().toISOString(),
          storage_path: null,
          status: "retention_expired",
        })
        .eq("id", item.id);
      expiredPurged++;
    }
  }

  // 3. Clean expired idempotency keys & old rate-limit windows
  await Promise.all([
    admin.from("idempotency_keys").delete().lt("expires_at", new Date().toISOString()),
    admin
      .from("rate_limits")
      .delete()
      .lt("window_start", new Date(Date.now() - 2 * 3600_000).toISOString()),
  ]);

  logInfo({
    event: "maintenance.completed",
    count: deletionsProcessed + expiredPurged,
  });

  return NextResponse.json({
    ok: true,
    deletionsProcessed,
    expiredPurged,
  });
}
