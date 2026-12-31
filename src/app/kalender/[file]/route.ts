import { createHash } from "node:crypto";
import { readCalendarFeed } from "@/lib/calendars/feed";
import { errorFields, log } from "@/lib/log";

/**
 * The subscription of a calendar. Without a session: the address is the secret. src/proxy.ts limits it per address of
 * the client and sets what every answer of it says.
 */

export const dynamic = "force-dynamic";

const plain = (text: string, status: number, headers = {}) =>
  new Response(`${text}\n`, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store",
      ...headers,
    },
  });

export async function GET(
  request: Request,
  { params }: { params: Promise<{ file: string }> },
): Promise<Response> {
  try {
    const answer = await readCalendarFeed((await params).file);
    if (answer.status === "not_found") return plain("Nicht gefunden", 404);
    if (answer.status === "limited") {
      return plain("Zu viele Abrufe", 429, {
        "Retry-After": String(answer.retryAfter),
      });
    }
    const etag = `"${createHash("sha256").update(answer.body).digest("base64url")}"`;
    // Kept, but asked for again each time.
    const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
    const known = (request.headers.get("if-none-match") ?? "")
      .split(",")
      .map((tag) => tag.trim().replace(/^W\//, ""));
    if (known.includes(etag)) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(answer.body, {
      headers: {
        ...headers,
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'inline; filename="qatlas-one.ics"',
      },
    });
  } catch (error) {
    log("error", "calendar not served", errorFields(error));
    return plain("Gerade nicht erreichbar", 503, { "Retry-After": "300" });
  }
}
