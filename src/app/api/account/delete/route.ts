import { NextResponse } from "next/server";
import { z } from "zod";
import { STORAGE_BUCKET } from "@/lib/constants";
import { getServerEnv } from "@/lib/env";
import { logInfo, logWarn } from "@/lib/security/safe-log";
import { hashAuditUserId } from "@/lib/security/sha256";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

const DeleteSchema = z.object({
  confirmation: z.literal("DELETE MY ACCOUNT"),
});

async function purgeUserStorage(admin: ReturnType<typeof createAdminSupabaseClient>, userId: string): Promise<number> {
  let remaining = 0;
  const { data: items } = await admin
    .from("items")
    .select("storage_path")
    .eq("user_id", userId)
    .not("storage_path", "is", null);

  const paths = (items ?? [])
    .map((r) => r.storage_path)
    .filter((p): p is string => Boolean(p));

  for (let i = 0; i < paths.length; i += 100) {
    const batch = paths.slice(i, i + 100);
    const { error } = await admin.storage.from(STORAGE_BUCKET).remove(batch);
    if (error) {
      remaining += batch.length;
    }
  }
  return remaining;
}

export async function POST(request: Request) {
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

  const parsed = DeleteSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please type "DELETE MY ACCOUNT" exactly to confirm.' },
      { status: 400 }
    );
  }

  const env = getServerEnv();
  const admin = createAdminSupabaseClient();
  const userIdHash = hashAuditUserId(user.id, env.auditHashSalt);

  // 1. Immediately lock account against new writes/uploads/pushes
  await admin
    .from("profiles")
    .update({ account_status: "pending_deletion" })
    .eq("id", user.id);

  // 2. Create/upsert persistent recoverable deletion request
  const { data: reqRow } = await admin
    .from("deletion_requests")
    .upsert(
      {
        user_id: user.id,
        user_id_hash: userIdHash,
        status: "purging_storage",
        attempt_count: 1,
        next_retry_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      },
      { onConflict: "user_id" }
    )
    .select("id")
    .single();

  // 3. Attempt Storage purge immediately
  const remaining = await purgeUserStorage(admin, user.id);
  if (remaining > 0) {
    await admin
      .from("deletion_requests")
      .update({
        status: "purging_storage",
        storage_files_remaining: remaining,
        last_error_code: "storage_partial_failure",
      })
      .eq("user_id", user.id);

    await supabase.auth.signOut();
    logWarn({ event: "account.deletion_deferred_storage", count: remaining });
    return NextResponse.json(
      {
        ok: true,
        status: "pending_cleanup",
        requestId: reqRow?.id ?? null,
        message: "Account locked. Remaining files will be purged automatically.",
      },
      { status: 202 }
    );
  }

  // 4. Delete Auth user (cascades all DB rows)
  await admin
    .from("deletion_requests")
    .update({ status: "deleting_auth", storage_files_remaining: 0 })
    .eq("user_id", user.id);

  const { error: authErr } = await admin.auth.admin.deleteUser(user.id);
  if (authErr) {
    await admin
      .from("deletion_requests")
      .update({
        status: "deleting_auth",
        last_error_code: "auth_delete_failed",
      })
      .eq("user_id", user.id);

    await supabase.auth.signOut();
    return NextResponse.json(
      {
        ok: true,
        status: "pending_cleanup",
        requestId: reqRow?.id ?? null,
        message: "Files deleted. Account removal will complete automatically.",
      },
      { status: 202 }
    );
  }

  // 5. Mark audit record completed with zero PII (user_id nulled)
  await admin
    .from("deletion_requests")
    .update({
      user_id: null,
      status: "completed",
      completed_at: new Date().toISOString(),
      last_error_code: null,
    })
    .eq("user_id_hash", userIdHash);

  logInfo({ event: "account.deletion_completed", status: "ok" });
  return NextResponse.json({ ok: true, status: "completed" });
}
