import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeGroupLead,
  deleteGroup,
  listGroupMembers,
  listNewPlaceGroups,
  removeGroupMember,
  removePlaceGroup,
} from "@/lib/groups";
import { getPlaceMemberSummary } from "@/lib/places";
import {
  changeProject,
  createProject,
  getProject,
  listProjectMembersPage,
  listProjectsPage,
} from "@/lib/projects";
import {
  changeTeamspace,
  createTeamspace,
  listTeamspacesPage,
} from "@/lib/teamspaces";
import { psql, psqlConnection, psqlSession, waitFor } from "./stack";

// The leads of a group and the group responsible for a place: the operations against the runtime
// role through psql-db.ts, what the database does by itself with SQL. Everything is created and
// removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, member of no place
  "admin", // of the workspace, member of no place
  "maker", // member of the team, creates and manages the places
  "head", // leads the team
  "anna", // member of the team
  "editor", // edits the places that a test names
  "stranger", // member of the workspace alone
  "guest", // of the workspace, member of the team
  "outsider", // owner of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const token = randomUUID(); // of the maker
const ws = { own: randomUUID(), other: randomUUID() };
const team = randomUUID();
const hidden = randomUUID(); // group of the workspace, with the stranger alone
const abroad = randomUUID(); // group of the other workspace

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const attempt = (text: string) => psqlSession("postgres", text);
const admin = (text: string) =>
  expect(attempt(text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const roles = { viewer: "", commenter: "", editor: "", manager: "" };
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const agent: Actor = { accountId: ids.maker, tokenId: token };

/** Statements of the runtime role for the actor, in one transaction. */
const acting = ({ accountId, tokenId = "" }: Actor, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statements}
COMMIT;`,
  );

/** Which of the accounts hold the permission in the place, asked one by one. */
const holders = (place: string, permission: string) =>
  sql(
    `SELECT string_agg(n, ',' ORDER BY n) FROM (VALUES ${names.map((n) => `('${n}', '${ids[n]}'::uuid)`).join(",")}) v (n, id)
      WHERE app.account_has_place_permission(v.id, '${place}', 'project.${permission}')`,
  )
    .split(",")
    .filter(Boolean);

type Member = [name: Name, lead?: "lead"];
const group = (id: string, name: string, members: Member[]) =>
  `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name} ${run}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES
  ${members.map(([n, lead]) => `('${id}', '${ws.own}', '${ids[n]}', ${lead === "lead"})`).join(",")};`;
const join = (place: string, n: Name, key: string) =>
  `INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id) VALUES ('${place}', '${ws.own}', '${ids[n]}', ${role(key)});`;
const giveRole = (
  place: string,
  id: string,
  key: string,
  responsible = false,
) =>
  `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible) VALUES ('${place}', '${ws.own}', 'project', '${id}', ${role(key)}, ${responsible});`;
/** A project that the maker manages, and nobody else yet. */
const project = (id: string, name: string) =>
  `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name} ${run}');
${join(id, "maker", "project_manager")}`;
const task = (id: string, place: string, assignee: Name) =>
  `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${place}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id)
  SELECT '${id}', '${ws.own}', 'x', id, '${ids[assignee]}' FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1;
COMMIT;`;
const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
const entries = (after: number, condition: string) =>
  sql(
    `SELECT string_agg(kind || ' ' || object_type || ' ' || object_id, ',' ORDER BY seq) FROM app.change
      WHERE workspace_id = '${ws.own}' AND seq > ${after} AND ${condition}`,
  )
    .split(",")
    .filter(Boolean);

beforeAll(() => {
  const inOwn = names.filter((n) => n !== "outsider");
  const workspaceRole = (n: Name) =>
    n === "owner" || n === "admin" || n === "guest" ? n : "member";
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-verantwortlich-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES ('${token}', '${ids.maker}', 'x', 'verantwortlich-${run}', 'x');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Verantwortlich 1 ${run}'), ('${ws.other}', 'Verantwortlich 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inOwn.map((n) => `('${ws.own}', '${ids[n]}', ${role(workspaceRole(n))})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("owner")});
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${abroad}', '${ws.other}', 'Fremd ${run}');
${group(team, "Team", [["maker"], ["head", "lead"], ["anna"], ["guest"]])}
${group(hidden, "Verborgen", [["stranger"]])}`);
  const [viewer, commenter, editor, manager] = sql(
    `SELECT ${["viewer", "commenter", "editor", "manager"].map((key) => role(`project_${key}`)).join(" || ',' || ")}`,
  ).split(",") as [string, string, string, string];
  Object.assign(roles, { viewer, commenter, editor, manager });
});

afterAll(() =>
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`),
);

describe("a new place with a responsible group", () => {
  it("is managed by the lead without an entry of its own, and no other is", async () => {
    const created = await createProject(actor("maker"), ws.own, `Neu ${run}`, {
      id: team,
      roleId: roles.viewer,
    });
    const without = await createProject(actor("maker"), ws.own, `Ohne ${run}`);
    const space = await createTeamspace(actor("maker"), ws.own, {
      name: `Wissen ${run}`,
      responsibleGroup: { id: team, roleId: roles.commenter },
    });
    if (
      created.status !== "created" ||
      without.status !== "created" ||
      space.status !== "created"
    ) {
      throw new Error(JSON.stringify([created, without, space]));
    }
    const { id } = created.project;
    expect(space.teamspace.responsibleGroup).toEqual({
      id: team,
      name: `Team ${run}`,
    });
    for (const place of [id, space.teamspace.id]) {
      expect(holders(place, "manage")).toEqual(["head", "maker", "owner"]);
      expect(holders(place, "edit")).toEqual(["head", "maker", "owner"]);
      expect(holders(place, "view")).toEqual([
        "anna",
        "guest",
        "head",
        "maker",
        "owner",
      ]);
    }
    expect(holders(without.project.id, "view")).toEqual(["maker", "owner"]);

    // It manages for real, and is shown as who it is.
    expect(await getProject(actor("head"), without.project.id)).toBeNull();
    expect(
      await changeProject(actor("head"), id, { version: 1, name: "Geführt" }),
    ).toMatchObject({
      status: "changed",
      project: {
        name: "Geführt",
        roleName: "Verwalter",
        responsibleGroup: { id: team, name: `Team ${run}` },
      },
    });
    const { items } = (await listProjectMembersPage(actor("head"), id, {
      limit: 100,
      after: null,
    }))!;
    expect(await getPlaceMemberSummary("project", actor("head"), id)).toEqual({
      total: items.length,
      leads: ["head"],
      canManage: true,
    });
    expect(items.find((m) => m.userId === ids.head)).toMatchObject({
      roleId: roles.manager,
      ownRoleId: null,
      groups: [{ id: team, roleId: roles.viewer, leads: true }],
    });
    expect(items.find((m) => m.userId === ids.anna)).toMatchObject({
      roleId: roles.viewer,
      groups: [{ id: team, leads: false }],
    });
    // The list of people to choose from says the same as the question about one.
    expect(
      acting(
        actor("anna"),
        `SELECT string_agg(a::text, ',' ORDER BY a) FROM app.accounts_with_permission('${id}', 'project.manage') a;`,
      ).split(","),
    ).toEqual([ids.head, ids.maker, ids.owner].sort());

    // Listed by the group, for everybody only what they see.
    const listed = async (n: Name, group: string) => {
      const page = await listProjectsPage(actor(n), ws.own, {
        limit: 50,
        after: null,
        filter: { responsibleGroup: [group] },
      });
      return page.status === "ok" ? page.items.map((p) => p.id) : page.status;
    };
    expect(await listed("owner", team)).toEqual([id]);
    expect(await listed("anna", team)).toEqual([id]);
    expect(await listed("stranger", team)).toEqual([]);
    expect(await listed("owner", hidden)).toEqual([]);
    expect(await listed("anna", randomUUID())).toEqual([]);
    expect(
      (await listTeamspacesPage(actor("anna"), ws.own, {
        archived: false,
        limit: 50,
        after: null,
        responsibleGroupId: team,
      }))!.items.map((t) => t.id),
    ).toEqual([space.teamspace.id]);
  });

  it("takes only a group of whoever creates it, in person", async () => {
    const choice = await listNewPlaceGroups(actor("maker"), ws.own);
    expect(choice!.groups).toEqual([
      {
        id: team,
        name: `Team ${run}`,
        description: "",
        memberCount: 4,
        externalCount: 1,
      },
    ]);
    expect(choice!.roles.map((r) => r.id)).toEqual([
      roles.viewer,
      roles.commenter,
      roles.editor,
      roles.manager,
    ]);
    for (const who of [agent, actor("guest"), actor("outsider")]) {
      expect(await listNewPlaceGroups(who, ws.own)).toBeNull();
    }

    const name = `Nicht ${run}`;
    const create = (who: Actor, id: string, roleId = roles.viewer) =>
      createProject(who, ws.own, name, { id, roleId });
    // Foreign, of another workspace, unknown and no id at all are the same.
    for (const id of [hidden, abroad, randomUUID(), "x"]) {
      expect(await create(actor("maker"), id), id).toEqual({
        status: "unknown_group",
      });
    }
    for (const roleId of [randomUUID(), sql(`SELECT ${role("admin")}`)]) {
      expect(await create(actor("maker"), team, roleId)).toEqual({
        status: "invalid_role",
      });
    }
    expect(await create(agent, team)).toEqual({ status: "forbidden" });
    expect(await create(actor("guest"), team)).toEqual({ status: "forbidden" });
    expect(
      await createTeamspace(actor("maker"), ws.own, {
        name,
        responsibleGroup: { id: hidden, roleId: roles.viewer },
      }),
    ).toEqual({ status: "unknown_group" });

    // Past the operation: a group of the maker, and one that it could give a mere role.
    const past = (id: string) => {
      const place = randomUUID();
      return acting(
        actor("maker"),
        `INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws.own}', '${name}');
${join(place, "maker", "project_manager")}
${giveRole(place, id, "project_viewer", true)}`,
      );
    };
    expect(past(hidden)).toContain("beyond the rights");
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.project WHERE name = '${name}') + (SELECT count(*) FROM app.teamspace WHERE name = '${name}')`,
      ),
    ).toBe("0");
  });
});

describe("who sets the marks", () => {
  it("is a manager of the place for the responsible group", async () => {
    const [place, other] = [randomUUID(), randomUUID()];
    admin(`${project(place, "Angabe")}
${join(place, "editor", "project_editor")}
${giveRole(place, team, "project_editor")}
${group(other, "Andere", [["editor", "lead"]])}`);
    const name = (who: Actor, responsibleGroupId: string | null) =>
      changeProject(who, place, { version: 1, responsibleGroupId });
    for (const who of [actor("editor"), actor("head"), agent]) {
      expect(await name(who, team), JSON.stringify(who)).toEqual({
        status: "forbidden",
      });
      expect(
        acting(
          who,
          `UPDATE app.place_group SET responsible = true WHERE place_id = '${place}'; \\echo :ROW_COUNT`,
        ),
      ).toBe("0");
    }
    for (const n of ["stranger", "admin", "outsider"] as const) {
      expect(await name(actor(n), team), n).toEqual({ status: "not_found" });
    }
    // One without a role in the place is like one that does not exist.
    for (const id of [other, hidden, abroad, randomUUID(), "x"]) {
      expect(await name(actor("maker"), id), id).toEqual({
        status: "unknown_group",
      });
    }
    expect(attempt(giveRole(place, abroad, "project_viewer", true))).toContain(
      "violates foreign key constraint",
    );
    expect(holders(place, "manage")).toEqual(["maker", "owner"]);
    expect(await name(actor("maker"), null)).toMatchObject({
      status: "changed",
      project: { version: 1, responsibleGroup: null },
    });

    const from = position();
    expect(await name(actor("maker"), team)).toMatchObject({
      status: "changed",
      project: { version: 2, responsibleGroup: { id: team } },
    });
    expect(holders(place, "manage")).toEqual(["head", "maker", "owner"]);
    expect(entries(from, `project_id = '${place}'`)).toEqual([
      `upsert project_group ${team}`,
      `upsert project ${place}`,
    ]);
    expect(await name(actor("maker"), team)).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    // Now that it manages the place, a lead can end that too.
    expect(
      await changeProject(actor("head"), place, {
        version: 2,
        name: "Zuletzt",
        responsibleGroupId: null,
      }),
    ).toMatchObject({
      status: "changed",
      project: { name: "Zuletzt", version: 3, roleName: "Bearbeiter" },
    });
    expect(holders(place, "manage")).toEqual(["maker", "owner"]);
  });

  it("is whoever manages members and holds the same rights, for a lead", async () => {
    const [place, id, free] = [randomUUID(), randomUUID(), randomUUID()];
    admin(`${project(place, "Leitung")}
${group(id, "Geführte", [["anna"], ["admin"], ["maker"]])}
${giveRole(place, id, "project_viewer", true)}
${group(free, "Ohne Ort", [["anna"]])}`);
    const lead = (who: Actor, n: Name, target: string = id) =>
      changeGroupLead(who, ws.own, target, ids[n], true);
    for (const n of ["maker", "anna", "stranger", "guest"] as const) {
      expect(await lead(actor(n), n), n).toEqual({ status: "forbidden" });
    }
    expect(await lead(agent, "maker")).toEqual({ status: "forbidden" });
    expect(await lead(actor("outsider"), "anna")).toEqual({
      status: "not_found",
    });
    for (const target of [abroad, randomUUID() as string, "x"]) {
      expect(await lead(actor("admin"), "anna", target), target).toEqual({
        status: "not_found",
      });
    }
    // Managing members alone opens no place, neither to oneself nor to others.
    for (const n of ["admin", "anna"] as const) {
      expect(await lead(actor("admin"), n), n).toEqual({
        status: "group_not_assignable",
      });
    }
    const direct = (who: Actor, statement: string) =>
      acting(who, `${statement} \\echo :ROW_COUNT`);
    const mark = `UPDATE app.account_group_member SET lead = true WHERE group_id = '${id}';`;
    expect(direct(actor("admin"), mark)).toContain("row-level security");
    expect(direct(actor("maker"), mark)).toBe("0");
    expect(
      direct(
        actor("admin"),
        `INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES ('${free}', '${ws.own}', '${ids.admin}', true);`,
      ),
    ).toContain("row-level security");
    expect(holders(place, "manage")).toEqual(["maker", "owner"]);

    expect(await lead(actor("admin"), "anna", free)).toEqual({
      status: "changed",
    });
    expect(await lead(actor("owner"), "stranger")).toEqual({
      status: "unknown_member",
    });
    // Several can lead.
    expect(await lead(actor("owner"), "anna")).toEqual({ status: "changed" });
    expect(await lead(actor("owner"), "admin")).toEqual({ status: "changed" });
    expect(await lead(actor("owner"), "admin")).toEqual({ status: "changed" });
    expect(
      (await listGroupMembers(actor("owner"), ws.own, id, {
        limit: 100,
        after: null,
      }))!.items.map(({ name, lead }) => [name, lead]),
    ).toEqual([
      ["admin", true],
      ["anna", true],
      ["maker", false],
    ]);
    expect(holders(place, "manage")).toEqual([
      "admin",
      "anna",
      "maker",
      "owner",
    ]);
    // Ending it takes no right in the places.
    admin(
      `UPDATE app.account_group_member SET lead = false WHERE group_id = '${id}' AND user_id = '${ids.admin}';`,
    );
    expect(
      await changeGroupLead(actor("admin"), ws.own, id, ids.anna, false),
    ).toEqual({ status: "changed" });
    expect(holders(place, "manage")).toEqual(["maker", "owner"]);
  });

  it("sees a group that becomes responsible at the same moment", async () => {
    const [place, id] = [randomUUID(), randomUUID()];
    admin(`${project(place, "Gleichzeitig")}
${group(id, "Rennen", [["admin"]])}
${giveRole(place, id, "project_viewer")}`);
    const naming = psqlConnection("postgres");
    let output = "";
    naming.stdout!.on("data", (chunk) => (output += String(chunk)));
    naming.stdin!.write(
      `BEGIN;\nUPDATE app.place_group SET responsible = true WHERE place_id = '${place}';\n\\echo ran\n`,
    );
    await waitFor(
      async () => output,
      (text) => text.includes("ran"),
      10_000,
      50,
    );
    const leading = changeGroupLead(
      actor("admin"),
      ws.own,
      id,
      ids.admin,
      true,
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
    naming.stdin!.end("COMMIT;\n");
    expect(await leading).toEqual({ status: "group_not_assignable" });
    expect(holders(place, "view")).toEqual(["admin", "maker", "owner"]);
    expect(holders(place, "manage")).toEqual(["maker", "owner"]);
  });
});

describe("the rights of a lead end", () => {
  it("at once on every way, with what needs them", async () => {
    const ways = [
      "lead",
      "member",
      "responsibility",
      "role",
      "group",
      "replaced",
      "workspace",
    ] as const;
    type Way = (typeof ways)[number];
    const each = () =>
      Object.fromEntries(ways.map((w) => [w, randomUUID()])) as Record<
        Way,
        string
      >;
    const [places, groups, tasks, next] = [
      each(),
      each(),
      each(),
      randomUUID(),
    ];
    admin(
      [
        group(next, "Nachfolge", [["anna", "lead"]]),
        ...ways.flatMap((way) => [
          project(places[way], `Ende ${way}`),
          group(groups[way], `Ende ${way}`, [["head", "lead"], ["anna"]]),
          giveRole(places[way], groups[way], "project_viewer", true),
          task(tasks[way], places[way], "head"),
        ]),
        giveRole(places.replaced, next, "project_viewer"),
      ].join("\n"),
    );
    // Whether head manages, reads and still has the task, for every way.
    const state = () =>
      sql(
        `SELECT string_agg(concat_ws(' ', w,
                  CASE WHEN app.account_has_place_permission('${ids.head}', p, 'project.manage') THEN 'manages' END,
                  CASE WHEN app.account_has_place_permission('${ids.head}', p, 'project.view') THEN 'reads' END,
                  CASE WHEN (SELECT assignee_id FROM app.task WHERE id = t) IS NOT NULL THEN 'assigned' END), ',' ORDER BY w)
           FROM (VALUES ${ways.map((w) => `('${w}', '${places[w]}'::uuid, '${tasks[w]}'::uuid)`).join(",")}) v (w, p, t)`,
      ).split(",");
    expect(state()).toEqual(
      [...ways].sort().map((way) => `${way} manages reads assigned`),
    );

    const from = position();
    const answers = [
      await changeGroupLead(
        actor("admin"),
        ws.own,
        groups.lead,
        ids.head,
        false,
      ),
      await removeGroupMember(actor("admin"), ws.own, groups.member, ids.head),
      await changeProject(actor("maker"), places.responsibility, {
        version: 1,
        responsibleGroupId: null,
      }),
      await removePlaceGroup(
        "project",
        actor("maker"),
        places.role,
        groups.role,
        1,
      ),
      await deleteGroup(actor("admin"), ws.own, groups.group, 1),
      await changeProject(actor("maker"), places.replaced, {
        version: 1,
        responsibleGroupId: next,
      }),
    ].map(({ status }) => status);
    expect(answers).toEqual([
      "changed",
      "removed",
      "changed",
      "removed",
      "deleted",
      "changed",
    ]);
    expect(state()).toEqual([
      "group",
      "lead reads",
      "member",
      "replaced reads",
      "responsibility reads",
      "role",
      "workspace manages reads assigned",
    ]);
    // Told only where the access itself is gone.
    expect(entries(from, `account_id = '${ids.head}'`).sort()).toEqual(
      [places.member, places.role, places.group]
        .map((id) => `access_lost project ${id}`)
        .sort(),
    );
    // Neither mark is left behind, and one group at most is responsible.
    expect(
      sql(
        `SELECT string_agg(group_id::text, ',') FROM app.place_group WHERE responsible AND place_id IN (${list([places.responsibility, places.role, places.group, places.replaced])})`,
      ),
    ).toBe(next);
    expect(holders(places.replaced, "manage")).toEqual([
      "anna",
      "maker",
      "owner",
    ]);
    // Nor does either come back with the membership or the role.
    admin(`INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${groups.member}', '${ws.own}', '${ids.head}');
${giveRole(places.role, groups.role, "project_viewer")}`);
    expect(state()).toEqual(
      expect.arrayContaining(["member reads", "role reads"]),
    );

    // Leaving the workspace ends every leadership at once.
    admin(`DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.head}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids.head}', ${role("member")});`);
    expect(state()).toContain("workspace");
    admin(
      `INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES ('${team}', '${ws.own}', '${ids.head}', true);`,
    );
  });

  it("not for somebody who leads the group that takes over", async () => {
    const [place, one, two, kept, lost] = Array.from({ length: 5 }, () =>
      randomUUID(),
    ) as [string, string, string, string, string];
    admin(`${project(place, "Wechsel")}
${group(one, "Erst", [
  ["head", "lead"],
  ["anna", "lead"],
])}
${group(two, "Dann", [["head", "lead"]])}
${giveRole(place, one, "project_viewer", true)}
${giveRole(place, two, "project_viewer")}
${task(kept, place, "head")}
${task(lost, place, "anna")}`);
    expect(
      await changeProject(actor("head"), place, {
        version: 1,
        responsibleGroupId: two,
      }),
    ).toMatchObject({
      status: "changed",
      project: { responsibleGroup: { id: two }, roleName: "Verwalter" },
    });
    expect(holders(place, "manage")).toEqual(["head", "maker", "owner"]);
    expect(
      sql(
        `SELECT string_agg(id::text, ',') FROM app.task WHERE id IN ('${kept}', '${lost}') AND assignee_id IS NOT NULL`,
      ),
    ).toBe(kept);
  });

  it("but never leave a place without a manager", async () => {
    const [place, id, empty] = [randomUUID(), randomUUID(), randomUUID()];
    const space = randomUUID();
    admin(`${project(place, "Letzte")}
${group(id, "Alleinige", [["head", "lead"], ["anna"]])}
${group(empty, "Ohne Leitung", [["anna"]])}
${giveRole(place, id, "project_viewer", true)}
${giveRole(place, empty, "project_viewer")}
DELETE FROM app.place_member WHERE place_id = '${place}';
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${space}', '${ws.own}', 'Letzter ${run}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible) VALUES ('${space}', '${ws.own}', 'teamspace', '${id}', ${role("project_viewer")}, true);`);
    const lastManager = { status: "last_manager" };
    expect(
      await changeGroupLead(actor("admin"), ws.own, id, ids.head, false),
    ).toEqual(lastManager);
    expect(
      await removeGroupMember(actor("admin"), ws.own, id, ids.head),
    ).toEqual(lastManager);
    expect(await deleteGroup(actor("admin"), ws.own, id, 1)).toEqual(
      lastManager,
    );
    expect(
      await removePlaceGroup("project", actor("head"), place, id, 1),
    ).toEqual(lastManager);
    for (const responsibleGroupId of [null, empty]) {
      expect(
        await changeProject(actor("head"), place, {
          version: 1,
          responsibleGroupId,
        }),
      ).toEqual(lastManager);
    }
    expect(
      await changeTeamspace(actor("head"), space, {
        version: 1,
        responsibleGroupId: null,
      }),
    ).toEqual(lastManager);
    expect(
      attempt(
        `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.head}';`,
      ),
    ).toContain("the last manager of a place stays");
    expect(
      JSON.parse(sql(`SELECT app.last_holder_of('${ids.head}')`)),
    ).toMatchObject({ places: [{ id: ws.own, places: 2 }] });

    // A second lead takes over.
    admin(
      `UPDATE app.account_group_member SET lead = true WHERE group_id = '${id}' AND user_id = '${ids.anna}';`,
    );
    expect(
      await changeGroupLead(actor("admin"), ws.own, id, ids.head, false),
    ).toEqual({ status: "changed" });
    expect(holders(place, "manage")).toEqual(["anna", "owner"]);
  });
});
