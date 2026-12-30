import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { psql, psqlSession } from "./stack";

// Database level only: row level security as seen by the runtime role buketz_app. Accounts,
// workspaces and the instance admin entry are created and removed directly with SQL, so the stack
// stays free of an instance admin for the other test files.
const ids = {
  w1: randomUUID(),
  w2: randomUUID(),
  w3: randomUUID(),
  o: randomUUID(), // owner of w1 and w2
  a1: randomUUID(), // admin of w1
  a2: randomUUID(), // member of w1
  b: randomUUID(), // admin of w2
  x: randomUUID(), // no membership at all
  ia: randomUUID(), // instance admin, no membership
};
const run = ids.w1.slice(0, 8);
const users = ["o", "a1", "a2", "b", "x", "ia"] as const;

// Every line of body is its own transaction for the account, so a rejected statement does not
// abort the following ones.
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

function role(key: string): string {
  return `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
}

beforeAll(() => {
  const userRows = users
    .map((u) => `('${ids[u]}', '${u}', '${u}-${run}@qatlas-one.test', true)`)
    .join(",");
  psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${userRows};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.ia}');
INSERT INTO app.workspace (id, name) VALUES ('${ids.w1}', 'W1 ${run}'), ('${ids.w2}', 'W2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ids.w1}', '${ids.o}', ${role("owner")}),
  ('${ids.w2}', '${ids.o}', ${role("owner")}),
  ('${ids.w1}', '${ids.a1}', ${role("admin")}),
  ('${ids.w1}', '${ids.a2}', ${role("member")}),
  ('${ids.w2}', '${ids.b}', ${role("admin")});`,
  );
});

afterAll(() => {
  const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN (${list([ids.w1, ids.w2, ids.w3])});
DELETE FROM app.instance_admin WHERE user_id = '${ids.ia}';
DELETE FROM app.auth_user WHERE id IN (${list(users.map((u) => ids[u]))});`,
  );
});

const countW1 = `SELECT 'list=' || count(*) FROM app.workspace WHERE name = 'W1 ${run}';`;
const byId = `SELECT 'byid=' || count(*) FROM app.workspace WHERE id = '${ids.w1}';`;
const members = `SELECT 'members=' || count(*) FROM app.workspace_member WHERE workspace_id = '${ids.w1}';`;

describe("row level security of workspaces", () => {
  it("has the predefined roles with stable keys", () => {
    expect(
      psql(
        "postgres",
        "SELECT string_agg(key, ',' ORDER BY key) FROM app.role WHERE workspace_id IS NULL AND level = 'workspace'",
      ),
    ).toBe("admin,guest,member,owner");
  });

  it("shows the workspace and its members to every member", () => {
    for (const account of [ids.o, ids.a1, ids.a2]) {
      const out = acting(account, `${countW1}\n${byId}\n${members}`);
      expect(out).toContain("list=1");
      expect(out).toContain("byid=1");
      expect(out).toContain("members=3");
    }
  });

  it("hides the workspace from a non-member and from a member of another workspace", () => {
    for (const account of [ids.x, ids.b]) {
      const out = acting(
        account,
        `${countW1}\n${byId}\n${members}
UPDATE app.workspace SET name = 'hacked' WHERE id = '${ids.w1}';
DELETE FROM app.workspace_member WHERE workspace_id = '${ids.w1}';`,
      );
      expect(out).toContain("list=0");
      expect(out).toContain("byid=0");
      expect(out).toContain("members=0");
    }
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.workspace_member WHERE workspace_id = '${ids.w1}'`,
      ),
    ).toBe("3");
    expect(
      psql("postgres", `SELECT name FROM app.workspace WHERE id = '${ids.w1}'`),
    ).toBe(`W1 ${run}`);
  });

  it("shows and allows nothing without an acting account", () => {
    // Looked up as superuser: for a caller without account the role table is empty, too.
    const memberRole = psql(
      "postgres",
      "SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member'",
    );
    const out = acting(
      null,
      `SELECT 'ws=' || count(*) FROM app.workspace;
SELECT 'role=' || count(*) FROM app.role;
SELECT 'member=' || count(*) FROM app.workspace_member;
INSERT INTO app.workspace (id, name) VALUES ('${ids.w3}', 'nobody');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ids.w1}', '${ids.x}', '${memberRole}');
UPDATE app.workspace SET name = 'hacked';
DELETE FROM app.workspace_member;`,
    );
    expect(out).toContain("ws=0");
    expect(out).toContain("role=0");
    expect(out).toContain("member=0");
    expect(out.match(/row-level security/g)).toHaveLength(2);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.workspace WHERE id = '${ids.w3}'`,
      ),
    ).toBe("0");
  });

  it("shows nothing on a reused connection after a transaction with an account", () => {
    // One session: a transaction with the account, then the same connection without a transaction.
    const out = psqlSession(
      "buketz_app",
      `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.a1}', true);
${countW1}
COMMIT;
SELECT 'setting=[' || coalesce(current_setting('buketz.acting_account', true), 'null') || ']';
SELECT 'after=' || count(*) FROM app.workspace;
SELECT 'aftermember=' || count(*) FROM app.workspace_member;
INSERT INTO app.workspace (id, name) VALUES ('${ids.w3}', 'leak');
UPDATE app.workspace SET name = 'hacked';`,
    );
    expect(out).toContain("list=1");
    expect(out).toContain("setting=[]");
    expect(out).toContain("after=0");
    expect(out).toContain("aftermember=0");
    expect(out).toContain("row-level security");
    expect(
      psql("postgres", `SELECT name FROM app.workspace WHERE id = '${ids.w1}'`),
    ).toBe(`W1 ${run}`);
  });

  it("lets only the management of a workspace change the workspace and its members", () => {
    const denied = acting(
      ids.a2,
      `UPDATE app.workspace SET name = 'hacked' WHERE id = '${ids.w1}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ids.w1}', '${ids.x}', ${role("member")});`,
    );
    expect(denied).toContain("row-level security");
    expect(
      psql("postgres", `SELECT name FROM app.workspace WHERE id = '${ids.w1}'`),
    ).toBe(`W1 ${run}`);

    acting(
      ids.a1,
      `UPDATE app.workspace SET name = 'W1 ${run}' WHERE id = '${ids.w1}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ids.w1}', '${ids.x}', ${role("guest")});`,
    );
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.workspace_member WHERE workspace_id = '${ids.w1}'`,
      ),
    ).toBe("4");
    psql(
      "postgres",
      `DELETE FROM app.workspace_member WHERE user_id = '${ids.x}'`,
    );
  });

  it("keeps predefined roles read-only and rejects a role of another workspace", () => {
    psql(
      "postgres",
      `INSERT INTO app.role (workspace_id, key, name) VALUES ('${ids.w1}', 'editor_${run}', 'Editor')`,
    );
    const out = acting(
      ids.a1,
      `INSERT INTO app.role (workspace_id, key, name) VALUES (NULL, 'super', 'Super');
UPDATE app.role SET name = 'hacked';
SELECT 'roles=' || count(*) FROM app.role WHERE level = 'workspace';`,
    );
    expect(out).toContain("row-level security");
    expect(out).toContain("roles=5");
    expect(
      psql(
        "postgres",
        "SELECT string_agg(name, ',' ORDER BY key) FROM app.role WHERE workspace_id IS NULL AND level = 'workspace'",
      ),
    ).toBe("Admin,Gast,Mitglied,Owner");

    // A custom role of w1 is invisible to w2 and cannot be given to a member of w2.
    const foreign = acting(
      ids.b,
      `SELECT 'foreign=' || count(*) FROM app.role WHERE key = 'editor_${run}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${ids.w2}', '${ids.x}', id FROM app.role WHERE key = 'editor_${run}';`,
    );
    expect(foreign).toContain("foreign=0");
    const direct = psqlSession(
      "postgres",
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${ids.w2}', '${ids.x}', id FROM app.role WHERE key = 'editor_${run}';`,
    );
    expect(direct).toContain("role does not belong to the workspace");
  });

  it("gives the instance admin name and owners of a foreign workspace and nothing else", () => {
    const out = acting(
      ids.ia,
      `SELECT 'ws=' || count(*) FROM app.workspace WHERE id IN ('${ids.w1}', '${ids.w2}');
${members}
SELECT 'ownerrows=' || count(*) FROM app.workspace_member WHERE user_id = '${ids.o}';
SELECT 'adminrows=' || count(*) FROM app.workspace_member WHERE user_id IN ('${ids.a1}', '${ids.b}');
SELECT 'memberrow=' || count(*) FROM app.workspace_member WHERE user_id = '${ids.a2}';
UPDATE app.workspace SET name = 'hacked' WHERE id = '${ids.w1}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ids.w1}', '${ids.x}', ${role("admin")});
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ids.w1}', '${ids.x}', ${role("owner")});
UPDATE app.workspace_member SET role_id = ${role("owner")} WHERE workspace_id = '${ids.w1}';
DELETE FROM app.workspace_member WHERE workspace_id = '${ids.w1}';`,
    );
    expect(out).toContain("ws=2");
    expect(out).toContain("members=1");
    expect(out).toContain("ownerrows=2");
    expect(out).toContain("adminrows=0");
    expect(out).toContain("memberrow=0");
    expect(out.match(/row-level security/g)).toHaveLength(2);
    expect(
      psql(
        "postgres",
        `SELECT name || count(*) FROM app.workspace w JOIN app.workspace_member m ON m.workspace_id = w.id WHERE w.id = '${ids.w1}' GROUP BY w.name`,
      ),
    ).toBe(`W1 ${run}3`);
  });

  it("lets the instance admin create a workspace with its first owner, once", () => {
    // Nothing but an owner, and only into the empty workspace.
    const add = (account: string, key: string) =>
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ids.w3}', '${account}', ${role(key)});`;
    const out = acting(
      ids.ia,
      `INSERT INTO app.workspace (id, name) VALUES ('${ids.w3}', 'W3 ${run}') RETURNING id;
${add(ids.a2, "member")}
${add(ids.a2, "admin")}
${add(ids.a2, "owner")}
${add(ids.x, "owner")}`,
    );
    expect(out.match(/row-level security/g)).toHaveLength(3);
    expect(
      psql(
        "postgres",
        `SELECT string_agg(user_id::text, ',') FROM app.workspace_member WHERE workspace_id = '${ids.w3}'`,
      ),
    ).toBe(ids.a2);
  });

  it("does not let a plain account or a member create a workspace", () => {
    for (const account of [ids.x, ids.a1]) {
      const out = acting(
        account,
        `INSERT INTO app.workspace (id, name) VALUES ('${randomUUID()}', 'nope');`,
      );
      expect(out).toContain("row-level security");
    }
  });
});
