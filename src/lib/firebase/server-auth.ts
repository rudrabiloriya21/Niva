import "server-only";
import { cookies } from "next/headers";
import { DEFAULT_CURRENCY, DEFAULT_LOCALE, DEFAULT_TIMEZONE } from "../constants";
import { getAdminAuth, getAdminDb, isFirebaseAdminConfigured } from "./admin";

export const SESSION_COOKIE_NAME = "niva_session";
export const SESSION_EXPIRES_MS = 1000 * 60 * 60 * 24 * 5; // 5 days

export interface ServerUser {
  uid: string;
  email: string | null;
  name: string | null;
  picture: string | null;
}

/**
 * Verifies the Firebase HttpOnly session cookie server-side.
 * Returns null if unauthenticated, expired, revoked, or Admin SDK not configured.
 */
export async function getServerUser(): Promise<ServerUser | null> {
  if (!isFirebaseAdminConfigured()) return null;
  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!sessionCookie) return null;

  try {
    const decoded = await getAdminAuth().verifySessionCookie(sessionCookie, true);
    return {
      uid: decoded.uid,
      email: decoded.email ?? null,
      name: (decoded.name as string | undefined) ?? null,
      picture: (decoded.picture as string | undefined) ?? null,
    };
  } catch {
    return null;
  }
}

export async function ensureUserProfile(user: ServerUser) {
  const db = getAdminDb();
  const ref = db.collection("profiles").doc(user.uid);
  const snap = await ref.get();
  if (!snap.exists) {
    const now = new Date().toISOString();
    const profile = {
      uid: user.uid,
      full_name: user.name ?? (user.email ? user.email.split("@")[0] : null),
      email: user.email,
      photo_url: user.picture,
      timezone: DEFAULT_TIMEZONE,
      locale: DEFAULT_LOCALE,
      currency: DEFAULT_CURRENCY,
      plan_tier: "free",
      monthly_capture_limit: 100,
      monthly_ai_limit: 10,
      account_status: "active",
      ai_consent_at: null,
      ai_consent_version: null,
      ai_consent_withdrawn_at: null,
      data_retention_days: 365,
      created_at: now,
      updated_at: now,
    };
    await ref.set(profile);
    return profile;
  }
  return snap.data()!;
}
