import { NextResponse } from "next/server";
import { z } from "zod";
import { ACTION_TYPES } from "@/lib/constants";
import { getAdminDb } from "@/lib/firebase/admin";
import { approveActionAndSchedule } from "@/lib/firebase/ops";
import { getServerUser } from "@/lib/firebase/server-auth";

const CreateActionSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  action_type: z.enum(ACTION_TYPES).default("reminder"),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  remind_at: z.string().datetime({ offset: true }).nullable().optional(),
  due_at: z.string().datetime({ offset: true }).nullable().optional(),
  source_item_id: z.string().min(1).max(128).nullable().optional(),
});

export async function POST(request: Request) {
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = CreateActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid reminder fields." }, { status: 400 });
  }

  const input = parsed.data;
  const db = getAdminDb();
  const ref = db.collection("actions").doc();
  const now = new Date().toISOString();

  await ref.set({
    id: ref.id,
    user_id: user.uid,
    source_item_id: input.source_item_id ?? null,
    action_type: input.action_type,
    title: input.title.trim(),
    description: input.description ?? null,
    priority: input.priority,
    status: "suggested",
    due_at: input.due_at ?? null,
    remind_at: input.remind_at ?? null,
    schedule_version: 0,
    created_at: now,
    updated_at: now,
  });

  const scheduled = await approveActionAndSchedule({
    userId: user.uid,
    actionId: ref.id,
    title: input.title.trim(),
    description: input.description ?? null,
    remindAt: input.remind_at ?? null,
    dueAt: input.due_at ?? null,
  });

  return NextResponse.json({ action: scheduled }, { status: 201 });
}
