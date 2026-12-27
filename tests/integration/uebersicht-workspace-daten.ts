import { randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { createStorageKey } from "@/lib/storage";
import { createApiTokenValue } from "@/lib/tokens/token";
import { psql, psqlSession } from "./stack";

// The workspace whose usage the tests read. Everything is made and removed with SQL. Sizes stand in the database
// alone, no content is stored for them.

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "viewer", // role with usage.view alone, in no place
  "partly", // the same role, viewer of the project
  "noTotp", // the same role without a second factor
  "anna", // anna, ben and cara do the work
  "ben",
  "cara",
  "guest",
  "outsider", // owner of the other workspace
  "instance", // instance admin without a membership
] as const;
export type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
export const ids = byName(() => randomUUID());
export const tokens = byName(() => ({
  id: randomUUID(),
  ...createApiTokenValue(),
}));
export const actor = (n: Name): Actor => ({ accountId: ids[n] });
export const ws = { own: randomUUID(), other: randomUUID() };
export const place = {
  project: randomUUID(),
  archived: randomUUID(),
  deleted: randomUUID(),
  teamspace: randomUUID(),
  base: randomUUID(),
  /** In the personal area of anna. */
  own: randomUUID(),
};
export const task = {
  first: randomUUID(),
  second: randomUUID(),
  /** Of anna alone at first. */
  own: randomUUID(),
};
export const page = { first: randomUUID(), second: randomUUID() };

export const sql = (text: string) => psql("postgres", text);
export const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out).not.toMatch(/ERROR|FATAL/);
  return out;
};
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
export const daysAgo = (days: number) => `now() - interval '${days} days'`;
export const area = (n: Name) =>
  `(SELECT id FROM app.personal WHERE owner_id = '${ids[n]}' AND workspace_id = '${ws.own}')`;

/** In one transaction as the account, or as its agent. */
export const by = (n: Name, statements: string, agent = false) => `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true), set_config('buketz.acting_token', '${agent ? tokens[n].id : ""}', true) \\g /dev/null
${statements}
COMMIT;`;

type Column = "project_id" | "teamspace_id" | "base_id" | "personal_id";
/** One version for each size. at: SQL for the id of the place. */
export const newFile = (
  column: Column,
  at: string,
  sizes: number[],
  { deleted = false, key = createStorageKey() } = {},
) => {
  const id = randomUUID();
  return `BEGIN;
INSERT INTO app.file (id, workspace_id, ${column}, name, version, deleted_at)
  VALUES ('${id}', '${ws.own}', ${at}, 'Datei.bin', ${sizes.length}, ${deleted ? "now()" : "NULL"});
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at) VALUES
  ${sizes.map((size, i) => `('${id}', '${ws.own}', ${i + 1}, 'Datei.bin', 'application/octet-stream', ${size}, repeat('0', 64), '${i === 0 ? key : createStorageKey()}', 'clean', now())`).join(",")};
COMMIT;`;
};

const newSymbol = (columns: string, values: string, bytes: number) =>
  `WITH s AS (INSERT INTO app.symbol (workspace_id${columns}) VALUES ('${ws.own}'${values}) RETURNING id)
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state)
  SELECT gen_random_uuid(), id, 'image/png', ${bytes}, repeat('0', 64), decode(repeat('00', ${bytes}), 'hex'), 'clean' FROM s;`;

/** The status is taken from the workspace, so that it is done when done is asked for. */
const statusOf = (category: string) =>
  `(SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = '${category}' ORDER BY position LIMIT 1)`;
export const newTask = (id: string, project: string, age: number) => `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id, created_at) VALUES ('${id}', '${project}', '${ws.own}', ${daysAgo(age)});
INSERT INTO app.task (id, workspace_id, title, status_id, created_at) VALUES ('${id}', '${ws.own}', 'Aufgabe', ${statusOf("open")}, ${daysAgo(age)});
COMMIT;`;
export const completes = (id: string, age: number) =>
  `UPDATE app.task SET status_id = ${statusOf("done")} WHERE id = '${id}';
INSERT INTO app.task_history (task_id, workspace_id, field, new_value, created_at)
  VALUES ('${id}', '${ws.own}', 'status', to_jsonb(${statusOf("done")}), ${daysAgo(age)});`;
export const comments = (id: string, age: number) =>
  `INSERT INTO app.task_comment (task_id, workspace_id, body, created_at) VALUES ('${id}', '${ws.own}', 'Text', ${daysAgo(age)});`;

export const newPage = (id: string, at: string, deleted = false) => `BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, deleted_at)
    SELECT '${id}', '${ws.own}', '${at}', 1 + (SELECT count(*) FROM app.page), 'Seite', id, ${deleted ? "now()" : "NULL"}
      FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;
COMMIT;`;
/** What the worker saves for a page that somebody has changed. */
export const edits = (id: string, n: Name, age: number) =>
  `WITH v AS (
  INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, reason, revision, format, blocks, created_at)
    SELECT p.id, p.workspace_id, (SELECT max(number) + 1 FROM app.page_version WHERE page_id = p.id), p.title, p.type_id, 'automatic', 1, 1, '[]', ${daysAgo(age)}
      FROM app.page p WHERE p.id = '${id}' RETURNING page_id, workspace_id, number)
INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, last_change_at)
  SELECT page_id, workspace_id, number, 1, '${ids[n]}', ${daysAgo(age)} FROM v;`;

/** Keeps the worker from this workspace while the statements run, which are not a transaction of their own. */
const alone = (statements: string) => `BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('workspace-usage:${ws.own}', 0)) \\g /dev/null
${statements}
COMMIT;`;
const REFRESH = `SELECT app.refresh_workspace_usage('${ws.own}') \\g /dev/null`;
/** As if an hour had gone by, or a week. */
export const calculate = (after: "hour" | "week") =>
  admin(
    alone(`UPDATE app.workspace_usage SET calculated_at = now() - interval '61 minutes'${
      after === "week" ? ", weekly_at = now() - interval '7 days'" : ""
    } WHERE workspace_id = '${ws.own}';
${REFRESH}`),
  );
/** What the worker does before its time. */
export const calculateAgain = () => admin(alone(REFRESH));

export function setUp(): void {
  const confirmed: Name[] = names.filter((n) => n !== "noTotp");
  const usage = randomUUID();
  const imported = randomUUID();
  const shared = createStorageKey();
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-uebersicht-${run}@buketz.test', true, ${confirmed.includes(n)})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${confirmed.map((n) => `('s', 'b', '${ids[n]}', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Übersicht 1 ${run}'), ('${ws.other}', 'Übersicht 2 ${run}');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, revoked_at) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'Agent', '${tokens[n].hash}', '${tokens[n].displayPrefix}', NULL)`).join(",")};
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES ('${usage}', '${ws.own}', 'nutzung', 'Nutzung', 'workspace');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${usage}', 'usage.view');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.owner}', ${role("owner")}), ('${ws.own}', '${ids.guest}', ${role("guest")}),
  ${(["viewer", "partly", "noTotp"] as const).map((n) => `('${ws.own}', '${ids[n]}', '${usage}')`).join(",")},
  ${(["anna", "ben", "cara"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${place.project}', '${ws.own}', 'Projekt', NULL), ('${place.archived}', '${ws.own}', 'Archiv', now()),
  ('${place.deleted}', '${ws.own}', 'Weg', NULL);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${place.teamspace}', '${ws.own}', 'Handbuch');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${place.base}', '${ws.own}', 'Lager');
INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${place.deleted}', '${ws.own}', 'project');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${place.project}', '${ws.own}', 'project', '${ids.partly}', ${role("project_viewer")});
${by("anna", `SELECT app.open_personal('${ws.own}') \\g /dev/null\nSELECT app.create_own_project('${ws.own}', '${place.own}', 'Eigenes') \\g /dev/null`)}
${by("ben", `SELECT app.open_personal('${ws.own}') \\g /dev/null`)}
${by("cara", `SELECT app.open_personal('${ws.own}') \\g /dev/null`)}
${newPage(page.first, place.teamspace)}
${newPage(page.second, place.project)}
${newPage(randomUUID(), place.teamspace, true)}
${newTask(task.first, place.project, 40)}
${newTask(task.second, place.project, 40)}
${newTask(task.own, place.own, 40)}
${newFile("project_id", `'${place.project}'`, [100, 200])}
${newFile("project_id", `'${place.project}'`, [40], { deleted: true })}
${newFile("project_id", `'${place.deleted}'`, [5000])}
${newFile("teamspace_id", `'${place.teamspace}'`, [1000], { key: shared })}
INSERT INTO app.page_import (id, workspace_id, place_id, created_by, source, expires_at) VALUES
  ('${imported}', '${ws.own}', '${place.teamspace}', '${ids.anna}', 'x', now() + interval '1 day');
INSERT INTO app.page_import_content (storage_key, import_id, workspace_id, path, size, sha256) VALUES
  ('${shared}', '${imported}', '${ws.own}', 'a', 1000, repeat('0', 64)),
  ('${createStorageKey()}', '${imported}', '${ws.own}', 'b', 70, repeat('0', 64));
WITH i AS (
  INSERT INTO app.base_import (workspace_id, base_id, created_by, format, expires_at)
    VALUES ('${ws.own}', '${place.base}', '${ids.anna}', 'buketz-base', now() + interval '1 day') RETURNING id)
INSERT INTO app.base_import_content (storage_key, import_id, workspace_id, size, sha256)
  SELECT '${createStorageKey()}', id, '${ws.own}', 500, repeat('0', 64) FROM i;
${newSymbol(", page_id", `, '${page.first}'`, 10)}
${newSymbol("", "", 7)}
${newFile("personal_id", area("anna"), [MB(150)])}
${newFile("project_id", `'${place.own}'`, [MB(60)], { deleted: true })}
${newFile("personal_id", area("ben"), [MB(90)])}`);
}
export const MB = (count: number) => count * 1024 * 1024;

export function tearDown(): void {
  const accounts = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
}
