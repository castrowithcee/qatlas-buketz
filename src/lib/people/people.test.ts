import type { PoolClient } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  findPeople,
  findWorkspacePeople,
  getPeople,
  NO_PEOPLE,
  searchWords,
  type PeopleScope,
} from "./index";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me = id(1);
const totp = vi.hoisted(() => ({ confirmed: true }));
const asked = vi.hoisted(() => [] as { text: string; values: unknown[] }[]);

// Answers every question about a right with yes. What the statements find, the integration tests say.
vi.mock("@/lib/db", () => ({
  withActingAccount: (
    _actor: unknown,
    fn: (client: Pick<PoolClient, "query">) => unknown,
  ) =>
    fn({
      query: (async (text: string, values: unknown[] = []) => {
        asked.push({ text, values });
        const row = {
          id: values[0],
          workspaceId: "00000000-0000-4000-8000-000000000009",
          placeId: "00000000-0000-4000-8000-000000000008",
          kind: "project",
          joined: true,
          canManage: true,
          places: ["00000000-0000-4000-8000-000000000008"],
          allowed: true,
          some: true,
          all: true,
          may: true,
          full: true,
        };
        return { rows: text.startsWith("WITH") ? [] : [row], rowCount: 1 };
      }) as unknown as PoolClient["query"],
    }),
}));
vi.mock("@/lib/auth/instance-admin", () => ({
  hasConfirmedTotp: async () => totp.confirmed,
}));

describe("the words of what somebody types", () => {
  it("are parted by everything that is no letter or digit", () => {
    expect(searchWords("  Anna-Lena  O’Brien, ")).toEqual([
      "Anna",
      "Lena",
      "O",
      "Brien",
    ]);
    expect(searchWords("anna@example.org")).toEqual(["anna", "example", "org"]);
  });

  it("keep an accent with its letter, however it was typed", () => {
    expect(searchWords("Mu\u0308ller")).toEqual(["Müller"]);
  });

  it("are none only without a text", () => {
    expect(searchWords(" ")).toEqual([]);
    expect(searchWords("%")).toEqual(["%"]);
  });
});

describe("the statement that finds people", () => {
  const at = { placeIds: [id(2)] };
  const workspaceId = id(3);
  const scopes: PeopleScope[] = [
    { kind: "viewers", at },
    { kind: "assignees", at: { projectId: id(2), taskId: id(4) } },
    { kind: "mentionable", at: { kind: "task", id: id(4) } },
    { kind: "project_lead", projectId: id(2) },
    { kind: "project_filter", workspaceId },
    { kind: "my_tasks_filter", workspaceId },
    { kind: "search_filter" },
    { kind: "base_history", baseId: id(5) },
    { kind: "place_access", placeId: id(2) },
    { kind: "page_share", pageId: id(6) },
    { kind: "page_editors", pageId: id(6) },
    { kind: "base_editors", baseId: id(5) },
    { kind: "group_member", groupId: id(7) },
    { kind: "group_lead", groupId: id(7) },
    { kind: "app_access", baseId: id(5), appId: id(8) },
    { kind: "app_eyes", appId: id(8) },
    { kind: "handover", workspaceId },
    { kind: "chat_channel", workspaceId, channelId: id(8) },
    { kind: "chat_direct", workspaceId },
    { kind: "inspection", workspaceId },
  ];
  beforeEach(() => {
    asked.length = 0;
  });

  // PostgreSQL refuses a parameter that the statement does not use, and one without a value.
  const expectComplete = () => {
    for (const { text, values } of asked) {
      const used = [...text.matchAll(/\$(\d+)/g)].map(([, n]) => Number(n));
      expect(
        [...new Set(used)].sort((a, b) => a - b),
        text,
      ).toEqual(values.map((_, i) => i + 1));
    }
  };

  it.each(scopes.map((scope) => [scope.kind, scope] as const))(
    "has a use for each of its values: %s",
    async (_, scope) => {
      const after = { rank: 100, name: "a", id: id(1) };
      for (const query of [
        { limit: 5 },
        { limit: 5, text: "an mü", after },
        { limit: 5, text: "anna@example.org", recent: [id(2), "nobody"] },
        { limit: 5, text: "an", byName: true as const, after },
      ]) {
        const found = await findPeople({ accountId: me }, scope, query);
        expect(found).toMatchObject(NO_PEOPLE);
      }
      expect(asked.filter(({ text }) => text.startsWith("WITH"))).toHaveLength(
        4,
      );
      expectComplete();
    },
  );

  it("finds nobody to write to for a token, and knows itself who came last", async () => {
    const scope = { kind: "chat_direct", workspaceId } as const;
    const token = { accountId: me, tokenId: id(9) };
    expect(await findPeople(token, scope, { limit: 5 })).toBeNull();
    expect(asked.some(({ text }) => text.startsWith("WITH"))).toBe(false);
    const recent = [id(2)];
    // Those of the browser, who were chosen for anything, count only for a further page.
    const first = await findPeople({ accountId: me }, scope, {
      limit: 5,
      recent,
    });
    expect(first!.recent).not.toEqual(recent);
    const after = { rank: 1, name: "a", id: id(1) };
    const next = { limit: 5, recent, after };
    const second = await findPeople({ accountId: me }, scope, next);
    expect(second).not.toHaveProperty("recent");
    expect(asked.at(-1)!.values).toContainEqual(recent);
  });

  it("knows short forms of names only where somebody is to be written to", async () => {
    for (const scope of scopes) {
      await findPeople({ accountId: me }, scope, { limit: 5, text: "anbe" });
      expect(asked.at(-1)!.text.includes("in_order"), scope.kind).toBe(
        scope.kind === "chat_direct",
      );
    }
  });

  it("takes a whole address from whoever does not see the others", async () => {
    totp.confirmed = false;
    try {
      const scope = { kind: "place_access", placeId: id(2) } as const;
      const text = ` ${"anna@example.org".toUpperCase()} `;
      await findPeople({ accountId: me }, scope, { text, limit: 5 });
      expectComplete();
      expect(asked.at(-1)!.values).toContain("anna@example.org");
      await findPeople({ accountId: me }, scope, { text: "anna@", limit: 5 });
      expect(asked.at(-1)!.values).toContainEqual(["anna"]);
      expect(asked.at(-1)!.text).toContain("CASE WHEN false THEN s.email");
    } finally {
      totp.confirmed = true;
    }
  });

  it("has one also for the names of given ids and for a workspace", async () => {
    await getPeople({ accountId: me }, workspaceId, [id(2)]);
    await findWorkspacePeople({ accountId: me }, workspaceId, {
      text: "an",
      limit: 5,
    });
    expect(asked.length).toBeGreaterThan(2);
    expectComplete();
  });

  it("is not asked for a text that the database cannot take", async () => {
    for (const text of ["a\0", "a".repeat(201)]) {
      expect(
        await findPeople({ accountId: me }, scopes[0]!, { text, limit: 5 }),
      ).toEqual(NO_PEOPLE);
    }
    expect(asked.some(({ text }) => text.startsWith("WITH"))).toBe(false);
  });

  it("is not asked for what is no id", async () => {
    expect(
      await findPeople(
        { accountId: me },
        { kind: "group_member", groupId: "x" },
        { limit: 5 },
      ),
    ).toBeNull();
    expect(asked).toEqual([]);
  });
});
