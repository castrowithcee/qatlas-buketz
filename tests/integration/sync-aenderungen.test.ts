import { randomBytes, randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountActor } from "@/lib/auth/actor";
import {
  addProjectMember,
  changeProject,
  changeProjectMemberRole,
  createProject,
  removeProjectMember,
} from "@/lib/projects";
import { listChanges, recordChange } from "@/lib/sync";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  addMember,
  changeMemberRole,
  removeMember,
} from "@/lib/workspaces/members";
import { withActingAccount } from "./psql-db";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// The operations run against the runtime role through psql-db.ts. Session and TOTP, which the
// workspace operations check first, are not the subject here.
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
  "admin", // admin of the workspace, no project membership
  "owner", // member, creates and manages the projects
  "peer", // member, joins and leaves
  "late", // joins the workspace during the test
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ownerOtherProject = createApiTokenValue(); // limited to a project that does not change
const as = (n: Name) => accountActor(ids[n]);
const headers = (n: Name) => new Headers({ "x-account": ids[n] });
const email = (n: Name) => `${n}-sync-${run}@qatlas-one.test`;

const ws = { main: randomUUID(), other: randomUUID(), race: randomUUID() };
const quiet = randomUUID();
const role = (key: string) =>
  psql(
    "postgres",
    `SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}'`,
  );
const head = (workspace: string) =>
  Number(
    psql(
      "postgres",
      `SELECT COALESCE(max(last_seq), 0) FROM app.change_head WHERE workspace_id = '${workspace}'`,
    ),
  );
const sequence = (workspace: string) =>
  psql(
    "postgres",
    `SELECT COALESCE(string_agg(seq::text, ',' ORDER BY seq), '') FROM app.change WHERE workspace_id = '${workspace}'`,
  );
const upTo = (n: number) =>
  Array.from({ length: n }, (_, i) => i + 1).join(",");

/** What the account sees after the position, as short texts. */
async function seen(n: Name, after: number, workspace = ws.main) {
  const result = await listChanges(as(n), workspace, { after, limit: 100 });
  if (result.status !== "ok") return result.status;
  const label = (id: string) =>
    names.find((name) => ids[name] === id) ??
    (id === workspace
      ? "ws"
      : id === project
        ? "project"
        : id === general
          ? "general"
          : id);
  return result.items.map(
    ({ kind, type, id, version }) =>
      `${kind} ${type} ${label(id)}${version === null ? "" : ` v${version}`}`,
  );
}

let project = "";
/** The channel that everybody but the guests is in. */
let general = "";

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}'))`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${email(n)}', true)`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'sync ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES
  ('${ws.main}', 'Sync 1 ${run}'), ('${ws.other}', 'Sync 2 ${run}'), ('${ws.race}', 'Sync 3 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.main, "admin", "admin"),
    member(ws.main, "owner", "member"),
    member(ws.main, "peer", "member"),
    member(ws.other, "outsider", "admin"),
    member(ws.race, "owner", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${quiet}', '${ws.main}', 'Ruhig');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
  SELECT '${quiet}', '${ws.main}', '${ids.owner}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager';
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.owner}', 'sync p ${run}', '${ownerOtherProject.hash}', 'p', '{}', '{${quiet}}');`,
  );
  expect(out).not.toContain("ERROR");
  general = psql(
    "postgres",
    `SELECT id FROM app.chat_channel WHERE workspace_id = '${ws.main}' AND is_general`,
  );
});

afterAll(() => {
  const users = names.map((n) => `'${ids[n]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${users}));
DELETE FROM app.workspace WHERE id IN (${Object.values(ws)
      .map((id) => `'${id}'`)
      .join(",")});
DELETE FROM app.auth_user WHERE id IN (${users});`,
  );
});

describe("entries of the operations", () => {
  it("creating, renaming and archiving a project", async () => {
    const start = head(ws.main);
    const created = await createProject(as("owner"), ws.main, "Projekt");
    if (created.status !== "created") throw new Error(created.status);
    project = created.project.id;
    expect(
      await changeProject(as("owner"), project, { version: 1, name: "Neu" }),
    ).toMatchObject({ status: "changed" });
    await changeProject(as("owner"), project, { version: 2, archived: true });
    expect(await seen("owner", start)).toEqual([
      "upsert project_member owner",
      "access_gained project project",
      "upsert project project v1",
      "upsert project project v2",
      "upsert project project v3",
    ]);
    // Neither the administration of the workspace nor a plain membership shows the project.
    expect(await seen("admin", start)).toEqual([]);
    expect(await seen("peer", start)).toEqual([]);
    expect(await seen("outsider", start)).toBe("not_found");
  });

  it("refused operations leave no entry", async () => {
    const start = head(ws.main);
    await changeProject(as("owner"), project, { version: 1, name: "Alt" });
    await changeProject(as("peer"), project, { version: 3, name: "Fremd" });
    await removeProjectMember(as("owner"), project, ids.owner);
    expect(head(ws.main)).toBe(start);
  });

  it("project members: added, changed, removed", async () => {
    const start = head(ws.main);
    const viewer = role("project_viewer");
    const editor = role("project_editor");
    const peer = { userId: ids.peer, roleId: viewer };
    expect(await addProjectMember(as("owner"), project, peer)).toEqual({
      status: "added",
    });
    expect(await seen("peer", start)).toEqual([
      "upsert project_member peer",
      "access_gained project project",
    ]);
    await changeProjectMemberRole(as("owner"), project, ids.peer, editor);
    await removeProjectMember(as("owner"), project, ids.peer);
    await changeProject(as("owner"), project, { version: 3, name: "Danach" });

    expect(await seen("peer", start)).toEqual(["access_lost project project"]);
    expect(await seen("owner", start)).toEqual([
      "upsert project_member peer",
      "upsert project_member peer",
      "delete project_member peer",
      "upsert project project v4",
    ]);
    expect(await seen("admin", start)).toEqual([]);
  });

  it("workspace members: added, changed, removed with their projects", async () => {
    const start = head(ws.main);
    const added = await addMember(
      headers("admin"),
      ws.main,
      { email: email("late"), roleId: role("guest") },
      async () => {},
    );
    expect(added.status).toBe("added");
    await changeMemberRole(headers("admin"), ws.main, ids.late, role("member"));
    await addProjectMember(as("owner"), project, {
      userId: ids.late,
      roleId: role("project_viewer"),
    });
    expect(await seen("late", start)).toEqual([
      "upsert workspace_member late",
      "access_gained workspace ws",
      // No guest any more.
      "access_gained chat_channel general",
      "upsert workspace_member late",
      "upsert project_member late",
      "access_gained project project",
    ]);
    const before = head(ws.main);
    expect(await removeMember(headers("admin"), ws.main, ids.late)).toEqual({
      status: "removed",
    });
    const lost = await seen("late", before);
    expect([...lost].sort()).toEqual([
      "access_lost project project",
      "access_lost workspace ws",
    ]);
    expect(await seen("late", head(ws.main))).toBe("not_found");
    expect(await seen("owner", before)).toEqual(["delete project_member late"]);
    expect(await seen("admin", before)).toEqual([
      "delete workspace_member late",
    ]);
    // Who administers nothing does not learn who else comes and goes.
    expect(await seen("peer", start)).toEqual([]);
  });
});

describe("sequence", () => {
  it("has no gap after parallel operations and a rollback", async () => {
    const made = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        createProject(as("owner"), ws.race, `Parallel ${n}`),
      ),
    );
    expect(made.every((result) => result.status === "created")).toBe(true);
    const count = head(ws.race);
    expect(count).toBe(2 + 6 * 3);
    expect(sequence(ws.race)).toBe(upTo(count));

    const entry = {
      workspaceId: ws.race,
      projectId: null,
      objectType: "probe",
      objectId: randomUUID(),
      kind: "upsert",
      version: 1,
    } as const;
    await expect(
      withActingAccount(as("owner"), async (client) => {
        await recordChange(client as never, entry);
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(head(ws.race)).toBe(count);
    await withActingAccount(as("owner"), (client) =>
      recordChange(client as never, entry),
    );
    expect(sequence(ws.race)).toBe(upTo(count + 1));
  });

  it("shows no number before an earlier one is committed", async () => {
    const start = head(ws.race);
    const record = (
      client: Parameters<Parameters<typeof withActingAccount>[1]>[0],
      objectType: string,
    ) =>
      recordChange(client as never, {
        workspaceId: ws.race,
        projectId: null,
        objectType,
        objectId: ws.race,
        kind: "upsert",
        version: null,
      });
    let recorded = () => {};
    let commit = () => {};
    const firstRecorded = new Promise<void>((resolve) => (recorded = resolve));
    const mayCommit = new Promise<void>((resolve) => (commit = resolve));
    const first = withActingAccount(as("owner"), async (client) => {
      await record(client, "first");
      recorded();
      await mayCommit;
    });
    await firstRecorded;
    let secondDone = false;
    const second = withActingAccount(as("owner"), (client) =>
      record(client, "second"),
    ).then(() => {
      secondDone = true;
    });
    try {
      const waiting = await waitFor(
        async () =>
          psql(
            "postgres",
            "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%record_change%'",
          ),
        (count) => count === "1",
        20_000,
        200,
      );
      expect(waiting).toBe("1");
      expect(secondDone).toBe(false);
      expect(await seen("owner", start, ws.race)).toEqual([]);
    } finally {
      commit();
    }
    await Promise.all([first, second]);
    expect(await seen("owner", start, ws.race)).toEqual([
      "upsert first ws",
      "upsert second ws",
    ]);
  });
});

describe("the runtime role", () => {
  it("writes entries only for a workspace of the acting account", () => {
    const start = head(ws.main);
    const call = (n: Name, args: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${ids[n]}', true);
SELECT app.record_change(${args}); COMMIT;`,
      );
    const id = `'${quiet}'`;
    for (const out of [
      call("outsider", `'${ws.main}', NULL, 'x', ${id}, 'upsert', 1`),
      call("owner", `'${ws.main}', NULL, 'x', ${id}, 'access_lost', 1`),
      call("owner", `'${ws.race}', ${id}, 'x', ${id}, 'upsert', 1`),
      psqlSession(
        "buketz_app",
        `SELECT app.append_change('${ws.main}', NULL, 'x', ${id}, 'upsert', 1, NULL);`,
      ),
      psqlSession(
        "buketz_app",
        `INSERT INTO change_head (workspace_id, last_seq) VALUES ('${randomUUID()}', 1);`,
      ),
    ]) {
      expect(out).toContain("ERROR");
    }
    expect(head(ws.main)).toBe(start);
    expect(psql("buketz_app", "SELECT count(*) FROM change")).toBe("0");
  });
});

describe("GET /api/v1/workspaces/{workspaceId}/changes", () => {
  type Entry = { type: string; id: string; kind: string };
  type Page = { data: Entry[]; nextCursor: string; hasMore: boolean };
  const get = (query = "", token = tokens.owner.token, workspace = ws.main) =>
    fetch(new URL(`/api/v1/workspaces/${workspace}/changes${query}`, baseUrl), {
      headers: { Authorization: `Bearer ${token}` },
    });
  async function page(query = "", token = tokens.owner.token): Promise<Page> {
    const response = await get(query, token);
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body;
  }
  async function refusal(response: Response, status: number, code: string) {
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(status);
    expect(body.error.code).toBe(code);
    return body.error;
  }
  const version = () =>
    Number(
      psql(
        "postgres",
        `SELECT version FROM app.project WHERE id = '${project}'`,
      ),
    );
  async function rename(times: number) {
    for (let i = 0; i < times; i++) {
      const result = await changeProject(as("owner"), project, {
        version: version(),
        name: `Umbenannt ${randomUUID()}`,
      });
      expect(result.status).toBe("changed");
    }
  }

  it("starts with a cursor and follows from there", async () => {
    const start = await page();
    expect(start).toEqual({
      data: [],
      nextCursor: start.nextCursor,
      hasMore: false,
    });
    const first = version();
    await rename(3);
    const one = await page(`?after=${start.nextCursor}&limit=2`);
    expect(one.hasMore).toBe(true);
    expect(one.data).toEqual(
      [first + 1, first + 2].map((v) => ({
        type: "project",
        id: project,
        projectId: project,
        kind: "upsert",
        version: v,
      })),
    );
    const two = await page(`?after=${one.nextCursor}&limit=2&fields=version`);
    expect(two.data).toEqual([{ version: first + 3 }]);
    expect(two.hasMore).toBe(false);
    expect(await page(`?after=${two.nextCursor}`)).toEqual({
      data: [],
      // No cursor comes twice, so that nobody learns from it that something hidden happened.
      nextCursor: expect.not.stringContaining(two.nextCursor),
      hasMore: false,
    });
    const toon = await get(`?after=${start.nextCursor}&format=toon`);
    expect(decode(await toon.text())).toEqual({
      ...(await page(`?after=${start.nextCursor}`)),
      nextCursor: expect.any(String),
    });
  });

  it("moves the cursor past what the account may not see", async () => {
    const start = await page("", tokens.admin.token);
    await rename(1);
    const after = await page(`?after=${start.nextCursor}`, tokens.admin.token);
    expect(after.data).toEqual([]);
    expect(after.nextCursor).not.toBe(start.nextCursor);
  });

  it("stays within the restriction of the token", async () => {
    const start = await page();
    await rename(1);
    const after = `?after=${start.nextCursor}`;
    expect((await page(after)).data).toHaveLength(1);
    expect((await page(after, ownerOtherProject.token)).data).toEqual([]);
  });

  it("does not exist for others and refuses foreign cursors", async () => {
    await refusal(await get("", tokens.outsider.token), 404, "not_found");
    const { nextCursor } = await page();
    await refusal(
      await get(`?after=${nextCursor}`, tokens.outsider.token),
      404,
      "not_found",
    );
    for (const response of [
      await get(`?after=${nextCursor}`, tokens.owner.token, ws.race),
      await get("?after=garbage"),
    ]) {
      const error = await refusal(response, 400, "invalid_request");
      expect(error.field).toBe("after");
    }
  });

  it("answers 410 for a cursor from before the cleanup", async () => {
    const old = await page();
    await rename(2);
    const recent = await page(`?after=${old.nextCursor}&limit=1`);
    await rename(1);
    const through = head(ws.main) - 1;
    psqlSession(
      "postgres",
      `UPDATE app.change SET created_at = now() - interval '31 days'
        WHERE workspace_id = '${ws.main}' AND seq <= ${through};
INSERT INTO app.job (type) VALUES ('changes.cleanup');`,
    );
    const left = await waitFor(
      async () => sequence(ws.main),
      (value) => value === String(through + 1),
      30_000,
      500,
    );
    expect(left).toBe(String(through + 1));
    for (const cursor of [old.nextCursor, recent.nextCursor]) {
      await refusal(await get(`?after=${cursor}`), 410, "cursor_expired");
    }
    const fresh = await page();
    await rename(1);
    expect((await page(`?after=${fresh.nextCursor}`)).data).toHaveLength(1);
  });
});
