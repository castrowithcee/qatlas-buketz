import { randomBytes, randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Where a file is used: derived from the content of pages and from the attachments of tasks.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages both projects
  "editor", // edits the open project, does not see the closed one
  "outsider", // manages a project of another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const open = randomUUID();
const closed = randomUUID(); // only the manager sees it
const foreign = randomUUID();
const type = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);

type Doc = { id: string; version: number; [key: string]: unknown };
type Usage = { kind: string; id: string; title: string; placeId: string };
type Usages = { data: Usage[]; nextCursor: string | null; hidden?: number };

const get = (url: string, who: Name = "manager") =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${tokens[who].token}` },
  });
const send = (
  method: "POST" | "PUT" | "DELETE",
  url: string,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens.manager.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
async function ok<T = Doc>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

/** A released file without content, which the usages do not need. */
function file(project = open): string {
  const id = randomUUID();
  const key = randomBytes(16).toString("hex");
  const out = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.file (id, workspace_id, project_id, name) VALUES ('${id}', '${ws.own}', '${project}', 'A.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${id}', '${ws.own}', 1, 'A.txt', 'application/octet-stream', 0, repeat('0', 64), '${key.slice(0, 2)}/${key.slice(2, 4)}/${key}');
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
const page = async (title: string, project = open, content = "") =>
  ok(
    await send("POST", `/api/v1/projects/${project}/pages`, {
      title,
      type,
      content,
    }),
    201,
  );
const task = async (title: string, project = open) =>
  ok(await send("POST", `/api/v1/projects/${project}/tasks`, { title }), 201);
const attach = async (to: Doc, fileId: string) =>
  ok(
    await send("POST", `/api/v1/tasks/${to.id}/attachments`, { file: fileId }),
    201,
  );
const usages = async (fileId: string, who: Name = "manager", query = "") =>
  ok<Usages>(
    await get(`/api/v1/files/${fileId}/usages?limit=100${query}`, who),
  );
const brief = ({ kind, id }: Usage) => `${kind} ${id}`;
/** The worker follows the content of a page some seconds after its last change. */
async function followed(fileId: string, expected: string[]) {
  const found = await waitFor(
    async () => (await usages(fileId)).data.map(brief).sort(),
    (list) => list.join() === [...expected].sort().join(),
    60_000,
    500,
  );
  expect(found).toEqual([...expected].sort());
}
/** The internal operation of the database, as the server calls it for an account. */
function usedOutside(who: Name, fileId: string, pages: string[] = []) {
  return psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
SELECT used FROM app.files_used_outside(ARRAY['${fileId}']::uuid[], ARRAY[${pages.map((p) => `'${p}'`).join(",")}]::uuid[]);
ROLLBACK;`,
  );
}

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (project: string, n: Name, key: string, workspace = ws.own) =>
    `('${project}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-verwendung-${run}@buketz.test', true, ${n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Verwendung 1 ${run}'), ('${ws.other}', 'Verwendung 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.manager}', ${role("member")}),
  ('${ws.own}', '${ids.editor}', ${role("member")}),
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${open}', '${ws.own}', 'Offen'), ('${closed}', '${ws.own}', 'Verschlossen'), ('${foreign}', '${ws.other}', 'Fremd');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    at(open, "manager", "project_manager"),
    at(closed, "manager", "project_manager"),
    at(open, "editor", "project_editor"),
    at(foreign, "outsider", "project_manager", ws.other),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws.own}', 'Plan', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'verwendung ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.page_file_usage WHERE workspace_id = '${ws.own}';`,
  );
  expect(out).toContain("left 0");
});

describe("GET /api/v1/files/{fileId}/usages", () => {
  it("lists pages and tasks, and of hidden ones only the number", async () => {
    const used = file();
    const shown = await page("shown", open, `::file[x]{file="${used}"}`);
    const secret = await page("secret", closed, `::image[x]{file="${used}"}`);
    const shared = await task("shared", open);
    await ok(
      await send("PUT", `/api/v1/tasks/${shared.id}/projects/${closed}`, {
        version: shared.version,
      }),
    );
    await attach(shared, used);
    await followed(used, [
      `page ${shown.id}`,
      `page ${secret.id}`,
      `task ${shared.id}`,
    ]);

    const editor = await usages(used, "editor");
    expect(editor.data.map(brief)).toEqual([
      `page ${shown.id}`,
      `task ${shared.id}`,
    ]);
    // A task in several projects lies where its attachment does.
    expect(editor.data.map(({ placeId }) => placeId)).toEqual([open, open]);
    expect(editor.hidden).toBe(1);
    expect(JSON.stringify(editor)).not.toMatch(
      new RegExp(`${secret.id}|secret|${closed}|Verschlossen`),
    );
    expect((await usages(used)).hidden).toBe(0);

    const first = await ok<Usages>(
      await get(`/api/v1/files/${used}/usages?limit=1&fields=id`, "editor"),
    );
    expect(first).toMatchObject({ data: [{ id: shown.id }], hidden: 1 });
    const rest = await ok<Usages>(
      await get(
        `/api/v1/files/${used}/usages?limit=1&fields=id&cursor=${first.nextCursor}`,
        "editor",
      ),
    );
    expect(rest).toEqual({ data: [{ id: shared.id }], nextCursor: null });
    const toon = await get(
      `/api/v1/files/${used}/usages?format=toon`,
      "editor",
    );
    expect(decode(await toon.text())).toEqual(editor);

    for (const who of ["outsider", "stranger"] as const) {
      const response = await get(`/api/v1/files/${used}/usages`, who);
      expect(response.status, who).toBe(404);
      expect(usedOutside(who, used), who).toBe("");
    }
  });

  it("tells nothing about a file the account does not see", async () => {
    const hidden = file(closed);
    const shared = await task("in both", open);
    await ok(
      await send("PUT", `/api/v1/tasks/${shared.id}/projects/${closed}`, {
        version: shared.version,
      }),
    );
    await attach(shared, hidden);
    const response = await get(`/api/v1/files/${hidden}/usages`, "editor");
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('"hidden"');
    expect(usedOutside("editor", hidden)).toBe("");
    expect(usedOutside("manager", hidden)).toBe("t");
  });

  it("follows removed blocks and the trash, which still counts inside", async () => {
    const used = file();
    const secret = await page("trash me", closed, `:ref[x]{file="${used}"}`);
    const other = await page("other", open, `::file[x]{file="${used}"}`);
    await followed(used, [`page ${secret.id}`, `page ${other.id}`]);
    expect(usedOutside("editor", used)).toBe("t");
    expect(usedOutside("editor", used, [secret.id, other.id])).toBe("f");

    const gone = await ok(
      await send("DELETE", `/api/v1/pages/${secret.id}`, undefined, {
        "If-Match": `"${secret.version}"`,
      }),
    );
    expect((await usages(used, "editor")).hidden).toBe(0);
    await followed(used, [`page ${other.id}`]);
    expect(usedOutside("editor", used, [other.id])).toBe("t");
    await ok(
      await send("POST", `/api/v1/pages/${secret.id}/restore`, {
        version: gone.version,
      }),
    );
    expect((await usages(used, "editor")).hidden).toBe(1);

    const revision = Number(
      sql(`SELECT revision FROM app.page_head WHERE page_id = '${other.id}'`),
    );
    const empty = (allowed?: object[]) =>
      send(
        "PUT",
        `/api/v1/pages/${other.id}/content`,
        { content: "empty", allow_loss: allowed },
        { "If-Match": `"${revision}"` },
      );
    // The content only loses the block of a file when that is said.
    const { error } = await ok<{ error: { losses: object[] } }>(
      await empty(),
      409,
    );
    await ok(await empty(error.losses));
    await followed(used, [`page ${secret.id}`]);
  });

  it("reads pages that were there already", async () => {
    const used = file();
    const old = await page("old", open, `::file[x]{file="${used}"}`);
    await followed(used, [`page ${old.id}`]);
    sql(`DELETE FROM app.page_file_usage WHERE file_id = '${used}';
INSERT INTO app.job (type) VALUES ('files.usage_backfill')`);
    await followed(used, [`page ${old.id}`]);
  });

  it("is read in bounded steps with very many pages", async () => {
    const used = file();
    const count = 150;
    const out = psqlSession(
      "postgres",
      `BEGIN;
WITH added AS (
  INSERT INTO app.page (workspace_id, place_id, position, title, type_id)
    SELECT '${ws.own}', '${open}', 1000 + n, 'many', '${type}' FROM generate_series(1, ${count}) n
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;
COMMIT;
INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id)
  SELECT p.id, p.workspace_id, b, '${used}' FROM app.page p, unnest(ARRAY['a', 'b']) b
   WHERE p.workspace_id = '${ws.own}' AND p.title = 'many';`,
    );
    expect(out).not.toContain("ERROR");
    const first = await usages(used, "editor");
    expect(first.data).toHaveLength(100);
    const rest = await usages(used, "editor", `&cursor=${first.nextCursor}`);
    expect(rest.nextCursor).toBeNull();
    expect(
      new Set([...first.data, ...rest.data].map(({ id }) => id)).size,
    ).toBe(count);
  });
});
