import { NextResponse } from "next/server";
import { STORAGE_BUCKET } from "@/lib/constants";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: allowed } = await supabase.rpc("check_my_rate_limit", {
    p_scope: "export",
  });
  if (allowed === false) {
    return NextResponse.json({ error: "Please wait before exporting again." }, { status: 429 });
  }

  const [
    profileRes,
    itemsRes,
    extractedRes,
    actionsRes,
    relationshipsRes,
    notificationsRes,
    activityRes,
  ] = await Promise.all([
    supabase.from("profiles").select("id, full_name, timezone, locale, currency, ai_consent_at, ai_consent_version, ai_consent_withdrawn_at, data_retention_days, created_at").eq("id", user.id).maybeSingle(),
    supabase.from("items").select("id, title, source_type, status, mime_type, file_size_bytes, storage_path, content_sha256, raw_text, captured_at, retention_until, created_at").eq("user_id", user.id).order("created_at", { ascending: false }),
    supabase.from("extracted_data").select("*").eq("user_id", user.id),
    supabase.from("actions").select("*").eq("user_id", user.id).order("created_at", { ascending: false }),
    supabase.from("relationships").select("*").eq("user_id", user.id),
    supabase.from("notifications").select("id, action_id, channel, scheduled_for, status, attempt_count, sent_at, last_error_code, created_at").eq("user_id", user.id),
    supabase.from("activity_logs").select("event_type, model_used, input_tokens, output_tokens, created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(500),
  ]);

  // Short-lived (15 min) signed URLs manifest for original uploaded files
  const filesManifest: Array<{ item_id: string; signed_url: string; expires_in_seconds: number }> = [];
  for (const item of itemsRes.data ?? []) {
    if (!item.storage_path) continue;
    const { data: signed } = await supabase.storage
      .from(STORAGE_BUCKET)
      .createSignedUrl(item.storage_path, 900);
    if (signed?.signedUrl) {
      filesManifest.push({
        item_id: item.id,
        signed_url: signed.signedUrl,
        expires_in_seconds: 900,
      });
    }
  }

  const exportPayload = {
    export_version: "niva-export-v1",
    exported_at: new Date().toISOString(),
    note: "Original images are linked in files_manifest with 15-minute signed URLs.",
    profile: profileRes.data ?? null,
    items: (itemsRes.data ?? []).map((item) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { storage_path, ...rest } = item;
      return rest;
    }),
    extracted_data: extractedRes.data ?? [],
    actions: actionsRes.data ?? [],
    relationships: relationshipsRes.data ?? [],
    notifications: notificationsRes.data ?? [],
    activity_logs: activityRes.data ?? [],
    files_manifest: filesManifest,
  };

  return new NextResponse(JSON.stringify(exportPayload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="niva-export-v1.json"',
    },
  });
}
