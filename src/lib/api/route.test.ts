import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ACCOUNT = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const authenticateRequest = vi.fn();
vi.mock("./auth", () => ({ authenticateRequest }));
vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
const consumeRateLimit = vi.fn();
vi.mock("@/lib/rate-limit", () => ({ consumeRateLimit }));
const log = vi.fn();
vi.mock("@/lib/log", () => ({
  log,
  errorFields: () => ({ error: "Error", code: "08006" }),
}));

const runIdempotent = vi.fn(
  (_request: Request, _actor: object, execute: () => Promise<Response>) =>
    execute(),
);
const runPrepared = vi.fn(
  async (
    _request: Request,
    _actor: object,
    begin: () => Promise<() => Promise<Response>>,
  ) => (await begin())(),
);
vi.mock("./idempotency", () => ({ runIdempotent, runPrepared }));

const { apiRoute } = await import("./route");
const { ApiError, errors, errorResponse } = await import("./errors");

const ok = () => Response.json({ ok: true });
const session = { via: "session", actor: { accountId: ACCOUNT } };
const token = {
  via: "token",
  actor: { accountId: ACCOUNT, tokenId: "t" },
  readOnly: false,
};
const readOnlyToken = { ...token, readOnly: true };
const call = (handler: ReturnType<typeof apiRoute>, init: RequestInit = {}) =>
  handler(new Request("http://app.test/api/v1/x", init));

beforeEach(() => {
  authenticateRequest.mockReset();
  consumeRateLimit.mockReset();
  consumeRateLimit.mockResolvedValue({ allowed: true, retryAfter: 1 });
});

describe("apiRoute", () => {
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
    runIdempotent.mockClear();
    await call(apiRoute({ access: "any" }, ok), { method: "GET" });
    await call(apiRoute({ access: "any", idempotent: false }, ok), {
      method: "POST",
    });
    expect(runIdempotent).not.toHaveBeenCalled();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      await call(apiRoute({ access: "any" }, ok), { method });
    }
    expect(runIdempotent).toHaveBeenCalledTimes(4);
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

  it("limits per token, per account for cookie calls, with Retry-After", async () => {
    const route = apiRoute({ access: "any" }, ok);
    authenticateRequest.mockResolvedValue(token);
    await call(route);
    authenticateRequest.mockResolvedValue(session);
    await call(route);
    expect(consumeRateLimit.mock.calls.map(([key]) => key)).toEqual([
      "t|/api/v1",
      `${ACCOUNT}|/api/v1`,
    ]);
    expect(consumeRateLimit.mock.calls[0]![1].window).toBeLessThanOrEqual(900);

    consumeRateLimit.mockResolvedValue({ allowed: false, retryAfter: 17 });
    const handler = vi.fn(ok);
    const response = await call(apiRoute({ access: "any" }, handler));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("17");
    expect((await response.json()).error.code).toBe("rate_limited");
    expect(handler).not.toHaveBeenCalled();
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
      errors.forbidden(),
      errors.notFound(),
      errors.conflict("m"),
      errors.versionConflict(2),
      errors.idempotencyKeyReused(),
      errors.rateLimited(7.2),
    ];
    expect(all.map((e) => e.init.status)).toEqual([
      400, 401, 403, 404, 409, 409, 422, 429,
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
