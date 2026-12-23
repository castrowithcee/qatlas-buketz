import { readAuthEnv } from "@/lib/auth/config";
import { linkLimit } from "@/lib/auth/attempts";
import { acceptInvitation } from "@/lib/invitations";
import { errorFields, log } from "@/lib/log";
import { takeAttempt } from "@/lib/rate-limit/attempts";

export const dynamic = "force-dynamic";

const MAX_BODY = 4096;

function reply(
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      ...headers,
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  // Not a cookie write, but checked like one: only the own form may submit here.
  if (request.headers.get("origin") !== readAuthEnv().publicUrl.origin) {
    return reply(403, { error: "forbidden" });
  }
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return reply(413, { error: "too_large" });
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return reply(400, { error: "invalid_request" });
    }
    const { token, password } = (body ?? {}) as Record<string, unknown>;
    if (typeof token !== "string" || typeof password !== "string") {
      return reply(400, { error: "invalid_request" });
    }

    const attempt = await takeAttempt([linkLimit(request.headers)]);
    if (attempt.refusedFor > 0) {
      return reply(
        429,
        { error: "rate_limited", retryAfter: attempt.refusedFor },
        { "Retry-After": String(attempt.refusedFor) },
      );
    }
    let result: Awaited<ReturnType<typeof acceptInvitation>> | undefined;
    try {
      result = await acceptInvitation(token, password);
    } finally {
      // Only a link that does not work counts.
      if (result !== "invalid") await attempt.giveBack();
    }
    if (result === "accepted") return reply(200, { status: "accepted" });
    return reply(400, {
      error: result === "weak_password" ? "weak_password" : "invalid",
    });
  } catch (error) {
    // Caught here so that nothing from the request ends up in a framework error log.
    log("error", "invitation accept failed", errorFields(error));
    return reply(500, { error: "internal" });
  }
}
