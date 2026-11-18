import { NextResponse, type NextRequest } from "next/server";
import {
  classifyPath,
  INVITATION_PREFIX,
  SIGN_IN_PATH,
} from "@/lib/auth/routes";
import { getAuth } from "@/lib/auth/server";

/**
 * First gate for every route except /api/v1, whose handlers authenticate themselves: a session validated against the database, not just a cookie
 * that is present. Pages and operations check again on their own (see src/lib/auth/page.ts).
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const kind = classifyPath(request.nextUrl.pathname);
  if (kind === "public") {
    const response = NextResponse.next();
    if (request.nextUrl.pathname.startsWith(INVITATION_PREFIX)) {
      // The path carries a one-time token: keep it out of caches and Referer headers.
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("Referrer-Policy", "no-referrer");
    }
    return response;
  }

  if (kind === "api-v1") {
    // Not a gate: a Bearer token is no cookie. Every handler there authenticates through
    // apiRoute (src/lib/api/route.ts), which also answers 401 in the API error format.
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  // The proxy is the one place that refreshes the session expiry, so it passes the cookie on.
  const { headers: authHeaders, response: session } =
    await getAuth().api.getSession({
      headers: request.headers,
      returnHeaders: true,
    });

  let response: NextResponse;
  if (session) {
    response = NextResponse.next();
  } else if (kind === "api") {
    response = NextResponse.json({ error: "unauthorized" }, { status: 401 });
  } else {
    response = NextResponse.redirect(new URL(SIGN_IN_PATH, request.url));
  }
  for (const cookie of authHeaders.getSetCookie()) {
    response.headers.append("Set-Cookie", cookie);
  }
  // Account-specific responses must not be served from a cache after an account change.
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
