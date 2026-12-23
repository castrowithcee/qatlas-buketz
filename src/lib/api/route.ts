import { readAuthEnv } from "@/lib/auth/config";
import { errorFields, type LogFields } from "@/lib/log";
import { consumeRateLimit } from "@/lib/rate-limit";
import { API_RATE_LIMIT } from "./contract";
import { authenticateRequest, type ApiAuth } from "./auth";
import { logApiError, routePattern } from "./error-log";
import { runIdempotent, runPrepared } from "./idempotency";
import { API_BASE_HEADERS, ApiError, errorResponse, errors } from "./errors";

/**
 * The only way to write a handler under /api/v1. The proxy lets these paths through without a
 * session so that Bearer tokens can arrive, which makes this wrapper the access check: it
 * authenticates before the handler runs, answers 401 in the error format instead of redirecting,
 * refuses writes with a read-only token, checks the Origin of cookie writes, runs a write once per
 * Idempotency-Key, puts Cache-Control: no-store on every response and logs every error answer.
 * route.test.ts fails for a route file under /api/v1 that does not use it.
 */

export type ApiContext = {
  request: Request;
  auth: ApiAuth;
  /** Raw path parameters, to be validated with the params schema of the endpoint. */
  params: RawParams;
};

type RawParams = Record<string, string | string[] | undefined>;

export type ApiRouteOptions<Prepared = undefined> = {
  /**
   * "any": token or session. "session": account management, which a token may never do; a request
   * with a Bearer header is refused with 403 even if it also carries a valid session cookie.
   */
  access: "any" | "session";
  /**
   * false only for a handler that never changes anything. Every other write method demands an
   * Idempotency-Key, its changes must go through withActingAccount, and its answer is stored for
   * 24 hours, so it must not contain a secret and keeps only status and JSON body on repetition.
   * "operations": a handler that runs each of its operations once itself, with runOnce.
   * "upload": a handler that runs through runUpload, because its body must not be held in memory.
   */
  idempotent?: false | "operations" | "upload";
  /**
   * Long work in front of a write that runs once per key, such as a conversion. No transaction is
   * open meanwhile. It may read and refuse, and what it returns is given to the handler.
   */
  prepare?: (context: ApiContext) => Promise<Prepared>;
};

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type ApiHandler<Prepared = undefined> = (
  context: ApiContext,
  prepared: Prepared,
) => Promise<Response> | Response;

export type ApiRoute = ((
  request: Request,
  context?: { params: Promise<RawParams> },
) => Promise<Response>) & {
  /** What is behind the route, for a batch that has done the checks in front of it already. */
  inner: {
    options: Pick<ApiRouteOptions, "access" | "idempotent">;
    /** Does the long work, if any, and returns the write itself. */
    begin: (context: ApiContext) => Promise<() => Promise<Response> | Response>;
  };
};

/**
 * Counts requests against the limit, 429 beyond it. Per token, so one agent cannot use up what the
 * others or the app need; cookie calls count per account. Ids are uuids and cannot collide with
 * the client addresses Better Auth and the other limits use as key prefix.
 */
export async function countRequests(auth: ApiAuth, count = 1): Promise<void> {
  const limit = await consumeRateLimit(
    `${auth.actor.tokenId ?? auth.actor.accountId}|/api/v1`,
    API_RATE_LIMIT,
    Date.now(),
    count,
  );
  if (!limit.allowed) throw errors.rateLimited(limit.retryAfter);
}

export function apiRoute<Prepared = undefined>(
  { prepare, ...options }: ApiRouteOptions<Prepared>,
  handler: ApiHandler<Prepared>,
): ApiRoute {
  const begin = async (context: ApiContext) => {
    const prepared = (await prepare?.(context)) as Prepared;
    return () => handler(context, prepared);
  };
  const answer = async (
    request: Request,
    context?: { params: Promise<RawParams> },
  ): Promise<{ response: Response; fault?: LogFields }> => {
    try {
      const auth = await authenticateRequest(request.headers);
      if (!auth) throw errors.unauthenticated();
      await countRequests(auth);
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
      const open = () => begin({ request, auth, params });
      const execute = async () => (await open())();
      const response =
        writes && options.idempotent === undefined
          ? await (prepare
              ? runPrepared(request, auth.actor, open)
              : runIdempotent(request, auth.actor, execute))
          : await execute();
      for (const [name, value] of Object.entries(API_BASE_HEADERS)) {
        response.headers.set(name, value);
      }
      return { response };
    } catch (error) {
      if (error instanceof ApiError) {
        return { response: errorResponse(error.init) };
      }
      // Only name and code: messages of driver errors may echo connection details.
      return {
        response: errorResponse(errors.internal().init),
        fault: errorFields(error),
      };
    }
  };
  const route = async (
    request: Request,
    context?: { params: Promise<RawParams> },
  ) => {
    const startedAt = performance.now();
    const { response, fault } = await answer(request, context);
    // Judged by the answer, so that stored refusals repeated by their key count as well.
    if (response.status >= 400) {
      const body = await response
        .clone()
        .json()
        .catch(() => null);
      logApiError({
        method: request.method,
        route: routePattern(),
        status: response.status,
        code: body?.error?.code ?? "unknown",
        startedAt,
        fault,
      });
    }
    return response;
  };
  return Object.assign(route, { inner: { options, begin } });
}
