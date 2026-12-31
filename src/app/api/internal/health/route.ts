import { NextResponse } from "next/server";
import { getServerEnv } from "@/lib/env";
import { verifyBearerSecret } from "@/lib/security/timing";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const env = getServerEnv();
  const isDetailed = verifyBearerSecret(request.headers.get("Authorization"), env.cronSecret);

  if (!isDetailed) {
    return NextResponse.json({ ok: true, service: "niva" });
  }

  const admin = createAdminSupabaseClient();
  const tenMinAgo = new Date(Date.now() - 10 * 60_000).toISOString();
  const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();

  const [overdueRes, stuckRes, deletionsRes, providersRes] = await Promise.all([
    admin
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .in("status", ["scheduled", "retry_pending"])
      .lt("scheduled_for", tenMinAgo),
    admin
      .from("items")
      .select("id", { count: "exact", head: true })
      .eq("status", "processing")
      .lt("processing_started_at", fiveMinAgo),
    admin
      .from("deletion_requests")
      .select("id", { count: "exact", head: true })
      .not("status", "in", "(completed)"),
    admin.from("ai_provider_state").select("provider_name, state, consecutive_failures, open_until, last_error_code"),
  ]);

  return NextResponse.json({
    ok: true,
    overdue_notifications: overdueRes.count ?? 0,
    stuck_processing_items: stuckRes.count ?? 0,
    pending_or_failed_deletions: deletionsRes.count ?? 0,
    ai_providers: providersRes.data ?? [],
  });
}
