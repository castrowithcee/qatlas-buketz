import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountActor } from "@/lib/auth/actor";
import { PROJECT_PERMISSIONS } from "@/lib/permissions/catalog";
import { createProject } from "@/lib/projects";
import { psql, psqlSession } from "./stack";

// The operations run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

// The place behind a project: identity, tenant separation and rights in the database. Accounts and
// workspaces are created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // member of w1, manager of the project
  "reader", // member of w1, viewer of the project
  "stranger", // member of w1, no member of the project
  "foreign", // member of w2, manager of a project there
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { w1: randomUUID(), w2: randomUUID() };
const tokens = { here: randomUUID(), elsewhere: randomUUID() };
const other = randomUUID(); // second project in w1 of the manager
const abroad = randomUUID(); // project in w2
let project = "";

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const admin = (sql: string) => psqlSession("postgres", sql);
const scalar = (sql: string) => psql("postgres", sql);
const addMember = (place: string, workspace: string, n: Name, key: string) =>
  `INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id) VALUES ('${place}', '${workspace}', '${ids[n]}', ${role(key)});`;

/** Every statement in a transaction of its own, as the runtime role for the account. */
const acting = (n: Name, statements: string[], token = "") =>
  psqlSession(
    "buketz_app",
    statements
      .map(
        (statement) => `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statement}
COMMIT;`,
      )
      .join("\n"),
  );

const memberships = () =>
  scalar(
    `SELECT string_agg(r.key, ',' ORDER BY r.key) FROM app.place_member m
       JOIN app.role r ON r.id = m.role_id WHERE m.place_id = '${project}'`,
  );

beforeAll(async () => {
  const out = admin(
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-orte-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.w1}', 'Orte 1 ${run}'), ('${ws.w2}', 'Orte 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "foreign" ? ws.w2 : ws.w1}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${other}', '${ws.w1}', 'Zwei ${run}'), ('${abroad}', '${ws.w2}', 'Fremd ${run}');
${addMember(other, ws.w1, "manager", "project_manager")}
${addMember(abroad, ws.w2, "foreign", "project_manager")}
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${tokens.here}', '${ids.manager}', 'orte 1', 'orte-1-${run}', 'p', '{}', '{${other}}'),
  ('${tokens.elsewhere}', '${ids.manager}', 'orte 2', 'orte-2-${run}', 'p', '{${ws.w2}}', '{}');`,
  );
  expect(out).not.toContain("ERROR");
  const created = await createProject(
    accountActor(ids.manager),
    ws.w1,
    `Eins ${run}`,
  );
  if (created.status !== "created") throw new Error(created.status);
  project = created.project.id;
  expect(
    admin(addMember(project, ws.w1, "reader", "project_viewer")),
  ).not.toContain("ERROR");
});

afterAll(() => {
  const out = admin(
    `DELETE FROM app.workspace WHERE id IN ('${ws.w1}', '${ws.w2}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("a project is a place", () => {
  it("has a place with its id in its workspace", () => {
    expect(
      scalar(
        `SELECT workspace_id || ' ' || kind FROM app.place WHERE id = '${project}'`,
      ),
    ).toBe(`${ws.w1} project`);
    expect(memberships()).toBe("project_manager,project_viewer");
    expect(
      scalar(
        "SELECT count(*) FROM app.project p FULL JOIN app.place pl ON pl.id = p.id AND pl.workspace_id = p.workspace_id WHERE (p.id IS NULL AND pl.kind = 'project') OR pl.id IS NULL",
      ),
    ).toBe("0");
  });

  it("ends together with its place and the memberships", () => {
    const id = randomUUID();
    const count = `SELECT (SELECT count(*) FROM app.place WHERE id = '${id}') || ' ' || (SELECT count(*) FROM app.place_member WHERE place_id = '${id}')`;
    admin(
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.w1}', 'Kurz ${run}');
${addMember(id, ws.w1, "manager", "project_manager")}`,
    );
    expect(scalar(count)).toBe("1 1");
    expect(admin(`DELETE FROM app.project WHERE id = '${id}';`)).not.toContain(
      "ERROR",
    );
    expect(scalar(count)).toBe("0 0");
  });

  it("allows neither a place without its project nor a project without its place", () => {
    expect(
      admin(
        `INSERT INTO app.place (id, workspace_id, kind) VALUES ('${randomUUID()}', '${ws.w1}', 'project');`,
      ),
    ).toContain('violates foreign key constraint "place_project_fkey"');
    expect(admin(`DELETE FROM app.place WHERE id = '${project}';`)).toContain(
      'violates foreign key constraint "project_place_fkey"',
    );
    expect(
      admin(
        `UPDATE app.place SET workspace_id = '${ws.w2}' WHERE id = '${project}';`,
      ),
    ).toContain("a place cannot change");
    expect(memberships()).toBe("project_manager,project_viewer");
  });
});

describe("tenant separation", () => {
  it("binds a membership to the workspace of the place and of the account", () => {
    for (const [workspace, n] of [
      [ws.w1, "foreign"], // no member of the workspace of the place
      [ws.w2, "foreign"], // the place is not in that workspace
      [ws.w2, "reader"], // neither
    ] as const) {
      expect(
        admin(addMember(project, workspace, n, "project_viewer")),
      ).toContain("violates foreign key constraint");
    }
    expect(memberships()).toBe("project_manager,project_viewer");
  });

  it("takes the roles of a place only", () => {
    expect(admin(addMember(project, ws.w1, "stranger", "admin"))).toContain(
      "role is not a project role",
    );
  });

  it("ends the membership together with the one in the workspace", () => {
    const place = randomUUID();
    admin(
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws.w2}', 'Ende ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.w2}', '${ids.stranger}', ${role("member")});
${addMember(place, ws.w2, "stranger", "project_viewer")}`,
    );
    const count = `SELECT count(*) FROM app.place_member WHERE user_id = '${ids.stranger}'`;
    expect(scalar(count)).toBe("1");
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.w2}' AND user_id = '${ids.stranger}';`,
    );
    expect(scalar(count)).toBe("0");
  });
});

describe("rights in a place", () => {
  const visible = [
    `SELECT 'places=' || count(*) FROM app.place WHERE id = '${other}' OR workspace_id = '${ws.w1}';`,
    `SELECT 'members=' || count(*) FROM app.place_member WHERE workspace_id = '${ws.w1}';`,
  ];
  const may = (n: Name, place: string, token?: string) =>
    acting(
      n,
      PROJECT_PERMISSIONS.map(
        (permission) =>
          `SELECT '${permission}' WHERE app.has_place_permission('${place}', '${permission}') AND app.has_project_permission('${place}', '${permission}');`,
      ),
      token,
    )
      .split("\n")
      .filter(Boolean);

  it("come from the role there and nowhere else", () => {
    expect(may("manager", project)).toEqual([...PROJECT_PERMISSIONS]);
    expect(may("reader", project)).toEqual(["project.view"]);
    for (const n of ["stranger", "foreign"] as const) {
      expect(may(n, project), n).toEqual([]);
    }
    expect(may("foreign", abroad)).toEqual([...PROJECT_PERMISSIONS]);
    expect(may("manager", abroad)).toEqual([]);
  });

  it("show the place and its memberships to its members only", () => {
    expect(acting("manager", visible).split("\n")).toEqual([
      "places=2",
      "members=3",
    ]);
    expect(acting("reader", visible).split("\n")).toEqual([
      "places=1",
      "members=2",
    ]);
    for (const n of ["stranger", "foreign"] as const) {
      expect(acting(n, visible).split("\n"), n).toEqual([
        "places=0",
        "members=0",
      ]);
    }
  });

  it("let only a manager change the memberships", () => {
    for (const n of ["reader", "stranger", "foreign"] as const) {
      const out = acting(n, [
        addMember(project, ws.w1, "stranger", "project_viewer"),
        `UPDATE app.place_member SET role_id = ${role("project_manager")} WHERE place_id = '${project}';`,
        `DELETE FROM app.place_member WHERE place_id = '${project}';`,
      ]);
      expect(out, n).toContain("row-level security");
      expect(memberships(), n).toBe("project_manager,project_viewer");
    }
    // Not even as the first member of a place whose members are gone.
    const orphan = randomUUID();
    admin(
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${orphan}', '${ws.w1}', 'Leer ${run}');`,
    );
    expect(
      acting("stranger", [
        addMember(orphan, ws.w1, "stranger", "project_manager"),
      ]),
    ).toContain("row-level security");
    expect(
      acting("manager", [
        addMember(project, ws.w1, "stranger", "project_viewer"),
        `DELETE FROM app.place_member WHERE place_id = '${project}' AND user_id = '${ids.stranger}';`,
      ]),
    ).toBe("");
  });

  it("let nobody write places or ask for the rights of another account", () => {
    const out = acting("manager", [
      `INSERT INTO app.place (id, workspace_id, kind) VALUES ('${randomUUID()}', '${ws.w1}', 'project');`,
      `DELETE FROM app.place WHERE id = '${project}';`,
      `SELECT app.account_has_place_permission('${ids.reader}', '${project}', 'project.view');`,
    ]);
    expect(out).toContain(
      'violates row-level security policy for table "place"',
    );
    expect(out).toContain(
      "permission denied for function account_has_place_permission",
    );
    expect(
      scalar(`SELECT count(*) FROM app.place WHERE id = '${project}'`),
    ).toBe("1");
  });

  it("stay within the restriction of the token", () => {
    expect(may("manager", other, tokens.here)).toEqual([
      ...PROJECT_PERMISSIONS,
    ]);
    expect(may("manager", project, tokens.here)).toEqual([]);
    expect(acting("manager", visible, tokens.here).split("\n")).toEqual([
      "places=1",
      "members=1",
    ]);
    for (const place of [project, other, abroad]) {
      expect(may("manager", place, tokens.elsewhere)).toEqual([]);
    }
  });
});
