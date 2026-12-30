import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { actionId, invoke } from "./forms";
import { offered } from "./frame";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Member management through the pages and server actions of /workspaces/<id>/mitglieder, as seen
// by browsers with a session cookie. Accounts, sessions and workspaces are created and removed with
// SQL, so the stack stays free of test data and of an instance admin.
const origin = new URL(baseUrl).origin;
const mailpitUrl =
  process.env.QATLAS_ONE_MAILPIT_URL ?? "http://mailpit.localhost:27000";
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "qatlas-one.session_token";

const names = [
  "admin", // admin of w1, TOTP
  "admin2", // admin of w1, no TOTP
  "member", // member of w1
  "guest", // guest of w1
  "removable", // member of w1
  "other", // admin of w2, TOTP
  "x", // no membership at all, TOTP
  "target", // existing account without membership
  "solo", // only admin of w3, TOTP
  "aa", // admin of w4, TOTP
  "bb", // admin of w4, TOTP
  "owner", // owner of w5, TOTP
  "owner2", // owner of w5, TOTP
  "deputy", // admin of w5, TOTP
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const email = (n: string) => `${n}-${run}@qatlas-one.test`;
const ws = {
  w1: randomUUID(),
  w2: randomUUID(),
  w3: randomUUID(),
  w4: randomUUID(),
  w5: randomUUID(),
};
const wsName = (key: keyof typeof ws) => `Mitglieder ${key} ${run}`;
const customRoleW2 = randomUUID();
const cookies = {} as Record<Name, string>;
const mailIds: string[] = [];

const role = (key: string) =>
  psql(
    "postgres",
    `SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}'`,
  );

function sign(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`;
}

const path = (workspace: string) => `/workspaces/${workspace}/mitglieder`;

function get(pathname: string, cookie?: string): Promise<Response> {
  return fetch(new URL(pathname, baseUrl), {
    headers: cookie ? { Cookie: cookie } : {},
    redirect: "manual",
  });
}

/** The start page leads on to the projects of a workspace. */
async function home(cookie: string): Promise<string> {
  const response = await fetch(new URL("/", baseUrl), {
    headers: { Cookie: cookie },
  });
  return response.text();
}

const ACTIONS = {
  add: "addMemberAction",
  role: "changeRoleAction",
  remove: "removeMemberAction",
} as const;
type Kind = keyof typeof ACTIONS;
const actions = {} as Record<Kind, string>;

/** Calls an action like the page does, with any cookie, and gives what it answered. */
const act = (
  kind: Kind,
  cookie: string,
  workspace: string,
  input: Record<string, string>,
): Promise<string> =>
  invoke(path(workspace), cookie, actions[kind], [
    ["workspaceId", workspace],
    ...Object.entries(input),
  ]);

const members = (workspace: string) =>
  psql(
    "postgres",
    `SELECT coalesce(string_agg(u.email || ':' || r.key, ',' ORDER BY u.email), '')
       FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
       JOIN app.role r ON r.id = m.role_id WHERE m.workspace_id = '${workspace}'`,
  );
const membershipCount = (address: string) =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id WHERE u.email = '${address}'`,
  );
const roleOf = (workspace: string, name: Name) =>
  psql(
    "postgres",
    `SELECT r.key FROM app.workspace_member m JOIN app.role r ON r.id = m.role_id WHERE m.workspace_id = '${workspace}' AND m.user_id = '${ids[name]}'`,
  );

/** Waits for the count-th mail to an address and returns the newest one's text. */
async function latestMail(to: string, count: number): Promise<string> {
  type Search = { messages: { ID: string }[] };
  const search = await waitFor(
    async () =>
      (await (
        await fetch(
          `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
        )
      ).json()) as Search,
    (result) => result.messages.length >= count,
    30_000,
    500,
  );
  expect(search.messages.length).toBe(count);
  for (const message of search.messages) {
    if (!mailIds.includes(message.ID)) mailIds.push(message.ID);
  }
  const message = (await (
    await fetch(`${mailpitUrl}/api/v1/message/${search.messages[0]!.ID}`)
  ).json()) as { Text: string };
  return message.Text;
}

async function invitationToken(to: string, count: number): Promise<string> {
  const link = (await latestMail(to, count)).match(
    /https?:\/\/\S+\/einladung\/\S+/,
  )?.[0];
  expect(link).toBeDefined();
  return new URL(link!).pathname.split("/").pop()!;
}

const accept = (token: string) =>
  fetch(new URL("/einladung/annehmen", baseUrl), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      token,
      password: randomBytes(18).toString("base64url"),
    }),
  });

beforeAll(async () => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const q = (value: string) => `'${value}'`;
  const noTotp = new Set<Name>([
    "admin2",
    "member",
    "guest",
    "removable",
    "target",
  ]);
  const rows = names
    .map(
      (n) =>
        `(${q(ids[n])}, ${q(n)}, ${q(email(n))}, true, ${noTotp.has(n) ? "false" : "true"})`,
    )
    .join(",");
  const totp = names
    .filter((n) => !noTotp.has(n))
    .map(
      (n) =>
        `INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', ${q(ids[n])}, true);`,
    )
    .join("\n");
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    cookies[n] = sign(token, secret);
    return `(${q(randomUUID())}, now() + interval '1 hour', ${q(token)}, now(), ${q(ids[n])})`;
  });
  const r = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `(${q(workspace)}, ${q(ids[n])}, ${r(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES ${rows};
${totp}
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES
  (${q(ws.w1)}, ${q(wsName("w1"))}), (${q(ws.w2)}, ${q(wsName("w2"))}),
  (${q(ws.w3)}, ${q(wsName("w3"))}), (${q(ws.w4)}, ${q(wsName("w4"))}),
  (${q(ws.w5)}, ${q(wsName("w5"))});
INSERT INTO app.role (id, workspace_id, key, name) VALUES (${q(customRoleW2)}, ${q(ws.w2)}, 'custom', 'Custom');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.w1, "admin", "admin"),
    member(ws.w1, "admin2", "admin"),
    member(ws.w1, "member", "member"),
    member(ws.w1, "guest", "guest"),
    member(ws.w1, "removable", "member"),
    member(ws.w2, "other", "admin"),
    member(ws.w3, "solo", "admin"),
    member(ws.w4, "aa", "admin"),
    member(ws.w4, "bb", "admin"),
    member(ws.w5, "owner", "owner"),
    member(ws.w5, "owner2", "owner"),
    member(ws.w5, "deputy", "admin"),
  ].join(",")};`,
  );
  expect(out).not.toContain("ERROR");
  for (const kind of Object.keys(ACTIONS) as Kind[]) {
    actions[kind] = await actionId(path(ws.w1), cookies.admin, ACTIONS[kind]);
  }
});

afterAll(async () => {
  const list = names.map((n) => `'${ids[n]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.invitation WHERE email LIKE '%-${run}@qatlas-one.test';
DELETE FROM app.workspace WHERE name LIKE '% ${run}';
DELETE FROM app.auth_user WHERE id IN (${list}) OR email LIKE '%-${run}@qatlas-one.test';`,
  );
  if (mailIds.length > 0) {
    await fetch(`${mailpitUrl}/api/v1/messages`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ IDs: mailIds }),
    });
  }
});

describe("members page", () => {
  it("shows members, roles and invitations to an admin with TOTP", async () => {
    const html = await (await get(path(ws.w1), cookies.admin)).text();
    for (const n of ["admin", "member", "guest", "removable"] as const) {
      expect(html, n).toContain(email(n));
    }
    expect(html).not.toContain(email("other"));
    expect(html).not.toContain(email("solo"));
  });

  it("does not exist for a member, a guest, a stranger or an admin of another workspace", async () => {
    for (const n of ["member", "guest", "x", "other"] as const) {
      expect((await get(path(ws.w1), cookies[n])).status, n).toBe(404);
    }
    expect((await get(path("not-a-uuid"), cookies.admin)).status).toBe(404);
    expect((await get(path(randomUUID()), cookies.admin)).status).toBe(404);
  });

  it("asks an admin without confirmed TOTP for the setup and a visitor for the sign-in", async () => {
    const noTotp = await get(path(ws.w1), cookies.admin2);
    expect(noTotp.status).toBe(307);
    expect(new URL(noTotp.headers.get("location")!, baseUrl).pathname).toBe(
      "/konto/zwei-faktor",
    );
    const anonymous = await get(path(ws.w1));
    expect(anonymous.status).toBe(307);
    expect(new URL(anonymous.headers.get("location")!, baseUrl).pathname).toBe(
      "/anmelden",
    );
  });

  it("offers the page to admins only", async () => {
    expect(offered(await home(cookies.admin), ws.w1)).toMatchObject({
      canManageMembers: true,
    });
    for (const n of ["member", "guest"] as const) {
      expect(offered(await home(cookies[n]), ws.w1), n).toMatchObject({
        canManageMembers: false,
      });
    }
  });
});

describe("member operations need the permission and a confirmed TOTP", () => {
  it("refuses every operation to a member, a guest, a stranger, a foreign admin and an admin without TOTP", async () => {
    const before = members(ws.w1);
    for (const n of ["member", "guest", "x", "other", "admin2"] as const) {
      await act("add", cookies[n], ws.w1, {
        email: email("target"),
        roleId: role("admin"),
      });
      await act("role", cookies[n], ws.w1, {
        userId: ids.member,
        roleId: role("admin"),
      });
      await act("role", cookies[n], ws.w1, {
        userId: ids[n],
        roleId: role("admin"),
      });
      await act("remove", cookies[n], ws.w1, { userId: ids.guest });
      await act("remove", cookies[n], ws.w1, { userId: ids.admin });
      expect(members(ws.w1), n).toBe(before);
    }
    expect(membershipCount(email("target"))).toBe("0");
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.invitation WHERE workspace_id = '${ws.w1}'`,
      ),
    ).toBe("0");
  });
});

describe("adding members", () => {
  it("makes an existing account a member at once and mails it", async () => {
    const response = await act("add", cookies.admin, ws.w1, {
      email: email("target").toUpperCase(),
      roleId: role("guest"),
    });
    expect(response).toContain("ist jetzt Mitglied");
    expect(roleOf(ws.w1, "target")).toBe("guest");
    expect(await latestMail(email("target"), 1)).toContain(wsName("w1"));
    expect(await home(cookies.target)).toContain(wsName("w1"));

    const again = await act("add", cookies.admin, ws.w1, {
      email: email("target"),
      roleId: role("admin"),
    });
    expect(again).toContain("schon Mitglied");
    expect(roleOf(ws.w1, "target")).toBe("guest");
  });

  it("rejects an invalid address and a role of another workspace", async () => {
    const before = members(ws.w1);
    await act("add", cookies.admin, ws.w1, {
      email: "no-address",
      roleId: role("guest"),
    });
    const foreign = await act("add", cookies.admin, ws.w1, {
      email: email("x"),
      roleId: customRoleW2,
    });
    expect(foreign).toContain("Rolle gibt es in diesem Workspace nicht");
    expect(members(ws.w1)).toBe(before);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.invitation WHERE workspace_id = '${ws.w1}'`,
      ),
    ).toBe("0");
  });

  it("invites an unknown address with workspace and role, and accepting creates one membership", async () => {
    const address = email("newbie");
    const response = await act("add", cookies.admin, ws.w1, {
      email: address,
      roleId: role("member"),
      name: "Newbie",
    });
    expect(response).toContain(`Einladung an ${address}`);
    expect(
      psql(
        "postgres",
        `SELECT workspace_id = '${ws.w1}' AND role_id = '${role("member")}' FROM app.invitation WHERE email = '${address}'`,
      ),
    ).toBe("t");
    expect(await (await get(path(ws.w1), cookies.admin)).text()).toContain(
      address,
    );
    // Not before the invitation is accepted, and no account yet.
    expect(membershipCount(address)).toBe("0");

    const token = await invitationToken(address, 1);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.invitation WHERE token_hash LIKE '%${token}%'`,
      ),
    ).toBe("0");
    expect(
      psql(
        "postgres",
        `SELECT token_hash = '${createHash("sha256").update(token).digest("hex")}' FROM app.invitation WHERE email = '${address}'`,
      ),
    ).toBe("t");

    expect((await accept(token)).status).toBe(200);
    expect((await accept(token)).status).toBe(400);
    expect(membershipCount(address)).toBe("1");
    expect(
      psql(
        "postgres",
        `SELECT r.key FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id JOIN app.role r ON r.id = m.role_id WHERE u.email = '${address}' AND m.workspace_id = '${ws.w1}'`,
      ),
    ).toBe("member");
  });

  it("turns all open workspace invitations of an address into memberships when one is accepted", async () => {
    const address = email("multi");
    await act("add", cookies.admin, ws.w1, {
      email: address,
      roleId: role("member"),
    });
    const first = await invitationToken(address, 1);
    await act("add", cookies.other, ws.w2, {
      email: address,
      roleId: role("guest"),
    });
    const second = await invitationToken(address, 2);
    expect(first).not.toBe(second);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.invitation WHERE email = '${address}' AND accepted_at IS NULL`,
      ),
    ).toBe("2");
    // Expired invitations stay as they are.
    await act("add", cookies.aa, ws.w4, {
      email: address,
      roleId: role("guest"),
    });
    psql(
      "postgres",
      `UPDATE app.invitation SET expires_at = now() - interval '1 minute' WHERE email = '${address}' AND workspace_id = '${ws.w4}'`,
    );

    expect((await accept(first)).status).toBe(200);
    expect(membershipCount(address)).toBe("2");
    expect(
      psql(
        "postgres",
        `SELECT string_agg(m.workspace_id || ':' || r.key, ',' ORDER BY m.workspace_id) FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id JOIN app.role r ON r.id = m.role_id WHERE u.email = '${address}'`,
      ),
    ).toBe([`${ws.w1}:member`, `${ws.w2}:guest`].sort().join(","));
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.invitation WHERE email = '${address}' AND accepted_at IS NULL`,
      ),
    ).toBe("1");
    // The link of the other invitation is used up as well, and nothing is created twice.
    expect((await accept(second)).status).toBe(400);
    expect(membershipCount(address)).toBe("2");
  });
});

describe("changing roles and removing members", () => {
  it("changes a role and rejects a role of another workspace", async () => {
    await act("role", cookies.admin, ws.w1, {
      userId: ids.member,
      roleId: role("guest"),
    });
    expect(roleOf(ws.w1, "member")).toBe("guest");
    await act("role", cookies.admin, ws.w1, {
      userId: ids.member,
      roleId: customRoleW2,
    });
    expect(roleOf(ws.w1, "member")).toBe("guest");
    // A foreign account is not a member of this workspace.
    const stranger = await act("role", cookies.admin, ws.w1, {
      userId: ids.x,
      roleId: role("guest"),
    });
    expect(stranger).toContain("kein Mitglied");
    expect(membershipCount(email("x"))).toBe("0");
  });

  it("removes a member, who then no longer sees the workspace in the same session", async () => {
    expect(await home(cookies.removable)).toContain(wsName("w1"));
    const response = await act("remove", cookies.admin, ws.w1, {
      userId: ids.removable,
    });
    expect(response).toContain("Mitglied entfernt");
    expect(membershipCount(email("removable"))).toBe("0");
    expect(await home(cookies.removable)).not.toContain(wsName("w1"));
    expect((await get(path(ws.w1), cookies.removable)).status).toBe(404);
    // Members of the other workspace are untouched.
    expect(roleOf(ws.w2, "other")).toBe("admin");
  });

  it("keeps the last admin: neither removed nor demoted", async () => {
    const attempts: { kind: Kind; fields: Record<string, string> }[] = [
      { kind: "remove", fields: { userId: ids.solo } },
      {
        kind: "role",
        fields: { userId: ids.solo, roleId: role("member") },
      },
      {
        kind: "role",
        fields: { userId: ids.solo, roleId: role("guest") },
      },
    ];
    for (const input of attempts) {
      const response = await act(input.kind, cookies.solo, ws.w3, input.fields);
      expect(response).toContain("letzte Person");
      expect(members(ws.w3)).toBe(`${email("solo")}:admin`);
    }
  });

  it("keeps one admin when two admins remove each other at once", async () => {
    for (let i = 0; i < 3; i += 1) {
      await Promise.all([
        act("remove", cookies.aa, ws.w4, { userId: ids.bb }),
        act("remove", cookies.bb, ws.w4, { userId: ids.aa }),
      ]);
      expect(
        psql(
          "postgres",
          `SELECT count(*) FROM app.workspace_member WHERE workspace_id = '${ws.w4}'`,
        ),
      ).toBe("1");
      // Restore the second admin for the next round.
      psql(
        "postgres",
        `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
         SELECT '${ws.w4}', u.id, (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'admin')
           FROM app.auth_user u WHERE u.id IN ('${ids.aa}', '${ids.bb}')
         ON CONFLICT DO NOTHING`,
      );
    }
  });
});

describe("owners", () => {
  const operate = async (
    who: Name,
    kind: Kind,
    fields: Record<string, string>,
  ) => act(kind, cookies[who], ws.w5, fields);

  it("are out of reach of an admin", async () => {
    const before = members(ws.w5);
    const html = await (await get(path(ws.w5), cookies.deputy)).text();
    expect(html).toContain(email("owner"));
    expect(html).not.toContain(`value="${role("owner")}"`);
    const mine = await (await get(path(ws.w5), cookies.owner)).text();
    expect(mine).toContain(`value="${role("owner")}"`);

    for (const userId of [ids.owner, ids.owner2]) {
      expect(
        await operate("deputy", "role", { userId, roleId: role("member") }),
      ).toContain("nur ein Owner");
      expect(await operate("deputy", "remove", { userId })).toContain(
        "nur ein Owner",
      );
    }
    expect(
      await operate("deputy", "role", {
        userId: ids.deputy,
        roleId: role("owner"),
      }),
    ).toContain("die du selbst nicht hast");
    expect(
      await operate("deputy", "add", {
        email: email("target"),
        roleId: role("owner"),
      }),
    ).toContain("die du selbst nicht hast");
    expect(
      await operate("deputy", "add", {
        email: email("ownerless"),
        roleId: role("owner"),
      }),
    ).toContain("die du selbst nicht hast");
    expect(members(ws.w5)).toBe(before);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.invitation WHERE workspace_id = '${ws.w5}'`,
      ),
    ).toBe("0");
  });

  it("invite further owners, and an admin cannot replace that invitation", async () => {
    const address = email("newowner");
    expect(
      await operate("owner", "add", { email: address, roleId: role("owner") }),
    ).toContain(`Einladung an ${address}`);
    expect(
      await operate("deputy", "add", {
        email: address,
        roleId: role("member"),
      }),
    ).toContain("ändert nur ein Owner");
    const token = await invitationToken(address, 1);
    expect((await accept(token)).status).toBe(200);
    expect(members(ws.w5)).toContain(`${address}:owner`);
    psql(
      "postgres",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.w5}' AND user_id = (SELECT id FROM app.auth_user WHERE email = '${address}')`,
    );
  });

  it("appoint and dismiss each other, but the last one stays", async () => {
    const change = (userId: string, key: string) =>
      operate("owner", "role", { userId, roleId: role(key) });
    await change(ids.deputy, "owner");
    expect(roleOf(ws.w5, "deputy")).toBe("owner");
    await change(ids.deputy, "admin");
    expect(roleOf(ws.w5, "deputy")).toBe("admin");
    await change(ids.owner2, "admin");
    expect(roleOf(ws.w5, "owner2")).toBe("admin");
    expect(await change(ids.owner, "admin")).toContain("letzte aktive Owner");
    expect(await operate("owner", "remove", { userId: ids.owner })).toContain(
      "letzte aktive Owner",
    );
    expect(roleOf(ws.w5, "owner")).toBe("owner");
    await change(ids.owner2, "owner");
    expect(roleOf(ws.w5, "owner2")).toBe("owner");
  });

  it("keep one when two remove each other at once", async () => {
    for (let i = 0; i < 3; i += 1) {
      await Promise.all([
        operate("owner", "remove", { userId: ids.owner2 }),
        operate("owner2", "remove", { userId: ids.owner }),
      ]);
      expect(members(ws.w5).match(/:owner/g)).toHaveLength(1);
      psql(
        "postgres",
        `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
         SELECT '${ws.w5}', u.id, '${role("owner")}'
           FROM app.auth_user u WHERE u.id IN ('${ids.owner}', '${ids.owner2}')
         ON CONFLICT DO NOTHING`,
      );
    }
  });
});
