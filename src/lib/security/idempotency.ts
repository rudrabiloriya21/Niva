import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type IdempotencyScope = "upload" | "extract" | "approve" | "push_subscribe";

export type IdempotencyAcquireResult =
  | { state: "acquired" }
  | { state: "replay"; status: number; body: unknown }
  | { state: "conflict" }
  | { state: "mismatch" }
  | { state: "skip" };

/**
 * Atomic insert-first idempotency guard backed by public.idempotency_keys.
 */
export async function acquireIdempotencyKey(
  supabase: SupabaseClient,
  userId: string,
  scope: IdempotencyScope,
  key: string | null,
  requestHash: string
): Promise<IdempotencyAcquireResult> {
  if (!key) return { state: "skip" };
  const trimmed = key.trim();
  if (trimmed.length < 8 || trimmed.length > 128) return { state: "skip" };

  const { error: insertErr } = await supabase.from("idempotency_keys").insert({
    user_id: userId,
    scope,
    key: trimmed,
    request_hash: requestHash,
    status: "in_progress",
    locked_until: new Date(Date.now() + 60_000).toISOString(),
  });

  if (!insertErr) return { state: "acquired" };

  // Existing row — inspect state and hash
  const { data: existing } = await supabase
    .from("idempotency_keys")
    .select("request_hash, status, response_status, response_body, locked_until")
    .eq("user_id", userId)
    .eq("scope", scope)
    .eq("key", trimmed)
    .maybeSingle();

  if (!existing) return { state: "skip" };
  if (existing.request_hash !== requestHash) return { state: "mismatch" };

  if (existing.status === "completed") {
    return {
      state: "replay",
      status: existing.response_status ?? 200,
      body: existing.response_body ?? {},
    };
  }

  // If still actively locked, reject duplicate concurrent request
  const lockExpired = existing.locked_until && new Date(existing.locked_until).getTime() < Date.now();
  if (!lockExpired) return { state: "conflict" };

  await supabase
    .from("idempotency_keys")
    .update({ locked_until: new Date(Date.now() + 60_000).toISOString() })
    .eq("user_id", userId)
    .eq("scope", scope)
    .eq("key", trimmed);

  return { state: "acquired" };
}

export async function completeIdempotencyKey(
  supabase: SupabaseClient,
  userId: string,
  scope: IdempotencyScope,
  key: string | null,
  status: number,
  body: unknown
): Promise<void> {
  if (!key) return;
  const trimmed = key.trim();
  if (trimmed.length < 8 || trimmed.length > 128) return;

  await supabase
    .from("idempotency_keys")
    .update({
      status: "completed",
      response_status: status,
      response_body: body,
    })
    .eq("user_id", userId)
    .eq("scope", scope)
    .eq("key", trimmed);
}
