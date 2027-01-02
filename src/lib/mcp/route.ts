import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  authenticateRequest,
  authenticationError,
  type ApiAuth,
} from "@/lib/api/auth";
import { logApiError, routePattern } from "@/lib/api/error-log";
import {
  API_BASE_HEADERS,
  ApiError,
  errorResponse,
  errors,
  type ApiErrorInit,
} from "@/lib/api/errors";
import { countRequests } from "@/lib/api/limits";
import { authenticateAssistant } from "@/lib/assistants/access";
import { challenge } from "@/lib/assistants/metadata";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { withApiPool } from "@/lib/db";
import { errorFields, type LogFields } from "@/lib/log";
import { countAddress } from "@/lib/rate-limit/clients";
import { readBody } from "@/lib/request-body";
import {
  bearerCredential,
  getActingToken,
  hasBearerCredential,
} from "@/lib/tokens";
import type { TokenLevels } from "@/lib/tokens/levels";
import { mcpServerFor } from "./server";

/**
 * The MCP endpoint: Streamable HTTP without sessions, for the current protocol version and older ones. It lets in
 * whoever has an API token or is a connected assistant and leaves everything else to the API that its tools call.
 * Whatever calls no API counts here, so that no request goes without a limit and none counts twice.
 */

/** Room for the longest page as JSON, where every character may be escaped. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** In the form of the protocol, for what is refused before a message is read. */
function refuse(init: ApiErrorInit): Response {
  const { status, headers } = errorResponse(init);
  return Response.json(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32_000,
        message: `${init.message} ${init.next}`,
        data: { code: init.code },
      },
    },
    { status, headers },
  );
}

const hostName = (host: string) =>
  URL.canParse(`http://${host}`)
    ? new URL(`http://${host}`).hostname.replace(/\.$/, "")
    : null;

/**
 * Against pages of others that lead their own name to this server. A reverse proxy that calls the app by another name
 * tells the one that was asked for in X-Forwarded-Host.
 */
function isForeign(headers: Headers): boolean {
  const { publicUrl } = readAuthEnv();
  const origin = headers.get("origin");
  if (origin !== null && origin !== publicUrl.origin) return true;
  const hosts = headers.get("x-forwarded-host") ?? headers.get("host") ?? "";
  const own = hostName(publicUrl.host);
  return hosts.split(",").some((host) => hostName(host.trim()) !== own);
}

const NO_LEVELS: TokenLevels = {
  projects: "none",
  knowledge: "none",
  bases: "none",
};

/**
 * How many messages a body holds, how many of them call a tool and which ones. One that cannot be read counts as well.
 * No names beside a tools/list, which would show a tool that only stands there to be refused.
 */
function messagesIn(body: Buffer) {
  let sent: unknown;
  try {
    sent = JSON.parse(body.toString());
  } catch {
    // The library answers it.
  }
  const messages: unknown[] = Array.isArray(sent) ? sent : [sent];
  const sentAs = messages as ({
    method?: unknown;
    params?: { name?: unknown };
  } | null)[];
  const calls = sentAs.filter((message) => message?.method === "tools/call");
  const isListed = sentAs.some((message) => message?.method === "tools/list");
  return {
    count: Math.max(1, messages.length),
    toolCalls: calls.length,
    called: new Set(
      isListed ? [] : calls.map((message) => String(message!.params?.name)),
    ),
  };
}

/** Null without a valid Bearer credential. A session is no way in, not even beside one. */
async function authenticate(headers: Headers): Promise<{
  auth: Extract<ApiAuth, { via: "token" }>;
  assistant?: Actor;
} | null> {
  if (!hasBearerCredential(headers)) return null;
  const token = await authenticateRequest(headers);
  if (token?.via === "token") return { auth: token };
  const found = await authenticateAssistant(bearerCredential(headers));
  return found && { auth: { via: "token", ...found }, assistant: found.actor };
}

async function serve(request: Request): Promise<Response> {
  const caller = await authenticate(request.headers);
  if (!caller) {
    const refusal = await countAddress(request.headers);
    throw refusal
      ? errors.rateLimited(
          refusal.seconds,
          { name: "requests", value: refusal.capacity },
          "Too many requests without a valid token.",
        )
      : await authenticationError(request.headers);
  }
  const { auth, assistant } = caller;
  const body = await readBody(request, MAX_BODY_BYTES);
  if (!body) {
    await countRequests(auth, 1);
    throw errors.tooLarge(
      `The body is larger than ${MAX_BODY_BYTES} bytes.`,
      "body",
      "Send less at once.",
    );
  }
  const { count, toolCalls, called } = messagesIn(body);
  await countRequests(auth, count - toolCalls);
  // Asked for each request, so that a change in the app counts from the next one on.
  const token = await getActingToken(auth.actor);
  const access = {
    levels: token?.levels ?? NO_LEVELS,
    chat: auth.chat,
    rights: auth.rights,
    readOnly: auth.readOnly,
  };
  let apiCalls = 0;
  const { url, method, headers, signal } = request;
  const hasBody = method !== "GET" && method !== "HEAD";
  const response = await createMcpHandler(
    () => mcpServerFor(request, () => apiCalls++, access, called, assistant),
    // No list_changed: it would take a stream per assistant held open and word of every change of a token to
    // every process of the app. The list is filtered on each request instead.
    { maxSubscriptions: 0 },
  ).fetch(
    new Request(url, {
      method,
      headers,
      signal,
      body: hasBody ? body : undefined,
    }),
  );
  // Read to its end, because older versions get it as a stream while the tools still run.
  const answer = await response.text();
  // An unknown tool or wrong arguments.
  await countRequests(auth, toolCalls - apiCalls);
  const sent = new Headers(response.headers);
  sent.delete("connection");
  return new Response(answer === "" ? null : answer, {
    status: response.status,
    headers: sent,
  });
}

export async function answerMcp(request: Request): Promise<Response> {
  const startedAt = performance.now();
  let response: Response;
  let code = "protocol_error";
  let fault: LogFields | undefined;
  if (isForeign(request.headers)) {
    code = "foreign_origin";
    response = refuse({
      status: 403,
      code,
      message: "This origin or host is not the one of the instance.",
      next: "Call the endpoint under the address of the instance, and from a page only from there.",
    });
  } else {
    try {
      response = await withApiPool(() => serve(request));
    } catch (error) {
      const { init } = error instanceof ApiError ? error : errors.internal();
      if (!(error instanceof ApiError)) fault = errorFields(error);
      code = init.code;
      response = refuse(init);
    }
  }
  // Where an assistant starts to sign in.
  if (response.status === 401) {
    response.headers.set(
      "WWW-Authenticate",
      challenge(hasBearerCredential(request.headers)),
    );
  }
  for (const [name, value] of Object.entries(API_BASE_HEADERS)) {
    response.headers.set(name, value);
  }
  if (response.status >= 400) {
    logApiError({
      ...{ method: request.method, route: routePattern(), code, startedAt },
      ...{ status: response.status, fault },
    });
  }
  return response;
}
