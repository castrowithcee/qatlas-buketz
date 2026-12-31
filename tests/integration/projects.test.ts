import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountActor } from "@/lib/auth/actor";
import {
  changeProject,
  createProject,
  getProject,
  listProjects,
} from "@/lib/projects";
import {
  PERMISSIONS,
  PROJECT_PERMISSIONS,
  WORKSPACE_PERMISSIONS,
} from "@/lib/permissions/catalog";
import { psql, psqlSession } from "./stack";

// The operations of src/lib/projects run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

// Database level (policies, triggers, keys) and operation level (src/lib/projects) for project
// visibility and creation. Accounts and workspaces are created and removed with SQL, so the stack
// stays free of test data and of an instance admin.
const run = randomBytes(4).toString("hex");
const names = [
  "a", // member of w1, creates the project (manager)
  "b", // member of w1, viewer of the project
  "c", // member of w1, no project membership
  "ad", // admin of w1, no project membership
  "g", // guest of w1, commenter of the project
  "o", // member of w2
  "ia", // instance admin, no membership
  "d", // member of w1, creates a project at database level
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { w1: randomUUID(), w2: randomUUID() };
const actor = (n: Name) => accountActor(ids[n]);
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");

const wsRole = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = '${key}')`;
const prRole = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'project' AND key = '${key}')`;

// Every line of body is its own transaction for the account (null: no account).
function acting(account: string | null, body: string): string {
  const set = account
    ? `SELECT set_config('buketz.acting_account', '${account}', true);`
    : "";
  const script = body
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => `BEGIN;${set}\n${line}\nCOMMIT;`)
    .join("\n");
  return psqlSession("buketz_app", script);
}
const admin = (sql: string) => psqlSession("postgres", sql);
const scalar = (sql: string) => psql("postgres", sql);

let project: string; // created by a through the operation

beforeAll(async () => {
  const userRows = names
    .map((n) => `('${ids[n]}', '${n}', '${n}-${run}@qatlas-one.test', true)`)
    .join(",");
  const out = admin(
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${userRows};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.ia}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.w1}', 'PR1 ${run}'), ('${ws.w2}', 'PR2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.w1}', '${ids.a}', ${wsRole("member")}),
  ('${ws.w1}', '${ids.b}', ${wsRole("member")}),
  ('${ws.w1}', '${ids.c}', ${wsRole("member")}),
  ('${ws.w1}', '${ids.d}', ${wsRole("member")}),
  ('${ws.w1}', '${ids.ad}', ${wsRole("admin")}),
  ('${ws.w1}', '${ids.g}', ${wsRole("guest")}),
  ('${ws.w2}', '${ids.o}', ${wsRole("member")});`,
  );
  expect(out).not.toContain("ERROR");

  const created = await createProject(actor("a"), ws.w1, "  Alpha   ");
  if (created.status !== "created") throw new Error("setup: no project");
  project = created.project.id;
  const added = admin(
    `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws.w1}', '${ids.b}', ${prRole("project_viewer")}),
  ('${project}', '${ws.w1}', '${ids.g}', ${prRole("project_commenter")});`,
  );
  expect(added).not.toContain("ERROR");
});

afterAll(() => {
  admin(
    `DELETE FROM app.workspace WHERE id IN (${list([ws.w1, ws.w2])});
DELETE FROM app.instance_admin WHERE user_id = '${ids.ia}';
DELETE FROM app.auth_user WHERE id IN (${list(names.map((n) => ids[n]))});`,
  );
});

const countProject = (id: string) =>
  `SELECT 'byid=' || count(*) FROM app.project WHERE id = '${id}';`;
const countListed = (workspace: string) =>
  `SELECT 'list=' || count(*) FROM app.project WHERE workspace_id = '${workspace}';`;
const countMembers = (id: string) =>
  `SELECT 'members=' || count(*) FROM app.project_member WHERE project_id = '${id}';`;

describe("project roles and permissions", () => {
  it("tells workspace and project roles apart and keeps the permission sets apart", () => {
    expect(
      scalar(
        "SELECT string_agg(key, ',' ORDER BY key) FROM app.role WHERE workspace_id IS NULL AND level = 'project'",
      ),
    ).toBe("project_commenter,project_editor,project_manager,project_viewer");
    expect(
      scalar(
        `SELECT count(*) FROM app.role_permission rp JOIN app.role r ON r.id = rp.role_id
          WHERE (r.level = 'project' AND rp.permission NOT IN (${list([...PROJECT_PERMISSIONS])}))
             OR (r.level = 'workspace' AND rp.permission NOT IN (${list([...WORKSPACE_PERMISSIONS])}))`,
      ),
    ).toBe("0");
  });

  it("gives each role the permissions of the weaker ones, explicitly", () => {
    const rows = scalar(
      `SELECT r.key || ':' || string_agg(rp.permission, ',' ORDER BY rp.permission)
         FROM app.role r JOIN app.role_permission rp ON rp.role_id = r.id
        WHERE r.workspace_id IS NULL AND r.level = 'project' GROUP BY r.key ORDER BY r.key`,
    ).split("\n");
    expect(rows).toEqual([
      "project_commenter:project.comment,project.view",
      "project_editor:project.comment,project.edit,project.history,project.view",
      "project_manager:project.comment,project.edit,project.history,project.manage,project.view",
      "project_viewer:project.view",
    ]);
    expect(PERMISSIONS).toHaveLength(18);
  });

  it("answers has_project_permission per account and never counts workspace rights", () => {
    const can = (account: string, permission: string) =>
      acting(
        account,
        `SELECT 'can=' || app.has_project_permission('${project}', '${permission}');`,
      );
    for (const permission of PROJECT_PERMISSIONS) {
      expect(can(ids.a, permission)).toContain("can=true");
      // workspace admin, member without membership, other workspace, instance admin
      for (const who of [ids.ad, ids.c, ids.o, ids.ia]) {
        expect(can(who, permission)).toContain("can=false");
      }
    }
    expect(can(ids.b, "project.view")).toContain("can=true");
    expect(can(ids.b, "project.comment")).toContain("can=false");
    expect(can(ids.g, "project.comment")).toContain("can=true");
    expect(can(ids.g, "project.edit")).toContain("can=false");
    for (const permission of [
      "project.manage",
      "project.edit",
      "project.history",
    ]) {
      expect(can(ids.b, permission)).toContain("can=false");
    }
    // a project role never counts as a workspace right, and vice versa
    const ws1 = (account: string, permission: string) =>
      acting(
        account,
        `SELECT 'can=' || app.has_workspace_permission('${ws.w1}', '${permission}');`,
      );
    for (const permission of PROJECT_PERMISSIONS) {
      expect(ws1(ids.a, permission)).toContain("can=false");
      expect(ws1(ids.ad, permission)).toContain("can=false");
    }
    expect(ws1(ids.a, "projects.create")).toContain("can=true");
    const wsAsProject = acting(
      ids.a,
      `SELECT 'can=' || app.has_project_permission('${project}', 'projects.create');`,
    );
    expect(wsAsProject).toContain("can=false");
  });
});

describe("role levels are enforced by the database", () => {
  it("refuses a project role in a workspace membership or an invitation", () => {
    const out = admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.w2}', '${ids.c}', ${prRole("project_viewer")});
UPDATE app.workspace_member SET role_id = ${prRole("project_manager")} WHERE user_id = '${ids.c}';
INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id)
  VALUES ('lvl-${run}@qatlas-one.test', 'lvl-${run}', now() + interval '1 day', '${ws.w1}', ${prRole("project_editor")});`,
    );
    expect(
      out.match(/role does not belong|role is not a workspace role/g),
    ).toHaveLength(3);
    expect(
      scalar(
        `SELECT count(*) FROM app.workspace_member m JOIN app.role r ON r.id = m.role_id WHERE r.level <> 'workspace'`,
      ),
    ).toBe("0");
    expect(
      scalar(
        `SELECT count(*) FROM app.invitation WHERE email = 'lvl-${run}@qatlas-one.test'`,
      ),
    ).toBe("0");
  });

  it("refuses a workspace role in a project membership", () => {
    const out = admin(
      `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${project}', '${ws.w1}', '${ids.c}', ${wsRole("admin")});
UPDATE app.project_member SET role_id = ${wsRole("member")} WHERE user_id = '${ids.b}';`,
    );
    expect(out.match(/role is not a project role/g)).toHaveLength(2);
  });

  it("refuses a custom project role from the runtime role", () => {
    const out = acting(
      ids.ad,
      `INSERT INTO app.role (workspace_id, key, name, level) VALUES ('${ws.w1}', 'cp', 'CP', 'project');`,
    );
    expect(out).toContain("row-level security");
  });
});

describe("a project member must be a workspace member", () => {
  it("refuses an account outside the workspace", () => {
    const out = admin(
      `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${project}', '${ws.w1}', '${ids.o}', ${prRole("project_viewer")});
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${project}', '${ws.w2}', '${ids.o}', ${prRole("project_viewer")});`,
    );
    expect(out.match(/violates foreign key constraint/g)).toHaveLength(2);
    expect(
      scalar(
        `SELECT count(*) FROM app.project_member WHERE user_id = '${ids.o}'`,
      ),
    ).toBe("0");
  });

  it("ends the project membership when the workspace membership ends", () => {
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.w1}', '${ids.o}', ${wsRole("member")});
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${project}', '${ws.w1}', '${ids.o}', ${prRole("project_viewer")});`,
    );
    expect(acting(ids.o, countProject(project))).toContain("byid=1");
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.w1}' AND user_id = '${ids.o}'`,
    );
    expect(
      scalar(
        `SELECT count(*) FROM app.project_member WHERE user_id = '${ids.o}'`,
      ),
    ).toBe("0");
  });
});

describe("row level security of projects", () => {
  it("shows project and memberships to two members", () => {
    for (const who of [ids.a, ids.b]) {
      const out = acting(
        who,
        `${countProject(project)}\n${countListed(ws.w1)}\n${countMembers(project)}`,
      );
      expect(out).toContain("byid=1");
      expect(out).toContain("list=1");
      expect(out).toContain("members=3");
    }
  });

  it("shows nothing to a workspace member without membership, a workspace admin, another workspace and the instance admin", () => {
    for (const who of [ids.c, ids.ad, ids.o, ids.ia]) {
      const out = acting(
        who,
        `${countProject(project)}\n${countListed(ws.w1)}\n${countMembers(project)}
UPDATE app.project SET name = 'hacked' WHERE id = '${project}';
UPDATE app.project_member SET role_id = ${prRole("project_manager")} WHERE project_id = '${project}';
DELETE FROM app.project_member WHERE project_id = '${project}';
DELETE FROM app.project WHERE id = '${project}';`,
      );
      expect(out, who).toContain("byid=0");
      expect(out, who).toContain("list=0");
      expect(out, who).toContain("members=0");
    }
    expect(scalar(`SELECT name FROM app.project WHERE id = '${project}'`)).toBe(
      "Alpha",
    );
    expect(
      scalar(
        `SELECT count(*) FROM app.project_member WHERE project_id = '${project}'`,
      ),
    ).toBe("3");
  });

  it("lets only project.manage change the project and its memberships", () => {
    for (const who of [ids.b, ids.g]) {
      const out = acting(
        who,
        `UPDATE app.project SET name = 'hacked' WHERE id = '${project}';
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${project}', '${ws.w1}', '${ids.c}', ${prRole("project_viewer")});
UPDATE app.project_member SET role_id = ${prRole("project_manager")} WHERE user_id = '${who}';
DELETE FROM app.project_member WHERE user_id = '${ids.a}';`,
      );
      expect(out).toContain("row-level security");
    }
    expect(scalar(`SELECT name FROM app.project WHERE id = '${project}'`)).toBe(
      "Alpha",
    );
    expect(
      scalar(
        `SELECT string_agg(r.key, ',' ORDER BY r.key) FROM app.project_member m JOIN app.role r ON r.id = m.role_id WHERE m.project_id = '${project}'`,
      ),
    ).toBe("project_commenter,project_manager,project_viewer");
  });

  it("allows no delete of a project, not even for its manager", () => {
    acting(ids.a, `DELETE FROM app.project WHERE id = '${project}';`);
    expect(
      scalar(`SELECT count(*) FROM app.project WHERE id = '${project}'`),
    ).toBe("1");
  });

  it("keeps a project in its workspace", () => {
    const out = admin(
      `UPDATE app.project SET workspace_id = '${ws.w2}' WHERE id = '${project}';`,
    );
    expect(out).toMatch(/cannot change its workspace|foreign key/);
    expect(
      scalar(`SELECT workspace_id FROM app.project WHERE id = '${project}'`),
    ).toBe(ws.w1);
  });

  it("shows and allows nothing without an acting account", () => {
    const out = acting(
      null,
      `SELECT 'p=' || count(*) FROM app.project;
SELECT 'm=' || count(*) FROM app.project_member;
INSERT INTO app.project (workspace_id, name) VALUES ('${ws.w1}', 'nobody-${run}');
UPDATE app.project SET name = 'hacked';
DELETE FROM app.project_member;`,
    );
    expect(out).toContain("p=0");
    expect(out).toContain("m=0");
    expect(out.match(/row-level security/g)).toHaveLength(1);
    expect(
      scalar(`SELECT count(*) FROM app.project WHERE name = 'nobody-${run}'`),
    ).toBe("0");
    expect(scalar(`SELECT name FROM app.project WHERE id = '${project}'`)).toBe(
      "Alpha",
    );
  });
});

describe("creating a project in the database", () => {
  const id = randomUUID();
  const bare = (who: string, pid: string, workspace: string) =>
    `INSERT INTO app.project (id, workspace_id, name) VALUES ('${pid}', '${workspace}', 'DB ${run}');`;
  const first = (who: string, pid: string, workspace: string, role: string) =>
    `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${pid}', '${workspace}', '${who}', ${prRole(role)});`;
  const exists = (pid: string) =>
    scalar(`SELECT count(*) FROM app.project WHERE id = '${pid}'`);

  it("cannot return the new row before the first membership (why the id is made in code)", () => {
    const out = acting(
      ids.d,
      `INSERT INTO app.project (workspace_id, name) VALUES ('${ws.w1}', 'ret-${run}') RETURNING id;`,
    );
    expect(out).toContain("row-level security");
    expect(
      scalar(`SELECT count(*) FROM app.project WHERE name = 'ret-${run}'`),
    ).toBe("0");
  });

  // One transaction for the account d: the project row, then the given membership statements.
  const together = (project: string, ...statements: string[]) =>
    psqlSession(
      "buketz_app",
      `BEGIN;SELECT set_config('buketz.acting_account', '${ids.d}', true);
${bare(ids.d, project, ws.w1)}
${statements.join("\n")}
SELECT 'seen=' || count(*) FROM app.project WHERE id = '${project}';
COMMIT;`,
    );

  it("lets a member with projects.create insert the project and be its first manager only", () => {
    // wrong accounts and roles for the first membership are refused, each in its own transaction
    for (const statement of [
      first(ids.a, id, ws.w1, "project_manager"),
      first(ids.d, id, ws.w1, "project_viewer"),
      first(ids.d, id, ws.w1, "project_editor"),
    ]) {
      const pid = randomUUID();
      const out = together(pid, statement.replaceAll(id, pid));
      expect(out).toContain("row-level security");
      expect(
        scalar(
          `SELECT count(*) FROM app.project_member WHERE project_id = '${pid}'`,
        ),
      ).toBe("0");
    }
    // as one transaction with the project it works, and the creator then sees the project
    const ok = together(id, first(ids.d, id, ws.w1, "project_manager"));
    expect(ok).not.toContain("ERROR");
    expect(ok).toContain("seen=1");
    // a second first-member insert is no longer possible
    const again = acting(ids.d, first(ids.d, id, ws.w1, "project_manager"));
    expect(again).toMatch(/row-level security|duplicate key/);
    expect(
      scalar(
        `SELECT count(*) FROM app.project_member WHERE project_id = '${id}'`,
      ),
    ).toBe("1");
  });

  it("does not let anyone take over a project without members, not even a former member", () => {
    const pid = randomUUID();
    admin(
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${pid}', '${ws.w1}', 'orphan2 ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${pid}', '${ws.w1}', '${ids.a}', ${prRole("project_manager")});
SET session_replication_role = replica; -- the last manager would stay
DELETE FROM app.project_member WHERE project_id = '${pid}';`,
    );
    for (const who of [ids.a, ids.d]) {
      const out = acting(who, first(who, pid, ws.w1, "project_manager"));
      expect(out, who).toContain("row-level security");
    }
    expect(
      scalar(
        `SELECT count(*) FROM app.project_member WHERE project_id = '${pid}'`,
      ),
    ).toBe("0");
  });

  it("refuses guests, other workspaces and an unknown account", () => {
    const pid = randomUUID();
    for (const who of [ids.g, ids.o, ids.ia]) {
      const out = acting(who, bare(who, pid, ws.w1));
      expect(out, who).toContain("row-level security");
    }
    expect(acting(null, bare(ids.c, pid, ws.w1))).toContain(
      "row-level security",
    );
    expect(exists(pid)).toBe("0");
    // projects.create of another workspace does not help in w1
    expect(acting(ids.o, bare(ids.o, pid, ws.w1))).toContain(
      "row-level security",
    );
  });

  it("refuses the first membership of a guest or of a member of another workspace", () => {
    const pid = randomUUID();
    admin(
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${pid}', '${ws.w1}', 'orphan ${run}');`,
    );
    for (const who of [ids.g, ids.o]) {
      const out = acting(who, first(who, pid, ws.w1, "project_manager"));
      expect(out, who).toContain("row-level security");
    }
    expect(
      scalar(
        `SELECT count(*) FROM app.project_member WHERE project_id = '${pid}'`,
      ),
    ).toBe("0");
  });
});

describe("project operations", () => {
  it("creates a project and makes the creator its manager", async () => {
    const mine = await listProjects(actor("a"), ws.w1);
    expect(mine).toEqual([
      {
        id: project,
        workspaceId: ws.w1,
        personalAreaId: null,
        name: "Alpha",
        code: expect.stringMatching(/^ALP/),
        hidesShortIds: false,
        archived: false,
        version: 1,
        customFields: {},
        sharing: "editors",
        historyAccess: "editors",
        responsibleGroup: null,
        roleName: "Verwalter",
        statusId: null,
        leadId: null,
        lead: null,
        startDate: null,
        targetDate: null,
        color: null,
        description: "",
        webLinks: [],
        progress: { done: 0, total: 0 },
        instructionsVersion: null,
      },
    ]);
    expect(await getProject(actor("a"), project)).toEqual(mine[0]);
  });

  it("shows the project to both other members with their own role", async () => {
    expect((await getProject(actor("b"), project))?.roleName).toBe("Leser");
    expect((await listProjects(actor("b"), ws.w1)).map((p) => p.id)).toEqual([
      project,
    ]);
    expect((await getProject(actor("g"), project))?.roleName).toBe(
      "Kommentator",
    );
  });

  it("shows it neither in the list nor by id to everyone else", async () => {
    for (const who of ["c", "ad", "o", "ia"] as const) {
      expect(await listProjects(actor(who), ws.w1), who).toEqual([]);
      expect(await getProject(actor(who), project), who).toBeNull();
    }
  });

  it("keeps projects of the other members apart", async () => {
    const own = await createProject(actor("c"), ws.w1, "Gamma");
    expect(own.status).toBe("created");
    expect((await listProjects(actor("c"), ws.w1)).map((p) => p.name)).toEqual([
      "Gamma",
    ]);
    expect((await listProjects(actor("a"), ws.w1)).map((p) => p.name)).toEqual([
      "Alpha",
    ]);
    expect(await listProjects(actor("ad"), ws.w1)).toEqual([]);
  });

  it("lets a guest, a non-member and an unknown workspace not create a project", async () => {
    for (const [who, workspace, status] of [
      ["g", ws.w1, "forbidden"],
      ["o", ws.w1, "not_found"],
      ["ia", ws.w1, "not_found"],
      ["a", ws.w2, "not_found"],
      ["a", randomUUID(), "not_found"],
      ["a", "not-a-uuid", "not_found"],
    ] as const) {
      expect(
        await createProject(actor(who), workspace, "Nope"),
        `${who} ${workspace}`,
      ).toEqual({ status });
    }
    expect(await createProject(actor("a"), ws.w1, "   ")).toEqual({
      status: "invalid_name",
    });
    expect(scalar(`SELECT count(*) FROM app.project WHERE name = 'Nope'`)).toBe(
      "0",
    );
  });

  it("does nothing without an acting account", async () => {
    const nobody = { accountId: "" };
    await expect(listProjects(nobody, ws.w1)).rejects.toThrow("acting account");
    await expect(createProject(nobody, ws.w1, "X")).rejects.toThrow(
      "acting account",
    );
    await expect(
      getProject(accountActor(randomUUID()), project),
    ).resolves.toBeNull();
    await expect(
      listProjects(accountActor(randomUUID()), ws.w1),
    ).resolves.toEqual([]);
  });

  it("renames and archives only for project.manage, sets values not without project.edit", async () => {
    for (const [who, status] of [
      ["b", "forbidden"],
      ["g", "forbidden"],
      ["c", "not_found"],
      ["ad", "not_found"],
      ["o", "not_found"],
      ["ia", "not_found"],
    ] as const) {
      for (const change of [
        { name: "Hacked" },
        { archived: true },
        { customFields: {} },
      ] as const) {
        expect(
          await changeProject(actor(who), project, { version: 1, ...change }),
          who,
        ).toEqual({ status });
      }
    }
    expect(
      await changeProject(actor("a"), project, { version: 1, name: " " }),
    ).toEqual({ status: "invalid_name" });
    expect(
      scalar(
        `SELECT name || ':' || (archived_at IS NULL) || ':' || version FROM app.project WHERE id = '${project}'`,
      ),
    ).toBe("Alpha:true:1");

    expect(
      await changeProject(actor("a"), project, {
        version: 1,
        name: "  Alpha  Neu ",
      }),
    ).toMatchObject({
      status: "changed",
      project: { name: "Alpha Neu", version: 2 },
    });
    expect(
      await changeProject(actor("a"), project, { version: 1, archived: true }),
    ).toEqual({ status: "version_conflict", currentVersion: 2 });
    // archiving again changes nothing and keeps the version
    for (const version of [2, 3]) {
      expect(
        await changeProject(actor("a"), project, { version, archived: true }),
      ).toMatchObject({
        status: "changed",
        project: { archived: true, version: 3 },
      });
    }
    expect(await getProject(actor("a"), project)).toMatchObject({
      name: "Alpha Neu",
      archived: true,
      version: 3,
    });
    expect((await getProject(actor("b"), project))?.archived).toBe(true);
  });
});
