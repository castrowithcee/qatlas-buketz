import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  addGroupMember,
  addPlaceGroup,
  listNewPlaceGroups,
  listPlaceGroups,
} from "@/lib/groups";
import type { Permission } from "@/lib/permissions";
import {
  addPersonalMember,
  listPersonalMembersPage,
} from "@/lib/personal/members";
import {
  addProjectMember,
  changeProjectMemberRole,
  listProjectMembersPage,
} from "@/lib/projects/members";
import {
  changeRole,
  copyRole,
  createRole,
  deleteRole,
  getRole,
  listRoles,
  type RoleLevel,
} from "@/lib/roles";
import { createApiTokenValue } from "@/lib/tokens/token";
import { changeMemberRole, listMembers } from "@/lib/workspaces/members";
import { baseUrl, psql, psqlConnection, psqlSession, waitFor } from "./stack";

// Creating, changing and deleting own roles, and what that does to whoever has one. The operations run
// against the runtime role through psql-db.ts; what they work on is created and removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkWorkspacePermission: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
}));

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "admin",
  "unproven", // admin without a second factor
  "steward", // own role with roles.manage alone
  "clerk", // own role with members.manage alone
  "lead", // member, manages every project
  "anna", // member
  "ben", // member
  "guest",
  "stranger", // account without any workspace
  "outsider", // owner of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const held = { steward: randomUUID(), clerk: randomUUID() };
const foreign = randomUUID(); // own role of the other workspace, for places
const token = { id: randomUUID(), ...createApiTokenValue() }; // of anna
const ownerToken = { id: randomUUID(), ...createApiTokenValue() };
const outsiderToken = { id: randomUUID(), ...createApiTokenValue() };
const status = randomUUID();

const VIEW: Permission[] = ["project.view"];
const COMMENT: Permission[] = [...VIEW, "project.comment"];
const EDIT: Permission[] = [...COMMENT, "project.edit", "project.history"];
const MANAGE: Permission[] = [...EDIT, "project.manage"];

const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const predefined = (key: string) => sql(`SELECT ${role(key)}`);
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const as = (n: Name) => new Headers({ "x-account": ids[n] });
const begin = (n: Name) =>
  `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null`;
/** Statements of the runtime role for the account, in one transaction. */
const acting = (n: Name, statements: string) =>
  psqlSession("buketz_app", `${begin(n)}\n${statements}\nCOMMIT;`);
const array = (permissions: string[]) =>
  `ARRAY[${permissions.map((p) => `'${p}'`).join(",")}]::text[]`;
const changeSql = (id: string, version: number, permissions: string[]) =>
  `SELECT app.change_role('${ws.own}', '${id}', ${version}, 'Direkt ${randomUUID()}', ${array(permissions)});`;

const joinWorkspace = (n: Name, roleId: string, workspace = ws.own) =>
  `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${workspace}', '${ids[n]}', ${roleId});`;
const join = (place: string, n: Name, roleId: string) =>
  `INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id) VALUES ('${place}', '${ws.own}', '${ids[n]}', ${roleId});`;
const giveGroup = (place: string, group: string, roleId: string) =>
  `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) VALUES ('${place}', '${ws.own}', 'project', '${group}', ${roleId});`;

const title = () => `Rolle ${randomUUID()}`;
/** An own role that the owner creates. */
async function own(level: RoleLevel, permissions: Permission[]) {
  const created = await createRole(actor("owner"), ws.own, {
    level,
    name: title(),
    permissions,
  });
  if (created.status !== "created") throw new Error(created.status);
  return created.role;
}
/** A project that the lead manages, or nobody. */
function project(name: string, led = true) {
  const id = randomUUID();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name} ${run}');
${led ? join(id, "lead", role("project_manager")) : ""}`);
  return id;
}
function group(...members: Name[]) {
  const id = randomUUID();
  admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Gruppe ${id}');
${members
  .map(
    (n) =>
      `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${id}', '${ws.own}', '${ids[n]}');`,
  )
  .join("\n")}`);
  return id;
}
function task(place: string, assignee: Name) {
  const id = randomUUID();
  admin(`BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id) VALUES ('${id}', '${ws.own}', 'Aufgabe ${run}', '${status}');
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${place}', '${ws.own}');
UPDATE app.task SET assignee_id = '${ids[assignee]}' WHERE id = '${id}';
COMMIT;`);
  return id;
}
const assigneeOf = (id: string) =>
  names.find(
    (n) =>
      ids[n] === sql(`SELECT assignee_id FROM app.task WHERE id = '${id}'`),
  ) ?? null;
const may = (n: Name, place: string, permission: string) =>
  acting(n, `SELECT app.has_place_permission('${place}', '${permission}');`) ===
  "t";
const roleIn = (place: string, n: Name) =>
  sql(
    `SELECT role_id FROM app.place_member WHERE place_id = '${place}' AND user_id = '${ids[n]}'`,
  );
const workspaceRoleOf = (n: Name) =>
  sql(
    `SELECT role_id FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}'`,
  );
const position = () =>
  Number(
    sql(
      `SELECT coalesce(max(last_seq), 0) FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
const recorded = (after: number) =>
  sql(
    `SELECT string_agg(object_type || ' ' || object_id || ' ' || kind, ',' ORDER BY seq) FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${after}`,
  ).split(",");

/** Holds the statements of an account open until the end of the returned promise. */
async function during<T>(
  n: Name,
  statement: string,
  meanwhile: () => Promise<T>,
): Promise<T> {
  const session = psqlConnection("buketz_app");
  let output = "";
  session.stdout!.on("data", (chunk) => (output += String(chunk)));
  session.stdin!.write(`${begin(n)}\n${statement}\n\\echo written\n`);
  await waitFor(
    async () => output,
    (text) => text.includes("written"),
    10_000,
  );
  expect(output).not.toContain("ERROR");
  const result = meanwhile();
  // Time to run into the lock.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  session.stdin!.end("COMMIT;\n");
  return result;
}

beforeAll(() => {
  const tokens = [
    ["anna", token],
    ["owner", ownerToken],
    ["outsider", outsiderToken],
  ] as const;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-verwalten-${run}@qatlas-one.test', true, ${n !== "unproven"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names
    .filter((n) => n !== "unproven")
    .map((n) => `('x', 'x', '${ids[n]}', true)`)
    .join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Verwalten 1 ${run}'), ('${ws.other}', 'Verwalten 2 ${run}');
INSERT INTO app.role (id, workspace_id, level, key, name) VALUES
  ('${held.steward}', '${ws.own}', 'workspace', 'steward', 'Rollenpflege'),
  ('${held.clerk}', '${ws.own}', 'workspace', 'clerk', 'Kontenpflege'),
  ('${foreign}', '${ws.other}', 'project', 'foreign', 'Fremde Rolle');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${held.steward}', 'roles.manage'), ('${held.clerk}', 'members.manage'), ('${foreign}', 'project.view');
${joinWorkspace("owner", role("owner"))}
${joinWorkspace("admin", role("admin"))}
${joinWorkspace("unproven", role("admin"))}
${joinWorkspace("steward", `'${held.steward}'`)}
${joinWorkspace("clerk", `'${held.clerk}'`)}
${joinWorkspace("lead", role("member"))}
${joinWorkspace("anna", role("member"))}
${joinWorkspace("ben", role("member"))}
${joinWorkspace("guest", role("guest"))}
${joinWorkspace("outsider", role("owner"), ws.other)}
INSERT INTO app.task_status (id, workspace_id, name, category, position) VALUES ('${status}', '${ws.own}', 'Offen ${run}', 'open', 1);
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${tokens.map(([n, it]) => `('${it.id}', '${ids[n]}', '${n} ${run}', '${it.hash}', '${it.displayPrefix}')`).join(",")};`);
});

afterAll(() => {
  const accounts = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  // Ends the roles of the workspace while they are used everywhere.
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.account_event WHERE target_id IN (${accounts});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("managing own roles", () => {
  it("creates, changes, copies and deletes against the version", async () => {
    const from = position();
    const name = title();
    const created = await createRole(actor("steward"), ws.own, {
      level: "place",
      name: `  ${name} `,
      permissions: [...COMMENT].reverse(),
    });
    expect(created).toEqual({
      status: "created",
      role: {
        id: expect.any(String),
        level: "place",
        name,
        permissions: COMMENT,
        predefined: false,
        usage: { members: 0, groups: 0, invitations: 0 },
        version: 1,
        canChange: true,
      },
    });
    if (created.status !== "created") return;
    const { id } = created.role;
    const change = (version: number, input: object) =>
      changeRole(actor("steward"), ws.own, id, { version, ...input });
    expect(await change(1, { permissions: EDIT })).toMatchObject({
      status: "changed",
      role: { name, permissions: EDIT, version: 2 },
    });
    const conflict = { status: "version_conflict", currentVersion: 2 };
    expect(await change(1, { name: "Zu spät" })).toEqual(conflict);
    expect(
      await deleteRole(actor("steward"), ws.own, id, {
        version: 1,
        replacementId: null,
      }),
    ).toEqual(conflict);
    expect(
      await copyRole(actor("steward"), ws.own, id, name.toUpperCase()),
    ).toEqual({ status: "name_taken" });
    const copy = await copyRole(actor("steward"), ws.own, id, `${name} 2`);
    expect(copy).toMatchObject({
      status: "created",
      role: { level: "place", permissions: EDIT },
    });
    expect(
      await deleteRole(actor("steward"), ws.own, id, {
        version: 2,
        replacementId: null,
      }),
    ).toEqual({ status: "deleted" });
    expect(await getRole(actor("owner"), ws.own, id)).toBeNull();
    expect(recorded(from).filter((it) => it.includes(id))).toEqual([
      `role ${id} upsert`,
      `role ${id} upsert`,
      `role ${id} delete`,
    ]);
  });

  it("refuses names and permissions that no role can have", async () => {
    const create = (level: RoleLevel, name: string, permissions: string[]) =>
      createRole(actor("owner"), ws.own, {
        level,
        name,
        permissions: permissions as Permission[],
      });
    expect(await create("place", " ", VIEW)).toEqual({
      status: "invalid_name",
    });
    // Those of the predefined ones as well, but only of the level.
    expect(await create("place", "LESER", VIEW)).toEqual({
      status: "name_taken",
    });
    expect(await create("workspace", "Leser", [])).toMatchObject({
      status: "created",
    });
    const refused = { status: "invalid_permissions" };
    for (const permissions of [
      [],
      ["project.comment"],
      ["project.view", "project.edit"],
      ["project.view", "project.manage"],
      ["project.view", "usage.view"],
      ["no.such"],
    ]) {
      expect(
        await create("place", title(), permissions),
        String(permissions),
      ).toEqual(refused);
    }
    for (const permission of ["places.manage", "project.view"]) {
      expect(await create("workspace", title(), [permission])).toEqual(refused);
    }
    expect(
      acting(
        "owner",
        `SELECT app.create_role('${ws.own}', '${randomUUID()}', 'workspace', 'Direkt', ARRAY['places.manage']);
SELECT app.create_role('${ws.own}', '${randomUUID()}', 'project', 'Direkt', ARRAY['project.edit']);`,
      ).split("\n"),
    ).toEqual(["invalid_permissions", "invalid_permissions"]);
  });

  it("copies the predefined roles and never changes them", async () => {
    for (const key of ["owner", "member", "project_editor"]) {
      const id = predefined(key);
      expect(
        await changeRole(actor("owner"), ws.own, id, {
          version: 1,
          name: title(),
        }),
      ).toEqual({ status: "predefined" });
      expect(
        await deleteRole(actor("owner"), ws.own, id, {
          version: 1,
          replacementId: null,
        }),
      ).toEqual({ status: "predefined" });
    }
    const copy = await copyRole(
      actor("owner"),
      ws.own,
      predefined("owner"),
      title(),
    );
    expect(copy).toMatchObject({ status: "created" });
    if (copy.status !== "created") return;
    expect(copy.role.permissions).toContain("roles.manage");
    expect(copy.role.permissions).not.toContain("places.manage");
  });

  it("is only for a person with the right and a second factor", async () => {
    const { id } = await own("place", VIEW);
    const refused: [Actor, string][] = [
      ...(["anna", "ben", "guest", "clerk"] as const).map(
        (n) => [actor(n), "forbidden"] as [Actor, string],
      ),
      [actor("unproven"), "totp_required"],
      [actor("stranger"), "not_found"],
      [actor("outsider"), "not_found"],
      [{ accountId: ids.owner, tokenId: ownerToken.id }, "forbidden"],
    ];
    for (const [who, status] of refused) {
      const label = JSON.stringify(who);
      expect(
        await createRole(who, ws.own, {
          level: "place",
          name: title(),
          permissions: VIEW,
        }),
        label,
      ).toEqual({ status });
      expect(
        await changeRole(who, ws.own, id, { version: 1, name: title() }),
        label,
      ).toEqual({ status });
      expect(
        await deleteRole(who, ws.own, id, { version: 1, replacementId: null }),
        label,
      ).toEqual({ status });
      expect(["forbidden", "not_found", "totp_required"], label).toContain(
        (await copyRole(who, ws.own, id, title())).status,
      );
    }
    // The same past the operations.
    for (const n of ["anna", "ben", "clerk", "stranger", "outsider"] as const) {
      expect(
        acting(
          n,
          `${changeSql(id, 1, EDIT)}
SELECT app.delete_role('${ws.own}', '${id}', 1, NULL);
SELECT app.create_role('${ws.own}', '${randomUUID()}', 'project', 'Direkt', ARRAY['project.view']);`,
        ).split("\n"),
        n,
      ).toEqual(["forbidden", "forbidden", "forbidden"]);
    }
    expect(
      acting(
        "owner",
        `SELECT set_config('buketz.acting_token', '${ownerToken.id}', true) \\g /dev/null
${changeSql(id, 1, EDIT)}`,
      ),
    ).toBe("forbidden");
    // Nobody writes the tables themselves.
    expect(
      acting(
        "owner",
        `UPDATE app.role SET name = 'x'; \\echo :ROW_COUNT
DELETE FROM app.role; \\echo :ROW_COUNT
DELETE FROM app.role_permission; \\echo :ROW_COUNT`,
      ).split("\n"),
    ).toEqual(["0", "0", "0"]);
    for (const insert of [
      `INSERT INTO app.role (workspace_id, key, name) VALUES ('${ws.own}', 'direct', 'Direkt');`,
      `INSERT INTO app.role_permission (role_id, permission) VALUES ('${id}', 'project.edit');`,
    ]) {
      expect(acting("owner", insert)).toContain("row-level security");
    }
  });

  it("keeps the roles of another workspace out", async () => {
    const missing = { status: "not_found" };
    expect(await getRole(actor("owner"), ws.own, foreign)).toBeNull();
    expect(
      await changeRole(actor("owner"), ws.own, foreign, {
        version: 1,
        name: title(),
      }),
    ).toEqual(missing);
    expect(
      await deleteRole(actor("owner"), ws.own, foreign, {
        version: 1,
        replacementId: null,
      }),
    ).toEqual(missing);
    expect(await copyRole(actor("owner"), ws.own, foreign, title())).toEqual(
      missing,
    );
    expect(acting("owner", changeSql(foreign, 1, EDIT))).toBe("not_found");
    const place = project("Ohne Fremdes");
    expect(
      await addProjectMember(actor("lead"), place, {
        userId: ids.anna,
        roleId: foreign,
      }),
    ).toEqual({ status: "invalid_role" });
    expect(acting("lead", join(place, "anna", `'${foreign}'`))).toContain(
      "not a project role of the workspace",
    );
    const { id } = await own("place", VIEW);
    expect(await getRole(actor("outsider"), ws.other, id)).toBeNull();
    expect(
      await deleteRole(actor("owner"), ws.own, id, {
        version: 1,
        replacementId: foreign,
      }),
    ).toEqual({ status: "invalid_replacement" });
  });
});

describe("what a role may take in", () => {
  it("is what the actor holds, for a role of the workspace", async () => {
    const steward = actor("steward");
    const refused = { status: "permission_not_held" };
    expect(
      await createRole(steward, ws.own, {
        level: "workspace",
        name: title(),
        permissions: ["members.manage"],
      }),
    ).toEqual(refused);
    // The own one, the one of somebody else and one that is stronger already.
    for (const [id, permissions] of [
      [held.steward, ["roles.manage", "members.manage"]],
      [held.clerk, ["members.manage", "roles.manage"]],
      [held.clerk, []],
    ] as [string, Permission[]][]) {
      expect(
        await changeRole(steward, ws.own, id, { version: 1, permissions }),
      ).toEqual(refused);
      expect(acting("steward", changeSql(id, 1, permissions))).toBe(
        refused.status,
      );
    }
    expect(
      await deleteRole(steward, ws.own, held.clerk, {
        version: 1,
        replacementId: predefined("guest"),
      }),
    ).toEqual(refused);
    const page = (await listRoles(steward, ws.own))!;
    expect(page.grantable).toEqual(["roles.manage", ...MANAGE]);
    const canChange = (id: string) =>
      page.items.find((it) => it.id === id)!.canChange;
    expect(canChange(held.steward)).toBe(true);
    expect(canChange(held.clerk)).toBe(false);
    expect(canChange(predefined("guest"))).toBe(false);
  });

  it("is what the actor holds wherever a role of a place is used", async () => {
    const place = project("Verborgen");
    const { id } = await own("place", VIEW);
    // The one the actor has itself, then one of somebody else or of a group.
    for (const use of [
      join(place, "steward", `'${id}'`),
      join(place, "anna", `'${id}'`),
      giveGroup(place, group("ben"), `'${id}'`),
    ]) {
      admin(use);
      const answer = await changeRole(actor("steward"), ws.own, id, {
        version: 1,
        permissions: EDIT,
      });
      // Exactly this: nothing about the place or how many there are.
      expect(answer).toEqual({ status: "permission_not_held_where_used" });
      expect(acting("steward", changeSql(id, 1, COMMENT))).toBe(
        "permission_not_held_where_used",
      );
      expect(may("steward", place, "project.edit")).toBe(false);
      admin(
        `DELETE FROM app.place_member WHERE role_id = '${id}'; DELETE FROM app.place_group WHERE role_id = '${id}';`,
      );
    }
    admin(join(place, "anna", `'${id}'`));
    expect(
      await deleteRole(actor("steward"), ws.own, id, {
        version: 1,
        replacementId: predefined("project_editor"),
      }),
    ).toEqual({ status: "replacement_not_assignable" });
    // With the rights in the place it may, an owner has them everywhere.
    admin(join(place, "steward", role("project_commenter")));
    expect(
      await changeRole(actor("steward"), ws.own, id, {
        version: 1,
        permissions: COMMENT,
      }),
    ).toMatchObject({ status: "changed" });
    expect(may("anna", place, "project.comment")).toBe(true);
    expect(
      await changeRole(actor("owner"), ws.own, id, {
        version: 2,
        permissions: EDIT,
      }),
    ).toMatchObject({ status: "changed" });
    expect(may("anna", place, "project.edit")).toBe(true);
  });

  it("gives whoever manages the members no more rights", async () => {
    const strong = await own("workspace", ["members.manage", "usage.view"]);
    const place = project("Nur für andere");
    const refused = { status: "role_not_assignable" };
    for (const n of ["clerk", "anna"] as const) {
      const before = workspaceRoleOf(n);
      expect(
        await changeMemberRole(as("clerk"), ws.own, ids[n], strong.id),
        n,
      ).toEqual(refused);
      expect(
        acting(
          "clerk",
          `UPDATE app.workspace_member SET role_id = '${strong.id}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
        ),
        n,
      ).toMatch(/beyond the rights|row-level security/);
      expect(workspaceRoleOf(n)).toBe(before);
    }
    expect(
      acting(
        "clerk",
        `INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id) VALUES ('neu-${run}@qatlas-one.test', 'neu-${run}', now() + interval '1 day', '${ws.own}', '${strong.id}');`,
      ),
    ).toContain("beyond the rights");

    // A group with a role in a place neither.
    const editors = await own("place", EDIT);
    const id = group();
    admin(giveGroup(place, id, `'${editors.id}'`));
    expect(await addGroupMember(actor("clerk"), ws.own, id, ids.clerk)).toEqual(
      { status: "forbidden" },
    );
    expect(await addGroupMember(actor("admin"), ws.own, id, ids.clerk)).toEqual(
      { status: "group_not_assignable" },
    );

    // Neither contents nor the names of places, and what it may give is offered alone.
    const list = await listMembers(as("clerk"), ws.own);
    expect(list.status === "ok" && list.roles.map((it) => it.id)).toEqual(
      expect.arrayContaining([held.clerk, predefined("guest")]),
    );
    expect(JSON.stringify(list)).not.toContain(strong.id);
    const said =
      JSON.stringify([list, await listRoles(actor("clerk"), ws.own)]) +
      acting("clerk", "SELECT id, workspace_id, kind FROM app.place;");
    expect(said).not.toContain(place);
    expect(said).not.toContain("Nur für andere");
    expect(may("clerk", place, "project.view")).toBe(false);
  });
});

describe("whoever has a role that changes", () => {
  it("loses the right at once, also with a token, a webhook and a claim", async () => {
    const place = project("Entzug");
    const other = project("Auch Entzug");
    const managers = await own("place", MANAGE);
    admin(`${join(place, "anna", `'${managers.id}'`)}
${giveGroup(other, group("ben"), `'${managers.id}'`)}`);
    const [annas, bens, leads] = [
      task(place, "anna"),
      task(other, "ben"),
      task(place, "lead"),
    ];
    admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.anna}', true), set_config('buketz.acting_token', '${token.id}', true);
INSERT INTO app.task_claim (task_id, workspace_id, expires_at) VALUES ('${annas}', '${ws.own}', now() + interval '1 hour');
COMMIT;`);
    const claimed = () =>
      sql(
        `SELECT coalesce(bool_or(app.claim_holds(task_id, created_by, created_by_token, expires_at)), false) FROM app.task_claim WHERE task_id = '${annas}'`,
      ) === "t";
    const webhook = () =>
      sql(`SELECT app.may_run_webhook('${ids.anna}', '${place}')`) === "t";
    const write = () =>
      fetch(new URL(`/api/v1/projects/${place}/tasks`, baseUrl), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token.token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify({ title: `Mit Token ${run}` }),
      });
    expect((await write()).status).toBe(201);
    expect([claimed(), webhook()]).toEqual([true, true]);

    const from = position();
    expect(
      await changeRole(actor("owner"), ws.own, managers.id, {
        version: 1,
        permissions: COMMENT,
      }),
    ).toMatchObject({ status: "changed" });
    expect((await write()).status).toBe(403);
    expect([claimed(), webhook()]).toEqual([false, false]);
    expect([annas, bens, leads].map(assigneeOf)).toEqual([null, null, "lead"]);
    expect(may("anna", place, "project.view")).toBe(true);
    expect(recorded(from)).toEqual(
      expect.arrayContaining([
        `task ${annas} upsert`,
        `task ${bens} upsert`,
        `project_member ${ids.anna} upsert`,
        `role ${managers.id} upsert`,
      ]),
    );
    expect(recorded(from).some((it) => it.startsWith("project_group"))).toBe(
      true,
    );
  });

  it("keeps the assignment while another way allows editing", async () => {
    const place = project("Zweiter Weg");
    const editors = await own("place", EDIT);
    admin(`${join(place, "anna", role("project_editor"))}
${giveGroup(place, group("anna", "ben"), `'${editors.id}'`)}`);
    const [annas, bens] = [task(place, "anna"), task(place, "ben")];
    await changeRole(actor("owner"), ws.own, editors.id, {
      version: 1,
      permissions: VIEW,
    });
    expect([assigneeOf(annas), assigneeOf(bens)]).toEqual(["anna", null]);
  });

  it("loses the use of its personal area with the role of the workspace", async () => {
    const users = await own("workspace", ["personal.use"]);
    const before = workspaceRoleOf("ben");
    const area = randomUUID();
    admin(
      `UPDATE app.workspace_member SET role_id = '${users.id}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids.ben}';`,
    );
    expect(
      acting(
        "ben",
        `SELECT app.create_own_project('${ws.own}', '${area}', 'Eigenes ${run}');`,
      ),
    ).toBe("t");
    acting("ben", join(area, "anna", role("project_editor")));
    const annas = task(area, "anna");
    expect(
      await changeRole(actor("owner"), ws.own, users.id, {
        version: 1,
        permissions: [],
      }),
    ).toMatchObject({ status: "changed" });
    expect(assigneeOf(annas)).toBeNull();
    expect(may("anna", area, "project.edit")).toBe(false);
    expect(may("ben", area, "project.edit")).toBe(false);
    expect(may("ben", area, "project.view")).toBe(true);
    admin(
      `UPDATE app.workspace_member SET role_id = '${before}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids.ben}';`,
    );
  });

  it("stays the last manager of a place", async () => {
    const managers = await own("place", MANAGE);
    const place = project("Letzte Leitung", false);
    const uses = [
      join(place, "anna", `'${managers.id}'`),
      giveGroup(place, group("ben"), `'${managers.id}'`),
    ];
    const refused = { status: "last_manager" };
    for (const use of uses) {
      admin(use);
      expect(
        await changeRole(actor("owner"), ws.own, managers.id, {
          version: 1,
          permissions: EDIT,
        }),
      ).toEqual(refused);
      expect(
        await deleteRole(actor("owner"), ws.own, managers.id, {
          version: 1,
          replacementId: predefined("project_editor"),
        }),
      ).toEqual(refused);
      const direct = acting("owner", changeSql(managers.id, 1, EDIT));
      expect(direct).toContain("the last manager of a place stays");
      expect(direct).not.toContain(place);
      expect(await getRole(actor("owner"), ws.own, managers.id)).toMatchObject({
        version: 1,
        permissions: MANAGE,
      });
      admin(
        `BEGIN; SET LOCAL session_replication_role = replica; DELETE FROM app.place_member WHERE place_id = '${place}'; COMMIT;`,
      );
    }
    admin(join(place, "lead", role("project_manager")));
    expect(
      await changeRole(actor("owner"), ws.own, managers.id, {
        version: 1,
        permissions: EDIT,
      }),
    ).toMatchObject({ status: "changed" });
  });

  it("stays the last one to manage the members", async () => {
    const both = await own("workspace", ["members.manage", "roles.manage"]);
    const small = randomUUID();
    // A workspace that only the own role still manages.
    admin(`INSERT INTO app.workspace (id, name) VALUES ('${small}', 'Verwalten 3 ${run}');
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE app.role SET workspace_id = '${small}' WHERE id = '${both.id}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${small}', '${ids.anna}', '${both.id}');
COMMIT;`);
    const refused = { status: "last_admin" };
    expect(
      await changeRole(actor("anna"), small, both.id, {
        version: 1,
        permissions: ["roles.manage"],
      }),
    ).toEqual(refused);
    expect(
      await deleteRole(actor("anna"), small, both.id, {
        version: 1,
        replacementId: predefined("guest"),
      }),
    ).toEqual(refused);
    expect(
      sql(
        `SELECT count(*) FROM app.role_permission WHERE role_id = '${both.id}'`,
      ),
    ).toBe("2");
    admin(`DELETE FROM app.workspace WHERE id = '${small}';`);
  });
});

describe("deleting a role that is used", () => {
  it("takes a replacement for members, groups and open invitations", async () => {
    const guests = await own("workspace", []);
    const email = `offen-${run}@qatlas-one.test`;
    admin(
      `INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id) VALUES ('${email}', 'offen-${run}', now() + interval '1 day', '${ws.own}', '${guests.id}');`,
    );
    const invited = () =>
      sql(`SELECT role_id FROM app.invitation WHERE email = '${email}'`);
    const remove = (id: string, replacementId: string | null) =>
      deleteRole(actor("admin"), ws.own, id, { version: 1, replacementId });
    expect(await remove(guests.id, null)).toEqual({ status: "role_in_use" });
    expect(invited()).toBe(guests.id);
    for (const id of [guests.id, predefined("project_viewer"), randomUUID()]) {
      expect(await remove(guests.id, id)).toEqual({
        status: "invalid_replacement",
      });
    }
    // Nobody gets what the actor does not hold.
    expect(await remove(guests.id, predefined("owner"))).toEqual({
      status: "replacement_not_assignable",
    });
    expect(await remove(guests.id, predefined("guest"))).toEqual({
      status: "deleted",
    });
    expect(invited()).toBe(predefined("guest"));

    const place = project("Ersatz");
    const editors = await own("place", EDIT);
    const id = group("ben");
    admin(`${join(place, "anna", `'${editors.id}'`)}
${giveGroup(place, id, `'${editors.id}'`)}`);
    const [annas, bens] = [task(place, "anna"), task(place, "ben")];
    expect(await getRole(actor("admin"), ws.own, editors.id)).toMatchObject({
      usage: { members: 1, groups: 1, invitations: 0 },
    });
    expect(await remove(editors.id, null)).toEqual({ status: "role_in_use" });
    expect(await remove(editors.id, predefined("project_commenter"))).toEqual({
      status: "deleted",
    });
    expect(roleIn(place, "anna")).toBe(predefined("project_commenter"));
    expect(
      sql(`SELECT role_id FROM app.place_group WHERE group_id = '${id}'`),
    ).toBe(predefined("project_commenter"));
    expect([assigneeOf(annas), assigneeOf(bens)]).toEqual([null, null]);
  });
});

describe("where a role is offered and shown", () => {
  it("offers own roles in the places of the team alone", async () => {
    const place = project("Auswahl");
    const { id } = await own("place", COMMENT);
    const offers = (roles: { id: string }[]) => roles.some((r) => r.id === id);
    const members = await listProjectMembersPage(actor("lead"), place, {
      limit: 100,
      after: null,
    });
    expect(offers(members!.roles)).toBe(true);
    const groups = await listPlaceGroups("project", actor("lead"), place);
    expect(groups.status === "ok" && offers(groups.roles)).toBe(true);
    // Who creates a place gives one there as well.
    expect(
      offers((await listNewPlaceGroups(actor("anna"), ws.own))!.roles),
    ).toBe(true);
    expect(
      await addProjectMember(actor("lead"), place, {
        userId: ids.anna,
        roleId: id,
      }),
    ).toEqual({ status: "added" });
    expect(
      await addPlaceGroup("project", actor("lead"), place, {
        groupId: group("ben"),
        roleId: id,
      }),
    ).toMatchObject({ status: "added" });

    const count = async () =>
      (await getRole(actor("owner"), ws.own, id))!.usage!.members;
    expect(await count()).toBe(1);
    const mine = randomUUID();
    acting(
      "anna",
      `SELECT app.create_own_project('${ws.own}', '${mine}', 'Privat ${run}');`,
    );
    const area = sql(
      `SELECT id FROM app.personal WHERE workspace_id = '${ws.own}' AND owner_id = '${ids.anna}'`,
    );
    for (const list of [
      await listProjectMembersPage(actor("anna"), mine, {
        limit: 100,
        after: null,
      }),
      await listPersonalMembersPage(actor("anna"), area, {
        limit: 100,
        after: null,
      }),
    ]) {
      expect(list!.roles.map((r) => r.id)).toEqual([
        predefined("project_viewer"),
        predefined("project_commenter"),
        predefined("project_editor"),
      ]);
    }
    const input = { userId: ids.ben, roleId: id };
    expect(await addProjectMember(actor("anna"), mine, input)).toEqual({
      status: "invalid_role",
    });
    expect(await addPersonalMember(actor("anna"), area, input)).toEqual({
      status: "invalid_role",
    });
    expect(acting("anna", join(mine, "ben", `'${id}'`))).toContain(
      "takes predefined roles only",
    );
    const viewers = async () =>
      (await getRole(actor("owner"), ws.own, predefined("project_viewer")))!
        .usage;
    const before = await viewers();
    expect(
      await addProjectMember(actor("anna"), mine, {
        userId: ids.ben,
        roleId: predefined("project_viewer"),
      }),
    ).toEqual({ status: "added" });
    expect(
      await changeProjectMemberRole(actor("anna"), mine, ids.ben, id),
    ).toEqual({ status: "invalid_role" });
    // Nothing of a personal area shows in a number.
    expect(await viewers()).toEqual(before);
  });

  it("names a guest only what it has or sees in a place", async () => {
    const place = project("Gast");
    const [seen, unused] = [await own("place", VIEW), await own("place", VIEW)];
    const inWorkspace = await own("workspace", []);
    const known = async (n: Name) =>
      ((await listRoles(actor(n), ws.own))?.items ?? []).map((it) => it.id);
    const all = [seen.id, unused.id, inWorkspace.id, held.clerk];
    const visible = async (n: Name) => {
      const list = await known(n);
      return all.filter((id) => list.includes(id));
    };
    expect(await visible("guest")).toEqual([]);
    admin(`${join(place, "guest", role("project_viewer"))}
${join(place, "anna", `'${seen.id}'`)}`);
    expect(await visible("guest")).toEqual([seen.id]);
    expect(await getRole(actor("guest"), ws.own, unused.id)).toBeNull();
    expect(await getRole(actor("guest"), ws.own, seen.id)).toMatchObject({
      name: seen.name,
      usage: null,
      canChange: false,
    });
    const page = (await listRoles(actor("guest"), ws.own))!;
    expect(page).toMatchObject({ denied: "forbidden", grantable: [] });
    expect(page.items.every((it) => it.usage === null)).toBe(true);
    // The names of the members stay complete.
    const members = await listProjectMembersPage(actor("guest"), place, {
      limit: 100,
      after: null,
    });
    expect(members!.items.map((m) => [m.name, m.roleName])).toEqual([
      ["anna", seen.name],
      [
        "guest",
        sql(`SELECT name FROM app.role WHERE id = ${role("project_viewer")}`),
      ],
      [
        "lead",
        sql(`SELECT name FROM app.role WHERE id = ${role("project_manager")}`),
      ],
    ]);
    // Whoever creates places gives roles there, and only managing the workspace shows all of them.
    expect(await visible("ben")).toEqual([seen.id, unused.id]);
    expect(await visible("clerk")).toEqual(all);
    expect(await listRoles(actor("stranger"), ws.own)).toBeNull();
    expect(await listRoles(actor("outsider"), ws.own)).toBeNull();
  });

  it("answers over the API", async () => {
    const { id, name } = await own("place", COMMENT);
    const get = (path: string, by: { token: string }) =>
      fetch(new URL(`/api/v1/workspaces/${ws.own}/roles${path}`, baseUrl), {
        headers: { Authorization: `Bearer ${by.token}` },
      });
    const one = await get(`/${id}`, ownerToken);
    expect([one.status, await one.json()]).toEqual([
      200,
      {
        id,
        name,
        level: "place",
        permissions: COMMENT,
        predefined: false,
        usage: { members: 0, groups: 0, invitations: 0 },
        version: 1,
      },
    ]);
    const first = (await (await get("?limit=1", ownerToken)).json()) as {
      data: object[];
      nextCursor: string;
    };
    expect(first.data).toEqual([
      { id: expect.any(String), name: expect.any(String) },
    ]);
    const second = (await (
      await get(`?limit=1&cursor=${first.nextCursor}`, ownerToken)
    ).json()) as { data: object[] };
    expect(second.data).not.toEqual(first.data);
    expect((await get("", outsiderToken)).status).toBe(404);
    expect((await get(`/${id}`, outsiderToken)).status).toBe(404);
    expect((await get(`/${foreign}`, ownerToken)).status).toBe(404);
  });
});

describe("at the same moment", () => {
  it("a role is not extended while somebody gives it", async () => {
    const place = project("Gleichzeitig");
    const { id } = await own("place", VIEW);
    expect(
      await during("lead", join(place, "anna", `'${id}'`), () =>
        changeRole(actor("steward"), ws.own, id, {
          version: 1,
          permissions: EDIT,
        }),
      ),
    ).toEqual({ status: "permission_not_held_where_used" });
    expect(may("anna", place, "project.edit")).toBe(false);

    const unused = await own("place", VIEW);
    expect(
      await during("lead", join(place, "ben", `'${unused.id}'`), () =>
        deleteRole(actor("owner"), ws.own, unused.id, {
          version: 1,
          replacementId: null,
        }),
      ),
    ).toEqual({ status: "role_in_use" });
  });

  it("a role is not given with what it has just got", async () => {
    const { id } = await own("workspace", ["members.manage"]);
    const before = workspaceRoleOf("anna");
    // The statement alone, as the operation waits for the workspace before it checks.
    const given = await during(
      "owner",
      changeSql(id, 1, ["members.manage", "usage.view"]),
      () => {
        const session = psqlConnection("buketz_app");
        let output = "";
        session.stdout!.on("data", (chunk) => (output += String(chunk)));
        session.stdin!.end(
          `${begin("clerk")}\nUPDATE app.workspace_member SET role_id = '${id}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids.anna}';\nCOMMIT;\n`,
        );
        return new Promise<string>((resolve) =>
          session.on("close", () => resolve(output)),
        );
      },
    );
    expect(given).toContain("beyond the rights");
    expect(workspaceRoleOf("anna")).toBe(before);
  });
});
