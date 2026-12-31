import { NextResponse } from "next/server";
import { getServerEnv } from "@/lib/env";
import { getAdminDb, getAdminStorage } from "@/lib/firebase/admin";
import { verifyBearerSecret } from "@/lib/security/timing";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const env = getServerEnv();
  if (!verifyBearerSecret(request.headers.get("Authorization"), env.cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getAdminDb();
  const nowIso = new Date().toISOString();
  let expiredPurged = 0;

  // Purge retention-expired item images
  const expiredSnap = await db
    .collection("items")
    .where("retention_until", "<=", nowIso)
    .limit(50)
    .get();

  for (const doc of expiredSnap.docs) {
    const sp = doc.data().storage_path as string | null;
    if (!sp) continue;
    try {
      await getAdminStorage().bucket().file(sp).delete({ ignoreNotFound: true });
      await doc.ref.update({
        storage_path: null,
        storage_deleted_at: nowIso,
        status: "retention_expired",
      });
      expiredPurged++;
    } catch {
      // retry next cycle
    }
  }

  // Clean expired rate_limits & idempotency_keys
  const [rlSnap, idemSnap] = await Promise.all([
    db.collection("rate_limits").where("expires_at", "<=", nowIso).limit(200).get(),
    db.collection("idempotency_keys").where("expires_at", "<=", nowIso).limit(200).get(),
  ]);

  const batch = db.batch();
  for (const d of rlSnap.docs) batch.delete(d.ref);
  for (const d of idemSnap.docs) batch.delete(d.ref);
  await batch.commit();

  return NextResponse.json({ ok: true, expiredPurged });
}
