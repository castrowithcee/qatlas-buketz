import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountActor } from "@/lib/auth/actor";
import {
  addProjectMember,
  getProject,
  getWorkspaceProjects,
  listProjectMembersPage,
  removeProjectMember,
} from "@/lib/projects";
import { listChanges } from "@/lib/sync";
import { listOutsidePeople, listProjectPeople } from "@/lib/tasks/view";
import { getTeamspace, getWorkspaceTeamspaces } from "@/lib/teamspaces";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  addMember,
  changeMemberRole,
  listMembers,
  removeMember,
  resendInvitation,
  revokeInvitation,
} from "@/lib/workspaces/members";
import { withActingAccount } from "./psql-db";
import { baseUrl, psql, psqlSession } from "./stack";

// The owner of a workspace: a manager of every project and teamspace without being a member of it.
// The operations run against the runtime role through psql-db.ts, everything else over the API.
// Session and TOTP, which the workspace operations check first, are covered by members.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkWorkspacePermission: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
}));
vi.mock("@/lib/auth/config", () => ({
  readAuthEnv: () => ({ publicUrl: new URL("http://app.test") }),
}));

const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, member of no place
  "second", // comes and goes as owner, editor of the shared project
  "admin", // of the workspace, member of no place
  "lead", // member, manages every place
  "outsider", // owner of another workspace
  "instance", // instance admin without membership
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const alone = randomUUID(); // project of the lead alone
const shared = randomUUID(); // project of lead and second
const teamspace = randomUUID(); // of the lead alone
const abroad = randomUUID(); // project in the other workspace
// All of the owner.
const limited = {
  project: createApiTokenValue(),
  teamspace: createApiTokenValue(),
  elsewhere: createApiTokenValue(),
  read: createApiTokenValue(),
};
let pageType = "";

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out).not.toContain("ERROR");
};
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const roleId = (key: string) => sql(`SELECT ${role(key)}`);
const as = (n: Name) => new Headers({ "x-account": ids[n] });
const actor = (n: Name) => accountActor(ids[n]);

/** One transaction of the runtime role for the account. */
const acting = (n: Name, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statements}
COMMIT;`,
  );

function call(method: string, path: string, token: string, body?: object) {
  return fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body && JSON.stringify(body),
  });
}
const api = (method: string, path: string, n: Name, body?: object) =>
  call(method, path, tokens[n].token, body);
type Row = { id: string; version: number } & Record<string, unknown>;
async function ok<T = Row>(response: Response, status = 200): Promise<T> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text) as T;
}
const idsOf = async (response: Response) =>
  (await ok<{ data: Row[] }>(response)).data.map(({ id }) => id).sort();
const create = async (project: string, title: string, assignee?: Name) =>
  ok(
    await api("POST", tasksOf(project), "lead", {
      title,
      ...(assignee ? { assignee: ids[assignee] } : {}),
    }),
    201,
  );
const tasksOf = (project: string) => `/projects/${project}/tasks`;
const assigneeOf = (task: string) =>
  sql(`SELECT assignee_id FROM app.task WHERE id = '${task}'`);

beforeAll(() => {
  const limitedRow = (
    name: keyof typeof limited,
    readOnly: boolean,
    scope: string,
  ) =>
    `('${ids.owner}', '${name} ${run}', '${limited[name].hash}', '${limited[name].displayPrefix}', ${readOnly}, ${scope})`;
  const place = (
    id: string,
    workspace: string,
    kind: string,
    n: Name,
    key: string,
  ) => `('${id}', '${workspace}', '${kind}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n} ${run}', '${n}-owner-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Owner 1 ${run}'), ('${ws.other}', 'Owner 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.owner}', ${role("owner")}), ('${ws.own}', '${ids.second}', ${role("member")}),
  ('${ws.own}', '${ids.admin}', ${role("admin")}), ('${ws.own}', '${ids.lead}', ${role("member")}),
  ('${ws.other}', '${ids.outsider}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${alone}', '${ws.own}', 'Allein ${run}'), ('${shared}', '${ws.own}', 'Geteilt ${run}'), ('${abroad}', '${ws.other}', 'Fremd ${run}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Wissen ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    place(alone, ws.own, "project", "lead", "project_manager"),
    place(shared, ws.own, "project", "lead", "project_manager"),
    place(shared, ws.own, "project", "second", "project_editor"),
    place(teamspace, ws.own, "teamspace", "lead", "project_manager"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', '${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${[
    limitedRow("project", false, `'{}', ARRAY['${alone}']::uuid[]`),
    limitedRow("teamspace", false, `'{}', ARRAY['${teamspace}']::uuid[]`),
    limitedRow("elsewhere", false, `ARRAY['${ws.other}']::uuid[], '{}'`),
    limitedRow("read", true, `ARRAY['${ws.own}']::uuid[], '{}'`),
  ].join(",")};`);
  pageType = sql(
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' AND active ORDER BY position LIMIT 1`,
  );
});

afterAll(() => {
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}));
DELETE FROM app.invitation WHERE email LIKE '%-owner-${run}@buketz.test';
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("an owner without any membership in a place", () => {
  it("finds every project and teamspace of the workspace, an admin none", async () => {
    const projects = `/workspaces/${ws.own}/projects`;
    const teamspaces = `/workspaces/${ws.own}/teamspaces`;
    expect(await idsOf(await api("GET", projects, "owner"))).toEqual(
      [alone, shared].sort(),
    );
    expect(await idsOf(await api("GET", teamspaces, "owner"))).toEqual([
      teamspace,
    ]);
    expect(await idsOf(await api("GET", projects, "admin"))).toEqual([]);
    expect(await idsOf(await api("GET", teamspaces, "admin"))).toEqual([]);
    for (const n of ["outsider", "instance"] as const) {
      expect((await api("GET", projects, n)).status, n).toBe(404);
      expect((await api("GET", teamspaces, n)).status, n).toBe(404);
    }
    expect((await api("GET", tasksOf(abroad), "owner")).status).toBe(404);
  });

  it("is shown without a role and is no member", async () => {
    const listed = await ok<{ data: Row[] }>(
      await api(
        "GET",
        `/workspaces/${ws.own}/projects?fields=id,role`,
        "owner",
      ),
    );
    expect(listed.data).toContainEqual({ id: alone, role: null });
    expect(await getProject(actor("owner"), alone)).toMatchObject({
      roleName: null,
    });
    expect(await getProject(actor("lead"), alone)).toMatchObject({
      roleName: expect.any(String),
    });
    expect(await getTeamspace(actor("owner"), teamspace)).toMatchObject({
      roleName: null,
    });
    const projects = await getWorkspaceProjects(actor("owner"), ws.own);
    expect(projects!.projects.map(({ id }) => id).sort()).toEqual(
      [alone, shared].sort(),
    );
    const teamspaces = await getWorkspaceTeamspaces(actor("owner"), ws.own, {
      archived: false,
    });
    expect(teamspaces!.teamspaces.map(({ id }) => id)).toEqual([teamspace]);
    const members = await listProjectMembersPage(actor("owner"), alone, {
      limit: 100,
      after: null,
    });
    expect(JSON.stringify(members)).toContain(ids.lead);
    expect(JSON.stringify(members)).not.toContain(ids.owner);
  });

  it("reads and edits tasks and pages and manages the places", async () => {
    const task = await create(alone, "Aufgabe");
    const path = `/tasks/${task.id}`;
    expect(await ok(await api("GET", path, "owner"))).toMatchObject({
      title: "Aufgabe",
    });
    await ok(
      await api("PATCH", path, "owner", {
        title: "Vom Owner",
        version: task.version,
      }),
    );
    const page = await ok(
      await api("POST", `/projects/${alone}/pages`, "owner", {
        title: "Seite",
        type: pageType,
      }),
      201,
    );
    await ok(await api("GET", `/pages/${page.id}`, "owner"));
    for (const [place, table, id] of [
      [`/projects/${alone}`, "project", alone],
      [`/teamspaces/${teamspace}`, "teamspace", teamspace],
    ] as const) {
      const version = Number(
        sql(`SELECT version FROM app.${table} WHERE id = '${id}'`),
      );
      await ok(
        await api("PATCH", place, "owner", { name: `Neu ${run}`, version }),
      );
    }
    for (const n of ["admin", "outsider", "instance"] as const) {
      for (const hidden of [
        path,
        `/pages/${page.id}`,
        tasksOf(alone),
        `/teamspaces/${teamspace}`,
      ]) {
        expect((await api("GET", hidden, n)).status, `${n} ${hidden}`).toBe(
          404,
        );
      }
    }
  });

  it("is responsible for tasks and claims them", async () => {
    const task = await create(alone, "Zuständig", "owner");
    expect(assigneeOf(task.id)).toBe(ids.owner);
    await ok(await api("POST", `/tasks/${task.id}/claim`, "owner", {}), 201);

    const people = await listProjectPeople(actor("lead"), alone);
    expect(people).toContainEqual({
      id: ids.owner,
      name: `owner ${run}`,
      assignable: true,
    });
    expect(people!.map(({ id }) => id)).not.toContain(ids.admin);
    expect(await listOutsidePeople(actor("lead"), alone)).toEqual([]);
    expect(
      (
        await api("POST", tasksOf(alone), "lead", {
          title: "x",
          assignee: ids.admin,
        })
      ).status,
    ).toBe(400);
  });

  it("reaches with a restricted token only what the token names", async () => {
    const get = async (token: keyof typeof limited, path: string) =>
      (await call("GET", path, limited[token].token)).status;
    expect(await get("project", tasksOf(alone))).toBe(200);
    expect(await get("project", tasksOf(shared))).toBe(404);
    expect(await get("project", `/teamspaces/${teamspace}`)).toBe(404);
    expect(await get("teamspace", `/teamspaces/${teamspace}`)).toBe(200);
    expect(await get("teamspace", tasksOf(alone))).toBe(404);
    expect(await get("elsewhere", tasksOf(alone))).toBe(404);
    expect(await get("read", tasksOf(shared))).toBe(200);
    expect(
      (
        await call("POST", tasksOf(shared), limited.read.token, {
          title: "x",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call("POST", tasksOf(shared), limited.project.token, {
          title: "x",
        })
      ).status,
    ).toBe(404);
  });
});

describe("the ownership comes and goes", () => {
  const position = () =>
    Number(
      sql(
        `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
      ),
    );
  /** What the change sequence tells the second account about its access. */
  const access = async (after: number) => {
    const result = await listChanges(actor("second"), ws.own, {
      after,
      limit: 100,
    });
    if (result.status !== "ok") throw new Error(result.status);
    return result.items
      .filter(({ kind }) => kind.startsWith("access_"))
      .map(({ kind, type, id }) => `${kind} ${type} ${id}`)
      .sort();
  };
  const setRole = async (key: string) =>
    expect(
      await changeMemberRole(as("owner"), ws.own, ids.second, roleId(key)),
    ).toMatchObject({ status: "changed" });

  it("tells of every place without a membership and keeps what a membership still gives", async () => {
    let from = position();
    await setRole("owner");
    expect(await access(from)).toEqual(
      [
        `access_gained project ${alone}`,
        `access_gained teamspace ${teamspace}`,
      ].sort(),
    );
    const lost = await create(alone, "Verliert", "second");
    const kept = await create(shared, "Behält", "second");
    for (const { id } of [lost, kept]) {
      await ok(await api("POST", `/tasks/${id}/claim`, "second", {}), 201);
    }

    from = position();
    await setRole("member");
    expect(await access(from)).toEqual(
      [
        `access_lost project ${alone}`,
        `access_lost teamspace ${teamspace}`,
      ].sort(),
    );
    expect(assigneeOf(lost.id)).toBe("");
    expect(assigneeOf(kept.id)).toBe(ids.second);
    const holds = (task: string) =>
      sql(
        `SELECT coalesce(bool_or(app.claim_holds(task_id, created_by, created_by_token, expires_at)), false) FROM app.task_claim WHERE task_id = '${task}'`,
      );
    expect(holds(lost.id)).toBe("f");
    expect(holds(kept.id)).toBe("t");
    expect((await api("GET", `/tasks/${lost.id}`, "second")).status).toBe(404);
    expect((await api("GET", `/tasks/${kept.id}`, "second")).status).toBe(200);
  });

  it("does not repeat an access for a membership of an owner", async () => {
    await setRole("owner");
    const task = await create(shared, "Bleibt", "second");
    const from = position();
    expect(
      await removeProjectMember(actor("owner"), shared, ids.second),
    ).toMatchObject({ status: "removed" });
    expect(
      await addProjectMember(actor("owner"), shared, {
        userId: ids.second,
        roleId: roleId("project_viewer"),
      }),
    ).toMatchObject({ status: "added" });
    expect(await access(from)).toEqual([]);
    expect(assigneeOf(task.id)).toBe(ids.second);

    // A viewer cannot be responsible, so with the ownership it ends.
    await setRole("member");
    expect(assigneeOf(task.id)).toBe("");
  });

  it("ends with the membership in the workspace, each place told once", async () => {
    await setRole("owner");
    const task = await create(alone, "Geht", "second");
    const from = position();
    expect(await removeMember(as("owner"), ws.own, ids.second)).toMatchObject({
      status: "removed",
    });
    expect(await access(from)).toEqual(
      [
        `access_lost project ${alone}`,
        `access_lost project ${shared}`,
        `access_lost teamspace ${teamspace}`,
        `access_lost workspace ${ws.own}`,
      ].sort(),
    );
    expect(assigneeOf(task.id)).toBe("");
  });
});

describe("the owners of a workspace", () => {
  it("are out of reach of an admin, in the operations and in the database", async () => {
    const owner = roleId("owner");
    expect(
      await changeMemberRole(as("admin"), ws.own, ids.owner, roleId("member")),
    ).toMatchObject({ status: "owner_only" });
    expect(await removeMember(as("admin"), ws.own, ids.owner)).toMatchObject({
      status: "owner_only",
    });
    for (const who of ["admin", "lead"] as const) {
      expect(
        await changeMemberRole(as("admin"), ws.own, ids[who], owner),
        who,
      ).toMatchObject({ status: "role_not_assignable" });
    }
    expect(
      await addMember(as("admin"), ws.own, {
        email: `second-owner-${run}@buketz.test`,
        roleId: owner,
      }),
    ).toMatchObject({ status: "role_not_assignable" });

    const seen = async (n: Name) => {
      const result = await listMembers(as(n), ws.own);
      if (!("roles" in result)) throw new Error(JSON.stringify(result));
      return {
        owner: result.members.find(({ userId }) => userId === ids.owner)!
          .canChange,
        lead: result.members.find(({ userId }) => userId === ids.lead)!
          .canChange,
        assignable: result.roles.some(({ id }) => id === owner),
      };
    };
    expect(await seen("admin")).toEqual({
      owner: false,
      lead: true,
      assignable: false,
    });
    expect(await seen("owner")).toEqual({
      owner: true,
      lead: true,
      assignable: true,
    });

    const target = `workspace_id = '${ws.own}' AND user_id = '${ids.owner}'`;
    for (const n of ["admin", "lead", "outsider", "instance"] as const) {
      acting(n, `DELETE FROM app.workspace_member WHERE ${target};`);
      acting(
        n,
        `UPDATE app.workspace_member SET role_id = '${roleId("member")}' WHERE ${target};`,
      );
      acting(
        n,
        `UPDATE app.workspace_member SET role_id = '${owner}' WHERE workspace_id = '${ws.own}';`,
      );
    }
    expect(
      sql(
        `SELECT string_agg(user_id::text, ',') FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND role_id = '${owner}'`,
      ),
    ).toBe(ids.owner);
  });

  it("alone touch the invitation of an owner", () => {
    const email = `invited-owner-${run}@buketz.test`;
    const invite = (key: string) =>
      `INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id)
  VALUES ('${email}', '${randomUUID()}', now() + interval '1 day', '${ws.own}', '${roleId(key)}')
  ON CONFLICT (email, workspace_id) WHERE accepted_at IS NULL AND workspace_id IS NOT NULL
  DO UPDATE SET token_hash = excluded.token_hash, role_id = excluded.role_id;`;
    const refused = "beyond the rights of the acting account";
    expect(acting("admin", invite("owner"))).toContain(refused);
    expect(acting("owner", invite("owner"))).toBe("");
    for (const statement of [
      invite("member"),
      `UPDATE app.invitation SET token_hash = 'x${run}' WHERE email = '${email}';`,
      `DELETE FROM app.invitation WHERE email = '${email}';`,
    ]) {
      expect(acting("admin", statement), statement).toContain(refused);
    }
    expect(
      sql(
        `SELECT r.key FROM app.invitation i JOIN app.role r ON r.id = i.role_id WHERE i.email = '${email}'`,
      ),
    ).toBe("owner");
  });

  it("are the only ones to send again and withdraw such an invitation", async () => {
    const mails: string[] = [];
    const deliver = async ({ to, text }: { to: string; text: string }) => {
      mails.push(`${to} ${text}`);
    };
    const invite = async (n: Name, key: string) => {
      const email = `open-${key}-owner-${run}@buketz.test`;
      expect(
        await addMember(
          as(n),
          ws.own,
          { email, roleId: roleId(key), name: "Neu" },
          deliver,
        ),
      ).toMatchObject({ status: "invited", replaced: false });
      return email;
    };
    const open = (email: string) =>
      sql(
        `SELECT id FROM app.invitation WHERE email = '${email}' AND accepted_at IS NULL`,
      );
    const stored = (email: string) =>
      sql(
        `SELECT i.token_hash || ' ' || i.name || ' ' || r.key FROM app.invitation i JOIN app.role r ON r.id = i.role_id WHERE i.email = '${email}'`,
      ).split(" ");

    const ofOwner = await invite("owner", "owner");
    const ofMember = await invite("admin", "member");
    const list = await listMembers(as("admin"), ws.own);
    if (!("invitations" in list)) throw new Error(JSON.stringify(list));
    const changeable = (email: string) =>
      list.invitations.find((entry) => entry.email === email)?.canChange;
    expect(changeable(ofOwner)).toBe(false);
    expect(changeable(ofMember)).toBe(true);

    const id = open(ofOwner);
    const before = stored(ofOwner);
    expect(
      await resendInvitation(as("admin"), ws.own, id, deliver),
    ).not.toMatchObject({ status: "invited" });
    expect(await revokeInvitation(as("admin"), ws.own, id)).toEqual({
      status: "owner_only",
    });
    // The id of an invitation counts in its own workspace alone.
    for (const act of [resendInvitation, revokeInvitation]) {
      expect(await act(as("outsider"), ws.other, id)).toEqual({
        status: "unknown_invitation",
      });
    }
    expect(stored(ofOwner)).toEqual(before);
    expect(mails).toHaveLength(2);

    expect(
      await resendInvitation(as("owner"), ws.own, id, deliver),
    ).toMatchObject({ status: "invited", email: ofOwner, replaced: true });
    expect(mails).toHaveLength(3);
    const after = stored(ofOwner);
    expect(after[0]).not.toBe(before[0]);
    expect(after.slice(1)).toEqual(["Neu", "owner"]);
    for (const [who, email] of [
      ["owner", ofOwner],
      ["admin", ofMember],
    ] as const) {
      const target = open(email);
      expect(await revokeInvitation(as(who), ws.own, target)).toEqual({
        status: "revoked",
      });
      expect(open(email)).toBe("");
      expect(await revokeInvitation(as(who), ws.own, target)).toEqual({
        status: "unknown_invitation",
      });
    }
  });

  it("are never none", async () => {
    expect(await removeMember(as("owner"), ws.own, ids.owner)).toMatchObject({
      status: "last_owner",
    });
    expect(
      await changeMemberRole(as("owner"), ws.own, ids.owner, roleId("admin")),
    ).toMatchObject({ status: "last_owner" });
    const stays = "the last owner of a workspace stays";
    const target = `workspace_id = '${ws.own}' AND user_id = '${ids.owner}'`;
    for (const statement of [
      `DELETE FROM app.workspace_member WHERE ${target};`,
      `UPDATE app.workspace_member SET role_id = ${role("admin")} WHERE ${target};`,
    ]) {
      expect(acting("owner", statement), statement).toContain(stays);
    }
    expect(
      psqlSession(
        "postgres",
        `DELETE FROM app.auth_user WHERE id = '${ids.owner}';`,
      ),
    ).toContain(stays);
  });

  it("are never none, also when two leave at once past the operations", async () => {
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.second}', ${role("owner")});`,
    );
    const leave = (n: Name) =>
      withActingAccount(actor(n), async (client) => {
        await client.query(
          "DELETE FROM app.workspace_member WHERE workspace_id = $1 AND user_id = $2",
          [ws.other, ids[n]],
        );
        await client.query("SELECT pg_sleep(0.5) IS NULL AS slept");
      });
    const results = await Promise.allSettled([
      leave("outsider"),
      leave("second"),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      sql(
        `SELECT count(*) FROM app.workspace_member WHERE workspace_id = '${ws.other}' AND role_id = ${role("owner")}`,
      ),
    ).toBe("1");
  });
});
