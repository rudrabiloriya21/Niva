import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminDb } from "@/lib/firebase/admin";
import { checkRateLimit } from "@/lib/firebase/ops";
import { getServerUser } from "@/lib/firebase/server-auth";
import {
  resolveAndValidatePushHost,
  validatePushEndpointSyntax,
  validatePushKeys,
} from "@/lib/notifications/ssrf-guard";
import { logInfo, logWarn } from "@/lib/security/safe-log";
import { sha256Hex } from "@/lib/security/sha256";

export const runtime = "nodejs";

const SubscribeSchema = z.object({
  endpoint: z.string().min(12).max(2048),
  keys: z.object({
    p256dh: z.string().min(80).max(120),
    auth: z.string().min(20).max(40),
  }),
});

export async function POST(request: Request) {
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!(await checkRateLimit(user.uid, "push_subscribe"))) {
    return NextResponse.json({ error: "Too many subscription updates." }, { status: 429 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = SubscribeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid push subscription." }, { status: 400 });
  }

  let validated;
  try {
    validated = validatePushEndpointSyntax(parsed.data.endpoint);
  } catch {
    logWarn({ event: "push.subscribe_rejected_syntax" });
    return NextResponse.json({ error: "Push endpoint is not allowed." }, { status: 400 });
  }

  if (!validatePushKeys(parsed.data.keys.p256dh, parsed.data.keys.auth)) {
    return NextResponse.json({ error: "Invalid push encryption keys." }, { status: 400 });
  }

  try {
    await resolveAndValidatePushHost(validated.hostname);
  } catch {
    logWarn({ event: "push.subscribe_rejected_ssrf" });
    return NextResponse.json({ error: "Push endpoint resolved to a disallowed address." }, { status: 400 });
  }

  const endpointHash = sha256Hex(parsed.data.endpoint);
  const subId = `${user.uid}_${endpointHash.slice(0, 32)}`;
  const db = getAdminDb();

  // Enforce max 10 active subscriptions per user
  const activeSnap = await db
    .collection("push_subscriptions")
    .where("user_id", "==", user.uid)
    .where("is_active", "==", true)
    .get();
  const alreadyExists = activeSnap.docs.some((d) => d.id === subId);
  if (!alreadyExists && activeSnap.size >= 10) {
    return NextResponse.json({ error: "Maximum of 10 devices reached." }, { status: 409 });
  }

  const now = new Date().toISOString();
  await db.collection("push_subscriptions").doc(subId).set({
    id: subId,
    user_id: user.uid,
    endpoint: parsed.data.endpoint,
    endpoint_sha256: endpointHash,
    p256dh: parsed.data.keys.p256dh,
    auth: parsed.data.keys.auth,
    user_agent: (request.headers.get("user-agent") ?? "").slice(0, 300) || null,
    known_provider: validated.knownProvider,
    is_active: true,
    failure_count: 0,
    deactivated_reason: null,
    updated_at: now,
    created_at: now,
  });

  logInfo({ event: "push.subscribed", subscriptionId: subId, knownProvider: validated.knownProvider });
  return NextResponse.json({ id: subId, active: true }, { status: 201 });
}

export async function DELETE(request: Request) {
  const user = await getServerUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let endpoint: string | null = null;
  try {
    const body = (await request.json()) as { endpoint?: string };
    endpoint = typeof body.endpoint === "string" ? body.endpoint : null;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  if (!endpoint) return NextResponse.json({ error: "Missing endpoint." }, { status: 400 });

  const subId = `${user.uid}_${sha256Hex(endpoint).slice(0, 32)}`;
  await getAdminDb().collection("push_subscriptions").doc(subId).delete();
  return NextResponse.json({ ok: true });
}
