import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { log } from "@/lib/log";
import { takeAttempt } from "@/lib/rate-limit/attempts";
import {
  checkBotProof,
  checkTurnstileKeys,
  exchangeTurnstileToken,
  issueBotChallenge,
  readTurnstileKeys,
  // No hook of React.
  useBotChallenge as spendBotChallenge,
  wasTakenBefore,
} from ".";
import { MAX_BOT_PROOF } from "./challenge";

vi.stubEnv("PUBLIC_URL", "https://qatlas-one.test:8443");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
vi.mock("@/lib/log", async (original) => ({
  ...(await original<object>()),
  log: vi.fn(),
}));
vi.mock("@/lib/rate-limit/attempts", async (original) => ({
  ...(await original<object>()),
  takeAttempt: vi.fn(),
}));

const FORM = "app-form a b c";
const keys = { siteKey: "site-1", secret: "geheim-1" };
const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
const START = new Date("2026-05-01T12:00:00Z");
const fetched = vi.fn<typeof fetch>();
let action: string;

/** Answers as Cloudflare documents them. Those to its keys for tests are as it gave them. */
const good = (more: object = {}) => ({
  ...{ success: true, "error-codes": [], hostname: "qatlas-one.test", action },
  ...{ challenge_ts: "2026-05-01T11:59:00.000Z", cdata: "", metadata: {} },
  ...more,
});
const bad = (code: string, more: object = {}) => ({
  ...{ success: false, "error-codes": [code], messages: [], ...more },
});
const TEST_KEY = { metadata: { result_with_testing_key: true } };
const goodTest = () => ({
  ...{ success: true, "error-codes": [], hostname: "example.com" },
  ...TEST_KEY,
});
const answers = (body: unknown, status = 200) =>
  fetched.mockImplementation(async () =>
    typeof body === "string"
      ? new Response(body, { status })
      : Response.json(body, { status }),
  );
const exchange = (token = "token-1", purpose = FORM, with_ = keys) =>
  exchangeTurnstileToken(purpose, with_, token, headers);
async function proofOf(token?: string): Promise<string> {
  const result = await exchange(token);
  if (result.status !== "ok") throw new Error(result.status);
  return result.proof;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  vi.stubGlobal("fetch", fetched);
  vi.mocked(takeAttempt).mockResolvedValue({
    refusedFor: 0,
    giveBack: async () => {},
  });
  const challenge = await issueBotChallenge(FORM, { turnstile: keys });
  action = challenge.kind === "turnstile" ? challenge.action : "";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fetched.mockReset();
});

it("exchanges a token for a proof that counts for its purpose alone, and not for long", async () => {
  answers(good());
  const proof = await proofOf();
  expect(proof.length).toBeLessThan(MAX_BOT_PROOF);
  const expiresAt = new Date(START.getTime() + 900_000);
  expect(await checkBotProof(FORM, proof)).toEqual({
    ...{ status: "solved", id: expect.stringMatching(/^[0-9a-f]{64}$/) },
    expiresAt,
  });
  expect(await checkBotProof("app-form a b d", proof)).toEqual({
    status: "unsolved",
  });
  for (const [from, to] of [
    [/"id":"./, '"id":"g'],
    [/"id":"[0-9a-f]{4}/, '"id":"0000'],
    [/"expiresAt":\d/, '"expiresAt":9'],
    [/"signature":"[0-9a-f]{4}/, '"signature":"0000'],
  ] as const) {
    expect(
      await checkBotProof(FORM, proof.replace(from, to)),
      String(from),
    ).toEqual({ status: "unsolved" });
  }
  vi.setSystemTime(expiresAt);
  expect(await checkBotProof(FORM, proof)).toEqual({ status: "expired" });
});

it("asks Cloudflare with the secret and the token, and tells it nothing else", async () => {
  answers(good());
  await exchange();
  const [address, init] = fetched.mock.calls[0]!;
  expect(address).toBe(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
  );
  expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({
    ...{ secret: "geheim-1", response: "token-1" },
  });
  expect(init!.headers).toBeUndefined();
  expect(init!.signal).toBeInstanceOf(AbortSignal);
});

it("is one entry for one token, and good again as long as nothing was taken with it", async () => {
  answers(good());
  const used = new Map<string, string>();
  const client = {
    query: vi.fn(async (text: string, [id, mark]: string[]) => {
      if (text.startsWith("INSERT")) {
        if (used.has(id!)) return { rowCount: 0, rows: [] };
        used.set(id!, mark!);
        return { rowCount: 1, rows: [] };
      }
      const isSame = used.get(id!) === mark;
      return { rowCount: isSame ? 1 : 0, rows: [{ isSame }] };
    }),
  } as unknown as Parameters<typeof spendBotChallenge>[0];
  const use = async (proof: string, mark: string) => {
    const checked = await checkBotProof(FORM, proof);
    if (checked.status !== "solved") throw new Error(checked.status);
    return spendBotChallenge(client, checked, mark);
  };
  const proof = await proofOf();
  expect(await wasTakenBefore(client, proof, "a")).toBe(false);
  expect(await use(proof, "a")).toBe("first");
  expect(await use(proof, "a")).toBe("again");
  expect(await wasTakenBefore(client, proof, "a")).toBe(true);
  // Even if Cloudflare took the same token twice.
  expect(await use(await proofOf(), "b")).toBe("used");
  expect(await use(await proofOf("token-2"), "b")).toBe("first");

  // The widget gives the same token again and again with a key for tests.
  answers(goodTest());
  expect(await use(await proofOf("dummy"), "c")).toBe("first");
  expect(await use(await proofOf("dummy"), "d")).toBe("first");
});

it("refuses a token that is over, or of another place or purpose", async () => {
  for (const body of [
    bad("timeout-or-duplicate"),
    bad("invalid-input-response"),
    good({ hostname: "evil.test" }),
    good({ hostname: undefined }),
    good({ hostname: "example.com" }),
    good({ action: "other" }),
    good({ action: "" }),
    good({ ...TEST_KEY, success: false }),
    good({ metadata: { result_with_testing_key: false }, action: undefined }),
  ]) {
    answers(body);
    expect(await exchange(), JSON.stringify(body)).toEqual({
      status: "refused",
    });
  }
  answers(good());
  expect(await exchange("token-1", "app-form a b d")).toEqual({
    status: "refused",
  });
  // Only an answer to a key for tests names neither.
  answers(goodTest());
  expect(await exchange()).toMatchObject({ status: "ok" });
});

it("says that there is no answer, whatever is wrong", async () => {
  const unavailable = { status: "unavailable" };
  for (const [body, status] of [
    [good(), 503],
    ["<html>", 200],
    ["", 200],
    [[], 200],
    [{ ok: true }, 200],
    ["Too many requests", 429],
    [bad("internal-error"), 200],
    [bad("invalid-input-secret"), 400],
    [bad("missing-input-secret"), 400],
  ] as const) {
    answers(body, status);
    expect(await exchange(), JSON.stringify(body)).toEqual(unavailable);
  }
  fetched.mockRejectedValue(new DOMException("late", "TimeoutError"));
  expect(await exchange()).toEqual(unavailable);
  fetched.mockClear();
  expect(await exchangeTurnstileToken(FORM, null, "t", headers)).toEqual(
    unavailable,
  );
  expect(fetched).not.toHaveBeenCalled();
});

it("asks no more often for one address", async () => {
  vi.mocked(takeAttempt).mockResolvedValue({
    refusedFor: 9,
    giveBack: async () => {},
  });
  expect(await exchange()).toEqual({ status: "wait", seconds: 9 });
  expect(fetched).not.toHaveBeenCalled();
  expect(takeAttempt).toHaveBeenCalledWith([
    expect.objectContaining({ kind: "turnstile-exchange", who: "203.0.113.7" }),
  ]);
});

it("keeps keys only when they are of one widget for this address, with the secret encrypted", async () => {
  const purpose = "turnstile-keys w";
  const challenge = await issueBotChallenge(purpose, { turnstile: keys });
  const own = challenge.kind === "turnstile" ? challenge.action : "";
  const check = (more: object = {}) =>
    checkTurnstileKeys(purpose, { ...keys, token: "t", ...more });

  answers(good({ action: own }));
  const checked = await check({ secret: " geheim-1 " });
  if (checked.status !== "ok") throw new Error(checked.status);
  expect(checked.keys).toMatchObject({ siteKey: "site-1", isTest: false });
  expect(JSON.stringify(checked)).not.toContain("geheim-1");
  expect(await readTurnstileKeys(checked.keys)).toEqual(keys);
  answers(goodTest());
  expect(await check()).toMatchObject({ keys: { isTest: true } });

  for (const [body, status] of [
    [bad("invalid-input-secret"), "wrong_secret"],
    [bad("invalid-input-response"), "mismatch"],
    [good({ action: own, hostname: "other.test" }), "mismatch"],
    [good(), "mismatch"],
    [bad("timeout-or-duplicate"), "expired_token"],
    ["", "unavailable"],
  ] as const) {
    answers(body);
    expect(await check(), status).toEqual({ status });
  }
  fetched.mockClear();
  for (const more of [
    ...[{ siteKey: "" }, { siteKey: "a b" }, { secret: "" }, { token: "" }],
    ...[{ secret: "ü" }, { token: "x".repeat(2_049) }, { secret: 1 }],
  ]) {
    expect(await check(more)).toEqual({ status: "invalid" });
  }
  expect(fetched).not.toHaveBeenCalled();
});

it("has no keys that this instance cannot read", async () => {
  expect(await readTurnstileKeys(null)).toBeNull();
  const stored = { siteKey: "site-1", encrypted: "from another instance" };
  expect(await readTurnstileKeys(stored)).toBeNull();
});

it("leaves the log without the token, the secret and the address", async () => {
  for (const [body, status] of [
    [good({ hostname: "evil.test" }), 200],
    [bad("timeout-or-duplicate"), 200],
    [bad("invalid-input-secret"), 400],
    ["token-1 geheim-1", 500],
    ["token-1 geheim-1", 200],
  ] as const) {
    answers(body, status);
    await exchange();
  }
  expect(vi.mocked(log).mock.calls).toEqual([
    ["info", "turnstile refused", { codes: ["hostname"] }],
    ["info", "turnstile refused", { codes: ["timeout-or-duplicate"] }],
    [
      ...["warn", "turnstile refuses the keys"],
      { codes: ["invalid-input-secret"] },
    ],
    ["warn", "turnstile not available", { status: 500 }],
    ["warn", "turnstile not available", { error: "SyntaxError" }],
  ]);
});
