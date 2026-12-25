import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FileUses } from "@/lib/files";
import {
  archived,
  file,
  hidden,
  ids,
  key,
  project,
  run,
  setUp,
  sql,
  tearDown,
  teamspace,
  ws,
  type Name,
} from "./dateiablage-daten";
import { psqlConnection, psqlSession } from "./stack";

// Files that may not be needed any more: what keeps one, wherever it stands, who learns what of it, and
// what a confirmation may delete. The operations run against the runtime role through psql-db.ts, the
// contract over HTTP and the storage are in dateien-aufraeumen-api.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const {
  deleteOldFileVersions,
  listDispensableFiles,
  noteFileOpened,
  QUIET_DAYS,
  trashDispensableFiles,
  writeFileOpens,
} = await import("@/lib/files");
const { withSharedTransaction } = await import("./psql-db");
// Besides the accounts of dateiablage-daten.ts.
const owner = randomUUID();
const loner = randomUUID(); // has a personal area
const area = randomUUID();
const ownArea = randomUUID(); // of the manager
const oldHidden = randomUUID(); // archived, only the owner sees it
const base = randomUUID();
const at = {
  task: randomUUID(),
  goneTask: randomUUID(),
  page: randomUUID(),
  gonePage: randomUUID(),
  hiddenPage: randomUUID(),
  goneHiddenPage: randomUUID(),
  oldPage: randomUUID(),
  oldHiddenPage: randomUUID(),
  personalPage: randomUUID(),
  ownPage: randomUUID(),
  freshPage: randomUUID(),
  board: randomUUID(),
  table: randomUUID(),
  field: randomUUID(),
  entry: randomUUID(),
  goneEntry: randomUUID(),
  app: randomUUID(),
  line: randomUUID(),
  import: randomUUID(),
  link: randomUUID(),
  guest: randomUUID(),
  definition: randomUUID(),
  formula: randomUUID(),
  button: randomUUID(),
};
const actors: Record<Name | "owner" | "loner", string> = {
  ...ids,
  owner,
  loner,
};
type Who = keyof typeof actors;
const as = (who: Who) => ({ accountId: actors[who] });
const W = `'${ws.own}'`;

function admin(text: string): string {
  const out = psqlSession("postgres", text);
  expect(out).not.toMatch(/ERROR|FATAL/);
  return out;
}

const inProject = { kind: "project", id: project } as const;
const list = async (
  which: "unused" | "archived" | "not_opened" | "old_versions",
  who: Who = "manager",
  scope: Parameters<typeof listDispensableFiles>[1] = inProject,
) => {
  const items = [];
  let after = null;
  let total;
  do {
    const part = await listDispensableFiles(as(who), scope, {
      list: which,
      limit: 20,
      after,
    });
    if (part.status !== "ok") throw new Error(part.status);
    items.push(...part.items);
    total ??= part.total;
    after = part.next;
  } while (after);
  return { items, total: total! };
};
const listed = async (...input: Parameters<typeof list>) =>
  (await list(...input)).items.map(({ id }) => id);
const clean = async (
  files: { id: string; usesState?: string | null }[],
  who: Who = "manager",
) => {
  const result = await trashDispensableFiles(as(who), files);
  if (result.status !== "ok") throw new Error(result.status);
  return result;
};
const isDeleted = (id: string) =>
  sql(`SELECT deleted_at IS NOT NULL FROM app.file WHERE id = '${id}'`) === "t";
/** What the manager is told once they try to delete a file without knowing. */
async function usesOf(
  id: string,
  who: Who = "manager",
): Promise<FileUses | undefined> {
  const { deleted, kept } = await clean([{ id }], who);
  expect(deleted).toEqual([]);
  expect(kept).toMatchObject([{ id, reason: "used" }]);
  expect(isDeleted(id)).toBe(false);
  return kept[0]!.uses;
}

const page = (id: string, place: string, title: string) => `
INSERT INTO app.page (id, workspace_id, place_id, title, type_id, position)
  SELECT '${id}', ${W}, '${place}', '${title}', t.id, random() * 1000 FROM app.page_type t WHERE t.workspace_id = ${W} LIMIT 1;
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM app.page WHERE id = '${id}';
INSERT INTO app.page_head (page_id, workspace_id) VALUES ('${id}', ${W}) ON CONFLICT DO NOTHING;`;
const task = (id: string) => `
INSERT INTO app.task (id, workspace_id, title, description, status_id, type_id)
  SELECT '${id}', ${W}, 'Aufgabe', '', s.id, t.id FROM app.task_status s, app.task_type t
   WHERE s.workspace_id = ${W} AND t.workspace_id = ${W} LIMIT 1;
INSERT INTO app.task_project (task_id, workspace_id, project_id) VALUES ('${id}', ${W}, '${project}');`;
const shows = (pageId: string) => (id: string) =>
  `INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id) VALUES ('${pageId}', ${W}, 'b${id.slice(0, 8)}', '${id}');`;
const role = (name: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${name}')`;

beforeAll(() => {
  setUp();
  admin(`BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ('${owner}', 'owner', 'owner-aufraeumen-${run}@buketz.test', true),
  ('${loner}', 'loner', 'loner-aufraeumen-${run}@buketz.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  (${W}, '${owner}', ${role("owner")}), (${W}, '${loner}', ${role("member")});
INSERT INTO app.personal (id, workspace_id, owner_id) VALUES
  ('${area}', ${W}, '${loner}'), ('${ownArea}', ${W}, '${ids.manager}');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${oldHidden}', ${W}, 'Verborgen alt');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', ${W}, 'Kunden');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', ${W}, 'base', '${ids.manager}', ${role("project_manager")});
-- What the manager of the project does not see.
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${hidden}', ${W}, 'project', '${owner}', ${role("project_manager")});
DELETE FROM app.place_member WHERE place_id = '${hidden}' AND user_id = '${ids.manager}';
UPDATE app.project SET archived_at = NULL WHERE id = '${archived}';
${page(at.page, project, "Plan")}
${page(at.gonePage, project, "Weg")}
${page(at.freshPage, project, "Frisch")}
${page(at.hiddenPage, hidden, "Heimlich")}
${page(at.goneHiddenPage, hidden, "Heimlich weg")}
${page(at.oldPage, archived, "Alt")}
${page(at.oldHiddenPage, oldHidden, "Heimlich alt")}
${page(at.personalPage, area, "Privat")}
${page(at.ownPage, ownArea, "Meins")}
UPDATE app.page SET deleted_at = now() WHERE id IN ('${at.gonePage}', '${at.goneHiddenPage}');
UPDATE app.project SET archived_at = now() WHERE id IN ('${archived}', '${oldHidden}');
${task(at.task)}
${task(at.goneTask)}
UPDATE app.task SET deleted_at = now() WHERE id = '${at.goneTask}';
INSERT INTO app.task_description_head (task_id, workspace_id, text) VALUES ('${at.task}', ${W}, '') ON CONFLICT DO NOTHING;
INSERT INTO app.page_content (page_id, workspace_id, revision, content) VALUES ('${at.page}', ${W}, 0, '{}');
INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${at.board}', ${W}, '${project}', 'Skizze');
INSERT INTO app.base_table_with_trash (id, workspace_id, base_id, name, position) VALUES ('${at.table}', ${W}, '${base}', 'T', 1);
INSERT INTO app.base_field_with_trash (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${at.field}', ${W}, '${base}', '${at.table}', 'Datei', 'file', 1),
    ('${at.formula}', ${W}, '${base}', '${at.table}', 'Formel', 'formula', 2), ('${at.button}', ${W}, '${base}', '${at.table}', 'Knopf', 'button', 3);
INSERT INTO app.base_entry_with_trash (id, workspace_id, base_id, table_id, doc, position) VALUES
  ('${at.entry}', ${W}, '${base}', '${at.table}', '{}', 1), ('${at.goneEntry}', ${W}, '${base}', '${at.table}', '{}', 2);
UPDATE app.base_entry_with_trash SET deleted_at = now() WHERE id = '${at.goneEntry}';
INSERT INTO app.base_history_line (id, workspace_id, base_id, table_id, kind, actor) VALUES ('${at.line}', ${W}, '${base}', '${at.table}', 'edit', 'x');
INSERT INTO app.base_app (id, workspace_id, base_id, name, icon, color, position) VALUES ('${at.app}', ${W}, '${base}', 'Portal', 'table', '#336699', 1);
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${at.definition}', ${W}, 'Verweis', 'text');
INSERT INTO app.page_import (id, workspace_id, place_id, created_by, source, status)
  VALUES ('${at.import}', ${W}, '${project}', '${ids.manager}', 'quelle', 'read');
INSERT INTO app.page_import_item (import_id, workspace_id, number, kind, path, title, step, executed)
  VALUES ('${at.import}', ${W}, 1, 'page', 'x', 'x', 'content', 'created');
INSERT INTO app.board_guest_link (id, workspace_id, place_id, board_id, secret_hash, may_draw, expires_at, created_by)
  VALUES ('${at.link}', ${W}, '${project}', '${at.board}', md5('${at.link}') || md5('a'), true, now() + interval '1 day', '${ids.manager}');
INSERT INTO app.board_guest (id, link_id, session_hash, name, expires_at)
  VALUES ('${at.guest}', '${at.link}', md5('${at.guest}') || md5('b'), 'Gast', now() + interval '1 day');
COMMIT;`);
});
afterAll(() => {
  tearDown();
  sql(`DELETE FROM app.auth_user WHERE id IN ('${owner}', '${loner}')`);
});

const TASK = { kind: "task", title: "Aufgabe" };
const PAGE = { kind: "page", title: "Plan", placeName: "A" };
const BOARD = { kind: "board", title: "Skizze" };
const ENTRY = { kind: "entry", placeName: "Kunden", tableId: at.table };
const APP = { kind: "app", title: "Portal" };
/** Where it is used, why that counts, the statement that makes it so, and the object that is named. */
const USED: [string, string, (id: string) => string, object | null][] = [
  [
    "attached to a task",
    "content",
    (id) =>
      `INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id) VALUES ('${at.task}', ${W}, '${project}', '${id}');`,
    TASK,
  ],
  [
    "attached to a task in the trash",
    "trash",
    (id) =>
      `INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id) VALUES ('${at.goneTask}', ${W}, '${project}', '${id}');`,
    null,
  ],
  [
    "linked in a description",
    "content",
    (id) =>
      `UPDATE app.task SET description = '[Plan](/workspaces/${ws.own}/projekte/${project}/dateien/${id.toUpperCase()})' WHERE id = '${at.task}';`,
    TASK,
  ],
  [
    "in a description that somebody is writing",
    "content",
    (id) =>
      `UPDATE app.task_description_head SET text = ':ref[Plan]{kind=file target=${id}}' WHERE task_id = '${at.task}';`,
    TASK,
  ],
  [
    "in an earlier description",
    "earlier_version",
    (id) =>
      `INSERT INTO app.task_version (task_id, workspace_id, number, title, description) VALUES ('${at.task}', ${W}, 1000, 'x', '::file[x]{file="${id}"}');`,
    TASK,
  ],
  [
    "in a comment on a task",
    "comment",
    (id) =>
      `INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${at.task}', ${W}, '/api/v1/files/${id}/content');`,
    TASK,
  ],
  [
    "in the value of a field of a task",
    "content",
    (id) =>
      `INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value) VALUES (${W}, '${at.definition}', 'text', '${at.task}', 'https://b.test/dateien/${id}');`,
    TASK,
  ],
  ["shown on a page", "content", shows(at.page), PAGE],
  ["shown on a page in the trash", "trash", shows(at.gonePage), null],
  [
    "linked on a page",
    "content",
    (id) =>
      `UPDATE app.page_content SET content = '{"href": "/workspaces/x/dateien/${id}"}' WHERE page_id = '${at.page}';`,
    PAGE,
  ],
  [
    "in an earlier version of a page",
    "earlier_version",
    (id) =>
      `INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, reason, revision, format, blocks)
         SELECT id, workspace_id, 1000, title, type_id, 'automatic', 1, 1, '{"file": "${id}"}' FROM app.page WHERE id = '${at.page}';`,
    PAGE,
  ],
  [
    "on a page whose last change the worker has not followed",
    "content",
    (id) =>
      `INSERT INTO app.page_content (page_id, workspace_id, revision, content) VALUES ('${at.freshPage}', ${W}, 0, '{}');
       INSERT INTO app.page_state (page_id, workspace_id, revision, format, state) VALUES ('${at.freshPage}', ${W}, 0, 1, '\\x00');
       UPDATE app.page_head SET revision = 1, state_revision = 0 WHERE page_id = '${at.freshPage}';
       INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks)
         VALUES ('${at.freshPage}', ${W}, 1, '\\x0001'::bytea || convert_to('${id}', 'UTF8') || '\\xff00'::bytea, '{}');`,
    { kind: "page", title: "Frisch" },
  ],
  [
    "shown on a board",
    "content",
    (id) =>
      `INSERT INTO app.board_file_usage (board_id, workspace_id, element_id, file_id, shows) VALUES ('${at.board}', ${W}, 'e', '${id}', true);`,
    BOARD,
  ],
  [
    "written on a board",
    "content",
    (id) =>
      `INSERT INTO app.board_content (board_id, workspace_id, revision, body) VALUES ('${at.board}', ${W}, 0, 'https://b.test/dateien/${id}');`,
    BOARD,
  ],
  [
    "in an earlier version of a board",
    "earlier_version",
    (id) =>
      `INSERT INTO app.board_version (board_id, workspace_id, number, board_name, background, grid_enabled, reason, revision, format, elements)
         VALUES ('${at.board}', ${W}, 1000, 'x', '#ffffff', false, 'automatic', 1, 1, '[{"fileId": "${id}"}]');`,
    BOARD,
  ],
  [
    "uploaded by a guest who may still put it on the board",
    "pending",
    (id) =>
      `INSERT INTO app.board_guest_file (file_id, workspace_id, board_id, guest_id, guest_name) VALUES ('${id}', ${W}, '${at.board}', '${at.guest}', 'Gast');`,
    null,
  ],
  [
    "removed by a guest who may take that back",
    "pending",
    (id) =>
      `INSERT INTO app.board_guest_removed_file (board_id, file_id, guest_id) VALUES ('${at.board}', '${id}', '${at.guest}');`,
    null,
  ],
  [
    "in a field of an entry",
    "content",
    (id) =>
      `INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, field_id, file_id, position) VALUES (${W}, '${base}', '${at.entry}', '${at.field}', '${id}', 1);`,
    ENTRY,
  ],
  [
    "attached to an entry in the trash",
    "trash",
    (id) =>
      `INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, file_id, position) VALUES (${W}, '${base}', '${at.goneEntry}', '${id}', 1);`,
    null,
  ],
  [
    "linked in a value of an entry",
    "content",
    (id) =>
      `UPDATE app.base_entry_with_trash SET doc = '{"${at.definition}": "/workspaces/x/dateien/${id}"}' WHERE id = '${at.entry}';`,
    ENTRY,
  ],
  [
    "in the description of an entry",
    "content",
    (id) =>
      `INSERT INTO app.base_entry_description (entry_id, workspace_id, base_id, text) VALUES ('${at.entry}', ${W}, '${base}', '::image[x]{file="${id}"}');`,
    ENTRY,
  ],
  [
    "in a comment on an entry",
    "comment",
    (id) =>
      `INSERT INTO app.base_comment (entry_id, base_id, workspace_id, body) VALUES ('${at.entry}', '${base}', ${W}, 'file=${id}');`,
    ENTRY,
  ],
  [
    "in a change of an entry that can be undone",
    "earlier_version",
    (id) =>
      `INSERT INTO app.base_history_change (entry_id, operation_id, line_id, table_id, kind, counted, before, after, changed_at)
         VALUES ('${at.entry}', gen_random_uuid(), '${at.line}', '${at.table}', 'changed', true, '{"files": ["${id}"]}', '{}', now());`,
    ENTRY,
  ],
  [
    "in the draft of an app",
    "content",
    (id) =>
      `INSERT INTO app.base_app_draft (id, workspace_id, base_id, document) VALUES ('${at.app}', ${W}, '${base}', '{"text": "/api/v1/files/${id}/content"}');`,
    APP,
  ],
  [
    "in the published version of an app",
    "content",
    (id) =>
      `INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown, shown_since)
         VALUES ('${at.app}', ${W}, '${base}', 1, '{"text": "/dateien/${id}"}', '{}', '{}', now());`,
    APP,
  ],
  [
    "in a version of an app that was published before",
    "earlier_version",
    (id) =>
      `INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown, shown_since) VALUES
         ('${at.app}', ${W}, '${base}', 2, '{"text": "/dateien/${id}"}', '{}', '{}', now()), ('${at.app}', ${W}, '${base}', 3, '{}', '{}', '{}', now());`,
    APP,
  ],
  [
    "needed by an import that is not done",
    "pending",
    (id) =>
      `INSERT INTO app.page_import_origin (workspace_id, place_id, source, kind, path, title, file_id) VALUES (${W}, '${project}', 'quelle', 'file', 'a', 'a', '${id}');`,
    null,
  ],
  [
    "brought by an import into a base that is not done",
    "pending",
    (id) => `WITH started AS (
        INSERT INTO app.base_import (workspace_id, base_id, created_by, source, format, status)
          VALUES (${W}, '${base}', '${ids.manager}', '${id}', 'buketz-base', 'executing') RETURNING id)
      INSERT INTO app.base_import_item (import_id, workspace_id, number, origin_table, origin_id, title, data)
        SELECT id, ${W}, 1, 't', 'e', 'x', '{}' FROM started;
      INSERT INTO app.base_import_origin (workspace_id, base_id, source, kind, origin_id, file_id) VALUES (${W}, '${base}', '${id}', 'file', 'f', '${id}');`,
    null,
  ],
  [
    "linked by a project",
    "content",
    (id) =>
      `UPDATE app.project SET web_links = '[{"url": "https://b.test/dateien/${id}"}]' WHERE id = '${project}';`,
    { kind: "project", title: "A" },
  ],
  [
    "in the description of a base",
    "content",
    (id) =>
      `UPDATE app.base SET description = '/dateien/${id}' WHERE id = '${base}';`,
    { kind: "base", title: "Kunden" },
  ],
  [
    "in a formula",
    "content",
    (id) =>
      `INSERT INTO app.base_formula_with_trash (field_id, workspace_id, base_id, table_id, source, stored, bases)
         VALUES ('${at.formula}', ${W}, '${base}', '${at.table}', '"/dateien/${id}"', true, '{${base}}');`,
    { kind: "base", title: "Kunden" },
  ],
  [
    "on a button of a table",
    "content",
    (id) =>
      `INSERT INTO app.base_button (field_id, workspace_id, base_id, table_id, label) VALUES ('${at.button}', ${W}, '${base}', '${at.table}', '/dateien/${id}');`,
    { kind: "base", title: "Kunden" },
  ],
  [
    "in a shared view of a table",
    "content",
    (id) =>
      `INSERT INTO app.base_view (workspace_id, base_id, table_id, shared, name, presentation, options, position)
         VALUES (${W}, '${base}', '${at.table}', true, 'V', 'table', '{"filter": "/dateien/${id}"}', 1);`,
    { kind: "base", title: "Kunden" },
  ],
  [
    "in how a page shows a table",
    "content",
    (id) =>
      `INSERT INTO app.base_page_view (workspace_id, base_id, table_id, page_id, presentation, options)
         VALUES (${W}, '${base}', '${at.table}', '${at.page}', 'table', '{"filter": "/dateien/${id}"}');`,
    PAGE,
  ],
  [
    "set by a rule",
    "content",
    (id) =>
      `INSERT INTO app.automation (workspace_id, place_id, account_id, trigger_type, action)
         VALUES (${W}, '${project}', '${ids.manager}', 'task.created', '{"type": "set_field", "field": "x", "value": "/dateien/${id}"}');`,
    { kind: "project", title: "A" },
  ],
];

describe("a file that something needs", () => {
  it("is looked up by its id for every text, however many files there are", () => {
    const plan = admin(`BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO app.file (id, workspace_id, project_id, name) SELECT gen_random_uuid(), ${W}, '${project}', 'viele' FROM generate_series(1, 5000);
EXPLAIN SELECT f.id FROM app.ids_in('x') AS i (id) JOIN app.file f ON f.id = i.id;
ROLLBACK;`);
    expect(plan).toContain("Index");
    expect(plan).not.toContain("Seq Scan on file");
  });

  it.each(USED)(
    "is not unused and stays when it is %s",
    async (_where, reason, use, named) => {
      const id = file("benutzt");
      expect(await listed("unused")).toContain(id);
      admin(use(id));
      expect(await listed("unused")).not.toContain(id);
      const uses = await usesOf(id);
      // The current description is a version as well.
      expect(uses!.reasons).toContain(reason);
      expect(uses).toMatchObject({ hidden: 0, more: 0 });
      expect(uses!.elsewhere).toBe(false);
      expect(uses!.items).toMatchObject(named ? [{ ...named, reason }] : []);
      expect(uses!.items).toHaveLength(named ? 1 : 0);
    },
  );

  it("tells without a place that the fields of the workspace link to it", async () => {
    const id = file("katalog");
    const field = randomUUID();
    admin(`INSERT INTO app.field_definition (id, workspace_id, name, type, description)
      VALUES ('${field}', ${W}, 'Katalog ${field}', 'text', 'Siehe /dateien/${id}');`);
    expect(await listed("unused")).not.toContain(id);
    expect(await usesOf(id)).toMatchObject({
      items: [],
      hidden: 0,
      elsewhere: true,
    });
    admin(`DELETE FROM app.field_definition WHERE id = '${field}';`);
    expect(await listed("unused")).toContain(id);
  });

  it("stays for a link on a board that whoever drew it may not follow", async () => {
    const id = file("verlinkt");
    const board = randomUUID();
    const follow = (revision: number, files: string[]) =>
      admin(`SELECT count(*) FROM app.follow_board_content('${board}', ${revision}, '',
        '{${files.map((_, n) => `e${n}`)}}', '{${files.map(() => "file")}}', '{${files}}');`);
    admin(`INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${board}', ${W}, '${project}', 'Links');
INSERT INTO app.board_change (board_id, workspace_id, revision, yjs_update, elements)
  VALUES ('${board}', ${W}, 1, convert_to('/dateien/${id}', 'UTF8'), '{e0}');
UPDATE app.board_head SET revision = 1 WHERE board_id = '${board}';`);
    follow(1, [id]);
    expect(
      sql(
        `SELECT count(*) FROM app.board_file_usage WHERE board_id = '${board}'`,
      ),
    ).toBe("0");
    expect(await listed("unused")).not.toContain(id);
    expect(await usesOf(id)).toMatchObject({
      reasons: ["content"],
      items: [{ kind: "board", title: "Links" }],
    });
    admin(`BEGIN; SELECT app.derive_file_mentions(); COMMIT;`);
    expect(await listed("unused")).not.toContain(id);
    admin(`UPDATE app.board_head SET revision = 2 WHERE board_id = '${board}';
INSERT INTO app.board_change (board_id, workspace_id, revision, yjs_update, elements) VALUES ('${board}', ${W}, 2, '\\x00', '{e0}');`);
    follow(2, []);
    expect(await listed("unused")).toContain(id);
    follow(2, [id]);
    admin(`DELETE FROM app.board WHERE id = '${board}';`);
    expect(
      sql(`SELECT count(*) FROM app.file_mention WHERE file_id = '${id}'`),
    ).toBe("0");
  });

  it("follows its texts when they change or go", async () => {
    const id = file("genannt");
    const [comment, other] = [randomUUID(), randomUUID()];
    admin(`INSERT INTO app.task_comment (id, task_id, workspace_id, body) VALUES
  ('${comment}', '${at.task}', ${W}, '${id}'), ('${other}', '${at.task}', ${W}, 'nichts');`);
    expect(await listed("unused")).not.toContain(id);
    admin(
      `UPDATE app.task_comment SET body = 'anders' WHERE id = '${comment}'; UPDATE app.task_comment SET body = '${id}' WHERE id = '${other}';`,
    );
    expect(await listed("unused")).not.toContain(id);
    admin(`DELETE FROM app.task_comment WHERE id = '${other}';`);
    expect(await listed("unused")).toContain(id);
  });

  it("is found again when everything is derived anew", () => {
    const [before, after] = admin(`BEGIN;
SELECT md5(string_agg(m::text, ',' ORDER BY m::text)) FROM app.file_mention m;
SELECT app.derive_file_mentions() \\g /dev/null
SELECT md5(string_agg(m::text, ',' ORDER BY m::text)) FROM app.file_mention m;
ROLLBACK;`)
      .trim()
      .split("\n");
    expect(before).toMatch(/^[0-9a-f]{32}$/);
    expect(after).toBe(before);
  });
});

describe("what the account does not see", () => {
  it("counts without being named", async () => {
    const [counted, untold, both] = [file("a"), file("b"), file("c")];
    admin(
      shows(at.hiddenPage)(counted) +
        shows(at.goneHiddenPage)(untold) +
        shows(at.hiddenPage)(both) +
        shows(at.page)(both),
    );
    const unused = await listed("unused");
    for (const id of [counted, untold, both]) expect(unused).not.toContain(id);
    expect(await usesOf(counted)).toMatchObject({
      reasons: [],
      items: [],
      hidden: 1,
      elsewhere: false,
    });
    expect(await usesOf(untold)).toMatchObject({
      reasons: [],
      items: [],
      hidden: 0,
      elsewhere: true,
    });
    const mixed = await usesOf(both);
    expect(mixed).toMatchObject({ items: [PAGE], hidden: 1 });
    expect(JSON.stringify(mixed)).not.toMatch(
      new RegExp(`Heimlich|Verborgen|${hidden}|${at.hiddenPage}`),
    );
    // The owner sees the place.
    expect(await usesOf(counted, "owner")).toMatchObject({
      items: [{ title: "Heimlich" }],
      hidden: 0,
    });
  });

  it("is not even hinted at when it is a personal area", async () => {
    const [unused, personal, own] = [file("frei"), file("frei"), file("frei")];
    admin(shows(at.personalPage)(personal) + shows(at.ownPage)(own));
    for (const who of ["manager", "owner"] as const) {
      const { items } = await list("unused", who);
      const [plain, used] = [unused, personal].map((id) => ({
        ...items.find((it) => it.id === id)!,
        id: "",
      }));
      expect(used).toEqual(plain);
    }
    // One's own counts and is named.
    expect(await listed("unused")).not.toContain(own);
    expect(await usesOf(own)).toMatchObject({ items: [{ title: "Meins" }] });
    expect(await listed("unused", "owner")).toContain(own);
  });
});

describe("what the account may not read in a place that it sees", () => {
  const NOTHING_NAMED = { reasons: [], items: [], hidden: 0, elsewhere: true };

  it("is not hinted at when it is a value that only a private project knows", async () => {
    const [free, others, own] = [file("frei"), file("frei"), file("frei")];
    const value = (owner: string, id: string) => {
      const [place, field] = [randomUUID(), randomUUID()];
      return `
INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', ${W}, 'Eigenes');
UPDATE app.place SET area_id = '${owner}' WHERE id = '${place}';
INSERT INTO app.task_project (task_id, workspace_id, project_id) VALUES ('${at.task}', ${W}, '${place}');
INSERT INTO app.field_definition (id, workspace_id, name, type, project_id) VALUES ('${field}', ${W}, 'Privat', 'text', '${place}');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES (${W}, '${place}', '${field}', 'task', 1);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value) VALUES (${W}, '${field}', 'text', '${at.task}', '/dateien/${id}');`;
    };
    admin(`BEGIN;${value(area, others)}${value(ownArea, own)}COMMIT;`);
    expect(
      sql(
        `SELECT string_agg(app.is_hidden_value(v)::text, ',') FROM app.field_value v WHERE v.text_value IN ('/dateien/${others}', '/dateien/${own}')`,
      ),
    ).toBe("true,true");
    const { items } = await list("unused");
    const [plain, used] = [free, others].map((id) => ({
      ...items.find((it) => it.id === id)!,
      id: "",
    }));
    expect(used).toEqual(plain);
    expect(items.map(({ id }) => id)).not.toContain(own);
    expect(await usesOf(own)).toMatchObject({
      reasons: ["content"],
      items: [TASK],
    });
  });

  it("is only told as something elsewhere when it is from before a move", async () => {
    const [ofPage, ofBoard] = [file("früher"), file("früher")];
    const [moved, drawn] = [randomUUID(), randomUUID()];
    admin(`BEGIN;
${page(moved, hidden, "Umgezogen")}
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, reason, revision, format, blocks)
  SELECT id, workspace_id, 1000, title, type_id, 'automatic', 1, 1, '{"file": "${ofPage}"}' FROM app.page WHERE id = '${moved}';
INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${drawn}', ${W}, '${hidden}', 'Umgezogen');
INSERT INTO app.board_version (board_id, workspace_id, number, board_name, background, grid_enabled, reason, revision, format, elements)
  VALUES ('${drawn}', ${W}, 1000, 'x', '#ffffff', false, 'automatic', 1, 1, '[{"fileId": "${ofBoard}"}]');
UPDATE app.page SET place_id = '${project}' WHERE id = '${moved}';
UPDATE app.board SET place_id = '${project}' WHERE id = '${drawn}';
COMMIT;`);
    for (const id of [ofPage, ofBoard]) {
      expect(await usesOf(id)).toMatchObject(NOTHING_NAMED);
      // Who sees the history of the first place.
      expect(await usesOf(id, "owner")).toMatchObject({
        reasons: ["earlier_version"],
        items: [{ title: "Umgezogen" }],
        elsewhere: false,
      });
    }
    // A version from after the move.
    admin(`INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, reason, revision, format, blocks)
  SELECT id, workspace_id, 1001, title, type_id, 'automatic', 1, 1, '{"file": "${ofPage}"}' FROM app.page WHERE id = '${moved}';`);
    expect(await usesOf(ofPage)).toMatchObject({
      items: [{ title: "Umgezogen", reason: "earlier_version" }],
      elsewhere: false,
    });
  });

  it("is only told as something elsewhere when it is a formula on a base it does not see", async () => {
    const id = file("Formel");
    const [other, field] = [randomUUID(), randomUUID()];
    admin(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${other}', ${W}, 'Fremd');
INSERT INTO app.base_field_with_trash (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${field}', ${W}, '${base}', '${at.table}', 'Formel 2', 'formula', 4);
INSERT INTO app.base_formula_with_trash (field_id, workspace_id, base_id, table_id, source, stored, bases)
  VALUES ('${field}', ${W}, '${base}', '${at.table}', '"${id}"', true, '{${base},${other}}');`);
    expect(await usesOf(id)).toMatchObject(NOTHING_NAMED);
  });
});

describe("the list of what only archived places need", () => {
  it("takes all uses into account, but tells nothing of a place the account does not see", async () => {
    const [seen, unseen, mixed, hiddenToo, trash] = Array.from(
      { length: 5 },
      () => file("alt"),
    ) as [string, string, string, string, string];
    admin(
      [seen, mixed, hiddenToo, trash].map(shows(at.oldPage)).join("") +
        shows(at.oldHiddenPage)(unseen) +
        shows(at.page)(mixed) +
        shows(at.hiddenPage)(hiddenToo) +
        shows(at.gonePage)(trash),
    );
    const { items } = await list("archived");
    const found = new Map(items.map((it) => [it.id, it.uses]));
    expect([...found.keys()]).toEqual([seen]);
    expect(found.get(seen)).toMatchObject({
      reasons: ["content"],
      items: [{ title: "Alt", placeName: "Alt" }],
    });
    // Whether the hidden place is archived makes no difference to anything the account is told.
    const before = await usesOf(unseen);
    expect(before).toMatchObject({ items: [], hidden: 1 });
    const archive = (value: string) =>
      sql(
        `UPDATE app.project SET archived_at = ${value} WHERE id = '${oldHidden}'`,
      );
    archive("NULL");
    expect(await usesOf(unseen)).toEqual(before);
    archive("now()");
  });
});

describe("a confirmation", () => {
  it("does not reach a file that has got a use since then", async () => {
    const [free, taken] = [file("frei"), file("vergeben")];
    const { items } = await list("unused");
    const shown = (id: string) => ({
      id,
      usesState: items.find((it) => it.id === id)!.uses.state,
    });
    admin(shows(at.page)(taken));
    const { deleted, kept } = await clean([shown(free), shown(taken)]);
    expect(deleted.map(({ id }) => id)).toEqual([free]);
    expect(kept).toMatchObject([{ id: taken, reason: "used" }]);
    expect([free, taken].map(isDeleted)).toEqual([true, false]);
  });

  it("waits for whoever is about to name the file", async () => {
    const id = file("im Kommen");
    const writer = psqlConnection("postgres");
    const held = new Promise<void>((resolve) =>
      writer.stdout!.on("data", (chunk) => {
        if (String(chunk).includes("geschrieben")) resolve();
      }),
    );
    const ended = new Promise((resolve) => writer.on("close", resolve));
    writer.stdin!.end(`BEGIN;
INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${at.task}', ${W}, 'file=${id}');
\\echo geschrieben
SELECT pg_sleep(2);
COMMIT;
`);
    await held;
    expect(await usesOf(id)).toMatchObject({ reasons: ["comment"] });
    await ended;
  });

  /** Runs statements of somebody else, and gives their output. */
  function meanwhile(statements: string) {
    const writer = psqlConnection("postgres");
    let out = "";
    let reached: () => void;
    const started = new Promise<void>((resolve) => (reached = resolve));
    writer.stdout!.on("data", (chunk) => {
      out += String(chunk);
      if (out.includes("gehalten")) reached();
    });
    const ended = new Promise<string>((resolve) =>
      writer.on("close", () => resolve(out)),
    );
    writer.stdin!.end(statements);
    return { started, ended };
  }
  const comments = (id: string) =>
    `INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${at.task}', ${W}, 'file=${id}');`;

  // The second as a call of the API, which has one transaction for all of its request.
  it.each([
    ["alone", <T>(work: () => Promise<T>) => work()],
    [
      "within a request",
      <T>(work: () => Promise<T>) => withSharedTransaction(as("manager"), work),
    ],
  ])(
    "gives way %s to who names the files in another order",
    async (_, call) => {
      const files = [file("eins"), file("zwei")].sort();
      const { started, ended } = meanwhile(`BEGIN;
${comments(files[1]!)}
\\echo gehalten
SELECT pg_sleep(1.5);
${comments(files[0]!)}
COMMIT;
`);
      await started;
      const { deleted, kept } = await call(() =>
        clean(files.map((id) => ({ id }))),
      );
      expect(await ended).not.toMatch(/ERROR/);
      expect(deleted).toEqual([]);
      expect(kept.map(({ reason }) => reason)).toEqual(["used", "used"]);
    },
  );

  it("does not fail a text that names a file which goes for good meanwhile", async () => {
    const [id, stays] = [file("gelöscht"), file("bleibt")];
    const { started, ended } = meanwhile(`BEGIN;
DELETE FROM app.file WHERE id = '${id}';
\\echo gehalten
SELECT pg_sleep(1);
COMMIT;
`);
    await started;
    admin(comments(`${id} ${stays}`));
    expect(await ended).not.toMatch(/ERROR/);
    expect(await usesOf(stays)).toMatchObject({ reasons: ["comment"] });
  });

  it("covers a used file only with the state that was seen", async () => {
    const id = file("bekannt");
    admin(shows(at.oldPage)(id));
    const { state } = (await list("archived")).items.find(
      (it) => it.id === id,
    )!.uses;
    expect(state).not.toBeNull();
    admin(shows(at.page)(id));
    const { deleted, kept } = await clean([{ id, usesState: state }]);
    expect(deleted).toEqual([]);
    expect(kept).toMatchObject([{ id, reason: "uses_changed" }]);
    const now = kept[0]!.uses!;
    expect(now.items.map(({ title }) => title).sort()).toEqual(["Alt", "Plan"]);
    expect((await clean([{ id, usesState: now.state }])).deleted).toMatchObject(
      [{ id, deletedBy: { account: { id: ids.manager } } }],
    );
    expect(isDeleted(id)).toBe(true);
    expect(
      sql(
        `SELECT kind FROM app.change WHERE object_type = 'file' AND object_id = '${id}' ORDER BY seq DESC LIMIT 1`,
      ),
    ).toBe("delete");
  });
});

describe("earlier versions", () => {
  it("go but for the current one, a later one and what an import still holds", async () => {
    const id = file("Versionen", { versions: 4 });
    const pending = key();
    admin(`INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, created_by)
  VALUES ('${id}', ${W}, 5, 'x', 'application/octet-stream', 5, repeat('0', 64), '${pending}', 'pending', '${ids.editor}');
INSERT INTO app.page_import_content (storage_key, import_id, workspace_id, path, size, sha256)
  SELECT storage_key, '${at.import}', workspace_id, 'v2', size, sha256 FROM app.file_version WHERE file_id = '${id}' AND number = 2;`);
    const keys = sql(
      `SELECT string_agg(storage_key, ',' ORDER BY number) FROM app.file_version WHERE file_id = '${id}' AND number IN (1, 3)`,
    ).split(",");
    const { items, total } = await list("old_versions");
    expect(items.find((it) => it.id === id)).toMatchObject({
      version: 4,
      // Not the one that the virus scan still holds back.
      size: 20,
      oldVersions: 2,
      oldSize: 10,
    });
    expect(total.files).toBe(items.length);
    expect(total.size).toBe(
      items.reduce((sum, { oldSize }) => sum + oldSize, 0),
    );

    // Somebody saw the third one as the current one: it stays.
    const result = await deleteOldFileVersions(as("manager"), [
      { id, version: 3 },
    ]);
    expect(result).toEqual({
      status: "ok",
      deleted: [{ id, versions: 1, size: 5 }],
      kept: [],
    });
    expect(
      await deleteOldFileVersions(as("manager"), [{ id, version: 100 }]),
    ).toMatchObject({ deleted: [{ id, versions: 1, size: 5 }] });
    expect(
      sql(
        `SELECT string_agg(number::text, ',' ORDER BY number) FROM app.file_version WHERE file_id = '${id}'`,
      ),
    ).toBe("2,4,5");
    const waiting = sql(
      `SELECT count(*) FROM app.file_removal WHERE storage_key IN ('${keys.join("','")}')`,
    );
    // The worker may have been there already.
    expect(Number(waiting)).toBeLessThanOrEqual(2);
    expect((await listed("old_versions")).includes(id)).toBe(false);
  });
});

describe("the lists", () => {
  it("leave out what the virus scan holds back", async () => {
    const [waiting, blocked] = [
      file("wartet", { onlyFor: "manager" }),
      file("gesperrt", { onlyFor: "manager", state: "blocked" }),
    ];
    const lists = ["unused", "old_versions"] as const;
    for (const which of lists) {
      const found = await listed(which);
      expect(found).not.toContain(waiting);
      expect(found).not.toContain(blocked);
    }
  });

  it("reach the places of the team for an owner, and one place for its manager", async () => {
    const [here, there, elsewhere] = [
      file("hier"),
      file("dort", { place: teamspace }),
      file("verborgen", { place: hidden }),
    ];
    const inArea = randomUUID();
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, personal_id, name) VALUES ('${inArea}', ${W}, '${area}', 'privat');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${inArea}', ${W}, 1, 'privat', 'application/octet-stream', 5, repeat('0', 64), '${key()}');
COMMIT;`);
    const workspace = { kind: "workspace", id: ws.own } as const;
    const all = await listed("unused", "owner", workspace);
    for (const id of [here, there, elsewhere]) expect(all).toContain(id);
    expect(all).not.toContain(inArea);
    const one = await listed("unused", "manager", inProject);
    expect(one).toContain(here);
    expect(one).not.toContain(there);
    expect(
      await listed("unused", "loner", { kind: "personal", id: area }),
    ).toEqual([inArea]);
  });

  it("answer nobody else", async () => {
    const id = file("nicht für alle", { versions: 2 });
    const ask = (who: Who, scope: Parameters<typeof list>[2]) =>
      listDispensableFiles(as(who), scope!, {
        list: "unused",
        limit: 5,
        after: null,
      });
    const places = {
      ofProject: inProject,
      ofWorkspace: { kind: "workspace", id: ws.own },
      ofArea: { kind: "personal", id: area },
    } as const;
    for (const [who, ofProject, ofWorkspace, ofArea] of [
      ["editor", "forbidden", "forbidden", "not_found"],
      ["viewer", "forbidden", "forbidden", "not_found"],
      ["loner", "not_found", "forbidden", "ok"],
      ["owner", "ok", "ok", "not_found"],
      ["outsider", "not_found", "not_found", "not_found"],
      ["stranger", "not_found", "not_found", "not_found"],
    ] as const) {
      const expected = { ofProject, ofWorkspace, ofArea };
      for (const [name, scope] of Object.entries(places)) {
        expect((await ask(who, scope)).status, `${who} ${name}`).toBe(
          expected[name as keyof typeof expected],
        );
      }
    }
    for (const who of [
      "editor",
      "viewer",
      "loner",
      "outsider",
      "stranger",
    ] as const) {
      const reason =
        who === "editor" || who === "viewer" ? "forbidden" : "not_found";
      expect(await clean([{ id }], who)).toEqual({
        status: "ok",
        deleted: [],
        kept: [{ id, reason }],
      });
      expect(
        await deleteOldFileVersions(as(who), [{ id, version: 2 }]),
      ).toEqual({ status: "ok", deleted: [], kept: [{ id, reason }] });
      // The functions of the database decide themselves, whoever calls them.
      const direct = (statement: string) =>
        psqlSession(
          "buketz_app",
          `BEGIN;
SELECT set_config('buketz.acting_account', '${actors[who]}', true) \\g /dev/null
${statement};
ROLLBACK;`,
        ).trim();
      expect(
        direct(`SELECT (SELECT count(*) FROM app.list_dispensable_files(NULL, '${project}', 'old_versions', 1, NULL, NULL, 9)),
  (SELECT count(*) FROM app.list_dispensable_files('${ws.own}', NULL, 'old_versions', 1, NULL, NULL, 9)),
  (SELECT count(*) FROM app.tell_file_uses(ARRAY['${id}']::uuid[], 9)),
  (SELECT count(*) FROM app.tell_file_opens(ARRAY['${id}']::uuid[]))`),
      ).toBe("0|0|0|0");
      expect(
        direct(`SELECT * FROM app.delete_old_file_versions('${id}', 2)`),
      ).toContain("may not delete versions");
      expect(
        direct(
          `SELECT app.count_file_opens(current_date, ARRAY['${id}']::uuid[], ARRAY[now()], ARRAY[1])`,
        ),
      ).toContain("only the worker does this");
      for (const hiddenAway of [
        "SELECT * FROM app.file_uses('{}')",
        "SELECT count(*) FROM app.file_mention",
        "SELECT count(*) FROM app.file_open",
      ]) {
        expect(direct(hiddenAway)).toContain("permission denied");
      }
    }
    expect(isDeleted(id)).toBe(false);
  });
});

describe("how often a file was opened", () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  const day = (days: number) => daysAgo(days).toISOString().slice(0, 10);
  const opensOf = async (id: string, who: Who = "manager", place = project) => {
    const { items } = await list("unused", who, { kind: "project", id: place });
    const { opens, lastOpenedOn } = items.find((it) => it.id === id)!;
    return [opens, lastOpenedOn];
  };

  it("is told without today", async () => {
    const id = file("geöffnet");
    noteFileOpened(id);
    await writeFileOpens();
    expect(await opensOf(id)).toEqual([0, null]);
    sql(`DELETE FROM app.file_open WHERE file_id = '${id}'`);
    for (const days of [3, 3, 1, 0]) noteFileOpened(id, daysAgo(days));
    await writeFileOpens();
    expect(await opensOf(id)).toEqual([3, day(1)]);
  });

  it("tells a new place nothing of the time before", async () => {
    const id = file("zieht um");
    noteFileOpened(id, daysAgo(5));
    await writeFileOpens();
    expect(await opensOf(id)).toEqual([1, day(5)]);
    const move = (to: string) =>
      admin(
        `UPDATE app.file SET project_id = '${to}' WHERE id = '${id}'; UPDATE app.object_departure SET left_at = now() - interval '4 days' WHERE file_id = '${id}' AND place_id <> '${to}';`,
      );
    move(archived);
    expect(await opensOf(id, "manager", archived)).toEqual([1, day(5)]);
    // Who does not see the history of the first place.
    sql(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
      VALUES ('${archived}', ${W}, 'project', '${loner}', ${role("project_manager")})`);
    expect(await opensOf(id, "loner", archived)).toEqual([0, null]);
    noteFileOpened(id, daysAgo(2));
    await writeFileOpens();
    expect(await opensOf(id, "loner", archived)).toEqual([1, day(2)]);
    expect(await opensOf(id, "manager", archived)).toEqual([2, day(2)]);
    // What had not been written before the move counts where the file was.
    noteFileOpened(id, daysAgo(6));
    await writeFileOpens();
    expect(await opensOf(id, "loner", archived)).toEqual([1, day(2)]);
  });

  it("tells the team nothing of the time when the project was a private one", async () => {
    const place = randomUUID();
    admin(`BEGIN;
INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', ${W}, 'Übergeben');
UPDATE app.place SET area_id = '${area}' WHERE id = '${place}';
COMMIT;`);
    const id = file("privat", { place });
    sql(
      `UPDATE app.file_version SET created_at = now() - interval '${QUIET_DAYS + 20} days' WHERE file_id = '${id}'`,
    );
    noteFileOpened(id, daysAgo(6));
    await writeFileOpens();
    expect(await opensOf(id, "loner", place)).toEqual([1, day(6)]);
    noteFileOpened(id, daysAgo(5));
    admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${loner}', true);
SELECT app.hand_over_projects('{${place}}', '{${owner}}', NULL, NULL);
COMMIT;
UPDATE app.place_handover SET at = now() - interval '4 days' WHERE place_id = '${place}';`);
    await writeFileOpens();
    expect(await opensOf(id, "owner", place)).toEqual([0, null]);
    // It still has not been forgotten.
    const since = sql("SELECT since FROM app.file_open_count");
    try {
      sql(
        `UPDATE app.file_open_count SET since = current_date - ${QUIET_DAYS + 1}`,
      );
      const quiet = () =>
        listed("not_opened", "owner", { kind: "project", id: place });
      expect(await quiet()).toEqual([]);
      // What somebody opened before does not show in the list later either.
      const handedOver = (days: number) =>
        admin(
          `UPDATE app.place_handover SET at = now() - interval '${days} days' WHERE place_id = '${place}'`,
        );
      handedOver(QUIET_DAYS + 5);
      expect(await quiet()).toEqual([id]);
      handedOver(4);
    } finally {
      sql(`UPDATE app.file_open_count SET since = '${since}'`);
    }
    noteFileOpened(id, daysAgo(2));
    await writeFileOpens();
    expect(await opensOf(id, "owner", place)).toEqual([1, day(2)]);
  });

  it("names those that nobody has opened for long, once that is known", async () => {
    const since = sql("SELECT since FROM app.file_open_count");
    const [quiet, opened, fresh, moved] = [
      file("still"),
      file("gefragt"),
      file("neu"),
      file("verschoben"),
    ];
    sql(`UPDATE app.file_version SET created_at = now() - interval '${QUIET_DAYS + 20} days'
      WHERE file_id IN ('${quiet}', '${opened}', '${moved}')`);
    noteFileOpened(opened, daysAgo(QUIET_DAYS - 1));
    noteFileOpened(quiet, daysAgo(QUIET_DAYS + 10));
    noteFileOpened(quiet);
    await writeFileOpens();
    sql(`UPDATE app.file SET project_id = '${archived}' WHERE id = '${moved}'`);
    sql(`UPDATE app.file SET project_id = '${project}' WHERE id = '${moved}'`);
    expect(await listed("not_opened")).toEqual([]);
    try {
      sql(
        `UPDATE app.file_open_count SET since = current_date - ${QUIET_DAYS + 1}`,
      );
      const { items } = await list("not_opened");
      expect(items.map(({ id }) => id)).toEqual([quiet]);
      expect(items[0]).toMatchObject({
        opens: 1,
        lastOpenedOn: day(QUIET_DAYS + 10),
      });
      expect([opened, fresh, moved]).toHaveLength(3);
    } finally {
      sql(`UPDATE app.file_open_count SET since = '${since}'`);
    }
  });
});
