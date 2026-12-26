import { z } from "zod";
import {
  MAX_TURNSTILE_TOKEN,
  WITHOUT_TURNSTILE,
  type TurnstileExchange,
} from "@/lib/bot-protection";

/** What every address answers that exchanges a token of Turnstile for a proof. A challenge comes from the same address. */

export const EXCHANGE_MAX_BYTES = 4_096;
export const exchangeTokenSchema = z.string().min(1).max(MAX_TURNSTILE_TOKEN);

/** Whether a challenge is asked for that needs nothing of Cloudflare. */
export const isWithoutTurnstile = (query: URLSearchParams) =>
  query.get(WITHOUT_TURNSTILE.name) === WITHOUT_TURNSTILE.value;

export function exchangeAnswer(result: TurnstileExchange): Response {
  switch (result.status) {
    case "ok":
      return Response.json({ proof: result.proof });
    case "refused":
      return Response.json({ error: "refused" }, { status: 409 });
    case "unavailable":
      return Response.json({ error: "unavailable" }, { status: 503 });
    case "wait":
      return Response.json(
        { error: "rate_limited", retryAfter: result.seconds },
        { status: 429, headers: { "Retry-After": String(result.seconds) } },
      );
  }
}
