import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenExpiry } from "@/lib/tokens";

const ACCOUNT = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const TOKEN_ID = "7d0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e11";

const AGENT_ID = "8d0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e15";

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

const WORKSPACE = "1d0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e12";
const PROJECT = "2d0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e13";
const TEAMSPACE = "3d0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e14";
const BASE = "7b1e4c80-2a9d-4c3e-9f16-5d8a0b3c6e27";
const PERSONAL = "7b1e4c80-2a9d-4c3e-9f16-5d8a0b3c6e28";
const input = (name: string) => ({
  name,
  readOnly: false,
  allWorkspaces: true,
  workspaceIds: [] as string[],
  projectIds: [] as string[],
  teamspaceIds: [] as string[],
  baseIds: [] as string[],
});
/** As the token stores them: the levels, the rights to delete, export, import and automate, and the level for the chat. */
const WRITES = [
  ...["manage", "manage", "manage"],
  ...[true, true, true, false],
  "none",
];
const READS = [
  ...["manage", "manage", "manage"],
  ...[false, true, false, false],
  "none",
];
const creating = (text: string) => {
  if (text.includes("count(*)")) return { rows: [{ count: "0" }] };
  if (text.includes("FROM workspace w\n      WHERE")) {
    return {
      rows: [
        {
          id: WORKSPACE,
          name: "W",
          projects: [{ id: PROJECT, name: "P", archived: false }],
          teamspaces: [{ id: TEAMSPACE, name: "T", archived: false }],
          bases: [{ id: BASE, name: "B", archived: false }],
          personal: [{ id: PERSONAL, name: "Persönlicher Bereich" }],
        },
      ],
    };
  }
  return { rows: [{ id: TOKEN_ID, name: "Agent", prefix: "bkt_abcdef" }] };
};

const signedIn = new Headers({ cookie: "x=1" });
const withBearer = new Headers({
  cookie: "x=1",
  authorization: "Bearer bkt_whatever",
});

const NOW = new Date("2026-12-29T15:00:00Z");
const ninetyDays = "2027-03-29T15:00:00.000Z";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  calls.length = 0;
  respond = () => ({ rows: [] });
  getSessionFor.mockReset();
  getSessionFor.mockResolvedValue({
    user: { id: ACCOUNT },
    session: { id: "session" },
  });
  withActingAccount.mockClear();
  query.mockClear();
});

afterAll(() => void vi.useRealTimers());

describe("token management is session only", () => {
  it("refuses a Bearer credential even with a valid session cookie", async () => {
    expect(await tokens.createApiToken(withBearer, input("x"))).toEqual({
      status: "token_not_allowed",
    });
    expect(await tokens.listApiTokens(withBearer)).toEqual({
      status: "token_not_allowed",
    });
    expect(await tokens.revokeApiToken(withBearer, TOKEN_ID)).toEqual({
      status: "token_not_allowed",
    });
    expect(
      await tokens.changeApiToken(withBearer, TOKEN_ID, {
        ...input("x"),
        version: 1,
      }),
    ).toEqual({ status: "token_not_allowed" });
    expect(getSessionFor).not.toHaveBeenCalled();
    expect(withActingAccount).not.toHaveBeenCalled();
  });

  it("refuses without a session", async () => {
    getSessionFor.mockResolvedValue(null);
    expect(await tokens.createApiToken(new Headers(), input("x"))).toEqual({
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
  it("creates none once a new password has ended the session", async () => {
    respond = (text) =>
      text.includes("FROM auth_session") ? { rows: [] } : creating(text);
    expect(await tokens.createApiToken(signedIn, input("Agent"))).toEqual({
      status: "unauthenticated",
    });
    // Asked under the lock that the new password waits for.
    expect(calls.map(({ text }) => text)).toEqual([
      expect.stringContaining("pg_advisory_xact_lock"),
      expect.stringContaining("FROM auth_session"),
    ]);
  });

  it("stores the hash and prefix, never the plain token, and returns it once", async () => {
    respond = creating;
    const result = await tokens.createApiToken(signedIn, input(" Agent "));
    if (result.status !== "created") throw new Error("not created");
    const insert = calls.find((c) => c.text.includes("INSERT INTO api_token"))!;
    expect(insert.values).toEqual([
      ACCOUNT,
      "Agent",
      hashApiToken(result.token),
      result.token.slice(0, 10),
      false,
      null,
      null,
      false,
      null,
      null,
      null,
      // Without an agent, the database gives it one of its own.
      null,
      ...WRITES,
      // Not the connection of an assistant, nor a label apart from the name.
      null,
      null,
      null,
      ninetyDays,
    ]);
    expect(JSON.stringify(calls)).not.toContain(result.token);
    expect(withActingAccount.mock.calls[0]![0]).toEqual({ accountId: ACCOUNT });
  });

  it("stores the restriction and refuses one outside the own workspaces", async () => {
    respond = creating;
    const restricted = await tokens.createApiToken(signedIn, {
      name: "Agent",
      readOnly: true,
      workspaceIds: [WORKSPACE],
      projectIds: [PROJECT],
      teamspaceIds: [TEAMSPACE],
      baseIds: [BASE],
      personalIds: [PERSONAL],
    });
    expect(restricted.status).toBe("created");
    const insert = calls.find((c) => c.text.includes("INSERT INTO api_token"))!;
    expect(insert.values.slice(4)).toEqual([
      true,
      [],
      [PROJECT, TEAMSPACE, BASE, PERSONAL],
      false,
      null,
      null,
      null,
      null,
      ...READS,
      null,
      null,
      null,
      ninetyDays,
    ]);

    calls.length = 0;
    expect(
      await tokens.createApiToken(signedIn, {
        ...input("Agent"),
        allWorkspaces: false,
        workspaceIds: [TOKEN_ID],
      }),
    ).toEqual({ status: "invalid_scope" });
    expect(calls.some((c) => c.text.includes("INSERT"))).toBe(false);
  });

  it("creates an unrestricted token only when all workspaces are asked for", async () => {
    respond = creating;
    for (const [asked, status] of [
      [{ ...input("Agent"), allWorkspaces: false }, "empty_scope"],
      [{ ...input("Agent"), workspaceIds: [WORKSPACE] }, "mixed_scope"],
    ] as [ReturnType<typeof input>, string][]) {
      expect(await tokens.createApiToken(signedIn, asked)).toEqual({ status });
    }
    expect(calls.some((c) => c.text.includes("INSERT"))).toBe(false);
  });

  it("leaves out every personal area, but not together with a single one", async () => {
    respond = creating;
    const asked = { ...input("Agent"), excludesPersonal: true };
    await tokens.createApiToken(signedIn, asked);
    const insert = calls.find((c) => c.text.includes("INSERT INTO api_token"))!;
    expect(insert.values[7]).toBe(true);

    calls.length = 0;
    expect(
      await tokens.createApiToken(signedIn, {
        ...asked,
        allWorkspaces: false,
        personalIds: [PERSONAL],
      }),
    ).toEqual({ status: "invalid_scope" });
    expect(calls.some((c) => c.text.includes("INSERT"))).toBe(false);
  });

  it("stores the level of each area, and refuses none at all", async () => {
    respond = creating;
    const asked = {
      ...{ ...input("Agent"), readOnly: undefined },
      levels: { projects: "read", knowledge: "none", bases: "read" } as const,
    };
    await tokens.createApiToken(signedIn, asked);
    const insert = calls.find((c) => c.text.includes("INSERT INTO api_token"))!;
    // Its levels alone make it one that only reads.
    expect(insert.values[4]).toBe(true);
    expect(insert.values.slice(12, 20)).toEqual([
      ...["read", "none", "read"],
      ...[true, false, false, false],
      "none",
    ]);

    calls.length = 0;
    const levels = {
      projects: "none",
      knowledge: "none",
      bases: "none",
    } as const;
    expect(await tokens.createApiToken(signedIn, { ...asked, levels })).toEqual(
      { status: "no_access" },
    );
    expect(calls).toEqual([]);
  });

  it("stores its own limits and refuses what is none", async () => {
    respond = creating;
    const limits = { requests: 30, changes: null, concurrent: 2 };
    await tokens.createApiToken(signedIn, { ...input("Agent"), limits });
    const insert = calls.find((c) => c.text.includes("INSERT INTO api_token"))!;
    expect(insert.values.slice(8, 12)).toEqual([30, null, 2, null]);

    calls.length = 0;
    for (const wrong of [0, -1, 1.5, 10_000_000]) {
      expect(
        await tokens.createApiToken(signedIn, {
          ...input("Agent"),
          limits: { ...limits, requests: wrong },
        }),
      ).toEqual({ status: "invalid_limits", limits: ["requests"] });
    }
    expect(calls).toEqual([]);
  });

  it("ends as chosen, a day in the time zone of the account", async () => {
    respond = (text) =>
      text.includes("account_time_zone")
        ? { rows: [{ timeZone: "America/New_York" }] }
        : creating(text);
    for (const [expiry, stored] of [
      ["7d", "2027-01-05T15:00:00.000Z"],
      ["never", null],
      [{ until: "2026-12-29" }, "2026-12-30T04:59:59.999Z"],
    ] as [TokenExpiry, string | null][]) {
      calls.length = 0;
      await tokens.createApiToken(signedIn, { ...input("Agent"), expiry });
      const insert = calls.find((c) => c.text.includes("INSERT INTO"))!;
      expect(insert.values.at(-1)).toBe(stored);
    }
    calls.length = 0;
    for (const expiry of [{ until: "2026-12-28" }, "3d", ""]) {
      expect(
        await tokens.createApiToken(signedIn, {
          ...input("Agent"),
          expiry: expiry as TokenExpiry,
        }),
      ).toEqual({ status: "invalid_expiry" });
    }
    expect(calls.some((c) => c.text.includes("INSERT"))).toBe(false);
  });

  it("adds a token to an agent of the account only", async () => {
    const asked = { ...input("Laptop"), agentId: AGENT_ID };
    respond = creating;
    await tokens.createApiToken(signedIn, asked);
    const insert = calls.find((c) => c.text.includes("INSERT INTO api_token"))!;
    expect(insert.values[11]).toBe(AGENT_ID);
    const lookup = calls.find((c) => c.text.includes("FROM agent"))!;
    expect(lookup.values).toEqual([AGENT_ID, ACCOUNT]);

    calls.length = 0;
    respond = (text) =>
      text.includes("FROM agent") ? { rows: [] } : creating(text);
    expect(await tokens.createApiToken(signedIn, asked)).toEqual({
      status: "agent_not_found",
    });
    expect(
      await tokens.createApiToken(signedIn, { ...asked, agentId: "nope" }),
    ).toEqual({ status: "agent_not_found" });
    expect(calls.some((c) => c.text.includes("INSERT"))).toBe(false);
  });

  it("rejects an invalid name without touching the database", async () => {
    expect(await tokens.createApiToken(signedIn, input(" "))).toEqual({
      status: "invalid_name",
    });
    expect(withActingAccount).not.toHaveBeenCalled();
  });

  it("stops at the limit of active tokens", async () => {
    respond = () => ({ rows: [{ count: String(tokens.MAX_ACTIVE_TOKENS) }] });
    expect(await tokens.createApiToken(signedIn, input("x"))).toEqual({
      status: "limit_reached",
    });
    expect(calls.some((c) => c.text.includes("INSERT"))).toBe(false);
  });
});

describe("changeApiToken", () => {
  const now = {
    ...{ version: 3, isLive: true, readOnly: true, excludesPersonal: false },
    levels: { projects: "manage", knowledge: "manage", bases: "manage" },
    chat: "none",
    rights: { delete: false, export: true, import: false, automate: false },
    ...{ workspaceIds: [] as string[], placeIds: [PROJECT, AGENT_ID] },
    limits: { requests: 30, changes: null, concurrent: null },
  };
  const changing = (text: string) =>
    text.includes("FOR UPDATE") ? { rows: [now] } : creating(text);
  const same = {
    ...{ ...input("Agent"), allWorkspaces: false, readOnly: true, version: 3 },
    ...{ projectIds: [PROJECT, AGENT_ID], limits: now.limits },
  };
  const update = () => calls.find((c) => c.text.startsWith("UPDATE"));

  it("asks for a confirmation that names everything the token gets", async () => {
    respond = changing;
    const more = {
      ...{ ...same, readOnly: false, teamspaceIds: [TEAMSPACE] },
      limits: { ...now.limits, requests: 40 },
    };
    const keys = [
      ...["write", "right:delete", "right:import"],
      ...[`place:${TEAMSPACE}`, "limit:requests:40"],
    ];
    const asked = await tokens.changeApiToken(signedIn, TOKEN_ID, more);
    if (asked.status !== "needs_confirmation") throw new Error(asked.status);
    expect(asked.gains).toHaveLength(keys.length);
    for (let left = 0; left < keys.length; left++) {
      const confirmed = keys.toSpliced(left, 1);
      expect(
        await tokens.changeApiToken(signedIn, TOKEN_ID, { ...more, confirmed }),
      ).toEqual(asked);
    }
    expect(update()).toBeUndefined();

    expect(
      await tokens.changeApiToken(signedIn, TOKEN_ID, {
        ...more,
        confirmed: keys,
      }),
    ).toMatchObject({ status: "changed" });
    expect(update()!.values).toEqual([
      ...[TOKEN_ID, ACCOUNT, "Agent", false],
      ...[[], [PROJECT, TEAMSPACE, AGENT_ID], false, 40, null, null],
      ...WRITES,
      // Nothing was said about its end, so it stays.
      ...[false, null],
    ]);
  });

  it("gets another end without a confirmation", async () => {
    respond = changing;
    const change = (expiry: unknown) =>
      tokens.changeApiToken(signedIn, TOKEN_ID, {
        ...{ ...same, expiry: expiry as TokenExpiry },
      });
    for (const [expiry, stored] of [
      ["30d", "2027-01-28T15:00:00.000Z"],
      ["never", null],
    ]) {
      calls.length = 0;
      expect(await change(expiry)).toMatchObject({ status: "changed" });
      expect(update()!.values.slice(-2)).toEqual([true, stored]);
    }
    calls.length = 0;
    for (const wrong of [{ until: "2026-12-28" }, ""]) {
      expect(await change(wrong)).toEqual({ status: "invalid_expiry" });
    }
    expect(update()).toBeUndefined();
  });

  it("becomes valid again only beside less than the most tokens", async () => {
    respond = (text) =>
      text.includes("FOR UPDATE")
        ? { rows: [{ ...now, isLive: false }] }
        : text.includes("count(*)")
          ? { rows: [{ count: String(tokens.MAX_ACTIVE_TOKENS) }] }
          : creating(text);
    const change = (more: object) =>
      tokens.changeApiToken(signedIn, TOKEN_ID, { ...same, ...more });
    expect(await change({ expiry: "30d" })).toEqual({
      status: "limit_reached",
    });
    expect(await change({})).toMatchObject({ status: "changed" });
  });

  it("keeps or takes off what is out of reach, and adds nothing of it", async () => {
    respond = changing;
    expect(
      await tokens.changeApiToken(signedIn, TOKEN_ID, {
        ...{ ...same, projectIds: [PROJECT, TOKEN_ID] },
      }),
    ).toEqual({ status: "invalid_scope" });
    expect(update()).toBeUndefined();
    for (const projectIds of [[PROJECT, AGENT_ID], [AGENT_ID], [PROJECT]]) {
      calls.length = 0;
      expect(
        await tokens.changeApiToken(signedIn, TOKEN_ID, {
          ...same,
          projectIds,
        }),
      ).toMatchObject({ status: "changed" });
      expect(update()!.values[5]).toEqual(projectIds);
    }
  });

  it("refuses an old form, and a token that is revoked or not there", async () => {
    respond = changing;
    expect(
      await tokens.changeApiToken(signedIn, TOKEN_ID, { ...same, version: 2 }),
    ).toEqual({ status: "version_conflict" });
    for (const [rowCount, status] of [
      [1, "already_revoked"],
      [0, "not_found"],
    ] as const) {
      respond = (text) =>
        text.includes("FOR UPDATE")
          ? { rows: [] }
          : text.startsWith("SELECT 1 FROM api_token")
            ? { rows: [], rowCount }
            : creating(text);
      expect(await tokens.changeApiToken(signedIn, TOKEN_ID, same)).toEqual({
        status,
      });
    }
    expect(await tokens.changeApiToken(signedIn, "nope", same)).toEqual({
      status: "not_found",
    });
    respond = (text) =>
      text.includes("FROM auth_session") ? { rows: [] } : changing(text);
    expect(await tokens.changeApiToken(signedIn, TOKEN_ID, same)).toEqual({
      status: "unauthenticated",
    });
    expect(update()).toBeUndefined();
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
  const found = {
    user_id: ACCOUNT,
    token_id: TOKEN_ID,
    read_only: true,
    can_delete: false,
    can_export: true,
    can_import: false,
    can_automate: false,
    request_limit: 30,
    change_limit: null,
    concurrency_limit: 2,
    chat: "read",
  };
  const limits = { requests: 30, changes: null, concurrent: 2 };

  it("looks up by hash only and returns account, token, read-only flag and limits", async () => {
    const { token, hash } = createApiTokenValue();
    respond = (text) =>
      text.includes("find_api_token") ? { rows: [found] } : { rows: [] };
    expect(await tokens.authenticateApiToken(token)).toEqual({
      actor: { accountId: ACCOUNT, tokenId: TOKEN_ID },
      readOnly: true,
      chat: "read",
      rights: { delete: false, export: true, import: false, automate: false },
      limits,
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("find_api_token"),
      [hash],
    );
    expect(JSON.stringify(calls)).not.toContain(token);
    // The last use is written as the account, a read-only token could not.
    expect(withActingAccount.mock.calls[0]![0]).toEqual({ accountId: ACCOUNT });
  });

  it("answers null for an unknown token and rejects a bad format without a lookup", async () => {
    expect(
      await tokens.authenticateApiToken(createApiTokenValue().token),
    ).toBeNull();
    query.mockClear();
    expect(await tokens.authenticateApiToken("nonsense")).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it("tells of the end of a token by its hash only", async () => {
    const { token, hash } = createApiTokenValue();
    respond = () => ({ rows: [{ expired: true }] });
    expect(await tokens.isApiTokenExpired(token)).toBe(true);
    expect(calls).toEqual([
      { text: expect.stringContaining("is_api_token_expired"), values: [hash] },
    ]);
    expect(await tokens.isApiTokenExpired("nonsense")).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("stays valid when the last-use bookkeeping fails", async () => {
    respond = (text) => {
      if (text.includes("find_api_token")) {
        return {
          rows: [found],
        };
      }
      throw new Error("boom");
    };
    expect(
      await tokens.authenticateApiToken(createApiTokenValue().token),
    ).toEqual({
      actor: { accountId: ACCOUNT, tokenId: TOKEN_ID },
      readOnly: true,
      chat: "read",
      rights: { delete: false, export: true, import: false, automate: false },
      limits,
    });
  });
});
