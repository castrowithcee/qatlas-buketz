import { NextResponse, type NextRequest } from "next/server";
import { isAccountOpen } from "@/lib/auth/account-state";
import { readAuthEnv } from "@/lib/auth/config";
import { isBrowserPrefetch } from "@/lib/auth/prefetch";
import {
  classifyPath,
  HTML_PAGES_PREFIX,
  INVITATION_PREFIX,
  isGuestRoute,
  isPublicContentPath,
  readPublicSharePath,
  SIGN_IN_PATH,
} from "@/lib/auth/routes";
import { getAuth } from "@/lib/auth/server";
import { guestCookieOnly } from "@/lib/boards/guest-cookie";
import {
  HTML_RUNS_PREFIX,
  isHtmlPreviewHost,
  readHtmlPreviewUrl,
} from "@/lib/files/html-preview-url";
import { errorFields, log } from "@/lib/log";
import {
  countAddress,
  countAppRequest,
  countGuestRequest,
  countPublicRequest,
} from "@/lib/rate-limit/clients";
import { tooManyRequests } from "@/lib/rate-limit/refusal";
import { limitOf } from "@/lib/rate-limit/routes";
import { isPublicSearchable } from "@/lib/shares/public-access";
import { isSymbolImagePath } from "@/lib/symbols/rules";

/** What a frame in a page of the app may show: HTML files as pages, and where there is a second domain those with scripts. */
const frameSources = () => {
  const previewUrl = readHtmlPreviewUrl();
  return [
    `${readAuthEnv().publicUrl.origin}${HTML_PAGES_PREFIX}`,
    ...(previewUrl ? [`${previewUrl.origin}${HTML_RUNS_PREFIX}`] : []),
  ].join(" ");
};

/** What a page of the app may load besides its scripts. */
const appPolicy = () => [
  // Named, because not every browser lets 'strict-dynamic' start a service worker.
  "worker-src 'self' blob:",
  "img-src 'self' data: blob:",
  // The editor of boards would ask a server of somebody else for a font it does not get here, and for pictures in what
  // is pasted. Not every browser counts a WebSocket as 'self'.
  "font-src 'self' data:",
  `connect-src 'self' data: blob: ${readAuthEnv().publicUrl.origin.replace(/^http/, "ws")}`,
  // A link in an HTML file must not lead its frame to another page, of the app or elsewhere.
  `frame-src ${frameSources()}`,
  "object-src 'none'",
  "base-uri 'self'",
];
/** The same for a public page: nothing from elsewhere, and it stands in no other page. */
const PUBLIC_POLICY = [
  "default-src 'none'",
  // React writes the style of an element as an attribute. The content of a page has none.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
];
/**
 * The page of a guest of a board: what the editor needs, but of this app only what is for guests. A
 * session of the app in the same browser is of no use to a script here.
 */
const guestPolicy = () => {
  const { origin } = readAuthEnv().publicUrl;
  return [
    "default-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "worker-src 'self' blob:",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${origin}/g/ ${origin}/excalidraw/ ${origin.replace(/^http/, "ws")}/collab/ data: blob:`,
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ];
};

/**
 * Passes a request for a page on, with the content security policy of the document. Only scripts of
 * this request run, so none that stands in content, and no image is loaded from elsewhere. Next.js
 * reads the nonce from the policy in the request and puts it on its own scripts.
 */
function renderPage(
  request: NextRequest,
  rules = appPolicy(),
  headers = new Headers(request.headers),
): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  // React needs eval for its error overlay in development only.
  const dev = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  const policy = [
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev}`,
    ...rules,
  ].join("; ");
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

/**
 * What is public to everybody with the link. It is read the same way whoever asks: what could tell
 * who that is goes no further than here, and nothing is set in return. No answer stays in a cache,
 * so that none is left when the share ends.
 */
async function passPublicShare(
  request: NextRequest,
  pathname: string,
): Promise<Response> {
  const refusal = await countPublicRequest(request.headers);
  if (refusal) return tooManyRequests(request.headers, refusal);
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, {
      status: 405,
      headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" },
    });
  }
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  headers.delete("authorization");
  let response: NextResponse;
  if (isPublicContentPath(pathname)) {
    // Its handler sets the rest, which depends on what it finds.
    response = NextResponse.next({ request: { headers } });
  } else {
    response = renderPage(request, PUBLIC_POLICY, headers);
    // A page cannot set it itself. Also on every address that is not public, so that all of those
    // are the same.
    if (!(await mayBeListed(pathname))) {
      response.headers.set("X-Robots-Tag", "noindex, nofollow");
    }
  }
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}

const GUEST_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Resource-Policy": "same-origin",
};
function withGuestHeaders(response: Response): Response {
  for (const [name, value] of Object.entries(GUEST_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
}

/**
 * What is for guests of a board. Whoever is signed in is a guest there like everybody else: of what
 * tells who asks, only the cookie of the guest goes on. No answer here depends on whether there is
 * such a link.
 */
async function passGuest(
  request: NextRequest,
  pathname: string,
): Promise<Response> {
  const { method } = request;
  const isRead = method === "GET" || method === "HEAD";
  const refuse = (status: number, headers = {}) =>
    withGuestHeaders(new Response(null, { status, headers }));
  const refusal = await countGuestRequest(request.headers);
  if (refusal) {
    return withGuestHeaders(tooManyRequests(request.headers, refusal));
  }
  // Not even a Server Action, which is sent to the address of a page.
  if (!isRead && !(isGuestRoute(pathname) && /^(POST|DELETE)$/.test(method))) {
    return refuse(405, { Allow: "GET, HEAD" });
  }
  if (
    !isRead &&
    request.headers.get("origin") !== readAuthEnv().publicUrl.origin
  ) {
    return refuse(403);
  }
  const headers = new Headers(request.headers);
  const cookie = guestCookieOnly(headers);
  headers.delete("authorization");
  headers.delete("cookie");
  if (cookie) headers.set("cookie", cookie);
  return withGuestHeaders(
    isGuestRoute(pathname)
      ? NextResponse.next({ request: { headers } })
      : renderPage(request, guestPolicy(), headers),
  );
}

async function mayBeListed(pathname: string): Promise<boolean> {
  const address = readPublicSharePath(pathname);
  if (!address) return false;
  try {
    return await isPublicSearchable(address.token, address.pageId);
  } catch (error) {
    log("warn", "public share not checked", errorFields(error));
    return false;
  }
}

/**
 * First gate for every route except /api/v1, whose handlers authenticate themselves: a session
 * validated against the database, not just a cookie that is present. Pages and operations check
 * again on their own (see src/lib/auth/page.ts). It also counts every request against its limit, as
 * far as src/lib/rate-limit/routes.ts does not leave that to somebody else.
 */
export async function proxy(request: NextRequest): Promise<Response> {
  // The second domain shows nothing of the app, also where the reverse proxy leads it here by mistake.
  if (isHtmlPreviewHost(request.headers)) {
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  // Before a session counts. Whoever opens the address then makes the browser ask again.
  if (isBrowserPrefetch(request.headers)) {
    return new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const { pathname } = request.nextUrl;
  const kind = classifyPath(pathname);
  if (kind === "public") {
    if (limitOf(pathname).by === "proxy") {
      const refusal = await countAddress(request.headers);
      if (refusal) return tooManyRequests(request.headers, refusal);
    }
    const response = renderPage(request);
    if (pathname.startsWith(INVITATION_PREFIX)) {
      // The path carries a one-time token: keep it out of caches and Referer headers.
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("Referrer-Policy", "no-referrer");
    }
    return response;
  }

  if (kind === "public-share") return passPublicShare(request, pathname);
  if (kind === "guest-board") return passGuest(request, pathname);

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

  const isSignedIn = session && (await isAccountOpen(session.user.id));
  const refusal = isSignedIn
    ? await countAppRequest(session.user.id)
    : await countAddress(request.headers);
  let response: Response;
  if (refusal) {
    response = tooManyRequests(request.headers, refusal);
  } else if (isSignedIn) {
    response = kind === "page" ? renderPage(request) : NextResponse.next();
  } else if (kind === "api") {
    response = NextResponse.json({ error: "unauthorized" }, { status: 401 });
  } else {
    response = NextResponse.redirect(new URL(SIGN_IN_PATH, request.url));
  }
  for (const cookie of authHeaders.getSetCookie()) {
    response.headers.append("Set-Cookie", cookie);
  }
  // Account-specific responses must not be served from a cache after an account change. An image of a
  // symbol is kept apart by its cookie and says for itself how long it holds.
  if (!isSignedIn || refusal || !isSymbolImagePath(pathname)) {
    response.headers.set("Cache-Control", "private, no-store");
  }
  return response;
}

export const config = {
  // Uploads, and what may be as large, go past the proxy: for whatever passes it, Next.js holds the body in memory and hands on
  // only the first 10 MB. They authenticate through apiRoute like everything under /api/v1.
  matcher: [
    "/((?!_next/static/|excalidraw/fonts/[^/]+/[^/]+\\.woff2$|api/v1/projects/[^/]+/files$|api/v1/teamspaces/[^/]+/files$|api/v1/personal-areas/[^/]+/files$|api/v1/bases/[^/]+/files$|api/v1/bases/[^/]+/tables/[^/]+/entries/[^/]+/files$|api/v1/files/[^/]+/versions$|api/v1/tasks/[^/]+/projects/[^/]+/attachments$|api/v1/page-imports/[^/]+/archive$|api/v1/page-imports/[^/]+/files$|api/v1/base-imports/[^/]+/content$|api/v1/(?:workspaces|projects|teamspaces|bases|pages|boards)/[^/]+/symbol/image$|api/v1/boards/[^/]+/content$).*)",
  ],
};
