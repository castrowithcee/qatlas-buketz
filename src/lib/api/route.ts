import { readAuthEnv } from "@/lib/auth/config";
import { errorFields, log } from "@/lib/log";
import { consumeRateLimit } from "@/lib/rate-limit";
import { API_RATE_LIMIT } from "./contract";
import { authenticateRequest, type ApiAuth } from "./auth";
import { runIdempotent } from "./idempotency";
import { API_BASE_HEADERS, ApiError, errorResponse, errors } from "./errors";

/**
 * The only way to write a handler under /api/v1. The proxy lets these paths through without a
 * session so that Bearer tokens can arrive, which makes this wrapper the access check: it
 * authenticates before the handler runs, answers 401 in the error format instead of redirecting,
 * refuses writes with a read-only token, checks the Origin of cookie writes, runs a write once per
 * Idempotency-Key, and puts Cache-Control: no-store on every response.
 * route.test.ts fails for a route file under /api/v1 that does not use it.
 */

export type ApiContext = {
  request: Request;
  auth: ApiAuth;
  /** Raw path parameters, to be validated with the params schema of the endpoint. */
  params: RawParams;
};

type RawParams = Record<string, string | string[] | undefined>;

export type ApiRouteOptions = {
  /**
   * "any": token or session. "session": account management, which a token may never do; a request
   * with a Bearer header is refused with 403 even if it also carries a valid session cookie.
   */
  access: "any" | "session";
  /**
   * false only for a handler that never changes anything. Every other write method demands an
   * Idempotency-Key, its changes must go through withActingAccount, and its answer is stored for
   * 24 hours, so it must not contain a secret and keeps only status and JSON body on repetition.
   */
  idempotent?: false;
};

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type ApiHandler = (context: ApiContext) => Promise<Response> | Response;

export function apiRoute(
  options: ApiRouteOptions,
  handler: ApiHandler,
): (
  request: Request,
  context?: { params: Promise<RawParams> },
) => Promise<Response> {
  return async (request, context) => {
    try {
      const auth = await authenticateRequest(request.headers);
      if (!auth) throw errors.unauthenticated();
      // Per token, so one agent cannot use up what the others or the app need; cookie calls
      // count per account. Ids are uuids and cannot collide with the client addresses Better
      // Auth and the other limits use as key prefix.
      const limit = await consumeRateLimit(
        `${auth.actor.tokenId ?? auth.actor.accountId}|/api/v1`,
        API_RATE_LIMIT,
      );
      if (!limit.allowed) throw errors.rateLimited(limit.retryAfter);
      const writes = WRITE_METHODS.has(request.method.toUpperCase());
      if (writes && auth.via === "token" && auth.readOnly) {
        throw errors.tokenReadOnly();
      }
      if (options.access === "session" && auth.via !== "session") {
        throw errors.tokenNotAllowed();
      }
      if (
        auth.via === "session" &&
        writes &&
        request.headers.get("origin") !== readAuthEnv().publicUrl.origin
      ) {
        throw errors.originMismatch();
      }
      const params = (await context?.params) ?? {};
      const execute = () => handler({ request, auth, params });
      const response =
        writes && options.idempotent !== false
          ? await runIdempotent(request, auth.actor, execute)
          : await execute();
      for (const [name, value] of Object.entries(API_BASE_HEADERS)) {
        response.headers.set(name, value);
      }
      return response;
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error.init);
      // Only name and code: messages of driver errors may echo connection details.
      log("error", "api request failed", errorFields(error));
      return errorResponse(errors.internal().init);
    }
  };
}
