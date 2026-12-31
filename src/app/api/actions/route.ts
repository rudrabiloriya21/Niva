import { NextResponse } from "next/server";
import { z } from "zod";
import { ACTION_TYPES } from "@/lib/constants";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const CreateActionSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  action_type: z.enum(ACTION_TYPES).default("reminder"),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  remind_at: z.string().datetime({ offset: true }).nullable().optional(),
  due_at: z.string().datetime({ offset: true }).nullable().optional(),
  source_item_id: z.string().uuid().nullable().optional(),
});

export async function POST(request: Request) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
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
  const { data: created, error } = await supabase
    .from("actions")
    .insert({
      user_id: user.id,
      source_item_id: input.source_item_id ?? null,
      action_type: input.action_type,
      title: input.title.trim(),
      description: input.description ?? null,
      priority: input.priority,
      status: "suggested",
      due_at: input.due_at ?? null,
      remind_at: input.remind_at ?? null,
    })
    .select("*")
    .single();

  if (error || !created) {
    return NextResponse.json({ error: "Could not create reminder." }, { status: 500 });
  }

  // Approve & schedule atomically so a notification row is created if remind_at is set
  const { data: scheduled, error: schedErr } = await supabase.rpc(
    "approve_action_and_schedule",
    {
      p_action_id: created.id,
      p_title: created.title,
      p_description: created.description,
      p_remind_at: input.remind_at ?? null,
      p_due_at: input.due_at ?? null,
    }
  );

  if (schedErr) {
    return NextResponse.json({ action: created });
  }

  return NextResponse.json({ action: scheduled }, { status: 201 });
}
