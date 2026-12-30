/** The HTTP interface of the fetcher: POST /preview {"url"}, POST /calendar {"url"}, GET /release and GET /health. */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { errorFields, log } from "@/lib/log";
import {
  CALENDAR_TYPE,
  type WireCalendarRefusal,
} from "@/lib/link-previews/protocol";
import { fetchCalendar } from "./calendar";
import { DEFAULT_OPTIONS, fetchPreview, type PreviewOptions } from "./preview";
import { fetchRelease } from "./release";

const MAX_CONCURRENT = 4;
const MAX_REQUEST_BYTES = 16 * 1024;

async function readUrl(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) return null;
    chunks.push(chunk);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const url = (body as { url?: unknown } | null)?.url;
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

export function createFetcherServer(
  options: PreviewOptions = DEFAULT_OPTIONS,
  maxConcurrent = MAX_CONCURRENT,
): Server {
  let running = 0;
  return createServer((request, response) => {
    const answer = (status: number, body: unknown) => {
      response.writeHead(status, {
        "Content-Type": "application/json",
        Connection: "close",
      });
      response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && request.url === "/health") {
      return answer(200, { status: "ok" });
    }
    // Matched as a whole: a release request takes no address and no parameter.
    const release = request.method === "GET" && request.url === "/release";
    const wanted = request.method === "POST" ? request.url : undefined;
    if (!release && wanted !== "/preview" && wanted !== "/calendar") {
      return answer(404, { status: "not-found" });
    }
    if (running >= maxConcurrent) return answer(503, { status: "busy" });
    running++;
    void (async () => {
      if (release) {
        const found = await fetchRelease(options);
        if (found.status === "unavailable") {
          log("info", "release unavailable", { reason: found.reason });
        }
        return answer(200, found);
      }
      const url = await readUrl(request);
      if (url === null) return answer(400, { status: "bad-request" });
      if (wanted === "/calendar") {
        const calendar = await fetchCalendar(url, options);
        if (calendar.status === "ok") {
          response.writeHead(200, {
            "Content-Type": CALENDAR_TYPE,
            Connection: "close",
          });
          response.end(calendar.data);
          return;
        }
        // Without the host, unlike below: the address is a secret.
        log("info", "calendar unavailable", { reason: calendar.reason });
        return answer(200, calendar satisfies WireCalendarRefusal);
      }
      const { host, ...preview } = await fetchPreview(url, options);
      if (preview.status === "unavailable") {
        log("info", "preview unavailable", { reason: preview.reason, host });
      }
      answer(200, preview);
    })()
      .catch((error) => {
        log("error", "fetch failed", errorFields(error));
        if (!response.headersSent) answer(500, { status: "error" });
      })
      .finally(() => running--);
  });
}
