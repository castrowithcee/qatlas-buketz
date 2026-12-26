import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkBotProof, issueBotChallenge, markRequest } from ".";
import type { AltchaChallenge } from "./challenge";
import { solveBotChallenge } from "./solve";

vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const FORM = "app-form a b c";
const START = new Date("2026-05-01T12:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
});
afterEach(() => {
  vi.useRealTimers();
});
const after = (ms: number) => vi.setSystemTime(START.getTime() + ms);
const issue = async (options?: Parameters<typeof issueBotChallenge>[1]) =>
  (await issueBotChallenge(FORM, options)) as AltchaChallenge;
const solve = async (challenge: AltchaChallenge) =>
  (await solveBotChallenge(challenge))!;

it("takes what the browser has solved, after the wait and until it is over", async () => {
  const challenge = await issue();
  const proof = await solve(challenge);
  expect(await checkBotProof(FORM, proof)).toEqual({
    ...{ status: "too_early", seconds: 3 },
  });
  after(challenge.waitMs);
  const solved = {
    status: "solved",
    id: expect.stringMatching(/^[0-9a-f]{64}$/),
    expiresAt: new Date(START.getTime() + 3_600_000),
  };
  expect(await checkBotProof(FORM, proof)).toEqual(solved);
  after(3_599_000);
  expect(await checkBotProof(FORM, proof)).toEqual(solved);
  after(3_601_000);
  expect(await checkBotProof(FORM, proof)).toEqual({ status: "expired" });
});

it("solves without what only a page over HTTPS has", async () => {
  const challenge = await issue();
  vi.stubGlobal("crypto", {});
  const proof = await solve(challenge);
  vi.unstubAllGlobals();
  after(challenge.waitMs);
  expect(await checkBotProof(FORM, proof)).toMatchObject({ status: "solved" });
});

it("needs no wait where the purpose asks for none", async () => {
  const challenge = await issue({ waitMs: 0 });
  expect(challenge.waitMs).toBe(0);
  expect(await checkBotProof(FORM, await solve(challenge))).toMatchObject({
    status: "solved",
  });
});

it("costs whoever goes past Turnstile more, and nobody without it", async () => {
  const keys = { siteKey: "site", secret: "geheim" };
  const attempts = async (options: Parameters<typeof issue>[0]) => {
    const proof = await solve(await issue(options));
    return (JSON.parse(proof) as { solution: { counter: number } }).solution
      .counter;
  };
  const least = 1_500;
  expect(await attempts({ withoutTurnstile: true })).toBeLessThanOrEqual(least);
  expect(
    await attempts({ turnstile: keys, withoutTurnstile: true }),
  ).toBeGreaterThanOrEqual(least);
  expect(await issueBotChallenge(FORM, { turnstile: keys })).toEqual({
    ...{ kind: "turnstile", siteKey: "site" },
    action: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/),
  });
});

it("ends when it is told to", async () => {
  const controller = new AbortController();
  controller.abort();
  expect(await solveBotChallenge(await issue(), controller)).toBeNull();
});

it("takes nothing made up, changed or solved for something else", async () => {
  const challenge = await issue();
  const proof = await solve(challenge);
  after(challenge.waitMs);
  const unsolved = { status: "unsolved" };
  expect(await checkBotProof("app-form a b d", proof)).toEqual(unsolved);
  type Parts = {
    challenge: {
      parameters: Record<string, unknown>;
      signature?: string;
    };
    solution: Record<string, unknown>;
  };
  const changed = (change: (parts: Parts) => void) => {
    const parts = JSON.parse(proof) as Parts;
    change(parts);
    return JSON.stringify(parts);
  };
  for (const other of [
    ...["", "x", "null", "[]", "{}", '{"challenge":{},"solution":{}}'],
    changed(({ challenge: { parameters } }) => (parameters.cost = 1)),
    changed(({ challenge: { parameters } }) => (parameters.salt = "zz")),
    changed(({ challenge: { parameters } }) => (parameters.keyLength = 1e9)),
    changed(({ challenge: { parameters } }) => (parameters.keyPrefix = "00")),
    changed(({ challenge: { parameters } }) => {
      parameters.expiresAt = START.getTime();
    }),
    changed(({ challenge: { parameters } }) => {
      parameters.data = { notBefore: 0 };
    }),
    changed((parts) => (parts.challenge.signature = "0".repeat(64))),
    changed((parts) => delete parts.challenge.signature),
    changed(({ solution }) => (solution.derivedKey = "00".repeat(32))),
  ]) {
    expect(await checkBotProof(FORM, other), other).toEqual(unsolved);
  }
});

it("tells one request from another", () => {
  expect(markRequest("a", "b")).toBe(markRequest("a", "b"));
  expect(markRequest("a", "b")).not.toBe(markRequest("ab", ""));
});
