import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountActor } from "@/lib/auth/actor";
import {
  getProject,
  getWorkspaceProjects,
  listProjectMembers,
} from "@/lib/projects";
import {
  changeTeamspace,
  findTeamspaceCandidate,
  getTeamspace,
  getWorkspaceTeamspaces,
  listTeamspaceMembers,
} from "@/lib/teamspaces";
import { listTeamspaceUse } from "@/lib/pages";
import { listScopeOptions } from "@/lib/tokens";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The operations run against the runtime role through psql-db.ts, everything else over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
  }),
}));

// Teamspaces: the second kind of place, over the API, in the operations and in the database.
// Everything belongs to accounts and workspaces of this run and is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // member of the workspace, creates the teamspaces
  "reader", // member, viewer of the main teamspace
  "plain", // member without a role in any teamspace
  "joiner", // member, comes and goes in the tests
  "admin", // admin of the workspace without a role in any teamspace
  "guest", // guest, may not create anything
  "onlyProjects", // own role with projects.create alone
  "onlyTeamspaces", // own role with teamspaces.create alone
  "outsider", // admin of another workspace, manager of a teamspace there
  "instance", // instance admin without any membership
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const main = randomUUID(); // manager and reader
const second = randomUUID(); // manager alone
const abroad = randomUUID(); // in the other workspace
const project = randomUUID(); // manager and reader
const customRoles = { projects: randomUUID(), teamspaces: randomUUID() };
// All of the manager, who reaches everything of the own workspace.
const limited = {
  main: createApiTokenValue(),
  project: createApiTokenValue(),
  workspace: createApiTokenValue(),
  elsewhere: createApiTokenValue(),
  read: createApiTokenValue(),
};

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) => psqlSession("postgres", text);
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const roleId = (key: string) =>
  sql(`SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}'`);
const placeMember = (
  place: string,
  workspace: string,
  kind: string,
  n: Name,
  key: string,
) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(key)});`;
const teamspaceRow = (id: string, workspace: string, name: string) =>
  `INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${id}', '${workspace}', '${name}');`;

/** One transaction of the runtime role for the account, rolled back at the end. */
const acting = (n: Name, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statements}
ROLLBACK;`,
  );

/** The teamspace with its members, to show that a refusal changed nothing. */
const state = (id = main) =>
  sql(
    `SELECT t::text || (SELECT string_agg(m::text, ';' ORDER BY user_id) FROM app.place_member m WHERE place_id = t.id)
       FROM app.teamspace t WHERE id = '${id}'`,
  );

type Row = Record<string, unknown> & { id: string };
type Page = { data: Row[]; nextCursor: string | null };
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Credential = { token: string } | { cookie: string };
const bearer = (n: Name): Credential => ({ token: tokens[n].token });
const session = (n: Name): Credential => ({ cookie: cookies[n] });

function call(
  method: Method,
  path: string,
  as: Credential,
  body?: object,
  key: string = randomUUID(),
  headers: Record<string, string> = {},
) {
  return fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...("token" in as
        ? { Authorization: `Bearer ${as.token}` }
        : { Cookie: as.cookie, Origin: new URL(baseUrl).origin }),
      ...(method === "GET" ? {} : { "Idempotency-Key": key }),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
}
async function ok<T = Row>(response: Response, status = 200): Promise<T> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return (text === "" ? null : JSON.parse(text)) as T;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error as { field?: string; currentVersion?: number };
}

const listPath = (query = "", workspace = ws.own) =>
  `/workspaces/${workspace}/teamspaces${query}`;
const path = (id: string) => `/teamspaces/${id}`;
const membersPath = (id: string, account?: string) =>
  `${path(id)}/members${account ? `/${account}` : ""}`;
const idsOf = (page: Page) => page.data.map(({ id }) => id);
const visible = async (as: Credential, query = "?limit=100") =>
  idsOf(await ok<Page>(await call("GET", listPath(query), as)));
const create = async (name: string, as = bearer("manager")) =>
  ok<Row & { version: number }>(
    await call("POST", listPath(), as, { name }),
    201,
  );
/** Those who are no members of the teamspaces of the workspace. */
const without = ["plain", "admin", "guest", "outsider", "instance"] as const;

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `buketz.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  const member = (workspace: string, n: Name, roleSql: string) =>
    `('${workspace}', '${ids[n]}', ${roleSql})`;
  const scoped = (
    name: keyof typeof limited,
    readOnly: boolean,
    workspaces: string,
    places: string,
  ) =>
    `('${ids.manager}', '${name} ${run}', '${limited[name].hash}', '${limited[name].displayPrefix}', ${readOnly}, ${workspaces}, ${places})`;
  const out = admin(
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n.toLowerCase()}-teamspaces-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Teamspaces 1 ${run}'), ('${ws.other}', 'Teamspaces 2 ${run}');
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES
  ('${customRoles.projects}', '${ws.own}', 'projects_${run}', 'Nur Projekte', 'workspace'),
  ('${customRoles.teamspaces}', '${ws.own}', 'teamspaces_${run}', 'Nur Teamspaces', 'workspace');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${customRoles.projects}', 'projects.create'), ('${customRoles.teamspaces}', 'teamspaces.create');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "reader", "plain", "joiner"] as const).map((n) =>
      member(ws.own, n, role("member")),
    ),
    member(ws.own, "admin", role("admin")),
    member(ws.own, "guest", role("guest")),
    member(ws.own, "onlyProjects", `'${customRoles.projects}'`),
    member(ws.own, "onlyTeamspaces", `'${customRoles.teamspaces}'`),
    member(ws.other, "outsider", role("admin")),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'Projekt ${run}');
${placeMember(project, ws.own, "project", "manager", "project_manager")}
${placeMember(project, ws.own, "project", "reader", "project_viewer")}
${teamspaceRow(main, ws.own, `Handbuch ${run}`)}
${teamspaceRow(second, ws.own, `Server ${run}`)}
${teamspaceRow(abroad, ws.other, `Fremd ${run}`)}
${placeMember(main, ws.own, "teamspace", "manager", "project_manager")}
${placeMember(main, ws.own, "teamspace", "reader", "project_viewer")}
${placeMember(second, ws.own, "teamspace", "manager", "project_manager")}
${placeMember(abroad, ws.other, "teamspace", "outsider", "project_manager")}
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'teamspaces ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${[
    scoped("main", false, "'{}'", `'{${main}}'`),
    scoped("project", false, "'{}'", `'{${project}}'`),
    scoped("workspace", false, `'{${ws.own}}'`, "'{}'"),
    scoped("elsewhere", false, `'{${ws.other}}'`, "'{}'"),
    scoped("read", true, "NULL", "NULL"),
  ].join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const accounts = list(Object.values(ids));
  const out = admin(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace_member WHERE user_id IN ('${ids.onlyProjects}', '${ids.onlyTeamspaces}');
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${accounts});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("a teamspace is a place", () => {
  it("has a place with its id, and neither exists without the other", () => {
    expect(
      sql(
        `SELECT workspace_id || ' ' || kind || ' ' || (project_id IS NULL) FROM app.place WHERE id = '${main}'`,
      ),
    ).toBe(`${ws.own} teamspace true`);
    const before = state();
    for (const [statement, constraint] of [
      [
        `INSERT INTO app.place (id, workspace_id, kind) VALUES ('${randomUUID()}', '${ws.own}', 'teamspace');`,
        "place_teamspace_fkey",
      ],
      [`DELETE FROM app.place WHERE id = '${main}';`, "teamspace_place_fkey"],
      [
        `UPDATE app.teamspace SET workspace_id = '${ws.other}' WHERE id = '${main}';`,
        "place_teamspace_fkey",
      ],
      // A membership of a project cannot name it.
      [
        placeMember(main, ws.own, "project", "plain", "project_viewer"),
        "place_member_place_fkey",
      ],
      // Nor one of another workspace.
      [
        placeMember(main, ws.other, "teamspace", "outsider", "project_viewer"),
        "place_member_place_fkey",
      ],
    ] as const) {
      expect(admin(statement), statement).toContain(constraint);
    }
    expect(state()).toBe(before);
  });

  it("keeps its last manager on every way, but goes with its memberships", () => {
    const [id, solo] = [randomUUID(), randomUUID()];
    const left = () =>
      sql(
        `SELECT (SELECT count(*) FROM app.place WHERE id = '${id}') || ' ' || (SELECT count(*) FROM app.place_member WHERE place_id = '${id}')`,
      );
    const out = admin(
      `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${solo}', 'solo', 'solo-teamspaces-${run}@buketz.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${solo}', ${role("member")});
${teamspaceRow(id, ws.own, `Allein ${run}`)}
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${id}', '${ws.own}', 'teamspace', '${solo}', ${role("project_manager")});`,
    );
    expect(out).not.toContain("ERROR");
    for (const statement of [
      `DELETE FROM app.place_member WHERE place_id = '${id}';`,
      `UPDATE app.place_member SET role_id = ${role("project_editor")} WHERE place_id = '${id}';`,
      `DELETE FROM app.workspace_member WHERE user_id = '${solo}';`,
      `DELETE FROM app.auth_user WHERE id = '${solo}';`,
    ]) {
      expect(admin(statement), statement).toContain(
        "the last manager of a place stays",
      );
    }
    expect(left()).toBe("1 1");
    expect(
      admin(
        `DELETE FROM app.teamspace WHERE id = '${id}'; DELETE FROM app.auth_user WHERE id = '${solo}';`,
      ),
    ).not.toContain("ERROR");
    expect(left()).toBe("0 0");
  });

  it("shows the runtime role nothing without a role in it", () => {
    const counts = `SELECT (SELECT count(*) FROM app.teamspace WHERE id = '${main}') || ' ' ||
  (SELECT count(*) FROM app.place WHERE id = '${main}') || ' ' ||
  (SELECT count(*) FROM app.place_member WHERE place_id = '${main}');`;
    for (const n of ["manager", "reader"] as const) {
      expect(acting(n, counts), n).toBe("1 1 2");
    }
    for (const n of without) expect(acting(n, counts), n).toBe("0 0 0");
    expect(psql("buketz_app", "SELECT count(*) FROM app.teamspace")).toBe("0");
  });

  it("lets the runtime role change it only with the right to manage it", () => {
    const before = state();
    for (const n of ["reader", ...without] as const) {
      const changed = acting(
        n,
        `UPDATE app.teamspace SET name = 'x' WHERE id = '${main}'; \\echo :ROW_COUNT
UPDATE app.place_member SET role_id = ${role("project_manager")} WHERE place_id = '${main}'; \\echo :ROW_COUNT
DELETE FROM app.place_member WHERE place_id = '${main}'; \\echo :ROW_COUNT
DELETE FROM app.teamspace WHERE id = '${main}'; \\echo :ROW_COUNT`,
      );
      expect(changed.split("\n"), n).toEqual(["0", "0", "0", "0"]);
      expect(
        acting(
          n,
          placeMember(main, ws.own, "teamspace", "plain", "project_manager"),
        ),
        n,
      ).toContain("row-level security");
    }
    expect(state()).toBe(before);
  });

  it("is created with teamspaces.create, a project with projects.create", () => {
    const id = randomUUID();
    const teamspace = teamspaceRow(id, ws.own, "Neu");
    const row = `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Neu');`;
    const manages = (n: Name, kind: string) =>
      `${placeMember(id, ws.own, kind, n, "project_manager")}
SELECT count(*) FROM app.place WHERE id = '${id}';`;
    expect(
      acting(
        "onlyTeamspaces",
        teamspace + manages("onlyTeamspaces", "teamspace"),
      ),
    ).toBe("1");
    expect(
      acting("onlyProjects", row + manages("onlyProjects", "project")),
    ).toBe("1");
    expect(acting("onlyTeamspaces", row)).toContain("row-level security");
    for (const n of [
      "onlyProjects",
      "guest",
      "outsider",
      "instance",
    ] as const) {
      expect(acting(n, teamspace), n).toContain("row-level security");
    }
    // Not as a viewer, and not for somebody else.
    for (const first of [
      placeMember(id, ws.own, "teamspace", "manager", "project_viewer"),
      placeMember(id, ws.own, "teamspace", "plain", "project_manager"),
    ]) {
      expect(acting("manager", teamspace + first)).toContain(
        "row-level security",
      );
    }
  });
});

describe("creating", () => {
  it("makes the account its manager, once per key", async () => {
    const key = randomUUID();
    const body = { name: `  Neu   ${run} `, description: " Zeile 1\nZeile 2 " };
    const send = () =>
      call("POST", listPath(), bearer("plain"), body, key).then((response) =>
        ok(response, 201),
      );
    const created = await send();
    expect(created).toEqual({
      id: created.id,
      name: `Neu ${run}`,
      description: "Zeile 1\nZeile 2",
      archived: false,
      responsibleGroup: null,
      version: 1,
      role: "Verwalter",
    });
    expect(await send()).toEqual(created);
    expect(
      sql(
        `SELECT count(*) FROM app.teamspace WHERE workspace_id = '${ws.own}' AND name = 'Neu ${run}'`,
      ),
    ).toBe("1");
    expect(await visible(bearer("manager"))).not.toContain(created.id);
  });

  it("is refused without the right and with a wrong name or description", async () => {
    const count = () =>
      sql(
        `SELECT count(*) FROM app.teamspace WHERE workspace_id IN (${list(Object.values(ws))})`,
      );
    const before = count();
    const send = (as: Credential, body: object = { name: "Nein" }) =>
      call("POST", listPath(), as, body);
    await refusal(await send(bearer("guest")), 403, "forbidden");
    for (const n of ["outsider", "instance"] as const) {
      await refusal(await send(bearer(n)), 404, "not_found");
    }
    for (const name of ["main", "project"] as const) {
      await refusal(await send(limited[name]), 403, "forbidden");
    }
    await refusal(await send(limited.elsewhere), 404, "not_found");
    await refusal(await send(limited.read), 403, "token_read_only");
    for (const [body, field] of [
      [{ name: " " }, "name"],
      [{ name: "x".repeat(101) }, "name"],
      [{ name: "a\0" }, "name"],
      [{ name: "a", description: "x".repeat(2001) }, "description"],
      [{ name: "a", description: "a\0" }, "description"],
      [{ description: "a" }, "name"],
      [{ name: "a", owner: "b" }, "owner"],
    ] as const) {
      const error = await refusal(
        await send(bearer("manager"), body),
        400,
        "invalid_request",
      );
      expect(error.field, JSON.stringify(body).slice(0, 80)).toBe(field);
    }
    expect(count()).toBe(before);
  });
});

describe("reading", () => {
  it("lists only what the account may see, without a hint at the rest", async () => {
    expect(await visible(bearer("reader"))).toEqual([main]);
    for (const n of ["joiner", "admin", "guest"] as const) {
      expect(
        await ok(await call("GET", listPath("?limit=1"), bearer(n))),
        n,
      ).toEqual({ data: [], nextCursor: null });
    }
    for (const n of ["outsider", "instance"] as const) {
      await refusal(await call("GET", listPath(), bearer(n)), 404, "not_found");
    }
    const page = await ok<Page>(
      await call(
        "GET",
        listPath("?fields=id,description,archived,version,role"),
        bearer("reader"),
      ),
    );
    expect(page.data).toEqual([
      { id: main, description: "", archived: false, version: 1, role: "Leser" },
    ]);
  });

  it("pages by name", async () => {
    const all = await visible(bearer("manager"));
    expect(all).toEqual(expect.arrayContaining([main, second]));
    expect(all.indexOf(main)).toBeLessThan(all.indexOf(second));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?limit=1${cursor ? `&cursor=${cursor}` : ""}`;
      const page: Page = await ok<Page>(
        await call("GET", listPath(query), bearer("manager")),
      );
      seen.push(...idsOf(page));
      cursor = page.nextCursor;
    } while (cursor && seen.length < 20);
    expect(seen).toEqual(all);
  });

  it("answers 404 for a teamspace that is hidden, foreign or none", async () => {
    expect(await ok(await call("GET", path(main), bearer("reader")))).toEqual({
      id: main,
      name: `Handbuch ${run}`,
      description: "",
      archived: false,
      responsibleGroup: null,
      version: 1,
      role: "Leser",
    });
    for (const n of without) {
      for (const url of [path(main), membersPath(main)]) {
        await refusal(await call("GET", url, bearer(n)), 404, "not_found");
      }
    }
    for (const id of [second, abroad, project, randomUUID()]) {
      for (const url of [path(id), membersPath(id)]) {
        await refusal(
          await call("GET", url, bearer("reader")),
          404,
          "not_found",
        );
      }
    }
    await refusal(
      await call("GET", path("x"), bearer("reader")),
      400,
      "invalid_request",
    );
  });

  it("is no project for anything that asks for one", async () => {
    const as = bearer("manager");
    const of = (rest: string) => `/projects/${main}${rest}`;
    for (const rest of [
      "/tasks",
      "/task-counts?groupBy=status",
      "/sections",
      "/fields",
      "/files",
      "/pages",
      "/trash/tasks",
    ]) {
      await refusal(await call("GET", of(rest), as), 404, "not_found");
    }
    const type = sql(
      `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1`,
    );
    for (const [method, rest, body] of [
      ["PATCH", "", { version: 1, name: "x" }],
      ["POST", "/tasks", { title: "x" }],
      ["POST", "/sections", { name: "x" }],
      ["POST", "/pages", { title: "x", type }],
    ] as const) {
      await refusal(await call(method, of(rest), as, body), 404, "not_found");
    }
    const upload = await fetch(
      new URL(`/api/v1${of("/files")}?name=a.txt`, baseUrl),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokens.manager.token}`,
          "Idempotency-Key": randomUUID(),
        },
        body: "a",
      },
    );
    expect(upload.status).toBe(404);
    const projects = await ok<Page>(
      await call("GET", `/workspaces/${ws.own}/projects?limit=100`, as),
    );
    expect(idsOf(projects)).toEqual([project]);
    expect(await getProject(accountActor(ids.manager), main)).toBeNull();
    expect(await listProjectMembers(accountActor(ids.manager), main)).toEqual({
      status: "forbidden",
    });
  });
});

describe("changing", () => {
  it("renames and describes against the version", async () => {
    const { id } = await create(`Alt ${run}`);
    const patch = (body: object, headers = {}) =>
      call("PATCH", path(id), bearer("manager"), body, randomUUID(), headers);
    expect(
      await ok(await patch({ version: 1, name: " Neu ", description: "Text" })),
    ).toEqual({
      id,
      name: "Neu",
      description: "Text",
      archived: false,
      responsibleGroup: null,
      version: 2,
      role: "Verwalter",
    });
    expect(
      await ok(await patch({ description: "" }, { "If-Match": '"2"' })),
    ).toMatchObject({ name: "Neu", description: "", version: 3 });
    const error = await refusal(
      await patch({ version: 1, name: "Veraltet" }),
      409,
      "version_conflict",
    );
    expect(error.currentVersion).toBe(3);
    for (const [body, field] of [
      [{ name: "x" }, "version"],
      [{ version: 3 }, undefined],
      [{ version: 3, name: "" }, "name"],
    ] as const) {
      const bad = await refusal(await patch(body), 400, "invalid_request");
      expect(bad.field).toBe(field);
    }
    expect(
      await ok(await call("GET", path(id), bearer("manager"))),
    ).toMatchObject({ name: "Neu", version: 3 });
  });

  it("moves an archived one to the list of the archived, and back", async () => {
    const { id } = await create(`Archiv ${run}`);
    const lists = async () => [
      (await visible(bearer("manager"))).includes(id),
      (await visible(bearer("manager"), "?limit=100&archived=false")).includes(
        id,
      ),
      (await visible(bearer("manager"), "?limit=100&archived=true")).includes(
        id,
      ),
    ];
    const archive = async (version: number, archived: boolean) =>
      ok(
        await call("PATCH", path(id), bearer("manager"), { version, archived }),
      );
    expect(await lists()).toEqual([true, true, false]);
    expect(await archive(1, true)).toMatchObject({
      archived: true,
      version: 2,
    });
    expect(await lists()).toEqual([false, false, true]);
    // Nothing changes, so neither the time nor the version does.
    expect(await archive(2, true)).toMatchObject({ version: 2 });
    expect(
      await ok(await call("GET", path(id), bearer("manager"))),
    ).toMatchObject({ archived: true });
    expect(await visible(bearer("plain"), "?archived=true")).toEqual([]);
    expect(await archive(2, false)).toMatchObject({
      archived: false,
      version: 3,
    });
    expect(await lists()).toEqual([true, true, false]);
  });

  it("is refused to a reader and hidden from everybody else", async () => {
    const before = state();
    const patch = (as: Credential) =>
      call("PATCH", path(main), as, { version: 1, name: "Nein" });
    await refusal(await patch(bearer("reader")), 403, "forbidden");
    for (const n of without) {
      await refusal(await patch(bearer(n)), 404, "not_found");
      expect(
        await changeTeamspace(accountActor(ids[n]), main, {
          version: 1,
          name: "Nein",
        }),
        n,
      ).toEqual({ status: "not_found" });
    }
    await refusal(await patch(limited.read), 403, "token_read_only");
    expect(state()).toBe(before);
  });
});

describe("members", () => {
  it("are listed with the roles, page by page, addresses for a signed-in manager only", async () => {
    const get = (query: string, as: Credential) =>
      call("GET", membersPath(main) + query, as);
    const page = await ok<Page & { roles: { name: string }[] }>(
      await get("?fields=id,name,email,role,external", session("manager")),
    );
    expect(page).toMatchObject({
      data: [
        {
          id: ids.manager,
          name: "manager",
          email: `manager-teamspaces-${run}@buketz.test`,
          role: "Verwalter",
          external: false,
        },
        { id: ids.reader, role: "Leser" },
      ],
      nextCursor: null,
    });
    expect(page.roles.map(({ name }) => name)).toEqual([
      "Leser",
      "Kommentator",
      "Bearbeiter",
      "Verwalter",
    ]);
    for (const as of [session("reader"), bearer("reader"), bearer("manager")]) {
      const { data } = await ok<Page>(await get("?fields=email", as));
      expect(data).toEqual([{ email: null }, { email: null }]);
    }
    const first = await ok<Page>(await get("?limit=1", bearer("reader")));
    const next = await ok<Page>(
      await get(`?limit=1&cursor=${first.nextCursor}`, bearer("reader")),
    );
    expect([...idsOf(first), ...idsOf(next)]).toEqual([
      ids.manager,
      ids.reader,
    ]);
    expect(next.nextCursor).toBeNull();
  });

  it("are added, changed and removed by a signed-in manager", async () => {
    const { id } = await create(`Mitglieder ${run}`);
    const as = session("manager");
    const [viewer, editor] = [
      roleId("project_viewer"),
      roleId("project_editor"),
    ];
    const roleOf = async () =>
      (
        await ok<Page>(await call("GET", membersPath(id), bearer("manager")))
      ).data.find((entry) => entry.id === ids.joiner)?.role;
    const add = (accountId: string, chosen: string) =>
      call("POST", membersPath(id), as, { accountId, roleId: chosen });

    await refusal(
      await call("GET", path(id), bearer("joiner")),
      404,
      "not_found",
    );
    await ok(await add(ids.joiner, viewer), 204);
    expect(await roleOf()).toBe("Leser");
    await ok(await call("GET", path(id), bearer("joiner")));
    await refusal(await add(ids.joiner, viewer), 409, "conflict");
    for (const [account, chosen, field] of [
      [ids.outsider, viewer, "accountId"],
      [ids.plain, roleId("admin"), "roleId"],
      [ids.plain, randomUUID(), "roleId"],
    ] as const) {
      const error = await refusal(
        await add(account, chosen),
        400,
        "invalid_request",
      );
      expect(error.field).toBe(field);
    }
    await ok(
      await call("PATCH", membersPath(id, ids.joiner), as, { roleId: editor }),
      204,
    );
    expect(await roleOf()).toBe("Bearbeiter");
    // An editor still changes neither the teamspace nor its members.
    await refusal(
      await call("PATCH", path(id), bearer("joiner"), {
        version: 1,
        name: "x",
      }),
      403,
      "forbidden",
    );
    await ok(await call("DELETE", membersPath(id, ids.joiner), as), 204);
    expect(await roleOf()).toBeUndefined();
    await refusal(
      await call("DELETE", membersPath(id, ids.joiner), as),
      404,
      "not_found",
    );
    await refusal(
      await call("GET", path(id), bearer("joiner")),
      404,
      "not_found",
    );
    // The last manager stays with the role.
    for (const response of [
      await call("DELETE", membersPath(id, ids.manager), as),
      await call("PATCH", membersPath(id, ids.manager), as, { roleId: viewer }),
    ]) {
      await refusal(response, 409, "conflict");
    }
    expect(await visible(bearer("manager"))).toContain(id);
  });

  it("are not changed by a token, a reader or anybody else", async () => {
    const before = state();
    const viewer = roleId("project_viewer");
    const attempts = (as: Credential) => [
      call("POST", membersPath(main), as, {
        accountId: ids.plain,
        roleId: viewer,
      }),
      call("PATCH", membersPath(main, ids.reader), as, {
        roleId: roleId("project_manager"),
      }),
      call("DELETE", membersPath(main, ids.reader), as),
    ];
    const refused = async (as: Credential, status: number, code: string) => {
      for (const response of await Promise.all(attempts(as))) {
        await refusal(response, status, code);
      }
    };
    await refused(bearer("manager"), 403, "token_not_allowed");
    await refused(limited.main, 403, "token_not_allowed");
    await refused(session("reader"), 403, "forbidden");
    for (const n of without) await refused(session(n), 404, "not_found");
    expect(state()).toBe(before);
    // A project is managed as a project, not under this address.
    await refusal(
      await call(
        "DELETE",
        membersPath(project, ids.reader),
        session("manager"),
      ),
      404,
      "not_found",
    );
  });
});

describe("the changes of the workspace", () => {
  type Entry = {
    type: string;
    id: string;
    kind: string;
    projectId: string | null;
    teamspaceId?: string;
  };
  const changes = `/workspaces/${ws.own}/changes`;
  const position = async (as: Credential) =>
    (await ok<Page>(await call("GET", changes, as))).nextCursor!;
  const since = async (cursor: string, as: Credential) =>
    (
      await ok<{ data: Entry[] }>(
        await call("GET", `${changes}?limit=100&after=${cursor}`, as),
      )
    ).data;

  it("name the teamspace, for its members alone, and the loss of access", async () => {
    const watchers = {
      manager: bearer("manager"),
      joiner: bearer("joiner"),
      admin: bearer("admin"),
      plain: bearer("plain"),
      otherPlace: { token: limited.main.token },
    };
    const start = Object.fromEntries(
      await Promise.all(
        Object.entries(watchers).map(async ([name, as]) => [
          name,
          await position(as),
        ]),
      ),
    ) as Record<keyof typeof watchers, string>;
    const { id } = await create(`Folge ${run}`);
    const as = session("manager");
    await ok(
      await call("POST", membersPath(id), as, {
        accountId: ids.joiner,
        roleId: roleId("project_viewer"),
      }),
      204,
    );
    await ok(
      await call("PATCH", path(id), as, { version: 1, name: `Folgt ${run}` }),
    );
    const own = { projectId: null, teamspaceId: id };
    const renamed = {
      type: "teamspace",
      id,
      ...own,
      kind: "upsert",
      version: 2,
    };
    const joined = {
      type: "teamspace_member",
      id: ids.joiner,
      ...own,
      kind: "upsert",
      version: null,
    };
    expect(await since(start.manager, watchers.manager)).toEqual([
      { ...joined, id: ids.manager },
      { ...renamed, kind: "access_gained", version: null },
      { ...renamed, version: 1 },
      joined,
      renamed,
    ]);
    const joinerSees = await since(start.joiner, watchers.joiner);
    expect(joinerSees).toContainEqual({
      ...renamed,
      kind: "access_gained",
      version: null,
    });
    expect(joinerSees).toContainEqual(renamed);

    await ok(await call("DELETE", membersPath(id, ids.joiner), as), 204);
    // Everything of it is gone but the loss itself.
    expect(await since(start.joiner, watchers.joiner)).toEqual([
      { ...renamed, kind: "access_lost", version: null },
    ]);
    for (const name of ["admin", "plain", "otherPlace"] as const) {
      expect(await since(start[name], watchers[name]), name).toEqual([]);
    }
  });

  it("take no entry for a teamspace of another workspace", () => {
    const record = (n: Name, workspace: string, place: string) =>
      acting(
        n,
        `SELECT app.record_change('${workspace}', '${place}', 'teamspace', '${place}', 'upsert', 1);`,
      );
    expect(record("manager", ws.own, abroad)).toContain(
      "the place belongs to another workspace",
    );
    expect(record("outsider", ws.own, main)).toContain(
      "no member of the workspace",
    );
  });
});

describe("tokens", () => {
  const reads = async (as: Credential, url: string) =>
    (await call("GET", url, as)).status;

  it("for one teamspace reach neither another one nor a project", async () => {
    const as = limited.main;
    expect(await visible(as)).toEqual([main]);
    expect(await reads(as, path(main))).toBe(200);
    expect(await reads(as, membersPath(main))).toBe(200);
    expect(await reads(as, path(second))).toBe(404);
    expect(await reads(as, membersPath(second))).toBe(404);
    expect(await reads(as, `/projects/${project}/pages`)).toBe(404);
    expect(await reads(as, `/projects/${project}/tasks`)).toBe(404);
    expect(
      await ok(await call("GET", `/workspaces/${ws.own}/projects`, as)),
    ).toEqual({ data: [], nextCursor: null });
    await refusal(
      await call("PATCH", `/projects/${project}`, as, {
        version: 1,
        name: "Nein",
      }),
      404,
      "not_found",
    );
    await refusal(
      await call("PATCH", path(second), as, { version: 1, name: "Nein" }),
      404,
      "not_found",
    );
    // In its own it may do what the account may.
    const { version } = await ok<{ version: number }>(
      await call("GET", path(main), as),
    );
    expect(
      await ok(
        await call("PATCH", path(main), as, { version, description: "" }),
      ),
    ).toMatchObject({ id: main, version });
  });

  it("for a project or another workspace reach no teamspace", async () => {
    expect(await visible(limited.project)).toEqual([]);
    expect(await reads(limited.project, path(main))).toBe(404);
    expect(await reads(limited.elsewhere, listPath())).toBe(404);
    expect(await reads(limited.elsewhere, path(main))).toBe(404);
    // Selected as a whole, the workspace comes with all of them.
    expect(await visible(limited.workspace)).toEqual(
      await visible(bearer("manager")),
    );
    expect(await visible(limited.read)).toEqual(
      await visible(bearer("manager")),
    );
  });

  it("name what they are restricted to", async () => {
    const scope = async (as: Credential) =>
      (await ok<{ token: { scope: unknown } }>(await call("GET", "/me", as)))
        .token.scope;
    const workspace = {
      workspaceId: ws.own,
      workspaceName: `Teamspaces 1 ${run}`,
    };
    expect(await scope(limited.main)).toEqual({
      workspaces: [],
      projects: [],
      teamspaces: [{ id: main, name: `Handbuch ${run}`, ...workspace }],
      bases: [],
      personal: [],
    });
    expect(await scope(limited.project)).toEqual({
      workspaces: [],
      projects: [{ id: project, name: `Projekt ${run}`, ...workspace }],
      teamspaces: [],
      bases: [],
      personal: [],
    });
  });

  it("are offered only the teamspaces the account sees", async () => {
    const offered = async (n: Name) => {
      const options = await listScopeOptions(
        new Headers({ "x-account": ids[n] }),
      );
      if (options.status !== "ok") throw new Error(options.status);
      return options.workspaces.map(({ id, projects, teamspaces }) => [
        id,
        projects.map((place) => place.id),
        teamspaces.map((place) => place.id),
      ]);
    };
    expect(await offered("reader")).toEqual([[ws.own, [project], [main]]]);
    expect(await offered("admin")).toEqual([[ws.own, [], []]]);
    expect(await offered("outsider")).toEqual([[ws.other, [], [abroad]]]);
    expect(await offered("instance")).toEqual([]);
  });
});

describe("what the pages read", () => {
  it("is the same selection as in the API", async () => {
    const read = (n: Name, archived = false) =>
      getWorkspaceTeamspaces(accountActor(ids[n]), ws.own, { archived });
    const manager = await read("manager");
    expect(manager).toMatchObject({
      workspaceName: `Teamspaces 1 ${run}`,
      canCreate: true,
    });
    expect(manager!.teamspaces.map(({ id }) => id)).toEqual(
      await visible(bearer("manager")),
    );
    expect(await read("reader")).toMatchObject({
      teamspaces: [{ id: main, workspaceId: ws.own, roleName: "Leser" }],
    });
    expect(await read("reader", true)).toMatchObject({ teamspaces: [] });
    expect(await read("admin")).toMatchObject({
      teamspaces: [],
      canCreate: true,
    });
    expect(await read("guest")).toMatchObject({
      teamspaces: [],
      canCreate: false,
    });
    for (const n of ["outsider", "instance"] as const) {
      expect(await read(n), n).toBeNull();
    }
  });

  it("tells for a project whether it takes content from the account", async () => {
    const read = async (n: Name) =>
      (await getWorkspaceProjects(accountActor(ids[n]), ws.own))?.projects.map(
        ({ id, canEdit }) => [id, canEdit],
      );
    expect(await read("manager")).toContainEqual([project, true]);
    expect(await read("reader")).toContainEqual([project, false]);
    expect(await read("plain")).toEqual([]);
    for (const n of ["outsider", "instance"] as const) {
      expect(await read(n), n).toBeUndefined();
    }
    admin(
      `UPDATE app.project SET archived_at = now() WHERE id = '${project}';`,
    );
    try {
      expect(await read("manager")).toContainEqual([project, false]);
    } finally {
      admin(
        `UPDATE app.project SET archived_at = NULL WHERE id = '${project}';`,
      );
    }
  });

  it("counts the pages and names the last change as far as each may see it", async () => {
    const pages = [randomUUID(), randomUUID()];
    const elsewhere = randomUUID();
    const add = (id: string, space: string, workspace: string, day: number) =>
      `WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
    SELECT '${id}', '${workspace}', '${space}', ${day}, 'x', t.id
      FROM app.page_type t WHERE t.workspace_id = '${workspace}' LIMIT 1
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by, created_at)
  SELECT id, workspace_id, 1, title, type_id, '', '${ids.manager}', '2026-03-0${day} 12:30Z' FROM added;`;
    expect(
      admin(
        `${add(pages[0]!, main, ws.own, 6)}
${add(pages[1]!, main, ws.own, 5)}
${add(elsewhere, abroad, ws.other, 7)}`,
      ),
    ).not.toContain("ERROR");
    const read = (n: Name, workspace: string = ws.own) =>
      listTeamspaceUse(accountActor(ids[n]), workspace);
    try {
      expect(await read("manager")).toEqual([
        {
          teamspaceId: main,
          pages: 2,
          lastChange: {
            on: "2026-03-06",
            at: "2026-03-06T12:30:00.000Z",
            by: {
              type: "account",
              tokenName: null,
              account: { id: ids.manager, name: "manager" },
            },
          },
        },
      ]);
      expect(await read("reader")).toEqual([
        {
          teamspaceId: main,
          pages: 2,
          lastChange: { on: "2026-03-06", at: null, by: null },
        },
      ]);
      for (const n of without) expect(await read(n), n).toEqual([]);
      expect(await read("manager", ws.other)).toEqual([]);
      expect(await read("outsider", ws.other)).toMatchObject([
        { teamspaceId: abroad, pages: 1 },
      ]);
      expect(await read("manager", "keine-id")).toEqual([]);
    } finally {
      admin(
        `DELETE FROM app.page WHERE id IN (${list([...pages, elsewhere])});`,
      );
    }
  });

  it("shows the members, and who can be added to the managers alone", async () => {
    const as = (n: Name) => accountActor(ids[n]);
    expect(await getTeamspace(as("reader"), main)).toMatchObject({ id: main });
    expect(await listTeamspaceMembers(as("manager"), main)).toMatchObject({
      status: "ok",
      canManage: true,
      members: [
        { userId: ids.manager },
        { userId: ids.reader, external: false },
      ],
    });
    expect(await listTeamspaceMembers(as("reader"), main)).toMatchObject({
      status: "ok",
      canManage: false,
    });
    const find = (n: Name, wanted: Name) =>
      findTeamspaceCandidate(
        as(n),
        main,
        `${wanted.toLowerCase()}-teamspaces-${run}@buketz.test`,
      );
    expect(await find("manager", "guest")).toMatchObject({
      status: "ok",
      candidate: {
        userId: ids.guest,
        external: true,
        defaultRoleId: roleId("project_commenter"),
      },
    });
    expect(await find("manager", "reader")).toEqual({
      status: "already_member",
    });
    expect(await find("manager", "outsider")).toEqual({
      status: "not_workspace_member",
    });
    for (const n of ["reader", ...without] as const) {
      expect(await find(n, "guest"), n).toEqual({ status: "forbidden" });
      if (n !== "reader") {
        expect(await getTeamspace(as(n), main), n).toBeNull();
        expect(await listTeamspaceMembers(as(n), main), n).toEqual({
          status: "forbidden",
        });
      }
    }
  });
});
