import { NextResponse } from "next/server";
import { SIGNED_URL_TTL_SECONDS } from "@/lib/constants";
import { getAdminDb, getAdminStorage } from "@/lib/firebase/admin";
import { getServerUser } from "@/lib/firebase/server-auth";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getAdminDb();
  const itemSnap = await db.collection("items").doc(id).get();
  if (!itemSnap.exists || itemSnap.data()?.user_id !== user.uid) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const item = itemSnap.data()!;

  const [extSnap, actionsSnap] = await Promise.all([
    db.collection("extracted_data").doc(id).get(),
    db
      .collection("actions")
      .where("user_id", "==", user.uid)
      .where("source_item_id", "==", id)
      .get(),
  ]);

  let signedUrl: string | null = null;
  if (item.storage_path) {
    try {
      const [url] = await getAdminStorage()
        .bucket()
        .file(item.storage_path)
        .getSignedUrl({
          action: "read",
          expires: Date.now() + SIGNED_URL_TTL_SECONDS * 1000,
        });
      signedUrl = url;
    } catch {
      signedUrl = null;
    }
  }

  return NextResponse.json({
    item,
    extracted: extSnap.exists ? extSnap.data() : null,
    actions: actionsSnap.docs.map((d) => d.data()),
    signedUrl,
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getAdminDb();
  const itemRef = db.collection("items").doc(id);
  const itemSnap = await itemRef.get();
  if (!itemSnap.exists || itemSnap.data()?.user_id !== user.uid) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const storagePath = itemSnap.data()?.storage_path as string | null;
  if (storagePath) {
    try {
      await getAdminStorage().bucket().file(storagePath).delete({ ignoreNotFound: true });
    } catch {
      return NextResponse.json(
        { error: "Could not remove stored image. Please try again." },
        { status: 500 }
      );
    }
  }

  const batch = db.batch();
  batch.delete(db.collection("extracted_data").doc(id));
  batch.delete(itemRef);
  await batch.commit();

  return NextResponse.json({ ok: true });
}
