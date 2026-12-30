import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { endpoints } from "@/lib/api/endpoints";
import type { Actor } from "@/lib/auth/actor";
import { withSharedTransaction } from "@/lib/db";
import {
  checkPeople,
  findPeople,
  findWorkspacePeople,
  getPeople,
  type PeopleCursor,
  type PeoplePage,
  type PeopleScope,
} from "@/lib/people";
import { searchPeople } from "@/lib/search";
import { listOutsidePeople } from "@/lib/tasks/view";
import { listPlaceMembersPage } from "@/lib/places";
import { listMembers, type MembersQuery } from "@/lib/workspaces/members";
import { baseUrl, compose } from "./stack";
import {
  actor,
  admin,
  agent,
  app,
  group,
  ids,
  inPlace,
  manyEmail,
  nameOf,
  page,
  place,
  PRIVATE,
  role,
  setUp,
  single,
  sql,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./zugriff-uebersicht-daten";

// Finding people by typing: who can be found and chosen where, and how names are compared. The operations
// run against the runtime role through psql-db.ts, the contract over HTTP. The team is that of the overview
// of access.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkWorkspacePermission: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
}));

const signedIn = (n: Name) => new Headers({ "x-account": ids[n] });
const token: Actor = { accountId: ids.owner, tokenId: single.id };
const all = { limit: 100 };
const people = (found: PeoplePage | null) =>
  found && found.items.map(({ id }) => nameOf(id));
const sorted = (found: PeoplePage | null) => people(found)?.sort();
const find = async (who: Actor, scope: PeopleScope, text?: string) =>
  people(await findPeople(who, scope, { ...all, text }));
const inWorkspace = async (who: Actor, text?: string) =>
  sorted(await findWorkspacePeople(who, ws.own, { ...all, text }));

/** Everybody in the workspace whose account is not locked. */
const EVERYBODY = [
  ...["admin", "anna", "both", "direct", "fresh", "friend", "grouped"],
  ...["guest", "head", "noTotp", "ofAnna", "ofHidden", "owner", "reader"],
  ...["special", "twice", "user"],
];
const IN_PROJECT = [
  ...["admin", "both", "direct", "grouped", "guest", "owner", "special"],
  "twice",
];
const at = { placeIds: [place.project] };

beforeAll(setUp);
afterAll(tearDown);

describe("people in a workspace", () => {
  it("are all found by a member, also one without any access, and locked ones by nobody", async () => {
    for (const n of ["owner", "admin", "friend"] as const) {
      expect(await inWorkspace(actor(n)), n).toEqual(EVERYBODY);
    }
    expect(await inWorkspace(agent("friend"))).toEqual(EVERYBODY);
  });

  it("are for a guest and a token of a place only those who share a place with it", async () => {
    expect(await inWorkspace(actor("guest"))).toEqual(IN_PROJECT);
    expect(await inWorkspace(token)).toEqual(IN_PROJECT);
    expect(await inWorkspace(actor("fresh"))).toEqual([]);
    expect(await inWorkspace(actor("ofAnna"))).toEqual(["anna", "ofAnna"]);
    expect(await inWorkspace(actor("guest"), "friend")).toEqual([]);
  });

  it("do not exist for whoever is not in it", async () => {
    for (const n of ["outsider", "instance"] as const) {
      expect(await inWorkspace(actor(n)), n).toBeUndefined();
      expect(await findWorkspacePeople(actor(n), ws.own, all), n).toBeNull();
    }
    expect(await findWorkspacePeople(actor("owner"), "x", all)).toBeNull();
    expect(await inWorkspace(actor("owner"), "outsider")).toEqual([]);
  });

  it("show their address to whoever manages the members in person, and are found by it", async () => {
    const mail = sql(
      `SELECT email FROM app.auth_user WHERE id = '${ids.direct}'`,
    );
    for (const [who, shown] of [
      [actor("owner"), true],
      [actor("admin"), true],
      [actor("noTotp"), false],
      [actor("friend"), false],
      [actor("guest"), false],
      [agent("owner"), false],
      [token, false],
    ] as const) {
      const found = await findWorkspacePeople(who, ws.own, all);
      const emails = found!.items.map(({ email }) => email !== null);
      expect(new Set(emails)).toEqual(new Set([shown]));
      expect(await inWorkspace(who, mail)).toEqual(shown ? ["direct"] : []);
    }
  });

  it("come with role, groups and the places that both see, never a personal one", async () => {
    const card = async (who: Actor, n: Name) => {
      const found = await findWorkspacePeople(who, ws.own, {
        ...all,
        text: `Konto ${n}`,
      });
      const hit = found!.items.find(({ id }) => id === ids[n])!;
      return {
        role: hit.role,
        external: hit.external,
        groups: hit.groups.map(({ name }) => name),
        places: hit.places.map(({ name }) => name),
        count: hit.placeCount,
      };
    };
    const guest = sql(`SELECT name FROM app.role WHERE id = ${role("guest")}`);
    const member = sql(
      `SELECT name FROM app.role WHERE id = ${role("member")}`,
    );
    expect(await card(actor("owner"), "direct")).toEqual({
      role: member,
      external: false,
      groups: [],
      places: ["Projekt", "Archiv"],
      count: 2,
    });
    // The admin does not see the archived project, and nothing tells of it.
    expect(await card(actor("admin"), "direct")).toMatchObject({
      places: ["Projekt"],
      count: 1,
    });
    expect(await card(actor("guest"), "twice")).toMatchObject({
      groups: ["Bearbeitung", "Einsicht"],
      places: ["Projekt"],
    });
    expect(await card(actor("friend"), "twice")).toMatchObject({
      groups: [],
      places: [],
      count: 0,
    });
    expect(await card(actor("admin"), "ofHidden")).toEqual({
      role: guest,
      external: true,
      groups: [],
      places: [],
      count: 0,
    });
    for (const [who, n] of [
      ["owner", "anna"],
      ["admin", "ofAnna"],
      ["ofAnna", "anna"],
      ["anna", "ofAnna"],
    ] as const) {
      expect(await card(actor(who), n)).toMatchObject({ places: [], count: 0 });
      const told = await findWorkspacePeople(actor(who), ws.own, all);
      expect(JSON.stringify(told)).not.toContain(PRIVATE);
    }
  });
});

describe("whom a choice offers", () => {
  it("are at a place exactly those with the right there, for everybody who sees it", async () => {
    const kinds = {
      "project.view": "viewers",
      "project.edit": "assignees",
    } as const;
    for (const who of [
      ...(["owner", "admin", "direct", "guest", "ofAnna", "head"] as const),
      ...(["friend", "anna", "outsider", "locked"] as const),
    ]) {
      const expected = new Map<string, unknown[]>();
      const lines = admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
SELECT x.perm, p.id, u.id
  FROM app.place p CROSS JOIN unnest(ARRAY['project.view', 'project.edit']) x (perm)
 CROSS JOIN LATERAL app.accounts_with_permission(p.id, x.perm) a (id)
  JOIN app.auth_user u ON u.id = a.id AND u.locked_at IS NULL
 WHERE p.id = ANY ('{${Object.values(place).join(",")}}');
COMMIT;`);
      for (const line of lines.split("\n").filter(Boolean)) {
        const [permission, id, account] = line.split("|");
        const key = `${permission} ${id}`;
        expected.set(key, [...(expected.get(key) ?? []), nameOf(account!)]);
      }
      await withSharedTransaction(actor(who), async () => {
        for (const [permission, kind] of Object.entries(kinds)) {
          for (const id of Object.values(place)) {
            const found = await findPeople(
              actor(who),
              { kind, at: { placeIds: [id] } },
              all,
            );
            const key = `${permission} ${id}`;
            expect(sorted(found) ?? [], `${who} ${key}`).toEqual(
              (expected.get(key) ?? []).sort(),
            );
          }
        }
      });
    }
    expect(await find(actor("friend"), { kind: "viewers", at })).toBeNull();
  });

  it("counts several places together, without those that the actor does not see", async () => {
    const of = async (who: Actor, ...placeIds: string[]) =>
      sorted(await findPeople(who, { kind: "viewers", at: { placeIds } }, all));
    const { project, teamspace, hidden } = place;
    expect(await of(actor("admin"), project, teamspace)).toEqual(
      [...IN_PROJECT, "head"].sort(),
    );
    expect(await of(actor("admin"), project, hidden)).toEqual(IN_PROJECT);
    expect(await of(actor("owner"), project, hidden)).toEqual(
      [...IN_PROJECT, "ofHidden"].sort(),
    );
    expect(await of(actor("admin"), hidden, randomUUID(), "x")).toBeUndefined();
  });

  it("tells no address and only the groups that the actor sees", async () => {
    const found = await findPeople(
      actor("owner"),
      { kind: "viewers", at },
      all,
    );
    expect(found!.items.map(({ email }) => email)).toEqual(
      found!.items.map(() => null),
    );
    const seen = await findPeople(
      actor("guest"),
      { kind: "viewers", at },
      { ...all, text: "bearb" },
    );
    expect(sorted(seen)).toEqual(["both", "grouped", "twice"]);
    expect(
      await find(actor("guest"), { kind: "viewers", at }, "Pflege"),
    ).toEqual([]);
  });

  it("are for a mention those who see the object, for a lead the members alone", async () => {
    const mention = (id: string): PeopleScope => ({
      kind: "mentionable",
      at: { kind: "page", id },
    });
    const of = async (who: Name, scope: PeopleScope) =>
      sorted(await findPeople(actor(who), scope, all));
    expect(await of("direct", mention(page.below))).toEqual(IN_PROJECT);
    expect(await of("friend", mention(page.below))).toBeUndefined();
    expect(await of("admin", mention(page.gone))).toBeUndefined();
    const lead = { kind: "project_lead", projectId: place.project } as const;
    const members = IN_PROJECT.filter((n) => n !== "owner");
    expect(await of("direct", lead)).toEqual(members);
    expect(await of("friend", lead)).toBeUndefined();
    expect(
      await of("guest", { kind: "project_filter", workspaceId: ws.own }),
    ).toEqual(members);
    expect(await of("guest", { kind: "search_filter" })).toEqual(IN_PROJECT);
    expect(
      await of("guest", { kind: "my_tasks_filter", workspaceId: ws.own }),
    ).toEqual(["guest"]);
    expect(
      await of("outsider", { kind: "project_filter", workspaceId: ws.own }),
    ).toBeUndefined();
  });

  it("are for access to a place all others, for whoever manages it", async () => {
    const scope = { kind: "place_access", placeId: place.teamspace } as const;
    expect(sorted(await findPeople(actor("admin"), scope, all))).toEqual(
      EVERYBODY.filter((n) => n !== "admin"),
    );
    for (const n of ["direct", "guest", "reader", "friend"] as const) {
      expect(await find(actor(n), scope), n).toBeNull();
    }
    // The lead manages the place, but not the members: a name shows no address, a whole address its own.
    const mail = sql(
      `SELECT email FROM app.auth_user WHERE id = '${ids.friend}'`,
    );
    const lead = actor("head");
    const [byName] = (await findPeople(lead, scope, {
      ...all,
      text: "friend",
    }))!.items;
    expect(byName).toMatchObject({ id: ids.friend, email: null });
    for (const [text, found] of [
      [mail.toUpperCase(), [{ id: ids.friend, email: mail }]],
      [mail.slice(0, -1), []],
      [mail.split("@")[0], []],
    ] as const) {
      expect(
        (await findPeople(lead, scope, { ...all, text }))!.items,
      ).toMatchObject(found);
    }
  });

  it("are for a guest who manages a place only those it knows, and no address finds the others", async () => {
    const scope = { kind: "place_access", placeId: place.project } as const;
    // Without the triggers, which keep the last manager of a place.
    const set = (key: string) =>
      admin(
        `SET session_replication_role = replica;
UPDATE app.place_member SET role_id = ${role(key)} WHERE place_id = '${place.project}' AND user_id = '${ids.guest}';`,
      );
    const mail = sql(
      `SELECT email FROM app.auth_user WHERE id = '${ids.friend}'`,
    );
    set("project_manager");
    try {
      expect(sorted(await findPeople(actor("guest"), scope, all))).toEqual([
        "grouped",
        "owner",
        "twice",
      ]);
      expect(await find(actor("guest"), scope, mail)).toEqual([]);
      expect(await find(actor("guest"), scope, "friend")).toEqual([]);
      // Nor does the list of its own place tell an address, or find by one.
      const listed = (who: Name, search?: string) =>
        listPlaceMembersPage("project", actor(who), place.project, {
          limit: 100,
          after: null,
          search,
        });
      const direct = sql(
        `SELECT email FROM app.auth_user WHERE id = '${ids.direct}'`,
      );
      const { items } = (await listed("guest"))!;
      expect(items.map(({ email }) => email)).toEqual(items.map(() => null));
      expect((await listed("guest", direct))!.items).toEqual([]);
      expect((await listed("owner", direct))!.items).toMatchObject([
        { userId: ids.direct, email: direct },
      ]);
    } finally {
      set("project_viewer");
    }
  });

  it("are for a group its candidates and those who can lead it", async () => {
    const member = {
      kind: "group_member",
      groupId: group.viewers,
    } as const;
    const found = await findPeople(actor("admin"), member, all);
    expect(sorted(found)).toEqual(EVERYBODY.filter((n) => n !== "twice"));
    expect(found!.items.every(({ email }) => email)).toBe(true);
    const lead = (groupId: string) =>
      find(actor("admin"), { kind: "group_lead", groupId });
    expect(await lead(group.editors)).toEqual(["both", "grouped", "twice"]);
    expect(await lead(group.stewards)).toEqual([]);
    for (const who of [actor("friend"), actor("noTotp"), agent("admin")]) {
      expect(await find(who, member)).toBeNull();
    }
  });

  it("are for pages, bases and apps those of their own lists", async () => {
    const of = async (who: Actor, scope: PeopleScope) =>
      sorted(await findPeople(who, scope, all));
    const share = { kind: "page_share", pageId: page.open } as const;
    expect(await of(actor("admin"), share)).toEqual(
      EVERYBODY.filter((n) => n !== "admin" && n !== "reader"),
    );
    expect(await of(actor("reader"), share)).toBeUndefined();
    expect(await of(agent("admin"), share)).toBeUndefined();
    expect(
      await of(actor("admin"), { kind: "page_editors", pageId: page.open }),
    ).toEqual(["admin", "head"]);
    const editors = { kind: "base_editors", baseId: place.base } as const;
    expect(await of(actor("head"), editors)).toEqual(["head"]);
    expect(await of(actor("admin"), editors)).toBeUndefined();
    const access = {
      kind: "app_access",
      baseId: place.base,
      appId: app.portal,
    } as const;
    expect(await of(actor("head"), access)).toEqual(
      EVERYBODY.filter((n) => n !== "user"),
    );
    expect(await of(actor("admin"), access)).toBeUndefined();
    const eyes = { kind: "app_eyes", appId: app.portal } as const;
    expect(await of(actor("head"), eyes)).toEqual(["twice", "user"]);
    expect((await of(actor("admin"), eyes)) ?? []).toEqual([]);
    expect(
      await of(actor("head"), { kind: "base_history", baseId: place.base }),
    ).toEqual([]);
    expect(
      await of(actor("admin"), { kind: "base_history", baseId: place.base }),
    ).toBeUndefined();
  });

  it("are for a handover all members, but nobody for a guest or a token", async () => {
    const scope = { kind: "handover", workspaceId: ws.own } as const;
    expect(sorted(await findPeople(actor("friend"), scope, all))).toEqual(
      EVERYBODY,
    );
    expect(await find(actor("guest"), scope)).toBeNull();
    expect(await find(agent("friend"), scope)).toBeNull();
    const inspection = { kind: "inspection", workspaceId: ws.own } as const;
    expect(await find(actor("friend"), inspection)).toBeNull();
  });

  it("are for a private channel the members who are not in it", async () => {
    const id = randomUUID();
    admin(`BEGIN;
INSERT INTO app.chat_channel (id, workspace_id, kind, name) VALUES ('${id}', '${ws.own}', 'private', 'Runde');
INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, manages, invited) VALUES
  ('${id}', '${ws.own}', '${ids.friend}', true, false), ('${id}', '${ws.own}', '${ids.guest}', true, true),
  ('${id}', '${ws.own}', '${ids.anna}', false, false);
COMMIT;`);
    const scope = {
      kind: "chat_channel",
      workspaceId: ws.own,
      channelId: id,
    } as const;
    expect(sorted(await findPeople(actor("friend"), scope, all))).toEqual(
      EVERYBODY.filter((n) => !["friend", "guest", "anna"].includes(n)),
    );
    for (const who of [actor("guest"), actor("anna"), agent("friend")]) {
      expect(await find(who, scope)).toBeNull();
    }
  });
});

describe("somebody who cannot be chosen", () => {
  it("is still read by the id, where the actor has it from", async () => {
    const scope = { kind: "viewers", at } as const;
    expect(await find(actor("owner"), scope, "locked")).toEqual([]);
    const asked = [ids.locked, ids.direct, ids.friend, ids.outsider, "x"];
    const checked = await checkPeople(actor("guest"), scope, asked);
    expect(checked.map(({ id }) => nameOf(id))).toEqual(["direct", "locked"]);
    expect(await checkPeople(actor("friend"), scope, asked)).toEqual([]);

    const known = await getPeople(actor("guest"), ws.own, asked);
    expect(known.map(({ name }) => name)).toEqual([
      "Konto direct",
      "Konto friend",
      "Konto locked",
      "Konto outsider",
    ]);
    expect(known.every(({ email }) => email === null)).toBe(true);
    expect(await getPeople(actor("outsider"), ws.own, asked)).toEqual([]);
  });

  it("is told apart from those who are found, as long as a task names them", async () => {
    const outside = (who: Name) => listOutsidePeople(actor(who), place.project);
    expect(await outside("direct")).toEqual([]);
    const tasks = (["locked", "direct"] as const).map((n) => {
      const id = randomUUID();
      admin(`BEGIN;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${place.project}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id)
  SELECT task_id, '${ws.own}'::uuid, 'Von ${n}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1), '${ids[n]}'::uuid FROM assigned;
COMMIT;`);
      return id;
    });
    expect(await outside("direct")).toEqual([
      { id: ids.locked, name: "Konto locked" },
    ]);
    expect(await outside("friend")).toBeNull();
    admin(`DELETE FROM app.task WHERE id IN ('${tasks.join("', '")}');`);
  });
});

describe("what somebody types", () => {
  const scope = { kind: "viewers", at } as const;
  const NAMES: Partial<Record<Name, string>> = {
    admin: "Jürgen Weiß",
    both: "José Ångström",
    direct: "Anna Schmidt",
    grouped: "Anna Schmidt",
    special: "Rolf Mueller",
    twice: "Hanna-Lena O’Brien",
  };
  const rename = (of: (n: Name) => string) =>
    admin(
      Object.keys(NAMES)
        .map(
          (n) =>
            `UPDATE app.auth_user SET name = '${of(n as Name)}' WHERE id = '${ids[n as Name]}';`,
        )
        .join("\n"),
    );
  beforeAll(() => {
    rename((n) => NAMES[n]!);
  });
  afterAll(() => {
    rename((n) => `Konto ${n}`);
  });
  const typed = (text: string) => find(actor("guest"), scope, text);

  it("counts without case and accents, and an umlaut in each of its spellings", async () => {
    for (const text of [
      "jürgen",
      "JURG",
      "juerg",
      "ju\u0308rg",
      "weiss",
      "WEIß",
    ]) {
      expect(await typed(text), text).toEqual(["admin"]);
    }
    for (const text of ["jose", "José", "angstr", "ångs jos"]) {
      expect(await typed(text), text).toEqual(["both"]);
    }
    for (const text of ["müll", "muell", "Mueller"]) {
      expect(await typed(text), text).toEqual(["special"]);
    }
  });

  it("has to match with every word, at its start before anywhere else", async () => {
    // A hyphen and an apostrophe start a word too.
    for (const text of ["lena", "brien h", "o'br", "Hanna-Lena O'Brien"]) {
      expect(await typed(text), text).toEqual(["twice"]);
    }
    expect(await typed("anna")).toEqual(
      ids.direct < ids.grouped
        ? ["direct", "grouped", "twice"]
        : ["grouped", "direct", "twice"],
    );
    expect(await typed("anna weiß")).toEqual([]);
    expect(await typed("%")).toEqual([]);
    expect(await typed("_")).toEqual([]);
    expect(await typed("\\")).toEqual([]);
  });

  it("tells two people of the same name apart by their groups, and finds them by these", async () => {
    const { items } = (await findPeople(actor("guest"), scope, {
      ...all,
      text: "Anna Schmidt",
    }))!;
    expect(
      Object.fromEntries(
        items.map(({ id, groups }) => [
          nameOf(id),
          groups.map(({ name }) => name),
        ]),
      ),
    ).toEqual({ direct: [], grouped: ["Bearbeitung"] });
    expect(await typed("schmidt bearb")).toEqual(["grouped"]);
  });

  it("is not needed: the own account first, then those chosen last, then by name", async () => {
    const recent = [ids.special, ids.friend, "x", ids.guest, ids.admin];
    const found = await findPeople(actor("guest"), scope, { ...all, recent });
    const names = people(found)!;
    expect(names.slice(0, 3)).toEqual(["guest", "special", "admin"]);
    expect(names.slice(5)).toEqual(["twice", "both", "owner"]);
    expect(names.slice(3, 5).sort()).toEqual(["direct", "grouped"]);
  });

  it("is found page by page, each person once and in the same order", async () => {
    const recent = [ids.special];
    for (const text of [undefined, "a"]) {
      const whole = await findPeople(actor("guest"), scope, {
        ...all,
        text,
        recent,
      });
      const parts: unknown[] = [];
      let after: PeopleCursor | null = null;
      do {
        const part: PeoplePage | null = await findPeople(
          actor("guest"),
          scope,
          { limit: 2, text, recent, after },
        );
        expect(part!.items.length).toBeLessThanOrEqual(2);
        parts.push(...part!.items);
        after = part!.next;
      } while (after);
      expect(parts).toEqual(whole!.items);
      expect(whole!.next).toBeNull();
    }
  });
});

describe("the list of the members", () => {
  const list = async (query: Partial<MembersQuery> = {}, n: Name = "admin") => {
    const found = await listMembers(signedIn(n), ws.own, { ...all, ...query });
    if (found.status !== "ok") throw new Error(found.status);
    return found;
  };
  const roleId = (key: string) => sql(`SELECT ${role(key)}`);
  const names = (found: Awaited<ReturnType<typeof list>>) =>
    found.members.map(({ userId }) => nameOf(userId)).sort();

  it("comes by name and page by page, with the number of all, also locked ones", async () => {
    const whole = await list();
    expect(names(whole)).toEqual([...EVERYBODY, "locked"].sort());
    expect(whole).toMatchObject({ total: EVERYBODY.length + 1, next: null });
    const first = await list({ limit: 5 });
    const second = await list({ limit: 5, after: first.next });
    expect([...first.members, ...second.members]).toEqual(
      whole.members.slice(0, 10),
    );
    expect([first.total, second.total]).toEqual([whole.total, whole.total]);
  });

  it("is narrowed down by text, role and group together", async () => {
    expect(names(await list({ text: "gues" }))).toEqual(["guest"]);
    expect(names(await list({ roleId: roleId("guest") }))).toEqual(
      ["fresh", "guest", "ofAnna", "ofHidden"].sort(),
    );
    expect(names(await list({ groupId: group.editors }))).toEqual(
      ["both", "grouped", "twice"].sort(),
    );
    // A role of the list is offered as a filter, also one that the acting account cannot give.
    const { allRoles, roles, members } = await list({ limit: 200 });
    const offered = allRoles.map(({ id }) => id);
    expect(offered).toEqual(
      expect.arrayContaining([
        ...members.map((member) => member.roleId),
        ...roles.map(({ id }) => id),
      ]),
    );
    const both = await list({
      groupId: group.editors,
      roleId: roleId("member"),
      text: "tw",
    });
    expect(both).toMatchObject({
      total: 1,
      members: [
        {
          userId: ids.twice,
          groups: [{ name: "Bearbeitung" }, { name: "Einsicht" }],
        },
      ],
    });
    for (const none of [
      { roleId: roleId("guest"), groupId: group.editors },
      { roleId: "x" },
      { text: "a\0" },
      { text: "outsider" },
    ]) {
      expect(await list(none)).toMatchObject({ members: [], total: 0 });
    }
  });

  it("finds by the address, and stays closed without the right", async () => {
    const mail = sql(
      `SELECT email FROM app.auth_user WHERE id = '${ids.locked}'`,
    );
    expect(names(await list({ text: mail }))).toEqual(["locked"]);
    expect(await listMembers(signedIn("friend"), ws.own, all)).toEqual({
      status: "forbidden",
    });
  });
});

describe("the API", () => {
  const PEOPLE = "/api/v1/workspaces/{workspaceId}/people";
  const call = (path: string, who: Name | "single", query = "") =>
    fetch(new URL(path.replace("{workspaceId}", ws.own) + query, baseUrl), {
      headers: {
        Authorization: `Bearer ${who === "single" ? single.token : tokens[who].token}`,
      },
    });
  type Answer = {
    data: Record<string, unknown>[];
    nextCursor: string | null;
  };
  const read = async (path: string, who: Name | "single", query = "") => {
    const response = await call(path, who, query);
    expect(response.status, `${path}${query}`).toBe(200);
    return (await response.json()) as Answer;
  };
  const found = ({ data }: Answer) =>
    data.map(({ id }) => nameOf(id as string)).sort();

  it("finds people as it is described, with all fields and page by page", async () => {
    const endpoint = endpoints.find(
      ({ method, path }) => method === "GET" && path === PEOPLE,
    )!;
    const schema = endpoint.responses[200] as z.ZodObject<{
      data: z.ZodArray<z.ZodObject>;
    }>;
    const fields = Object.keys(schema.shape.data.element.shape).join(",");
    const whole = await read(PEOPLE, "owner", `?limit=100&fields=${fields}`);
    // Nothing but what is described: the schema would take out the rest.
    expect(schema.parse(whole)).toEqual(whole);
    expect(found(whole)).toEqual(EVERYBODY);
    expect(whole.data.every(({ email }) => email === null)).toBe(true);
    const first = await read(PEOPLE, "owner", "?limit=7&fields=id");
    const rest = await read(
      PEOPLE,
      "owner",
      `?limit=100&fields=id&cursor=${first.nextCursor}`,
    );
    expect([...first.data, ...rest.data]).toEqual(
      whole.data.map(({ id }) => ({ id })),
    );
  });

  it("keeps the limits of the account and of the token", async () => {
    expect(found(await read(PEOPLE, "guest", "?limit=100"))).toEqual(
      IN_PROJECT,
    );
    expect(found(await read(PEOPLE, "single", "?limit=100"))).toEqual(
      IN_PROJECT,
    );
    expect(found(await read(PEOPLE, "guest", "?q=friend"))).toEqual([]);
    expect(found(await read(PEOPLE, "friend", "?q=FRIEN"))).toEqual(["friend"]);
    expect((await call(PEOPLE, "outsider")).status).toBe(404);
    for (const query of ["?q=a%00", `?q=${"a".repeat(201)}`, "?cursor=x"]) {
      expect((await call(PEOPLE, "owner", query)).status, query).toBe(400);
    }
  });

  it("searches the lists of members and of who can be mentioned", async () => {
    const inGroup = `/api/v1/workspaces/{workspaceId}/groups/${group.editors}/members`;
    expect(found(await read(inGroup, "owner", "?q=both"))).toEqual(["both"]);
    expect(found(await read(inGroup, "owner"))).toHaveLength(3);
    const members = `/api/v1/teamspaces/${place.teamspace}/members`;
    expect(found(await read(members, "owner", "?q=konto%20he"))).toEqual([
      "head",
    ]);
    expect(found(await read(members, "owner", "?q=pflege"))).toEqual(["head"]);
    // A token sees no address and finds nobody by it.
    expect(found(await read(members, "owner", "?q=buketz.test"))).toEqual([]);
    expect(
      found(await read(`/api/v1/bases/${place.base}/members`, "owner", "?q=x")),
    ).toEqual([]);
    const mentionable = `/api/v1/pages/${page.below}/mentionable`;
    expect(found(await read(mentionable, "guest", "?name=bearb"))).toEqual([
      "both",
      "grouped",
      "twice",
    ]);
    expect(found(await read(mentionable, "guest", "?name=friend"))).toEqual([]);
  });
});

describe("with 500 members", () => {
  const COUNT = 500;
  const project = randomUUID();
  const empty = randomUUID();
  let everybody: { id: string; name: string }[] = [];

  beforeAll(() => {
    // The first four letters of each last name are those of nobody else.
    admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${ws.large}', '${ids.owner}', ${role("owner")}), ('${ws.large}', '${ids.guest}', ${role("guest")});
INSERT INTO app.auth_user (id, name, email, email_verified)
  SELECT gen_random_uuid(),
         (ARRAY['Anna','Ben','Clara','David','Elif','Finn','Greta','Hüseyin','Ida','Jonas'])[1 + n % 10] || ' '
           || upper(substr('bdfgklmnprstwz', 1 + n % 14, 1)) || substr('aeiou', 1 + n / 14 % 5, 1)
           || substr('bdfgklmnprstwz', 1 + n / 70, 1) || 'er',
         ${manyEmail("n")}, true
    FROM generate_series(0, ${COUNT - 1}) n;
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${ws.large}', id, ${role("member")} FROM app.auth_user WHERE email LIKE ${manyEmail("'%'")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.large}', 'Alle'), ('${empty}', '${ws.large}', 'Leer');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${project}', '${ws.large}', 'project', id, ${role("project_editor")}
    FROM app.auth_user WHERE email LIKE ${manyEmail("'%'")};
${inPlace(project, ids.guest, role("project_viewer"))}
WITH added AS (
  INSERT INTO app.account_group (id, workspace_id, name)
    SELECT gen_random_uuid(), '${ws.large}', 'Gruppe ' || n FROM generate_series(0, 19) n RETURNING id, name)
INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  SELECT g.id, '${ws.large}', u.id FROM added g JOIN app.auth_user u
    ON u.email LIKE ${manyEmail("'%'")} AND 'Gruppe ' || (split_part(u.email, '-', 2)::integer % 20) = g.name;`);
    everybody = JSON.parse(
      sql(
        `SELECT json_agg(json_build_object('id', id, 'name', name)) FROM app.auth_user WHERE email LIKE ${manyEmail("'%'")}`,
      ),
    );
    expect(everybody).toHaveLength(COUNT);
  }, 120_000);

  const scopes: Record<string, PeopleScope> = {
    viewers: { kind: "viewers", at: { placeIds: [project] } },
    assignees: { kind: "assignees", at: { placeIds: [project] } },
    access: { kind: "place_access", placeId: empty },
  };

  it("finds everybody with four letters", async () => {
    await withSharedTransaction(actor("owner"), async () => {
      for (const { id, name } of everybody) {
        const text = name.split(" ")[1]!.slice(0, 4);
        const found = await findPeople(actor("owner"), scopes.viewers!, {
          text,
          limit: 5,
        });
        expect(
          found!.items.map((person) => person.id),
          name,
        ).toContain(id);
      }
    });
  }, 120_000);

  it("measures", async () => {
    const note = (text: string) => appendFileSync("measured.txt", `${text}\n`);
    const readsOf = (n: "owner" | "guest") => {
      const who = actor(n);
      return {
        search: (text?: string) =>
          findWorkspacePeople(who, ws.large, { limit: 20, text }),
        everywhere: (text = "") =>
          searchPeople(who, { text, filter: {}, limit: 25, counts: true }),
        viewers: (text?: string) =>
          findPeople(who, scopes.viewers!, { limit: 20, text }),
      } as Record<string, (text?: string) => Promise<unknown>>;
    };
    const measure = async (label: string) => {
      for (const n of ["owner", "guest"] as const) {
        await withSharedTransaction(actor(n), async () => {
          for (const [name, read] of Object.entries(readsOf(n))) {
            const times: number[] = [];
            for (let round = 0; round < 3; round++) {
              for (const text of [
                undefined,
                "a",
                "an",
                "ann bad",
                "gruppe 7",
              ]) {
                const start = performance.now();
                await read(text);
                times.push(performance.now() - start);
              }
            }
            const median = [...times].sort((a, b) => a - b)[times.length >> 1]!;
            note(
              `MEASURE ${label} ${n} ${name}: median ${Math.round(median)}; ${times.map(Math.round).join(" ")}`,
            );
          }
        });
      }
    };
    const tables = () =>
      note(
        `TABLES ${admin(`SELECT string_agg(format('%s live=%s real=%s mod=%s analyzed=%s', s.relname, s.n_live_tup, c.reltuples, s.n_mod_since_analyze, GREATEST(s.last_analyze, s.last_autoanalyze)), E'\n')
      FROM pg_stat_user_tables s JOIN pg_class c ON c.oid = s.relid WHERE s.schemaname = 'app' AND s.relname IN
      ('place','place_member','workspace_member','trashed_place','account_group_member','account_group','place_group','personal','role','role_permission','auth_user','project','api_token')`)}
now ${admin("SELECT now() || ' ' || (SELECT count(*) FROM app.place) || ' places, ' || (SELECT count(*) FROM app.trashed_place) || ' trashed, ' || (SELECT count(*) FROM app.workspace_member) || ' members'")}`,
      );
    const plans = async (label: string) => {
      admin(`LOAD 'auto_explain';
ALTER ROLE buketz_app SET session_preload_libraries = 'auto_explain';
ALTER ROLE buketz_app SET track_functions = 'all';
ALTER ROLE buketz_app SET auto_explain.log_min_duration = 1;
ALTER ROLE buketz_app SET auto_explain.log_analyze = on;
ALTER ROLE buketz_app SET auto_explain.log_buffers = on;
ALTER ROLE buketz_app SET auto_explain.log_nested_statements = on;`);
      const since = new Date().toISOString();
      await withSharedTransaction(actor("guest"), () =>
        readsOf("guest").everywhere!(undefined),
      );
      // The statistics of a session arrive a moment after it ended.
      await new Promise((done) => setTimeout(done, 1000));
      const calls =
        admin(`SELECT string_agg(format('%s calls=%s total=%s self=%s', f.funcname, f.calls, round(f.total_time::numeric), round(f.self_time::numeric)), E'\\n')
  FROM (SELECT * FROM pg_stat_user_functions ORDER BY total_time DESC LIMIT 14) f`);
      note(`CALLS ${label}\n${calls}`);
      admin(`ALTER ROLE buketz_app RESET session_preload_libraries; ALTER ROLE buketz_app RESET track_functions;
ALTER ROLE buketz_app RESET auto_explain.log_min_duration; ALTER ROLE buketz_app RESET auto_explain.log_analyze;
ALTER ROLE buketz_app RESET auto_explain.log_buffers; ALTER ROLE buketz_app RESET auto_explain.log_nested_statements;`);
      const logged = compose([
        "logs",
        "--no-log-prefix",
        "--since",
        since,
        "db",
      ]);
      const found = logged
        .split(/\n(?=\S*.*LOG: {2}duration: )/)
        .filter((it) => it.includes("duration: "))
        .map((it) => ({ ms: Number(/duration: ([\d.]+)/.exec(it)![1]), it }));
      note(`PLANS ${label}: ${found.length} statements of 1 ms and more`);
      const kinds = new Map<
        string,
        { count: number; ms: number; it: string }
      >();
      for (const { ms, it } of found) {
        const key = it
          .split("\n")
          .slice(1, 12)
          .join(" ")
          .replace(/\s+/g, " ")
          .slice(0, 200);
        const kind = kinds.get(key) ?? { count: 0, ms: 0, it };
        kinds.set(key, {
          count: kind.count + 1,
          ms: kind.ms + ms,
          it: kind.it,
        });
      }
      for (const { count, ms, it } of [...kinds.values()]
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 3)) {
        note(
          `PLAN ${label} ${count} times, ${Math.round(ms)} ms in all\n${it.replace(/^\s*Buffers: .*\n/gm, "").slice(0, 7000)}`,
        );
      }
    };
    tables();
    await measure("as it is");
    await measure("again");
    await plans("as it is");
    tables();
    admin("ANALYZE;");
    await measure("analyzed");
    await plans("analyzed");
    tables();
    const before = admin(
      "SELECT pg_get_functiondef('app.account_holds_where_seen(uuid, uuid[], text)'::regprocedure)",
    );
    admin(`CREATE OR REPLACE FUNCTION app.account_holds_where_seen(account uuid, places uuid[], perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places(account, perm) a
     WHERE a.place_id = ANY (places) AND app.has_place_permission(a.place_id, 'project.view'))
$$;`);
    await measure("one place at a time");
    admin(`${before};`);
  }, 600_000);
});
