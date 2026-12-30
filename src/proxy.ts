import { NextResponse, type NextRequest } from "next/server";
import { readAppAddress } from "@/lib/apps/address-rules";
import { hasAppFormKeys } from "@/lib/apps/bot-protection";
import { findApp, isAppPublic } from "@/lib/apps/use";
import { isAccountOpen } from "@/lib/auth/account-state";
import { readAuthEnv } from "@/lib/auth/config";
import { isBrowserPrefetch } from "@/lib/auth/prefetch";
import {
  APP_SIGN_IN_PARAM,
  appAddressIn,
  appSignInRoute,
  classifyPath,
  CONNECT_ASSISTANT_PATH,
  domainRoutePath,
  HTML_PAGES_PREFIX,
  INVITATION_PREFIX,
  isAppSeenAsData,
  isAppSignInRoute,
  isCalendarFeedRoute,
  isDomainRoute,
  isGuestRoute,
  isPublicAppRoute,
  isPublicContentPath,
  isPublicFormPath,
  isTurnstileKeysPath,
  PAGE_QUERY_HEADER,
  publicAppRoute,
  readDomainPath,
  readPublicSharePath,
  SIGN_IN_PATH,
  signInPathFor,
} from "@/lib/auth/routes";
import { getAuth } from "@/lib/auth/server";
import { hasSignInKeys } from "@/lib/auth/sign-in-protection";
import { guestCookieOnly } from "@/lib/boards/guest-cookie";
import { TURNSTILE_ORIGIN } from "@/lib/bot-protection/challenge";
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
  countPublicAppData,
  countPublicAppView,
  countPublicRequest,
} from "@/lib/rate-limit/clients";
import { tooManyRequests } from "@/lib/rate-limit/refusal";
import { limitOf } from "@/lib/rate-limit/routes";
import {
  getKnownDomainLink,
  readRequestDomain,
} from "@/lib/shares/domain-request";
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

/** What a page of the app may load besides its scripts, on a few also what the widget of Cloudflare opens. */
const appPolicy = (usesTurnstile = false) => [
  "default-src 'none'",
  // React writes the style of an element as an attribute.
  "style-src 'self' 'unsafe-inline'",
  "media-src 'self'",
  "manifest-src 'self'",
  // Named, because not every browser lets 'strict-dynamic' start a service worker.
  "worker-src 'self' blob:",
  "img-src 'self' data: blob:",
  // The editor of boards would ask a server of somebody else for a font it does not get here, and for pictures in what
  // is pasted. Not every browser counts a WebSocket as 'self'.
  "font-src 'self' data:",
  `connect-src 'self' data: blob: ${readAuthEnv().publicUrl.origin.replace(/^http/, "ws")}`,
  // A link in an HTML file must not lead its frame to another page, of the app or elsewhere.
  `frame-src ${frameSources()}${usesTurnstile ? ` ${TURNSTILE_ORIGIN}` : ""}`,
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
];
/** For the page that gives an assistant access: not even a page of the app may frame it. */
const connectPolicy = () =>
  appPolicy().map((rule) =>
    rule.startsWith("frame-ancestors") ? "frame-ancestors 'none'" : rule,
  );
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
  route?: URL,
): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  // React needs eval for its error overlay in development only.
  const dev = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  const policy = [
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev}`,
    ...rules,
  ].join("; ");
  headers.set("Content-Security-Policy", policy);
  // Always, so that nobody else can say what it is.
  headers.set(PAGE_QUERY_HEADER, request.nextUrl.search.slice(1));
  const init = { request: { headers } };
  const response = route
    ? NextResponse.rewrite(route, init)
    : NextResponse.next(init);
  response.headers.set("Content-Security-Policy", policy);
  // Without any referrer a form that is sent before the scripts run has no origin, and is refused.
  response.headers.set("Referrer-Policy", "same-origin");
  return response;
}

/** Without an answer the page comes without Turnstile, because ALTCHA leads in as well. */
async function mayUseTurnstile(hasKeys: Promise<boolean>): Promise<boolean> {
  try {
    return await hasKeys;
  } catch (error) {
    log("warn", "turnstile keys not looked up", errorFields(error));
    return false;
  }
}

/** Without what could tell who asks. */
function namelessHeaders(request: NextRequest): Headers {
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  headers.delete("authorization");
  return headers;
}
function withPublicHeaders<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}
/** A page cannot set it itself. Also on every address that is not public, so that all of those are the same. */
async function withRobots(
  response: NextResponse,
  address: { token: string; pageId: string | null } | null,
): Promise<NextResponse> {
  if (!(address && (await mayBeListed(address.token, address.pageId)))) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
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
  const headers = namelessHeaders(request);
  return withPublicHeaders(
    isPublicContentPath(pathname)
      ? // Its handler sets the rest, which depends on what it finds.
        NextResponse.next({ request: { headers } })
      : await withRobots(
          renderPage(request, PUBLIC_POLICY, headers),
          readPublicSharePath(pathname),
        ),
  );
}

/** Says nothing of what there is elsewhere, and is the same for every reason. */
const plainAnswer = (text: string, status: number, headers = {}) =>
  withPublicHeaders(
    new Response(`${text}\n`, {
      status,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Robots-Tag": "noindex, nofollow",
        ...headers,
      },
    }),
  );
const nothingHere = () => plainAnswer("Nicht gefunden", 404);
function notServed(what: "domain" | "app", error: unknown): Response {
  log("error", `${what} not served`, errorFields(error));
  return plainAnswer("Gerade nicht erreichbar", 503, { "Retry-After": "5" });
}

/**
 * What came in under a domain that is or was the one of a teamspace. There is nothing but the public
 * pages of that teamspace, only while it is served, and only at the addresses that readDomainPath knows.
 */
async function passDomain(
  request: NextRequest,
  domain: string,
): Promise<Response> {
  const { pathname } = request.nextUrl;
  const asked = /^(GET|HEAD)$/.test(request.method)
    ? readDomainPath(pathname)
    : null;
  if (!asked) return nothingHere();
  const refusal = await countPublicRequest(request.headers);
  if (refusal) return tooManyRequests(request.headers, refusal);
  try {
    const token = await getKnownDomainLink(domain);
    if (!token) return nothingHere();
    if (asked.kind === "robots") {
      const isListed = await isPublicSearchable(token, null);
      return withPublicHeaders(
        new Response(`User-agent: *\nDisallow:${isListed ? "" : " /"}\n`, {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    }
    const headers = namelessHeaders(request);
    if (asked.kind === "icon") {
      return withPublicHeaders(NextResponse.next({ request: { headers } }));
    }
    const route = new URL(domainRoutePath(domain, pathname), request.url);
    return withPublicHeaders(
      asked.kind === "content"
        ? NextResponse.rewrite(route, { request: { headers } })
        : await withRobots(renderPage(request, PUBLIC_POLICY, headers, route), {
            token,
            pageId: asked.pageId,
          }),
    );
  } catch (error) {
    return notServed("domain", error);
  }
}

const isReadOnly = ({ method }: NextRequest) => /^(GET|HEAD)$/.test(method);

/**
 * What is at the address of an app for whoever does not get the app itself there: its sign-in without a session, and
 * what everybody gets of a public one. Null for all else, also when the account may open the app. For whoever has no
 * session an app that is not public looks like none at all, and an error is the same for both.
 */
async function readAppRoute(
  request: NextRequest,
  accountId: string | null,
): Promise<{
  route: string;
  isPublic: boolean;
  address: string | null;
} | null> {
  const { pathname, searchParams } = request.nextUrl;
  const signIn = appSignInRoute(pathname);
  if (!signIn || !isReadOnly(request)) return null;
  const address = readAppAddress(appAddressIn(pathname));
  const toSignIn = { route: signIn, isPublic: false, address };
  const asksForSignIn = searchParams.has(APP_SIGN_IN_PARAM);
  if (accountId === null && asksForSignIn) return toSignIn;
  const isOpen =
    address !== null &&
    !(accountId !== null && (await findApp({ accountId }, address))) &&
    (await isAppPublic(address));
  if (!isOpen) return accountId === null ? toSignIn : null;
  // With another account, for whoever is signed in.
  return asksForSignIn
    ? toSignIn
    : { route: publicAppRoute(pathname)!, isPublic: true, address };
}

function withPublicAppHeaders(response: Response): Response {
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  // Nor does a page of somebody else show its images.
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return withPublicHeaders(response);
}

/** A page of a public app. Like a public page it does not know who asks. */
async function passPublicApp(
  request: NextRequest,
  route: string,
  address: string,
): Promise<Response> {
  const refusal = await countPublicAppView(request.headers);
  if (refusal) {
    return withPublicAppHeaders(tooManyRequests(request.headers, refusal));
  }
  const target = new URL(route, request.url);
  target.search = request.nextUrl.search;
  // Its forms solve the challenge against bots in a worker, which is a file of the build.
  const policy = [
    ...[...PUBLIC_POLICY, "worker-src 'self'"],
    ...((await mayUseTurnstile(hasAppFormKeys(address)))
      ? [`frame-src ${TURNSTILE_ORIGIN}`]
      : []),
  ];
  return withPublicAppHeaders(
    renderPage(request, policy, namelessHeaders(request), target),
  );
}

/** What the pages of public apps load, and their forms when they are sent. */
async function passPublicAppData(request: NextRequest): Promise<Response> {
  const pass = async () => {
    const refusal = await countPublicAppData(request.headers);
    if (refusal) return tooManyRequests(request.headers, refusal);
    if (!isReadOnly(request)) {
      const isSent =
        request.method === "POST" && isPublicFormPath(request.nextUrl.pathname);
      if (!isSent) {
        return new Response(null, {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }
      // Only from the app itself, not from a page of somebody else.
      if (request.headers.get("origin") !== readAuthEnv().publicUrl.origin) {
        return new Response(null, { status: 403 });
      }
    }
    return NextResponse.next({
      request: { headers: namelessHeaders(request) },
    });
  };
  return withPublicAppHeaders(await pass());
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

/**
 * What a calendar program fetches without a session. The secret is in the path, so nothing here may tell of it. The
 * handler sets Cache-Control, which depends on what it finds.
 */
async function passCalendarFeed(
  request: NextRequest,
  pathname: string,
): Promise<Response> {
  let response: Response;
  const refusal = await countPublicRequest(request.headers);
  if (refusal) {
    response = tooManyRequests(request.headers, refusal);
    response.headers.set("Cache-Control", "no-store");
  } else if (!isReadOnly(request)) {
    response = new Response(null, {
      status: 405,
      headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" },
    });
  } else if (!isCalendarFeedRoute(pathname)) {
    return nothingHere();
  } else {
    response = NextResponse.next({
      request: { headers: namelessHeaders(request) },
    });
  }
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

async function mayBeListed(
  token: string,
  pageId: string | null,
): Promise<boolean> {
  try {
    return await isPublicSearchable(token, pageId);
  } catch (error) {
    log("warn", "public share not checked", errorFields(error));
    return false;
  }
}

const BOARD_FONT = /^\/excalidraw\/fonts\/[^/]+\/[^/]+\.woff2$/;

/**
 * First gate for every route except /api/v1 and /mcp, whose handlers authenticate themselves: a session
 * validated against the database, not just a cookie that is present. Pages and operations check
 * again on their own (see src/lib/auth/page.ts). It also counts every request against its limit, as
 * far as src/lib/rate-limit/routes.ts does not leave that to somebody else.
 */
export async function proxy(request: NextRequest): Promise<Response> {
  // The second domain shows nothing of the app, also where the reverse proxy leads it here by mistake. Looked at first,
  // so that it stays so if the same name was once confirmed as the domain of a teamspace.
  if (isHtmlPreviewHost(request.headers)) {
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  let domain: string | null;
  try {
    domain = await readRequestDomain(request.headers);
  } catch (error) {
    return notServed("domain", error);
  }
  if (domain !== null) return passDomain(request, domain);
  const { pathname } = request.nextUrl;
  if (
    isDomainRoute(pathname) ||
    isAppSignInRoute(pathname) ||
    isPublicAppRoute(pathname)
  ) {
    return nothingHere();
  }
  // A file of the build. It passes here only so that the host is looked at.
  if (BOARD_FONT.test(pathname)) return NextResponse.next();
  // Before a session counts. Whoever opens the address then makes the browser ask again.
  if (isBrowserPrefetch(request.headers)) {
    return new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const kind = classifyPath(pathname);
  if (kind === "public") {
    if (limitOf(pathname).by === "proxy") {
      const refusal = await countAddress(request.headers);
      if (refusal) return tooManyRequests(request.headers, refusal);
    }
    const usesTurnstile =
      pathname === SIGN_IN_PATH && (await mayUseTurnstile(hasSignInKeys(null)));
    const response = renderPage(request, appPolicy(usesTurnstile));
    // The query of a sign-in of an assistant is signed, so it is kept like a token.
    const isForAssistant =
      pathname === SIGN_IN_PATH && request.nextUrl.searchParams.has("sig");
    if (pathname.startsWith(INVITATION_PREFIX) || isForAssistant) {
      // The path carries a one-time token: keep it out of caches and Referer headers.
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("Referrer-Policy", "no-referrer");
    }
    return response;
  }

  if (kind === "public-share") return passPublicShare(request, pathname);
  if (kind === "calendar-feed") return passCalendarFeed(request, pathname);
  if (kind === "public-app-data") return passPublicAppData(request);
  if (kind === "guest-board") return passGuest(request, pathname);

  if (kind === "app-look") {
    const refusal = await countAddress(request.headers);
    if (refusal) return tooManyRequests(request.headers, refusal);
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  if (kind === "api-v1") {
    // Not a gate: a Bearer token is no cookie. Every handler there authenticates through
    // apiRoute (src/lib/api/route.ts), which also answers 401 in the API error format, and
    // the MCP endpoint does it itself (src/lib/mcp/route.ts).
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
  let app: Awaited<ReturnType<typeof readAppRoute>> = null;
  if (!refusal && kind === "page") {
    try {
      app = await readAppRoute(request, isSignedIn ? session.user.id : null);
    } catch (error) {
      return notServed("app", error);
    }
  }
  if (app?.isPublic) return passPublicApp(request, app.route, app.address!);
  const isConnectPage = pathname === CONNECT_ASSISTANT_PATH;
  let response: Response;
  if (refusal) {
    response = tooManyRequests(request.headers, refusal);
  } else if (app) {
    // In place, so that the app is there after the sign-in. Whether there is one, and which, does not count here.
    response = renderPage(
      request,
      appPolicy(await mayUseTurnstile(hasSignInKeys(app.address))),
      new Headers(request.headers),
      new URL(app.route, request.url),
    );
  } else if (isSignedIn) {
    // Next.js sends no header of a handler that is set here already.
    response =
      kind === "page" && !isAppSeenAsData(pathname)
        ? renderPage(
            request,
            isConnectPage
              ? connectPolicy()
              : appPolicy(isTurnstileKeysPath(pathname)),
          )
        : NextResponse.next();
  } else if (kind === "api") {
    response = NextResponse.json({ error: "unauthorized" }, { status: 401 });
  } else {
    // The sign-in gets the request of the assistant along, which it checks before it leads back.
    const query = isConnectPage ? request.nextUrl.search : "";
    response = NextResponse.redirect(
      new URL(signInPathFor(pathname) + query, request.url),
    );
  }
  for (const cookie of authHeaders.getSetCookie()) {
    response.headers.append("Set-Cookie", cookie);
  }
  // Account-specific responses must not be served from a cache after an account change. An image of a
  // symbol is kept apart by its cookie and says for itself how long it holds.
  if (!isSignedIn || refusal || !isSymbolImagePath(pathname)) {
    response.headers.set("Cache-Control", "private, no-store");
  }
  if (isConnectPage) {
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("X-Frame-Options", "DENY");
  }
  return response;
}

export const config = {
  // Uploads, and what may be as large, go past the proxy: for whatever passes it, Next.js holds the body in memory and hands on
  // only the first 10 MB. They authenticate through apiRoute like everything under /api/v1.
  matcher: [
    "/((?!_next/static/|api/v1/projects/[^/]+/files$|api/v1/teamspaces/[^/]+/files$|api/v1/personal-areas/[^/]+/files$|api/v1/bases/[^/]+/files$|api/v1/bases/[^/]+/tables/[^/]+/entries/[^/]+/files$|api/v1/files/[^/]+/versions$|api/v1/tasks/[^/]+/projects/[^/]+/attachments$|api/v1/workspaces/[^/]+/chat-channels/[^/]+/files$|api/v1/page-imports/[^/]+/archive$|api/v1/page-imports/[^/]+/files$|api/v1/base-imports/[^/]+/content$|api/v1/(?:workspaces|projects|teamspaces|bases|pages|boards)/[^/]+/symbol/image$|api/v1/boards/[^/]+/content$).*)",
  ],
};
