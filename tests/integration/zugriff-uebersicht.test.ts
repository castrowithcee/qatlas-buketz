import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import {
  getAccessTotals,
  getMemberAccessCounts,
  getPersonAccess,
  getPlaceAccess,
  listAccessExternals,
  listAccessLinks,
  listAccessPeople,
  listAccessPlaces,
  type AccessCursor,
  type AccessPerson,
  type AccessWay,
} from "@/lib/access";
import { endpoints } from "@/lib/api/endpoints";
import type { Actor } from "@/lib/auth/actor";
import { appAddressPath, publicSharePath } from "@/lib/auth/routes";
import { sharePageWithAccount } from "@/lib/shares/manage";
import { getExternalAccess } from "@/lib/workspaces/external-access";
import { baseUrl, psqlSession } from "./stack";
import {
  actor,
  admin,
  agent,
  app,
  board,
  group,
  ids,
  inPlace,
  invited,
  link,
  manyEmail,
  nameOf,
  page,
  place,
  PRIVATE,
  role,
  SECRET,
  secretOf,
  setUp,
  single,
  sql,
  TEAM,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./zugriff-uebersicht-daten";

const asked = vi.hoisted(() => ({ queries: 0 }));
vi.mock("@/lib/db", async () => {
  const db = await import("./psql-db");
  const withActingAccount: typeof db.withActingAccount = (who, fn) =>
    db.withActingAccount(who, (client) =>
      fn(
        Object.assign(Object.create(client) as typeof client, {
          query: (text: string, values?: unknown[]) => {
            asked.queries += 1;
            return client.query(text, values);
          },
        }),
      ),
    );
  return { ...db, withActingAccount };
});

// Who has access to what, by person, by place, from outside and through public links, compared with the functions on
// which the checks are based. The admin sees the project and the teamspace, but neither the archive, the base nor the
// hidden project. Nobody learns of the personal area of anna.

type Page<T> = { status: string; items?: T[]; next?: AccessCursor | null };
type Entry<Result> = Result extends { items: (infer T)[] } ? T : never;
/** All entries in pages of four, and what the first page tells besides. */
async function all<R extends Page<unknown>>(
  read: (page: { limit: number; after: AccessCursor | null }) => Promise<R>,
) {
  const items: Entry<Extract<R, { status: "ok" }>>[] = [];
  const cursors: AccessCursor[] = [];
  let first: R | undefined;
  let after: AccessCursor | null = null;
  do {
    const answer: R = await read({ limit: 4, after });
    if (answer.status !== "ok") throw new Error(answer.status);
    first ??= answer;
    expect(answer.items!.length).toBeLessThanOrEqual(4);
    items.push(...(answer.items as typeof items));
    after = answer.next ?? null;
    if (after) cursors.push(after);
  } while (after);
  return { items, cursors, first: first as Extract<R, { status: "ok" }> };
}
const people = (who: Actor, search?: string) =>
  all((at) => listAccessPeople(who, ws.own, { ...at, search }));
const places = (who: Actor, search?: string) =>
  all((at) => listAccessPlaces(who, ws.own, { ...at, search }));
const externals = (who: Actor, search?: string) =>
  all((at) => listAccessExternals(who, ws.own, { ...at, search }));
const links = (who: Actor, search?: string) =>
  all((at) => listAccessLinks(who, ws.own, { ...at, search }));
const ofPerson = (who: Actor, n: Name) =>
  all((at) => getPersonAccess(who, ws.own, ids[n], at));
const toPlace = (who: Actor, id: string) =>
  all((at) => getPlaceAccess(who, ws.own, id, at));
async function totals(who: Actor) {
  const result = await getAccessTotals(who, ws.own);
  if (result.status !== "ok") throw new Error(result.status);
  return result.totals;
}
async function counts(who: Actor) {
  const result = await getMemberAccessCounts(who, ws.own, Object.values(ids));
  if (result.status !== "ok") throw new Error(result.status);
  return Object.fromEntries(result.counts);
}

const roles = { viewer: "", commenter: "", editor: "", manager: "" };
const way = (
  kind: AccessWay["kind"],
  roleName: string,
  through?: [id: string, name: string],
): AccessWay => ({
  kind,
  group: through ? { id: through[0], name: through[1] } : null,
  role: roleName,
});
const EDITORS: [string, string] = [group.editors, "Bearbeitung"];
const VIEWERS: [string, string] = [group.viewers, "Einsicht"];
const STEWARDS: [string, string] = [group.stewards, "Pflege"];
const MANAGERS: [string, string] = [group.managers, "Verwaltung"];
/** Name, role and ways of everything somebody has access to. */
const accessOf = async (who: Actor, n: Name) =>
  Object.fromEntries(
    (await ofPerson(who, n)).items.map(({ name, role, via, besides }) => [
      name,
      { role, via, besides },
    ]),
  );
const only = (value: AccessWay) => ({
  role: value.role,
  via: [value],
  besides: [],
});
const inOwn = Object.keys(ids).filter(
  (n) => n !== "outsider" && n !== "instance",
) as Name[];

/** Everything the overview tells somebody, with every cursor. */
async function everything(who: Actor) {
  return {
    people: await people(who),
    places: await places(who),
    externals: await externals(who),
    links: await links(who),
    totals: await totals(who),
    counts: await counts(who),
    persons: await Promise.all(inOwn.map((n) => ofPerson(who, n))),
    found: [
      await people(who, "Konto"),
      await places(who, "Privatsache"),
      await externals(who, "anna"),
      await links(who, "Privatsache"),
    ],
  };
}

beforeAll(() => {
  setUp();
  for (const key of Object.keys(roles) as (keyof typeof roles)[]) {
    roles[key] = sql(
      `SELECT name FROM app.role WHERE workspace_id IS NULL AND key = 'project_${key}'`,
    );
  }
});
afterAll(tearDown);

describe("the access of a person", () => {
  const owner = actor("owner");

  it("names the role and how it came about", async () => {
    expect(await accessOf(owner, "direct")).toEqual({
      Projekt: only(way("direct", roles.editor)),
      // Archived it can still be opened, in the trash not.
      Archiv: only(way("direct", roles.viewer)),
    });
    expect(await accessOf(owner, "grouped")).toEqual({
      Projekt: only(way("group", roles.editor, EDITORS)),
    });
    expect(await accessOf(owner, "both")).toEqual({
      Projekt: {
        role: roles.editor,
        via: [way("group", roles.editor, EDITORS)],
        besides: [way("direct", roles.viewer)],
      },
    });
    expect(await accessOf(owner, "special")).toEqual({
      Projekt: only(way("direct", "Prüfer")),
    });
    expect(await accessOf(owner, "locked")).toEqual({
      Projekt: only(way("direct", roles.editor)),
    });
    expect(await accessOf(owner, "friend")).toEqual({});
  });

  it("tells apart two groups and the lead of the responsible one, also when both give the same", async () => {
    expect(await accessOf(owner, "twice")).toEqual({
      Projekt: {
        role: roles.editor,
        via: [way("group", roles.editor, EDITORS)],
        besides: [way("group", roles.viewer, VIEWERS)],
      },
      Portal: only(way("group", "view", VIEWERS)),
    });
    expect(await accessOf(owner, "head")).toEqual({
      Handbuch: {
        role: roles.manager,
        via: [way("lead", roles.manager, STEWARDS)],
        besides: [way("group", roles.commenter, STEWARDS)],
      },
      Lager: {
        role: roles.manager,
        via: [
          way("group", roles.manager, MANAGERS),
          way("lead", roles.manager, MANAGERS),
        ],
        besides: [],
      },
      Ablauf: only(way("group", roles.editor, STEWARDS)),
    });
  });

  it("gives an owner every place of the team as manager", async () => {
    const all = await accessOf(owner, "owner");
    expect(Object.keys(all)).toEqual([
      "Archiv",
      SECRET,
      "Projekt",
      "Handbuch",
      "Lager",
    ]);
    for (const access of Object.values(all)) {
      expect(access).toEqual(only(way("owner", roles.manager)));
    }
  });

  it("names single pages and apps with where they lie, without deleted and unpublished ones", async () => {
    expect((await ofPerson(owner, "reader")).items).toEqual([
      expect.objectContaining({
        kind: "page",
        id: page.secret,
        place: { kind: "project", id: place.hidden, name: SECRET },
        subpages: false,
      }),
      {
        kind: "page",
        id: page.open,
        name: "Leitfaden",
        archived: false,
        place: { kind: "teamspace", id: place.teamspace, name: "Handbuch" },
        subpages: true,
        ...only(way("direct", roles.viewer)),
      },
    ]);
    const { items, first } = await ofPerson(owner, "user");
    expect(items).toEqual([
      {
        kind: "app",
        id: app.portal,
        name: "Portal",
        archived: false,
        place: { kind: "base", id: place.base, name: "Lager" },
        subpages: null,
        ...only(way("direct", "edit")),
      },
    ]);
    expect(first.person).toMatchObject({
      id: ids.user,
      placeCount: 0,
      appCount: 1,
      pageCount: 0,
    });
  });

  it("is what the checks say, for every account and every place", async () => {
    // As the owner, who sees every place of the team, and none in the trash.
    const allowed = (perm: string) =>
      psqlSession(
        "postgres",
        `SELECT set_config('buketz.acting_account', '${ids.owner}', false) \\g /dev/null
SELECT pl.id || ' ' || a FROM app.place pl CROSS JOIN LATERAL app.accounts_with_permission(pl.id, '${perm}') a
 WHERE pl.workspace_id = '${ws.own}';`,
      )
        .split("\n")
        .sort();
    const pairs = { person: [] as string[], place: [] as string[] };
    const managing = { person: [] as string[], place: [] as string[] };
    const numbers = (await people(owner)).items;
    expect(numbers.map(({ id }) => id).sort()).toEqual(
      inOwn.map((n) => ids[n]).sort(),
    );
    for (const n of inOwn) {
      const { items, first } = await ofPerson(owner, n);
      const inPlaces = items.filter(
        ({ kind }) => kind !== "app" && kind !== "page",
      );
      pairs.person.push(...inPlaces.map(({ id }) => `${id} ${ids[n]}`));
      managing.person.push(
        ...inPlaces
          .filter(({ role }) => role === roles.manager)
          .map(({ id }) => `${id} ${ids[n]}`),
      );
      const number = numbers.find(({ id }) => id === ids[n])!;
      expect(first.person).toEqual(number);
      expect(number.placeCount, n).toBe(inPlaces.length);
      expect(number.placeCount + number.appCount + number.pageCount, n).toBe(
        items.length,
      );
    }
    for (const key of TEAM) {
      const { items, first } = await toPlace(owner, place[key]);
      pairs.place.push(...items.map(({ id }) => `${place[key]} ${id}`));
      managing.place.push(
        ...items
          .filter(({ role }) => role === roles.manager)
          .map(({ id }) => `${place[key]} ${id}`),
      );
      expect(first.place.personCount, key).toBe(items.length);
    }
    expect(pairs.person.sort()).toEqual(allowed("project.view"));
    expect(pairs.place.sort()).toEqual(allowed("project.view"));
    expect(managing.person.sort()).toEqual(allowed("project.manage"));
    expect(managing.place.sort()).toEqual(allowed("project.manage"));
  });

  it("holds the pages and apps that the checks open without a place", async () => {
    for (const n of inOwn) {
      const { items } = await ofPerson(owner, n);
      const idsOf = (kind: string) =>
        items
          .filter((entry) => entry.kind === kind)
          .map(({ id }) => id)
          .sort();
      const shown = psqlSession(
        "postgres",
        `SELECT set_config('buketz.acting_account', '${ids[n]}', false) \\g /dev/null
SELECT 'page ' || s.page_id FROM app.account_shares('${ids[n]}') s
 WHERE s.page_id IN (SELECT r.page_id FROM app.account_shared_pages('${ids[n]}', 'project.view') r)
   AND s.page_id <> '${page.own}'
UNION
SELECT 'app ' || x.app_id FROM app.base_app a CROSS JOIN LATERAL app.app_access(a.id) x
 WHERE a.workspace_id = '${ws.own}' AND cardinality(x.grants) > 0;`,
      )
        .split("\n")
        .filter(Boolean)
        .sort();
      expect(
        [
          ...idsOf("app").map((id) => `app ${id}`),
          ...idsOf("page").map((id) => `page ${id}`),
        ],
        n,
      ).toEqual(shown);
    }
  });
});

describe("the access to a place", () => {
  const owner = actor("owner");

  it("names the strongest first, with ways, guests and groups", async () => {
    const { items, first } = await toPlace(owner, place.project);
    expect(items.map(({ id }) => nameOf(id))).toEqual([
      "owner",
      "both",
      "direct",
      "grouped",
      "locked",
      "twice",
      "special",
      "admin",
      "guest",
    ]);
    expect(items.find(({ id }) => id === ids.both)).toEqual({
      id: ids.both,
      name: "Konto both",
      agent: false,
      external: false,
      locked: false,
      role: roles.editor,
      via: [way("group", roles.editor, EDITORS)],
      besides: [way("direct", roles.viewer)],
    });
    expect(items.filter(({ external }) => external)).toMatchObject([
      { id: ids.guest },
    ]);
    expect(items.filter(({ locked }) => locked)).toMatchObject([
      { id: ids.locked },
    ]);
    expect(first.place).toEqual({
      kind: "project",
      id: place.project,
      name: "Projekt",
      archived: false,
      base: null,
      personCount: 9,
      guestCount: 1,
      agentCount: 0,
      public: false,
      canManage: true,
    });
    expect(first.groups).toEqual([
      {
        id: group.editors,
        name: "Bearbeitung",
        role: roles.editor,
        responsible: false,
        memberCount: 3,
      },
      {
        id: group.viewers,
        name: "Einsicht",
        role: roles.viewer,
        responsible: false,
        memberCount: 1,
      },
    ]);
  });

  it("lists the places and the apps with access of their own", async () => {
    const { items, first } = await places(owner);
    expect(
      items.map(({ kind, name, archived, public: open, personCount }) => [
        kind,
        name,
        archived,
        open,
        personCount,
      ]),
    ).toEqual([
      ["project", "Archiv", true, false, 2],
      ["project", SECRET, false, false, 2],
      ["project", "Projekt", false, false, 9],
      ["teamspace", "Handbuch", false, true, 3],
      ["base", "Lager", false, false, 2],
      // Nobody has access of its own to the other published one, which is only in the base.
      ["app", "Portal", false, true, 2],
    ]);
    expect(first).toMatchObject({ total: 6, hiddenPlaces: 0 });
    expect(items.at(-1)!.base).toEqual({ id: place.base, name: "Lager" });
    const portal = await toPlace(owner, app.portal);
    expect(portal.items.map(({ id, role }) => [nameOf(id), role])).toEqual([
      ["user", "edit"],
      ["twice", "view"],
    ]);
    expect(portal.first.groups).toMatchObject([
      { id: group.viewers, role: "view" },
    ]);
    for (const id of [
      place.deleted,
      place.area,
      place.own,
      place.foreign,
      app.draft,
      app.gone,
      app.plain,
      randomUUID(),
      "x",
    ]) {
      expect(
        await getPlaceAccess(owner, ws.own, id, { limit: 5, after: null }),
        id,
      ).toEqual({ status: "not_found" });
    }
  });

  it("finds by a part of the name, in any case", async () => {
    expect((await places(owner, "RO")).items.map(({ name }) => name)).toEqual([
      "Projekt",
    ]);
    expect((await people(owner, "GROUP")).items).toMatchObject([
      { id: ids.grouped },
    ]);
    // By the address as well, but not for a token.
    expect((await people(owner, "fresh-zugriff")).items).toMatchObject([
      { id: ids.fresh, email: expect.stringContaining("fresh-zugriff") },
    ]);
    expect((await people(agent("owner"), "fresh-zugriff")).items).toEqual([]);
    expect((await people(agent("owner"), "konto fresh")).items).toMatchObject([
      { id: ids.fresh, email: null },
    ]);
    expect((await links(owner, "SKI")).items).toMatchObject([
      { id: link.board },
    ]);
    // Taken as it is, not as a pattern.
    expect((await people(owner, "%")).first).toMatchObject({
      items: [],
      total: 0,
    });
    expect((await people(owner, "  ")).items).toHaveLength(inOwn.length);
  });
});

describe("access from outside", () => {
  it("names guests and open invitations, as many as the overview counts", async () => {
    for (const who of [actor("owner"), actor("admin")]) {
      const { items, first } = await externals(who);
      expect(
        items.map(({ kind, id }) =>
          kind === "account" ? nameOf(id) : [kind, id],
        ),
      ).toEqual([
        "fresh",
        "guest",
        "ofAnna",
        "ofHidden",
        ["invitation", invited.app],
        ["invitation", invited.member],
        ["invitation", invited.open],
      ]);
      const overview = await getExternalAccess(who, ws.own);
      if (overview.status !== "ok") throw new Error(overview.status);
      const { externalAccounts, openInvitations, publicLinks } =
        overview.access;
      expect(first).toMatchObject({
        total: externalAccounts,
        invitations: openInvitations,
      });
      const shown = await links(who);
      expect(
        shown.items.map(({ id, kind, name }) => ({ id, kind, name })),
      ).toEqual(publicLinks);
      expect(await totals(who)).toMatchObject({
        people: inOwn.length,
        externals: externalAccounts,
        invitations: openInvitations,
        links: publicLinks.length,
      });
      expect(shown.first.total).toBe(publicLinks.length);
    }
  });

  it("tells a token neither an address nor by the cursor", async () => {
    const { items, cursors } = await externals(agent("owner"));
    expect(items).toHaveLength(7);
    expect(JSON.stringify([items, cursors])).not.toContain("@");
  });

  it("names the links with where they lead, and their address only to a person who manages the place", async () => {
    const shown = async (who: Actor) =>
      Object.fromEntries(
        (await links(who)).items.map(({ id, path }) => [id, path]),
      );
    expect(await shown(actor("owner"))).toEqual({
      [link.teamspace]: publicSharePath(secretOf.teamspace),
      [link.page]: publicSharePath(secretOf.page),
      [link.secret]: expect.stringMatching(/^\/s\//),
      [app.portal]: appAddressPath(app.portal),
      // Nobody can read the secret again.
      [link.board]: null,
    });
    // Manages the teamspace, but only reads the project.
    expect(await shown(actor("admin"))).toEqual({
      [link.teamspace]: publicSharePath(secretOf.teamspace),
      [link.page]: null,
      [link.board]: null,
    });
    for (const n of ["owner", "admin"] as const) {
      const byToken = await links(agent(n));
      expect(byToken.items.map(({ path }) => path)).toEqual(
        byToken.items.map(() => null),
      );
      expect(JSON.stringify(byToken)).not.toContain(secretOf.teamspace);
    }
    const { items } = await links(actor("owner"));
    expect(items.find(({ id }) => id === link.board)).toMatchObject({
      kind: "board",
      targetId: board,
      name: "Skizze",
      place: { kind: "project", id: place.project, name: "Projekt" },
      createdOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      expiresAt: expect.any(String),
      mayDraw: true,
      pageCount: null,
    });
    expect(items.find(({ id }) => id === link.teamspace)).toMatchObject({
      targetId: place.teamspace,
      pageCount: 1,
      expiresAt: null,
    });
    expect(items.find(({ id }) => id === link.page)).toMatchObject({
      targetId: page.below,
    });
    expect(items.find(({ id }) => id === app.portal)).toMatchObject({
      targetId: app.portal,
      place: { id: place.base },
    });
  });

  it("leaves out links that rest", async () => {
    const set = (column: string, value: boolean) =>
      admin(
        `UPDATE app.workspace_setting SET ${column} = ${value} WHERE workspace_id = '${ws.own}';`,
      );
    const kinds = async () =>
      (await links(actor("owner"))).items.map(({ kind }) => kind).sort();
    expect(await kinds()).toEqual([
      "app",
      "board",
      "page",
      "page",
      "teamspace",
    ]);
    set("public_shares", false);
    expect(await kinds()).toEqual(["app", "board"]);
    set("public_apps", false);
    set("board_guests", false);
    expect((await links(actor("owner"))).first).toMatchObject({
      items: [],
      total: 0,
    });
    expect(
      (await places(actor("owner"))).items.filter((entry) => entry.public),
    ).toEqual([]);
    for (const column of ["public_shares", "public_apps", "board_guests"]) {
      set(column, true);
    }
  });
});

describe("what somebody does not see", () => {
  it("is a number of places at most, also in the search", async () => {
    const who = actor("admin");
    const { items, first } = await places(who);
    expect(items.map(({ name }) => name)).toEqual(["Projekt", "Handbuch"]);
    expect(first).toMatchObject({ total: 2, hiddenPlaces: 3 });
    expect(items.map(({ canManage }) => canManage)).toEqual([false, true]);
    expect(
      (await places(agent("admin"))).items.map(({ canManage }) => canManage),
    ).toEqual([false, false]);
    // Whether something hidden matches cannot be told apart from nothing.
    const nothing = (await places(who, "gibt es nicht")).first;
    expect(nothing).toEqual({
      status: "ok",
      items: [],
      next: null,
      total: 0,
      hiddenPlaces: 3,
    });
    for (const search of ["Geheim", SECRET, "Archiv", "Portal"]) {
      expect((await places(who, search)).first, search).toEqual(nothing);
      expect((await links(who, SECRET)).first).toMatchObject({
        items: [],
        total: 0,
      });
    }
    expect(
      await getPlaceAccess(who, ws.own, place.hidden, {
        limit: 5,
        after: null,
      }),
    ).toEqual({ status: "not_found" });
    expect(
      await getPlaceAccess(who, ws.own, app.portal, { limit: 5, after: null }),
    ).toEqual({ status: "not_found" });
  });

  it("is missing at people and links, in every number and way too", async () => {
    const told = await everything(actor("admin"));
    const text = JSON.stringify(told);
    for (const secret of [
      SECRET,
      place.hidden,
      place.archived,
      place.base,
      page.secret,
      app.portal,
      link.secret,
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(told.people.first.hidesPlaces).toBe(true);
    expect(told.links.first.hidesPlaces).toBe(true);
    expect((await people(actor("owner"))).first.hidesPlaces).toBe(false);
    // The base in which the group makes it manager is hidden, and so is the archive.
    expect(await accessOf(actor("admin"), "head")).toEqual({
      Handbuch: expect.anything(),
      Ablauf: expect.anything(),
    });
    expect(told.counts[ids.direct]).toEqual({
      placeCount: 1,
      appCount: 0,
      pageCount: 0,
    });
    expect(told.counts[ids.reader]).toEqual({
      placeCount: 0,
      appCount: 0,
      pageCount: 1,
    });
    expect(told.counts).not.toHaveProperty(ids.user);
    // The same numbers as in the list of the people.
    for (const { id, placeCount, appCount, pageCount } of told.people.items) {
      expect(
        told.counts[id] ?? { placeCount: 0, appCount: 0, pageCount: 0 },
      ).toEqual({ placeCount, appCount, pageCount });
    }
  });

  it("looks for a guest as if there were nothing", async () => {
    /** All that is told of one, without who it is. */
    const guest = async (who: Actor, n: Name) => {
      const {
        first: { person, ...more },
      } = await ofPerson(who, n);
      const listed = (await externals(who, `Konto ${n}`)).first;
      const known = (item: AccessPerson) => ({
        ...item,
        id: "",
        name: "",
        email: "",
      });
      return {
        ...more,
        person: known(person),
        listed: {
          ...listed,
          items: listed.items.map((item) => known(item as AccessPerson)),
        },
      };
    };
    const fresh = await guest(actor("admin"), "fresh");
    expect(fresh).toMatchObject({
      items: [],
      next: null,
      person: { placeCount: 0, appCount: 0, pageCount: 0, external: true },
      listed: { total: 1, invitations: 0 },
    });
    expect(await guest(actor("admin"), "ofAnna")).toEqual(fresh);
    expect(await guest(actor("admin"), "ofHidden")).toEqual(fresh);
    const forOwner = await guest(actor("owner"), "fresh");
    expect(forOwner).toMatchObject({ items: [], hidesPlaces: false });
    expect(await guest(actor("owner"), "ofAnna")).toEqual(forOwner);
    // An owner sees the place that is hidden from the admin.
    expect((await ofPerson(actor("owner"), "ofHidden")).items).toMatchObject([
      { id: place.hidden },
    ]);
  });
});

describe("personal areas", () => {
  it("appear nowhere, not for their own members either", async () => {
    for (const who of [actor("owner"), actor("admin")]) {
      const text = JSON.stringify(await everything(who));
      for (const secret of [PRIVATE, place.area, place.own, page.own]) {
        expect(text).not.toContain(secret);
      }
    }
    // Anna manages members herself for a while.
    const be = (key: string) =>
      admin(
        `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.anna}';`,
      );
    be("admin");
    const told = await everything(actor("anna"));
    be("member");
    expect(JSON.stringify(told)).not.toContain(PRIVATE);
    expect(told.totals).toMatchObject({ places: 0, hiddenPlaces: 5, links: 0 });
  });

  it("change nothing when somebody is invited or a page is shared from there", async () => {
    const look = async () => [
      await everything(actor("owner")),
      await everything(actor("admin")),
      await everything(agent("owner")),
    ];
    const before = await look();
    for (const n of ["guest", "fresh", "friend"] as const) {
      const shared = await sharePageWithAccount(
        actor("anna"),
        page.own,
        ids[n],
        {
          roleId: sql(`SELECT ${role("project_viewer")}`),
          subpages: true,
        },
      );
      expect(shared.status).toBe("shared");
      admin(`${inPlace(place.area, ids[n], role("project_viewer"))}
${inPlace(place.own, ids[n], role("project_editor"))}`);
    }
    expect(await look()).toEqual(before);
  });
});

describe("the permission", () => {
  const at = { limit: 5, after: null };
  const reads: Record<string, (who: Actor) => Promise<{ status: string }>> = {
    people: (who) => listAccessPeople(who, ws.own, at),
    person: (who) => getPersonAccess(who, ws.own, ids.direct, at),
    places: (who) => listAccessPlaces(who, ws.own, at),
    place: (who) => getPlaceAccess(who, ws.own, place.project, at),
    externals: (who) => listAccessExternals(who, ws.own, at),
    links: (who) => listAccessLinks(who, ws.own, at),
    totals: (who) => getAccessTotals(who, ws.own),
    counts: (who) => getMemberAccessCounts(who, ws.own, [ids.direct]),
  };

  it("is that to manage members, with a second factor", async () => {
    const refused = {
      direct: "forbidden",
      head: "forbidden",
      guest: "forbidden",
      noTotp: "totp_required",
      outsider: "not_found",
      instance: "not_found",
    } as const;
    for (const [name, read] of Object.entries(reads)) {
      expect((await read(actor("admin"))).status, name).toBe("ok");
      for (const [n, status] of Object.entries(refused)) {
        expect(await read(actor(n as Name)), `${name} ${n}`).toEqual({
          status,
        });
      }
      expect(
        await read({ accountId: ids.owner, tokenId: single.id }),
        name,
      ).toEqual({ status: "forbidden" });
    }
    // Members of other workspaces are none here, and places neither.
    expect(
      await getPersonAccess(actor("owner"), ws.own, ids.outsider, at),
    ).toEqual({ status: "not_found" });
    expect(
      await getPersonAccess(actor("outsider"), ws.other, ids.direct, at),
    ).toEqual({ status: "not_found" });
  });

  it("is asked for by the database too, which keeps the parts to itself", () => {
    const as = (n: Name | null, statement: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${n ? ids[n] : ""}', true) \\g /dev/null
${statement};
ROLLBACK;`,
      );
    const none = "NULL, NULL, NULL";
    const calls = [
      `read_access_people('${ws.own}', false, NULL, NULL, 5, ${none})`,
      `read_access_of_person('${ws.own}', '${ids.direct}', 5, ${none})`,
      `read_access_places('${ws.own}', NULL, NULL, 5, ${none})`,
      `read_access_to_place('${ws.own}', '${place.project}', 5, ${none})`,
      `read_access_links('${ws.own}', NULL, 5, NULL, NULL)`,
      `read_access_counts('${ws.own}', ARRAY['${ids.direct}']::uuid[])`,
    ];
    for (const call of calls) {
      expect(as("owner", `SELECT app.${call}`), call).not.toContain("ERROR");
      for (const n of [
        "direct",
        "noTotp",
        "outsider",
        "instance",
        null,
      ] as const) {
        expect(as(n, `SELECT app.${call}`), `${n} ${call}`).toContain(
          "may not review access",
        );
      }
    }
    const some = `ARRAY['${ids.direct}']::uuid[], ARRAY['${place.project}']::uuid[]`;
    for (const part of [
      `access_ways(${some})`,
      `access_counts(${some})`,
      `access_entries(${some})`,
      `place_names(ARRAY['${place.project}']::uuid[])`,
      `open_apps(ARRAY['${place.base}']::uuid[])`,
      `reviewed_places('${ws.own}')`,
      `hidden_place_count('${ws.own}', '{}')`,
      `external_accounts('${ws.own}')`,
      `open_invitations('${ws.own}')`,
    ]) {
      expect(as("owner", `SELECT * FROM app.${part}`), part).toContain(
        "permission denied",
      );
    }
    // Asked for directly, a place that the account does not see has nobody.
    expect(
      as(
        "admin",
        `SELECT app.read_access_to_place('${ws.own}', '${place.hidden}', 5, ${none})`,
      ),
    ).toContain('{"items": [], "groups": []}');
  });
});

describe("the API", () => {
  const root = "/api/v1/workspaces/{workspaceId}/access";
  const paths = [
    `${root}/people`,
    `${root}/people/{accountId}`,
    `${root}/places`,
    `${root}/places/{placeId}`,
    `${root}/externals`,
    `${root}/public-links`,
  ];
  const call = (path: string, token: string, query = "") =>
    fetch(
      new URL(
        path
          .replace("{workspaceId}", ws.own)
          .replace("{accountId}", ids.direct)
          .replace("{placeId}", place.project) + query,
        baseUrl,
      ),
      { headers: { Authorization: `Bearer ${token}` } },
    );
  type Answer = {
    data: Record<string, unknown>[];
    nextCursor: string | null;
    total?: number;
  };

  it("answers a token as it is described, with all fields and page by page", async () => {
    for (const path of paths) {
      const endpoint = endpoints.find(
        (it) => it.method === "GET" && it.path === path,
      )!;
      const schema = endpoint.responses[200] as z.ZodObject<{
        data: z.ZodArray<z.ZodObject>;
      }>;
      const fields = Object.keys(schema.shape.data.element.shape);
      const read = async (query: string) => {
        const response = await call(path, tokens.owner.token, query);
        expect(response.status, path).toBe(200);
        const answer = (await response.json()) as Answer;
        // Nothing but what is described: the schema would take out the rest.
        expect(schema.parse(answer), path).toEqual(answer);
        return answer;
      };
      const whole = await read(`?limit=100&fields=${fields.join(",")}`);
      expect(whole.nextCursor).toBeNull();
      expect(whole.data).not.toHaveLength(0);
      const seen: unknown[] = [];
      let cursor: string | null = null;
      do {
        const part: Answer = await read(
          `?limit=2&fields=id${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        );
        seen.push(...part.data);
        cursor = part.nextCursor;
      } while (cursor);
      expect(seen, path).toEqual(whole.data.map(({ id }) => ({ id })));
      if (whole.total !== undefined && !path.endsWith("/externals")) {
        expect(whole.total).toBe(whole.data.length);
      }
      expect(JSON.stringify(whole)).not.toMatch(/@|"sort"/);
      expect(JSON.stringify(whole)).not.toContain(PRIVATE);
    }
  });

  it("says no like the operations", async () => {
    for (const path of paths) {
      for (const [token, status, code] of [
        [tokens.direct.token, 403, "forbidden"],
        [tokens.grouped.token, 403, "forbidden"],
        [tokens.guest.token, 403, "forbidden"],
        [tokens.noTotp.token, 403, "totp_required"],
        [single.token, 403, "forbidden"],
        [tokens.outsider.token, 404, "not_found"],
        [tokens.instance.token, 404, "not_found"],
      ] as const) {
        const response = await call(path, token);
        expect(response.status, path).toBe(status);
        const { error } = (await response.json()) as {
          error: { code: string };
        };
        expect(error.code, path).toBe(code);
      }
    }
  });

  it("searches and refuses what is no search", async () => {
    const path = `${root}/places`;
    const found = await call(path, tokens.admin.token, "?q=geheim");
    expect(await found.json()).toEqual({
      data: [],
      nextCursor: null,
      total: 0,
      hiddenPlaces: 3,
    });
    for (const query of ["?q=%00", `?q=${"x".repeat(201)}`, "?cursor=x"]) {
      expect((await call(path, tokens.admin.token, query)).status, query).toBe(
        400,
      );
    }
  });
});

describe("a large workspace", () => {
  const MANY = 1000;

  beforeAll(() => {
    // Everybody is in one of ten groups, each with a role in a hundred places, and in a place of its own. Without the
    // triggers, which would record what every single member gets.
    admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${ws.large}', '${ids.owner}', ${role("owner")});
INSERT INTO app.auth_user (id, name, email, email_verified)
  SELECT gen_random_uuid(), 'Person ' || lpad(n::text, 4, '0'), ${manyEmail("n")}, true FROM generate_series(1, ${MANY}) n;
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${ws.large}', id, ${role("member")} FROM app.auth_user WHERE email LIKE ${manyEmail("'%'")};
INSERT INTO app.project (id, workspace_id, name)
  SELECT gen_random_uuid(), '${ws.large}', 'Projekt ' || lpad(n::text, 4, '0') FROM generate_series(1, ${MANY}) n;
WITH added AS (
  INSERT INTO app.account_group (id, workspace_id, name)
    SELECT gen_random_uuid(), '${ws.large}', 'Gruppe ' || n FROM generate_series(1, 10) n RETURNING id, name)
INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  SELECT g.id, '${ws.large}', u.id FROM added g JOIN app.auth_user u
    ON u.email LIKE ${manyEmail("'%'")} AND 'Gruppe ' || (right(u.name, 4)::integer % 10 + 1) = g.name;
SET session_replication_role = replica;
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  SELECT p.id, '${ws.large}', 'project', g.id, ${role("project_viewer")}
    FROM app.project p JOIN app.account_group g ON g.workspace_id = p.workspace_id
     AND 'Gruppe ' || (right(p.name, 4)::integer % 10 + 1) = g.name
   WHERE p.workspace_id = '${ws.large}';
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, '${ws.large}', 'project', u.id, ${role("project_editor")}
    FROM app.project p JOIN app.auth_user u ON u.email LIKE ${manyEmail("'%'")} AND right(u.name, 4) = right(p.name, 4)
   WHERE p.workspace_id = '${ws.large}';
-- As after many places came at once: the statistics still know of none.
SELECT pg_restore_relation_stats('schemaname', 'app', 'relname', 'place', 'relpages', 1, 'reltuples', 0::real);`);
  });
  afterAll(() => {
    admin("ANALYZE app.place;");
  });

  it("takes as many queries for a hundred entries as for one, and little time", async () => {
    const who = actor("owner");
    const measured = async (read: () => Promise<unknown>) => {
      asked.queries = 0;
      const start = performance.now();
      await read();
      expect(performance.now() - start).toBeLessThan(5_000);
      return asked.queries;
    };
    const first = await listAccessPlaces(who, ws.large, {
      limit: 1,
      after: null,
    });
    if (first.status !== "ok") throw new Error(first.status);
    const lists: ((limit: number) => Promise<unknown>)[] = [
      (limit) => listAccessPeople(who, ws.large, { limit, after: null }),
      (limit) => listAccessPlaces(who, ws.large, { limit, after: null }),
      (limit) => listAccessExternals(who, ws.large, { limit, after: null }),
      (limit) => listAccessLinks(who, ws.large, { limit, after: null }),
      (limit) =>
        getPersonAccess(who, ws.large, ids.owner, { limit, after: null }),
      (limit) =>
        getPlaceAccess(who, ws.large, first.items[0]!.id, {
          limit,
          after: null,
        }),
    ];
    for (const list of lists) {
      const single = await measured(() => list(1));
      expect(await measured(() => list(100))).toBe(single);
    }
    const listed = await listAccessPeople(who, ws.large, {
      limit: 100,
      after: null,
    });
    if (listed.status !== "ok") throw new Error(listed.status);
    expect(listed.total).toBe(MANY + 1);
    const shown = listed.items.map(({ id }) => id);
    let counted: Awaited<ReturnType<typeof getMemberAccessCounts>> | undefined;
    await measured(async () => {
      counted = await getMemberAccessCounts(who, ws.large, [
        ...shown,
        ids.outsider,
      ]);
    });
    if (counted?.status !== "ok") throw new Error("no counts");
    expect([...counted.counts.keys()].sort()).toEqual(shown.sort());
    // The own one is among those of the group.
    expect(listed.items.at(-1)!.placeCount).toBe(MANY / 10);
    expect(first).toMatchObject({ total: MANY, hiddenPlaces: 0 });
    expect(first.items[0]).toMatchObject({ personCount: MANY / 10 + 1 });
  });
});
