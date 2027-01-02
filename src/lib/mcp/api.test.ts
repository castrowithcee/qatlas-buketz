import { beforeEach, expect, it, vi } from "vitest";
import { createApi } from "./api";
import type { OperationName } from "./operations";

vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
const route =
  vi.fn<
    (
      request: Request,
      context: { params: Promise<object> },
    ) => Promise<Response>
  >();
vi.mock("./operations", () => ({
  OPERATIONS: {
    get: { method: "GET", path: "/api/v1/things/{thingId}", load: () => route },
    post: { method: "POST", path: "/api/v1/things", load: () => route },
  },
}));
const get = "get" as OperationName;
const post = "post" as OperationName;

const liveConnection = vi.fn();
vi.mock("@/lib/assistants/live", () => ({ liveConnection }));
const { authenticateRequest } = await import("@/lib/api/auth");

const onCall = vi.fn();
const incoming = new Request("http://app.test/mcp", {
  method: "POST",
  headers: {
    Authorization: "Bearer t",
    Cookie: "session=1",
    Origin: "http://app.test",
  },
});
const sent = () => route.mock.lastCall![0];

beforeEach(() => {
  onCall.mockClear();
  route.mockReset().mockImplementation(async () => Response.json({ a: 1 }));
});

it("goes through the route with the token of the call and nothing else of it", async () => {
  const api = createApi(incoming, { onCall });
  const params = { thingId: "../me?x=1" };
  const query = {
    fields: ["a", "b"],
    q: "x&y",
    archived: false,
    no: undefined,
  };
  expect(await api.read(get, { params, query })).toEqual({ a: 1 });
  expect(sent().url).toBe(
    "http://app.test/api/v1/things/..%2Fme%3Fx%3D1?fields=a%2Cb&q=x%26y&archived=false",
  );
  expect(Object.fromEntries(sent().headers)).toEqual({
    authorization: "Bearer t",
  });
  expect(await route.mock.lastCall![1].params).toEqual(params);
  expect(onCall).toHaveBeenCalledTimes(1);
});

it("changes something only with a key, which goes along", async () => {
  const reading = createApi(incoming, { onCall });
  await expect(reading.read(post, { body: { a: 1 } })).rejects.toThrow("key");
  expect(route).not.toHaveBeenCalled();
  expect(onCall).not.toHaveBeenCalled();

  const writing = createApi(incoming, { onCall, idempotencyKey: "key-1" });
  await writing.read(post, { body: { a: 1 } });
  expect(sent().method).toBe("POST");
  expect(sent().headers.get("idempotency-key")).toBe("key-1");
  expect(await sent().json()).toEqual({ a: 1 });
  await writing.read(get, { params: { thingId: "1" } });
  expect(sent().headers.has("idempotency-key")).toBe(false);
});

it("gives a change in front its own key, the same with every repetition", async () => {
  const keyOf = async (idempotencyKey: string, step?: string) => {
    const api = createApi(incoming, { onCall, idempotencyKey });
    await api.read(post, { step });
    return sent().headers.get("idempotency-key");
  };
  const first = await keyOf("k".repeat(200), "open");
  expect(first).toMatch(/^[0-9a-f]{64}$/);
  expect(await keyOf("k".repeat(200), "open")).toBe(first);
  expect(await keyOf("k".repeat(200), "other")).not.toBe(first);
  expect(await keyOf("other-key", "open")).not.toBe(first);
  expect(await keyOf("other-key")).toBe("other-key");
});

it("throws what the API refuses", async () => {
  const error = { code: "not_found", message: "Nothing.", next: "Look." };
  route.mockResolvedValue(Response.json({ error }, { status: 404 }));
  const api = createApi(incoming, { onCall });
  await expect(
    api.readText(get, { params: { thingId: "1" } }),
  ).rejects.toMatchObject({ status: 404, error });
  expect(onCall).toHaveBeenCalledTimes(1);
});

it("reads a list to its end, and says so when that is too far", async () => {
  route.mockImplementation(async ({ url }) => {
    const page = Number(new URL(url).searchParams.get("cursor") ?? 0);
    return Response.json({
      data: [page],
      nextCursor: page < 2 ? String(page + 1) : null,
    });
  });
  const api = createApi(incoming, { onCall });
  const params = { thingId: "1" };
  expect(await api.readAll(get, { params })).toEqual({
    ...{ data: [0, 1, 2], more: false },
  });
  route.mockImplementation(async () =>
    Response.json({ data: [0], nextCursor: "on" }),
  );
  expect((await api.readAll(get, { params })).more).toBe(true);
});

it("hands the actor of an assistant on inside the process, never its access", async () => {
  const actor = { accountId: "a", tokenId: "c" };
  await createApi(incoming, { onCall, assistant: actor }).read(get, {
    params: { thingId: "1" },
  });
  expect(sent().headers.get("authorization")).toBe("Bearer");

  const connection = { readOnly: true, chat: "none", rights: {}, limits: {} };
  liveConnection.mockResolvedValue(connection);
  expect(await authenticateRequest(sent().headers)).toEqual({
    ...{ via: "token", actor, ...connection },
  });
  expect(liveConnection).toHaveBeenLastCalledWith("c", "a");
  // Ended between two calls of one tool.
  liveConnection.mockResolvedValue(null);
  expect(await authenticateRequest(sent().headers)).toBeNull();

  // The same headers on a request from outside say nothing.
  liveConnection.mockClear().mockResolvedValue(connection);
  expect(await authenticateRequest(new Headers(sent().headers))).toBeNull();
  expect(liveConnection).not.toHaveBeenCalled();
});
