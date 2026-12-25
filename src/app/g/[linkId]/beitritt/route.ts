import { answerGuest, guestAnswer, noGuest } from "@/app/g/answers";
import { guestState } from "@/app/g/guest";
import { GUEST_LIMITS, joinBoard } from "@/lib/boards";
import { guestCookies } from "@/lib/boards/guest-cookie";
import {
  addressLimit,
  QUARTER_HOUR,
  takeAttempt,
} from "@/lib/rate-limit/attempts";
import { readBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const MAX_BODY = 4_096;

function read(body: Buffer): { secret: string; name: string } | null {
  try {
    const { secret, name } = JSON.parse(body.toString()) as Record<
      string,
      unknown
    >;
    return typeof secret === "string" && typeof name === "string"
      ? { secret, name }
      : null;
  } catch {
    return null;
  }
}

/** Exchanges the secret of the link for the cookies of a guest with this name. */
export const POST = (
  request: Request,
  { params }: { params: Promise<{ linkId: string }> },
): Promise<Response> =>
  answerGuest(async () => {
    const { linkId } = await params;
    const body = await readBody(request, MAX_BODY);
    if (!body) return guestAnswer(413, { error: "too_large" });
    const asked = read(body);
    if (!asked) return guestAnswer(400, { error: "invalid_request" });

    const attempt = await takeAttempt([
      addressLimit(
        "guest-join-address",
        request.headers,
        GUEST_LIMITS.failedJoins,
        QUARTER_HOUR,
      ),
    ]);
    if (attempt.refusedFor > 0) {
      return guestAnswer(
        429,
        { error: "rate_limited", retryAfter: attempt.refusedFor },
        { "Retry-After": String(attempt.refusedFor) },
      );
    }
    let result: Awaited<ReturnType<typeof joinBoard>> | undefined;
    try {
      result = await joinBoard(linkId, asked.secret, asked.name);
    } finally {
      const { status } = result ?? {};
      if (status !== "not_found" && status !== "busy") await attempt.giveBack();
    }
    if (result.status === "not_found") return noGuest();
    if (result.status === "invalid_name") {
      return guestAnswer(400, { error: "invalid_name" });
    }
    if (result.status === "busy") return guestAnswer(429, { error: "busy" });

    const { session, guest } = result;
    const state = await guestState(session, guest);
    if (!state) return noGuest();
    const response = guestAnswer(200, state);
    for (const cookie of guestCookies(linkId, guest, {
      value: session,
      expiresAt: guest.expiresAt,
    })) {
      response.headers.append("Set-Cookie", cookie);
    }
    return response;
  });
