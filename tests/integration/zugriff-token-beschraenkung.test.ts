import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { hasWorkspacePermission } from "@/lib/permissions";
import {
  changeProject,
  createProject,
  getProject,
  getWorkspaceProjects,
  listProjects,
} from "@/lib/projects";
import { createApiTokenValue } from "@/lib/tokens/token";
import { listWorkspacesPage } from "@/lib/workspaces";
import { callByName, LEVEL_FIELDS, type Fields } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The operations run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({}));

// Tokens restricted to workspaces, projects and reading: in the database, in the operations, over
// the API and on the token page. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "a", // admin of w1, member of w2; manager of p1, p2 (w1) and p3 (w2)
  "b", // member of w1; manager of p1
  "o", // member of w3 only
  "ia", // instance admin and member of w1
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { w1: randomUUID(), w2: randomUUID(), w3: randomUUID() };
const pr = { p1: randomUUID(), p2: randomUUID(), p3: randomUUID() };

type Scope = { ws?: string[]; pr?: string[]; ro?: boolean };
const specs = {
  free: ["a", {}],
  w1: ["a", { ws: [ws.w1] }],
  p1: ["a", { pr: [pr.p1] }],
  mixed: ["a", { ws: [ws.w2], pr: [pr.p2] }],
  ro: ["a", { ro: true }],
  roP1: ["a", { pr: [pr.p1], ro: true }],
  // Names what the account has no access to: must give nothing.
  foreign: ["b", { ws: [ws.w3], pr: [pr.p2] }],
  bFree: ["b", {}],
  bP1: ["b", { pr: [pr.p1] }],
  iaW1: ["ia", { ws: [ws.w1] }],
} satisfies Record<string, [Name, Scope]>;
type TokenName = keyof typeof specs;
const tokenNames = Object.keys(specs) as TokenName[];
const tokens = Object.fromEntries(
  tokenNames.map((n) => [n, { id: randomUUID(), ...createApiTokenValue() }]),
) as Record<TokenName, { id: string } & ReturnType<typeof createApiTokenValue>>;
const as = (n: TokenName): Actor => ({
  accountId: ids[specs[n][0]],
  tokenId: tokens[n].id,
});

const SESSION_COOKIE = "qatlas-one.session_token";
let cookie = ""; // session of a

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const uuids = (values: string[]) => `ARRAY[${list(values)}]::uuid[]`;
const role = (level: string, key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;

function api(path: string, token: TokenName, method = "GET") {
  return fetch(new URL(path, baseUrl), {
    method,
    headers: { Authorization: `Bearer ${tokens[token].token}` },
    redirect: "manual",
  });
}

/** One transaction of the runtime role for the token, without the code of src/lib/db. */
function rawAs(token: TokenName, sql: string): string {
  const actor = as(token);
  return psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${actor.accountId}', true) IS NULL;
SELECT set_config('buketz.acting_token', '${actor.tokenId}', true) IS NULL;
${sql}
ROLLBACK;`,
  );
}
const lastLine = (output: string) => output.split("\n").pop();

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  cookie = `${SESSION_COOKIE}=${encodeURIComponent(`${session}.${signature}`)}`;

  const member = (w: string, n: Name, key: string) =>
    `('${w}', '${ids[n]}', ${role("workspace", key)})`;
  const manager = (p: string, w: string, n: Name) =>
    `('${p}', '${w}', '${ids[n]}', ${role("project", "project_manager")})`;
  const tokenRows = tokenNames.map((n) => {
    const [owner, scope] = specs[n] as [Name, Scope];
    const scoped = scope.ws !== undefined || scope.pr !== undefined;
    return `('${tokens[n].id}', '${ids[owner]}', '${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}',
      ${scope.ro === true}, ${scoped ? uuids(scope.ws ?? []) : "NULL"}, ${scoped ? uuids(scope.pr ?? []) : "NULL"})`;
  });
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-scope-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.a}');
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.ia}');
INSERT INTO app.workspace (id, name) VALUES
  ('${ws.w1}', 'S1 ${run}'), ('${ws.w2}', 'S2 ${run}'), ('${ws.w3}', 'S3 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${member(ws.w1, "a", "admin")}, ${member(ws.w2, "a", "member")}, ${member(ws.w1, "b", "member")},
  ${member(ws.w3, "o", "admin")}, ${member(ws.w1, "ia", "member")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${pr.p1}', '${ws.w1}', 'P1 ${run}'), ('${pr.p2}', '${ws.w1}', 'P2 ${run}'), ('${pr.p3}', '${ws.w2}', 'P3 ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${manager(pr.p1, ws.w1, "a")}, ${manager(pr.p2, ws.w1, "a")}, ${manager(pr.p3, ws.w2, "a")},
  ${manager(pr.p1, ws.w1, "b")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids)
  VALUES ${tokenRows.join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const accounts = list(names.map((n) => ids[n]));
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}));
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.instance_admin WHERE user_id = '${ids.ia}';
DELETE FROM app.auth_user WHERE id IN (${accounts});`,
  );
});

const workspaceIds = async (actor: Actor) =>
  (await listWorkspacesPage(actor, { limit: 100, after: null })).items
    .map((w) => w.id)
    .sort();
const projectIds = async (actor: Actor) =>
  (await Promise.all(Object.values(ws).map((w) => listProjects(actor, w))))
    .flat()
    .map((p) => p.id)
    .sort();

describe("reach of a restricted token", () => {
  it("covers exactly the selected workspaces and projects", async () => {
    const expected: Record<string, [string[], string[]]> = {
      free: [
        [ws.w1, ws.w2],
        [pr.p1, pr.p2, pr.p3],
      ],
      ro: [
        [ws.w1, ws.w2],
        [pr.p1, pr.p2, pr.p3],
      ],
      w1: [[ws.w1], [pr.p1, pr.p2]],
      p1: [[ws.w1], [pr.p1]],
      roP1: [[ws.w1], [pr.p1]],
      mixed: [
        [ws.w1, ws.w2],
        [pr.p2, pr.p3],
      ],
      bFree: [[ws.w1], [pr.p1]],
      bP1: [[ws.w1], [pr.p1]],
    };
    for (const [name, [workspaces, projects]] of Object.entries(expected)) {
      const actor = as(name as TokenName);
      expect(await workspaceIds(actor), name).toEqual([...workspaces].sort());
      expect(await projectIds(actor), name).toEqual([...projects].sort());
    }
    // The person behind the restricted tokens is not affected.
    expect(await projectIds(accountActor(ids.a))).toHaveLength(3);
  });

  it("treats what is outside like something that does not exist", async () => {
    expect((await getProject(as("p1"), pr.p1))?.id).toBe(pr.p1);
    expect(await getProject(as("p1"), pr.p2)).toBeNull();
    expect(await getProject(as("p1"), pr.p3)).toBeNull();
    expect(await getProject(as("w1"), pr.p3)).toBeNull();
    expect(await getWorkspaceProjects(as("w1"), ws.w2)).toBeNull();
    expect(
      await changeProject(as("p1"), pr.p2, { version: 1, name: "x" }),
    ).toEqual({
      status: "not_found",
    });
  });

  it("never gives more than the account has", async () => {
    expect(await projectIds(as("foreign"))).toEqual([]);
    expect(await getProject(as("foreign"), pr.p2)).toBeNull();
    expect(await workspaceIds(as("foreign"))).not.toContain(ws.w3);
    expect(await getProject(accountActor(ids.o), pr.p1)).toBeNull();
    // The token of one account with the id of another gives nothing.
    const mismatched = { accountId: ids.b, tokenId: tokens.free.id };
    expect(await projectIds(mismatched)).toEqual([]);
    expect(await workspaceIds(mismatched)).toEqual([]);
  });

  it("holds workspace permissions only for a workspace reachable as a whole", async () => {
    const can = (name: TokenName, w: string) =>
      hasWorkspacePermission(as(name), w, "projects.create");
    expect(await can("free", ws.w1)).toBe(true);
    expect(await can("w1", ws.w1)).toBe(true);
    expect(await can("w1", ws.w2)).toBe(false);
    expect(await can("p1", ws.w1)).toBe(false);
    expect((await createProject(as("p1"), ws.w1, "x")).status).toBe(
      "forbidden",
    );
    const created = await createProject(as("w1"), ws.w1, `New ${run}`);
    if (created.status !== "created") throw new Error(created.status);
    expect((await getProject(as("w1"), created.project.id))?.id).toBe(
      created.project.id,
    );
    expect(await getProject(as("p1"), created.project.id)).toBeNull();
    psql(
      "postgres",
      `DELETE FROM app.project WHERE id = '${created.project.id}'`,
    );
  });

  it("does not let an instance admin read across workspaces with a restricted token", () => {
    const count = `SELECT count(*) FROM app.workspace WHERE id IN (${list(Object.values(ws))});`;
    expect(lastLine(rawAs("iaW1", count))).toBe("1");
    expect(
      lastLine(
        rawAs(
          "iaW1",
          `SELECT count(*) FROM app.workspace_member WHERE workspace_id = '${ws.w3}';`,
        ),
      ),
    ).toBe("0");
  });
});

describe("read-only token", () => {
  it("is refused every write in the database, also where the account may write", async () => {
    await expect(
      changeProject(as("ro"), pr.p1, { version: 1, name: "x" }),
    ).rejects.toThrow("read-only transaction");
    await expect(
      changeProject(as("ro"), pr.p1, { version: 1, customFields: {} }),
    ).rejects.toThrow("read-only transaction");
    await expect(createProject(as("ro"), ws.w1, "x")).rejects.toThrow(
      "read-only transaction",
    );
    await expect(
      changeProject(as("roP1"), pr.p1, { version: 1, name: "x" }),
    ).rejects.toThrow("read-only transaction");
    expect((await getProject(as("ro"), pr.p1))?.name).toBe(`P1 ${run}`);
    expect(
      await changeProject(as("free"), pr.p1, { version: 1, name: `P1 ${run}` }),
    ).toMatchObject({
      status: "changed",
    });
  });

  it("is refused every write over the API, while others reach the route", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const path of ["/api/v1/nope", "/api/v1/unknown/thing"]) {
        const refused = await api(path, "ro", method);
        expect(refused.status, method).toBe(403);
        expect(refused.headers.get("cache-control")).toBe("no-store");
        expect((await refused.json()).error.code).toBe("token_read_only");
      }
      expect((await api("/api/v1/nope", "p1", method)).status).toBe(404);
    }
    expect((await api("/api/v1/workspaces", "ro")).status).toBe(200);
  });

  it("still records its last use", () => {
    expect(
      psql(
        "postgres",
        `SELECT last_used_at IS NOT NULL FROM app.api_token WHERE id = '${tokens.ro.id}'`,
      ),
    ).toBe("t");
  });
});

describe("the restriction itself", () => {
  it("cannot be changed or shed by a token, nor changed for no account", () => {
    for (const change of [
      "workspace_ids = NULL, project_ids = NULL",
      "revoked_at = now()",
    ]) {
      expect(
        lastLine(
          rawAs(
            "p1",
            `WITH u AS (UPDATE app.api_token SET ${change} WHERE user_id = '${ids.a}' RETURNING 1) SELECT count(*) FROM u;`,
          ),
        ),
      ).toBe("0");
    }
    expect(
      rawAs(
        "p1",
        `INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.a}', 'x', 'shed-${run}', 'x');`,
      ),
    ).toContain("row-level security");
    expect(lastLine(rawAs("p1", "SELECT count(*) FROM app.api_token;"))).toBe(
      "1",
    );
    for (const change of [
      "read_only = false",
      "workspace_ids = NULL, project_ids = NULL",
      `project_ids = ${uuids([pr.p1, pr.p2])}`,
    ]) {
      expect(
        psqlSession(
          "postgres",
          `UPDATE app.api_token SET ${change} WHERE id = '${tokens.roP1.id}';`,
        ),
      ).toContain("restriction of a token cannot change");
    }
  });

  it("cannot be stored half or empty", () => {
    for (const [w, p] of [
      ["ARRAY[]::uuid[]", "ARRAY[]::uuid[]"],
      ["NULL", uuids([pr.p1])],
    ]) {
      expect(
        psqlSession(
          "postgres",
          `INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
             VALUES ('${ids.a}', 'x', 'empty-${run}', 'x', ${w}, ${p});`,
        ),
      ).toContain("api_token_scope_check");
    }
  });

  it("is shown by GET /api/v1/me", async () => {
    const me = async (name: TokenName) =>
      (await (await api("/api/v1/me", name)).json()).token;
    const levels = { projects: "manage", knowledge: "manage", bases: "manage" };
    const rights = {
      delete: true,
      export: true,
      import: true,
      automate: false,
    };
    expect(await me("free")).toEqual({
      id: tokens.free.id,
      name: "free",
      readOnly: false,
      levels,
      chat: "none",
      rights,
      scope: null,
      excludesPersonal: false,
      expiresAt: null,
    });
    expect(await me("mixed")).toEqual({
      id: tokens.mixed.id,
      name: "mixed",
      readOnly: false,
      levels,
      chat: "none",
      rights,
      scope: {
        workspaces: [{ id: ws.w2, name: `S2 ${run}` }],
        projects: [
          {
            id: pr.p2,
            name: `P2 ${run}`,
            workspaceId: ws.w1,
            workspaceName: `S1 ${run}`,
          },
        ],
        teamspaces: [],
        bases: [],
        personal: [],
      },
      excludesPersonal: false,
      expiresAt: null,
    });
    // Read-only from before the levels: manage everywhere and nothing to change with.
    expect(await me("roP1")).toMatchObject({ readOnly: true, levels });
    // Ids outside the account's reach stay without a name.
    expect((await me("foreign")).scope).toEqual({
      workspaces: [{ id: ws.w3, name: null }],
      projects: [
        { id: pr.p2, name: null, workspaceId: null, workspaceName: null },
      ],
      teamspaces: [],
      bases: [],
      personal: [],
    });
  });

  it("limits the list of GET /api/v1/workspaces", async () => {
    const listed = async (name: TokenName) =>
      (await (await api("/api/v1/workspaces", name)).json()).data.map(
        (w: { id: string }) => w.id,
      );
    expect(await listed("w1")).toEqual([ws.w1]);
    expect(await listed("p1")).toEqual([ws.w1]);
    expect(await listed("free")).toEqual([ws.w1, ws.w2]);
  });
});

describe("token page", () => {
  const page = async () =>
    (
      await fetch(new URL("/konto/tokens", baseUrl), {
        headers: { Cookie: cookie },
      })
    ).text();

  const create = (fields: Fields) =>
    // A later field of the same name is not read, so those of a test come first.
    callByName("createTokenAction", "/konto/tokens", cookie, [
      ...fields,
      ...LEVEL_FIELDS,
    ]);
  const stored = (name: string) =>
    psql(
      "postgres",
      `SELECT read_only || '|' || coalesce(workspace_ids::text, '-') || '|' || coalesce(project_ids::text, '-')
         FROM app.api_token WHERE user_id = '${ids.a}' AND name = '${name}'`,
    );

  it("offers the own workspaces and projects only", async () => {
    const html = await page();
    for (const id of [ws.w1, ws.w2, pr.p1, pr.p2, pr.p3]) {
      expect(html).toContain(id);
    }
    expect(html).not.toContain(ws.w3);
  });

  it("creates a restricted token and shows the restriction", async () => {
    const html = await create([
      ["name", `ui ${run}`],
      ["level.projects", "read"],
      ["level.knowledge", "read"],
      ["level.bases", "read"],
      ["level.chat", "none"],
      ["workspace", ws.w1],
      ["workspace", ws.w2],
      ["project", pr.p1],
    ]);
    expect(html).toMatch(/bkt_[A-Za-z0-9_-]{43}/);
    // A selected project narrows its workspace to it.
    expect(stored(`ui ${run}`)).toBe(`true|{${ws.w2}}|{${pr.p1}}`);
    const text = (await page()).replace(/<!-- -->/g, "");
    expect(text).toContain(
      `Workspace S2 ${run}, Projekt P1 ${run} (Workspace S1 ${run})`,
    );
    expect(text).toContain(
      "Projekte: Lesen, Wissen: Lesen, Bases: Lesen · Zusatzrechte: keine",
    );
  });

  it("creates an unrestricted token only when asked to", async () => {
    const refused = await create([["name", `empty ${run}`]]);
    expect(refused).not.toMatch(/bkt_[A-Za-z0-9_-]{43}/);
    expect(stored(`empty ${run}`)).toBe("");

    await create([
      ["name", `plain ${run}`],
      ["scope", "all"],
    ]);
    expect(stored(`plain ${run}`)).toBe("false|-|-");
  });

  it("keeps a token for one workspace away from a later one", async () => {
    // As the form sends it with its preset.
    const html = await create([
      ["name", `preset ${run}`],
      ["scope", "some"],
      ["workspace", ws.w1],
    ]);
    const token = html.match(/bkt_[A-Za-z0-9_-]{43}/)![0];
    const later = randomUUID();
    psqlSession(
      "postgres",
      `INSERT INTO app.workspace (id, name) VALUES ('${later}', 'S4 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${later}', '${ids.a}', ${role("workspace", "admin")});`,
    );
    try {
      const listed = await fetch(new URL("/api/v1/workspaces", baseUrl), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data } = (await listed.json()) as { data: { id: string }[] };
      expect(data.map(({ id }) => id)).toEqual([ws.w1]);
      expect(await workspaceIds(accountActor(ids.a))).toContain(later);
    } finally {
      psql("postgres", `DELETE FROM app.workspace WHERE id = '${later}'`);
    }
  });

  it("refuses a workspace that is not the own", async () => {
    const html = await create([
      ["name", `foreign ${run}`],
      ["workspace", ws.w3],
    ]);
    expect(html).not.toMatch(/bkt_[A-Za-z0-9_-]{43}/);
    expect(stored(`foreign ${run}`)).toBe("");
  });
});

// Last: these take memberships away.
describe("loss of access and revocation", () => {
  it("binds the token at once when the account loses a membership", async () => {
    expect(await projectIds(as("bP1"))).toEqual([pr.p1]);
    psql(
      "postgres",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.w1}' AND user_id = '${ids.b}'`,
    );
    for (const name of ["bP1", "bFree"] as const) {
      expect(await projectIds(as(name))).toEqual([]);
      expect(await workspaceIds(as(name))).toEqual([]);
      const listed = await api("/api/v1/workspaces", name);
      expect((await listed.json()).data).toEqual([]);
    }
  });

  it("does not open up when the selected project or workspace is deleted", async () => {
    psql("postgres", `DELETE FROM app.project WHERE id = '${pr.p1}'`);
    expect(await projectIds(as("p1"))).toEqual([]);
    expect(await workspaceIds(as("p1"))).toEqual([]);
    psql("postgres", `DELETE FROM app.workspace WHERE id = '${ws.w1}'`);
    expect(await workspaceIds(as("w1"))).toEqual([]);
    expect(await workspaceIds(as("free"))).toEqual([ws.w2]);
  });

  it("allows nothing in the database once the token is revoked", async () => {
    psql(
      "postgres",
      `UPDATE app.api_token SET revoked_at = now() WHERE id = '${tokens.free.id}'`,
    );
    expect(await workspaceIds(as("free"))).toEqual([]);
    await expect(
      changeProject(as("free"), pr.p3, { version: 1, name: "x" }),
    ).resolves.toEqual({
      status: "not_found",
    });
  });
});
