import { NextResponse } from "next/server";
import { getServerEnv } from "@/lib/env";
import { getAdminDb, isFirebaseAdminConfigured } from "@/lib/firebase/admin";
import { verifyBearerSecret } from "@/lib/security/timing";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const env = getServerEnv();
  const isDetailed = verifyBearerSecret(request.headers.get("Authorization"), env.cronSecret);

  if (!isDetailed || !isFirebaseAdminConfigured()) {
    return NextResponse.json({ ok: true, service: "niva", backend: "firebase" });
  }

  const db = getAdminDb();
  const [providersSnap, deletionsSnap] = await Promise.all([
    db.collection("ai_provider_state").get(),
    db.collection("deletion_requests").where("status", "!=", "completed").get(),
  ]);

  return NextResponse.json({
    ok: true,
    backend: "firebase",
    pending_or_failed_deletions: deletionsSnap.size,
    ai_providers: providersSnap.docs.map((d) => d.data()),
  });
}
