import { beforeEach, expect, it, vi } from "vitest";
import {
  issueFormChallenge,
  listPublicFormChoices,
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
  issueFormChallenge: vi.fn(),
  listPublicFormChoices: vi.fn(),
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
  expect(issueFormChallenge).toHaveBeenCalledWith(place);
  for (const status of ["closed", "full"] as const) {
    vi.mocked(issueFormChallenge).mockResolvedValue({ status });
    const answer = await ask("challenge");
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: status });
  }
  vi.mocked(issueFormChallenge).mockResolvedValue({ status: "not_found" });
  expect((await ask("challenge")).status).toBe(404);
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
  expect((await send(input, undefined, "challenge")).status).toBe(404);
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
