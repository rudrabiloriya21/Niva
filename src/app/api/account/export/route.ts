import { NextResponse } from "next/server";
import { getAdminDb, getAdminStorage } from "@/lib/firebase/admin";
import { checkRateLimit } from "@/lib/firebase/ops";
import { getServerUser } from "@/lib/firebase/server-auth";

export async function GET() {
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!(await checkRateLimit(user.uid, "export"))) {
    return NextResponse.json({ error: "Please wait before exporting again." }, { status: 429 });
  }

  const db = getAdminDb();
  const [profileSnap, itemsSnap, extSnap, actionsSnap, relSnap, notifSnap, logSnap] =
    await Promise.all([
      db.collection("profiles").doc(user.uid).get(),
      db.collection("items").where("user_id", "==", user.uid).get(),
      db.collection("extracted_data").where("user_id", "==", user.uid).get(),
      db.collection("actions").where("user_id", "==", user.uid).get(),
      db.collection("relationships").where("user_id", "==", user.uid).get(),
      db.collection("notifications").where("user_id", "==", user.uid).get(),
      db.collection("activity_logs").where("user_id", "==", user.uid).limit(500).get(),
    ]);

  const filesManifest: Array<{ item_id: string; signed_url: string; expires_in_seconds: number }> = [];
  for (const doc of itemsSnap.docs) {
    const sp = doc.data().storage_path as string | null;
    if (!sp) continue;
    try {
      const [url] = await getAdminStorage()
        .bucket()
        .file(sp)
        .getSignedUrl({ action: "read", expires: Date.now() + 900 * 1000 });
      filesManifest.push({ item_id: doc.id, signed_url: url, expires_in_seconds: 900 });
    } catch {
      // skip unavailable file
    }
  }

  const payload = {
    export_version: "niva-export-v1",
    exported_at: new Date().toISOString(),
    note: "Original images are linked in files_manifest with 15-minute signed URLs.",
    profile: profileSnap.exists ? profileSnap.data() : null,
    items: itemsSnap.docs.map((d) => {
      const rest = { ...d.data() };
      delete rest.storage_path;
      return rest;
    }),
    extracted_data: extSnap.docs.map((d) => d.data()),
    actions: actionsSnap.docs.map((d) => d.data()),
    relationships: relSnap.docs.map((d) => d.data()),
    notifications: notifSnap.docs.map((d) => d.data()),
    activity_logs: logSnap.docs.map((d) => d.data()),
    files_manifest: filesManifest,
  };

  return new NextResponse(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="niva-export-v1.json"',
    },
  });
}
