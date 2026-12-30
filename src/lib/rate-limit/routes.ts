/**
 * Every way into the app and what limits it. The proxy reads from here what it has to count, and
 * routes.test.ts fails for a path of the app that nobody limits.
 */

export type LimitedRoute = {
  pattern: RegExp;
  limit: string;
  /**
   * "proxy": src/proxy.ts. "apiRoute": src/lib/api/route.ts. "handler": the route file, which has
   * to contain `calls`. "collab": the service of that name. "static": nobody, for answers without
   * database and computing, which are up to the reverse proxy.
   */
  by: "proxy" | "apiRoute" | "handler" | "collab" | "static";
  calls?: string;
};

/** The first one that matches holds. */
const LIMITED_ROUTES: LimitedRoute[] = [
  { pattern: /^\/_next\/static\//, limit: "files of the build", by: "static" },
  {
    pattern: /^\/excalidraw\/fonts\/[^/]+\/[^/]+\.woff2$/,
    limit: "fonts of boards, files of the build",
    by: "static",
  },
  {
    // Answered by the redirects of next.config.ts, before the proxy. Their target is limited.
    pattern:
      /^\/workspaces\/[^/]+\/(projekte\/[^/]+\/(board|tabelle)|wissen\/[^/]+\/mitglieder|(projekte\/[^/]+\/dokumentation|wissen\/[^/]+\/seiten)\/[^/]+\/versionen(\/[^/]+)?)$/,
    limit: "redirects of former addresses",
    by: "static",
  },
  {
    pattern: /^\/collab\//,
    limit:
      "connections per session or address, of guests per address, in memory",
    by: "collab",
  },
  {
    pattern: /^\/api\/health$/,
    limit: "requests per address, in memory",
    by: "handler",
    calls: "refusedFor(",
  },
  {
    pattern: /^\/api\/auth(\/|$)/,
    limit:
      "requests per session or address, failed attempts in src/lib/auth/attempts.ts, documents of assistants per minute in the CIMD plugin",
    by: "handler",
    calls: "countSessionCheck(",
  },
  {
    pattern: /^\/api\/v1(\/|$)/,
    limit: "requests per token and account, or per address",
    by: "apiRoute",
  },
  {
    pattern: /^\/mcp$/,
    limit:
      "requests per token and account, or per address, and what its tools call of the API there",
    by: "handler",
    calls: "answerMcp(",
  },
  {
    pattern: /^\/anmelden\/schutz$/,
    limit:
      "requests per address, and what asks Cloudflare per address in src/lib/bot-protection/turnstile.ts",
    by: "proxy",
  },
  {
    pattern: /^\/\.well-known\//,
    limit: "requests per address",
    by: "proxy",
  },
  {
    pattern: /^\/s\//,
    limit: "requests per address, apart from those of the app",
    by: "proxy",
  },
  {
    pattern: /^\/kalender\//,
    limit:
      "requests per address, as below /s/, and per subscribed calendar and hour in src/lib/calendars/feed.ts",
    by: "proxy",
  },
  {
    pattern: /^\/app-daten\//,
    limit:
      "requests per address, apart from the views of public apps, and what is sent per app, address and day in src/lib/apps/public-sending.ts, and what asks Cloudflare per address in src/lib/bot-protection/turnstile.ts",
    by: "proxy",
  },
  {
    // Reached only through the domain of a teamspace, whose own addresses the proxy counts the same way.
    pattern: /^\/eigene-domain\//,
    limit: "requests per address, as below /s/",
    by: "proxy",
  },
  {
    pattern: /^\/g\//,
    limit:
      "requests of guests per address, apart from both, and attempts to come in",
    by: "proxy",
  },
  {
    // Pages, Server Actions, which are sent to the path of a page, and all other route handlers.
    pattern: /^\//,
    limit:
      "appRequests per account, without a session requests per address, for a public app its views per address as well",
    by: "proxy",
  },
];

export const limitOf = (pathname: string): LimitedRoute =>
  LIMITED_ROUTES.find(({ pattern }) => pattern.test(pathname))!;

/** What listens besides the app. Only collab and preview are reached from outside. */
export const SERVICES = {
  collab: "public below /collab/",
  preview: "public on HTML_PREVIEW_URL, in the process of the app",
  reader: "internal",
  fetcher: "internal",
  // Limits itself: lookups at the same time and per second, in memory.
  "domain-check": "internal",
} as const;
