import "server-only";
import { getAdminDb, isFirebaseAdminConfigured } from "../firebase/admin";

const FAILURE_THRESHOLD = 3;
const BASE_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_COOLDOWN_MS = 60 * 60 * 1000;

export async function canCallProvider(providerName: string): Promise<boolean> {
  if (!isFirebaseAdminConfigured()) return true;
  try {
    const db = getAdminDb();
    const ref = db.collection("ai_provider_state").doc(providerName);
    const snap = await ref.get();
    if (!snap.exists) return true;
    const data = snap.data()!;
    if (data.state === "closed" || data.state === "half_open") return true;
    if (!data.open_until) return true;
    if (new Date(data.open_until).getTime() <= Date.now()) {
      await ref.update({ state: "half_open", updated_at: new Date().toISOString() });
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export async function recordProviderSuccess(providerName: string): Promise<void> {
  if (!isFirebaseAdminConfigured()) return;
  try {
    const now = new Date().toISOString();
    await getAdminDb().collection("ai_provider_state").doc(providerName).set({
      provider_name: providerName,
      state: "closed",
      consecutive_failures: 0,
      open_until: null,
      last_error_code: null,
      last_success_at: now,
      updated_at: now,
    });
  } catch {
    // non-fatal
  }
}

export async function recordProviderFailure(
  providerName: string,
  errorCode: string,
  overrideCooldownMs?: number
): Promise<void> {
  if (!isFirebaseAdminConfigured()) return;
  try {
    const ref = getAdminDb().collection("ai_provider_state").doc(providerName);
    const snap = await ref.get();
    const failures = (snap.exists ? Number(snap.data()?.consecutive_failures ?? 0) : 0) + 1;
    const shouldOpen = failures >= FAILURE_THRESHOLD || overrideCooldownMs !== undefined;
    const cooldown =
      overrideCooldownMs ??
      Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * Math.pow(2, Math.max(0, failures - FAILURE_THRESHOLD)));

    await ref.set({
      provider_name: providerName,
      state: shouldOpen ? "open" : "closed",
      consecutive_failures: failures,
      open_until: shouldOpen ? new Date(Date.now() + cooldown).toISOString() : null,
      last_error_code: errorCode.slice(0, 64),
      updated_at: new Date().toISOString(),
    });
  } catch {
    // non-fatal
  }
}
