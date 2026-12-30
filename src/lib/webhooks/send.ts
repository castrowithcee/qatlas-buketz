import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import {
  type AddressCheck,
  AddressError,
  guardedLookup,
  literalAddress,
} from "./address";
import type { DeliveryError } from "./rules";

/** From looking up the name to the head of the answer. */
export const SEND_TIMEOUT_MS = 10_000;

export type Outcome = {
  /** Null without an answer. */
  responseStatus: number | null;
  durationMs: number;
  /** Null when the receiver accepted the message. */
  error: DeliveryError | null;
  /** As the receiver sent it, if it did. */
  retryAfter?: string;
};

function errorOf(error: Error & { code?: string }): DeliveryError {
  if (error instanceof AddressError) return "address";
  if (error.name === "AbortError" || error.name === "TimeoutError") {
    return "timeout";
  }
  return /CERT|TLS|SSL|EPROTO|UNABLE_TO/.test(error.code ?? "")
    ? "tls"
    : "connection";
}

function errorOfStatus(status: number): DeliveryError | null {
  if (status >= 200 && status < 300) return null;
  return status >= 300 && status < 400 ? "redirect" : "status";
}

/**
 * Posts the body once and never fails. Only the status of the answer counts: the rest is not read,
 * and a redirect is not followed, because it could lead anywhere.
 */
export function send(
  address: string,
  headers: Record<string, string>,
  body: string | Buffer,
  allows: AddressCheck,
  timeoutMs = SEND_TIMEOUT_MS,
): Promise<Outcome> {
  const startedAt = performance.now();
  const url = new URL(address);
  return new Promise((resolve) => {
    const finish = (
      error: DeliveryError | null,
      responseStatus: number | null = null,
      retryAfter?: string,
    ) =>
      resolve({
        responseStatus,
        // The time to look up a name would tell whether it exists.
        durationMs:
          error === "address" ? 0 : Math.round(performance.now() - startedAt),
        error,
        retryAfter,
      });
    // No name is looked up for an address, so nothing else would check it.
    const literal = literalAddress(url);
    if (literal !== null && !allows(literal)) {
      return finish("address");
    }
    const request = (url.protocol === "https:" ? requestHttps : requestHttp)(
      url,
      {
        method: "POST",
        // A connection of its own, whose address was just checked.
        agent: false,
        lookup: guardedLookup(allows),
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          "user-agent": "QatlasOne-Webhooks/1",
          ...headers,
        },
      },
      (response) => {
        const status = response.statusCode!;
        finish(errorOfStatus(status), status, response.headers["retry-after"]);
        response.destroy();
      },
    );
    request.on("error", (error) => finish(errorOf(error)));
    request.end(body);
  });
}
