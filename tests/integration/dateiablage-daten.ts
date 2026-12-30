import { randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Accounts, places and calls for the tests of folders, files and their trash, against the running
// stack. Most files are rows without a content, only the uploads are real.
export const run = randomBytes(4).toString("hex");
export const names = [
  "manager", // manages every place of the workspace under test
  "editor", // edits both projects and the teamspace, does not see the hidden one
  "writer", // edits the first project alone
  "viewer", // reads the first project alone
  "reader", // reads the teamspace alone
  "outsider", // manages a project of another workspace
  "stranger", // account without any workspace
] as const;
export type Name = (typeof names)[number];
export const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
export const ids = byName(() => randomUUID());
export const tokens = byName(() => createApiTokenValue());
export const ws = { own: randomUUID(), other: randomUUID() };
export const project = randomUUID();
export const second = randomUUID();
export const teamspace = randomUUID();
export const hidden = randomUUID();
export const archived = randomUUID();
export const foreign = randomUUID();
export const userList = names.map((n) => `'${ids[n]}'`).join(",");
export const sql = (text: string) => psql("postgres", text);

export type Folder = {
  id: string;
  name: string;
  version: number;
  parentId: string | null;
  projectId: string | null;
  teamspaceId: string | null;
  path: { id: string; name: string }[];
};
export type Entry = {
  kind: string;
  id: string;
  name: string;
  [key: string]: unknown;
};
export type Page<T> = { data: T[]; nextCursor: string | null };
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export const call = (
  method: Method,
  path: string,
  who: Name = "editor",
  body?: object | string | ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
) => {
  const isRaw = typeof body === "string" || body instanceof ReadableStream;
  return fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(body && !isRaw && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: isRaw ? body : body && JSON.stringify(body),
    ...(body instanceof ReadableStream && { duplex: "half" }),
  } as RequestInit);
};
export async function ok<T>(answer: Promise<Response>, status = 200) {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as T;
}
export async function refused(
  answer: Promise<Response>,
  status: number,
  code?: string,
) {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  if (code) expect(body.error.code).toBe(code);
  return body.error as Record<string, unknown>;
}

export const key = () => {
  const k = randomBytes(16).toString("hex");
  return `${k.slice(0, 2)}/${k.slice(2, 4)}/${k}`;
};
/** A released file without content, or one that only `onlyFor` sees. */
export function file(
  name: string,
  {
    place = project,
    folder = null as string | null,
    versions = 1,
    onlyFor = null as Name | null,
    state = "",
  } = {},
): string {
  const id = randomUUID();
  const column = place === teamspace ? "teamspace_id" : "project_id";
  const by = `'${ids[onlyFor ?? "manager"]}'`;
  const found = state === "blocked" ? "now(), 'Eicar'" : "NULL, NULL";
  const out = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.file (id, workspace_id, ${column}, folder_id, name, version, only_for, created_by)
  VALUES ('${id}', '${ws.own}', '${place}', ${folder ? `'${folder}'` : "NULL"}, '${name}', ${versions}, ${onlyFor ? by : "NULL"}, ${by});
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, created_by, scan_tried_at, scanned_at, threat)
  VALUES ${Array.from({ length: versions }, (_, i) => `('${id}', '${ws.own}', ${i + 1}, '${name}', 'application/octet-stream', 5, repeat('0', 64), '${key()}', '${state || (onlyFor ? "pending" : "unscanned")}', ${by}, clock_timestamp(), ${found})`).join(",")};
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
export const placePath = (place: string) =>
  place === teamspace ? `teamspaces/${place}` : `projects/${place}`;
export const folder = (
  name: string,
  {
    place = project,
    parentId = undefined as string | undefined,
    who = undefined as Name | undefined,
  } = {},
) =>
  ok<Folder>(
    call("POST", `${placePath(place)}/file-folders`, who, { name, parentId }),
    201,
  );
/** Where a file is: its place and folder. */
export const whereIs = (fileId: string) =>
  sql(
    `SELECT place_id || ' ' || COALESCE(folder_id::text, 'top') FROM app.file WHERE id = '${fileId}'`,
  );
export const folderIs = (folderId: string) =>
  sql(
    `SELECT place_id || ' ' || COALESCE(parent_id::text, 'top') FROM app.file_folder WHERE id = '${folderId}'`,
  );
export const at = (place: string, folderId = "top") => `${place} ${folderId}`;
/** Others wait for ever here, so that filesScanned() would not end. */
export async function scanned(fileId: string) {
  const pending = await waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.file_version WHERE file_id = '${fileId}' AND scan_state = 'pending'`,
      ),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(pending).toBe("0");
}

export const entries = async (query: Record<string, string> = {}, who?: Name) =>
  ok<Page<Entry>>(
    call(
      "GET",
      `workspaces/${ws.own}/file-entries?${new URLSearchParams({ limit: "100", ...query })}`,
      who,
    ),
  );
export const listed = async (query?: Record<string, string>, who?: Name) =>
  (await entries(query, who)).data.map(({ id }) => id);

export type Moved = {
  files: number;
  folders: number;
  moved: {
    kind: string;
    id: string;
    from: {
      projectId: string | null;
      teamspaceId: string | null;
      folderId: string | null;
    };
  }[];
};
export const move = (body: object, who?: Name) =>
  call("POST", "files/move", who, body);
export type Preview = {
  files: number;
  folders: number;
  newReaders: { id: string }[];
  losesAccess: boolean;
  usages: { items: { id: string }[]; total: number; hidden: number };
};
export const preview = (body: object, who?: Name) =>
  call("POST", "files/move/preview", who, body);

export type Task = { id: string; version: number };
export const task = async (...projects: string[]) => {
  let made = await ok<Task>(
    call("POST", `projects/${projects[0]}/tasks`, "manager", {
      title: `Aufgabe ${run}`,
    }),
    201,
  );
  for (const other of projects.slice(1)) {
    made = await ok<Task>(
      call("PUT", `tasks/${made.id}/projects/${other}`, "manager", {
        version: made.version,
      }),
    );
  }
  return made;
};
export const attach = (to: Task, fileId: string, who: Name = "manager") =>
  ok<{ id: string }>(
    call("POST", `tasks/${to.id}/attachments`, who, { file: fileId }),
    201,
  );

export type Change = {
  type: string;
  id: string;
  kind: string;
  projectId: string | null;
  teamspaceId?: string;
};
export const cursorOf = async (who: Name) =>
  (await ok<Page<Change>>(call("GET", `workspaces/${ws.own}/changes`, who)))
    .nextCursor!;
export const since = async (cursor: string, who: Name) =>
  (
    await ok<Page<Change>>(
      call(
        "GET",
        `workspaces/${ws.own}/changes?limit=100&after=${cursor}`,
        who,
      ),
    )
  ).data
    .map(
      ({ type, kind, id, projectId, teamspaceId }) =>
        `${kind} ${type} ${id} ${projectId ?? teamspaceId}`,
    )
    .sort();

/** Statements of the runtime role for an account, without any effect. */
export const as = (who: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
${statement};
ROLLBACK;`,
  );

export function setUp() {
  const role = (name: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${name}')`;
  const member = (
    place: string,
    kind: string,
    n: Name,
    name: string,
    workspace = ws.own,
  ) => `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(name)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-ablage-${run}@qatlas-one.test', true, ${n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Ablage 1 ${run}'), ('${ws.other}', 'Ablage 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "stranger" && n !== "outsider")
    .map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`)
    .join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'A'), ('${second}', '${ws.own}', 'B'), ('${hidden}', '${ws.own}', 'Verborgen'),
  ('${archived}', '${ws.own}', 'Alt'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    ...[project, second, hidden, archived].map((it) =>
      member(it, "project", "manager", "project_manager"),
    ),
    member(teamspace, "teamspace", "manager", "project_manager"),
    ...[project, second, archived].map((it) =>
      member(it, "project", "editor", "project_editor"),
    ),
    member(teamspace, "teamspace", "editor", "project_editor"),
    member(project, "project", "writer", "project_editor"),
    member(project, "project", "viewer", "project_viewer"),
    member(teamspace, "teamspace", "reader", "project_viewer"),
    member(foreign, "project", "outsider", "project_manager", ws.other),
  ].join(",")};
UPDATE app.project SET archived_at = now() WHERE id = '${archived}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'ablage ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
}

export function tearDown() {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.project WHERE id = '${project}';
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || (SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}')
  || (SELECT count(*) FROM app.file_folder WHERE workspace_id = '${ws.own}');`,
  );
  // Also a project alone goes with its folders and the files in them.
  expect(out).not.toContain("ERROR");
  expect(out).toContain("left 00");
}
