import { readAuthEnv } from "@/lib/auth/config";
import { errorFields, log, type LogFields } from "@/lib/log";
import { withApiPool } from "@/lib/db";
import { isHtmlPreviewHost } from "@/lib/files/html-preview-url";
import { countAddress } from "@/lib/rate-limit/clients";
import { readBody } from "@/lib/request-body";
import { readRequestDomain } from "@/lib/shares/domain-request";
import { hasBearerCredential } from "@/lib/tokens";
import { authenticateRequest, authenticationError, type ApiAuth } from "./auth";
import type { Endpoint } from "./contract";
import { endpoints } from "./endpoints";
import { logApiError, routePattern } from "./error-log";
import { runPrepared } from "./idempotency";
import {
  API_BASE_HEADERS,
  ApiError,
  errorResponse,
  errors,
  namedRefusal,
} from "./errors";
import { callLimits, type CallLimits, type Charge } from "./limits";
import { requireTokenRight } from "./token-rights";
import { withRequestedOperation } from "./operation-key";
import { findEndpoint } from "./registry";
import { withTaskIds } from "./resolve-task-ids";

/**
 * The only way to write a handler under /api/v1. The proxy lets these paths through without a
 * session so that Bearer tokens can arrive, which makes this wrapper the access check: it
 * authenticates before the handler runs, answers 401 in the error format instead of redirecting,
 * counts it against the limits and tells them in every response, refuses writes with a read-only
 * token and calls that need a right the token lacks, checks the Origin of cookie writes, runs a
 * write once per Idempotency-Key, puts Cache-Control: no-store on every response and logs every
 * error answer.
 * route.test.ts fails for a route file under /api/v1 that does not use it.
 */

export type ApiContext = {
  request: Request;
  auth: ApiAuth;
  /** Raw path parameters, to be validated with the params schema of the endpoint. */
  params: RawParams;
  /**
   * Takes the changes of a write out of their limit. Only for a handler that runs its writes itself,
   * see idempotent. For all others this has happened already.
   */
  charge: Charge;
  /**
   * For a call that has nothing to do but wait: others of the token may run meanwhile. Call it with no transaction open.
   */
  rest: () => Promise<void>;
};

type RawParams = Record<string, string | string[] | undefined>;

export type ApiRouteOptions<Prepared = undefined> = {
  /**
   * "any": token or session. "session": account management, which a token may never do; a request
   * with a Bearer header is refused with 403 even if it also carries a valid session cookie.
   * "chat": as any, but what a token may do is up to its level in the chat alone. A write must change nothing else.
   */
  access: "any" | "session" | "chat";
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
  /**
   * Takes back what prepare left outside the database, however the write has ended, and also when
   * the answer of another request with the same key was taken. It must do nothing for what the write
   * uses, and must not throw. Not for a route that a batch may name.
   */
  discard?: (context: ApiContext, prepared: Prepared) => Promise<void>;
  /** For a route with largeBody, whose body nothing else limits. Beyond it the answer is 413. */
  maxBytes?: number;
  /** How many objects the write is about to change, 1 without it. It must leave the body unread. */
  changes?: (context: ApiContext) => Promise<number>;
};

/** The request with its body read. */
async function readWithin(request: Request, maxBytes: number) {
  const body = await readBody(request, maxBytes);
  if (!body) {
    throw errors.tooLarge(
      `The body is larger than ${maxBytes} bytes.`,
      "body",
      "Send less at once.",
    );
  }
  const { url, method, headers } = request;
  return new Request(url, { method, headers, body });
}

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
    options: Pick<ApiRouteOptions, "access" | "idempotent" | "changes">;
    /** Does the long work, if any, and returns the write itself. */
    begin: (
      context: ApiContext,
      endpoint: Endpoint | undefined,
    ) => Promise<() => Promise<Response> | Response>;
  };
};

export function apiRoute<Prepared = undefined>(
  { prepare, discard, ...options }: ApiRouteOptions<Prepared>,
  handler: ApiHandler<Prepared>,
): ApiRoute {
  const begin = async (
    called: ApiContext,
    endpoint: Endpoint | undefined,
    onPrepared?: (prepared: Prepared) => void,
  ) => {
    // Once per Idempotency-Key, whose request is the one that was sent.
    const context = endpoint ? await withTaskIds(called, endpoint) : called;
    const prepared = (await prepare?.(context)) as Prepared;
    onPrepared?.(prepared);
    return () => handler(context, prepared);
  };
  const execute = async (
    request: Request,
    auth: ApiAuth,
    { charge, rest }: CallLimits,
    endpoint: Endpoint | undefined,
    context?: { params: Promise<RawParams> },
  ): Promise<Response> => {
    const writes = WRITE_METHODS.has(request.method.toUpperCase());
    if (auth.via === "token") {
      const chat = options.access === "chat" ? auth.chat : "none";
      if (writes && auth.readOnly && chat === "none") {
        throw errors.tokenReadOnly();
      }
      if (options.access === "chat") {
        if (chat === "none") throw errors.tokenWithoutChat();
        if (writes) {
          if (chat !== "write") throw errors.tokenReadsChat();
          auth = { ...auth, actor: { ...auth.actor, writesChat: true } };
        }
      }
    }
    if (options.access === "session" && auth.via !== "session") {
      throw errors.tokenNotAllowed();
    }
    // Before anything is looked up. By the running route too, in case it is not what the path reads like.
    requireTokenRight(
      auth,
      endpoint,
      findEndpoint(
        endpoints,
        request.method === "HEAD" ? "GET" : request.method,
        routePattern(),
      )?.endpoint,
    );
    if (
      auth.via === "session" &&
      writes &&
      request.headers.get("origin") !== readAuthEnv().publicUrl.origin
    ) {
      throw errors.originMismatch();
    }
    if (endpoint?.operationKey) auth = withRequestedOperation(request, auth);
    const params = (await context?.params) ?? {};
    if (options.maxBytes !== undefined) {
      request = await readWithin(request, options.maxBytes);
    }
    const called = { request, auth, params, charge, rest };
    let undo: (() => Promise<void>) | undefined;
    const open = () =>
      begin(called, endpoint, (prepared) => {
        if (discard) undo = () => discard(called, prepared);
      });
    if (!writes || options.idempotent !== undefined) return (await open())();
    try {
      return await runPrepared(request, auth.actor, open, async () =>
        charge(options.changes ? await options.changes(called) : 1),
      );
    } finally {
      await undo?.();
    }
  };
  const answer = async (
    request: Request,
    context?: { params: Promise<RawParams> },
  ): Promise<{ response: Response; fault?: LogFields }> => {
    let limits: CallLimits | undefined;
    let response: Response;
    let fault: LogFields | undefined;
    try {
      const auth = await authenticateRequest(request.headers);
      if (!auth) {
        const refusal = await countAddress(request.headers);
        throw refusal
          ? errors.rateLimited(
              refusal.seconds,
              { name: "requests", value: refusal.capacity },
              "Too many requests without a valid token or session.",
            )
          : await authenticationError(request.headers);
      }
      const method = request.method.toUpperCase();
      const endpoint = findEndpoint(
        endpoints,
        // The framework answers HEAD with the handler of GET.
        method === "HEAD" ? "GET" : method,
        new URL(request.url).pathname,
      )?.endpoint;
      limits = callLimits(auth, endpoint, WRITE_METHODS.has(method));
      await limits.begin(request.signal);
      response = await execute(request, auth, limits, endpoint, context);
    } catch (thrown) {
      const error = namedRefusal(thrown);
      if (error instanceof ApiError) {
        response = errorResponse(error.init);
      } else {
        // Only name and code: messages of driver errors may echo connection details.
        response = errorResponse(errors.internal().init);
        fault = errorFields(error);
      }
    }
    for (const [name, value] of Object.entries({
      ...API_BASE_HEADERS,
      ...limits?.headers(),
    })) {
      response.headers.set(name, value);
    }
    if (limits) response = await limits.end(response, request.signal);
    return { response, fault };
  };
  const route = async (
    request: Request,
    context?: { params: Promise<RawParams> },
  ) => {
    // As in src/proxy.ts, which uploads go past.
    if (isHtmlPreviewHost(request.headers)) {
      return new Response(null, { status: 404, headers: API_BASE_HEADERS });
    }
    const refused = await readRequestDomain(request.headers).then(
      (domain) => domain !== null && 404,
      (error: unknown) => {
        log("error", "domain not checked", errorFields(error));
        return 503;
      },
    );
    if (refused) {
      return new Response(null, { status: refused, headers: API_BASE_HEADERS });
    }
    const startedAt = performance.now();
    const run = () => answer(request, context);
    const { response, fault } = await (hasBearerCredential(request.headers)
      ? withApiPool(run)
      : run());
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
