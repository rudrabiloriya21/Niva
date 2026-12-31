import { NextResponse, type NextRequest } from "next/server";

const PROTECTED_PREFIXES = ["/home", "/capture", "/inbox", "/items", "/settings"];
const AUTH_PATHS = ["/login", "/signup", "/forgot-password"];
const SESSION_COOKIE_NAME = "niva_session";

/**
 * Optimistic Next.js 16 Proxy guard based on session cookie presence.
 * Real cryptographic verification runs in Server Components & API routes via
 * Firebase Admin `verifySessionCookie(cookie, true)`.
 */
export function proxy(request: NextRequest) {
  const hasCookie = Boolean(request.cookies.get(SESSION_COOKIE_NAME)?.value);
  const pathname = request.nextUrl.pathname;

  const isProtected = PROTECTED_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
  const isAuthPage = AUTH_PATHS.some((p) => pathname === p);

  if (!hasCookie && isProtected) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (hasCookie && isAuthPage) {
    const homeUrl = request.nextUrl.clone();
    homeUrl.pathname = "/home";
    homeUrl.search = "";
    return NextResponse.redirect(homeUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.json|api/internal/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|wasm)$).*)",
  ],
};
