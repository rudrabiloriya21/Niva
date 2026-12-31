import { NextResponse } from "next/server";
import { CURRENT_AI_CONSENT_VERSION } from "@/lib/constants";
import { getAdminDb } from "@/lib/firebase/admin";
import { getServerUser } from "@/lib/firebase/server-auth";
import { logInfo } from "@/lib/security/safe-log";

export async function POST() {
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getAdminDb();
  const now = new Date().toISOString();
  await db.collection("profiles").doc(user.uid).update({
    ai_consent_at: now,
    ai_consent_version: CURRENT_AI_CONSENT_VERSION,
    ai_consent_withdrawn_at: null,
    updated_at: now,
  });
  await db.collection("activity_logs").add({
    user_id: user.uid,
    entity_type: "profile",
    entity_id: user.uid,
    event_type: "consent.ai_granted",
    version: CURRENT_AI_CONSENT_VERSION,
    created_at: now,
  });

  logInfo({ event: "consent.ai_granted", status: "ok" });
  return NextResponse.json({ ok: true, version: CURRENT_AI_CONSENT_VERSION });
}

export async function DELETE() {
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getAdminDb();
  const now = new Date().toISOString();
  await db.collection("profiles").doc(user.uid).update({
    ai_consent_withdrawn_at: now,
    updated_at: now,
  });
  await db.collection("activity_logs").add({
    user_id: user.uid,
    entity_type: "profile",
    entity_id: user.uid,
    event_type: "consent.ai_withdrawn",
    created_at: now,
  });

  logInfo({ event: "consent.ai_withdrawn", status: "ok" });
  return NextResponse.json({ ok: true });
}
