import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  proveBotChallenge,
  proveWithoutTurnstile,
} from "@/lib/bot-protection/prove";
import type * as Prove from "@/lib/bot-protection/prove";
import { publicForm } from "./public-form";

vi.mock("@/lib/bot-protection/prove", async (original) => ({
  ...(await original<typeof Prove>()),
  proveBotChallenge: vi.fn(),
  proveWithoutTurnstile: vi.fn(),
}));

const fetched = vi.fn<typeof fetch>();
const PATH = "/app-daten/a/pages/p/blocks/b";
const answered = (status: number, body: object, after?: number) =>
  Response.json(body, {
    status,
    headers: after === undefined ? {} : { "Retry-After": String(after) },
  });
const sent = () => new Response(null, { status: 204 });
const proof = { proof: "p", trap: "" };
const send = () => publicForm(PATH).send({ n: "B-1" }, "k", proof);

beforeEach(() => vi.stubGlobal("fetch", fetched));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("sending the form of a public app", () => {
  it.each([
    [
      400,
      { error: "invalid_value", fieldId: "n" },
      { status: "invalid", fieldId: "n" },
    ],
    [400, { error: "invalid_request" }, { status: "refused" }],
    [403, {}, { status: "refused" }],
    [404, {}, { status: "gone" }],
    [409, { error: "closed" }, { status: "closed" }],
    [409, { error: "full" }, { status: "full" }],
    [409, { error: "expired" }, { status: "expired" }],
    [413, { error: "too_large" }, { status: "too_large" }],
  ])("reads the answer %i %o", async (status, body, answer) => {
    fetched.mockResolvedValueOnce(answered(status, body));
    await expect(send()).resolves.toEqual(answer);
    const [path, init] = fetched.mock.calls[0]!;
    expect(path).toBe(`${PATH}/submissions`);
    expect(new Headers(init!.headers).get("Idempotency-Key")).toBe("k");
    expect(JSON.parse(init!.body as string)).toEqual({
      ...{ values: { n: "B-1" }, ...proof },
    });
  });

  it("brings the link to change that again", async () => {
    const editLink = { secret: "s", until: "2026-05-15T10:00:00.000Z" };
    fetched.mockResolvedValueOnce(answered(200, { editLink }));
    await expect(send()).resolves.toEqual({ status: "sent", editLink });
  });

  it("tells how long to wait, but waits for a moment itself", async () => {
    fetched.mockResolvedValueOnce(answered(429, {}, 400));
    await expect(send()).resolves.toEqual({ status: "later", seconds: 400 });
    vi.useFakeTimers();
    for (const status of [429, 503]) {
      fetched.mockClear();
      fetched
        .mockResolvedValueOnce(answered(status, {}, 2))
        .mockResolvedValueOnce(sent());
      const answer = send();
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(answer).resolves.toEqual({ status: "sent" });
      expect(fetched.mock.calls[1]).toEqual(fetched.mock.calls[0]);
    }
  });

  it("does not know what became of it after an error", async () => {
    vi.useFakeTimers();
    fetched.mockImplementation(async () => answered(503, {}, 1));
    const answer = expect(send()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1_000);
    await answer;
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});

describe("what was sent before", () => {
  const { own } = publicForm(PATH);
  const entry = {
    ...{ values: { n: "B-1" }, state: "s", closed: false },
    until: "2026-05-15T10:00:00.000Z",
  };

  it("is read and changed with the secret in the body alone", async () => {
    fetched.mockResolvedValueOnce(answered(200, entry));
    await expect(own.read("geheim")).resolves.toEqual({ status: "ok", entry });
    fetched.mockResolvedValueOnce(sent());
    const change = { state: "s", values: { n: "B-2" } };
    await expect(own.change("geheim", change, "k", proof)).resolves.toEqual({
      status: "sent",
    });
    const [read, changed] = fetched.mock.calls;
    expect([read![0], changed![0]]).toEqual([
      ...[`${PATH}/own-entry`, `${PATH}/own-entry/changes`],
    ]);
    expect(JSON.parse(read![1]!.body as string)).toEqual({ secret: "geheim" });
    expect(JSON.parse(changed![1]!.body as string)).toEqual({
      ...{ secret: "geheim", ...change, ...proof },
    });
    fetched.mockResolvedValueOnce(answered(409, { error: "conflict", entry }));
    await expect(own.change("geheim", change, "k", proof)).resolves.toEqual({
      ...{ status: "conflict", entry },
    });
  });

  it.each([
    [404, { status: "gone" }],
    [400, { status: "gone" }],
    [429, { status: "later", seconds: 60 }],
  ])("reads the answer %i", async (status, answer) => {
    fetched.mockResolvedValueOnce(answered(status, {}));
    await expect(own.read("x")).resolves.toEqual(answer);
  });

  it("does not know after an error whether it is there", async () => {
    fetched.mockResolvedValueOnce(answered(503, {}));
    await expect(own.read("x")).rejects.toThrow("503");
  });
});

describe("the proof that it is no bot", () => {
  it("is the same one until it is dropped", async () => {
    fetched.mockImplementation(async () => answered(200, { kind: "altcha" }));
    vi.mocked(proveBotChallenge)
      .mockResolvedValueOnce("p1")
      .mockResolvedValueOnce("p2");
    const { guard } = publicForm(PATH);
    const first = { status: "ready", proof: "p1" };
    await expect(Promise.all([guard.get(), guard.get()])).resolves.toEqual([
      first,
      first,
    ]);
    await expect(guard.get()).resolves.toEqual(first);
    expect(fetched).toHaveBeenCalledExactlyOnceWith(`${PATH}/challenge`);
    guard.drop();
    await expect(guard.get()).resolves.toEqual({
      status: "ready",
      proof: "p2",
    });
  });

  it("comes without Cloudflare where its widget has no place", async () => {
    fetched.mockResolvedValue(answered(200, { kind: "turnstile" }));
    vi.mocked(proveWithoutTurnstile).mockResolvedValue("p");
    await expect(publicForm(PATH).guard.get()).resolves.toEqual({
      ...{ status: "ready", proof: "p" },
    });
    expect(proveWithoutTurnstile).toHaveBeenCalledWith(`${PATH}/challenge`);
  });

  it("asks again after a refusal and after no answer", async () => {
    fetched
      .mockResolvedValueOnce(answered(409, { error: "full" }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(answered(200, {}));
    vi.mocked(proveBotChallenge).mockResolvedValue("p");
    const { guard } = publicForm(PATH);
    await expect(Promise.all([guard.get(), guard.get()])).resolves.toEqual([
      ...[{ status: "full" }, { status: "full" }],
    ]);
    await expect(guard.get()).rejects.toThrow();
    await expect(guard.get()).resolves.toEqual({ status: "ready", proof: "p" });
  });
});
