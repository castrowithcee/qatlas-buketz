import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  addGroupMember,
  createGroup,
  deleteGroup,
  getGroup,
  listGroupMembers,
  listGroups,
  removeGroupMember,
} from "@/lib/groups";
import { findPeople } from "@/lib/people";
import {
  WORKSPACE_PERMISSIONS,
  type WorkspacePermission,
} from "@/lib/permissions";
import {
  changeMemberRole,
  listMembers,
  removeMember,
} from "@/lib/workspaces/members";
import { psql, psqlSession } from "./stack";

// Own roles and the split of the management of a workspace. The operations run against the runtime
// role through psql-db.ts; accounts, workspaces and roles are created and removed with SQL.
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
  "keeper", // own role with groups.manage alone
  "recruiter", // own role with members.manage alone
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
const own = { keeper: randomUUID(), recruiter: randomUUID() };
/** Without the right for either side: two members, a foreign account, another workspace. */
const nobody = ["anna", "ben", "stranger", "outsider"] as const;

const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const as = (n: Name) => new Headers({ "x-account": ids[n] });
const join = (workspace: string, n: Name, roleId: string) =>
  `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${workspace}', '${ids[n]}', ${roleId});`;

/** What the account holds in the workspace, in the order of the catalog. */
const held = (n: Name): WorkspacePermission[] => {
  const answer = psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
SELECT coalesce(string_agg(p, ',' ORDER BY n), '') FROM unnest(ARRAY[${WORKSPACE_PERMISSIONS.map((p) => `'${p}'`).join(",")}]) WITH ORDINALITY AS all_of (p, n)
 WHERE app.has_workspace_permission('${ws.own}', p);
COMMIT;`,
  );
  return answer.split(",").filter(Boolean) as WorkspacePermission[];
};

const roleOf = (n: Name) =>
  sql(
    `SELECT coalesce(r.key, r.name) FROM app.workspace_member m JOIN app.role r ON r.id = m.role_id WHERE m.workspace_id = '${ws.own}' AND m.user_id = '${ids[n]}'`,
  );
const roleId = (key: string) => sql(`SELECT ${role(key)}`);

beforeAll(() => {
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-rollen-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Rollen 1 ${run}'), ('${ws.other}', 'Rollen 2 ${run}');
INSERT INTO app.role (id, workspace_id, level, key, name) VALUES
  ('${own.keeper}', '${ws.own}', 'workspace', 'keeper', 'Gruppenpflege'),
  ('${own.recruiter}', '${ws.own}', 'workspace', 'recruiter', 'Kontenpflege');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${own.keeper}', 'groups.manage'), ('${own.recruiter}', 'members.manage');
${join(ws.own, "owner", role("owner"))}
${join(ws.own, "admin", role("admin"))}
${join(ws.own, "keeper", `'${own.keeper}'`)}
${join(ws.own, "recruiter", `'${own.recruiter}'`)}
${join(ws.own, "anna", role("member"))}
${join(ws.own, "ben", role("member"))}
${join(ws.own, "guest", role("guest"))}
${join(ws.other, "outsider", role("owner"))}`);
});

afterAll(() => {
  const accounts = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.account_event WHERE target_id IN (${accounts});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("split management rights", () => {
  it("leaves the predefined roles what they could do", () => {
    const create = [
      "projects.create",
      "teamspaces.create",
      "bases.create",
      "personal.use",
    ];
    const managing = [
      "members.manage",
      "groups.manage",
      "roles.manage",
      "workspace_catalog.manage",
      "workspace_settings.manage",
      "usage.view",
      "audit.view",
    ];
    const sorted = (list: string[]) =>
      WORKSPACE_PERMISSIONS.filter((p) => list.includes(p));
    expect(held("owner")).toEqual(WORKSPACE_PERMISSIONS);
    expect(held("admin")).toEqual(sorted([...managing, ...create]));
    expect(held("anna")).toEqual(sorted(create));
    expect(held("guest")).toEqual([]);
  });

  it("lets groups.manage care for the groups and for no member", async () => {
    expect((await listGroups(actor("keeper"), ws.own))!.denied).toBeNull();
    const created = await createGroup(actor("keeper"), ws.own, {
      name: `Pflege ${run}`,
    });
    expect(created.status).toBe("created");
    if (created.status !== "created") return;
    const { id } = created.group;
    const find = (n: Name) =>
      findPeople(
        actor(n),
        { kind: "group_member", groupId: id },
        { limit: 100 },
      );
    const added = (await find("keeper"))!.items;
    expect(added.map((one) => one.id)).toContain(ids.anna);
    expect(await addGroupMember(actor("keeper"), ws.own, id, ids.anna)).toEqual(
      { status: "added" },
    );
    expect(
      await removeGroupMember(actor("keeper"), ws.own, id, ids.anna),
    ).toEqual({ status: "removed" });

    expect(await listMembers(as("keeper"), ws.own)).toEqual({
      status: "forbidden",
    });
    expect(
      await changeMemberRole(as("keeper"), ws.own, ids.anna, roleId("guest")),
    ).toEqual({ status: "forbidden" });
    expect(await removeMember(as("keeper"), ws.own, ids.anna)).toEqual({
      status: "forbidden",
    });
    expect(roleOf("anna")).toBe("member");
    expect(await deleteGroup(actor("keeper"), ws.own, id, 1)).toEqual({
      status: "deleted",
    });
  });

  it("lets members.manage care for the members and for no group", async () => {
    const created = await createGroup(actor("admin"), ws.own, {
      name: `Fest ${run}`,
    });
    if (created.status !== "created") throw new Error(created.status);
    const { id } = created.group;
    expect((await listMembers(as("recruiter"), ws.own)).status).toBe("ok");
    expect(
      await changeMemberRole(as("recruiter"), ws.own, ids.ben, roleId("guest")),
    ).toEqual({ status: "changed" });
    admin(
      `UPDATE app.workspace_member SET role_id = ${role("member")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.ben}';`,
    );

    expect((await listGroups(actor("recruiter"), ws.own))!.denied).toBe(
      "forbidden",
    );
    // No role in a place and no right for groups: the group does not exist for this account.
    expect(await getGroup(actor("recruiter"), ws.own, id)).toBeNull();
    expect(
      await createGroup(actor("recruiter"), ws.own, { name: `Neu ${run}` }),
    ).toEqual({ status: "forbidden" });
    expect(
      await addGroupMember(actor("recruiter"), ws.own, id, ids.anna),
    ).toEqual({ status: "forbidden" });
    expect(
      await findPeople(
        actor("recruiter"),
        { kind: "group_member", groupId: id },
        { limit: 100 },
      ),
    ).toBeNull();
    expect(
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.recruiter}', true) \\g /dev/null
INSERT INTO app.account_group (workspace_id, name) VALUES ('${ws.own}', 'Direkt ${run}');
COMMIT;`,
      ),
    ).toContain("row-level security");
    expect(await deleteGroup(actor("admin"), ws.own, id, 1)).toEqual({
      status: "deleted",
    });
  });

  it("gives neither side to members, foreign accounts and other workspaces", async () => {
    const created = await createGroup(actor("admin"), ws.own, {
      name: `Zu ${run}`,
    });
    if (created.status !== "created") throw new Error(created.status);
    const { id } = created.group;
    admin(
      `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${id}', '${ws.own}', '${ids.admin}');`,
    );
    for (const n of nobody) {
      const member = n === "anna" || n === "ben";
      const refused = { status: member ? "forbidden" : "not_found" };
      expect(
        await createGroup(actor(n), ws.own, { name: `${n} ${run}` }),
        n,
      ).toEqual(refused);
      expect(await addGroupMember(actor(n), ws.own, id, ids.anna), n).toEqual(
        refused,
      );
      expect(
        await removeGroupMember(actor(n), ws.own, id, ids.admin),
        n,
      ).toEqual(refused);
      expect(await deleteGroup(actor(n), ws.own, id, 1), n).toEqual(refused);
      expect(
        await findPeople(
          actor(n),
          { kind: "group_member", groupId: id },
          { limit: 100 },
        ),
        n,
      ).toBeNull();
      expect(
        await listGroupMembers(actor(n), ws.own, id, {
          limit: 100,
          after: null,
        }),
        n,
      ).toBeNull();
      expect((await listMembers(as(n), ws.own)).status, n).toBe("forbidden");
      expect(await removeMember(as(n), ws.own, ids.admin), n).toEqual({
        status: "forbidden",
      });
    }
    expect(roleOf("admin")).toBe("admin");
    expect(await deleteGroup(actor("admin"), ws.own, id, 1)).toEqual({
      status: "deleted",
    });
  });

  it("keeps whoever manages less from changing or removing an admin", async () => {
    for (const target of ["admin", "owner"] as const) {
      expect(
        await changeMemberRole(
          as("recruiter"),
          ws.own,
          ids[target],
          roleId("guest"),
        ),
        target,
      ).toEqual({ status: "owner_only" });
      expect(
        await removeMember(as("recruiter"), ws.own, ids[target]),
        target,
      ).toEqual({ status: "owner_only" });
      // The database refuses it on its own as well.
      expect(
        psqlSession(
          "buketz_app",
          `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.recruiter}', true) \\g /dev/null
WITH gone AS (DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids[target]}' RETURNING 1)
SELECT count(*) FROM gone;
COMMIT;`,
        ),
        target,
      ).toBe("0");
      expect(roleOf(target)).toBe(target);
    }
    // An admin still changes an admin, as before.
    admin(
      `UPDATE app.workspace_member SET role_id = ${role("admin")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.ben}';`,
    );
    expect(
      await changeMemberRole(as("admin"), ws.own, ids.ben, roleId("member")),
    ).toEqual({ status: "changed" });
  });
});
