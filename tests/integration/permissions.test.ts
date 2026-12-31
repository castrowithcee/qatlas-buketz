import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PERMISSIONS, WORKSPACE_PERMISSIONS } from "@/lib/permissions/catalog";
import { baseUrl, psql, psqlSession } from "./stack";

// Database level: the permission assignment, the policies that check permissions, and accepting
// an invitation into a workspace. Accounts, workspaces and invitations are created and removed
// with SQL so that the stack stays free of test data and of an instance admin.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const ids = {
  w1: randomUUID(),
  w2: randomUUID(),
  owner: randomUUID(), // owner of w1
  admin: randomUUID(), // admin of w1
  member: randomUUID(), // member of w1
  guest: randomUUID(), // guest of w1
  helper: randomUUID(), // custom role with members.manage in w1
  fake: randomUUID(), // custom role keyed "admin" without permissions in w1
  other: randomUUID(), // admin of w2
  x: randomUUID(), // no membership
  newcomer: randomUUID(), // target for membership inserts
  ia: randomUUID(), // instance admin
};
const users = [
  "owner",
  "admin",
  "member",
  "guest",
  "helper",
  "fake",
  "other",
  "x",
  "newcomer",
  "ia",
] as const;
const customHelperRole = randomUUID();
const customFakeRole = randomUUID();
const invitedAddresses: string[] = [];

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");

function acting(account: string, body: string): string {
  const script = body
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(
      (line) =>
        `BEGIN;SELECT set_config('buketz.acting_account', '${account}', true);\n${line}\nCOMMIT;`,
    )
    .join("\n");
  return psqlSession("buketz_app", script);
}

const can = (account: string, ws: string, permission: string) =>
  acting(
    account,
    `SELECT 'can=' || app.has_workspace_permission('${ws}', '${permission}');`,
  );

const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

beforeAll(() => {
  const userRows = users
    .map((u) => `('${ids[u]}', '${u}', '${u}-${run}@qatlas-one.test', true)`)
    .join(",");
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${userRows};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.ia}');
INSERT INTO app.workspace (id, name) VALUES ('${ids.w1}', 'P1 ${run}'), ('${ids.w2}', 'P2 ${run}');
INSERT INTO app.role (id, workspace_id, key, name) VALUES
  ('${customHelperRole}', '${ids.w1}', 'helper', 'Helper'),
  ('${customFakeRole}', '${ids.w1}', 'admin', 'Fake admin');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${customHelperRole}', 'members.manage');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ids.w1}', '${ids.owner}', ${role("owner")}),
  ('${ids.w1}', '${ids.admin}', ${role("admin")}),
  ('${ids.w1}', '${ids.member}', ${role("member")}),
  ('${ids.w1}', '${ids.guest}', ${role("guest")}),
  ('${ids.w1}', '${ids.helper}', '${customHelperRole}'),
  ('${ids.w1}', '${ids.fake}', '${customFakeRole}'),
  ('${ids.w2}', '${ids.other}', ${role("admin")});`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const addresses = [
    ...users.map((u) => `${u}-${run}@qatlas-one.test`),
    ...invitedAddresses,
  ];
  psqlSession(
    "postgres",
    `DELETE FROM app.invitation WHERE email IN (${list(addresses)});
DELETE FROM app.workspace WHERE id IN (${list([ids.w1, ids.w2])});
DELETE FROM app.instance_admin WHERE user_id = '${ids.ia}';
DELETE FROM app.auth_user WHERE email IN (${list(addresses)});`,
  );
});

describe("permission assignment", () => {
  it("holds no permission the catalog does not know", () => {
    const stored = psql(
      "postgres",
      "SELECT coalesce(string_agg(DISTINCT permission, ',' ORDER BY permission), '') FROM app.role_permission WHERE role_id IN (SELECT id FROM app.role WHERE workspace_id IS NULL)",
    ).split(",");
    for (const permission of stored) {
      expect(PERMISSIONS as readonly string[]).toContain(permission);
    }
    const all = psql(
      "postgres",
      "SELECT coalesce(string_agg(permission, ','), '') FROM app.role_permission WHERE permission NOT IN (" +
        list([...PERMISSIONS]) +
        ")",
    );
    expect(all).toBe("");
  });

  it("assigns the predefined roles as the access policy says", () => {
    const rows = psql(
      "postgres",
      `SELECT r.key || ':' || string_agg(rp.permission, ',' ORDER BY rp.permission)
         FROM app.role r JOIN app.role_permission rp ON rp.role_id = r.id
        WHERE r.workspace_id IS NULL AND r.level = 'workspace' GROUP BY r.key ORDER BY r.key`,
    ).split("\n");
    expect(rows).toEqual([
      "admin:audit.view,bases.create,groups.manage,members.manage,personal.use,projects.create,roles.manage,teamspaces.create,usage.view,workspace_catalog.manage,workspace_settings.manage",
      "member:bases.create,personal.use,projects.create,teamspaces.create",
      "owner:audit.view,bases.create,groups.manage,members.manage,personal.inspect,personal.use,places.manage,projects.create,roles.manage,teamspaces.create,usage.view,workspace_catalog.manage,workspace_settings.manage",
    ]);
  });

  it("answers per account and workspace", () => {
    for (const permission of WORKSPACE_PERMISSIONS) {
      expect(can(ids.owner, ids.w1, permission)).toContain("can=true");
      expect(can(ids.admin, ids.w1, permission)).toContain(
        `can=${!["places.manage", "personal.inspect"].includes(permission)}`,
      );
    }
    expect(can(ids.member, ids.w1, "projects.create")).toContain("can=true");
    expect(can(ids.member, ids.w1, "members.manage")).toContain("can=false");
    for (const permission of WORKSPACE_PERMISSIONS) {
      expect(can(ids.guest, ids.w1, permission)).toContain("can=false");
      expect(can(ids.x, ids.w1, permission)).toContain("can=false");
      // admin of another workspace, and the instance admin, hold nothing here
      expect(can(ids.other, ids.w1, permission)).toContain("can=false");
      expect(can(ids.ia, ids.w1, permission)).toContain("can=false");
    }
    expect(can(ids.admin, ids.w1, "no.such_permission")).toContain("can=false");
    // a role key "admin" without assigned permissions grants nothing
    expect(can(ids.fake, ids.w1, "members.manage")).toContain("can=false");
    expect(can(ids.helper, ids.w1, "members.manage")).toContain("can=true");
    expect(can(ids.helper, ids.w1, "projects.create")).toContain("can=false");
  });

  it("is false without an acting account", () => {
    const out = psqlSession(
      "buketz_app",
      `SELECT 'can=' || app.has_workspace_permission('${ids.w1}', 'members.manage');`,
    );
    expect(out).toContain("can=false");
  });

  it("is not writable for the runtime role", () => {
    const out = acting(
      ids.admin,
      `INSERT INTO app.role_permission (role_id, permission) VALUES (${role("guest")}, 'members.manage');
DELETE FROM app.role_permission;`,
    );
    expect(out).toContain("row-level security");
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.role_permission WHERE role_id = ${role("guest")}`,
      ),
    ).toBe("0");
  });
});

describe("policies check permissions", () => {
  const insertMember = (who: string) =>
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ids.w1}', '${who}', ${role("guest")});`;
  const memberCount = () =>
    psql(
      "postgres",
      `SELECT count(*) FROM app.workspace_member WHERE user_id = '${ids.newcomer}'`,
    );

  it("refuses member management without members.manage", () => {
    for (const account of [ids.member, ids.guest, ids.x, ids.other, ids.fake]) {
      const out = acting(
        account,
        `${insertMember(ids.newcomer)}
UPDATE app.workspace_member SET role_id = ${role("admin")} WHERE user_id = '${ids.member}';
DELETE FROM app.workspace_member WHERE user_id = '${ids.guest}';`,
      );
      expect(out, String(account)).not.toContain("ERROR: duplicate");
      expect(memberCount()).toBe("0");
    }
    expect(
      psql(
        "postgres",
        `SELECT string_agg(r.key, ',' ORDER BY r.key) FROM app.workspace_member m JOIN app.role r ON r.id = m.role_id WHERE m.workspace_id = '${ids.w1}' AND m.user_id IN ('${ids.member}', '${ids.guest}')`,
      ),
    ).toBe("guest,member");
  });

  it("allows it with members.manage, also for a custom role without the admin role", () => {
    acting(ids.helper, insertMember(ids.newcomer));
    expect(memberCount()).toBe("1");
    acting(
      ids.admin,
      `DELETE FROM app.workspace_member WHERE user_id = '${ids.newcomer}';`,
    );
    expect(memberCount()).toBe("0");
  });

  it("lets nobody give a role with permissions they do not hold", () => {
    const outcome = (account: string, statement: string) => {
      const out = acting(account, statement);
      psql(
        "postgres",
        `DELETE FROM app.workspace_member WHERE user_id = '${ids.newcomer}';
         DELETE FROM app.invitation WHERE token_hash LIKE 'right-%-${run}';`,
      );
      return /row-level security|beyond the rights/.test(out)
        ? "refused"
        : out.includes("ERROR")
          ? out
          : "done";
    };
    const cases: [string, string[]][] = [
      [ids.owner, ["owner", "admin", "member", "guest"]],
      [ids.admin, ["admin", "member", "guest"]],
      [ids.helper, ["guest"]],
      [ids.member, []],
      [ids.other, []],
      [ids.ia, []],
    ];
    for (const [account, given] of cases) {
      for (const key of ["owner", "admin", "member", "guest"]) {
        const id = psql("postgres", `SELECT ${role(key)}`);
        const expected = given.includes(key) ? "done" : "refused";
        expect(
          outcome(
            account,
            `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ids.w1}', '${ids.newcomer}', '${id}');`,
          ),
          `membership ${key}`,
        ).toBe(expected);
        expect(
          outcome(
            account,
            `INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id) VALUES ('right-${run}@qatlas-one.test', 'right-${key}-${run}', now() + interval '1 day', '${ids.w1}', '${id}');`,
          ),
          `invitation ${key}`,
        ).toBe(expected);
      }
    }
  });

  it("lets only workspace_catalog.manage rename the workspace", () => {
    for (const account of [ids.helper, ids.member, ids.other]) {
      acting(
        account,
        `UPDATE app.workspace SET name = 'hacked' WHERE id = '${ids.w1}';`,
      );
    }
    expect(
      psql("postgres", `SELECT name FROM app.workspace WHERE id = '${ids.w1}'`),
    ).toBe(`P1 ${run}`);
    acting(
      ids.admin,
      `UPDATE app.workspace SET name = 'P1 ${run}' WHERE id = '${ids.w1}';`,
    );
  });
});

describe("accepting an invitation into a workspace", () => {
  function invitation(
    label: string,
    options: { expired?: boolean; workspace?: string; role?: string } = {},
  ) {
    const address = `${label}-${run}@qatlas-one.test`;
    invitedAddresses.push(address);
    const token = randomBytes(32).toString("base64url");
    const id = randomUUID();
    const workspace = options.workspace ?? ids.w1;
    psql(
      "postgres",
      `INSERT INTO app.invitation (id, email, token_hash, expires_at, workspace_id, role_id)
       VALUES ('${id}', '${address}', '${hash(token)}',
               now() ${options.expired ? "- interval '1 minute'" : "+ interval '1 day'"},
               '${workspace}', ${options.role ?? role("member")})`,
    );
    return { id, address, token };
  }
  const accept = (id: string, tokenHash: string, user: string) =>
    psql(
      "buketz_app",
      `SELECT app.accept_workspace_invitation('${id}', '${tokenHash}', '${user}')`,
    );
  const memberships = (user: string) =>
    psql(
      "postgres",
      `SELECT count(*) FROM app.workspace_member WHERE user_id = '${user}'`,
    );

  it("requires the workspace and role together", () => {
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id)
       VALUES ('half-${run}@qatlas-one.test', 'h', now() + interval '1 day', '${ids.w1}');`,
    );
    expect(out).toContain("invitation_workspace_role_check");
  });

  it("allows one open invitation per address and workspace", () => {
    const address = `multi-${run}@qatlas-one.test`;
    invitedAddresses.push(address);
    const insert = (ws: string | null, token: string) =>
      `INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id)
       VALUES ('${address}', '${token}-${run}', now() + interval '1 day', ${ws ? `'${ws}'` : "NULL"}, ${ws ? role("guest") : "NULL"});`;
    const out = psqlSession(
      "postgres",
      `${insert(ids.w1, "t1")}\n${insert(ids.w2, "t2")}\n${insert(null, "t3")}\n${insert(ids.w1, "t4")}\n${insert(null, "t5")}`,
    );
    expect(out.match(/duplicate key/g)).toHaveLength(2);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.invitation WHERE email = '${address}'`,
      ),
    ).toBe("3");
  });

  it("creates exactly one membership, also when accepted again", () => {
    const { id, token } = invitation("again");
    expect(accept(id, hash(token), ids.newcomer)).toBe("f"); // address of another account
    expect(memberships(ids.newcomer)).toBe("0");
    // The invited account is the one carrying the address.
    psql(
      "postgres",
      `UPDATE app.auth_user SET email = (SELECT email FROM app.invitation WHERE id = '${id}') WHERE id = '${ids.newcomer}'`,
    );
    expect(accept(id, hash(token), ids.newcomer)).toBe("t");
    expect(accept(id, hash(token), ids.newcomer)).toBe("f");
    expect(memberships(ids.newcomer)).toBe("1");
    expect(
      psql(
        "postgres",
        `SELECT r.key FROM app.workspace_member m JOIN app.role r ON r.id = m.role_id WHERE m.user_id = '${ids.newcomer}'`,
      ),
    ).toBe("member");
    psql(
      "postgres",
      `DELETE FROM app.workspace_member WHERE user_id = '${ids.newcomer}';
       UPDATE app.auth_user SET email = 'newcomer-${run}@qatlas-one.test' WHERE id = '${ids.newcomer}'`,
    );
  });

  it("creates nothing for an expired, used, replaced or mismatching invitation", () => {
    const expired = invitation("expired", { expired: true });
    const used = invitation("used");
    const wrongToken = invitation("wrongtoken");
    for (const i of [expired, used, wrongToken]) {
      psql(
        "postgres",
        `UPDATE app.auth_user SET email = '${i.address}' WHERE id = '${ids.newcomer}'`,
      );
      if (i === used) {
        psql(
          "postgres",
          `UPDATE app.invitation SET accepted_at = now() WHERE id = '${i.id}'`,
        );
      }
      const tokenHash = i === wrongToken ? hash("replaced") : hash(i.token);
      expect(accept(i.id, tokenHash, ids.newcomer)).toBe("f");
      expect(memberships(ids.newcomer)).toBe("0");
    }
    expect(accept(randomUUID(), hash("x"), ids.newcomer)).toBe("f");
    psql(
      "postgres",
      `UPDATE app.auth_user SET email = 'newcomer-${run}@qatlas-one.test' WHERE id = '${ids.newcomer}'`,
    );
  });

  it("creates the membership through the accept route, once", async () => {
    const { address, token } = invitation("route", { role: role("guest") });
    const post = () =>
      fetch(new URL("/einladung/annehmen", baseUrl), {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          password: randomBytes(18).toString("base64url"),
        }),
      });
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(400);
    const count = (where: string) =>
      psql(
        "postgres",
        `SELECT count(*) FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id JOIN app.role r ON r.id = m.role_id WHERE u.email = '${address}' AND ${where}`,
      );
    expect(count(`m.workspace_id = '${ids.w1}' AND r.key = 'guest'`)).toBe("1");
    expect(count("true")).toBe("1");
  });
});
