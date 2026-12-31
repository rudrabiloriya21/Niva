import { NextResponse } from "next/server";
import { CURRENT_AI_CONSENT_VERSION } from "@/lib/constants";
import { logInfo } from "@/lib/security/safe-log";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export async function POST() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { error } = await supabase.rpc("record_ai_consent", {
    p_version: CURRENT_AI_CONSENT_VERSION,
  });
  if (error) {
    return NextResponse.json({ error: "Could not record consent." }, { status: 500 });
  }

  logInfo({ event: "consent.ai_granted", status: "ok" });
  return NextResponse.json({ ok: true, version: CURRENT_AI_CONSENT_VERSION });
}

export async function DELETE() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { error } = await supabase.rpc("withdraw_ai_consent");
  if (error) {
    return NextResponse.json({ error: "Could not withdraw consent." }, { status: 500 });
  }

  logInfo({ event: "consent.ai_withdrawn", status: "ok" });
  return NextResponse.json({ ok: true });
}
