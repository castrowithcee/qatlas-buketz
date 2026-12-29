import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { deleteAccount } from "@/lib/accounts/administration";
import {
  addPersonalMember,
  changePersonalMemberRole,
  findPersonalCandidate,
  getPersonal,
  listPersonal,
  listPersonalMembers,
  openPersonal,
  removePersonalMember,
} from "@/lib/personal";
import { listChanges } from "@/lib/sync";
import { createApiToken, listScopeOptions } from "@/lib/tokens";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  newPage,
  ok,
  openSessions,
  pageRows,
  role,
  roleId,
  setRole,
  setUp,
  sql,
  status,
  tearDown,
  team,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { psqlSession, waitFor } from "./stack";

// Personal areas: how they arise, who may do what in them, tokens and moving pages. That nobody else
// learns of them is in persoenlicher-bereich-sichtbarkeit.test.ts. The operations run against the
// runtime role through psql-db.ts, the rest over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const passes = (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  });
  return {
    checkInstanceAdmin: passes,
    checkWorkspacePermission: passes,
    getSessionFor: (headers: Headers) => ({
      user: { id: headers.get("x-account") },
      session: { id: headers.get("x-account") },
    }),
  };
});
vi.mock("@/lib/auth/server", () => ({
  unusablePasswordHash: async () => "unusable",
  sendPasswordResetByAdmin: vi.fn(async () => true),
}));

const OPEN = `/workspaces/${ws.own}/personal-area`;
let area = "";
const pagesOf = () => `/personal-areas/${area}/pages`;
const viewer = () => roleId("project_viewer");
const inWorkspace = (n: Name, key: string) =>
  admin(
    `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );
const leave = (n: Name) =>
  admin(
    `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );
const join = (n: Name) =>
  admin(
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids[n]}', ${role("member")});`,
  );
const invite = async (n: Name, key = "project_viewer") =>
  expect(
    await addPersonalMember(actor("member"), area, {
      userId: ids[n],
      roleId: roleId(key),
    }),
  ).toEqual({ status: "added" });
/** With this role in the area, whatever a test before has left. */
const invited = (n: Name, key: string) =>
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${area}', '${ws.own}', 'personal', '${ids[n]}', ${role(key)})
  ON CONFLICT (place_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id;`);
const end = async (n: Name) =>
  expect(
    await removePersonalMember(actor("member"), area, ids[n]),
  ).toMatchObject({ status: "removed" });
const canEdit = async (n: Name) =>
  (await getPersonal(actor(n), area))?.canEdit ?? null;

beforeAll(async () => {
  setUp();
  openSessions();
  area = (await ok(call("member", "PUT", OPEN))).id;
});
// A test that changes who is in the workspace may fail halfway.
beforeEach(() => {
  admin(`INSERT INTO app.workspace_member AS wm (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.member}', ${role("member")}), ('${ws.own}', '${ids.friend}', ${role("member")})
  ON CONFLICT (workspace_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id WHERE wm.role_id <> EXCLUDED.role_id;
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, p.workspace_id, p.kind, '${ids.member}', ${role("project_editor")}
    FROM app.place p WHERE p.id IN ('${team.project}', '${team.teamspace}', '${team.base}')
  ON CONFLICT DO NOTHING;`);
});
afterAll(tearDown);

describe("opening", () => {
  it("makes one the first time and finds the same one afterwards", async () => {
    const again = await ok(call("member", "PUT", OPEN));
    expect(again).toEqual({
      id: area,
      name: "Persönlicher Bereich",
      own: true,
      owner: { id: ids.member, name: "Konto member" },
      role: expect.any(String),
      canEdit: true,
    });
    expect(await ok(call("member", "GET", `/personal-areas/${area}`))).toEqual(
      again,
    );
    expect(
      await ok(call("member", "GET", `/workspaces/${ws.own}/personal-areas`)),
    ).toEqual({ data: [again], canOpen: true });
  });

  it("makes exactly one, however many ask at once", async () => {
    expect(await listPersonal(actor("colleague"), ws.own)).toEqual({
      areas: [],
      canOpen: true,
    });
    const opened = await Promise.all(
      Array.from({ length: 5 }, () => openPersonal(actor("colleague"), ws.own)),
    );
    const found = new Set(
      opened.map((result) => result.status === "open" && result.personal.id),
    );
    expect(found.size).toBe(1);
    expect(found.has(false)).toBe(false);
    expect(
      sql(
        `SELECT count(*) FROM app.personal WHERE workspace_id = '${ws.own}' AND owner_id = '${ids.colleague}'`,
      ),
    ).toBe("1");
    expect(
      sql(
        `SELECT count(*) FROM app.change WHERE account_id = '${ids.colleague}' AND object_type = 'personal'`,
      ),
    ).toBe("1");
  });

  it("is refused to a guest, and unknown to who is not in the workspace", async () => {
    expect(await status(call("guest", "PUT", OPEN))).toBe(403);
    expect(await openPersonal(actor("guest"), ws.own)).toEqual({
      status: "forbidden",
    });
    for (const n of ["outsider", "instance"] as const) {
      expect(await status(call(n, "PUT", OPEN)), n).toBe(404);
      expect(await listPersonal(actor(n), ws.own), n).toBeNull();
    }
  });

  it("goes through the function alone, and only for the acting account", () => {
    for (const statement of [
      `INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${randomUUID()}', '${ws.own}', '${ids.owner}');`,
      `UPDATE app.personal SET owner_id = '${ids.owner}';`,
      `DELETE FROM app.personal;`,
    ]) {
      expect(acting("owner", statement), statement).toContain(
        "permission denied",
      );
    }
    for (const n of ["guest", "outsider", "instance"] as const) {
      expect(
        acting(n, `SELECT app.open_personal('${ws.own}') IS NULL;`),
        n,
      ).toBe("t");
    }
  });

  it("holds pages and files, but no project, base or board", () => {
    const place = `'${ws.own}', '${area}'`;
    for (const statement of [
      `INSERT INTO app.place (workspace_id, id, kind) VALUES (${place}, 'base');`,
      `INSERT INTO app.base_table (workspace_id, base_id, name, position) VALUES (${place}, 'T', 1);`,
      `INSERT INTO app.task_project (workspace_id, project_id, task_id) VALUES (${place}, '${team.task}');`,
    ]) {
      expect(
        acting("member", `${statement}\nSET CONSTRAINTS ALL IMMEDIATE;`),
        statement,
      ).toContain("ERROR");
    }
  });
});

describe("invitations", () => {
  it("give a role that does not manage, to members and guests of the workspace", async () => {
    expect(
      await findPersonalCandidate(
        actor("member"),
        area,
        sql(`SELECT email FROM app.auth_user WHERE id = '${ids.outsider}'`),
      ),
    ).toEqual({ status: "not_workspace_member" });
    const members = await listPersonalMembers(actor("member"), area);
    if (members.status !== "ok") throw new Error(members.status);
    expect(members.members).toMatchObject([
      { userId: ids.member, ownRoleId: null },
    ]);
    expect(members.roles.map(({ id }) => id).sort()).toEqual(
      ["project_viewer", "project_commenter", "project_editor"]
        .map(roleId)
        .sort(),
    );
    const add = (n: Name, key: string) =>
      addPersonalMember(actor("member"), area, {
        userId: ids[n],
        roleId: roleId(key),
      });
    expect(await add("friend", "project_manager")).toEqual({
      status: "invalid_role",
    });
    expect(await add("outsider", "project_viewer")).toEqual({
      status: "not_workspace_member",
    });
    expect(await add("member", "project_viewer")).toEqual({
      status: "already_member",
    });

    const page = await ok(
      call("member", "POST", pagesOf(), newPage("Notiz")),
      201,
    );
    const rename = (n: Name) =>
      status(
        call(n, "PATCH", `/pages/${page.id}`, {
          title: "Notiz 2",
          version: page.version,
        }),
      );
    for (const [n, key] of [
      ["friend", "project_viewer"],
      ["guest", "project_commenter"],
    ] as const) {
      expect(await status(call(n, "GET", `/pages/${page.id}`)), n).toBe(404);
      await invite(n, key);
      expect(await ok(call(n, "GET", `/personal-areas/${area}`))).toMatchObject(
        {
          name: "Persönlicher Bereich von Konto member",
          own: false,
          canEdit: false,
        },
      );
      expect(await status(call(n, "GET", `/pages/${page.id}`)), n).toBe(200);
      expect(await rename(n), n).toBe(403);
    }
    expect(
      await changePersonalMemberRole(
        actor("member"),
        area,
        ids.friend,
        roleId("project_manager"),
      ),
    ).toMatchObject({ status: "invalid_role" });
    expect(
      await changePersonalMemberRole(
        actor("member"),
        area,
        ids.friend,
        roleId("project_editor"),
      ),
    ).toMatchObject({ status: "changed" });
    expect(await rename("friend")).toBe(200);
    // Names, but the addresses of others only to who manages it.
    const seen = await ok<{ data: { id: string; email: string | null }[] }>(
      call("friend", "GET", `/personal-areas/${area}/members?fields=id,email`),
    );
    expect(seen.data).toHaveLength(3);
    expect(seen.data.every(({ email }) => email === null)).toBe(true);
    await end("guest");
    expect(await status(call("guest", "GET", `/pages/${page.id}`))).toBe(404);
  });

  it("come from the owner alone, in person", async () => {
    const added = { userId: ids.colleague, roleId: viewer() };
    for (const n of ["friend", "owner", "admin", "instance"] as const) {
      expect(await addPersonalMember(actor(n), area, added), n).toEqual({
        status: "forbidden",
      });
      expect(
        acting(
          n,
          `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${area}', '${ws.own}', 'personal', '${ids.colleague}', ${role("project_viewer")});`,
        ),
        n,
      ).toContain("row-level security");
    }
    const refused = await call(
      "member",
      "POST",
      `/personal-areas/${area}/members`,
      { accountId: added.userId, roleId: added.roleId },
    );
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.code).toBe("token_not_allowed");
  });

  it("are refused by the database for managers, the owner, groups and tokens", () => {
    invited("friend", "project_editor");
    const member = (n: Name, key: string) =>
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${area}', '${ws.own}', 'personal', '${ids[n]}', ${role(key)});`;
    for (const statement of [
      member("colleague", "project_manager"),
      member("member", "project_viewer"),
      `UPDATE app.place_member SET role_id = ${role("project_manager")} WHERE place_id = '${area}';`,
    ]) {
      expect(acting("member", statement), statement).toContain(
        "nobody else manages a personal area",
      );
    }
    const token = sql(
      `SELECT id FROM app.api_token WHERE token_hash = '${tokens.member.hash}'`,
    );
    expect(
      acting(
        "member",
        `SELECT set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${member("colleague", "project_viewer")}`,
      ),
    ).toMatch(/nobody else manages|row-level security/);
    const group = randomUUID();
    admin(
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Runde');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES ('${group}', '${ws.own}', '${ids.colleague}', true);`,
    );
    for (const responsible of [false, true]) {
      // Not even the owner of the tables can.
      expect(
        psqlSession(
          "postgres",
          `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible) VALUES ('${area}', '${ws.own}', 'personal', '${group}', ${role("project_viewer")}, ${responsible});`,
        ),
      ).toContain("place_group_kind_check");
    }
    // Managing the own area shows no group of the workspace either.
    expect(acting("member", "SELECT count(*) FROM app.account_group;")).toBe(
      "0",
    );
  });

  it("tell the invited of their access and its end", async () => {
    const last = Number(
      sql(`SELECT max(seq) FROM app.change WHERE workspace_id = '${ws.own}'`),
    );
    await invite("colleague");
    await end("colleague");
    const told = await listChanges(actor("colleague"), ws.own, {
      after: last,
      limit: 100,
    });
    if (told.status !== "ok") throw new Error(told.status);
    expect(told.items).toContainEqual({
      seq: expect.any(Number),
      type: "personal",
      id: area,
      projectId: null,
      personalId: area,
      kind: "access_lost",
      version: null,
    });
  });
});

describe("without the right to have one", () => {
  it("everybody only reads until it comes back", async () => {
    invited("friend", "project_editor");
    expect(await canEdit("friend")).toBe(true);
    inWorkspace("member", "guest");
    expect(await ok(call("member", "PUT", OPEN))).toMatchObject({
      id: area,
      canEdit: false,
    });
    expect(await listPersonal(actor("member"), ws.own)).toMatchObject({
      areas: [{ id: area, canManage: false }],
      canOpen: false,
    });
    for (const n of ["member", "friend"] as const) {
      expect(await canEdit(n), n).toBe(false);
      expect(await status(call(n, "GET", pagesOf())), n).toBe(200);
      expect(
        await status(call(n, "POST", pagesOf(), newPage("Zu spät"))),
        n,
      ).toBe(403);
      expect(
        await status(
          call(n, "POST", `/personal-areas/${area}/files?name=a.txt`, "a"),
        ),
        n,
      ).toBe(403);
    }
    expect(
      await addPersonalMember(actor("member"), area, {
        userId: ids.colleague,
        roleId: viewer(),
      }),
    ).toEqual({ status: "forbidden" });
    inWorkspace("member", "member");
    expect(await canEdit("member")).toBe(true);
    expect(await canEdit("friend")).toBe(true);
  });

  it("an own role decides by its rights alone", async () => {
    const own = randomUUID();
    admin(`INSERT INTO app.role (id, workspace_id, level, key, name) VALUES ('${own}', '${ws.own}', 'workspace', 'eigene', 'Eigene');
UPDATE app.workspace_member SET role_id = '${own}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';`);
    expect(await canEdit("member")).toBe(false);
    admin(
      `INSERT INTO app.role_permission (role_id, permission) VALUES ('${own}', 'personal.use');`,
    );
    expect(await canEdit("member")).toBe(true);
    inWorkspace("member", "member");
  });

  it("who leaves the workspace reaches nothing and finds everything but the invited on return", async () => {
    invited("friend", "project_editor");
    const page = await ok(
      call("member", "POST", pagesOf(), newPage("Bleibt")),
      201,
    );
    const list = () => ok<{ data: Doc[] }>(call("member", "GET", pagesOf()));
    const before = await list();
    leave("member");
    expect(await status(call("member", "GET", pagesOf()))).toBe(404);
    expect(await status(call("member", "GET", `/pages/${page.id}`))).toBe(404);
    expect(await canEdit("friend")).toBeNull();
    join("member");
    expect(await list()).toEqual(before);
    expect((await ok(call("member", "PUT", OPEN))).id).toBe(area);
    expect(await canEdit("friend")).toBeNull();
  });

  it("an invitation ends with the membership of the invited", async () => {
    invited("friend", "project_viewer");
    leave("friend");
    expect(
      sql(
        `SELECT count(*) FROM app.place_member WHERE place_id = '${area}' AND user_id = '${ids.friend}'`,
      ),
    ).toBe("0");
    join("friend");
    expect(await canEdit("friend")).toBeNull();
  });
});

describe("tokens", () => {
  const made = async (
    n: Name,
    choice: { personalIds?: string[]; excludesPersonal?: boolean },
  ) => {
    const result = await createApiToken(as(n), {
      name: "Agent",
      readOnly: false,
      workspaceIds: [],
      projectIds: [],
      teamspaceIds: [],
      baseIds: [],
      allWorkspaces: !Object.keys(choice).some((key) => key.endsWith("Ids")),
      ...choice,
    });
    if (result.status !== "created") return result.status;
    return { token: result.token };
  };
  const reaches = async (token: { token: string }) => [
    await status(call(token, "GET", `/personal-areas/${area}`)),
    await status(call(token, "GET", `/teamspaces/${team.teamspace}`)),
  ];

  it("are offered the areas the account sees, and no other", async () => {
    invited("friend", "project_viewer");
    const offered = async (n: Name) => {
      const options = await listScopeOptions(as(n));
      if (options.status !== "ok") throw new Error(options.status);
      return options.workspaces.flatMap(({ personal }) => personal);
    };
    expect(await offered("member")).toEqual([
      { id: area, name: "Persönlicher Bereich" },
    ]);
    expect(await offered("friend")).toEqual([
      { id: area, name: "Persönlicher Bereich von Konto member" },
    ]);
    expect(await offered("owner")).toEqual([]);
    expect(await made("owner", { personalIds: [area] })).toBe("invalid_scope");
  });

  it("reach only the area they are restricted to", async () => {
    const token = await made("member", { personalIds: [area] });
    if (typeof token === "string") throw new Error(token);
    expect(await reaches(token)).toEqual([200, 404]);
    const me = await ok<{ token: object }>(call(token, "GET", "/me"));
    expect(me.token).toMatchObject({
      excludesPersonal: false,
      scope: {
        workspaces: [],
        personal: [
          { id: area, name: "Persönlicher Bereich", workspaceId: ws.own },
        ],
      },
    });
    expect(
      await status(call(token, "POST", pagesOf(), newPage("Vom Agenten"))),
    ).toBe(201);
  });

  it("reach everything but personal areas when they leave them out", async () => {
    for (const n of ["member", "friend", "admin"] as const) {
      const token = await made(n, { excludesPersonal: true });
      if (typeof token === "string") throw new Error(token);
      expect((await reaches(token))[0], n).toBe(404);
      expect(
        await ok(call(token, "GET", `/workspaces/${ws.own}/personal-areas`)),
        n,
      ).toEqual({ data: [], canOpen: false });
      expect(await status(call(token, "PUT", OPEN)), n).toBe(403);
      expect(
        (await ok<{ token: object }>(call(token, "GET", "/me"))).token,
      ).toMatchObject({ excludesPersonal: true, scope: null });
    }
    // Not even one that did not exist: the admin has none by now.
    expect(await listPersonal(actor("admin"), ws.own)).toMatchObject({
      areas: [],
      canOpen: true,
    });
    const token = await made("member", { excludesPersonal: true });
    if (typeof token === "string") throw new Error(token);
    expect(await reaches(token)).toEqual([404, 200]);
  });

  it("without a restriction reach what the account reaches, and keep it", async () => {
    expect(await reaches(tokens.member)).toEqual([200, 200]);
    expect(
      acting(
        "member",
        `UPDATE app.api_token SET excludes_personal = true WHERE token_hash = '${tokens.member.hash}';`,
      ),
    ).toMatch(/ERROR/);
  });
});

describe("moving a page", () => {
  type Readers = { id: string; name: string; role: string }[];
  const names = (readers: Readers) => readers.map(({ name }) => name);
  const preview = (page: string, target: string) =>
    ok<{ newReaders: Readers; losingReaders: Readers }>(
      call("member", "GET", `/pages/${page}/place/preview?${target}`),
    );
  // The friend sees no team place.
  beforeEach(() => void invited("friend", "project_viewer"));

  it("into the area names who loses it, and tells them nothing afterwards", async () => {
    const moving = randomUUID();
    admin(
      pageRows(ws.own, [
        { id: moving, place: team.teamspace, title: "Wandert" },
      ]),
    );
    await ok(
      call("colleague", "PUT", `/pages/${moving}/watch`, { state: "watching" }),
    );
    setRole("member", "project_manager", team.teamspace);
    const change = await preview(moving, `personalId=${area}`);
    expect(names(change.losingReaders)).toEqual([
      "Konto admin",
      "Konto colleague",
      "Konto owner",
    ]);
    expect(names(change.newReaders)).toEqual(["Konto friend"]);
    const told = () => ok(call("colleague", "GET", "/notifications"));
    const earlier = await told();
    const moved = await ok(
      call("member", "PUT", `/pages/${moving}/place`, {
        version: 1,
        personalId: area,
      }),
    );
    expect(moved).toMatchObject({
      projectId: null,
      teamspaceId: null,
      personalId: area,
    });
    await ok(
      call("member", "PATCH", `/pages/${moving}`, {
        version: moved.version,
        title: "Nur für mich",
      }),
    );
    for (const n of ["colleague", "owner", "admin"] as const) {
      expect(await status(call(n, "GET", `/pages/${moving}`)), n).toBe(404);
    }
    const waiting = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE type = 'notifications.deliver' AND status IN ('queued', 'running') AND payload ->> 'accountId' = '${ids.member}'`,
        ),
      (left) => left === "0",
      60_000,
      100,
    );
    expect(waiting).toBe("0");
    expect(await told()).toEqual(earlier);
    expect(
      sql(
        `SELECT count(*) FROM app.notification WHERE page_id = '${moving}' AND account_id = '${ids.colleague}'`,
      ),
    ).toBe("0");
    expect(await status(call("friend", "GET", `/pages/${moving}`))).toBe(200);
  });

  it("out of it names who gains it, owners of the workspace too", async () => {
    const page = await ok(
      call("member", "POST", pagesOf(), newPage("Kommt heraus")),
      201,
    );
    const change = await preview(page.id, `teamspaceId=${team.teamspace}`);
    expect(names(change.newReaders)).toEqual([
      "Konto admin",
      "Konto colleague",
      "Konto owner",
    ]);
    // By the role in the workspace, there is none in the place.
    expect(change.newReaders.find(({ id }) => id === ids.owner)!.role).toBe(
      sql(`SELECT name FROM app.role WHERE id = ${role("owner")}`),
    );
    expect(names(change.losingReaders)).toEqual(["Konto friend"]);
    await ok(
      call("member", "PUT", `/pages/${page.id}/place`, {
        version: page.version,
        teamspaceId: team.teamspace,
      }),
    );
    expect(await status(call("owner", "GET", `/pages/${page.id}`))).toBe(200);
  });
});

describe("the account of the owner", () => {
  it("can be deleted, and the invited lose the area", async () => {
    const mine = await openPersonal(actor("admin"), ws.own);
    if (mine.status !== "open") throw new Error(mine.status);
    expect(
      await addPersonalMember(actor("admin"), mine.personal.id, {
        userId: ids.colleague,
        roleId: roleId("project_editor"),
      }),
    ).toEqual({ status: "added" });
    // Of no place is it the last manager, and nobody is told that it has one.
    expect(await deleteAccount(as("instance"), ids.admin)).toMatchObject({
      status: "deleted",
    });
    for (const n of ["colleague", "owner"] as const) {
      expect(await getPersonal(actor(n), mine.personal.id), n).toBeNull();
    }
  });
});
