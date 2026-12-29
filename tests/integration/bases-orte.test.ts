import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  addBaseMember,
  changeBase,
  changeBaseMemberRole,
  changeBaseTable,
  createBase,
  createBaseTable,
  duplicateBaseTable,
  findBaseCandidate,
  getBase,
  getBaseTable,
  listBasesPage,
  listBaseTables,
  removeBaseMember,
} from "@/lib/bases";
import {
  addPlaceGroup,
  listNewPlaceGroups,
  listPlaceGroups,
} from "@/lib/groups";
import { getPlaceMemberSummary, listPlaceMembersPage } from "@/lib/places";
import { getProject } from "@/lib/projects";
import { listChanges } from "@/lib/sync";
import { getTeamspace } from "@/lib/teamspaces";
import { getActingToken, listScopeOptions } from "@/lib/tokens";
import { psql, psqlSession } from "./stack";

// Bases: the third kind of place, with their tables. The operations run against the runtime role
// through psql-db.ts, what the database does by itself with SQL. Everything belongs to accounts and
// workspaces of this run and is removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
  }),
}));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // member of the workspace, creates the bases
  "reader", // member, viewer of the main base
  "plain", // member without a role in any base
  "joiner", // member, comes and goes in the tests
  "head", // member, leads the team
  "anna", // member of the team
  "owner", // of the workspace, member of no place
  "admin", // of the workspace, member of no place
  "guest", // of the workspace, may not create anything
  "onlyBases", // own role with bases.create alone
  "onlyTeamspaces", // own role with teamspaces.create alone
  "outsider", // admin of another workspace, manager of a base there
  "instance", // instance admin without any membership
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const main = randomUUID(); // manager and reader
const second = randomUUID(); // manager alone
const abroad = randomUUID(); // in the other workspace
const teamspace = randomUUID(); // manager alone
const tables = { main: randomUUID(), second: randomUUID() };
const team = randomUUID();
const customRoles = { bases: randomUUID(), teamspaces: randomUUID() };
// All of the manager, who reaches everything of the own workspace.
const tokens = {
  whole: randomUUID(),
  main: randomUUID(),
  second: randomUUID(),
  teamspace: randomUUID(),
  elsewhere: randomUUID(),
};
const roles = { viewer: "", editor: "", manager: "" };

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const attempt = (text: string) => psqlSession("postgres", text);
const admin = (text: string) =>
  expect(attempt(text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const agent = (token: keyof typeof tokens): Actor => ({
  accountId: ids.manager,
  tokenId: tokens[token],
});
const baseRow = (id: string, workspace: string, name: string) =>
  `INSERT INTO app.base (id, workspace_id, name) VALUES ('${id}', '${workspace}', '${name}');`;
const tableRow = (id: string, workspace: string, base: string, name = "T") =>
  `INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${id}', '${workspace}', '${base}', '${name}', 1);`;
const placeMember = (
  place: string,
  workspace: string,
  kind: string,
  n: Name,
  key: string,
) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(key)});`;

/** One transaction of the runtime role for the account, rolled back at the end. */
const acting = (n: Name, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statements}
ROLLBACK;`,
  );

/** The base with its members and tables, to show that a refusal changed nothing. */
const state = (id = main) =>
  sql(
    `SELECT b::text || (SELECT string_agg(m::text, ';' ORDER BY user_id) FROM app.place_member m WHERE place_id = b.id)
         || COALESCE((SELECT string_agg(t::text, ';' ORDER BY id) FROM app.base_table t WHERE base_id = b.id), '')
       FROM app.base b WHERE id = '${id}'`,
  );

const make = async (name: string, who = actor("manager")) => {
  const result = await createBase(who, ws.own, { name: `${name} ${run}` });
  if (result.status !== "created") throw new Error(result.status);
  return result.base;
};
const makeTable = async (base: string, name: string, description?: string) => {
  const result = await createBaseTable(actor("manager"), base, {
    name,
    description,
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.table;
};
const visible = async (
  who: Actor,
  filter: { archived?: boolean; groupId?: string } = {},
) =>
  (await listBasesPage(who, ws.own, {
    archived: false,
    limit: 100,
    after: null,
    ...filter,
  }))!.items.map(({ id }) => id);
const tableNames = async (base: string) =>
  (await getBase(actor("manager"), base))!.tables.map(({ name }) => name);

/** Members of the own workspace, and the others, all without a way into the main base. */
const inside = ["plain", "admin", "guest"] as const;
const without = [...inside, "outsider", "instance"] as const;

beforeAll(() => {
  const member = (workspace: string, n: Name, roleSql: string) =>
    `('${workspace}', '${ids[n]}', ${roleSql})`;
  const token = (
    name: keyof typeof tokens,
    workspaces: string,
    places: string,
  ) =>
    `('${tokens[name]}', '${ids.manager}', '${name} ${run}', 'bases-${name}-${run}', 'x', ${workspaces}, ${places})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n.toLowerCase()}-bases-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Bases 1 ${run}'), ('${ws.other}', 'Bases 2 ${run}');
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES
  ('${customRoles.bases}', '${ws.own}', 'bases_${run}', 'Nur Bases', 'workspace'),
  ('${customRoles.teamspaces}', '${ws.own}', 'teamspaces_${run}', 'Nur Teamspaces', 'workspace');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${customRoles.bases}', 'bases.create'), ('${customRoles.teamspaces}', 'teamspaces.create');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "reader", "plain", "joiner", "head", "anna"] as const).map(
      (n) => member(ws.own, n, role("member")),
    ),
    ...(["owner", "admin", "guest"] as const).map((n) =>
      member(ws.own, n, role(n)),
    ),
    member(ws.own, "onlyBases", `'${customRoles.bases}'`),
    member(ws.own, "onlyTeamspaces", `'${customRoles.teamspaces}'`),
    member(ws.other, "outsider", role("admin")),
  ].join(",")};
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${team}', '${ws.own}', 'Team ${run}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES
  ('${team}', '${ws.own}', '${ids.manager}', false), ('${team}', '${ws.own}', '${ids.head}', true), ('${team}', '${ws.own}', '${ids.anna}', false);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Wissen ${run}');
${placeMember(teamspace, ws.own, "teamspace", "manager", "project_manager")}
${baseRow(main, ws.own, `Lager ${run}`)}
${baseRow(second, ws.own, `Verkauf ${run}`)}
${baseRow(abroad, ws.other, `Fremd ${run}`)}
${placeMember(main, ws.own, "base", "manager", "project_manager")}
${placeMember(main, ws.own, "base", "reader", "project_viewer")}
${placeMember(second, ws.own, "base", "manager", "project_manager")}
${placeMember(abroad, ws.other, "base", "outsider", "project_manager")}
${tableRow(tables.main, ws.own, main, "Weine")}
${tableRow(tables.second, ws.own, second, "Kunden")}
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${[
    token("whole", "NULL", "NULL"),
    token("main", "'{}'", `'{${main}}'`),
    token("second", "'{}'", `'{${second}}'`),
    token("teamspace", "'{}'", `'{${teamspace}}'`),
    token("elsewhere", `'{${ws.other}}'`, "'{}'"),
  ].join(",")};`);
  const [viewer, editor, manager] = sql(
    `SELECT ${["viewer", "editor", "manager"].map((key) => role(`project_${key}`)).join(" || ',' || ")}`,
  ).split(",") as [string, string, string];
  Object.assign(roles, { viewer, editor, manager });
});

afterAll(() =>
  admin(`DELETE FROM app.workspace_member WHERE user_id IN ('${ids.onlyBases}', '${ids.onlyTeamspaces}');
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`),
);

describe("a base is a place", () => {
  it("has a place with its id, and neither exists without the other", () => {
    expect(
      sql(
        `SELECT concat_ws(' ', workspace_id, kind, base_id = id, project_id IS NULL, teamspace_id IS NULL) FROM app.place WHERE id = '${main}'`,
      ),
    ).toBe(`${ws.own} base t t t`);
    const before = state();
    for (const [statement, constraint] of [
      [
        `INSERT INTO app.place (id, workspace_id, kind) VALUES ('${randomUUID()}', '${ws.own}', 'base');`,
        "place_base_fkey",
      ],
      [`DELETE FROM app.place WHERE id = '${main}';`, "base_place_fkey"],
      [
        `UPDATE app.base SET workspace_id = '${ws.other}' WHERE id = '${main}';`,
        "violates foreign key constraint",
      ],
      // Neither a membership of another kind nor one of another workspace can name it.
      [
        placeMember(main, ws.own, "teamspace", "plain", "project_viewer"),
        "place_member_place_fkey",
      ],
      [
        placeMember(main, ws.other, "base", "outsider", "project_viewer"),
        "place_member_place_fkey",
      ],
      [
        tableRow(randomUUID(), ws.other, main),
        "violates foreign key constraint",
      ],
    ] as const) {
      expect(attempt(statement), statement).toContain(constraint);
    }
    expect(state()).toBe(before);
  });

  it("keeps its last manager on every way, but goes with its memberships and tables", () => {
    const [id, solo] = [randomUUID(), randomUUID()];
    const left = () =>
      sql(
        `SELECT (SELECT count(*) FROM app.place WHERE id = '${id}') || ' ' || (SELECT count(*) FROM app.place_member WHERE place_id = '${id}')
             || ' ' || (SELECT count(*) FROM app.base_table WHERE base_id = '${id}')`,
      );
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${solo}', 'solo', 'solo-bases-${run}@buketz.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${solo}', ${role("member")});
${baseRow(id, ws.own, `Allein ${run}`)}
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${id}', '${ws.own}', 'base', '${solo}', ${role("project_manager")});
${tableRow(randomUUID(), ws.own, id)}`);
    for (const statement of [
      `DELETE FROM app.place_member WHERE place_id = '${id}';`,
      `UPDATE app.place_member SET role_id = ${role("project_editor")} WHERE place_id = '${id}';`,
      `DELETE FROM app.workspace_member WHERE user_id = '${solo}';`,
      `DELETE FROM app.auth_user WHERE id = '${solo}';`,
    ]) {
      expect(attempt(statement), statement).toContain(
        "the last manager of a place stays",
      );
    }
    expect(left()).toBe("1 1 1");
    admin(
      `DELETE FROM app.base WHERE id = '${id}'; DELETE FROM app.auth_user WHERE id = '${solo}';`,
    );
    expect(left()).toBe("0 0 0");
  });

  it("shows the runtime role nothing without a role in it", () => {
    const counts = `SELECT concat_ws(' ',
  (SELECT count(*) FROM app.base WHERE id = '${main}'),
  (SELECT count(*) FROM app.base_table WHERE base_id = '${main}'),
  (SELECT count(*) FROM app.place WHERE id = '${main}'),
  (SELECT count(*) FROM app.place_member WHERE place_id = '${main}'));`;
    for (const n of ["manager", "reader", "owner"] as const) {
      expect(acting(n, counts), n).toBe("1 1 1 2");
    }
    for (const n of without) expect(acting(n, counts), n).toBe("0 0 0 0");
    expect(
      psql(
        "buketz_app",
        "SELECT (SELECT count(*) FROM app.base) + (SELECT count(*) FROM app.base_table)",
      ),
    ).toBe("0");
  });

  it("lets the runtime role change it only with the right to manage it", () => {
    const before = state();
    const changes = `UPDATE app.base SET name = 'x' WHERE id = '${main}'; \\echo :ROW_COUNT
UPDATE app.base_table SET name = 'x' WHERE base_id = '${main}'; \\echo :ROW_COUNT
DELETE FROM app.base_table WHERE base_id = '${main}'; \\echo :ROW_COUNT
DELETE FROM app.base WHERE id = '${main}'; \\echo :ROW_COUNT`;
    for (const n of ["reader", ...without] as const) {
      expect(acting(n, changes).split("\n"), n).toEqual(["0", "0", "0", "0"]);
      for (const statement of [
        tableRow(randomUUID(), ws.own, main),
        placeMember(main, ws.own, "base", "plain", "project_manager"),
      ]) {
        expect(acting(n, statement), n).toContain("row-level security");
      }
    }
    // Not even a manager deletes, and no table changes its base.
    expect(acting("manager", changes).split("\n")).toEqual([
      "1",
      "1",
      "0",
      "0",
    ]);
    expect(
      acting(
        "manager",
        `UPDATE app.base_table SET base_id = '${second}' WHERE id = '${tables.main}';`,
      ),
    ).toContain("permission denied");
    expect(state()).toBe(before);
  });

  it("is created with bases.create, by its first manager only", () => {
    const id = randomUUID();
    const row = baseRow(id, ws.own, "Neu");
    expect(
      acting(
        "onlyBases",
        `${row}
${placeMember(id, ws.own, "base", "onlyBases", "project_manager")}
SELECT count(*) FROM app.place WHERE id = '${id}';`,
      ),
    ).toBe("1");
    expect(
      acting(
        "onlyBases",
        `INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Neu');`,
      ),
    ).toContain("row-level security");
    for (const n of [
      "onlyTeamspaces",
      "guest",
      "outsider",
      "instance",
    ] as const) {
      expect(acting(n, row), n).toContain("row-level security");
    }
    for (const first of [
      placeMember(id, ws.own, "base", "manager", "project_viewer"),
      placeMember(id, ws.own, "base", "plain", "project_manager"),
    ]) {
      expect(acting("manager", `${row}\n${first}`)).toContain(
        "row-level security",
      );
    }
  });

  it("is neither a project nor a teamspace and takes no page", async () => {
    expect(await getProject(actor("manager"), main)).toBeNull();
    expect(await getTeamspace(actor("manager"), main)).toBeNull();
    expect(await getBase(actor("manager"), teamspace)).toBeNull();
    expect(
      await createBaseTable(actor("manager"), teamspace, { name: "X" }),
    ).toEqual({ status: "not_found" });
    expect(
      await listPlaceMembersPage("base", actor("manager"), teamspace, {
        limit: 100,
        after: null,
      }),
    ).toBeNull();
    expect(
      acting(
        "manager",
        `INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, created_by)
  SELECT '${randomUUID()}', '${ws.own}', '${main}', 1, 'X', id, '${ids.manager}' FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1;`,
      ),
    ).toContain("takes no page");
  });
});

describe("creating", () => {
  it("makes the account its manager", async () => {
    const result = await createBase(actor("joiner"), ws.own, {
      name: `  Neu   ${run} `,
      description: " Zeile 1\nZeile 2 ",
    });
    if (result.status !== "created") throw new Error(result.status);
    const { base } = result;
    expect(base).toEqual({
      id: base.id,
      workspaceId: ws.own,
      personalAreaId: null,
      name: `Neu ${run}`,
      description: "Zeile 1\nZeile 2",
      archived: false,
      protection: "none",
      isOpen: true,
      responsibleGroup: null,
      timeZone: "Europe/Berlin",
      version: 1,
      roleName: "Verwalter",
      tables: [],
    });
    expect(await visible(actor("manager"))).not.toContain(base.id);
    // An agent may do it as well.
    expect(await make("Vom Agenten", agent("whole"))).toMatchObject({
      version: 1,
    });
  });

  it("is refused without the right and with a wrong name or description", async () => {
    const count = () =>
      sql(
        `SELECT count(*) FROM app.base WHERE workspace_id IN (${list(Object.values(ws))})`,
      );
    const before = count();
    const create = (
      who: Actor,
      input: { name: string; description?: string } = { name: "Nein" },
    ) => createBase(who, ws.own, input);
    for (const who of [
      actor("guest"),
      actor("onlyTeamspaces"),
      agent("main"),
      agent("teamspace"),
    ]) {
      expect(await create(who)).toEqual({ status: "forbidden" });
    }
    for (const who of [
      actor("outsider"),
      actor("instance"),
      agent("elsewhere"),
    ]) {
      expect(await create(who)).toEqual({ status: "not_found" });
    }
    for (const name of [" ", "x".repeat(101), "a\0"]) {
      expect(await create(actor("manager"), { name })).toEqual({
        status: "invalid_name",
      });
    }
    for (const description of ["x".repeat(2001), "a\0"]) {
      expect(
        await create(actor("manager"), { name: "a", description }),
      ).toEqual({ status: "invalid_description" });
    }
    expect(count()).toBe(before);
  });
});

describe("reading", () => {
  it("lists only what the account may see, with the tables", async () => {
    const page = await listBasesPage(actor("reader"), ws.own, {
      archived: false,
      limit: 100,
      after: null,
    });
    expect(page).toEqual({
      items: [
        {
          id: main,
          workspaceId: ws.own,
          personalAreaId: null,
          name: `Lager ${run}`,
          description: "",
          archived: false,
          protection: "none",
          isOpen: true,
          responsibleGroup: null,
          timeZone: "Europe/Berlin",
          version: 1,
          roleName: "Leser",
          tables: [{ id: tables.main, name: "Weine", entryCount: 0 }],
        },
      ],
      next: null,
    });
    for (const n of inside) expect(await visible(actor(n)), n).toEqual([]);
    for (const n of ["outsider", "instance"] as const) {
      expect(
        await listBasesPage(actor(n), ws.own, {
          archived: false,
          limit: 1,
          after: null,
        }),
        n,
      ).toBeNull();
    }
  });

  it("pages by name", async () => {
    const all = await visible(actor("manager"));
    expect(all.indexOf(main)).toBeLessThan(all.indexOf(second));
    const seen: string[] = [];
    let after: { name: string; id: string } | null = null;
    do {
      const page: Awaited<ReturnType<typeof listBasesPage>> =
        await listBasesPage(actor("manager"), ws.own, {
          archived: false,
          limit: 1,
          after,
        });
      seen.push(...page!.items.map(({ id }) => id));
      after = page!.next;
    } while (after && seen.length < 20);
    expect(seen).toEqual(all);
  });

  it("finds nothing under the id of a hidden, foreign or unknown base", async () => {
    const hidden = [
      ...without.map((n) => [n, main, tables.main] as const),
      ["reader", second, tables.second],
      ["reader", abroad, tables.main],
      ["reader", randomUUID(), tables.main],
      ["reader", "x", "x"],
    ] as const;
    for (const [n, base, table] of hidden) {
      const who = actor(n);
      expect(await getBase(who, base), n).toBeNull();
      expect(await getBaseTable(who, base, table), n).toBeNull();
      expect(
        await listBaseTables(who, base, { limit: 10, after: null }),
        n,
      ).toBeNull();
      expect(
        await listPlaceMembersPage("base", who, base, {
          limit: 100,
          after: null,
        }),
        n,
      ).toBeNull();
      expect(await getPlaceMemberSummary("base", who, base), n).toBeNull();
      expect(await listPlaceGroups("base", who, base), n).toEqual({
        status: "forbidden",
      });
      expect(await changeBase(who, base, { version: 1, name: "X" }), n).toEqual(
        { status: "not_found" },
      );
      expect(await createBaseTable(who, base, { name: "X" }), n).toEqual({
        status: "not_found",
      });
      expect(
        await changeBaseTable(who, base, table, { version: 1, name: "X" }),
        n,
      ).toEqual({ status: "not_found" });
      expect(
        await duplicateBaseTable(who, base, table, { name: "X" }),
        n,
      ).toEqual({ status: "not_found" });
    }
    // A table is found in its own base alone.
    expect(
      await getBaseTable(actor("manager"), main, tables.second),
    ).toBeNull();
    expect(
      await changeBaseTable(actor("manager"), main, tables.second, {
        version: 1,
        name: "X",
      }),
    ).toEqual({ status: "not_found" });
  });
});

describe("changing", () => {
  it("renames and describes against the version", async () => {
    const { id } = await make("Alt");
    expect(
      await changeBase(actor("manager"), id, {
        version: 1,
        name: " Neu ",
        description: "Text",
      }),
    ).toMatchObject({
      status: "changed",
      base: { name: "Neu", description: "Text", version: 2 },
    });
    expect(
      await changeBase(actor("manager"), id, { version: 1, name: "Veraltet" }),
    ).toEqual({ status: "version_conflict", currentVersion: 2 });
    expect(
      await changeBase(actor("manager"), id, { version: 2, name: " " }),
    ).toEqual({ status: "invalid_name" });
  });

  it("archives with its tables as they are, and brings back", async () => {
    const { id } = await make("Archiv");
    const table = await makeTable(id, "Eins");
    await changeBase(actor("manager"), id, { version: 1, archived: true });
    expect(await visible(actor("manager"))).not.toContain(id);
    expect(await visible(actor("manager"), { archived: true })).toEqual([id]);
    expect(await visible(actor("reader"), { archived: true })).toEqual([]);
    expect(await getBase(actor("manager"), id)).toMatchObject({
      archived: true,
      version: 2,
      tables: [{ id: table.id }],
    });
    for (const refused of [
      createBaseTable(actor("manager"), id, { name: "Zwei" }),
      duplicateBaseTable(actor("manager"), id, table.id, { name: "Zwei" }),
      changeBaseTable(actor("manager"), id, table.id, {
        version: 1,
        name: "Zwei",
      }),
    ]) {
      expect(await refused).toEqual({ status: "archived" });
    }
    await changeBase(actor("manager"), id, { version: 2, archived: false });
    expect(await visible(actor("manager"))).toContain(id);
    await makeTable(id, "Zwei");
    expect(await tableNames(id)).toEqual(["Eins", "Zwei"]);
  });

  it("is refused to a reader", async () => {
    const before = state();
    const who = actor("reader");
    for (const refused of [
      changeBase(who, main, { version: 1, name: "X" }),
      createBaseTable(who, main, { name: "X" }),
      duplicateBaseTable(who, main, tables.main, { name: "X" }),
      changeBaseTable(who, main, tables.main, { version: 1, name: "X" }),
      addBaseMember(who, main, { userId: ids.plain, roleId: roles.viewer }),
      findBaseCandidate(who, main, `plain-bases-${run}@buketz.test`),
      addPlaceGroup("base", who, main, { groupId: team, roleId: roles.viewer }),
    ]) {
      expect(await refused).toEqual({ status: "forbidden" });
    }
    expect(state()).toBe(before);
  });
});

describe("the tables", () => {
  it("have an order, in which they are moved and copied", async () => {
    const { id: base } = await make("Tabellen");
    const as = actor("manager");
    const wines = await makeTable(base, " Weine ", "Alle Weine");
    const makers = await makeTable(base, "Winzer");
    const orders = await makeTable(base, "Bestellungen");
    expect(wines).toEqual({
      id: wines.id,
      baseId: base,
      name: "Weine",
      description: "Alle Weine",
      entryCount: 0,
      pendingEntries: 0,
      version: 1,
    });
    expect(await tableNames(base)).toEqual(["Weine", "Winzer", "Bestellungen"]);

    expect(
      await changeBaseTable(as, base, orders.id, { version: 1, after: null }),
    ).toMatchObject({ status: "changed", table: { version: 2 } });
    expect(
      await changeBaseTable(as, base, wines.id, {
        version: 1,
        after: makers.id.toUpperCase(),
        name: "Weine und Sekt",
        description: "",
      }),
    ).toMatchObject({
      status: "changed",
      table: { name: "Weine und Sekt", description: "", version: 2 },
    });
    expect(await tableNames(base)).toEqual([
      "Bestellungen",
      "Winzer",
      "Weine und Sekt",
    ]);
    for (const after of [wines.id, tables.main, randomUUID(), "x"]) {
      expect(
        await changeBaseTable(as, base, wines.id, { version: 2, after }),
      ).toEqual({ status: "invalid_after" });
    }
    expect(
      await changeBaseTable(as, base, wines.id, { version: 1, name: "X" }),
    ).toEqual({ status: "version_conflict", currentVersion: 2 });

    await changeBaseTable(as, base, makers.id, {
      version: 1,
      description: "Vom Hof",
    });
    const copy = await duplicateBaseTable(as, base, makers.id, {
      name: "Winzer (Kopie)",
    });
    expect(copy).toMatchObject({
      status: "created",
      table: { description: "Vom Hof", entryCount: 0, version: 1 },
    });
    expect(await tableNames(base)).toEqual([
      "Bestellungen",
      "Winzer",
      "Winzer (Kopie)",
      "Weine und Sekt",
    ]);
    // The tables do not count for the version of the base.
    expect(await getBase(as, base)).toMatchObject({ version: 1 });

    const seen: string[] = [];
    let after: { position: string; id: string } | null = null;
    do {
      const page: Awaited<ReturnType<typeof listBaseTables>> =
        await listBaseTables(as, base, { limit: 3, after });
      seen.push(...page!.items.map(({ name }) => name));
      after = page!.next;
    } while (after && seen.length < 10);
    expect(seen).toEqual(await tableNames(base));
  });

  it("each keep a place of their own when they arise at the same moment", async () => {
    const { id } = await make("Gleichzeitig");
    await Promise.all(["A", "B", "C"].map((name) => makeTable(id, name)));
    expect(
      sql(
        `SELECT count(DISTINCT position) FROM app.base_table WHERE base_id = '${id}'`,
      ),
    ).toBe("3");
  });
});

describe("people and groups", () => {
  it("are added, changed and removed by a manager, the last one stays", async () => {
    const { id } = await make("Personen");
    const as = actor("manager");
    expect(
      await findBaseCandidate(as, id, `joiner-bases-${run}@buketz.test`),
    ).toMatchObject({ status: "ok", candidate: { userId: ids.joiner } });
    expect(
      await addBaseMember(as, id, { userId: ids.joiner, roleId: roles.viewer }),
    ).toEqual({ status: "added" });
    expect(
      await addBaseMember(as, id, {
        userId: ids.outsider,
        roleId: roles.viewer,
      }),
    ).toEqual({ status: "not_workspace_member" });
    expect(
      await listPlaceMembersPage("base", actor("joiner"), id, {
        limit: 100,
        after: null,
      }),
    ).toMatchObject({
      items: [
        { userId: ids.joiner, email: null },
        { userId: ids.manager, email: null },
      ],
    });
    expect(await getPlaceMemberSummary("base", actor("joiner"), id)).toEqual({
      total: 2,
      leads: [],
      canManage: false,
    });
    expect(await removeBaseMember(as, id, ids.manager)).toEqual({
      status: "last_manager",
    });
    expect(
      await changeBaseMemberRole(as, id, ids.manager, roles.editor),
    ).toEqual({ status: "last_manager" });
    await changeBaseMemberRole(as, id, ids.joiner, roles.manager);
    expect(await removeBaseMember(as, id, ids.manager)).toEqual({
      status: "removed",
    });
    expect(await getBase(as, id)).toBeNull();
    // An editor works in the base, its tables belong to those who manage it.
    await addBaseMember(actor("joiner"), id, {
      userId: ids.plain,
      roleId: roles.editor,
    });
    expect(await createBaseTable(actor("plain"), id, { name: "Nein" })).toEqual(
      { status: "forbidden" },
    );
  });

  it("the leads of the responsible group manage it", async () => {
    const choice = await listNewPlaceGroups(actor("manager"), ws.own);
    expect(choice!.groups.map((g) => g.id)).toEqual([team]);
    expect(await listNewPlaceGroups(actor("onlyBases"), ws.own)).toMatchObject({
      groups: [],
    });
    const input = {
      name: `Team ${run}`,
      responsibleGroup: { id: team, roleId: roles.viewer },
    };
    expect(await createBase(agent("whole"), ws.own, input)).toEqual({
      status: "forbidden",
    });
    expect(await createBase(actor("plain"), ws.own, input)).toEqual({
      status: "unknown_group",
    });
    const created = await createBase(actor("manager"), ws.own, input);
    if (created.status !== "created") throw new Error(created.status);
    const { id } = created.base;
    expect(created.base.responsibleGroup).toEqual({
      id: team,
      name: `Team ${run}`,
    });
    expect(await getBase(actor("head"), id)).toMatchObject({
      roleName: "Verwalter",
    });
    expect(
      await createBaseTable(actor("head"), id, { name: "Von der Leitung" }),
    ).toMatchObject({ status: "created" });
    expect(await createBaseTable(actor("anna"), id, { name: "Nein" })).toEqual({
      status: "forbidden",
    });

    // The filter knows only what the account sees.
    expect(await visible(actor("anna"), { groupId: team })).toEqual([id]);
    expect(await visible(actor("manager"), { groupId: team })).toEqual([id]);
    expect(await visible(actor("reader"), { groupId: team })).toEqual([]);
    expect(await visible(actor("manager"), { groupId: randomUUID() })).toEqual(
      [],
    );

    expect(
      await changeBase(agent("whole"), id, {
        version: 1,
        responsibleGroupId: null,
      }),
    ).toEqual({ status: "forbidden" });
    expect(
      await changeBase(actor("manager"), id, {
        version: 1,
        responsibleGroupId: null,
      }),
    ).toMatchObject({
      status: "changed",
      base: { responsibleGroup: null, version: 2 },
    });
    expect(await createBaseTable(actor("head"), id, { name: "Nein" })).toEqual({
      status: "forbidden",
    });
  });

  it("an owner manages every base without a role, an admin sees none", async () => {
    expect(await visible(actor("owner"))).toEqual(
      expect.arrayContaining([main, second]),
    );
    expect(await getBase(actor("owner"), main)).toMatchObject({
      roleName: null,
    });
    const { id } = await make("Vom Owner geführt");
    expect(
      await changeBase(actor("owner"), id, { version: 1, name: "Geführt" }),
    ).toMatchObject({ status: "changed" });
    expect(await getBase(actor("owner"), abroad)).toBeNull();
    expect(await getBase(actor("admin"), id)).toBeNull();
  });
});

describe("the changes of the workspace", () => {
  const position = async (who: Actor) => {
    const result = await listChanges(who, ws.own, { after: null, limit: 1 });
    if (result.status !== "ok") throw new Error(result.status);
    return result.seq;
  };
  const since = async (after: number, who: Actor) => {
    const result = await listChanges(who, ws.own, { after, limit: 100 });
    if (result.status !== "ok") throw new Error(result.status);
    return result.items.map(({ seq: _seq, ...change }) => {
      expect(_seq).toBeGreaterThan(after);
      return change;
    });
  };

  it("name the base and its tables for its members alone, and the loss of access", async () => {
    const start = await position(actor("manager"));
    const { id } = await make("Folge");
    await addBaseMember(actor("manager"), id, {
      userId: ids.joiner,
      roleId: roles.viewer,
    });
    const table = await makeTable(id, "Eins");
    await changeBaseTable(actor("manager"), id, table.id, {
      version: 1,
      name: "Zwei",
    });
    // Nothing new, so no entry.
    await changeBaseTable(actor("manager"), id, table.id, { version: 2 });
    await changeBase(actor("manager"), id, { version: 1, archived: true });

    const entry = (type: string, object: string, version: number | null) => ({
      type,
      id: object,
      projectId: null,
      baseId: id,
      kind: "upsert",
      version,
    });
    const gained = { ...entry("base", id, null), kind: "access_gained" };
    const later = [
      // The field "Name" the table starts with.
      entry("base_field", expect.any(String), 1),
      entry("base_table", table.id, 1),
      entry("base_table", table.id, 2),
      entry("base", id, 2),
    ];
    expect(await since(start, actor("manager"))).toEqual([
      entry("base_member", ids.manager, null),
      gained,
      entry("base", id, 1),
      entry("base_member", ids.joiner, null),
      ...later,
    ]);
    const joinerSees = await since(start, actor("joiner"));
    expect(joinerSees).toContainEqual(gained);
    expect(joinerSees).toEqual(expect.arrayContaining(later));

    await removeBaseMember(actor("manager"), id, ids.joiner);
    expect(await since(start, actor("joiner"))).toEqual([
      { ...gained, kind: "access_lost" },
    ]);
    for (const who of [
      ...inside.map(actor),
      agent("main"),
      agent("teamspace"),
    ]) {
      expect(await since(start, who)).toEqual([]);
    }
    expect(
      await listChanges(actor("outsider"), ws.own, { after: start, limit: 10 }),
    ).toEqual({ status: "not_found" });
  });

  it("take no entry for a base of another workspace", () => {
    expect(
      acting(
        "manager",
        `SELECT app.record_change('${ws.own}', '${abroad}', 'base', '${abroad}', 'upsert', 1);`,
      ),
    ).toContain("the place belongs to another workspace");
  });
});

describe("tokens", () => {
  it("for one base reach neither another one nor a teamspace", async () => {
    const as = agent("main");
    expect(await visible(as)).toEqual([main]);
    expect(await getBase(as, main)).toMatchObject({ id: main });
    expect(await getBaseTable(as, main, tables.main)).toMatchObject({
      id: tables.main,
    });
    expect(await getTeamspace(as, teamspace)).toBeNull();
    for (const other of [
      as,
      agent("second"),
      agent("teamspace"),
      agent("elsewhere"),
    ]) {
      const [base, table] =
        other === as ? [second, tables.second] : [main, tables.main];
      expect(await getBase(other, base)).toBeNull();
      expect(await getBaseTable(other, base, table)).toBeNull();
      expect(await createBaseTable(other, base, { name: "X" })).toEqual({
        status: "not_found",
      });
      expect(await changeBase(other, base, { version: 1, name: "X" })).toEqual({
        status: "not_found",
      });
    }
    expect(await visible(agent("second"))).toEqual([second]);
    expect(await visible(agent("teamspace"))).toEqual([]);
    // In its own it may do what the account may.
    expect(
      await createBaseTable(as, main, { name: "Vom Agenten" }),
    ).toMatchObject({ status: "created" });
  });

  it("name the base they are restricted to, and are offered only visible ones", async () => {
    expect((await getActingToken(agent("main")))!.scope).toEqual({
      workspaces: [],
      projects: [],
      teamspaces: [],
      bases: [
        {
          id: main,
          name: `Lager ${run}`,
          workspaceId: ws.own,
          workspaceName: `Bases 1 ${run}`,
        },
      ],
      personal: [],
    });
    const offered = async (n: Name) => {
      const options = await listScopeOptions(
        new Headers({ "x-account": ids[n] }),
      );
      if (options.status !== "ok") throw new Error(options.status);
      return options.workspaces.map(({ id, bases }) => [
        id,
        bases.map((base) => base.id),
      ]);
    };
    expect(await offered("reader")).toEqual([[ws.own, [main]]]);
    expect(await offered("admin")).toEqual([[ws.own, []]]);
    expect(await offered("outsider")).toEqual([[ws.other, [abroad]]]);
  });
});
