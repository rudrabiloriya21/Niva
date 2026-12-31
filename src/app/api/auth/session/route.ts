import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminAuth, isFirebaseAdminConfigured } from "@/lib/firebase/admin";
import {
  SESSION_COOKIE_NAME,
  SESSION_EXPIRES_MS,
  ensureUserProfile,
} from "@/lib/firebase/server-auth";

export const runtime = "nodejs";

const SessionSchema = z.object({
  idToken: z.string().min(20),
});

export async function POST(request: Request) {
  if (!isFirebaseAdminConfigured()) {
    return NextResponse.json(
      {
        error:
          "Firebase Admin SDK is not configured yet. Add FIREBASE_SERVICE_ACCOUNT_JSON to .env.local.",
      },
      { status: 503 }
    );
  }

  let body: z.infer<typeof SessionSchema>;
  try {
    const parsed = SessionSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid ID token." }, { status: 400 });
    }
    body = parsed.data;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  try {
    const adminAuth = getAdminAuth();
    const decoded = await adminAuth.verifyIdToken(body.idToken, true);
    const sessionCookie = await adminAuth.createSessionCookie(body.idToken, {
      expiresIn: SESSION_EXPIRES_MS,
    });

    await ensureUserProfile({
      uid: decoded.uid,
      email: decoded.email ?? null,
      name: (decoded.name as string | undefined) ?? null,
      picture: (decoded.picture as string | undefined) ?? null,
    });

    const response = NextResponse.json({ ok: true, uid: decoded.uid });
    response.cookies.set(SESSION_COOKIE_NAME, sessionCookie, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: Math.floor(SESSION_EXPIRES_MS / 1000),
    });
    return response;
  } catch {
    return NextResponse.json({ error: "Authentication verification failed." }, { status: 401 });
  }
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}
