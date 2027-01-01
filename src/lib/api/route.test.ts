import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Consumption, Counter, Place } from "@/lib/rate-limit/counting";
import { DEFAULT_LIMIT_VALUES, NO_TOKEN_LIMITS } from "@/lib/rate-limit/values";

const ACCOUNT = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const authenticateRequest = vi.fn();
const authenticationError = vi.fn(async () =>
  (await import("./errors")).errors.unauthenticated(),
);
vi.mock("./auth", () => ({ authenticateRequest, authenticationError }));
const listDomainNames = vi.fn(async () => new Set(["docs.kunde.test"]));
vi.mock("@/lib/shares/domain-serving", () => ({ listDomainNames }));
vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
// Everything fits and nothing is used up unless a test says so.
const release = vi.fn(async () => {});
const everything = (counters: Counter[], places: Place[] = []) => ({
  allowed: true,
  available: counters.map(({ capacity, cost }) => capacity - cost),
  free: places.map(({ capacity }) => capacity - 1),
  release,
});
const consumeLimits =
  vi.fn<(counters: Counter[], places?: Place[]) => Promise<Consumption>>();
vi.mock("@/lib/rate-limit/counting", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit/counting")>()),
  consumeLimits,
  limitValues: async () => DEFAULT_LIMIT_VALUES,
}));
const inApiPool = vi.fn((run: () => unknown) => run());
vi.mock("@/lib/db", () => ({ withApiPool: inApiPool }));
vi.mock("@/lib/tokens", () => ({
  hasBearerCredential: (headers: Headers) => headers.has("authorization"),
}));
const log = vi.fn();
vi.mock("@/lib/log", () => ({
  log,
  errorFields: () => ({ error: "Error", code: "08006" }),
}));

const runPrepared = vi.fn(
  async (
    _request: Request,
    _actor: object,
    begin: () => Promise<() => Promise<Response>>,
    charge: () => Promise<void>,
  ) => {
    await charge();
    return (await begin())();
  },
);
vi.mock("./idempotency", () => ({ runPrepared }));

const { apiRoute } = await import("./route");
const { ApiError, errors, errorResponse } = await import("./errors");
const { StorageLimitError } = await import("@/lib/db/storage-limit");

const ok = () => Response.json({ ok: true });
const session = { via: "session", actor: { accountId: ACCOUNT } };
const token = {
  via: "token",
  actor: { accountId: ACCOUNT, tokenId: "t" },
  readOnly: false,
  chat: "none",
  rights: { delete: true, export: true, import: true, automate: true },
  limits: NO_TOKEN_LIMITS,
};
const readOnlyToken = { ...token, readOnly: true };
const call = (handler: ReturnType<typeof apiRoute>, init: RequestInit = {}) =>
  handler(new Request("http://app.test/api/v1/x", init));

beforeEach(() => {
  authenticateRequest.mockReset();
  consumeLimits.mockReset();
  consumeLimits.mockImplementation(async (counters, places) =>
    everything(counters, places),
  );
  release.mockClear();
  runPrepared.mockClear();
});

describe("apiRoute", () => {
  it("answers nothing on the second domain, which uploads reach past the proxy", async () => {
    vi.stubEnv("HTML_PREVIEW_URL", "https://html.example");
    const handler = vi.fn(ok);
    const response = await call(apiRoute({ access: "any" }, handler), {
      headers: { host: "html.example" },
    });
    vi.stubEnv("HTML_PREVIEW_URL", "");
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(authenticateRequest).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers 401 in the error format, without redirect, when nobody is authenticated", async () => {
    authenticateRequest.mockResolvedValue(null);
    const handler = vi.fn(ok);
    const response = await call(apiRoute({ access: "any" }, handler));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(response.headers.get("location")).toBeNull();
    const { error } = await response.json();
    expect(error).toEqual({
      code: "unauthenticated",
      message: expect.any(String),
      next: expect.any(String),
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("tells of an expired token instead", async () => {
    authenticateRequest.mockResolvedValue(null);
    authenticationError.mockResolvedValueOnce(errors.tokenExpired());
    const response = await call(apiRoute({ access: "any" }, ok));
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("token_expired");
  });

  it("limits callers it does not know by address, and only those", async () => {
    const headers = { "x-forwarded-for": "203.0.113.9" };
    const handler = vi.fn(ok);
    const route = apiRoute({ access: "any" }, handler);
    authenticateRequest.mockResolvedValue(null);
    consumeLimits.mockResolvedValue({
      ...everything([]),
      allowed: false,
      available: [0],
    });
    const refused = await call(route, { headers });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("6");
    expect((await refused.json()).error).toMatchObject({
      code: "rate_limited",
      limit: { name: "requests", value: 600, retryAfter: 6 },
    });
    expect(consumeLimits.mock.calls[0]![0]).toEqual([
      expect.objectContaining({ key: "address:203.0.113.9:requests" }),
    ]);
    expect(handler).not.toHaveBeenCalled();

    consumeLimits.mockImplementation(async (counters, places) =>
      everything(counters, places),
    );
    for (const auth of [token, session]) {
      authenticateRequest.mockResolvedValue(auth);
      expect((await call(route, { headers })).status).toBe(200);
      expect(
        consumeLimits.mock.lastCall![0].some(({ key }) =>
          key.startsWith("address:"),
        ),
      ).toBe(false);
    }
  });

  it("runs the handler for token and session and sets no-store", async () => {
    for (const auth of [token, session]) {
      authenticateRequest.mockResolvedValue(auth);
      const response = await call(apiRoute({ access: "any" }, ok));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("refuses a token on session-only routes", async () => {
    authenticateRequest.mockResolvedValue(token);
    const handler = vi.fn(ok);
    const response = await call(apiRoute({ access: "session" }, handler));
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("token_not_allowed");
    expect(handler).not.toHaveBeenCalled();
    authenticateRequest.mockResolvedValue(session);
    expect((await call(apiRoute({ access: "session" }, ok))).status).toBe(200);
  });

  it("lets a token into the chat by its level there alone", async () => {
    const code = async (
      auth: object,
      method: string,
      access: "any" | "session" | "chat" = "chat",
    ) => {
      authenticateRequest.mockResolvedValue(auth);
      const response = await call(apiRoute({ access }, ok), { method });
      return response.status === 200
        ? "ok"
        : (await response.json()).error.code;
    };
    for (const [auth, read, write] of [
      [token, "token_not_allowed", "token_not_allowed"],
      [readOnlyToken, "token_not_allowed", "token_read_only"],
      [{ ...token, chat: "read" }, "ok", "token_read_only"],
      [{ ...readOnlyToken, chat: "read" }, "ok", "token_read_only"],
      [{ ...token, chat: "write" }, "ok", "ok"],
      [{ ...readOnlyToken, chat: "write" }, "ok", "ok"],
    ] as const) {
      expect(await code(auth, "GET")).toBe(read);
      expect(await code(auth, "PUT")).toBe(write);
    }
    // It opens nothing else, and only a write in the chat goes past the read-only transaction.
    const writer = { ...readOnlyToken, chat: "write" };
    expect(await code(writer, "POST", "any")).toBe("token_read_only");
    expect(await code(writer, "POST", "session")).toBe("token_read_only");
    expect(await code(writer, "GET", "session")).toBe("token_not_allowed");
    runPrepared.mockClear();
    await code(writer, "POST");
    expect(runPrepared.mock.lastCall![1]).toEqual({
      ...{ ...writer.actor, writesChat: true },
    });
    await code({ ...token, chat: "write" }, "POST", "any");
    expect(runPrepared.mock.lastCall![1]).toEqual(token.actor);
  });

  it("checks the Origin of cookie writes only", async () => {
    const route = apiRoute({ access: "any" }, ok);
    authenticateRequest.mockResolvedValue(session);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const bad = await call(route, { method });
      expect(bad.status, method).toBe(403);
      expect((await bad.json()).error.code).toBe("origin_mismatch");
      const wrong = await call(route, {
        method,
        headers: { origin: "http://evil.test" },
      });
      expect(wrong.status, method).toBe(403);
      const good = await call(route, {
        method,
        headers: { origin: "http://app.test" },
      });
      expect(good.status, method).toBe(200);
    }
    expect((await call(route, { method: "GET" })).status).toBe(200);
    authenticateRequest.mockResolvedValue(token);
    expect((await call(route, { method: "POST" })).status).toBe(200);
  });

  it("runs every write once per key unless the handler changes nothing", async () => {
    authenticateRequest.mockResolvedValue(token);
    await call(apiRoute({ access: "any" }, ok), { method: "GET" });
    await call(apiRoute({ access: "any", idempotent: false }, ok), {
      method: "POST",
    });
    expect(runPrepared).not.toHaveBeenCalled();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      await call(apiRoute({ access: "any" }, ok), { method });
    }
    expect(runPrepared).toHaveBeenCalledTimes(4);
  });

  it("takes back what was prepared, however the write ends", async () => {
    authenticateRequest.mockResolvedValue(token);
    const discard = vi.fn(async () => {});
    const write = (handler: () => Response, prepare = async () => "contents") =>
      call(apiRoute({ access: "any", prepare, discard }, handler), {
        method: "PUT",
      });
    expect((await write(ok)).status).toBe(200);
    const refusing = () => {
      throw errors.notFound();
    };
    expect((await write(refusing)).status).toBe(404);
    // The answer of another request with the same key.
    runPrepared.mockImplementationOnce(async (_request, _actor, begin) => {
      await begin();
      return ok();
    });
    expect((await write(refusing)).status).toBe(200);
    expect(discard.mock.calls).toEqual(
      Array(3).fill([expect.objectContaining({ auth: token }), "contents"]),
    );
    // Nothing was prepared.
    await write(ok, refusing as unknown as () => Promise<string>);
    expect(discard).toHaveBeenCalledTimes(3);
  });

  it("hands what was prepared to the handler", async () => {
    authenticateRequest.mockResolvedValue(token);
    const route = apiRoute(
      { access: "any", prepare: async ({ request }) => request.text() },
      (_context, text) => Response.json({ text }),
    );
    const response = await call(route, { method: "PUT", body: "long" });
    expect(await response.json()).toEqual({ text: "long" });
    expect(runPrepared).toHaveBeenCalledOnce();
    expect(route.inner.options).toEqual({ access: "any" });
  });

  it("refuses a body beyond the limit of the route", async () => {
    authenticateRequest.mockResolvedValue(token);
    const route = apiRoute(
      {
        access: "any",
        maxBytes: 5,
        prepare: async ({ request }) => request.text(),
      },
      (_context, text) => Response.json({ text }),
    );
    const put = (body: string) => call(route, { method: "PUT", body });
    expect(await (await put("ä 12")).json()).toEqual({ text: "ä 12" });
    const refused = await put("ä 123");
    expect(refused.status).toBe(413);
    expect((await refused.json()).error.code).toBe("too_large");
  });

  it("hands the path parameters to the handler", async () => {
    authenticateRequest.mockResolvedValue(token);
    const route = apiRoute({ access: "any" }, ({ params }) =>
      Response.json(params),
    );
    const response = await route(new Request("http://app.test/api/v1/x/7"), {
      params: Promise.resolve({ id: "7" }),
    });
    expect(await response.json()).toEqual({ id: "7" });
  });

  it("refuses every write with a read-only token, whatever the route allows", async () => {
    authenticateRequest.mockResolvedValue(readOnlyToken);
    const handler = vi.fn(ok);
    for (const access of ["any", "session"] as const) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const response = await call(apiRoute({ access }, handler), { method });
        expect(response.status, method).toBe(403);
        expect((await response.json()).error.code).toBe("token_read_only");
      }
    }
    expect(handler).not.toHaveBeenCalled();
    const read = await call(apiRoute({ access: "any" }, handler));
    expect(read.status).toBe(200);
  });

  it("answers 507 when the workspace takes no more contents, without a number", async () => {
    authenticateRequest.mockResolvedValue(token);
    log.mockClear();
    const response = await call(
      apiRoute({ access: "any" }, () => {
        throw new StorageLimitError();
      }),
      { method: "POST" },
    );
    expect(response.status).toBe(507);
    const { error } = await response.json();
    expect(error).toEqual({
      code: "storage_limit_reached",
      message: expect.any(String),
      next: expect.stringContaining("instance admin"),
    });
    expect(JSON.stringify(error)).not.toMatch(/\d|personal/i);
    // Nobody has to look after it.
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "info",
      "api error response",
      expect.objectContaining({ code: "storage_limit_reached" }),
    );
  });

  it("turns an ApiError into its status and hides other faults", async () => {
    authenticateRequest.mockResolvedValue(session);
    const response = await call(
      apiRoute({ access: "any" }, () => {
        throw errors.invalidRequest("bad", "fields");
      }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({
      code: "invalid_request",
      field: "fields",
    });
    const fault = await call(
      apiRoute({ access: "any" }, () => {
        throw new Error("secret connection detail");
      }),
    );
    expect(fault.status).toBe(500);
    expect(JSON.stringify(await fault.json())).not.toContain("secret");
  });
});

describe("limits", () => {
  const costs = () =>
    consumeLimits.mock.calls.map(([counters, places = []]) => [
      ...counters.map(({ key, capacity, cost }) => [key, capacity, cost]),
      ...places.map(({ key, capacity }) => [key, capacity]),
    ]);
  const at = (path: string, init?: RequestInit) =>
    new Request(`http://app.test${path}`, init);
  const refuse = (available: (key: string, capacity: number) => number) =>
    consumeLimits.mockImplementationOnce(async (counters, places = []) => ({
      allowed: false,
      available: counters.map((c) => available(c.key, c.capacity)),
      free: places.map(({ key, capacity }) => available(key, capacity)),
      release,
    }));

  it("count a token together with its account, and a session on its own", async () => {
    const route = apiRoute({ access: "any" }, ok);
    authenticateRequest.mockResolvedValue(token);
    await call(route);
    authenticateRequest.mockResolvedValue(session);
    await call(route);
    expect(costs()).toEqual([
      [
        ["token:t:requests", 600, 1],
        [`account:${ACCOUNT}:requests`, 1800, 1],
        ["token:t:concurrent", 50],
        [`account:${ACCOUNT}:concurrent`, 150],
      ],
      [[`app:${ACCOUNT}:requests`, 1200, 1]],
    ]);
  });

  it("are tighter for a token that has its own, but never wider", async () => {
    authenticateRequest.mockResolvedValue({
      ...token,
      limits: { requests: 5, changes: 9999, concurrent: 2 },
    });
    await call(apiRoute({ access: "any" }, ok), { method: "POST" });
    expect(costs()).toEqual([
      [
        ["token:t:requests", 5, 1],
        [`account:${ACCOUNT}:requests`, 1800, 1],
        ["token:t:changes", 6000, 0],
        [`account:${ACCOUNT}:changes`, 18_000, 0],
        ["token:t:concurrent", 2],
        [`account:${ACCOUNT}:concurrent`, 150],
      ],
      [
        ["token:t:changes", 6000, 1],
        [`account:${ACCOUNT}:changes`, 18_000, 1],
      ],
    ]);
  });

  it("take the class of the endpoint from its description", async () => {
    authenticateRequest.mockResolvedValue(session);
    const route = apiRoute({ access: "any" }, ok);
    await route(at("/api/v1/search?q=a"));
    await route(at(`/api/v1/pages/${ACCOUNT}/export`, { method: "HEAD" }));
    expect(costs().map((entries) => entries.map(([key]) => key))).toEqual([
      [`app:${ACCOUNT}:requests`, `app:${ACCOUNT}:search`],
      [`app:${ACCOUNT}:requests`, `app:${ACCOUNT}:exports`],
    ]);
  });

  it("count what the route says it changes", async () => {
    authenticateRequest.mockResolvedValue(session);
    const init = { method: "POST", headers: { origin: "http://app.test" } };
    await call(apiRoute({ access: "any", changes: async () => 7 }, ok), init);
    expect(costs()[1]).toEqual([[`app:${ACCOUNT}:changes`, 6000, 7]]);
    // Changes nothing or counts itself.
    consumeLimits.mockClear();
    const own = apiRoute(
      { access: "any", idempotent: "operations" },
      async ({ charge }) => {
        await charge(3);
        return ok();
      },
    );
    await call(own, init);
    await call(apiRoute({ access: "any", idempotent: false }, ok), init);
    expect(costs().map((entries) => entries.at(-1)![2])).toEqual([0, 3, 0]);
  });

  it("are told in every answer, the tighter one of token and account", async () => {
    authenticateRequest.mockResolvedValue(token);
    consumeLimits.mockImplementationOnce(async (_counters, places = []) => ({
      allowed: true,
      available: [599, 90.4],
      free: places.map(() => 8),
      release,
    }));
    const { headers } = await call(
      apiRoute({ access: "any" }, () => {
        throw errors.notFound();
      }),
    );
    expect(headers.get("ratelimit-policy")).toBe(
      '"requests";q=1800;w=60, "concurrent";q=50;qu="concurrent-requests"',
    );
    expect(headers.get("ratelimit")).toBe(
      '"requests";r=90;t=57, "concurrent";r=8',
    );
  });

  it("refuse with the limit, how long to wait and the batch as a way out", async () => {
    authenticateRequest.mockResolvedValue(token);
    const handler = vi.fn(ok);
    const route = apiRoute({ access: "any" }, handler);
    const refused = async (path: string, method: string) => {
      const response = await route(at(path, { method }));
      expect(response.status).toBe(429);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("ratelimit")).toContain("r=0");
      const { error } = await response.json();
      expect(error.code).toBe("rate_limited");
      expect(response.headers.get("retry-after")).toBe(
        String(error.limit.retryAfter),
      );
      return error;
    };
    const noRequests = (key: string, capacity: number) =>
      key.endsWith(":requests") ? 0 : capacity;
    refuse(noRequests);
    const patch = await refused(`/api/v1/tasks/${ACCOUNT}`, "PATCH");
    expect(patch.limit).toEqual({
      name: "requests",
      value: 600,
      retryAfter: 1,
    });
    expect(patch.next).toContain("POST /api/v1/batch");
    refuse(noRequests);
    const get = await refused(`/api/v1/tasks/${ACCOUNT}`, "GET");
    expect(get.next).not.toContain("batch");
    expect(handler).not.toHaveBeenCalled();
  });

  /** Every attempt finds the places of the token taken, and what else is said about the counters. */
  const taken = async (counters: Counter[], places: Place[] = []) => ({
    allowed: false,
    available: counters.map(({ capacity }) => capacity),
    free: places.map(({ key, capacity }) =>
      key === "token:t:concurrent" ? 0 : capacity,
    ),
    release,
  });

  it("let a call wait for a place, once counted, and refuse it after ten seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    authenticateRequest.mockResolvedValue(token);
    const handler = vi.fn(ok);
    const route = apiRoute({ access: "any" }, handler);

    consumeLimits
      .mockImplementationOnce(taken)
      .mockImplementationOnce(taken)
      .mockImplementationOnce(taken);
    const waiting = call(route);
    await vi.advanceTimersByTimeAsync(500);
    expect((await waiting).status).toBe(200);
    expect(consumeLimits).toHaveBeenCalledTimes(4);
    expect(release).toHaveBeenCalledOnce();

    consumeLimits.mockImplementation(taken);
    let response: Response | undefined;
    const refused = call(route).then((answer) => (response = answer));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(response).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    await refused;
    expect(response!.status).toBe(429);
    expect(response!.headers.get("retry-after")).toBe("1");
    expect((await response!.json()).error.limit).toEqual({
      name: "concurrent",
      value: 50,
      retryAfter: 1,
    });
    expect(handler).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("stop waiting when the caller goes", async () => {
    authenticateRequest.mockResolvedValue(token);
    consumeLimits.mockImplementation(taken);
    const handler = vi.fn(ok);
    const gone = new AbortController();
    const waiting = call(apiRoute({ access: "any" }, handler), {
      signal: gone.signal,
    });
    setTimeout(() => gone.abort(), 20);
    expect((await waiting).status).toBe(429);
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuse at once when another limit is used up as well, also while waiting", async () => {
    // One request a minute, which takes longer than a place.
    authenticateRequest.mockResolvedValue({
      ...token,
      limits: { ...NO_TOKEN_LIMITS, requests: 1 },
    });
    const spent = async (counters: Counter[], places: Place[] = []) => ({
      ...(await taken(counters, places)),
      available: counters.map(() => 0),
    });
    const route = apiRoute({ access: "any" }, ok);
    const limit = async () =>
      (await (await call(route)).json()).error.limit.name;
    consumeLimits.mockImplementation(spent);
    expect(await limit()).toBe("requests");
    expect(consumeLimits).toHaveBeenCalledOnce();
    consumeLimits.mockImplementationOnce(taken);
    expect(await limit()).toBe("requests");
    expect(consumeLimits).toHaveBeenCalledTimes(3);
  });

  it("give the place back at the end, whatever happened", async () => {
    authenticateRequest.mockResolvedValue(token);
    for (const handler of [
      ok,
      () => {
        throw errors.notFound();
      },
      () => {
        throw new Error("boom");
      },
    ]) {
      release.mockClear();
      await call(apiRoute({ access: "any" }, handler));
      expect(release).toHaveBeenCalledOnce();
    }
  });

  it.each([
    `/api/v1/projects/${ACCOUNT}/export/tasks`,
    `/api/v1/workspaces/${ACCOUNT}/export`,
    `/api/v1/workspaces/${ACCOUNT}/export/archive`,
  ])("keep the place of %s until its body is sent or dropped", async (path) => {
    authenticateRequest.mockResolvedValue(token);
    const parts = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("a"));
            controller.enqueue(new TextEncoder().encode("b"));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/csv" } },
      );
    const route = apiRoute({ access: "any" }, parts);
    const read = await route(at(path));
    expect(release).not.toHaveBeenCalled();
    expect(read.headers.get("content-type")).toBe("text/csv");
    expect(await read.text()).toBe("ab");
    expect(release).toHaveBeenCalled();

    release.mockClear();
    await (await route(at(path))).body!.cancel();
    expect(release).toHaveBeenCalled();

    release.mockClear();
    const left = new AbortController();
    await route(at(path, { signal: left.signal }));
    expect(release).not.toHaveBeenCalled();
    left.abort();
    expect(release).toHaveBeenCalled();
  });

  it("leave the app its connections: a token has others", async () => {
    inApiPool.mockClear();
    authenticateRequest.mockResolvedValue(session);
    await call(apiRoute({ access: "any" }, ok));
    expect(inApiPool).not.toHaveBeenCalled();
    authenticateRequest.mockResolvedValue(token);
    await call(apiRoute({ access: "any" }, ok), {
      headers: { authorization: "Bearer x" },
    });
    expect(inApiPool).toHaveBeenCalledOnce();
  });
});

describe("error log", () => {
  it("writes one line per error answer, without anything from the request", async () => {
    authenticateRequest.mockResolvedValue(token);
    log.mockClear();
    await call(apiRoute({ access: "any" }, ok));
    expect(log).not.toHaveBeenCalled();
    const init = {
      method: "POST",
      headers: { authorization: "Bearer tok-marker" },
      body: "body-marker",
    };
    await apiRoute({ access: "any" }, () => {
      throw errors.notFound();
    })(new Request("http://app.test/api/v1/x/path-marker?q=query", init));
    await call(
      apiRoute({ access: "any" }, () => {
        throw new Error("message-marker");
      }),
    );
    expect(log.mock.calls).toEqual([
      [
        "info",
        "api error response",
        {
          method: "POST",
          route: "unknown",
          status: 404,
          code: "not_found",
          durationMs: expect.any(Number),
        },
      ],
      [
        "error",
        "api error response",
        {
          method: "GET",
          route: "unknown",
          status: 500,
          code: "internal",
          durationMs: expect.any(Number),
          fault: { error: "Error", code: "08006" },
        },
      ],
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("marker");
  });
});

describe("error format", () => {
  it("covers 400, 401, 403, 404, 409, 422 and 429 with code, message and next step", async () => {
    const all = [
      errors.invalidRequest("m", "f"),
      errors.unauthenticated(),
      errors.tokenExpired(),
      errors.forbidden(),
      errors.notFound(),
      errors.conflict("m"),
      errors.versionConflict(2),
      errors.idempotencyKeyReused(),
      errors.rateLimited(7.2),
    ];
    expect(all.map((e) => e.init.status)).toEqual([
      400, 401, 401, 403, 404, 409, 409, 422, 429,
    ]);
    for (const e of all) {
      const response = errorResponse(e.init);
      expect(response.status).toBe(e.init.status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const { error } = await response.json();
      expect(error.code).toMatch(/^[a-z_]+$/);
      expect(error.message).toBeTruthy();
      expect(error.next).toBeTruthy();
    }
    expect(
      errorResponse(errors.rateLimited(7.2).init).headers.get("retry-after"),
    ).toBe("8");
    expect(new ApiError(errors.notFound().init)).toBeInstanceOf(Error);
  });
});

describe("routes under /api/v1", () => {
  function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return routeFiles(path);
      return /^(route|page)\.[jt]sx?$/.test(entry) ? [path] : [];
    });
  }

  it("authenticate through apiRoute only, with no handler of their own", () => {
    const files = routeFiles(join(process.cwd(), "src/app/api/v1"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file, "only route handlers belong here").toMatch(/route\.ts$/);
      const source = readFileSync(file, "utf8");
      const exports = [
        ...source.matchAll(
          /^export\s+(?:async\s+)?(?:const|function)\s+(\w+)(.*)$/gm,
        ),
      ];
      const methods = exports.filter(([, name]) => /^[A-Z]+$/.test(name!));
      expect(methods.length, file).toBeGreaterThan(0);
      for (const [line, name] of methods) {
        expect(line, `${file} ${name}`).toMatch(/=\s*(apiRoute\(|\w+;?$)/);
        expect(line, `${file} ${name}`).not.toMatch(/function/);
      }
      expect(source, file).toContain("apiRoute");
      expect(source, file).not.toMatch(/export\s+\{/);
    }
  });
});

it("answers nobody on the domain of a teamspace, whatever they show", async () => {
  authenticateRequest.mockResolvedValue(session);
  const handler = vi.fn(ok);
  const route = apiRoute({ access: "any" }, handler);
  listDomainNames.mockRejectedValueOnce(new Error("away"));
  const unclear = await call(route, { headers: { host: "other.test" } });
  expect(unclear.status).toBe(503);
  expect(await unclear.text()).toBe("");
  for (const headers of [
    { host: "docs.kunde.test" },
    { host: "app.test", "x-forwarded-host": "docs.kunde.test" },
  ] as Record<string, string>[]) {
    const response = await call(route, { headers });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  expect(authenticateRequest).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
  for (const host of ["app.test", "app:3000", "127.0.0.1", "other.test"]) {
    expect((await call(route, { headers: { host } })).status).toBe(200);
  }
});
