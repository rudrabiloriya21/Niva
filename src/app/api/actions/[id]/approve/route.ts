import { NextResponse } from "next/server";
import { z } from "zod";
import {
  acquireIdempotencyKey,
  completeIdempotencyKey,
} from "@/lib/security/idempotency";
import { sha256Hex } from "@/lib/security/sha256";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ApproveSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  remind_at: z.string().datetime({ offset: true }).nullable().optional(),
  due_at: z.string().datetime({ offset: true }).nullable().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid action ID." }, { status: 400 });
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: allowed } = await supabase.rpc("check_my_rate_limit", {
    p_scope: "approve",
  });
  if (allowed === false) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  }

  let body: z.infer<typeof ApproveSchema> = {};
  try {
    const raw = await request.json();
    const parsed = ApproveSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid approval fields." }, { status: 400 });
    }
    body = parsed.data;
  } catch {
    // Allow empty body to approve defaults
  }

  const idemKey = request.headers.get("Idempotency-Key");
  const requestHash = sha256Hex(JSON.stringify({ id, ...body }));
  const idem = await acquireIdempotencyKey(supabase, user.id, "approve", idemKey, requestHash);
  if (idem.state === "replay") return NextResponse.json(idem.body, { status: idem.status });
  if (idem.state === "conflict") {
    return NextResponse.json({ error: "Approval already in progress." }, { status: 409 });
  }
  if (idem.state === "mismatch") {
    return NextResponse.json({ error: "Idempotency key mismatch." }, { status: 422 });
  }

  const { data: action, error } = await supabase.rpc("approve_action_and_schedule", {
    p_action_id: id,
    p_title: body.title ?? "",
    p_description: body.description ?? null,
    p_remind_at: body.remind_at ?? null,
    p_due_at: body.due_at ?? null,
  });

  if (error || !action) {
    return NextResponse.json(
      { error: "Action could not be approved. It may already be completed or dismissed." },
      { status: 400 }
    );
  }

  const responseBody = { action };
  await completeIdempotencyKey(supabase, user.id, "approve", idemKey, 200, responseBody);
  return NextResponse.json(responseBody);
}
