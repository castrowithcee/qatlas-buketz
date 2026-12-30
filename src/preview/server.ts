import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { pipeline } from "node:stream/promises";
import { readAuthEnv } from "@/lib/auth/config";
import { isBrowserPrefetch } from "@/lib/auth/prefetch";
import { withPublicPool } from "@/lib/db";
import { htmlRunHeaders, openHtmlRun, readHtmlRun } from "@/lib/files";
import {
  HTML_RUNS_PREFIX,
  isHtmlPreviewHost,
} from "@/lib/files/html-preview-url";
import { errorFields, log } from "@/lib/log";
import { countHtmlRun } from "@/lib/rate-limit/clients";
import { SECURITY_HEADERS } from "@/lib/security-headers";
import { StorageNotFoundError } from "@/lib/storage";

/**
 * All of the second domain: an HTML file with its scripts for whoever has the address of a run, and
 * nothing else. It knows no session, and neither reads nor sets a cookie.
 */

/** The only headers that are looked at. */
const READ_HEADERS = [
  "host",
  "x-forwarded-host",
  "sec-fetch-dest",
  "sec-purpose",
  "purpose",
  "x-moz",
];

function empty(
  response: ServerResponse,
  status = 404,
  headers: Record<string, string> = {},
) {
  response
    .writeHead(status, {
      "Content-Length": "0",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
      ...headers,
    })
    .end();
}

/** The run a frame asks for. Costs nothing that anybody could wear out, so nobody is counted for it. */
function runOf({ method, url = "", headers: all }: IncomingMessage) {
  const headers = new Headers(
    READ_HEADERS.flatMap((name) => {
      const value = all[name];
      return typeof value === "string" ? [[name, value]] : [];
    }) as [string, string][],
  );
  return method === "GET" &&
    url.startsWith(HTML_RUNS_PREFIX) &&
    headers.get("sec-fetch-dest") === "iframe" &&
    !isBrowserPrefetch(headers) &&
    isHtmlPreviewHost(headers)
    ? readHtmlRun(url.slice(HTML_RUNS_PREFIX.length))
    : null;
}

async function answer(request: IncomingMessage, response: ServerResponse) {
  const run = runOf(request);
  if (!run) return empty(response);
  const refusal = await countHtmlRun(run.accountId);
  if (refusal) {
    return empty(response, 429, {
      "Retry-After": String(Math.max(1, Math.ceil(refusal.seconds))),
    });
  }
  const file = await openHtmlRun(run);
  if (!file) return empty(response);
  const content = await file.open();
  response.writeHead(200, {
    ...htmlRunHeaders(file.name, readAuthEnv().publicUrl.origin),
    "Content-Length": String(file.size),
  });
  await pipeline(content, response);
}

export const createPreview = (): Server =>
  createServer((request, response) => {
    withPublicPool(() => answer(request, response)).catch((error: unknown) => {
      const { code } = error as { code?: unknown };
      // Whoever leaves early is no fault.
      if (code === "ERR_STREAM_PREMATURE_CLOSE") return;
      if (!(error instanceof StorageNotFoundError)) {
        // Without the address, which would open the file.
        log("error", "HTML file not delivered", errorFields(error));
      }
      if (response.headersSent) response.destroy();
      else empty(response);
    });
  });
