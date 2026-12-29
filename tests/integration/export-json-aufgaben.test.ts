import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// The tasks in the export of a workspace. Everything is created and removed with SQL. What an
// account must not learn of is called "Verborgen" or "Gelöscht" throughout.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // sees every project
  "editor", // reads the open project, edits the one at the side
  "reader", // reads the open project
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const person = (n: Name) => ({ id: ids[n], name: `Name ${n}` });

const make = <K extends string>(...keys: K[]) =>
  Object.fromEntries(keys.map((key) => [key, randomUUID()])) as Record<
    K,
    string
  >;
const ws = randomUUID();
const project = make("open", "side", "hidden");
const section = make("open", "hidden");
const field = make("who", "old", "own", "hidden");
const page = make("open", "hidden");
const file = make("open", "hidden");
const label = randomUUID();
const task = make(
  "full", // in all three projects, with everything there is
  "near", // below the full one and blocks it, in the open project
  "above", // the hidden parent of the full one, blocks it too
  "below", // hidden below the full one and waits for it
  "trashed", // in the open project, related in the same ways
  "plain", // in the open project, with nothing
  "long", // more entries than any page holds
);
/** Together with the others more than one page. */
const MANY = 220;
const LONG = { comments: 120, history: 450, versions: 45 };

function admin(sql: string) {
  const out = psqlSession("postgres", sql);
  expect(out).not.toContain("ERROR");
}
const count = (sql: string) =>
  Number(psql("postgres", `SELECT count(*) FROM ${sql}`));

beforeAll(() => {
  const role = (level: string, key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;
  const at = (place: string, n: Name, key: string) =>
    `('${place}', '${ws}', 'project', '${ids[n]}', ${role("project", key)})`;
  /** What follows is stamped with this account, and with its token as an agent. */
  const actAs = (n: Name, agent = false) =>
    `SELECT set_config('buketz.acting_account', '${ids[n]}', false),
       set_config('buketz.acting_token', '${agent ? tokens[n].id : ""}', false);`;
  const addTask = (key: keyof typeof task, title: string, places: string[]) =>
    `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES
  ${places.map((place) => `('${task[key]}', '${place}', '${ws}')`).join(",")};
INSERT INTO app.task (id, workspace_id, title, description, status_id, created_by)
  SELECT '${task[key]}', '${ws}', '${title}', 'Alter Text', id, '${ids.editor}'
    FROM app.task_status WHERE workspace_id = '${ws}' ORDER BY position LIMIT 1;
COMMIT;`;
  const history = (
    entries: [
      field: string,
      oldValue: unknown,
      newValue: unknown,
      onlyIn?: string,
    ][],
  ) =>
    `INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value, project_id) VALUES
  ${entries
    .map(([name, ...values]) => {
      const [from, to] = values
        .slice(0, 2)
        .map((v) => (v === null ? "NULL" : `'${JSON.stringify(v)}'::jsonb`));
      return `('${task.full}', '${ws}', '${name}', ${from}, ${to}, ${values[2] ? `'${values[2]}'::uuid` : "NULL"})`;
    })
    .join(",")};`;

  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-json-aufgaben-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Export Aufgaben ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("workspace", n === "owner" ? "owner" : "member")})`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'Agent ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.open}', '${ws}', 'Offen'), ('${project.side}', '${ws}', 'Daneben'),
  ('${project.hidden}', '${ws}', 'Verborgenes Projekt');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${at(project.open, "editor", "project_viewer")}, ${at(project.side, "editor", "project_editor")},
  ${at(project.open, "reader", "project_viewer")};
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${section.open}', '${ws}', '${project.open}', 'Los', 1),
  ('${section.hidden}', '${ws}', '${project.hidden}', 'Verborgener Abschnitt', 1);
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${label}', '${ws}', 'Rot', 1, 'red');
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type, archived) VALUES
  ('${field.who}', '${ws}', NULL, 'Prüfer', 'person', false),
  ('${field.old}', '${ws}', NULL, 'Früher', 'number', true),
  ('${field.own}', '${ws}', '${project.open}', 'Eigenes', 'text', false),
  ('${field.hidden}', '${ws}', '${project.hidden}', 'Verborgenes Feld', 'text', false);

${actAs("editor")}
${addTask("full", "Voll", Object.values(project))}
${addTask("near", "Nah", [project.open])}
${addTask("above", "Verborgen darüber", [project.hidden])}
${addTask("below", "Verborgen darunter", [project.hidden])}
${addTask("trashed", "Gelöscht", [project.open])}
${addTask("plain", "Schlicht", [project.open])}
${addTask("long", "Lang", [project.open, project.side])}
UPDATE app.task_project SET section_id = '${section.open}', position = 1.5
 WHERE task_id = '${task.full}' AND project_id = '${project.open}';
UPDATE app.task_project SET section_id = '${section.hidden}'
 WHERE task_id = '${task.full}' AND project_id = '${project.hidden}';
UPDATE app.task
   SET type_id = (SELECT id FROM app.task_type WHERE workspace_id = '${ws}' ORDER BY position LIMIT 1),
       priority = 'high', milestone = true, assignee_id = '${ids.editor}', planned_date = '2026-01-02',
       deadline_at = '2026-03-04T10:00:00Z', deadline_time_zone = 'Europe/Berlin',
       created_by_token = '${tokens.editor.id}'
 WHERE id = '${task.full}';
-- The text of the log is ahead of the one in the row of the task.
INSERT INTO app.task_description_head (task_id, workspace_id, text) VALUES
  ('${task.full}', '${ws}', E'# Jetziger Text\\n"x"');
INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES ('${task.full}', '${label}', '${ws}');
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES
  ('${task.full}', '${task.above}', '${ws}'), ('${task.near}', '${task.full}', '${ws}'),
  ('${task.below}', '${task.full}', '${ws}'), ('${task.trashed}', '${task.full}', '${ws}');
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES
  ('${task.full}', '${task.near}', '${ws}'), ('${task.full}', '${task.above}', '${ws}'),
  ('${task.full}', '${task.trashed}', '${ws}'), ('${task.below}', '${task.full}', '${ws}');
INSERT INTO app.field_value (workspace_id, task_id, definition_id, type, account_id) VALUES
  ('${ws}', '${task.full}', '${field.who}', 'person', '${ids.reader}');
INSERT INTO app.field_value (workspace_id, task_id, definition_id, type, number_value) VALUES
  ('${ws}', '${task.full}', '${field.old}', 'number', 0);
INSERT INTO app.field_value (workspace_id, task_id, definition_id, type, text_value) VALUES
  ('${ws}', '${task.full}', '${field.own}', 'text', 'Eigener Wert'),
  ('${ws}', '${task.full}', '${field.hidden}', 'text', 'Verborgener Wert');

BEGIN;
INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
  SELECT p.id::uuid, '${ws}', p.place::uuid, 1, p.title, t.id
    FROM app.page_type t, (VALUES ('${page.open}', '${project.open}', 'Seite'),
                                  ('${page.hidden}', '${project.hidden}', 'Verborgene Seite')) p (id, place, title)
   WHERE t.workspace_id = '${ws}';
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM app.page WHERE workspace_id = '${ws}';
INSERT INTO app.file (id, workspace_id, project_id, name) VALUES
  ('${file.open}', '${ws}', '${project.open}', 'Plan.txt'),
  ('${file.hidden}', '${ws}', '${project.hidden}', 'Verborgene Datei.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'text/plain', 0, repeat('0', 64), '00/00/0000' || left(replace(id::text, '-', ''), 28)
    FROM app.file WHERE workspace_id = '${ws}';
COMMIT;
INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id)
  SELECT '${task.full}', workspace_id, project_id, id FROM app.file WHERE workspace_id = '${ws}';
INSERT INTO app.object_link (workspace_id, source_page_id, target_task_id) VALUES
  ('${ws}', '${page.open}', '${task.full}'), ('${ws}', '${page.hidden}', '${task.full}');
INSERT INTO app.task_reference (task_id, workspace_id, target_task_id, target_project_id) VALUES
  ('${task.full}', '${ws}', '${task.below}', NULL), ('${task.full}', '${ws}', '${task.trashed}', NULL),
  ('${task.full}', '${ws}', NULL, '${project.side}');

INSERT INTO app.task_comment (task_id, workspace_id, body, created_at) VALUES
  ('${task.full}', '${ws}', 'Erster', '2026-01-01T10:00:00Z'),
  ('${task.trashed}', '${ws}', 'Gelöschter Kommentar', '2026-01-01T10:00:00Z');
INSERT INTO app.task_comment (task_id, workspace_id, body, created_at, imported_author) VALUES
  ('${task.full}', '${ws}', 'Übernommen', '2026-01-01T12:00:00Z', 'Frau Quelle');
INSERT INTO app.task_comment (task_id, workspace_id, body, created_at, deleted_at) VALUES
  ('${task.full}', '${ws}', '', '2026-01-01T13:00:00Z', '2026-01-01T14:00:00Z');
${history([
  ["created", null, "Voll"],
  ["assignee", null, ids.editor],
  ["parent", null, task.above],
  ["subtasks", null, task.near],
  ["subtasks", null, task.below],
  ["blockedBy", null, task.near],
  ["blockedBy", null, task.above],
  ["blockedBy", null, task.trashed],
  ["blocks", null, task.below],
  ["projects", null, project.side],
  ["projects", null, project.hidden],
  [
    "section",
    { project: project.open, section: null },
    { project: project.open, section: section.open },
  ],
  [
    "section",
    { project: project.hidden, section: null },
    { project: project.hidden, section: section.hidden },
  ],
  [`customFields.${field.who}`, null, ids.reader],
  [`customFields.${field.hidden}`, null, "Verborgener Wert"],
  [
    "attachments",
    null,
    { file: file.hidden, name: "Verborgene Datei.txt" },
    project.hidden,
  ],
])}
INSERT INTO app.task_version (task_id, workspace_id, number, title, description) VALUES
  ('${task.full}', '${ws}', 2, 'Voll', 'Zweite Fassung');
INSERT INTO app.task_version_actor (task_id, workspace_id, number, position, account_id, token_name) VALUES
  ('${task.full}', '${ws}', 2, 1, '${ids.owner}', NULL),
  ('${task.full}', '${ws}', 2, 2, '${ids.editor}', 'Agent editor');
${actAs("editor", true)}
INSERT INTO app.task_comment (task_id, workspace_id, body, created_at) VALUES
  ('${task.full}', '${ws}', 'Vom Agenten', '2026-01-01T11:00:00Z');
${history([["priority", "none", "high"]])}
${actAs("editor")}

-- The comments share their time, so only their ids tell them apart.
INSERT INTO app.task_comment (task_id, workspace_id, body, created_at)
  SELECT '${task.long}', '${ws}', 'K' || n, '2026-01-01T10:00:00Z' FROM generate_series(1, ${LONG.comments}) n;
INSERT INTO app.task_history (task_id, workspace_id, field, new_value)
  SELECT '${task.long}', '${ws}', 'title', to_jsonb('T' || n) FROM generate_series(1, ${LONG.history}) n ORDER BY n;
INSERT INTO app.task_version (task_id, workspace_id, number, title, description)
  SELECT '${task.long}', '${ws}', n + 1, 'Lang', 'F' || n FROM generate_series(1, ${LONG.versions}) n;
BEGIN;
CREATE TEMP TABLE many AS SELECT gen_random_uuid() AS id, n FROM generate_series(1, ${MANY}) n;
INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${project.side}', '${ws}' FROM many;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT m.id, '${ws}', 'Masse ' || m.n,
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' ORDER BY position LIMIT 1)
    FROM many m;
INSERT INTO app.task_comment (task_id, workspace_id, body, created_at)
  SELECT id, '${ws}', 'Zu Masse ' || n || ', ' || part, now() + part * interval '1 second'
    FROM many, generate_series(1, 2) part;
INSERT INTO app.task_history (task_id, workspace_id, field, new_value)
  SELECT id, '${ws}', 'created', to_jsonb('Masse ' || n) FROM many;
COMMIT;
UPDATE app.task SET deleted_at = now() WHERE id = '${task.trashed}';
SELECT set_config('buketz.acting_account', '', false);`);
});

afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`);
});

type Exported = z.infer<typeof workspaceExportSchema>;
type Task = Exported["tasks"][number];
async function exported(who: Name) {
  const response = await fetch(
    new URL(`/api/v1/workspaces/${ws}/export`, baseUrl),
    { headers: { Authorization: `Bearer ${tokens[who].token}` } },
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  const raw = JSON.parse(text);
  // The names of what the schema does not know are missing after parsing.
  expect(workspaceExportSchema.parse(raw)).toEqual(raw);
  const { tasks } = raw as Exported;
  const of = (id: string) => tasks.find((found) => found.id === id)!;
  return { text, tasks, of };
}
/** The trash and what no export holds. */
function holdsNoSecret(text: string) {
  expect(text).not.toContain(task.trashed);
  expect(text).not.toMatch(/Gelöscht/);
  expect(text).not.toContain("@buketz.test");
  for (const { id, token, hash } of Object.values(tokens)) {
    for (const secret of [id, token, hash]) expect(text).not.toContain(secret);
  }
}
/** Everything with "Verborgen" in its name, by id as well. */
function hidesHidden(text: string) {
  holdsNoSecret(text);
  expect(text).not.toMatch(/Verborgen/);
  for (const id of [
    project.hidden,
    section.hidden,
    field.hidden,
    page.hidden,
    file.hidden,
    task.above,
    task.below,
  ]) {
    expect(text).not.toContain(id);
  }
}
const byAccount = (n: Name) => ({
  type: "account",
  tokenName: null,
  account: person(n),
});
const byAgent = {
  type: "agent",
  tokenName: "Agent editor",
  account: person("editor"),
};
const day = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);
const time = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
const comments = [
  {
    author: byAccount("editor"),
    body: "Erster",
    createdAt: "2026-01-01T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
  },
  { author: byAgent, body: "Vom Agenten" },
  {
    author: {
      type: "import",
      name: "Frau Quelle",
      importedBy: byAccount("editor"),
    },
    body: "Übernommen",
  },
  { body: null, deletedAt: "2026-01-01T14:00:00.000Z" },
];

describe("the tasks", () => {
  it("are all of them with everything for the owner, but not the trash", async () => {
    const { tasks, of, text } = await exported("owner");
    holdsNoSecret(text);
    expect(tasks.map(({ id }) => id).join(",")).toBe(
      psql(
        "postgres",
        `SELECT string_agg(id::text, ',' ORDER BY id) FROM app.task WHERE workspace_id = '${ws}' AND deleted_at IS NULL`,
      ),
    );
    const total = (list: (task: Task) => unknown[] | null) =>
      tasks.reduce((sum, found) => sum + list(found)!.length, 0);
    const live = `workspace_id = '${ws}' AND task_id <> '${task.trashed}'`;
    expect(total((found) => found.comments)).toBe(
      count(`app.task_comment WHERE ${live}`),
    );
    expect(total((found) => found.history)).toBe(
      count(`app.task_history WHERE ${live}`),
    );
    expect(total((found) => found.versions)).toBe(
      count(`app.task_version WHERE ${live}`),
    );

    const { comments: own, history, versions, links, ...rest } = of(task.full);
    const catalog = (table: string) =>
      psql(
        "postgres",
        `SELECT id FROM app.${table} WHERE workspace_id = '${ws}' ORDER BY position LIMIT 1`,
      );
    expect(rest).toEqual({
      id: task.full,
      shortId: "OFF-1",
      title: "Voll",
      description: '# Jetziger Text\n"x"',
      status: catalog("task_status"),
      type: catalog("task_type"),
      priority: "high",
      milestone: true,
      agent: null,
      labels: [label],
      assignee: person("editor"),
      planned: { date: "2026-01-02" },
      deadline: { at: "2026-03-04T10:00:00.000Z", timeZone: "Europe/Berlin" },
      projects: [
        { id: project.open, section: section.open, position: "1.5" },
        { id: project.side, section: null, position: expect.any(String) },
        {
          id: project.hidden,
          section: section.hidden,
          position: expect.any(String),
        },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
      hiddenProjects: 0,
      parent: task.above,
      hiddenParent: false,
      hiddenSubtasks: 0,
      blockedBy: [task.near, task.above].sort(),
      blocks: [task.below],
      hiddenDependencies: { blockedBy: 0, blocks: 0 },
      customFields: {
        [field.who]: person("reader"),
        [field.old]: 0,
        [field.own]: "Eigener Wert",
        [field.hidden]: "Verborgener Wert",
      },
      hiddenCustomFields: 0,
      attachments: expect.arrayContaining([file.open, file.hidden]),
      hiddenLinks: 0,
      createdOn: day,
      updatedOn: day,
      createdAt: time,
      updatedAt: time,
      createdBy: person("editor"),
      createdByAgent: true,
    });
    expect(rest.attachments).toHaveLength(2);
    const linked = (
      direction: string,
      origin: string,
      kind: string,
      id: string,
    ) => ({ direction, origin, kind, id });
    expect(links).toHaveLength(4);
    expect(links).toEqual(
      expect.arrayContaining([
        linked("incoming", "manual", "page", page.open),
        linked("incoming", "manual", "page", page.hidden),
        linked("outgoing", "description", "task", task.below),
        linked("outgoing", "description", "project", project.side),
      ]),
    );
    expect(own).toMatchObject(comments);
    expect(history!.at(0)).toMatchObject({
      field: "created",
      newValue: "Voll",
      actor: byAccount("editor"),
      createdAt: time,
    });
    expect(history!.at(-1)).toMatchObject({
      field: "priority",
      actor: byAgent,
    });
    expect(history).toContainEqual(
      expect.objectContaining({
        field: "attachments",
        newValue: { file: file.hidden, name: "Verborgene Datei.txt" },
      }),
    );
    // Even the owner does not learn what is in the trash.
    expect(history!.filter(({ hidden }) => hidden)).toEqual([
      expect.objectContaining({
        field: "blockedBy",
        oldValue: null,
        newValue: null,
      }),
    ]);
    expect(versions).toMatchObject([
      { number: 1, title: "Voll", description: "Alter Text" },
      {
        number: 2,
        description: "Zweite Fassung",
        author: byAccount("editor"),
        actors: [byAccount("owner"), byAgent],
        createdAt: time,
      },
    ]);

    expect(of(task.near)).toMatchObject({
      parent: task.full,
      blocks: [task.full],
      blockedBy: [],
      customFields: {},
      attachments: [],
      links: [],
      comments: [],
    });
  });

  it("keep their order and their entries beyond a page", async () => {
    const { tasks, of } = await exported("editor");
    const long = of(task.long);
    expect(long.comments.map(({ id }) => id).join(",")).toBe(
      psql(
        "postgres",
        `SELECT string_agg(id::text, ',' ORDER BY id) FROM app.task_comment WHERE task_id = '${task.long}'`,
      ),
    );
    expect(long.comments).toHaveLength(LONG.comments);
    expect(long.history!.map(({ newValue }) => newValue)).toEqual(
      Array.from({ length: LONG.history }, (_, n) => `T${n + 1}`),
    );
    expect(long.versions!.map(({ number }) => number)).toEqual(
      Array.from({ length: LONG.versions + 1 }, (_, n) => n + 1),
    );
    const many = tasks.filter(({ title }) => title.startsWith("Masse"));
    expect(many).toHaveLength(MANY);
    for (const found of many) {
      expect(found.comments.map(({ body }) => body)).toEqual([
        `Zu ${found.title}, 1`,
        `Zu ${found.title}, 2`,
      ]);
      expect(found.history!.map(({ newValue }) => newValue)).toEqual([
        found.title,
      ]);
      expect(found.versions!.map(({ title }) => title)).toEqual([found.title]);
    }
  });
});

describe("what is hidden", () => {
  it("is a number in a task and in its history an entry without values", async () => {
    const { of, text } = await exported("editor");
    hidesHidden(text);
    const full = of(task.full);
    expect(full).toMatchObject({
      hiddenProjects: 1,
      parent: null,
      hiddenParent: true,
      hiddenSubtasks: 1,
      blockedBy: [task.near],
      blocks: [],
      hiddenDependencies: { blockedBy: 1, blocks: 1 },
      hiddenCustomFields: 1,
      attachments: [file.open],
      // A hidden page and a hidden task.
      hiddenLinks: 2,
      createdBy: person("editor"),
    });
    expect(full.projects.map(({ id }) => id)).toEqual(
      [project.open, project.side].sort(),
    );
    const entries = full.history!;
    const hidden = entries.filter((entry) => entry.hidden);
    expect(hidden.map((entry) => entry.field)).toEqual([
      "parent",
      "subtasks",
      "blockedBy",
      "blockedBy",
      "blocks",
      "projects",
      "section",
      "customFields",
    ]);
    for (const { oldValue, newValue } of hidden) {
      expect([oldValue, newValue]).toEqual([null, null]);
    }
    const shown = entries.filter((entry) => !entry.hidden);
    expect(shown.map((entry) => [entry.field, entry.newValue])).toEqual([
      ["created", "Voll"],
      ["assignee", person("editor")],
      ["subtasks", task.near],
      ["blockedBy", task.near],
      ["projects", project.side],
      ["section", { project: project.open, section: section.open }],
      [`customFields.${field.who}`, person("reader")],
      ["priority", "high"],
    ]);
    // The right in one of the projects opens the history, and only there.
    expect(full.versions).toHaveLength(2);
    expect(of(task.plain)).toMatchObject({
      history: null,
      versions: null,
      createdAt: null,
      createdBy: null,
    });
  });

  it("is also who worked when, for a reader", async () => {
    const { tasks, of, text } = await exported("reader");
    hidesHidden(text);
    expect(text).not.toContain("Zweite Fassung");
    expect(text).not.toContain(project.side);
    expect(tasks.map(({ id }) => id)).toEqual(
      [task.full, task.near, task.plain, task.long].sort(),
    );
    for (const found of tasks) {
      expect(found).toMatchObject({
        updatedOn: day,
        updatedAt: null,
        createdAt: null,
        createdBy: null,
        createdByAgent: null,
        history: null,
        versions: null,
      });
    }
    const full = of(task.full);
    expect(full).toMatchObject({
      description: '# Jetziger Text\n"x"',
      assignee: person("editor"),
      projects: [{ id: project.open, section: section.open, position: "1.5" }],
      hiddenProjects: 2,
      hiddenParent: true,
      customFields: {
        [field.who]: person("reader"),
        [field.old]: 0,
        [field.own]: "Eigener Wert",
      },
      hiddenCustomFields: 1,
      links: [
        {
          direction: "incoming",
          origin: "manual",
          kind: "page",
          id: page.open,
        },
      ],
      hiddenLinks: 3,
      comments,
    });
    expect(Object.keys(full.customFields)).toHaveLength(3);
    expect(of(task.long).comments).toHaveLength(LONG.comments);
  });
});
