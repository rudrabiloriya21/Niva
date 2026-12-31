import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminDb } from "@/lib/firebase/admin";
import { transitionAction } from "@/lib/firebase/ops";
import { getServerUser } from "@/lib/firebase/server-auth";

const PatchActionSchema = z.object({
  status: z.enum(["completed", "dismissed", "pending"]),
  remind_at: z.string().datetime({ offset: true }).nullable().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = PatchActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid status update." }, { status: 400 });
  }

  const action = await transitionAction(
    user.uid,
    id,
    parsed.data.status,
    parsed.data.remind_at ?? null
  );
  if (!action) return NextResponse.json({ error: "Action not found." }, { status: 404 });
  return NextResponse.json({ action });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getAdminDb();
  const ref = db.collection("actions").doc(id);
  const snap = await ref.get();
  if (!snap.exists || snap.data()?.user_id !== user.uid) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const notifs = await db
    .collection("notifications")
    .where("user_id", "==", user.uid)
    .where("action_id", "==", id)
    .get();

  const batch = db.batch();
  for (const n of notifs.docs) batch.delete(n.ref);
  batch.delete(ref);
  await batch.commit();

  return NextResponse.json({ ok: true });
}
