import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerEnv } from "@/lib/env";
import { getAdminAuth, getAdminDb, getAdminStorage } from "@/lib/firebase/admin";
import { SESSION_COOKIE_NAME, getServerUser } from "@/lib/firebase/server-auth";
import { logInfo } from "@/lib/security/safe-log";
import { hashAuditUserId } from "@/lib/security/sha256";

export const runtime = "nodejs";

const DeleteSchema = z.object({
  confirmation: z.literal("DELETE MY ACCOUNT"),
});

async function deleteCollectionForUser(collection: string, userId: string) {
  const db = getAdminDb();
  const snap = await db.collection(collection).where("user_id", "==", userId).get();
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    for (const d of snap.docs.slice(i, i + 400)) {
      batch.delete(d.ref);
    }
    await batch.commit();
  }
}

export async function POST(request: Request) {
  const user = await getServerUser();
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
  const db = getAdminDb();
  const uidHash = hashAuditUserId(user.uid, env.auditHashSalt);
  const now = new Date().toISOString();

  await db.collection("profiles").doc(user.uid).update({
    account_status: "pending_deletion",
    updated_at: now,
  });

  const reqRef = db.collection("deletion_requests").doc(uidHash.slice(0, 32));
  await reqRef.set({
    user_id: user.uid,
    user_id_hash: uidHash,
    status: "purging_storage",
    attempt_count: 1,
    requested_at: now,
    updated_at: now,
  });

  // Purge Storage files for user
  const itemsSnap = await db.collection("items").where("user_id", "==", user.uid).get();
  for (const doc of itemsSnap.docs) {
    const sp = doc.data().storage_path as string | null;
    if (sp) {
      await getAdminStorage()
        .bucket()
        .file(sp)
        .delete({ ignoreNotFound: true })
        .catch(() => {});
    }
  }

  // Delete all user-owned Firestore collections
  const collections = [
    "items",
    "extracted_data",
    "actions",
    "relationships",
    "push_subscriptions",
    "notifications",
    "notification_attempts",
    "activity_logs",
    "usage_counters",
    "quota_reservations",
    "idempotency_keys",
  ];
  for (const col of collections) {
    await deleteCollectionForUser(col, user.uid);
  }
  await db.collection("profiles").doc(user.uid).delete();

  await reqRef.update({ status: "deleting_auth", updated_at: new Date().toISOString() });
  await getAdminAuth().deleteUser(user.uid);
  await reqRef.update({
    user_id: null,
    status: "completed",
    completed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  logInfo({ event: "account.deletion_completed", status: "ok" });
  const response = NextResponse.json({ ok: true, status: "completed" });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}
