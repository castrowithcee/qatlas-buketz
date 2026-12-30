import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const [ACCOUNT, PERSON, WORKSPACE, AGENT, VIRTUAL, TOKEN] = Array.from(
  { length: 6 },
  () => randomUUID() as string,
) as [string, string, string, string, string, string];
// In the order in which the database gives them.
const [OPEN, WEAK, HIDDEN, LEFT] = Array.from(
  { length: 4 },
  () => randomUUID() as string,
).sort() as [string, string, string, string];

const calls: { text: string; values: unknown[] }[] = [];
let respond: (text: string) => unknown[];
const withActingAccount = vi.fn(
  async (_actor: unknown, fn: (client: unknown) => Promise<unknown>) =>
    fn({
      query: async (text: string, values: unknown[] = []) => {
        calls.push({ text, values });
        const rows = respond(text);
        return { rows, rowCount: rows.length };
      },
    }),
);
const checkWorkspacePermission = vi.fn();
vi.mock("@/lib/db", () => ({ withActingAccount, query: vi.fn() }));
vi.mock("@/lib/auth/access", () => ({
  checkWorkspacePermission,
  getSessionFor: vi.fn(),
}));

const {
  changeWorkspaceAgent,
  createWorkspaceAgent,
  deleteWorkspaceAgent,
  listWorkspaceAgents,
} = await import("@/lib/agents/workspace");
const {
  changeAgentToken,
  createAgentToken,
  listAgentTokens,
  revokeAgentToken,
} = await import("@/lib/agents/workspace-tokens");

const signedIn = new Headers({ cookie: "x=1" });
const input = { name: "Martina", responsibleId: PERSON };
const token = {
  name: "Server",
  levels: { projects: "edit", knowledge: "edit", bases: "edit" } as const,
  placeIds: null,
};
const NO_LIMITS = { requests: null, changes: null, concurrent: null };

beforeEach(() => {
  calls.length = 0;
  withActingAccount.mockClear();
  checkWorkspacePermission.mockReset();
  checkWorkspacePermission.mockResolvedValue({
    ok: true,
    session: { user: { id: ACCOUNT }, session: { id: "s" } },
  });
  respond = (text) => {
    if (text.includes("app.create_workspace_agent")) {
      return [{ result: { status: "created", id: AGENT } }];
    }
    if (text.includes("app.change_workspace_agent")) {
      return [{ status: "changed" }];
    }
    if (text.includes("app.delete_workspace_agent")) {
      return [{ status: "deleted" }];
    }
    if (text.includes("FROM agent")) return [{ accountId: VIRTUAL }];
    if (text.includes("count(*) FROM api_token")) return [{ count: "0" }];
    if (text.includes("AS seen")) {
      return [
        { id: OPEN, reachable: true, seen: true },
        { id: WEAK, reachable: false, seen: true },
        { id: HIDDEN, reachable: false, seen: false },
      ];
    }
    if (text.includes("FOR UPDATE")) {
      return [
        {
          version: 3,
          readOnly: false,
          levels: { projects: "edit", knowledge: "edit", bases: "edit" },
          chat: "none",
          rights: {
            ...{ delete: true, export: false, import: false },
            automate: false,
          },
          excludesPersonal: true,
          workspaceIds: [],
          placeIds: [LEFT],
          limits: NO_LIMITS,
        },
      ];
    }
    if (text.includes("FROM workspace w")) return [];
    return [{}];
  };
});

describe("agents of a workspace", () => {
  it("are managed by who manages its members, in a session with a second factor, never with a token", async () => {
    const each = (headers: Headers) =>
      Promise.all([
        listWorkspaceAgents(headers, WORKSPACE),
        createWorkspaceAgent(headers, WORKSPACE, input),
        changeWorkspaceAgent(headers, WORKSPACE, AGENT, input),
        deleteWorkspaceAgent(headers, WORKSPACE, AGENT),
        listAgentTokens(headers, WORKSPACE, AGENT),
        createAgentToken(headers, WORKSPACE, AGENT, token),
        changeAgentToken(headers, WORKSPACE, AGENT, TOKEN, {
          ...token,
          version: 1,
        }),
        revokeAgentToken(headers, WORKSPACE, AGENT, TOKEN),
      ]);
    for (const { status } of await each(
      new Headers({ cookie: "x=1", authorization: "Bearer bkt_x" }),
    )) {
      expect(status).toBe("token_not_allowed");
    }
    expect(checkWorkspacePermission).not.toHaveBeenCalled();
    for (const reason of ["unauthenticated", "forbidden", "totp_required"]) {
      checkWorkspacePermission.mockResolvedValue({ ok: false, reason });
      for (const { status } of await each(signedIn)) {
        expect(status).toBe(reason);
      }
    }
    expect(checkWorkspacePermission).toHaveBeenLastCalledWith(
      signedIn,
      WORKSPACE,
      "members.manage",
    );
    expect(withActingAccount).not.toHaveBeenCalled();
  });

  it("need a name, one line about them and a person", async () => {
    const statusOf = async (more: object) =>
      (await createWorkspaceAgent(signedIn, WORKSPACE, { ...input, ...more }))
        .status;
    expect(await statusOf({ name: " " })).toBe("invalid_name");
    expect(await statusOf({ description: "a\nb" })).toBe("invalid_description");
    expect(await statusOf({ responsibleId: "nope" })).toBe("unknown_person");
    expect(calls).toEqual([]);
    expect(
      await createWorkspaceAgent(signedIn, WORKSPACE, {
        ...input,
        name: " Martina ",
      }),
    ).toEqual({ status: "created", id: AGENT });
    expect(calls.at(-1)!.values).toEqual([WORKSPACE, "Martina", "", PERSON]);
  });

  it("keep what is left out of a change", async () => {
    await changeWorkspaceAgent(signedIn, WORKSPACE, AGENT, { description: "" });
    expect(calls.at(-1)!.values).toEqual([WORKSPACE, AGENT, null, "", null]);
  });
});

describe("a token of an agent of a workspace", () => {
  it("names its places and who creates it, and never the workspace", async () => {
    const made = await createAgentToken(signedIn, WORKSPACE, AGENT, token);
    expect(made.status).toBe("created");
    const { text, values } = calls.at(-1)!;
    expect(text).toContain("'{}', $7::uuid[], true");
    expect(values.slice(0, 3)).toEqual([VIRTUAL, AGENT, "Server"]);
    // Only what the creator may do as well, and later ones by the same rule.
    expect(values[6]).toEqual([OPEN]);
    expect(values.slice(10, 12)).toEqual([ACCOUNT, true]);
    // The levels and rights, as for a token of a person.
    expect(values.slice(12)).toEqual([
      ...["edit", "edit", "edit"],
      ...[true, false, false, false],
      "none",
      // The end that a new token gets by default.
      expect.any(String),
    ]);
    expect(values[5]).toBe(false);
  });

  it("needs access in one of the areas", async () => {
    const none = {
      projects: "none",
      knowledge: "none",
      bases: "none",
    } as const;
    expect(
      await createAgentToken(signedIn, WORKSPACE, AGENT, {
        ...token,
        levels: none,
      }),
    ).toEqual({ status: "no_access" });
    expect(calls).toEqual([]);
  });

  it("gets no place in which its creator may do less, and tells nothing of a hidden one", async () => {
    const statusOf = async (placeIds: string[]) =>
      (
        await createAgentToken(signedIn, WORKSPACE, AGENT, {
          ...token,
          placeIds,
        })
      ).status;
    expect(await statusOf([OPEN])).toBe("created");
    expect(await statusOf([OPEN, WEAK])).toBe("beyond_rights");
    expect(await statusOf([HIDDEN])).toBe("invalid_scope");
    expect(await statusOf([PERSON])).toBe("invalid_scope");
  });

  it("never gets the right to automate, which needs a person", async () => {
    const all = { delete: true, export: true, import: true, automate: true };
    await createAgentToken(signedIn, WORKSPACE, AGENT, {
      ...token,
      rights: all,
    });
    expect(calls.at(-1)!.values.slice(15, 19)).toEqual([
      ...[true, true, true, false],
    ]);
  });

  it("keeps a place that nobody could add any more", async () => {
    const change = { ...token, version: 3, placeIds: [LEFT] };
    expect(
      (await changeAgentToken(signedIn, WORKSPACE, AGENT, TOKEN, change))
        .status,
    ).toBe("changed");
    expect(calls.at(-1)!.values[4]).toEqual([LEFT]);
    expect(
      (
        await changeAgentToken(signedIn, WORKSPACE, AGENT, TOKEN, {
          ...change,
          version: 2,
        })
      ).status,
    ).toBe("version_conflict");
  });

  it("asks before it gets more", async () => {
    const usual = respond;
    respond = (text) =>
      text.includes("FROM workspace w")
        ? [
            {
              id: WORKSPACE,
              name: "W",
              projects: [{ id: OPEN, name: "P", archived: false }],
              teamspaces: [],
              bases: [],
              personal: [],
            },
          ]
        : usual(text);
    const change = { ...token, version: 3 };
    const asked = await changeAgentToken(
      signedIn,
      WORKSPACE,
      AGENT,
      TOKEN,
      change,
    );
    expect(asked).toMatchObject({
      status: "needs_confirmation",
      gains: [{ kind: "place", id: OPEN }],
    });
    const done = await changeAgentToken(signedIn, WORKSPACE, AGENT, TOKEN, {
      ...change,
      confirmed: [`place:${OPEN}`],
    });
    expect(done.status).toBe("changed");
    expect(calls.at(-1)!.values[4]).toEqual([LEFT, OPEN]);
  });
});
