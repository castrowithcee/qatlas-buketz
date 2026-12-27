import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Who,
} from "./ort-loeschen-daten";
import { position } from "./protokoll-daten";
import { psql } from "./stack";

// What the audit log keeps of members, invitations, roles, groups and access: one line for a change, none of its
// consequences. Changes are made as the runtime role, as the operations of the app do.

const run = randomUUID().slice(0, 8);
const address = (name: string) => `${name}-${run}@buketz.test`;
const at = {
  project: randomUUID(),
  teamspace: randomUUID(),
  base: randomUUID(),
  page: randomUUID(),
  app: randomUUID(),
  group: randomUUID(),
  other: randomUUID(),
  role: randomUUID(),
  invitation: randomUUID(),
  joiner: randomUUID(),
};

type Told = {
  action: string;
  kind: string;
  line: string;
  account: string | null;
  id: string;
  title: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  subject: string | null;
  group: string | null;
  address: string | null;
};
const since = (after: number): Told[] =>
  JSON.parse(
    psql(
      "postgres",
      `SELECT COALESCE(json_agg(json_build_object('action', e.action, 'kind', e.object_kind, 'line', e.line_id,
         'account', e.account_id, 'id', i.object_id, 'title', i.title, 'before', i.before, 'after', i.after,
         'subject', i.subject_account_id, 'group', i.subject_group_id, 'address', i.address) ORDER BY i.id), '[]')
         FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
        WHERE e.workspace_id = '${ws.own}' AND e.id > ${after}`,
    ),
  );
function does(who: Who, statements: string): Told[] {
  const before = position();
  const out = acting(who, statements);
  expect(out, statements).not.toMatch(/ERROR|FATAL/);
  return since(before);
}
function setup(statements: string): Told[] {
  const before = position();
  admin(statements);
  return since(before);
}
const roleState = (key: string) => ({
  role: {
    id: sql(`SELECT ${role(key)}`),
    name: sql(
      `SELECT name FROM app.role WHERE workspace_id IS NULL AND key = '${key}'`,
    ),
  },
});

beforeAll(async () => {
  await setUp();
  admin(`BEGIN;
INSERT INTO app.project (id, workspace_id, name) VALUES ('${at.project}', '${ws.own}', 'Projekt ${run}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${at.teamspace}', '${ws.own}', 'Handbuch');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${at.base}', '${ws.own}', 'Daten');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${at.project}', '${ws.own}', 'project', '${ids.manager}', ${role("project_manager")}),
  ('${at.teamspace}', '${ws.own}', 'teamspace', '${ids.manager}', ${role("project_manager")}),
  ('${at.base}', '${ws.own}', 'base', '${ids.manager}', ${role("project_manager")}),
  ('${at.teamspace}', '${ws.own}', 'teamspace', '${ids.member}', ${role("project_editor")});
INSERT INTO app.page (id, workspace_id, place_id, title, type_id, position)
  SELECT '${at.page}', '${ws.own}', '${at.teamspace}', 'Seite', id, 1 FROM app.page_type
   WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1;
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM app.page WHERE id = '${at.page}';
INSERT INTO app.base_app (id, workspace_id, base_id, name, position)
  VALUES ('${at.app}', '${ws.own}', '${at.base}', 'Erfassung', 1);
COMMIT;`);
});
afterAll(() => {
  tearDown();
  admin(`DELETE FROM app.auth_user WHERE id = '${at.joiner}';`);
});

describe("members and invitations", () => {
  it("tells who was added, got another role and left, once each", () => {
    const added = does(
      "admin",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.plain}';
INSERT INTO app.workspace_member VALUES ('${ws.own}', '${ids.plain}', ${role("member")});`,
    );
    expect(added.map((it) => [it.kind, it.subject, it.after])).toEqual([
      ["member", ids.plain, null],
      ["member", ids.plain, roleState("member")],
    ]);
    const changed = does(
      "admin",
      `UPDATE app.workspace_member SET role_id = ${role("guest")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.plain}';`,
    );
    expect(changed).toMatchObject([
      {
        action: "members",
        account: ids.admin,
        subject: ids.plain,
        before: roleState("member"),
        after: roleState("guest"),
      },
    ]);
  });

  it("keeps the address of an invitation only until there is an account", () => {
    const invited = does(
      "admin",
      `INSERT INTO app.invitation (id, email, token_hash, expires_at, workspace_id, role_id)
       VALUES ('${at.invitation}', '${address("joiner")}', '${run}a', now() + interval '1 day', '${ws.own}', ${role("guest")});`,
    );
    expect(invited).toMatchObject([
      {
        kind: "invitation",
        before: null,
        after: roleState("guest"),
        subject: null,
        address: address("joiner"),
      },
    ]);
    // Sending it again changes nothing.
    expect(
      does(
        "admin",
        `UPDATE app.invitation SET token_hash = '${run}b', expires_at = now() + interval '2 days' WHERE id = '${at.invitation}';`,
      ),
    ).toEqual([]);
    const joined = setup(`BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified)
  VALUES ('${at.joiner}', 'Beitritt ${run}', '${address("joiner")}', true);
UPDATE app.invitation SET accepted_at = now() WHERE id = '${at.invitation}';
SELECT app.accept_open_workspace_invitations('${at.invitation}', '${at.joiner}');
COMMIT;`);
    expect(joined).toMatchObject([
      { kind: "member", account: at.joiner, subject: at.joiner },
    ]);
    expect(
      sql(
        `SELECT count(*) FROM app.audit_item WHERE address = '${address("joiner")}'`,
      ),
    ).toBe("0");
  });

  it("tells of a withdrawal, but nothing of an invitation for a personal area", () => {
    const invite = (name: string, fromPrivate: boolean) =>
      `INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id, from_private)
       VALUES ('${address(name)}', '${run}${name}', now() + interval '1 day', '${ws.own}', ${role("guest")}, ${fromPrivate});`;
    const withdraw = (name: string) =>
      `DELETE FROM app.invitation WHERE email = '${address(name)}';`;
    expect(does("admin", invite("private", true))).toEqual([]);
    expect(does("admin", withdraw("private"))).toEqual([]);
    does("admin", invite("gone", false));
    expect(does("admin", withdraw("gone"))).toMatchObject([
      { kind: "invitation", before: roleState("guest"), after: null },
    ]);
  });
});

describe("roles", () => {
  it("tells name and permissions before and after, and nothing of who had the role", () => {
    const created = does(
      "owner",
      `SELECT app.create_role('${ws.own}', '${at.role}', 'project', 'Pruefer', ARRAY['project.view', 'project.comment']);`,
    );
    expect(created).toMatchObject([
      {
        action: "roles",
        kind: "role",
        title: "Pruefer",
        before: null,
        after: {
          name: "Pruefer",
          permissions: ["project.comment", "project.view"],
        },
      },
    ]);
    const changed = does(
      "owner",
      `SELECT app.change_role('${ws.own}', '${at.role}', 1, 'Leserin', ARRAY['project.view']);`,
    );
    expect(changed).toMatchObject([
      { before: { name: "Pruefer" }, after: { name: "Leserin" } },
    ]);
    does(
      "manager",
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
       VALUES ('${at.project}', '${ws.own}', 'project', '${ids.member}', '${at.role}');`,
    );
    const deleted = does(
      "owner",
      `SELECT app.delete_role('${ws.own}', '${at.role}', 2, ${role("project_viewer")});`,
    );
    expect(deleted).toMatchObject([
      {
        kind: "role",
        title: "Leserin",
        after: { replacement: roleState("project_viewer").role },
      },
    ]);
    expect(deleted).toHaveLength(1);
  });
});

describe("access and groups", () => {
  it("tells of a role in a place, of a new place nothing", () => {
    expect(
      does(
        "manager",
        `UPDATE app.place_member SET role_id = ${role("project_editor")} WHERE place_id = '${at.project}' AND user_id = '${ids.member}';`,
      ),
    ).toMatchObject([
      {
        action: "access",
        kind: "project",
        id: at.project,
        subject: ids.member,
        before: roleState("project_viewer"),
        after: roleState("project_editor"),
      },
    ]);
    const created = randomUUID();
    expect(
      setup(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${created}', '${ws.own}', 'Neu');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${created}', '${ws.own}', 'teamspace', '${ids.manager}', ${role("project_manager")});
COMMIT;`),
    ).toEqual([]);
  });

  it("tells of groups, their members and lead, and of the responsible group", () => {
    const made = does(
      "owner",
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${at.group}', '${ws.own}', 'Redaktion');
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${at.other}', '${ws.own}', 'Vertrieb');
UPDATE app.account_group SET name = 'Lektorat' WHERE id = '${at.group}';
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${at.group}', '${ws.own}', '${ids.member}');
UPDATE app.account_group_member SET lead = true WHERE group_id = '${at.group}';`,
    );
    expect(made.map((it) => [it.kind, it.title, it.before, it.after])).toEqual([
      ["group", "Redaktion", null, { name: "Redaktion" }],
      ["group", "Vertrieb", null, { name: "Vertrieb" }],
      ["group", "Lektorat", { name: "Redaktion" }, { name: "Lektorat" }],
      ["group", "Lektorat", null, { lead: false }],
      ["group", "Lektorat", { lead: false }, { lead: true }],
    ]);
    const given = setup(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true);
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible)
  VALUES ('${at.project}', '${ws.own}', 'project', '${at.group}', ${role("project_editor")}, true);
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${at.project}', '${ws.own}', 'project', '${at.other}', ${role("project_viewer")});
COMMIT;`);
    expect(given.map((it) => it.group)).toEqual([at.group, at.other]);
    const moved = setup(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true);
UPDATE app.place_group SET responsible = true WHERE group_id = '${at.other}';
COMMIT;`);
    expect(
      Object.fromEntries(
        moved.map((it) => [it.group, it.after?.["responsible"]]),
      ),
    ).toEqual({ [at.group]: false, [at.other]: true });
    expect(new Set(moved.map((it) => it.line)).size).toBe(1);
  });

  it("tells of shares, apps and editors, not of a list that ends with its restriction", () => {
    const shared = does(
      "manager",
      `INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id, created_by)
  VALUES (gen_random_uuid(), '${at.page}', '${at.teamspace}', '${ws.own}', '${ids.member}', ${role("project_viewer")}, '${ids.manager}');
INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, user_id, level, created_by)
  VALUES (gen_random_uuid(), '${ws.own}', '${at.base}', '${at.app}', '${ids.member}', 'view', '${ids.manager}');
UPDATE app.base_app_access SET level = 'edit' WHERE app_id = '${at.app}';`,
    );
    expect(shared.map((it) => [it.kind, it.subject])).toEqual([
      ["page", ids.member],
      ["app", ids.member],
      ["app", ids.member],
    ]);
    const restricted = does(
      "manager",
      `SELECT app.restrict_page('${at.page}', true, ARRAY['${ids.manager}', '${ids.member}']::uuid[], '{}');`,
    );
    expect(restricted.map((it) => [it.kind, it.after])).toEqual([
      ["page", { editor: true }],
      ["page", { editor: true }],
    ]);
    expect(
      does(
        "manager",
        `SELECT app.restrict_page('${at.page}', true, ARRAY['${ids.manager}']::uuid[], '{}');`,
      ),
    ).toMatchObject([{ subject: ids.member, after: null }]);
    expect(
      does("manager", `SELECT app.unrestrict_page('${at.page}');`),
    ).toEqual([]);
  });

  it("makes one line when a group or a member with much access goes", () => {
    expect(
      does("owner", `DELETE FROM app.account_group WHERE id = '${at.group}';`),
    ).toMatchObject([{ kind: "group", after: null }]);
    const left = does(
      "admin",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';`,
    );
    expect(left).toMatchObject([
      { kind: "member", account: ids.admin, subject: ids.member, after: null },
    ]);
    expect(left).toHaveLength(1);
  });

  it("says nothing of a personal area", async () => {
    await ok(
      await call("PUT", `/workspaces/${ws.own}/personal-area`, "manager"),
    );
    const before = position();
    await ok(
      await call("POST", `/workspaces/${ws.own}/projects`, "manager", {
        name: "Eigenes",
        personal: true,
      }),
      201,
    );
    expect(since(before)).toEqual([]);
  });
});

describe("reading", () => {
  const read = (who: Who, search = "NULL") =>
    acting(
      who,
      `SELECT app.read_audit_lines('${ws.own}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, ${search}, NULL, NULL, 100);`,
    );
  const contents = (who: Who) => {
    const lines = JSON.parse(
      read(who)
        .split("\n")
        .find((line) => line.startsWith("["))!,
    ) as { item: { id: string; action: string } }[];
    return lines
      .filter(({ item }) => item.action === "access")
      .flatMap(({ item }) =>
        (
          JSON.parse(
            acting(
              who,
              `SELECT app.read_audit_contents('${ws.own}', '${item.id}', NULL, NULL, NULL, 100);`,
            )
              .split("\n")
              .find((line) => line.startsWith("["))!,
          ) as { item: Record<string, unknown> }[]
        ).map((it) => it.item),
      );
  };

  beforeAll(() => {
    // Ends the sessions, so it comes last.
    admin(`INSERT INTO app.auth_two_factor (id, user_id, secret, backup_codes, verified)
  VALUES ${[ids.owner, ids.admin].map((id) => `('${randomUUID()}', '${id}', 's', 'b', true)`).join(",")};
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN ('${ids.owner}', '${ids.admin}');
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.owner}');`);
  });

  it("hides whom access concerns from who does not see the place", () => {
    for (const content of contents("admin")) {
      expect(content).toMatchObject({
        hidden: true,
        subject: null,
        before: null,
        after: null,
      });
    }
    expect(contents("owner")).toContainEqual(
      expect.objectContaining({
        subject: expect.objectContaining({ id: ids.member, deleted: false }),
      }),
    );
  });

  it("is closed to members, strangers and other workspaces", () => {
    for (const who of ["manager", "plain", "stranger", "outsider"] as const) {
      expect(read(who)).toMatch(/may not read the audit log/);
    }
  });

  it("keeps neither name nor address of a deleted account, anywhere", () => {
    const name = `Weg ${run}`;
    admin(
      `UPDATE app.auth_user SET name = '${name}' WHERE id = '${ids.leaver}';`,
    );
    const mail = sql(
      `SELECT email FROM app.auth_user WHERE id = '${ids.leaver}'`,
    );
    const gone = does("owner", `SELECT app.delete_account('${ids.leaver}');`);
    expect(gone).toMatchObject([
      { kind: "member", account: ids.owner, subject: ids.leaver, after: null },
    ]);
    expect(gone).toHaveLength(1);
    const found = sql(
      `SELECT format('SELECT %L FROM app.%I x WHERE x::text LIKE ANY (ARRAY[%L, %L])', table_name, table_name,
                     '%${name}%', '%${mail}%')
         FROM information_schema.tables WHERE table_schema = 'app' AND table_type = 'BASE TABLE'`,
    ).split("\n");
    expect(sql(found.join(" UNION ALL "))).toBe("");
  });
});
