import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import Ajv2020 from "ajv/dist/2020";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { chatCursor } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/cursor";
import { expandEntries } from "../expand-entries";
import { changeCursorAt } from "./change-cursor";
import { idOf, LEVEL_FIELDS } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// The list pattern, GET /api/v1/workspaces, the OpenAPI description, the limit and the token page
// of the app. Accounts, sessions, workspaces and tokens are created and removed with SQL, so the
// stack stays free of test data and of an instance admin. The plain tokens exist only here.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "qatlas-one.session_token";

const names = ["u", "ia", "other", "lim", "ui"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const email = (n: Name) => `${n}-lists-${run}@qatlas-one.test`;
const cookies = {} as Record<Name, string>;
const tok = {
  u: createApiTokenValue(),
  ia: createApiTokenValue(),
  other: createApiTokenValue(),
  lim: createApiTokenValue(),
  ui: createApiTokenValue(),
};
// Names equal after lower-casing, to exercise the tie-break by id.
const uWorkspaces = [
  `a-${run}`,
  `A-${run}`,
  `b-${run}`,
  `C-${run}`,
  `d-${run}`,
];
const otherWorkspace = `other-${run}`;
const iaWorkspace = `ia-${run}`;
const foreignWorkspace = `foreign-${run}`;

function sign(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`;
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(new URL(path, baseUrl), { headers, redirect: "manual" });

type Entry = { id: string; name: string; canManageMembers?: boolean };
type Page = { data: Entry[]; nextCursor: string | null };
async function page(
  path: string,
  token = tok.u.token,
  headers: Record<string, string> = bearer(token),
): Promise<Page> {
  const response = await get(path, headers);
  expect(response.status, path).toBe(200);
  return response.json();
}

// One token asks for every list, more often than it may in a minute.
const forgetRequests = () =>
  psql(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id = '${ids.u}')`,
  );
beforeEach(() => {
  forgetRequests();
});

let validator: Ajv2020;
let doc: {
  paths: Record<
    string,
    {
      get: {
        responses: { 200: { content: Record<string, { schema: object }> } };
      };
    }
  >;
  components: { schemas: { Error: object } };
};
function expectMatches(schema: object, value: unknown, label: string) {
  const validate = validator.compile(schema);
  expect(validate(value), `${label}: ${JSON.stringify(validate.errors)}`).toBe(
    true,
  );
}
const responseSchema = (path: string) =>
  doc.paths[path]!.get.responses[200].content["application/json"]!.schema;

beforeAll(async () => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const q = (value: string) => `'${value}'`;
  const users = names
    .map((n) => `(${q(ids[n])}, ${q(`Konto ${n}`)}, ${q(email(n))}, true)`)
    .join(",");
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    cookies[n] = sign(token, secret);
    return `(${q(randomUUID())}, now() + interval '1 hour', ${q(token)}, now(), ${q(ids[n])})`;
  });
  const tokens = (["u", "ia", "other", "lim", "ui"] as const)
    .map(
      (n) =>
        `(${q(ids[n])}, ${q(`lists ${run}`)}, ${q(tok[n].hash)}, ${q(tok[n].displayPrefix)}, ${n === "lim" ? 20 : "NULL"})`,
    )
    .join(",");
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const workspace = (name: string) =>
    `INSERT INTO app.workspace (name) VALUES (${q(name)});`;
  const member = (name: string, n: Name, key: string) =>
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       SELECT id, ${q(ids[n])}, ${role(key)} FROM app.workspace WHERE name = ${q(name)};`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${users};
INSERT INTO app.instance_admin (user_id) VALUES (${q(ids.ia)});
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, request_limit) VALUES ${tokens};
${[...uWorkspaces, otherWorkspace, iaWorkspace, foreignWorkspace].map(workspace).join("\n")}
${uWorkspaces.map((w, i) => member(w, "u", i === 0 ? "admin" : "member")).join("\n")}
${member(otherWorkspace, "other", "admin")}
${member(iaWorkspace, "ia", "admin")}
${member(foreignWorkspace, "other", "admin")}`,
  );
  expect(out).not.toContain("ERROR");

  validator = new Ajv2020({ strict: false, validateFormats: false });
  const description = await get("/api/v1/openapi.json", bearer(tok.u.token));
  expect(description.status).toBe(200);
  doc = await description.json();
});

afterAll(() => {
  const list = names.map((n) => `'${ids[n]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${list}) UNION SELECT unnest(ARRAY[${list}]::text[]));
DELETE FROM app.workspace WHERE name LIKE '%-${run}';
DELETE FROM app.auth_user WHERE id IN (${list});`,
  );
});

describe("GET /api/v1/workspaces", () => {
  it("lists only the own workspaces, with the core fields only", async () => {
    const result = await page("/api/v1/workspaces");
    expect(result.data.map((w) => w.name).sort()).toEqual(
      [...uWorkspaces].sort(),
    );
    for (const entry of result.data) {
      expect(Object.keys(entry).sort()).toEqual(["id", "name"]);
    }
    expect(result.nextCursor).toBeNull();
  });

  it("does not show the workspaces of another account, not even to an instance admin", async () => {
    const other = await page("/api/v1/workspaces", tok.other.token);
    expect(other.data.map((w) => w.name).sort()).toEqual(
      [foreignWorkspace, otherWorkspace].sort(),
    );
    const admin = await page("/api/v1/workspaces", tok.ia.token);
    expect(admin.data.map((w) => w.name)).toEqual([iaWorkspace]);
    const none = await page("/api/v1/workspaces", tok.ui.token);
    expect(none.data).toEqual([]);
  });

  it("answers the same for a session cookie", async () => {
    const response = await get("/api/v1/workspaces", { Cookie: cookies.u });
    expect(response.status).toBe(200);
    expect(((await response.json()) as Page).data).toHaveLength(5);
  });

  it("returns exactly the requested fields", async () => {
    const only = await page("/api/v1/workspaces?fields=id");
    for (const entry of only.data) expect(Object.keys(entry)).toEqual(["id"]);
    const more = await page("/api/v1/workspaces?fields=name,canManageMembers");
    for (const entry of more.data) {
      expect(Object.keys(entry).sort()).toEqual(["canManageMembers", "name"]);
      expect(entry.canManageMembers).toBe(entry.name === `a-${run}`);
    }
  });

  it("answers 400 naming the parameter for an unknown field or a bad parameter", async () => {
    for (const [query, field] of [
      ["fields=id,bogus", "fields"],
      ["limit=0", "limit"],
      ["limit=101", "limit"],
      ["cursor=garbage", "cursor"],
      ["unknown=1", "unknown"],
    ] as const) {
      const response = await get(
        `/api/v1/workspaces?${query}`,
        bearer(tok.u.token),
      );
      expect(response.status, query).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.json();
      expect(body.error.code).toBe("invalid_request");
      expect(body.error.field).toBe(field);
      expectMatches(doc.components.schemas.Error, body, query);
    }
  });

  it("pages through all entries without gap and without duplicate", async () => {
    const all = (await page("/api/v1/workspaces?limit=100")).data.map(
      (w) => w.id,
    );
    expect(all).toHaveLength(5);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = `limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const result = await page(`/api/v1/workspaces?${query}`);
      expect(result.data.length).toBeLessThanOrEqual(2);
      seen.push(...result.data.map((w) => w.id));
      cursor = result.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(all);
    expect(new Set(seen).size).toBe(5);
  });

  it("keeps the order when workspaces are added between pages", async () => {
    const first = await page("/api/v1/workspaces?limit=2");
    const added = `0-added-${run}`;
    psqlSession(
      "postgres",
      `INSERT INTO app.workspace (name) VALUES ('${added}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT id, '${ids.u}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member')
  FROM app.workspace WHERE name = '${added}';`,
    );
    const second = await page(
      `/api/v1/workspaces?limit=100&cursor=${encodeURIComponent(first.nextCursor!)}`,
    );
    const ids2 = [...first.data, ...second.data].map((w) => w.id);
    expect(new Set(ids2).size).toBe(ids2.length);
    expect(second.data.map((w) => w.name)).not.toContain(added);
    psql("postgres", `DELETE FROM app.workspace WHERE name = '${added}'`);
  });
});

describe("TOON", () => {
  it("carries the same data as JSON for every list, with fields and cursor", async () => {
    const { data } = await page("/api/v1/workspaces?limit=1");
    const projects = [randomUUID(), randomUUID(), randomUUID()];
    const field = randomUUID();
    const own = randomUUID(); // a text of the first project, converted in the preview
    const task = randomUUID();
    const teamspace = randomUUID();
    const deletedPlace = randomUUID();
    const personal = randomUUID();
    const base = randomUUID();
    const table = randomUUID();
    const column = randomUUID(); // a select of the base table
    const entry = randomUUID();
    const line = randomUUID(); // of the history of the base
    const app = randomUUID();
    const [appView, appPage, appBlock] = [
      randomUUID(),
      "seite0000000",
      "block0000000",
    ];
    const group = randomUUID();
    const taskImport = randomUUID();
    const webhook = randomUUID();
    const baseWebhook = randomUUID();
    const template = randomUUID();
    const automation = randomUUID();
    const baseAutomation = randomUUID();
    const executedImport = randomUUID();
    const pageImport = randomUUID();
    const executedPageImport = randomUUID();
    const baseImport = randomUUID();
    const executedBaseImport = randomUUID();
    const parentPage = randomUUID();
    const usedFile = randomUUID();
    const board = randomUUID();
    const closed = randomUUID(); // a teamspace of others, with a page that is shared
    const sharedPage = randomUUID();
    const out = psqlSession(
      "postgres",
      projects
        .map(
          (id, i) =>
            `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${data[0]!.id}', 'P ${i}, ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
  SELECT '${id}', '${data[0]!.id}', '${ids.u}', id FROM app.role WHERE workspace_id IS NULL AND key = '${i === 0 ? "project_manager" : "project_editor"}';`,
        )
        .join("\n") +
        `INSERT INTO app.label (workspace_id, name, position, color) VALUES ('${data[0]!.id}', 'L', 1, 'red');
UPDATE app.project SET start_date = '2027-01-01', web_links = '[{"label": "L", "url": "https://example.com/"}]',
  status_id = (SELECT id FROM app.project_status WHERE workspace_id = '${data[0]!.id}' ORDER BY position LIMIT 1)
  WHERE id = '${projects[0]}';
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${data[0]!.id}', 'F', 'single_select');
INSERT INTO app.field_option (workspace_id, definition_id, name, position, color) VALUES ('${data[0]!.id}', '${field}', 'O', 1, 'red');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES ('${data[0]!.id}', '${projects[0]}', '${field}', 'task', 1);
BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title)
    VALUES ('${parentPage}', '${data[0]!.id}', '${projects[0]}', 1, 'D')
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, E'# A\\n\\n# B\\n\\n# C' FROM added;
WITH added AS (
  INSERT INTO app.file (id, workspace_id, project_id, name) VALUES ('${usedFile}', '${data[0]!.id}', '${projects[0]}', 'A.txt') RETURNING id, workspace_id, name)
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'application/octet-stream', 0, repeat('0', 64), '00/00/' || repeat('0', 32) FROM added;
COMMIT;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${projects[0]}', '${data[0]!.id}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${data[0]!.id}', 'T', (SELECT id FROM app.task_status WHERE workspace_id = '${data[0]!.id}' LIMIT 1) FROM assigned;
INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id)
  SELECT '${task}', workspace_id, project_id, id FROM app.file WHERE project_id = '${projects[0]}';
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES ('${own}', '${data[0]!.id}', '${projects[0]}', 'E', 'text');
INSERT INTO app.field_value (workspace_id, task_id, definition_id, type, text_value) VALUES ('${data[0]!.id}', '${task}', '${own}', 'text', 'x');
INSERT INTO app.field_definition (workspace_id, project_id, name, type, deleted_at) VALUES ('${data[0]!.id}', '${projects[0]}', 'D', 'text', now());
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${data[0]!.id}', 'W, ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${teamspace}', '${data[0]!.id}', 'teamspace', '${ids.u}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager';
INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${personal}', '${data[0]!.id}', '${ids.u}');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${data[0]!.id}', 'B, ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${base}', '${data[0]!.id}', 'base', '${ids.u}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager';
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${data[0]!.id}', '${base}', 'T', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES ('${column}', '${data[0]!.id}', '${base}', '${table}', 'S', 'single_select', 1);
INSERT INTO app.base_field_option (workspace_id, base_id, table_id, field_id, name, color, position) VALUES ('${data[0]!.id}', '${base}', '${table}', '${column}', 'O', 'red', 1);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  SELECT '${entry}', workspace_id, base_id, table_id, jsonb_build_object(field_id, id), 1 FROM app.base_field_option WHERE field_id = '${column}';
WITH added AS (
  INSERT INTO app.base_comment (entry_id, body) VALUES ('${entry}', 'K') RETURNING id, entry_id)
INSERT INTO app.notification (account_id, event, base_entry_id, base_comment_id) SELECT '${ids.u}', 'mention', entry_id, id FROM added;
WITH added AS (
  INSERT INTO app.base_field (workspace_id, base_id, table_id, name, type, position)
    VALUES ('${data[0]!.id}', '${base}', '${table}', 'F', 'formula', 3) RETURNING id, workspace_id, base_id, table_id)
INSERT INTO app.base_formula (field_id, workspace_id, base_id, table_id, source, result, stored, bases)
  SELECT id, workspace_id, base_id, table_id, '{#${column}}', '{"kind": "text"}', true, ARRAY[base_id] FROM added;
INSERT INTO app.base_formula_use (field_id, used_field_id)
  SELECT field_id, '${column}' FROM app.base_formula WHERE table_id = '${table}';
INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, file_id, position)
  SELECT workspace_id, base_id, id, '${usedFile}', 1 FROM app.base_entry WHERE id = '${entry}';
INSERT INTO app.base_entry_reference (entry_id, workspace_id, target_task_id) VALUES ('${entry}', '${data[0]!.id}', '${task}');
INSERT INTO app.base_history_line (id, workspace_id, base_id, table_id, kind, created_by, actor)
  VALUES ('${line}', '${data[0]!.id}', '${base}', '${table}', 'edit', '${ids.u}', '${ids.u} - -');
INSERT INTO app.base_history_part (line_id, operation_id, base_id, table_id, changes, created, changed, deleted, restored, fields)
  VALUES ('${line}', '${line}', '${base}', '${table}', 1, 0, 1, 0, 0, '{description}');
INSERT INTO app.base_history_change (entry_id, operation_id, line_id, table_id, kind, counted, before, after, changed_at)
  VALUES ('${entry}', '${line}', '${line}', '${table}', 'changed', true, '{}', '{"description": "A, B"}', now());
INSERT INTO app.base_app (id, workspace_id, base_id, name, position) VALUES ('${app}', '${data[0]!.id}', '${base}', 'A, 1', 1);
INSERT INTO app.base_app_draft (id, workspace_id, base_id, document)
  SELECT id, workspace_id, base_id, '{"version": 1, "pages": []}' FROM app.base_app WHERE id = '${app}';
INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown)
  SELECT a.id, a.workspace_id, a.base_id, n, v.document, v.views, jsonb_build_object('app', v.document, 'views', v.views)
    FROM app.base_app a, generate_series(1, 2) n,
         (VALUES ('${JSON.stringify({
           version: 1,
           pages: [
             {
               id: appPage,
               name: "L",
               kind: "list",
               tableId: table,
               blocks: [
                 {
                   ...{ id: appBlock, type: "view", viewId: appView },
                   ...{ x: 0, y: 0, w: 12, h: 1 },
                 },
               ],
             },
           ],
         })}'::jsonb, '${JSON.stringify({
           [appView]: {
             ...{ tableId: table, name: "V", presentation: "table" },
             options: { fields: [column], sort: [], summaries: {} },
           },
         })}'::jsonb)) v (document, views)
   WHERE a.id = '${app}';
INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, user_id, level) VALUES (gen_random_uuid(), '${data[0]!.id}', '${base}', '${app}', '${ids.u}', 'view');
INSERT INTO app.base_entry_with_trash (workspace_id, base_id, table_id, position, deleted_at) VALUES ('${data[0]!.id}', '${base}', '${table}', 2, now());
INSERT INTO app.base_view (workspace_id, base_id, table_id, created_by, name, presentation, options, position) VALUES ('${data[0]!.id}', '${base}', '${table}', '${ids.u}', 'V', 'table', '{}', 1);
WITH kinds (kind, target) AS (VALUES ('task', '${task}'::uuid), ('project', '${projects[0]}'), ('page', '${parentPage}')),
fields AS (
  INSERT INTO app.base_field (workspace_id, base_id, table_id, name, type, multiple, position)
    SELECT '${data[0]!.id}', '${base}', '${table}', kind, 'link', true, 2 FROM kinds RETURNING id, workspace_id, base_id, table_id, name),
links AS (
  INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_kind)
    SELECT id, workspace_id, base_id, table_id, name FROM fields)
INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_task_id, target_project_id, target_page_id, position, target_position)
  SELECT f.id, f.base_id, e.id, CASE kind WHEN 'task' THEN target END, CASE kind WHEN 'project' THEN target END,
         CASE kind WHEN 'page' THEN target END, 1, 1
    FROM fields f JOIN kinds k ON k.kind = f.name JOIN app.base_entry e ON e.table_id = f.table_id;
BEGIN;
WITH added AS (
  INSERT INTO app.page (workspace_id, place_id, position, title)
    SELECT '${data[0]!.id}', p.place, 1, 'D'
      FROM (VALUES ('${teamspace}'::uuid), ('${personal}'::uuid)) p (place)
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '' FROM added;
WITH added AS (
  INSERT INTO app.file (workspace_id, teamspace_id, name) VALUES ('${data[0]!.id}', '${teamspace}', 'B.txt') RETURNING id, workspace_id, name)
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'application/octet-stream', 0, repeat('0', 64), '11/11/' || repeat('1', 32) FROM added;
WITH added AS (
  INSERT INTO app.file (workspace_id, project_id, name) VALUES ('${data[0]!.id}', '${projects[0]}', 'F.txt') RETURNING id, workspace_id, name)
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'application/octet-stream', 0, repeat('0', 64), 'aa/aa/' || repeat('a', 32) FROM added;
WITH added AS (
  INSERT INTO app.file (workspace_id, personal_id, name) VALUES ('${data[0]!.id}', '${personal}', 'C.txt') RETURNING id, workspace_id, name)
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'application/octet-stream', 0, repeat('0', 64), '55/55/' || repeat('5', 32) FROM added;
WITH added AS (
  INSERT INTO app.file (workspace_id, base_id, name) VALUES ('${data[0]!.id}', '${base}', 'E.txt') RETURNING id, workspace_id, name)
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'application/octet-stream', 0, repeat('0', 64), '77/77/' || repeat('7', 32) FROM added;
COMMIT;
BEGIN;
WITH added AS (
  INSERT INTO app.file (workspace_id, project_id, teamspace_id, personal_id, base_id, name, deleted_at) VALUES
    ('${data[0]!.id}', '${projects[0]}', NULL, NULL, NULL, '2.txt', now()),
    ('${data[0]!.id}', NULL, '${teamspace}', NULL, NULL, '3.txt', now()),
    ('${data[0]!.id}', NULL, NULL, '${personal}', NULL, '4.txt', now()),
    ('${data[0]!.id}', NULL, NULL, NULL, '${base}', '8.txt', now()) RETURNING id, workspace_id, name)
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'application/octet-stream', 0, repeat('0', 64),
         repeat(left(name, 1), 2) || '/' || repeat(left(name, 1), 2) || '/' || repeat(left(name, 1), 32) FROM added;
COMMIT;
BEGIN;
WITH added AS (
  INSERT INTO app.page (workspace_id, place_id, position, title, deleted_at)
    SELECT '${data[0]!.id}', p.place, 2, 'G', now()
      FROM (VALUES ('${projects[0]}'::uuid), ('${teamspace}'::uuid), ('${personal}'::uuid)) p (place)
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '' FROM added;
COMMIT;
INSERT INTO app.board (workspace_id, place_id, name, deleted_at)
  SELECT '${data[0]!.id}', p.place, 'Z, 1', d.at
    FROM (VALUES ('${projects[0]}'::uuid), ('${teamspace}'::uuid), ('${personal}'::uuid)) p (place), (VALUES (NULL), (now())) d (at);
INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${board}', '${data[0]!.id}', '${projects[0]}', 'Z, 2');
INSERT INTO app.board_reference (board_id, workspace_id, element_id, target_teamspace_id)
  SELECT id, workspace_id, 'e', '${teamspace}' FROM app.board WHERE place_id = '${projects[0]}' AND name = 'Z, 1' AND deleted_at IS NULL;
INSERT INTO app.search_synonym (workspace_id, terms, keys) VALUES ('${data[0]!.id}', ARRAY['AGB', 'Bedingungen'], '{}');
INSERT INTO app.project_section (workspace_id, project_id, name, position) VALUES ('${data[0]!.id}', '${projects[0]}', 'S', 1);
INSERT INTO app.saved_view (workspace_id, project_id, created_by, name, presentation, options, position) VALUES ('${data[0]!.id}', '${projects[0]}', '${ids.u}', 'V', 'list', '{}', 1);
INSERT INTO app.workspace_view (workspace_id, created_by, kind, name, options, position) VALUES ('${data[0]!.id}', '${ids.u}', 'tasks', 'V', '{}', 1);
INSERT INTO app.project_list_view (workspace_id, created_by, name, presentation, options, position) VALUES ('${data[0]!.id}', '${ids.u}', 'V', 'table', '{}', 1);
WITH added AS (
  INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${task}', '${data[0]!.id}', 'K') RETURNING id, task_id)
INSERT INTO app.notification (account_id, event, task_id, comment_id) SELECT '${ids.u}', 'mention', task_id, id FROM added;
INSERT INTO app.notification (account_id, event, events, count, task_id, page_id, project_id, actor_id) VALUES
  ('${ids.u}', 'comment', '{status,comment}', 2, '${task}', NULL, NULL, '${ids.u}'),
  ('${ids.u}', 'page_change', '{page_change}', 1, NULL, '${parentPage}', NULL, '${ids.u}'),
  ('${ids.u}', 'new_task', '{new_task}', 3, NULL, NULL, '${projects[0]}', '${ids.u}');
INSERT INTO app.task_history (task_id, workspace_id, field) VALUES ('${task}', '${data[0]!.id}', 'created');
INSERT INTO app.task_import (id, workspace_id, project_id, created_by, created_by_token, source, format_version, task_count, comment_count, status)
  SELECT '${taskImport}', '${data[0]!.id}', '${projects[0]}', user_id, id, 'I', 1, 1, 0, 'previewed' FROM app.api_token WHERE token_hash = '${tok.u.hash}';
UPDATE app.task_import SET csv = '{"unmappedColumns": [], "missingOriginId": true, "skipped": [{"line": 2, "column": null, "name": null, "reason": "r"}, {"line": 3, "column": 1, "name": "T", "reason": "r"}, {"line": 4, "column": 1, "name": "T", "reason": "r"}]}' WHERE id = '${taskImport}';
INSERT INTO app.task_import_item (import_id, workspace_id, number, data, outcome, result)
  VALUES ('${taskImport}', '${data[0]!.id}', 1, '{"id": "1", "title": "V", "status": "Offen"}', 'new', '{"taskId": null}');
INSERT INTO app.task_import (id, workspace_id, project_id, created_by, created_by_token, source, format_version, task_count, comment_count, status, expires_at)
  SELECT '${executedImport}', '${data[0]!.id}', '${projects[0]}', user_id, id, 'I', 1, 2, 0, 'executed', NULL FROM app.api_token WHERE token_hash = '${tok.u.hash}';
INSERT INTO app.task_import_item (import_id, workspace_id, number, data, outcome, step, executed, problems, comparison) VALUES
  ('${executedImport}', '${data[0]!.id}', 1, '{"id": "1", "title": "V"}', 'new', 'done', 'created', '[]', '{"outcome": "missing", "taskId": null}'),
  ('${executedImport}', '${data[0]!.id}', 2, '{"id": "2", "title": "W"}', 'invalid', 'done', 'rejected', '[{"code": "cycle", "field": "parent", "message": null, "references": ["1"]}]', '{"outcome": "missing", "taskId": null}');
INSERT INTO app.page_import (id, workspace_id, place_id, created_by, created_by_token, source, status, page_count, file_count)
  SELECT p.id::uuid, '${data[0]!.id}', p.place::uuid, t.user_id, t.id, 'I', 'previewed', 1, 0
    FROM app.api_token t, (VALUES ('${pageImport}', '${projects[0]}'), ('${randomUUID()}', '${teamspace}')) p (id, place)
   WHERE t.token_hash = '${tok.u.hash}';
INSERT INTO app.page_import_item (import_id, workspace_id, number, kind, path, title, source_type, outcome, result)
  VALUES ('${pageImport}', '${data[0]!.id}', 1, 'page', 'a.md', 'A, B', 'Konzept', 'new', '{"objectId": null}');
INSERT INTO app.page_import (id, workspace_id, place_id, created_by, created_by_token, source, status, page_count, file_count, expires_at)
  SELECT '${executedPageImport}', '${data[0]!.id}', '${projects[0]}', user_id, id, 'J', 'executed', 1, 0, NULL FROM app.api_token WHERE token_hash = '${tok.u.hash}';
INSERT INTO app.page_import_item (import_id, workspace_id, number, kind, path, title, outcome, result, step, executed, problems, comparison)
  VALUES ('${executedPageImport}', '${data[0]!.id}', 1, 'page', 'a.md', 'A, B', 'invalid', '{"objectId": null}', 'done', 'rejected', '[{"code": "content_error", "field": null}]', '{"outcome": "missing", "changes": [], "openLinks": [], "openLinkCount": 0}');
INSERT INTO app.page_import_origin (workspace_id, place_id, source, kind, path, page_id, title)
  VALUES ('${data[0]!.id}', '${projects[0]}', 'J', 'page', 'weg.md', '${parentPage}', 'Weg');
INSERT INTO app.base_import (id, workspace_id, base_id, created_by, created_by_token, source, format, status, structure, entry_count, link_count, csv)
  SELECT '${baseImport}', '${data[0]!.id}', '${base}', user_id, id, 'I', 'csv', 'previewed',
         '{"base": {"name": "B"}, "persons": [], "files": [{"id": "D, E", "name": "D.txt"}], "ignored": [], "tables": [{"id": "csv", "name": "T, U", "entryCount": 1, "fields": [{"id": "N", "name": "N", "type": "text"}]}]}',
         1, 0, '{"skipped": [{"line": 2, "column": null, "name": null, "reason": "r"}, {"line": 3, "column": 1, "name": "T", "reason": "r"}, {"line": 4, "column": 1, "name": "T", "reason": "r"}]}'
    FROM app.api_token WHERE token_hash = '${tok.u.hash}';
INSERT INTO app.base_import_item (import_id, workspace_id, number, origin_table, origin_id, title, data, outcome, result)
  VALUES ('${baseImport}', '${data[0]!.id}', 1, 'csv', '1', 'A, B', '{"id": "1", "values": {"N": "A, B"}}', 'new', '{"entryId": null, "changes": [], "exceptions": []}');
INSERT INTO app.base_import (id, workspace_id, base_id, created_by, created_by_token, source, format, status, entry_count, link_count, expires_at)
  SELECT '${executedBaseImport}', '${data[0]!.id}', '${base}', user_id, id, 'J', 'qatlas-one-base', 'executed', 1, 0, NULL FROM app.api_token WHERE token_hash = '${tok.u.hash}';
INSERT INTO app.base_import_item (import_id, workspace_id, number, origin_table, origin_id, title, data, outcome, result, step, executed, problems, comparison)
  VALUES ('${executedBaseImport}', '${data[0]!.id}', 1, 'T', '1', 'A, B', '{"id": "1", "values": {}}', 'new', '{"entryId": null, "changes": [], "exceptions": []}',
    'done', 'rejected', '[{"code": "not_created", "field": null, "message": null, "references": []}]', '{"outcome": "missing", "entryId": null, "changes": [], "exceptions": []}');
INSERT INTO app.base_import_origin (workspace_id, base_id, source, kind, origin_table, origin_id, entry_id)
  SELECT workspace_id, base_id, 'J', 'entry', 'T', 'weg', id FROM app.base_entry WHERE base_id = '${base}' LIMIT 1;
INSERT INTO app.task_origin (workspace_id, project_id, source, origin_id, task_id) VALUES ('${data[0]!.id}', '${projects[0]}', 'I', '3', '${task}');
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES (gen_random_uuid(), '${projects[0]}', '${data[0]!.id}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, deleted_at)
  SELECT task_id, '${data[0]!.id}', 'G', (SELECT id FROM app.task_status WHERE workspace_id = '${data[0]!.id}' LIMIT 1), now() FROM assigned;
INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret, paused_at, pause_reason)
  VALUES ('${webhook}', '${data[0]!.id}', '${projects[0]}', '${ids.u}', 'https://example.com/', '{task.created}', 'x', now(), 'manual');
INSERT INTO app.webhook (id, workspace_id, base_id, account_id, url, events, table_ids, secret, paused_at, pause_reason)
  VALUES ('${baseWebhook}', '${data[0]!.id}', '${base}', '${ids.u}', 'https://example.com/', '{entry.created}', '{${table}}', 'x', now(), 'manual');
INSERT INTO app.webhook_delivery (webhook_id, workspace_id, event, status) VALUES
  ('${webhook}', '${data[0]!.id}', 'webhook.test', 'failed'), ('${baseWebhook}', '${data[0]!.id}', 'webhook.test', 'failed');
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS}, paused_at, pause_reason)
  VALUES ('${automation}', '${data[0]!.id}', '${projects[0]}', '${ids.u}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "notify", accountId: null } })}, now(), 'manual');
INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, finished_at)
  VALUES ('${automation}', '${data[0]!.id}', 'task', '${task}', 'day:2090-01-01', now(), 'done', now());
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS}, paused_at, pause_reason)
  VALUES ('${baseAutomation}', '${data[0]!.id}', '${base}', '${ids.u}', ${ruleValues({ trigger: { type: "entry.created", tableId: table }, action: { type: "notify", accountId: ids.u } })}, now(), 'manual');
INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, finished_at)
  VALUES ('${baseAutomation}', '${data[0]!.id}', 'base_entry', '${entry}', 'day:2090-01-01', now(), 'done', now());
INSERT INTO app.automation (id, workspace_id, place_id, account_id, draft, paused_at, pause_reason)
  SELECT gen_random_uuid(), '${data[0]!.id}', p.place::uuid, '${ids.u}', '{"version": 1, "steps": [], "connections": []}', now(), 'manual'
    FROM (VALUES ('${teamspace}'), ('${personal}')) p (place);
INSERT INTO app.automation (id, workspace_id, place_id, account_id, draft, paused_at, pause_reason, deleted_at)
  SELECT gen_random_uuid(), '${data[0]!.id}', p.place::uuid, '${ids.u}', '{"version": 1, "steps": [], "connections": []}', now(), 'manual', now()
    FROM (VALUES ('${projects[0]}'), ('${base}'), ('${teamspace}'), ('${personal}')) p (place);
INSERT INTO app.template (id, workspace_id, kind, name, format, source_id, with_subpages, created_by)
  VALUES ('${template}', '${data[0]!.id}', 'project', 'V, W', 1, '${projects[0]}', false, '${ids.u}');
INSERT INTO app.template_part (template_id, workspace_id, id, kind, position, title, format, details, content)
  VALUES ('${template}', '${data[0]!.id}', gen_random_uuid(), 'task', 1, 'T, U', 1, '{}', '{}');
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${data[0]!.id}', 'G');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${data[0]!.id}', '${ids.u}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  SELECT p.id, p.workspace_id, p.kind, '${group}', r.id FROM app.place p, app.role r
   WHERE p.id IN ('${projects[0]}', '${teamspace}', '${base}') AND r.workspace_id IS NULL AND r.key = 'project_viewer';
INSERT INTO app.object_link (workspace_id, source_page_id, target_task_id) VALUES ('${data[0]!.id}', '${parentPage}', '${task}');
INSERT INTO app.object_link (workspace_id, source_board_id, target_task_id) VALUES ('${data[0]!.id}', '${board}', '${task}');
INSERT INTO app.page_reference (page_id, workspace_id, block_id, target_project_id) VALUES ('${parentPage}', '${data[0]!.id}', 'b', '${projects[0]}');
INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id) VALUES ('${parentPage}', '${data[0]!.id}', 'f', '${usedFile}');
INSERT INTO app.symbol (workspace_id, project_id, page_id, icon, color) VALUES
  ('${data[0]!.id}', NULL, NULL, 'wine', NULL), ('${data[0]!.id}', '${projects[0]}', NULL, NULL, '#4a7fe0'), ('${data[0]!.id}', NULL, '${parentPage}', 'leaf', '#3f9b57');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${closed}', '${data[0]!.id}', 'Z, ${run}');
BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, parent_id, position, title)
    SELECT p.id::uuid, '${data[0]!.id}', '${closed}', p.parent::uuid, 1, 'S'
      FROM (VALUES ('${sharedPage}', NULL), ('${randomUUID()}', '${sharedPage}')) p (id, parent)
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '' FROM added;
WITH added AS (
  INSERT INTO app.file (workspace_id, teamspace_id, name) VALUES ('${data[0]!.id}', '${closed}', 'D.txt') RETURNING id, workspace_id, name),
version AS (
  INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
    SELECT id, workspace_id, 1, name, 'application/octet-stream', 0, repeat('0', 64), '66/66/' || repeat('6', 32) FROM added)
INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id)
  SELECT '${sharedPage}', workspace_id, 'f', id FROM added;
COMMIT;
INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id, subpages)
  SELECT gen_random_uuid(), '${sharedPage}', '${closed}', '${data[0]!.id}', '${ids.u}', id, true
    FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer';
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${deletedPlace}', '${data[0]!.id}', 'X, ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${deletedPlace}', '${data[0]!.id}', 'teamspace', '${ids.u}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager';
INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${deletedPlace}', '${data[0]!.id}', 'teamspace');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${data[0]!.id}', '${ids.other}', id FROM app.role WHERE workspace_id IS NULL AND key = 'owner';
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.other}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.other}', true);
INSERT INTO app.public_share (id, workspace_id, place_id, token)
  VALUES (gen_random_uuid(), '${data[0]!.id}', '${closed}', '${randomUUID()}');
INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id)
  SELECT 'gast-lists-${run}@qatlas-one.test', '${randomUUID()}', now() + interval '1 day', '${data[0]!.id}', id
    FROM app.role WHERE workspace_id IS NULL AND key = 'guest';`,
    );
    expect(out).not.toContain("ERROR");
    const channel = psql(
      "postgres",
      `SELECT id FROM app.chat_channel WHERE workspace_id = '${data[0]!.id}' AND is_general`,
    );
    const message = randomUUID();
    const conversation = randomUUID();
    const agent = randomUUID();
    const inChat = createApiTokenValue();
    const said = psqlSession(
      "postgres",
      `INSERT INTO app.chat_channel (id, workspace_id, kind) VALUES ('${conversation}', '${data[0]!.id}', 'direct');
INSERT INTO app.chat_direct_member (channel_id, workspace_id, user_id, other_id) VALUES
  ('${conversation}', '${data[0]!.id}', '${ids.u}', '${ids.other}'), ('${conversation}', '${data[0]!.id}', '${ids.other}', '${ids.u}');
INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body) VALUES (gen_random_uuid(), '${conversation}', 1, 1, '${ids.u}', 'E, F');
UPDATE app.chat_head SET last_position = 1, last_seq = 1 WHERE channel_id = '${conversation}';
INSERT INTO app.chat_channel (workspace_id, kind, name, created_by, deleted_at) VALUES ('${data[0]!.id}', 'private', 'K', '${ids.u}', now());
INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body) VALUES ('${message}', '${channel}', 1, 1, '${ids.u}', 'A, B');
INSERT INTO app.chat_thread (id, channel_id, last_position, replies, last_reply_at) VALUES ('${message}', '${channel}', 1, 1, now());
INSERT INTO app.chat_message (id, channel_id, thread_id, thread_position, seq, created_by, body) VALUES (gen_random_uuid(), '${channel}', '${message}', 1, 2, '${ids.u}', 'C, D');
INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id) VALUES ('${message}', '${ids.u}', '${channel}');
INSERT INTO app.chat_reaction (message_id, emoji, user_id, channel_id) VALUES ('${message}', '👍', '${ids.u}', '${channel}');
INSERT INTO app.chat_message_link (message_id, kind, target_id, channel_id, place, by_short_id) VALUES
  ('${message}', 'task', '${task}', '${channel}', 1, false), ('${message}', 'page', '${parentPage}', '${channel}', 2, false);
UPDATE app.chat_head SET last_position = 1, last_seq = 2 WHERE channel_id = '${channel}';
INSERT INTO app.agent (id, user_id, name) VALUES ('${agent}', '${ids.u}', 'Bote ${run}');
INSERT INTO app.api_token (user_id, agent_id, name, token_hash, prefix, chat_level)
  VALUES ('${ids.u}', '${agent}', 'Bote ${run}', '${inChat.hash}', '${inChat.displayPrefix}', 'read');
INSERT INTO app.chat_mentioned_agent (message_id, agent_id, channel_id) VALUES ('${message}', '${agent}', '${channel}');
INSERT INTO app.chat_inbox (agent_id, workspace_id, last_seq) VALUES ('${agent}', '${data[0]!.id}', 1);
INSERT INTO app.chat_inbox_entry (message_id, agent_id, workspace_id, channel_id, seq)
  VALUES ('${message}', '${agent}', '${data[0]!.id}', '${channel}', 1);`,
    );
    expect(said).not.toContain("ERROR");
    const auditLine = psql(
      "postgres",
      `SELECT line_id FROM app.audit_entry WHERE place_id = '${deletedPlace}' AND action = 'deleted'`,
    );
    const drawn = await fetch(
      new URL(`/api/v1/boards/${board}/elements`, baseUrl),
      {
        method: "POST",
        headers: {
          ...bearer(tok.u.token),
          "Idempotency-Key": randomUUID(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ add: [{ type: "text", text: "A, B" }] }),
      },
    );
    expect(drawn.status).toBe(200);
    const lists = Object.entries(doc.paths)
      .filter(
        ([path, item]) =>
          item.get &&
          "text/toon" in item.get.responses[200].content &&
          // Of the same kind, but no list.
          !/\/(summary|chart)$/.test(path),
      )
      .map(([path]) =>
        path
          .replace("{workspaceId}", data[0]!.id)
          .replace("{projectId}", projects[0]!)
          .replace("{fileId}", usedFile)
          .replace("{teamspaceId}", teamspace)
          .replace("{personalId}", personal)
          .replace("{baseId}", base)
          .replace("{tableId}", table)
          .replace("{entryId}", entry)
          .replace("{lineId}", path.includes("/audit-log/") ? auditLine : line)
          .replace("{appId}", app)
          .replace(
            "{fieldId}",
            path.includes("/bases/")
              ? column
              : path.endsWith("/conversion")
                ? own
                : field,
          )
          .replace("{taskId}", task)
          .replace(
            "{pageId}",
            path.startsWith("/api/v1/shared-pages/")
              ? sharedPage
              : path.startsWith("/api/v1/apps/")
                ? appPage
                : parentPage,
          )
          .replace("{templateId}", template)
          .replace("{blockId}", appBlock)
          .replace("{boardId}", board)
          .replace("{workflowId}", automation)
          .replace("{number}", "1")
          .replace("{groupId}", group)
          .replace("{accountId}", ids.u)
          .replace("{placeId}", projects[0]!)
          .replace("{channelId}", channel)
          .replace("{messageId}", message)
          .replace(
            "{webhookId}",
            path.includes("/bases/") ? baseWebhook : webhook,
          )
          .replace(
            "{automationId}",
            path.includes("/bases/") ? baseAutomation : automation,
          )
          .replace(
            "{importId}",
            path.startsWith("/api/v1/page-imports/")
              ? /\/(execution|absent-entries)$/.test(path)
                ? executedPageImport
                : pageImport
              : path.startsWith("/api/v1/base-imports/")
                ? /\/(execution|reconciliation|absent-entries)$/.test(path)
                  ? executedBaseImport
                  : baseImport
                : /\/(execution|reconciliation|absent-tasks)$/.test(path)
                  ? executedImport
                  : taskImport,
          ),
      );
    const start = changeCursorAt(data[0]!.id, 0);
    const chatStart = chatCursor("changes", channel, 0);
    const threadStart = chatCursor("changes", message, 0);
    expect(lists).toContain("/api/v1/workspaces");
    expect(lists).toContain(`/api/v1/workspaces/${data[0]!.id}/tasks`);
    for (const path of lists) {
      forgetRequests();
      // Access to apps and deleted places are only for a person, and the tokens here lack the right for webhooks and,
      // but for the one of an agent, the level for the chat.
      const who: Record<string, string> =
        /\/webhooks|\/access$|\/trash\/places$|\/chat-(channels|conversations|threads|messages)/.test(
          path,
        )
          ? { Cookie: cookies.u }
          : // The files of all places that may go are only for an owner, who has the second factor here that the
            // overview of access and the audit log need.
            bearer(
              /\/workspaces\/[^/]+\/(file-cleanup$|access\/|audit-log)/.test(
                path,
              )
                ? tok.other.token
                : path.endsWith("/chat-inbox")
                  ? inChat.token
                  : tok.u.token,
            );
      // Versions and the pages of an import are told apart by their number, mapped values by their name.
      const key =
        /\/versions$|\/(page|base)-imports\/.+\/(preview|execution)$/.test(path)
          ? "number"
          : /\/history\/.+\/entries$|\/entries\/.+\/history$/.test(path)
            ? "operationId"
            : path.endsWith("/absent-entries")
              ? path.includes("/base-imports/")
                ? "entryId"
                : "objectId"
              : path.endsWith("/mapping")
                ? "source"
                : path.endsWith("/skipped-rows")
                  ? "line"
                  : "id";
      for (const list of ["limit=2", `fields=${key}`]) {
        // The changes have no entries without a position.
        const query = path.endsWith("/changes")
          ? `${list}&after=${path.endsWith("/messages/changes") ? chatStart : path.endsWith("/replies/changes") ? threadStart : start}`
          : path.endsWith("/conversion")
            ? `${list}&type=number`
            : path.endsWith("/files/search")
              ? `${list}&name=.`
              : path.endsWith("/file-cleanup")
                ? `${list}&list=unused`
                : list;
        const json = await page(`${path}?${query}`, undefined, who);
        expect(json.data, path).not.toHaveLength(0);
        const byFormat = await get(`${path}?${query}&format=toon`, who);
        expect(byFormat.status, path).toBe(200);
        expect(byFormat.headers.get("content-type")).toContain("text/toon");
        expect(byFormat.headers.get("cache-control")).toBe("no-store");
        // The cursor of the changes and of the inbox is another one each time.
        const decoded = decode(await byFormat.text());
        // The entries of a table of a base have a TOON form of their own.
        expect(
          /\/tables\/[^/]+\/entries$/.test(path)
            ? expandEntries(decoded)
            : decoded,
        ).toEqual(
          /\/(changes|chat-inbox)$/.test(path)
            ? { ...json, nextCursor: expect.any(String) }
            : /\/(messages|replies)$/.test(path)
              ? { ...json, changesCursor: expect.any(String) }
              : json,
        );
      }
    }
    // Values by field are nested, and a summary has no page.
    for (const path of [
      `entries?fields=name,values.${column}`,
      `entries/summary?groupBy=values.${column}`,
    ]) {
      forgetRequests();
      const url = `/api/v1/bases/${base}/tables/${table}/${path}`;
      const json = await page(url);
      const toon = await get(`${url}&format=toon`, bearer(tok.u.token));
      expect(toon.headers.get("content-type")).toContain("text/toon");
      const decoded = decode(await toon.text());
      expect(
        path.startsWith("entries?") ? expandEntries(decoded) : decoded,
        path,
      ).toEqual(json);
      expectMatches(
        responseSchema(
          `/api/v1/bases/{baseId}/tables/{tableId}/${path.split("?")[0]}`,
        ),
        json,
        path,
      );
    }
    // The details of a project are nested, and no core fields.
    forgetRequests();
    const details = `/api/v1/workspaces/${data[0]!.id}/projects?fields=id,statusId,lead,startDate,targetDate,color,description,webLinks,progress`;
    const described = await get(`${details}&format=toon`, bearer(tok.u.token));
    expect(decode(await described.text())).toEqual(await page(details));
    const first = await page("/api/v1/workspaces?limit=2");
    const next = `/api/v1/workspaces?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`;
    const byAccept = await get(next, {
      ...bearer(tok.u.token),
      Accept: "text/toon",
    });
    expect(decode(await byAccept.text())).toEqual(await page(next));
  });

  it("answers 400 for an unknown format and keeps errors JSON", async () => {
    for (const [query, field] of [
      ["format=xml", "format"],
      ["format=toon&limit=0", "limit"],
    ] as const) {
      const response = await get(`/api/v1/workspaces?${query}`, {
        ...bearer(tok.u.token),
        Accept: "text/toon",
      });
      expect(response.status, query).toBe(400);
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      expect((await response.json()).error.field).toBe(field);
    }
  });
});

describe("GET /api/v1/openapi.json", () => {
  it("needs authentication like the rest", async () => {
    const response = await get("/api/v1/openapi.json");
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("unauthenticated");
  });

  it("describes both endpoints and matches their actual answers", async () => {
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(["/api/v1/me", "/api/v1/workspaces"]),
    );
    const me = await (await get("/api/v1/me", bearer(tok.u.token))).json();
    expectMatches(responseSchema("/api/v1/me"), me, "me");
    for (const query of [
      "",
      "?fields=id",
      "?fields=id,name,canManageMembers&limit=2",
      "?limit=1",
    ]) {
      const result = await page(`/api/v1/workspaces${query}`);
      expectMatches(
        responseSchema("/api/v1/workspaces"),
        result,
        `workspaces${query}`,
      );
    }
    const unauthorized = await get("/api/v1/me");
    expectMatches(
      doc.components.schemas.Error,
      await unauthorized.json(),
      "401",
    );
  });
});

describe("limit per token", () => {
  it("answers 429 with Retry-After over the limit, for that token only", async () => {
    const statuses: number[] = [];
    let limited: Response | undefined;
    for (let batch = 0; batch < 3; batch++) {
      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          get("/api/v1/me", bearer(tok.lim.token)),
        ),
      );
      for (const response of responses) {
        statuses.push(response.status);
        if (response.status === 429) limited ??= response;
      }
    }
    // It fills up again meanwhile, by one in three seconds.
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThanOrEqual(20);
    expect(limited).toBeDefined();
    const retryAfter = Number(limited!.headers.get("retry-after"));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(3);
    expect(limited!.headers.get("cache-control")).toBe("no-store");
    const body = await limited!.json();
    expect(body.error.code).toBe("rate_limited");
    expectMatches(doc.components.schemas.Error, body, "429");

    // Another token, also of another account, is not affected.
    expect((await get("/api/v1/me", bearer(tok.other.token))).status).toBe(200);
  });
});

describe("token page", () => {
  const tokenCount = () =>
    Number(
      psql(
        "postgres",
        `SELECT count(*) FROM app.api_token WHERE user_id = '${ids.ui}'`,
      ),
    );

  /** Calls an action of the page like its scripts do. */
  async function callPage(
    name: string,
    body: FormData | string,
    headers: Record<string, string>,
  ): Promise<string> {
    const response = await fetch(new URL("/konto/tokens", baseUrl), {
      method: "POST",
      headers: {
        Origin: origin,
        "Next-Action": idOf(name),
        Accept: "text/x-component",
        ...(typeof body === "string"
          ? { "Content-Type": "text/plain;charset=UTF-8" }
          : {}),
        ...headers,
      },
      body,
      redirect: "manual",
    });
    expect(response.status).toBe(200);
    return response.text();
  }
  function create(name: string, headers: Record<string, string>) {
    const body = new FormData();
    body.append("_1_name", name);
    body.append("_1_scope", "all");
    for (const [field, value] of LEVEL_FIELDS)
      body.append(`_1_${field}`, value);
    body.append("0", '[null,"$K1"]');
    return callPage("createTokenAction", body, headers);
  }
  const revoke = (tokenId: string, headers: Record<string, string>) =>
    callPage("revokeTokenAction", JSON.stringify([tokenId]), headers);

  const pageHtml = async () =>
    (await get("/konto/tokens", { Cookie: cookies.ui })).text();

  it("needs a session", async () => {
    const response = await get("/konto/tokens");
    expect(response.status).toBeGreaterThanOrEqual(300);
    expect(response.status).toBeLessThan(400);
    expect(response.headers.get("location")).toContain("/anmelden");
  });

  it("refuses to create or revoke a token with a token, even with a cookie", async () => {
    const both = { Cookie: cookies.ui, ...bearer(tok.ui.token) };
    const before = tokenCount();
    const text = await create("by token", both);
    expect(text).not.toMatch(/bkt_[A-Za-z0-9_-]{43}/);
    expect(text).toContain("nicht mit einem Token");
    expect(tokenCount()).toBe(before);

    const tokenId = psql(
      "postgres",
      `SELECT id FROM app.api_token WHERE token_hash = '${tok.ui.hash}'`,
    );
    expect(await revoke(tokenId, both)).toContain("nicht mit einem Token");
    expect((await get("/api/v1/me", bearer(tok.ui.token))).status).toBe(200);
  });

  it("creates a token, shows it once, works with it and revokes it", async () => {
    const created = await create(`Agent ${run}`, { Cookie: cookies.ui });
    const shown = created.match(/bkt_[A-Za-z0-9_-]{43}/g);
    expect(shown).toHaveLength(1);
    const token = shown![0]!;

    const me = await get("/api/v1/me", bearer(token));
    expect(me.status).toBe(200);
    expect((await me.json()).id).toBe(ids.ui);

    // Stored as hash and display prefix only.
    const row = psql(
      "postgres",
      `SELECT name || '|' || prefix || '|' || (token_hash <> '${token}') FROM app.api_token WHERE user_id = '${ids.ui}' AND name = 'Agent ${run}'`,
    );
    expect(row).toBe(`Agent ${run}|${token.slice(0, 10)}|true`);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.api_token WHERE row_to_json(api_token)::text LIKE '%${token}%'`,
      ),
    ).toBe("0");

    // Later page views list it by prefix, never in full.
    const listed = await pageHtml();
    expect(listed).toContain(`Agent ${run}`);
    expect(listed).toContain(token.slice(0, 10));
    expect(listed).not.toContain(token);

    const tokenId = psql(
      "postgres",
      `SELECT id FROM app.api_token WHERE user_id = '${ids.ui}' AND name = 'Agent ${run}'`,
    );
    expect(await revoke(tokenId, { Cookie: cookies.ui })).toContain(
      "Das Token ist widerrufen.",
    );
    const after = await get("/api/v1/me", bearer(token));
    expect(after.status).toBe(401);
    expect((await after.json()).error.code).toBe("unauthenticated");

    // The plain token never reached the app logs.
    expect(compose(["logs", "--no-color", "app"])).not.toContain(token);
  });
});
