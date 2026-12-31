import { NextResponse } from "next/server";
import { z } from "zod";
import {
  resolveAndValidatePushHost,
  validatePushEndpointSyntax,
  validatePushKeys,
} from "@/lib/notifications/ssrf-guard";
import { logInfo, logWarn } from "@/lib/security/safe-log";
import { sha256Hex } from "@/lib/security/sha256";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

const SubscribeSchema = z.object({
  endpoint: z.string().min(12).max(2048),
  keys: z.object({
    p256dh: z.string().min(80).max(120),
    auth: z.string().min(20).max(40),
  }),
});

export async function POST(request: Request) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: allowed } = await supabase.rpc("check_my_rate_limit", {
    p_scope: "push_subscribe",
  });
  if (allowed === false) {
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

  // Layer 1 & 2: Syntax + P-256/auth byte-length validation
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

  // Layer 3: DNS resolution + private/metadata IP blocklist
  try {
    await resolveAndValidatePushHost(validated.hostname);
  } catch {
    logWarn({ event: "push.subscribe_rejected_ssrf" });
    return NextResponse.json(
      { error: "Push endpoint resolved to a disallowed address." },
      { status: 400 }
    );
  }

  const endpointHash = sha256Hex(parsed.data.endpoint);
  const userAgent = (request.headers.get("user-agent") ?? "").slice(0, 300) || null;

  const { data: sub, error } = await supabase
    .from("push_subscriptions")
    .upsert(
      {
        user_id: user.id,
        endpoint: parsed.data.endpoint,
        endpoint_sha256: endpointHash,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        user_agent: userAgent,
        known_provider: validated.knownProvider,
        is_active: true,
        failure_count: 0,
        deactivated_reason: null,
      },
      { onConflict: "user_id,endpoint_sha256" }
    )
    .select("id, known_provider, is_active")
    .single();

  if (error || !sub) {
    return NextResponse.json(
      { error: error?.message?.includes("10 active") ? "Maximum of 10 devices reached." : "Could not save notification subscription." },
      { status: error?.message?.includes("10 active") ? 409 : 500 }
    );
  }

  logInfo({
    event: "push.subscribed",
    subscriptionId: sub.id,
    knownProvider: sub.known_provider,
  });

  return NextResponse.json({ id: sub.id, active: true }, { status: 201 });
}

export async function DELETE(request: Request) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let endpoint: string | null = null;
  try {
    const body = (await request.json()) as { endpoint?: string };
    endpoint = typeof body.endpoint === "string" ? body.endpoint : null;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  if (!endpoint) {
    return NextResponse.json({ error: "Missing endpoint." }, { status: 400 });
  }

  await supabase
    .from("push_subscriptions")
    .delete()
    .eq("user_id", user.id)
    .eq("endpoint_sha256", sha256Hex(endpoint));

  return NextResponse.json({ ok: true });
}
