import { NextResponse } from "next/server";
import { z } from "zod";
import {
  acquireIdempotency,
  approveActionAndSchedule,
  checkRateLimit,
  completeIdempotency,
} from "@/lib/firebase/ops";
import { getServerUser } from "@/lib/firebase/server-auth";
import { sha256Hex } from "@/lib/security/sha256";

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
  if (!id || id.length > 128) {
    return NextResponse.json({ error: "Invalid action ID." }, { status: 400 });
  }

  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!(await checkRateLimit(user.uid, "approve"))) {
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
    // Allow empty body
  }

  const idemKey = request.headers.get("Idempotency-Key");
  const requestHash = sha256Hex(JSON.stringify({ id, ...body }));
  const idem = await acquireIdempotency(user.uid, "approve", idemKey, requestHash);
  if (idem.state === "replay") return NextResponse.json(idem.body, { status: idem.status });
  if (idem.state === "conflict") {
    return NextResponse.json({ error: "Approval already in progress." }, { status: 409 });
  }
  if (idem.state === "mismatch") {
    return NextResponse.json({ error: "Idempotency key mismatch." }, { status: 422 });
  }

  const action = await approveActionAndSchedule({
    userId: user.uid,
    actionId: id,
    title: body.title,
    description: body.description,
    remindAt: body.remind_at,
    dueAt: body.due_at,
  });

  if (!action) {
    return NextResponse.json(
      { error: "Action could not be approved. It may already be completed or dismissed." },
      { status: 400 }
    );
  }

  const responseBody = { action };
  await completeIdempotency(user.uid, "approve", idemKey, 200, responseBody);
  return NextResponse.json(responseBody);
}
