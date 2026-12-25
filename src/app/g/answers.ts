import { errorFields, log } from "@/lib/log";

/**
 * What the routes for guests of a board answer. src/proxy.ts has checked where a write comes from and
 * adds the headers that all of them have in common.
 */

export const guestAnswer = (
  status: number,
  body: object,
  headers: Record<string, string> = {},
): Response =>
  Response.json(body, {
    status,
    headers: {
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      ...headers,
    },
  });

/** The one answer without a guest: the link or session is over, rests or never was. */
export const noGuest = (): Response => guestAnswer(404, { error: "not_found" });

/** Caught here so that nothing of the request ends up in the error log of the framework. */
export async function answerGuest(
  handle: () => Promise<Response>,
): Promise<Response> {
  try {
    return await handle();
  } catch (error) {
    log("error", "guest not answered", errorFields(error));
    return guestAnswer(500, { error: "internal" });
  }
}
