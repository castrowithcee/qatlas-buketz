import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proveBotChallenge } from "@/lib/bot-protection/prove";
import { publicForm } from "./public-form";

vi.mock("@/lib/bot-protection/prove", () => ({ proveBotChallenge: vi.fn() }));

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

  it("asks again after a refusal and after no answer", async () => {
    fetched
      .mockResolvedValueOnce(answered(409, { error: "full" }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(answered(200, {}));
    vi.mocked(proveBotChallenge).mockResolvedValue("p");
    const { guard } = publicForm(PATH);
    await expect(guard.get()).resolves.toEqual({ status: "full" });
    await expect(guard.get()).rejects.toThrow();
    await expect(guard.get()).resolves.toEqual({ status: "ready", proof: "p" });
  });
});
