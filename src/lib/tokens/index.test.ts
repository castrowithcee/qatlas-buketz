import { beforeEach, describe, expect, it, vi } from "vitest";

const ACCOUNT = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const TOKEN_ID = "7d0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e11";

const calls: { text: string; values: unknown[] }[] = [];
let respond: (text: string) => { rows: unknown[]; rowCount?: number } = () => ({
  rows: [],
});
const withActingAccount = vi.fn(
  async (_actor: unknown, fn: (client: unknown) => Promise<unknown>) =>
    fn({
      query: async (text: string, values: unknown[] = []) => {
        calls.push({ text, values });
        return respond(text);
      },
    }),
);
const query = vi.fn(async (text: string, values: unknown[] = []) => {
  calls.push({ text, values });
  return respond(text);
});
const getSessionFor = vi.fn();

vi.mock("@/lib/db", () => ({ withActingAccount, query }));
vi.mock("@/lib/auth/access", () => ({ getSessionFor }));

const tokens = await import("@/lib/tokens");
const { createApiTokenValue, hashApiToken } =
  await import("@/lib/tokens/token");

const signedIn = new Headers({ cookie: "x=1" });
const withBearer = new Headers({
  cookie: "x=1",
  authorization: "Bearer bkt_whatever",
});

beforeEach(() => {
  calls.length = 0;
  respond = () => ({ rows: [] });
  getSessionFor.mockReset();
  getSessionFor.mockResolvedValue({ user: { id: ACCOUNT } });
  withActingAccount.mockClear();
  query.mockClear();
});

describe("token management is session only", () => {
  it("refuses a Bearer credential even with a valid session cookie", async () => {
    expect(await tokens.createApiToken(withBearer, { name: "x" })).toEqual({
      status: "token_not_allowed",
    });
    expect(await tokens.listApiTokens(withBearer)).toEqual({
      status: "token_not_allowed",
    });
    expect(await tokens.revokeApiToken(withBearer, TOKEN_ID)).toEqual({
      status: "token_not_allowed",
    });
    expect(getSessionFor).not.toHaveBeenCalled();
    expect(withActingAccount).not.toHaveBeenCalled();
  });

  it("refuses without a session", async () => {
    getSessionFor.mockResolvedValue(null);
    expect(await tokens.createApiToken(new Headers(), { name: "x" })).toEqual({
      status: "unauthenticated",
    });
    expect(await tokens.listApiTokens(new Headers())).toEqual({
      status: "unauthenticated",
    });
    expect(await tokens.revokeApiToken(new Headers(), TOKEN_ID)).toEqual({
      status: "unauthenticated",
    });
    expect(withActingAccount).not.toHaveBeenCalled();
  });

  it("detects the Bearer scheme case-insensitively", () => {
    for (const value of [
      "Bearer abc",
      "bearer abc",
      "  BEARER abc",
      "Bearer",
    ]) {
      expect(
        tokens.hasBearerCredential(new Headers({ authorization: value })),
      ).toBe(true);
    }
    for (const value of ["Basic abc", "Bearerx abc"]) {
      expect(
        tokens.hasBearerCredential(new Headers({ authorization: value })),
      ).toBe(false);
    }
    expect(tokens.hasBearerCredential(new Headers())).toBe(false);
  });
});

describe("createApiToken", () => {
  it("stores the hash and prefix, never the plain token, and returns it once", async () => {
    respond = (text) =>
      text.includes("count(*)")
        ? { rows: [{ count: "0" }] }
        : { rows: [{ id: TOKEN_ID, name: "Agent", prefix: "bkt_abcdef" }] };
    const result = await tokens.createApiToken(signedIn, { name: " Agent " });
    if (result.status !== "created") throw new Error("not created");
    const insert = calls.find((c) => c.text.includes("INSERT INTO api_token"))!;
    expect(insert.values).toEqual([
      ACCOUNT,
      "Agent",
      hashApiToken(result.token),
      result.token.slice(0, 10),
    ]);
    expect(JSON.stringify(calls)).not.toContain(result.token);
    expect(withActingAccount.mock.calls[0]![0]).toEqual({ accountId: ACCOUNT });
  });

  it("rejects an invalid name without touching the database", async () => {
    expect(await tokens.createApiToken(signedIn, { name: " " })).toEqual({
      status: "invalid_name",
    });
    expect(withActingAccount).not.toHaveBeenCalled();
  });

  it("stops at the limit of active tokens", async () => {
    respond = () => ({ rows: [{ count: String(tokens.MAX_ACTIVE_TOKENS) }] });
    expect(await tokens.createApiToken(signedIn, { name: "x" })).toEqual({
      status: "limit_reached",
    });
    expect(calls.some((c) => c.text.includes("INSERT"))).toBe(false);
  });
});

describe("revokeApiToken", () => {
  it("tells revoked, already revoked and unknown apart, scoped to the account", async () => {
    respond = (text) =>
      text.startsWith("UPDATE") ? { rows: [], rowCount: 1 } : { rows: [] };
    expect(await tokens.revokeApiToken(signedIn, TOKEN_ID)).toEqual({
      status: "revoked",
    });

    respond = (text) =>
      text.startsWith("UPDATE")
        ? { rows: [], rowCount: 0 }
        : { rows: [{}], rowCount: 1 };
    expect(await tokens.revokeApiToken(signedIn, TOKEN_ID)).toEqual({
      status: "already_revoked",
    });

    respond = () => ({ rows: [], rowCount: 0 });
    expect(await tokens.revokeApiToken(signedIn, TOKEN_ID)).toEqual({
      status: "not_found",
    });
    expect(await tokens.revokeApiToken(signedIn, "nope")).toEqual({
      status: "not_found",
    });
    for (const call of calls) expect(call.values).toContain(ACCOUNT);
  });
});

describe("authenticateApiToken", () => {
  it("looks up by hash only and returns account and token", async () => {
    const { token, hash } = createApiTokenValue();
    respond = (text) =>
      text.includes("find_api_token")
        ? { rows: [{ user_id: ACCOUNT, token_id: TOKEN_ID }] }
        : { rows: [] };
    expect(await tokens.authenticateApiToken(token)).toEqual({
      accountId: ACCOUNT,
      tokenId: TOKEN_ID,
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("find_api_token"),
      [hash],
    );
    expect(JSON.stringify(calls)).not.toContain(token);
  });

  it("answers null for an unknown token and rejects a bad format without a lookup", async () => {
    expect(
      await tokens.authenticateApiToken(createApiTokenValue().token),
    ).toBeNull();
    query.mockClear();
    expect(await tokens.authenticateApiToken("nonsense")).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it("stays valid when the last-use bookkeeping fails", async () => {
    respond = (text) => {
      if (text.includes("find_api_token")) {
        return { rows: [{ user_id: ACCOUNT, token_id: TOKEN_ID }] };
      }
      throw new Error("boom");
    };
    expect(
      await tokens.authenticateApiToken(createApiTokenValue().token),
    ).toEqual({
      accountId: ACCOUNT,
      tokenId: TOKEN_ID,
    });
  });
});
