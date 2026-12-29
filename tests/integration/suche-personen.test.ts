import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { endpoints } from "@/lib/api/endpoints";
import type { Actor } from "@/lib/auth/actor";
import {
  besideHits,
  searchPeople,
  type PersonHitCursor,
  type SearchFilter,
} from "@/lib/search";
import { baseUrl } from "./stack";
import {
  actor,
  admin,
  agent,
  ids,
  nameOf,
  place,
  PRIVATE,
  role,
  SECRET,
  setUp,
  single,
  sql,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./zugriff-uebersicht-daten";

// People as hits of the search: in which workspaces they are found, which filters go together with them, and what the
// answer of the API has. Who may know of whom, people-search.test.ts says. The team is that of the overview of access.
vi.mock("@/lib/db", async () => import("./psql-db"));

const token: Actor = { accountId: ids.owner, tokenId: single.id };
const search = (
  who: Actor,
  text = "",
  filter: SearchFilter = {},
  more: { limit?: number; after?: PersonHitCursor | null } = {},
) => searchPeople(who, { limit: 100, counts: true, ...more, text, filter });
const found = async (...input: Parameters<typeof search>) => {
  const { items, count } = await search(...input);
  expect(count).toEqual({ count: items.length, more: false });
  return items.map(({ id }) => nameOf(id)).sort();
};

const EVERYBODY = [
  ...["admin", "anna", "both", "direct", "fresh", "friend", "grouped"],
  ...["guest", "head", "noTotp", "ofAnna", "ofHidden", "owner", "reader"],
  ...["special", "twice", "user"],
];
const IN_PROJECT = [
  ...["admin", "both", "direct", "grouped", "guest", "owner", "special"],
  "twice",
];

beforeAll(setUp);
afterAll(tearDown);

describe("people in the search", () => {
  it("are those that the actor may know of, without locked ones", async () => {
    for (const who of [actor("owner"), actor("friend"), agent("friend")]) {
      expect(await found(who)).toEqual(EVERYBODY);
    }
    expect(await found(actor("guest"))).toEqual(IN_PROJECT);
    expect(await found(token)).toEqual(IN_PROJECT);
    expect(await found(actor("fresh"))).toEqual([]);
    expect(await found(actor("guest"), "friend")).toEqual([]);
    expect(await found(actor("owner"), "locked")).toEqual([]);
    // Neither somebody in another workspace nor, for an admin of the instance, anybody at all.
    expect(await found(actor("outsider"))).toEqual(["outsider"]);
    expect(await found(actor("instance"))).toEqual([]);
  });

  it("have role, groups and common places, and an address only for whoever manages the members", async () => {
    const mail = sql(
      `SELECT email FROM app.auth_user WHERE id = '${ids.direct}'`,
    );
    for (const [who, managed] of [
      [actor("admin"), true],
      [actor("noTotp"), false],
      [actor("guest"), false],
      [agent("admin"), false],
    ] as const) {
      const { items } = await search(who, "direct");
      expect(items).toEqual([
        expect.objectContaining({
          id: ids.direct,
          role: "Mitglied",
          email: managed ? mail : null,
          managed,
          workspace: { id: ws.own, name: expect.any(String) },
        }),
      ]);
      expect(await found(who, mail)).toEqual(managed ? ["direct"] : []);
    }
    const [both] = (await search(actor("guest"), "both")).items;
    expect(both).toMatchObject({
      places: [{ id: place.project, kind: "project" }],
      placeCount: 1,
    });
    const told = JSON.stringify([
      await search(actor("guest")),
      await search(actor("anna")),
      await search(actor("admin")),
    ]);
    expect(told).not.toContain(SECRET);
    expect(told).not.toContain(PRIVATE);
  });

  it("are once in each workspace, which a filter chooses", async () => {
    const membership = `workspace_id = '${ws.other}' AND user_id = '${ids.friend}'`;
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.friend}', ${role("member")});`,
    );
    try {
      const { items } = await search(actor("friend"), "friend");
      expect(items.map(({ workspace }) => workspace.id).sort()).toEqual(
        [ws.own, ws.other].sort(),
      );
      const only = (who: Name, id: string) =>
        found(actor(who), "", { workspace: [id] });
      expect(await only("friend", ws.own)).toEqual(EVERYBODY);
      expect(await only("friend", ws.other)).toEqual(["friend", "outsider"]);
      expect(await only("owner", ws.other)).toEqual([]);
      expect(await found(actor("outsider"))).toEqual(["friend", "outsider"]);
    } finally {
      admin(`DELETE FROM app.workspace_member WHERE ${membership};`);
    }
  });

  it("are with a place those who see it, as far as the actor sees it", async () => {
    const at = (who: Name, ...places: string[]) =>
      found(actor(who), "", { place: places });
    expect(await at("owner", place.project)).toEqual(IN_PROJECT);
    expect(await at("guest", place.project)).toEqual(IN_PROJECT);
    expect(await at("owner", place.hidden)).toEqual(["ofHidden", "owner"]);
    expect(await at("owner", place.hidden, place.project)).toEqual(
      [...IN_PROJECT, "ofHidden"].sort(),
    );
    expect(await at("guest", place.hidden, "x")).toEqual([]);
    expect(await at("friend", place.project)).toEqual([]);
    expect(await at("owner")).toEqual([]);
  });

  it("are none where something is asked for that a person does not have", async () => {
    const filters: SearchFilter[] = [
      { deleted: true },
      { archived: true },
      { shared: true },
      { person: [ids.direct] },
      { status: [ids.direct] },
      { from: "2020-01-01" },
      { until: "2999-01-01" },
    ];
    for (const filter of filters) {
      expect(
        await found(actor("owner"), "direct", filter),
        JSON.stringify(filter),
      ).toEqual([]);
    }
    for (const text of [
      "!direct",
      "direct | both",
      '"direct"',
      "=direct",
      "contains:direct",
    ]) {
      expect(await found(actor("owner"), text), text).toEqual([]);
    }
    expect(await found(actor("owner"), "direct", { archived: false })).toEqual([
      "direct",
    ]);
  });

  it("are found by a group as well, unless only titles count", async () => {
    const group = ["both", "grouped", "twice"];
    expect(await found(actor("owner"), "bearb")).toEqual(group);
    // Does not see the group.
    expect(await found(actor("friend"), "bearb")).toEqual([]);
    expect(await found(actor("owner"), "bearb", { titleOnly: true })).toEqual(
      [],
    );
    expect(await found(actor("friend"), "both", { titleOnly: true })).toEqual([
      "both",
    ]);
  });

  it("stand before other hits only by the start of their name", async () => {
    const named = await search(actor("owner"), "dire");
    expect(besideHits(named, 5)).toHaveLength(1);
    const byGroup = await search(actor("owner"), "bearb");
    expect(besideHits(byGroup, 5)).toEqual([]);
    expect(besideHits(byGroup, 0)).toHaveLength(3);
  });

  it("come page by page, each once and in the same order", async () => {
    for (const [who, text] of [
      [actor("owner"), ""],
      [actor("owner"), "konto"],
      [actor("guest"), "konto"],
    ] as const) {
      const whole = await search(who, text);
      const paged: string[] = [];
      let after: PersonHitCursor | null = null;
      do {
        const page = await search(who, text, {}, { limit: 3, after });
        expect(page.items.length).toBeGreaterThan(0);
        paged.push(...page.items.map(({ id }) => id));
        after = page.next;
      } while (after);
      expect(paged).toEqual(whole.items.map(({ id }) => id));
    }
    const counted = await search(actor("owner"), "", {}, { limit: 0 });
    expect(counted).toMatchObject({
      items: [],
      next: null,
      count: { count: EVERYBODY.length },
    });
  });
});

describe("the search of the API", () => {
  const read = async (who: Name, query: string) => {
    const response = await fetch(new URL(`/api/v1/search?${query}`, baseUrl), {
      headers: { Authorization: `Bearer ${tokens[who].token}` },
    });
    expect(response.status, query).toBe(200);
    return (await response.json()) as {
      data: unknown[];
      people?: { data: { id: string }[]; count: { count: number } };
    };
  };

  it("has people beside the hits when they are asked for", async () => {
    const endpoint = endpoints.find(
      ({ method, path }) => method === "GET" && path === "/api/v1/search",
    )!;
    const answer = await read("owner", "q=direct&people=true");
    expect((endpoint.responses[200] as z.ZodType).parse(answer)).toEqual(
      answer,
    );
    expect(answer.people!.data.map(({ id }) => nameOf(id))).toEqual(["direct"]);
    const many = await read("owner", "q=konto&people=true");
    expect(many.people!.data).toHaveLength(3);
    expect(many.people!.count.count).toBe(EVERYBODY.length);
    const guest = await read("guest", "q=friend&people=true");
    expect(guest.people).toEqual({
      data: [],
      count: { count: 0, more: false },
    });
    expect(await read("owner", "q=direct")).not.toHaveProperty("people");
    expect(await read("owner", "people=true")).not.toHaveProperty("people");
  });
});
