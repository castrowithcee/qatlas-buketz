import { beforeEach, expect, it, vi } from "vitest";
import { signInProtectionPath } from "@/lib/auth/routes";
import {
  exchangeSignInToken,
  issueSignInChallenge,
} from "@/lib/auth/sign-in-protection";
import { log } from "@/lib/log";
import { GET, POST } from "./route";

vi.stubEnv("PUBLIC_URL", "http://qatlas-one.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
vi.mock("@/lib/auth/sign-in-protection", () => ({
  exchangeSignInToken: vi.fn(),
  issueSignInChallenge: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ withPublicPool: (fn: () => unknown) => fn() }));
vi.mock("@/lib/log", async (original) => ({
  ...(await original<object>()),
  log: vi.fn(),
}));

const at = (path: string) => new URL(path, "http://internal:3000");
const send = (body: unknown, app: string | null = null, origin?: string) =>
  POST(
    new Request(at(signInProtectionPath(app)), {
      method: "POST",
      headers: { origin: origin ?? "http://qatlas-one.test" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
});

it("gives the challenge of the app that is asked for, or of Qatlas One itself", async () => {
  const challenge = { kind: "turnstile", siteKey: "s", action: "a" } as const;
  vi.mocked(issueSignInChallenge).mockResolvedValue(challenge);
  for (const [path, app, withoutTurnstile] of [
    [signInProtectionPath(null), null, false],
    [signInProtectionPath("lager"), "lager", false],
    ["/anmelden/schutz?app=Lager&protection=altcha", "lager", true],
    ["/anmelden/schutz?app=%2F%2Fevil.test", null, false],
  ] as const) {
    const answer = await GET(new Request(at(path)));
    expect(await answer.json()).toEqual(challenge);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(issueSignInChallenge).toHaveBeenLastCalledWith(app, {
      withoutTurnstile,
    });
  }
});

it("exchanges a token for a proof, for its own form alone", async () => {
  const exchange = vi.mocked(exchangeSignInToken);
  exchange.mockResolvedValue({ status: "ok", proof: "p" });
  const answer = await send({ token: "t" }, "lager");
  expect([answer.status, await answer.json()]).toEqual([200, { proof: "p" }]);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(exchange).toHaveBeenCalledWith("lager", "t", expect.any(Headers));
  exchange.mockResolvedValue({ status: "wait", seconds: 7 });
  const later = await send({ token: "t" });
  expect([later.status, later.headers.get("retry-after")]).toEqual([429, "7"]);

  exchange.mockClear();
  expect((await send({ token: "t" }, null, "http://evil.test")).status).toBe(
    403,
  );
  for (const [body, status] of [
    ...([
      ["{", 400],
      [{}, 400],
      [{ token: "t", more: 1 }, 400],
    ] as const),
    ...([[{ token: "x".repeat(5_000) }, 413]] as const),
  ]) {
    expect((await send(body)).status).toBe(status);
  }
  expect(exchange).not.toHaveBeenCalled();
});

it("tells nothing of what failed", async () => {
  const error = new Error("geheim");
  vi.mocked(issueSignInChallenge).mockRejectedValue(error);
  vi.mocked(exchangeSignInToken).mockRejectedValue(error);
  for (const answer of [
    await GET(new Request(at(signInProtectionPath(null)))),
    await send({ token: "t" }),
  ]) {
    expect([answer.status, await answer.json()]).toEqual([
      ...[503, { error: "later" }],
    ]);
  }
  expect(JSON.stringify(vi.mocked(log).mock.calls)).not.toContain("geheim");
});
