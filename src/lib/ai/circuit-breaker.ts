import "server-only";
import { createAdminSupabaseClient } from "../supabase/admin";

const FAILURE_THRESHOLD = 3;
const BASE_COOLDOWN_MS = 5 * 60 * 1000; // 5 min
const MAX_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

export async function canCallProvider(providerName: string): Promise<boolean> {
  try {
    const admin = createAdminSupabaseClient();
    const { data } = await admin
      .from("ai_provider_state")
      .select("state, open_until")
      .eq("provider_name", providerName)
      .maybeSingle();

    if (!data || data.state === "closed" || data.state === "half_open") return true;
    if (!data.open_until) return true;

    if (new Date(data.open_until).getTime() <= Date.now()) {
      await admin
        .from("ai_provider_state")
        .update({ state: "half_open" })
        .eq("provider_name", providerName);
      return true;
    }
    return false;
  } catch {
    // Fail open if state table temporarily unreadable
    return true;
  }
}

export async function recordProviderSuccess(providerName: string): Promise<void> {
  try {
    const admin = createAdminSupabaseClient();
    await admin.from("ai_provider_state").upsert({
      provider_name: providerName,
      state: "closed",
      consecutive_failures: 0,
      open_until: null,
      last_error_code: null,
      last_success_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal telemetry
  }
}

export async function recordProviderFailure(
  providerName: string,
  errorCode: string,
  overrideCooldownMs?: number
): Promise<void> {
  try {
    const admin = createAdminSupabaseClient();
    const { data } = await admin
      .from("ai_provider_state")
      .select("consecutive_failures")
      .eq("provider_name", providerName)
      .maybeSingle();

    const failures = (data?.consecutive_failures ?? 0) + 1;
    const shouldOpen = failures >= FAILURE_THRESHOLD || overrideCooldownMs !== undefined;
    const cooldown =
      overrideCooldownMs ??
      Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * Math.pow(2, Math.max(0, failures - FAILURE_THRESHOLD)));

    await admin.from("ai_provider_state").upsert({
      provider_name: providerName,
      state: shouldOpen ? "open" : "closed",
      consecutive_failures: failures,
      open_until: shouldOpen ? new Date(Date.now() + cooldown).toISOString() : null,
      last_error_code: errorCode.slice(0, 64),
    });
  } catch {
    // Non-fatal telemetry
  }
}
