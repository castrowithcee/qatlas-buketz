import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { errorFields, log } from "@/lib/log";
import { normalizeDomainName } from "@/lib/shares/domain-name";
import { getDomainLink } from "@/lib/shares/domain-serving";

/**
 * A server of its own for a reverse proxy that asks before it gets a certificate: GET
 * /domain?domain=<name> answers 200 for a domain that is served right now, 404 for every other one
 * and 503 when it cannot tell. It has no other path and no content, and its port is never published.
 */

export const DOMAIN_CHECK_PORT = 3003;

const MAX_URL_LENGTH = 600;
/** Anybody on the internet makes the proxy ask, with any name. */
const LIMITS = {
  cacheMs: 30_000,
  /** Short, so that hardly a certificate is fetched for a domain that has just ended. */
  servedMs: 5_000,
  cacheSize: 10_000,
  concurrent: 4,
  perSecond: 50,
  timeoutMs: 3_000,
};

export function createDomainCheck(
  resolve: (name: string) => Promise<string | null> = getDomainLink,
  limits: Partial<typeof LIMITS> = {},
): Server {
  const { cacheMs, servedMs, cacheSize, concurrent, perSecond, timeoutMs } = {
    ...LIMITS,
    ...limits,
  };
  const cache = new Map<string, { served: boolean; until: number }>();
  let running = 0;
  let second = 0;
  let started = 0;

  /** Null when it cannot be told now. */
  async function served(name: string): Promise<boolean | null> {
    const now = Date.now();
    const known = cache.get(name);
    if (known && known.until > now) return known.served;
    if (second !== Math.floor(now / 1000)) {
      second = Math.floor(now / 1000);
      started = 0;
    }
    if (running >= concurrent || started >= perSecond) return null;
    running += 1;
    started += 1;
    // Stays counted until the database is done, also after the answer was given up on.
    const asked = resolve(name)
      .then((link) => {
        cache.delete(name);
        // The oldest goes first.
        if (cache.size >= cacheSize) cache.delete(cache.keys().next().value!);
        const served = link !== null;
        const until = now + (served ? servedMs : cacheMs);
        cache.set(name, { served, until });
        return served;
      })
      .finally(() => (running -= 1));
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((done) => {
      timer = setTimeout(done, timeoutMs, null);
    });
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function answer({ method, url = "" }: IncomingMessage) {
    if (method !== "GET") return 405;
    if (url.length > MAX_URL_LENGTH) return 404;
    const { pathname, searchParams } = new URL(url, "http://check");
    const asked = searchParams.getAll("domain");
    if (pathname !== "/domain" || asked.length !== 1) return 404;
    const name = normalizeDomainName(asked[0]!);
    if (!name) return 404;
    const result = await served(name);
    return result === null ? 503 : result ? 200 : 404;
  }

  const send = (response: ServerResponse, status: number) =>
    response
      .writeHead(status, {
        "Content-Length": "0",
        "Cache-Control": "no-store",
      })
      .end();

  const server = createServer({ maxHeaderSize: 4096 }, (request, response) => {
    answer(request).then(
      (status) => send(response, status),
      (error: unknown) => {
        log("error", "domain not checked", errorFields(error));
        send(response, 503);
      },
    );
  });
  server.headersTimeout = 5_000;
  server.requestTimeout = 5_000;
  server.maxConnections = 100;
  return server;
}

export function startDomainCheck(): void {
  createDomainCheck()
    .on("error", (error) =>
      log("error", "domain check not started", errorFields(error)),
    )
    .listen(DOMAIN_CHECK_PORT);
}
