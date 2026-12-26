import { beforeEach, expect, it, vi } from "vitest";
import {
  changeOwnEntry,
  exchangeFormToken,
  issueFormChallenge,
  listPublicFormChoices,
  readOwnEntry,
  sendPublicForm,
} from "@/lib/apps";
import { PUBLIC_FORM_MAX_BYTES } from "@/lib/apps/public-limits";
import { publicAppDataPath } from "@/lib/auth/routes";
import { log } from "@/lib/log";
import { GET, POST } from "./[appId]/[...teile]/route";

vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
vi.mock("@/lib/apps", () => ({
  WITHOUT_ACCOUNT: Symbol("without an account"),
  changeOwnEntry: vi.fn(),
  exchangeFormToken: vi.fn(),
  issueFormChallenge: vi.fn(),
  listPublicFormChoices: vi.fn(),
  readOwnEntry: vi.fn(),
  sendPublicForm: vi.fn(),
}));
vi.mock("@/lib/log", async (original) => ({
  ...(await original<object>()),
  log: vi.fn(),
}));

const APP = "0197a000-0000-7000-8000-000000000001";
const FIELD = "0197a000-0000-7000-8000-000000000002";
const place = { appId: APP, pageId: "p", blockId: "b" };
const url = (path: string) =>
  new URL(
    `${publicAppDataPath(APP)}/pages/p/blocks/b/${path}`,
    "http://a.test",
  );
const at = ({ pathname }: URL) => ({
  params: Promise.resolve({
    appId: APP,
    teile: pathname.split("/").slice(3),
  }),
});
const ask = (path: string) => GET(new Request(url(path)), at(url(path)));
const input = { values: { [FIELD]: "geheim" }, proof: "p", trap: "" };
const send = (
  body: unknown = input,
  headers: Record<string, string> = { "Idempotency-Key": "k" },
  path = "submissions",
) =>
  POST(
    new Request(url(path), {
      ...{ method: "POST", headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    at(url(path)),
  );

beforeEach(() => {
  vi.resetAllMocks();
});

it("gives a challenge, or says that nothing is taken", async () => {
  const challenge = { kind: "altcha", waitMs: 3 } as never;
  vi.mocked(issueFormChallenge).mockResolvedValue({ status: "ok", challenge });
  expect(await (await ask("challenge")).json()).toEqual(challenge);
  const asked = (kind: string, withoutTurnstile: boolean) =>
    expect(issueFormChallenge).toHaveBeenLastCalledWith(
      ...[place, kind, { withoutTurnstile }],
    );
  asked("app-form", false);
  await ask("challenge?protection=altcha");
  asked("app-form", true);
  await ask("own-entry/challenge?protection=other");
  asked("app-own-entry", false);
  for (const status of ["closed", "full"] as const) {
    vi.mocked(issueFormChallenge).mockResolvedValue({ status });
    const answer = await ask("challenge");
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: status });
  }
  vi.mocked(issueFormChallenge).mockResolvedValue({ status: "not_found" });
  expect((await ask("challenge")).status).toBe(404);
});

it("takes the token of a challenge without a word about the form", async () => {
  const exchange = vi.mocked(exchangeFormToken);
  exchange.mockResolvedValue({ status: "ok", proof: "p" });
  for (const [path, kind] of [
    ["challenge", "app-form"],
    ["own-entry/challenge", "app-own-entry"],
  ] as const) {
    const answer = await send({ token: "t" }, {}, path);
    expect([answer.status, await answer.json()]).toEqual([200, { proof: "p" }]);
    expect(exchange).toHaveBeenLastCalledWith(
      ...[place, kind, "t", expect.any(Headers)],
    );
  }
  for (const [result, status, said] of [
    [{ status: "refused" }, 409, { error: "refused" }],
    [{ status: "unavailable" }, 503, { error: "unavailable" }],
    [{ status: "closed" }, 409, { error: "closed" }],
    [
      { status: "wait", seconds: 7 },
      ...([429, { error: "rate_limited", retryAfter: 7 }] as const),
    ],
  ] as const) {
    exchange.mockResolvedValue(result);
    const answer = await send({ token: "t" }, {}, "challenge");
    expect([answer.status, await answer.json()]).toEqual([status, said]);
  }
  exchange.mockResolvedValue({ status: "not_found" });
  expect((await send({ token: "t" }, {}, "challenge")).status).toBe(404);
  exchange.mockClear();
  for (const [body, status] of [
    ...([
      [{}, 400],
      [{ token: "" }, 400],
      [input, 400],
    ] as const),
    ...([[{ token: "x".repeat(2_049) }, 400]] as const),
    ...([[{ token: "x".repeat(5_000) }, 413]] as const),
  ]) {
    expect((await send(body, {}, "challenge")).status).toBe(status);
  }
  expect(exchange).not.toHaveBeenCalled();
});

it("lists what a link can be set to", async () => {
  const choices = [{ id: FIELD, name: "Hotel" }];
  vi.mocked(listPublicFormChoices).mockResolvedValue({ choices, more: false });
  const answer = await ask(`fields/${FIELD}/choices?q=ho`);
  expect(await answer.json()).toEqual({ data: choices, more: false });
  expect(listPublicFormChoices).toHaveBeenCalledWith(
    ...[place, FIELD, expect.objectContaining({ q: "ho" })],
  );
  vi.mocked(listPublicFormChoices).mockResolvedValue(null);
  for (const path of [
    `fields/${FIELD}/choices`,
    `fields/${FIELD}/choices?limit=0`,
  ]) {
    expect((await ask(path)).status, path).toBe(404);
  }
});

it("sends a form with the request that it came in", async () => {
  vi.mocked(sendPublicForm).mockResolvedValue({ status: "sent" });
  const answer = await send();
  expect(answer.status).toBe(204);
  expect(await answer.text()).toBe("");
  expect(sendPublicForm).toHaveBeenCalledWith(place, input, {
    headers: expect.any(Headers),
    ...{ key: "k", body: JSON.stringify(input) },
  });
});

it("tells the link to change that again, once", async () => {
  const editLink = { secret: "s", until: "2026-05-15T10:00:00.000Z" };
  vi.mocked(sendPublicForm).mockResolvedValue({ status: "sent", editLink });
  const answer = await send();
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ editLink });
});

it("opens and changes what was sent before", async () => {
  const entry = { values: { [FIELD]: "a" }, state: "s", until: "u" };
  const told = { ...entry, closed: false };
  vi.mocked(readOwnEntry).mockResolvedValue({ status: "ok", entry: told });
  const secret = "geheim";
  const read = await send({ secret }, {}, "own-entry");
  expect([read.status, await read.json()]).toEqual([200, told]);
  expect(readOwnEntry).toHaveBeenCalledWith(
    ...[place, secret, expect.any(Headers)],
  );
  vi.mocked(readOwnEntry).mockResolvedValue({ status: "not_found" });
  expect((await send({ secret }, {}, "own-entry")).status).toBe(404);

  const change = { ...input, secret, state: "s" };
  const headers = { "Idempotency-Key": "k" };
  const changes = (body: object, with_ = headers as object) =>
    send(body, with_ as Record<string, string>, "own-entry/changes");
  vi.mocked(changeOwnEntry).mockResolvedValue({ status: "sent" });
  expect((await changes(change)).status).toBe(204);
  expect(changeOwnEntry).toHaveBeenCalledExactlyOnceWith(place, change, {
    headers: expect.any(Headers),
    ...{ key: "k", body: JSON.stringify(change) },
  });
  vi.mocked(changeOwnEntry).mockResolvedValue({
    ...{ status: "conflict", entry: told },
  });
  const conflict = await changes(change);
  expect([conflict.status, await conflict.json()]).toEqual([
    ...[409, { error: "conflict", entry: told }],
  ]);
  for (const answer of [
    await changes(change, {}),
    await changes(input),
    await send({ secret, more: 1 }, {}, "own-entry"),
    await send({ secret: "x".repeat(101) }, {}, "own-entry"),
  ]) {
    expect(answer.status).toBe(400);
  }
  vi.mocked(changeOwnEntry).mockRejectedValue(new Error(secret));
  vi.mocked(readOwnEntry).mockRejectedValue(new Error(secret));
  for (const answer of [
    await changes(change),
    await send({ secret }, {}, "own-entry"),
  ]) {
    expect(answer.status).toBe(503);
    expect(await answer.text()).not.toContain(secret);
  }
  expect(JSON.stringify(vi.mocked(log).mock.calls)).not.toContain(secret);
});

it("says what whoever fills it in can do", async () => {
  for (const [result, status, said] of [
    [{ status: "closed" }, 409, { error: "closed" }],
    [{ status: "full" }, 409, { error: "full" }],
    [{ status: "expired" }, 409, { error: "expired" }],
    [
      { status: "invalid_value", fieldId: FIELD },
      ...([400, { error: "invalid_value", fieldId: FIELD }] as const),
    ],
    [
      { status: "wait", seconds: 7 },
      ...([429, { error: "rate_limited", retryAfter: 7 }] as const),
    ],
  ] as const) {
    vi.mocked(sendPublicForm).mockResolvedValue(result);
    const answer = await send();
    expect(answer.status).toBe(status);
    expect(await answer.json()).toEqual(said);
    expect(answer.headers.get("retry-after")).toBe(
      result.status === "wait" ? "7" : null,
    );
  }
  vi.mocked(sendPublicForm).mockResolvedValue({ status: "not_found" });
  expect((await send()).status).toBe(404);
});

it("does not look at what is no form", async () => {
  for (const [body, headers] of [
    [input, {}],
    [input, { "Idempotency-Key": "ä".repeat(3) }],
    ["{", undefined],
    [{ ...input, more: 1 }, undefined],
    [{ values: {} }, undefined],
    [{ ...input, values: [] }, undefined],
  ] as [unknown, Record<string, string>?][]) {
    const answer = await send(body, headers);
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "invalid_request" });
  }
  expect((await send("x".repeat(PUBLIC_FORM_MAX_BYTES + 1))).status).toBe(413);
  expect((await send(input, undefined, "challenge/x")).status).toBe(404);
  expect(sendPublicForm).not.toHaveBeenCalled();
});

it("keeps what was filled in out of the log when something fails", async () => {
  vi.mocked(sendPublicForm).mockRejectedValue(
    Object.assign(new Error("invalid input: geheim"), { code: "22P02" }),
  );
  const answer = await send();
  expect(answer.status).toBe(503);
  expect(await answer.json()).toEqual({ error: "later" });
  expect(log).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(vi.mocked(log).mock.calls)).not.toContain("geheim");
});
