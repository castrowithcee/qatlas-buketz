import { randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  addGroupMember,
  addPlaceGroup,
  changeGroup,
  changePlaceGroupRole,
  createGroup,
  deleteGroup,
  getGroup,
  listGroupCandidates,
  listGroupMembers,
  listGroupOverview,
  listGroups,
  listPlaceGroups,
  removeGroupMember,
  removePlaceGroup,
} from "@/lib/groups";
import {
  addProjectMember,
  changeProjectMemberRole,
  getProject,
  listProjectMembersPage,
  removeProjectMember,
} from "@/lib/projects";
import { listChanges } from "@/lib/sync";
import { listProjectPeople } from "@/lib/tasks/view";
import { listTeamspaceMembersPage } from "@/lib/teamspaces";
import { createApiTokenValue } from "@/lib/tokens/token";
import { removeMember } from "@/lib/workspaces/members";
import { baseUrl, psql, psqlConnection, psqlSession, waitFor } from "./stack";

// Groups with roles in places: the operations against the runtime role through psql-db.ts, what the
// database does by itself with SQL, tasks and claims over the API. Accounts, workspaces and places
// are created and removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkWorkspacePermission: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
}));

const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, member of no place
  "admin", // of the workspace, member of no place
  "unproven", // admin without a second factor
  "lead", // manages every place
  "anna",
  "ben",
  "cara",
  "stranger", // member of the workspace alone
  "guest", // of the workspace, manages the second project
  "outsider", // owner of another workspace
  "instance", // instance admin without membership
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const ws = { own: randomUUID(), other: randomUUID() };
const main = randomUUID();
const second = randomUUID();
const space = randomUUID(); // teamspace
const abroad = randomUUID(); // project in the other workspace

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const attempt = (text: string) => psqlSession("postgres", text);
const admin = (text: string) =>
  expect(attempt(text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const roles = { viewer: "", commenter: "", editor: "", manager: "" };
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const agent = (n: Name): Actor => ({
  accountId: ids[n],
  tokenId: tokens[n].id,
});

/** Statements of the runtime role for the actor, in one transaction. */
const acting = ({ accountId, tokenId = "" }: Actor, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statements}
COMMIT;`,
  );
const may = (who: Actor, place: string, permission: string) =>
  acting(
    who,
    `SELECT app.has_place_permission('${place}', 'project.${permission}');`,
  ) === "t";

const join = (place: string, n: Name, key: string, kind = "project") =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place}', '${ws.own}', '${kind}', '${ids[n]}', ${role(key)});`;
const leaveWorkspace = (n: Name) =>
  `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`;
const joinWorkspace = (n: Name, key = "member") =>
  `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids[n]}', ${role(key)});`;
const giveRole = (place: string, group: string, key: string) =>
  `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) VALUES ('${place}', '${ws.own}', 'project', '${group}', ${role(key)});`;
const fill = (group: string, n: Name) =>
  `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids[n]}');`;

/** A group of the workspace with the members and, by place, its roles. */
function group(
  name: string,
  members: Name[] = [],
  places: Record<string, string> = {},
) {
  const id = randomUUID();
  admin(
    [
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name} ${run}');`,
      ...members.map((n) => fill(id, n)),
      ...Object.entries(places).map(
        ([place, key]) =>
          `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) SELECT id, workspace_id, kind, '${id}', ${role(key)} FROM app.place WHERE id = '${place}';`,
      ),
    ].join("\n"),
  );
  return id;
}

/** A project of the workspace that the lead manages. */
function project(name: string) {
  const id = randomUUID();
  admin(
    `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name} ${run}');
${join(id, "lead", "project_manager")}`,
  );
  return id;
}

const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
/** What the sequence tells one account about its access, sorted. */
const access = (n: Name, after: number) =>
  sql(
    `SELECT string_agg(kind || ' ' || object_type || ' ' || object_id, ',' ORDER BY kind, object_type, object_id) FROM app.change
      WHERE workspace_id = '${ws.own}' AND seq > ${after} AND account_id = '${ids[n]}'`,
  )
    .split(",")
    .filter(Boolean);

async function call(method: string, path: string, n: Name, body?: object) {
  const response = await fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[n].token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : null) as Record<string, unknown>,
  };
}
async function task(place: string, assignee: Name, by: Name = "lead") {
  const { status, body } = await call("POST", `/projects/${place}/tasks`, by, {
    title: `Aufgabe ${run}`,
    assignee: ids[assignee],
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return body.id as string;
}
const assigneeOf = (id: string) =>
  names.find(
    (n) =>
      ids[n] === sql(`SELECT assignee_id FROM app.task WHERE id = '${id}'`),
  ) ?? null;
const isClaimed = (id: string) =>
  sql(
    `SELECT coalesce(bool_or(app.claim_holds(task_id, created_by, created_by_token, expires_at)), false) FROM app.task_claim WHERE task_id = '${id}'`,
  ) === "t";

beforeAll(() => {
  const inOwn = (n: Name) => n !== "outsider" && n !== "instance";
  const workspaceRole = (n: Name) =>
    n === "owner" || n === "guest"
      ? n
      : n === "admin" || n === "unproven"
        ? "admin"
        : "member";
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-gruppen-${run}@buketz.test', true, ${n !== "unproven"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names
    .filter((n) => n !== "unproven")
    .map((n) => `('x', 'x', '${ids[n]}', true)`)
    .join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Gruppen 1 ${run}'), ('${ws.other}', 'Gruppen 2 ${run}');
${names
  .filter(inOwn)
  .map((n) => joinWorkspace(n, workspaceRole(n)))
  .join("\n")}
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.outsider}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${main}', '${ws.own}', 'Haupt ${run}'), ('${second}', '${ws.own}', 'Zweit ${run}'), ('${abroad}', '${ws.other}', 'Fremd ${run}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${space}', '${ws.own}', 'Wissen ${run}');
${join(main, "lead", "project_manager")}
${join(second, "lead", "project_manager")}
${join(second, "guest", "project_manager")}
${join(space, "lead", "project_manager", "teamspace")}
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', '${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
  for (const key of Object.keys(roles) as (keyof typeof roles)[]) {
    roles[key] = sql(`SELECT ${role(`project_${key}`)}`);
  }
});

// Every test starts without groups, so that none gives access in another one.
afterEach(() =>
  admin(`DELETE FROM app.account_group WHERE workspace_id = '${ws.own}';`),
);

afterAll(() => {
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}));
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.account_event WHERE target_id IN (${accounts});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("managing groups", () => {
  it("creates, changes and deletes against the version", async () => {
    const from = position();
    const created = await createGroup(actor("admin"), ws.own, {
      name: "  Marketing   Team ",
      description: " Text ",
    });
    expect(created).toMatchObject({
      status: "created",
      group: {
        workspaceId: ws.own,
        name: "Marketing Team",
        description: "Text",
        memberCount: 0,
        version: 1,
      },
    });
    if (created.status !== "created") return;
    const { id } = created.group;
    expect(
      await changeGroup(actor("admin"), ws.own, id, { version: 1, name: "M" }),
    ).toMatchObject({
      status: "changed",
      group: { name: "M", description: "Text", version: 2 },
    });
    const conflict = { status: "version_conflict", currentVersion: 2 };
    expect(
      await changeGroup(actor("admin"), ws.own, id, { version: 1, name: "N" }),
    ).toEqual(conflict);
    expect(await deleteGroup(actor("admin"), ws.own, id, 1)).toEqual(conflict);
    expect(await deleteGroup(actor("admin"), ws.own, id, 2)).toEqual({
      status: "deleted",
    });
    expect(await getGroup(actor("admin"), ws.own, id)).toBeNull();
    expect(
      sql(
        `SELECT string_agg(kind || ' ' || version, ',' ORDER BY seq) FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type = 'group' AND object_id = '${id}'`,
      ),
    ).toBe("upsert 1,upsert 2,delete 2");
    for (const name of [" ", "x".repeat(101)]) {
      expect(await createGroup(actor("admin"), ws.own, { name })).toEqual({
        status: "invalid_name",
      });
    }
  });

  it("takes members of the workspace only, once each", async () => {
    const id = group("Leute");
    const add = (n: Name) => addGroupMember(actor("admin"), ws.own, id, ids[n]);
    expect(await add("ben")).toEqual({ status: "added" });
    expect(await add("anna")).toEqual({ status: "added" });
    expect(await add("guest")).toEqual({ status: "added" });
    expect(await add("anna")).toEqual({ status: "already_member" });
    expect(await add("outsider")).toEqual({ status: "not_workspace_member" });
    expect(attempt(fill(id, "outsider"))).toContain(
      "violates foreign key constraint",
    );
    expect(await getGroup(actor("admin"), ws.own, id)).toMatchObject({
      memberCount: 3,
      version: 1,
    });
    const page = await listGroupMembers(actor("admin"), ws.own, id, {
      limit: 2,
      after: null,
    });
    expect(page).toEqual({
      items: (["anna", "ben"] as const).map((n) => ({
        userId: ids[n],
        name: n,
        email: `${n}-gruppen-${run}@buketz.test`,
        external: false,
        lead: false,
      })),
      next: { name: "ben", id: ids.ben },
      total: 3,
    });
    expect(
      await listGroupMembers(actor("admin"), ws.own, id, {
        limit: 2,
        after: page!.next,
      }),
    ).toMatchObject({
      items: [{ userId: ids.guest, external: true }],
      next: null,
    });
    const remove = () =>
      removeGroupMember(actor("admin"), ws.own, id, ids.guest);
    expect(await remove()).toEqual({ status: "removed" });
    expect(await remove()).toEqual({ status: "unknown_member" });
  });

  it("lists who leads and only the places the reader sees", async () => {
    const hidden = randomUUID(); // only the owner reaches it
    admin(
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${hidden}', '${ws.own}', 'Verborgen ${run}');`,
    );
    const id = group("Übersicht", ["anna", "ben"], {
      [main]: "project_editor",
      [space]: "project_viewer",
      [hidden]: "project_viewer",
    });
    admin(
      `UPDATE app.account_group_member SET lead = true WHERE group_id = '${id}' AND user_id = '${ids.anna}';`,
    );
    const seen = async (n: Name) => {
      const entry = (await listGroupOverview(actor(n), ws.own)).get(id);
      return (
        entry && [entry.leads, entry.places.map((place) => place.id).sort()]
      );
    };
    const all = [main, space, hidden].sort();
    expect(await seen("owner")).toEqual([["anna"], all]);
    const known = all.filter((place) => place !== hidden);
    expect(await seen("lead")).toEqual([["anna"], known]);
    for (const n of ["stranger", "guest", "outsider"] as const) {
      expect(await seen(n), n).toBeUndefined();
    }
  });

  it("is for whoever manages members, in person and with a second factor", async () => {
    const id = group("Zu", ["anna"]);
    const refusals: [Actor, string, string][] = [
      [actor("lead"), ws.own, "forbidden"],
      [actor("stranger"), ws.own, "forbidden"],
      [actor("guest"), ws.own, "forbidden"],
      [agent("admin"), ws.own, "forbidden"],
      [actor("unproven"), ws.own, "totp_required"],
      [actor("outsider"), ws.own, "not_found"],
      [actor("instance"), ws.own, "not_found"],
      // An own workspace does not open the group of another one.
      [actor("outsider"), ws.other, "not_found"],
    ];
    for (const [who, workspace, status] of refusals) {
      const label = `${status} ${JSON.stringify(who)}`;
      if (workspace === ws.own) {
        expect(await createGroup(who, workspace, { name: "x" }), label).toEqual(
          { status },
        );
      }
      expect(
        await changeGroup(who, workspace, id, { version: 1, name: "x" }),
        label,
      ).toEqual({ status });
      expect(await deleteGroup(who, workspace, id, 1), label).toEqual({
        status,
      });
      expect(await addGroupMember(who, workspace, id, ids.ben), label).toEqual({
        status,
      });
      expect(
        await removeGroupMember(who, workspace, id, ids.anna),
        label,
      ).toEqual({ status });
    }
    // The same past the operations. The second factor is a matter of the operation.
    for (const who of [
      actor("lead"),
      actor("stranger"),
      actor("outsider"),
      agent("admin"),
    ]) {
      const label = JSON.stringify(who);
      expect(
        acting(
          who,
          `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${randomUUID()}', '${ws.own}', 'x');`,
        ),
        label,
      ).toContain("row-level security");
      expect(acting(who, fill(id, "ben")), label).toContain(
        "row-level security",
      );
      expect(
        acting(
          who,
          `DELETE FROM app.account_group_member WHERE group_id = '${id}'; \\echo :ROW_COUNT
UPDATE app.account_group SET name = 'x' WHERE id = '${id}'; \\echo :ROW_COUNT
DELETE FROM app.account_group WHERE id = '${id}'; \\echo :ROW_COUNT`,
        ).split("\n"),
        label,
      ).toEqual(["0", "0", "0"]);
    }
    expect(
      acting(
        actor("admin"),
        `UPDATE app.account_group SET workspace_id = '${ws.other}' WHERE id = '${id}';`,
      ),
    ).toContain("permission denied");
  });
});

describe("a role of a group in a place", () => {
  it("is what every member has, as long as they belong to it", async () => {
    const place = project("Rolle");
    const id = group("Bearbeiter");
    await addGroupMember(actor("admin"), ws.own, id, ids.anna);
    let from = position();
    const added = await addPlaceGroup("project", actor("lead"), place, {
      groupId: id,
      roleId: roles.editor,
    });
    expect(added).toMatchObject({
      status: "added",
      group: { id, memberCount: 1, roleId: roles.editor, version: 1 },
    });
    expect(access("anna", from)).toEqual([`access_gained project ${place}`]);
    expect(may(actor("anna"), place, "edit")).toBe(true);
    expect(may(actor("anna"), place, "manage")).toBe(false);
    for (const n of ["ben", "stranger", "admin", "outsider"] as const) {
      expect(may(actor(n), place, "view"), n).toBe(false);
    }
    expect(await getProject(actor("anna"), place)).toMatchObject({
      roleName: sql(`SELECT name FROM app.role WHERE id = '${roles.editor}'`),
    });

    // Responsible and claimed like by a member of its own.
    const claimed = await task(place, "anna", "anna");
    expect(
      (await call("POST", `/tasks/${claimed}/claim`, "anna", {})).status,
    ).toBe(201);
    expect(isClaimed(claimed)).toBe(true);
    expect(await listProjectPeople(actor("lead"), place)).toContainEqual({
      id: ids.anna,
      name: "anna",
      assignable: true,
    });

    from = position();
    expect(
      await removeGroupMember(actor("admin"), ws.own, id, ids.anna),
    ).toEqual({ status: "removed" });
    expect(may(actor("anna"), place, "view")).toBe(false);
    expect((await call("GET", `/tasks/${claimed}`, "anna")).status).toBe(404);
    expect(assigneeOf(claimed)).toBeNull();
    expect(isClaimed(claimed)).toBe(false);
    expect(access("anna", from)).toEqual([`access_lost project ${place}`]);
    // That is also all that the account itself is told.
    const told = await listChanges(actor("anna"), ws.own, {
      after: from,
      limit: 100,
    });
    expect(told).toMatchObject({
      status: "ok",
      items: [{ kind: "access_lost", type: "project", id: place }],
    });
    expect(
      sql(
        `SELECT string_agg(object_type || ' ' || object_id, ',' ORDER BY object_type) FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type IN ('group', 'project_group')`,
      ),
    ).toBe(`group ${id},project_group ${id}`);
  });

  it("counts beside others, the strongest wins", async () => {
    const place = project("Beide");
    const id = group("Starke", ["ben"], { [place]: "project_editor" });
    let from = position();
    expect(
      await addProjectMember(actor("lead"), place, {
        userId: ids.ben,
        roleId: roles.viewer,
      }),
    ).toEqual({ status: "added" });
    expect(may(actor("ben"), place, "edit")).toBe(true);
    expect(
      await listProjectMembersPage(actor("lead"), place, {
        limit: 100,
        after: null,
      }),
    ).toMatchObject({
      items: [
        {
          userId: ids.ben,
          roleId: roles.editor,
          ownRoleId: roles.viewer,
          groups: [{ id, name: `Starke ${run}`, roleId: roles.editor }],
        },
        { userId: ids.lead, ownRoleId: roles.manager, groups: [] },
      ],
    });

    // The membership of its own goes, nothing is lost.
    const kept = await task(place, "ben");
    expect(await removeProjectMember(actor("lead"), place, ids.ben)).toEqual({
      status: "removed",
    });
    expect(assigneeOf(kept)).toBe("ben");
    expect(access("ben", from)).toEqual([]);
    expect(await removeProjectMember(actor("lead"), place, ids.ben)).toEqual({
      status: "unknown_member",
    });

    // The group goes, the weaker role of its own stays.
    admin(join(place, "ben", "project_viewer"));
    from = position();
    expect(
      await removePlaceGroup("project", actor("lead"), place, id, 1),
    ).toEqual({ status: "removed" });
    expect(may(actor("ben"), place, "view")).toBe(true);
    expect(may(actor("ben"), place, "edit")).toBe(false);
    expect(assigneeOf(kept)).toBeNull();
    expect(access("ben", from)).toEqual([]);
  });

  it("changes against its version and takes with a weaker one what needs more", async () => {
    const place = project("Schwächer");
    const id = group("Wechsel", ["anna"], { [place]: "project_editor" });
    const change = (roleId: string, version: number) =>
      changePlaceGroupRole("project", actor("lead"), place, id, {
        roleId,
        version,
      });
    const lost = await task(place, "anna");
    const from = position();
    expect(await change(roles.commenter, 1)).toMatchObject({
      status: "changed",
      group: { roleId: roles.commenter, version: 2 },
    });
    expect(assigneeOf(lost)).toBeNull();
    expect(may(actor("anna"), place, "comment")).toBe(true);
    expect(access("anna", from)).toEqual([]);
    const conflict = { status: "version_conflict", currentVersion: 2 };
    expect(await change(roles.editor, 1)).toEqual(conflict);
    expect(
      await removePlaceGroup("project", actor("lead"), place, id, 1),
    ).toEqual(conflict);
    expect(await change(randomUUID(), 2)).toEqual({ status: "invalid_role" });
    expect(await change(sql(`SELECT ${role("admin")}`), 2)).toEqual({
      status: "invalid_role",
    });
  });

  it("keeps a task that another place of the group allows to edit", async () => {
    const [one, two] = [project("Eins"), project("Zwei")];
    const id = group("Zwei Orte", ["anna"], {
      [one]: "project_editor",
      [two]: "project_editor",
    });
    const shared = await task(one, "anna");
    admin(
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${shared}', '${two}', '${ws.own}');`,
    );
    await removePlaceGroup("project", actor("lead"), one, id, 1);
    expect(assigneeOf(shared)).toBe("anna");
    // Now both at once.
    admin(giveRole(one, id, "project_editor"));
    await removeGroupMember(actor("admin"), ws.own, id, ids.anna);
    expect(assigneeOf(shared)).toBeNull();
  });

  it("counts for teamspaces and for the people a task or a page would reach", async () => {
    const [from, to] = [project("Von"), project("Nach")];
    const id = group("Leser", ["cara", "ben"], {
      [space]: "project_viewer",
      [to]: "project_viewer",
    });
    const page = await listTeamspaceMembersPage(actor("cara"), space, {
      limit: 2,
      after: null,
    });
    expect(page).toMatchObject({
      items: [
        { userId: ids.ben, email: null, ownRoleId: null, groups: [{ id }] },
        { userId: ids.cara, roleId: roles.viewer },
      ],
      next: { id: ids.cara },
    });
    const moved = await task(from, "lead");
    const { body } = await call(
      "GET",
      `/tasks/${moved}/projects/${to}/preview`,
      "lead",
    );
    expect(JSON.stringify(body)).toContain(ids.ben);
    expect(JSON.stringify(body)).toContain(ids.cara);

    const created = await call("POST", `/projects/${from}/pages`, "lead", {
      title: `Seite ${run}`,
      type: sql(
        `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' AND active ORDER BY id LIMIT 1`,
      ),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const readers = await call(
      "GET",
      `/pages/${created.body.id}/place/preview?projectId=${to}`,
      "lead",
    );
    expect(
      (readers.body.newReaders as { id: string }[]).map(({ id }) => id),
    ).toEqual([ids.ben, ids.cara]);
  });
});

describe("who gives a role", () => {
  it("manages the place, in person", async () => {
    const id = group("Vergabe", ["cara"], { [main]: "project_editor" });
    const other = group("Weitere");
    const add = (who: Actor, groupId = other, roleId = roles.viewer) =>
      addPlaceGroup("project", who, main, { groupId, roleId });
    // The editor cannot give any role, least of all that of a manager.
    for (const who of [
      actor("cara"),
      actor("admin"),
      actor("stranger"),
      actor("outsider"),
      actor("instance"),
      agent("lead"),
    ]) {
      const label = JSON.stringify(who);
      const forbidden = { status: "forbidden" };
      expect(await add(who, other, roles.manager), label).toEqual(forbidden);
      expect(
        await changePlaceGroupRole("project", who, main, id, {
          roleId: roles.manager,
          version: 1,
        }),
        label,
      ).toEqual(forbidden);
      expect(
        await removePlaceGroup("project", who, main, id, 1),
        label,
      ).toEqual(forbidden);
      expect(
        acting(who, giveRole(main, other, "project_manager")),
        label,
      ).toContain("row-level security");
      expect(
        acting(
          who,
          `UPDATE app.place_group SET role_id = ${role("project_manager")} WHERE group_id = '${id}'; \\echo :ROW_COUNT
DELETE FROM app.place_group WHERE group_id = '${id}'; \\echo :ROW_COUNT`,
        ).split("\n"),
        label,
      ).toEqual(["0", "0"]);
    }
    // A project is no teamspace, and what is foreign or unknown does not exist.
    expect(
      await addPlaceGroup("teamspace", actor("lead"), main, {
        groupId: other,
        roleId: roles.viewer,
      }),
    ).toEqual({ status: "forbidden" });
    const unknown = { status: "unknown_group" };
    expect(await add(actor("lead"), randomUUID())).toEqual(unknown);
    expect(
      await addPlaceGroup("project", actor("outsider"), abroad, {
        groupId: other,
        roleId: roles.viewer,
      }),
    ).toEqual(unknown);
    expect(await add(actor("lead"), id)).toEqual({ status: "already_added" });
    expect(await add(actor("owner"))).toMatchObject({ status: "added" });
    // Neither the place nor the group of a role can be exchanged.
    expect(
      acting(
        actor("lead"),
        `UPDATE app.place_group SET group_id = '${id}' WHERE group_id = '${other}';`,
      ),
    ).toContain("permission denied");
  });

  it("gives none with rights they do not hold there", async () => {
    // Manages the place without editing it.
    const steward = randomUUID();
    const place = project("Schwache Leitung");
    admin(`INSERT INTO app.role (id, workspace_id, key, name, level) VALUES ('${steward}', '${ws.own}', 'steward', 'Leitung', 'project');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${steward}', 'project.view'), ('${steward}', 'project.manage');
INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id) VALUES ('${place}', '${ws.own}', '${ids.stranger}', '${steward}');`);
    const id = group("Zu stark");
    const add = (roleId: string) =>
      addPlaceGroup("project", actor("stranger"), place, {
        groupId: id,
        roleId,
      });
    for (const roleId of [roles.commenter, roles.editor, roles.manager]) {
      expect(await add(roleId)).toEqual({ status: "role_not_assignable" });
    }
    expect(
      acting(actor("stranger"), giveRole(place, id, "project_editor")),
    ).toContain("row-level security");
    const offered = await listPlaceGroups("project", actor("stranger"), place);
    expect(offered.status === "ok" && offered.roles.map((r) => r.id)).toEqual([
      roles.viewer,
      steward,
    ]);
    expect(await add(roles.viewer)).toMatchObject({ status: "added" });
    expect(
      await changePlaceGroupRole("project", actor("stranger"), place, id, {
        roleId: roles.editor,
        version: 1,
      }),
    ).toEqual({ status: "role_not_assignable" });
    expect(
      acting(
        actor("stranger"),
        `UPDATE app.place_group SET role_id = ${role("project_manager")} WHERE place_id = '${place}';`,
      ),
    ).toContain("row-level security");
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${place}' AND user_id = '${ids.stranger}';`,
    );
  });
});

describe("filling a group that has roles", () => {
  const refused = { status: "group_not_assignable" };
  const add = (by: Name, id: string, n: Name) =>
    addGroupMember(actor(by), ws.own, id, ids[n]);

  it("takes the rights of its roles, not only the management of members", async () => {
    const place = project("Geheim");
    const id = group("Zugang", ["cara"], { [place]: "project_editor" });
    // Exactly this: nothing about the place, its name or how many there are.
    expect(await add("admin", id, "ben")).toEqual(refused);
    expect(await add("admin", id, "admin")).toEqual(refused);
    for (const n of ["ben", "admin"] as const) {
      const out = acting(actor("admin"), fill(id, n));
      expect(out).toContain("row-level security");
      expect(out).not.toContain(place);
      expect(out).not.toContain("Geheim");
    }
    expect(may(actor("admin"), place, "view")).toBe(false);

    // A weaker role in the place is not enough, the same one is.
    admin(join(place, "admin", "project_viewer"));
    expect(await add("admin", id, "ben")).toEqual(refused);
    await changeProjectMemberRole(
      actor("lead"),
      place,
      ids.admin,
      roles.editor,
    );
    expect(await add("admin", id, "ben")).toEqual({ status: "added" });
    // It takes them in every place of the group.
    admin(giveRole(project("Auch geheim"), id, "project_viewer"));
    expect(await add("admin", id, "stranger")).toEqual(refused);
    expect(await add("owner", id, "stranger")).toEqual({ status: "added" });

    // Everything else needs no right in the places.
    await removeProjectMember(actor("lead"), place, ids.admin);
    expect(
      await removeGroupMember(actor("admin"), ws.own, id, ids.stranger),
    ).toEqual({ status: "removed" });
    expect(
      await changeGroup(actor("admin"), ws.own, id, { version: 1, name: "Z" }),
    ).toMatchObject({ status: "changed" });
    expect(await deleteGroup(actor("admin"), ws.own, id, 2)).toEqual({
      status: "deleted",
    });
  });

  it("sees a role that is given at the same moment", async () => {
    const place = project("Gleichzeitig");
    const id = group("Rennen");
    const giving = psqlConnection("postgres");
    let output = "";
    giving.stdout!.on("data", (chunk) => (output += String(chunk)));
    giving.stdin!.write(
      `BEGIN;\n${giveRole(place, id, "project_editor")}\n\\echo ran\n`,
    );
    await waitFor(
      async () => output,
      (text) => text.includes("ran"),
      10_000,
      50,
    );
    const operation = add("admin", id, "admin");
    // Past the operation, in a session that has begun its statement before the role is there.
    const direct = psqlConnection();
    let answer = "";
    direct.stdout!.on("data", (chunk) => (answer += String(chunk)));
    direct.stdin!.end(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.admin}', true);
${fill(id, "admin")}
COMMIT;
\\echo done\n`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(answer).not.toContain("done");
    giving.stdin!.end("COMMIT;\n");
    expect(await operation).toEqual(refused);
    expect(
      await waitFor(
        async () => answer,
        (text) => text.includes("done"),
        10_000,
        50,
      ),
    ).toContain("row-level security");
    expect(may(actor("admin"), place, "view")).toBe(false);
  });
});

describe("every other way to lose a role", () => {
  it("ends with the workspace membership, told once per place", async () => {
    const [both, alone] = [project("Doppelt"), project("Nur Gruppe")];
    group("Ende 1", ["anna"], {
      [both]: "project_editor",
      [alone]: "project_editor",
    });
    group("Ende 2", ["anna"], { [alone]: "project_viewer" });
    admin(join(both, "anna", "project_editor"));
    const tasks = [await task(both, "anna"), await task(alone, "anna")];
    const from = position();
    expect(
      await removeMember(
        new Headers({ "x-account": ids.admin }),
        ws.own,
        ids.anna,
      ),
    ).toEqual({ status: "removed" });
    expect(access("anna", from)).toEqual(
      [
        `access_lost project ${both}`,
        `access_lost project ${alone}`,
        `access_lost workspace ${ws.own}`,
      ].sort(),
    );
    expect(tasks.map(assigneeOf)).toEqual([null, null]);
    expect(
      sql(
        `SELECT count(*) FROM app.account_group_member WHERE user_id = '${ids.anna}' AND workspace_id = '${ws.own}'`,
      ),
    ).toBe("0");
    // Coming back brings no group back.
    admin(joinWorkspace("anna"));
    expect(may(actor("anna"), alone, "view")).toBe(false);
  });

  it("ends with the group", async () => {
    const [one, two] = [project("Gruppe 1"), project("Gruppe 2")];
    const id = group("Weg", ["anna", "ben"], {
      [one]: "project_editor",
      [two]: "project_editor",
    });
    admin(join(one, "ben", "project_editor"));
    const tasks = [await task(one, "anna"), await task(one, "ben")];
    const from = position();
    expect(await deleteGroup(actor("admin"), ws.own, id, 1)).toEqual({
      status: "deleted",
    });
    expect(access("anna", from)).toEqual(
      [`access_lost project ${one}`, `access_lost project ${two}`].sort(),
    );
    expect(access("ben", from)).toEqual([`access_lost project ${two}`]);
    expect(tasks.map(assigneeOf)).toEqual([null, "ben"]);
  });

  it("ends with the place, and roles that arise together open it once", () => {
    const place = project("Kurz");
    const [one, two] = [group("A", ["anna"]), group("B", ["anna"])];
    let from = position();
    admin(
      `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  SELECT '${place}', '${ws.own}', 'project', g, ${role("project_viewer")} FROM unnest(ARRAY[${list([one, two])}]::uuid[]) g;`,
    );
    expect(access("anna", from)).toEqual([`access_gained project ${place}`]);
    from = position();
    admin(`DELETE FROM app.project WHERE id = '${place}';`);
    expect(access("anna", from)).toEqual([`access_lost project ${place}`]);
  });

  it("does not concern an owner, whose ownership may end first", async () => {
    const place = project("Inhaber");
    const id = group("Mit Inhaber", ["cara"], { [place]: "project_viewer" });
    const setRole = (key: string) =>
      admin(
        `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.cara}';`,
      );
    let from = position();
    setRole("owner");
    expect(access("cara", from)).not.toContain(
      `access_gained project ${place}`,
    );
    const responsible = await task(place, "cara");
    from = position();
    await removeGroupMember(actor("owner"), ws.own, id, ids.cara);
    await addGroupMember(actor("owner"), ws.own, id, ids.cara);
    expect(access("cara", from)).toEqual([]);
    expect(assigneeOf(responsible)).toBe("cara");
    setRole("member");
    expect(access("cara", from)).not.toContain(`access_lost project ${place}`);
    // The group lets her read, not edit.
    expect(assigneeOf(responsible)).toBeNull();
    setRole("owner");
    from = position();
    admin(leaveWorkspace("cara"));
    expect(
      access("cara", from).filter((entry) => entry.endsWith(place)),
    ).toEqual([`access_lost project ${place}`]);
    admin(joinWorkspace("cara"));
  });

  it("is noticed when two ways end at the same moment", async () => {
    const place = project("Zwei Wege");
    const id = group("Weg 2", ["anna"], { [place]: "project_editor" });
    admin(join(place, "anna", "project_editor"));
    const lost = await task(place, "anna");
    const from = position();
    const leaving = psqlConnection("postgres");
    let output = "";
    leaving.stdout!.on("data", (chunk) => (output += String(chunk)));
    leaving.stdin!.write(
      `BEGIN;\nDELETE FROM app.account_group_member WHERE group_id = '${id}';\n\\echo ran\n`,
    );
    await waitFor(
      async () => output,
      (text) => text.includes("ran"),
      10_000,
      50,
    );
    const removing = removeProjectMember(actor("lead"), place, ids.anna);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    leaving.stdin!.end("COMMIT;\n");
    expect(await removing).toEqual({ status: "removed" });
    expect(access("anna", from)).toEqual([`access_lost project ${place}`]);
    expect(assigneeOf(lost)).toBeNull();
  });
});

describe("the last manager of a place", () => {
  const kept = "the last manager of a place stays";
  const account = (name: string, n: Name) =>
    JSON.parse(
      acting(actor("instance"), `SELECT app.${name}('${ids[n]}');`),
    ) as { status: string; places?: { id: string; places: number }[] };

  it("can be one through a group and then stays on every way", async () => {
    const place = project("Leitung");
    const id = group("Leitende", ["cara"], { [place]: "project_manager" });
    const lastManager = { status: "last_manager" };
    // The one who manages by its own membership can go.
    expect(await removeProjectMember(actor("cara"), place, ids.lead)).toEqual({
      status: "removed",
    });

    expect(
      await removeGroupMember(actor("admin"), ws.own, id, ids.cara),
    ).toEqual(lastManager);
    expect(await deleteGroup(actor("admin"), ws.own, id, 1)).toEqual(
      lastManager,
    );
    expect(
      await removePlaceGroup("project", actor("cara"), place, id, 1),
    ).toEqual(lastManager);
    expect(
      await changePlaceGroupRole("project", actor("cara"), place, id, {
        roleId: roles.editor,
        version: 1,
      }),
    ).toEqual(lastManager);
    expect(
      await removeMember(
        new Headers({ "x-account": ids.admin }),
        ws.own,
        ids.cara,
      ),
    ).toEqual({ status: "last_project_manager" });
    for (const statement of [
      leaveWorkspace("cara"),
      `DELETE FROM app.auth_user WHERE id = '${ids.cara}';`,
      `DELETE FROM app.account_group_member WHERE group_id = '${id}';`,
    ]) {
      expect(attempt(statement), statement).toContain(kept);
    }
    for (const action of ["lock_account", "delete_account"]) {
      expect(account(action, "cara"), action).toMatchObject({
        status: "last_holder",
        places: [{ id: ws.own, places: 1 }],
      });
    }

    // A locked one does not count, an unlocked one does.
    admin(fill(id, "ben"));
    expect(account("lock_account", "ben").status).toBe("locked");
    expect(
      await removeGroupMember(actor("admin"), ws.own, id, ids.cara),
    ).toEqual(lastManager);
    expect(account("unlock_account", "ben").status).toBe("unlocked");
    expect(
      await removeGroupMember(actor("admin"), ws.own, id, ids.cara),
    ).toEqual({ status: "removed" });
    expect(may(actor("ben"), place, "manage")).toBe(true);
    admin(join(place, "lead", "project_manager"));
  });

  it("is no empty group", async () => {
    const place = project("Leer");
    const id = group("Niemand", [], { [place]: "project_manager" });
    expect(await removeProjectMember(actor("lead"), place, ids.lead)).toEqual({
      status: "last_manager",
    });
    expect(
      await removePlaceGroup("project", actor("lead"), place, id, 1),
    ).toEqual({ status: "removed" });
  });

  it("does not keep an account whose place somebody else manages", async () => {
    const place = project("Gelöscht");
    const gone = randomUUID();
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${gone}', 'gone', 'gone-gruppen-${run}@buketz.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${gone}', ${role("member")});`);
    const id = group("Mit Gelöschtem", [], { [place]: "project_manager" });
    admin(
      `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${id}', '${ws.own}', '${gone}');`,
    );
    const from = position();
    expect(
      acting(
        actor("instance"),
        `SELECT app.delete_account('${gone}') ->> 'status';`,
      ),
    ).toBe("deleted");
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.account_group_member WHERE user_id = '${gone}') || ' ' ||
                (SELECT string_agg(object_type, ',' ORDER BY object_type) FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from} AND account_id = '${gone}' AND kind = 'access_lost')`,
      ),
    ).toBe("0 project,workspace");
    // Nor does it come back into a group.
    expect(
      attempt(
        `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${id}', '${ws.own}', '${gone}');`,
      ),
    ).toContain("the account is locked or deleted");
    admin(`DELETE FROM app.account_event WHERE target_id = '${gone}';
DELETE FROM app.auth_user WHERE id = '${gone}';`);
  });
});

describe("who sees groups", () => {
  let place = "";
  let visible = "";
  let hidden = "";
  beforeEach(() => {
    place = project("Sicht");
    visible = group("Sichtbar", ["anna", "ben"], { [place]: "project_viewer" });
    hidden = group("Verborgen", ["cara"]);
  });

  it("are those who manage members or a place, and those who see it in one", async () => {
    const seen = async (who: Actor) => {
      const page = await listGroups(who, ws.own);
      return page === null
        ? null
        : page.items
            .map(({ id }) => id)
            .filter((id) => id === visible || id === hidden)
            .sort();
    };
    const all = [visible, hidden].sort();
    for (const n of ["admin", "owner", "lead"] as const) {
      expect(await seen(actor(n)), n).toEqual(all);
      expect(
        (await listGroupMembers(actor(n), ws.own, hidden, {
          limit: 100,
          after: null,
        }))!.items,
        n,
      ).toHaveLength(1);
    }
    expect(await seen(actor("anna"))).toEqual([visible]);
    expect(await getGroup(actor("anna"), ws.own, visible)).toMatchObject({
      memberCount: 2,
    });
    expect(await getGroup(actor("anna"), ws.own, hidden)).toBeNull();
    // Addresses are for those who manage the groups.
    expect(
      (await listGroupMembers(actor("anna"), ws.own, visible, {
        limit: 100,
        after: null,
      }))!.items,
    ).toMatchObject([{ email: null }, { email: null }]);
    // A guest finds none, not even one who manages a place, and so cannot name one either.
    for (const n of ["stranger", "guest"] as const) {
      expect(await seen(actor(n)), n).toEqual([]);
      expect(await getGroup(actor(n), ws.own, visible), n).toBeNull();
      expect(
        await listGroupMembers(actor(n), ws.own, visible, {
          limit: 100,
          after: null,
        }),
        n,
      ).toBeNull();
    }
    expect(
      await listGroupCandidates("project", actor("guest"), second),
    ).toEqual([]);
    expect(
      await addPlaceGroup("project", actor("guest"), second, {
        groupId: visible,
        roleId: roles.viewer,
      }),
    ).toEqual({ status: "unknown_group" });
    expect(
      acting(actor("guest"), giveRole(second, visible, "project_viewer")),
    ).toContain("row-level security");
    for (const n of ["outsider", "instance"] as const) {
      expect(await seen(actor(n)), n).toBeNull();
      expect(await getGroup(actor(n), ws.own, visible), n).toBeNull();
      expect(await getGroup(actor(n), ws.other, visible), n).toBeNull();
    }
    expect((await listGroups(actor("admin"), ws.own))!.denied).toBeNull();
    expect((await listGroups(actor("anna"), ws.own))!.denied).toBe("forbidden");
  });

  it("holds for the rows and the entries of the sequence as well", () => {
    const rows = (who: Actor) =>
      acting(
        who,
        `SELECT (SELECT count(*) FROM app.account_group WHERE id IN (${list([visible, hidden])})) || ' ' ||
       (SELECT count(*) FROM app.account_group_member WHERE group_id IN (${list([visible, hidden])})) || ' ' ||
       (SELECT count(*) FROM app.place_group WHERE group_id IN (${list([visible, hidden])})) || ' ' ||
       (SELECT count(DISTINCT object_id) FROM app.change WHERE object_type = 'group' AND object_id IN (${list([visible, hidden])}));`,
      );
    // The roles in a place are for those who see the place, also from an admin.
    expect(rows(actor("admin"))).toBe("2 3 0 2");
    expect(rows(actor("lead"))).toBe("2 3 1 2");
    expect(rows(actor("anna"))).toBe("1 2 1 1");
    for (const n of ["stranger", "guest", "outsider", "instance"] as const) {
      expect(rows(actor(n)), n).toBe("0 0 0 0");
    }
  });

  it("lists the groups of a place and those that can still be added", async () => {
    const groups = await listPlaceGroups("project", actor("anna"), place);
    expect(groups).toMatchObject({
      status: "ok",
      groups: [{ id: visible, memberCount: 2, roleId: roles.viewer }],
      canManage: false,
    });
    expect(
      await listPlaceGroups("project", actor("lead"), place),
    ).toMatchObject({ canManage: true });
    const candidates = await listGroupCandidates(
      "project",
      actor("lead"),
      place,
    );
    expect(candidates).toContainEqual({
      id: hidden,
      name: `Verborgen ${run}`,
      description: "",
      memberCount: 1,
      externalCount: 0,
    });
    expect(candidates!.map(({ id }) => id)).not.toContain(visible);
    for (const n of ["stranger", "admin", "outsider", "instance"] as const) {
      expect(await listPlaceGroups("project", actor(n), place), n).toEqual({
        status: "forbidden",
      });
      expect(await listGroupCandidates("project", actor(n), place), n).toBe(
        null,
      );
    }
    expect(
      await listGroupCandidates("project", actor("anna"), place),
    ).toBeNull();
  });
});

describe("a token", () => {
  it("has the roles through groups within its restriction", async () => {
    const [inside, outside] = [project("Drin"), project("Draußen")];
    group("Mit Token", ["cara"], {
      [inside]: "project_editor",
      [outside]: "project_editor",
    });
    const limited = { accountId: ids.cara, tokenId: randomUUID() };
    admin(
      `INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${limited.tokenId}', '${ids.cara}', 'eng', 'gruppen-${run}', 'x', '{}', ARRAY['${inside}']::uuid[]);`,
    );
    expect(may(limited, inside, "edit")).toBe(true);
    expect(may(limited, inside, "manage")).toBe(false);
    expect(may(limited, outside, "view")).toBe(false);
    expect(may(agent("cara"), outside, "edit")).toBe(true);
    // Reading stays possible, for what the token reaches.
    expect(await listPlaceGroups("project", limited, inside)).toMatchObject({
      status: "ok",
      canManage: false,
    });
    expect(await listPlaceGroups("project", limited, outside)).toEqual({
      status: "forbidden",
    });
  });
});
