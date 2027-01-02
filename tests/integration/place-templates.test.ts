import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  admin,
  call,
  ids,
  ok,
  pageRows,
  role,
  setUp,
  signedIn,
  sql,
  team,
  tearDown,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  baseUrl,
  filesScanned,
  killWorker,
  startWorker,
  waitFor,
} from "./stack";
import { workflowOfRule } from "@/lib/automations/as-workflow";
import type { Workflow } from "@/lib/workflows/schema";
import { withoutBuiltInTemplates } from "./without-built-in-templates";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// Templates of whole projects and teamspaces over HTTP: what a new project has of the original and what stays out, what
// becomes of entries that are gone, who may do it, that nobody hears of it, and large ones that the worker makes. The
// member manages the original, the colleague edits there and has a project that the member does not see.

const ORIGIN = new URL(baseUrl).origin;
const TEMPLATES = `/workspaces/${ws.own}/templates`;
const DAY = "2031-07-19";
const HIDDEN = "Tresor Quitte";

const secret = randomUUID();
const section = randomUUID();
const label = { red: randomUUID(), blue: randomUUID() };
const type = randomUUID();
const field = {
  phase: randomUUID(),
  day: randomUUID(),
  person: randomUUID(),
  own: randomUUID(),
  site: randomUUID(),
};
const option = randomUUID();
const T = {
  walls: randomUUID(),
  bricks: randomUUID(),
  roof: randomUUID(),
  hidden: randomUUID(),
  blocker: randomUUID(),
};

const done = `(SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'done' ORDER BY position LIMIT 1)`;

type Omitted = { kind: string; name: string };
type Saved = Doc & {
  parts: number;
  tasks: number;
  files: number;
  leavesOut: string[];
  hidden: Record<string, number>;
  omitted: Omitted[];
};
type Made = {
  kind: string;
  id: string;
  tasks: number;
  pages: number;
  files: number;
  omitted: Omitted[];
};
type Order = Doc & {
  status: string;
  reason: string | null;
  result: Omit<Made, "kind"> | null;
};
type Who = Name | { token: string };

const refused = async (answer: Promise<Response>, expected: number) => {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(expected);
  return text;
};
const save = (body: object, who: Who = "member") =>
  call(who, "POST", TEMPLATES, { name: "Vorlage", ...body });
const saved = (body: object, who: Who = "member") =>
  ok<Saved>(save(body, who), 201);
const apply = (template: string, body: object, who: Who = "member") =>
  call(who, "POST", `/templates/${template}/use`, body);
const made = (template: string, name: string, who: Who = "member") =>
  ok<Made>(apply(template, { name }, who), 201);
const post = async (path: string, body: object | string) =>
  (await ok(call("member", "POST", path, body), 201)).id;

/** The tasks of a project in their order, by names, so that a copy is equal. Nothing of other projects. */
const structure = (project: string) =>
  JSON.parse(
    sql(`SELECT json_agg(json_build_object(
  'title', t.title, 'priority', t.priority, 'milestone', t.milestone,
  'type', (SELECT y.name FROM app.task_type y WHERE y.id = t.type_id),
  'section', (SELECT s.name FROM app.project_section s WHERE s.id = tp.section_id),
  'parent', (SELECT p.title FROM app.task_parent h JOIN app.task p ON p.id = h.parent_id WHERE h.task_id = t.id),
  'labels', (SELECT json_agg(l.name ORDER BY l.name) FROM app.task_label x JOIN app.label l ON l.id = x.label_id WHERE x.task_id = t.id),
  'values', (SELECT json_agg(concat(f.name, ' ', v.text_value, (SELECT o.name FROM app.field_option o WHERE o.id = v.option_id)) ORDER BY f.name)
               FROM app.field_value v JOIN app.field_definition f ON f.id = v.definition_id
              WHERE v.task_id = t.id AND f.type NOT IN ('person', 'date')),
  'waitsFor', (SELECT json_agg(b.title ORDER BY b.title) FROM app.task_dependency d JOIN app.task b ON b.id = d.blocker_id
                JOIN app.task_project bp ON bp.task_id = b.id AND bp.project_id = tp.project_id WHERE d.task_id = t.id),
  'files', (SELECT json_agg(f.name ORDER BY f.name) FROM app.task_attachment a JOIN app.file f ON f.id = a.file_id WHERE a.task_id = t.id))
  ORDER BY tp.position) FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id
 WHERE tp.project_id = '${project}' AND t.deleted_at IS NULL`),
  ) as { title: string }[];
/** What somebody would hear of, and what a rule or webhook would do. */
const noise = () =>
  sql(`SELECT concat_ws(' ',
  (SELECT count(*) FROM app.notification WHERE account_id IN (${Object.values(
    ids,
  )
    .map((id) => `'${id}'`)
    .join(",")})),
  (SELECT count(*) FROM app.webhook_delivery WHERE workspace_id = '${ws.own}'),
  (SELECT count(*) FROM app.automation_run WHERE workspace_id = '${ws.own}'))`);
const places = () =>
  sql(`SELECT count(*) FROM app.place WHERE workspace_id = '${ws.own}'`);
const uploads = () =>
  waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}'`,
      ),
    (count) => count === "0",
    20_000,
    200,
  );
const titleOf = (project: string, title: string) =>
  sql(`SELECT t.id FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id
 WHERE tp.project_id = '${project}' AND t.title = '${title}'`);
const tokenWith = (columns: Record<string, string>) => {
  const value = createApiTokenValue();
  const id = randomUUID();
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, ${Object.keys(columns).join(", ")})
  VALUES ('${id}', '${ids.member}', 'Vorlagen', '${value.hash}', '${value.displayPrefix}', ${Object.values(columns).join(", ")});`);
  return { id, token: value.token };
};
const levels = (projects: string, knowledge: string) => ({
  ...{ projects_level: `'${projects}'`, knowledge_level: `'${knowledge}'` },
  bases_level: "'none'",
});

let project = "";
let page = "";
let subpage = "";
let plan = "";

beforeAll(async () => {
  setUp();
  withoutBuiltInTemplates();
  // What a token may do never changes, so another one with its value takes its place.
  admin(`DELETE FROM app.api_token WHERE user_id = '${ids.member}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_automate) VALUES
  ('${ids.member}', 'privat', '${tokens.member.hash}', '${tokens.member.displayPrefix}', true);
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';`);
  project = await post(`/workspaces/${ws.own}/projects`, {
    name: "Umbau Nord",
  });
  const folder = await post(`/projects/${project}/file-folders`, {
    name: "Pläne",
  });
  plan = await post(
    `/projects/${project}/files?name=Plan.png&folder=${folder}`,
    "Inhalt des Plans",
  );
  await filesScanned(ws.own);
  page = await post(`/projects/${project}/pages`, {
    ...{ title: "Ablauf", content: "" },
  });
  subpage = await post(`/projects/${project}/pages`, {
    ...{ title: "Anhang", content: `::image[Plan]{file="${plan}"}` },
    parentId: page,
  });
  await post(`/projects/${project}/boards`, { name: "Skizze" });
  const address = `${ORIGIN}/workspaces/${ws.own}/projekte/${project}/aufgaben/${T.bricks}`;
  const view = (filters: object) =>
    JSON.stringify({
      ...{ group: "abschnitt", sort: "reihenfolge", descending: false },
      ...{ columns: "status", filters, fields: null },
    });
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${secret}', '${ws.own}', '${HIDDEN}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${secret}', '${ws.own}', 'project', '${ids.colleague}', ${role("project_manager")}),
  ('${project}', '${ws.own}', 'project', '${ids.colleague}', ${role("project_editor")});
UPDATE app.project SET description = 'Von :mention[Erika Muster]{account="${ids.colleague}"}, siehe :ref[x]{task="${T.walls}"}',
       web_links = '[{"label": "Amt", "url": "https://example.org/"}]', sharing = 'managers', hides_short_ids = true,
       color = 'green', lead_id = '${ids.member}', target_date = '${DAY}' WHERE id = '${project}';
INSERT INTO app.instructions (workspace_id, project_id) VALUES ('${ws.own}', '${project}') ON CONFLICT DO NOTHING;
UPDATE app.instructions SET text = 'Kurz antworten.' WHERE project_id = '${project}';
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES ('${section}', '${ws.own}', '${project}', 'Rohbau', 1);
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label.red}', '${ws.own}', 'Eilig', 101, 'red'), ('${label.blue}', '${ws.own}', 'Ruht', 102, 'blue');
INSERT INTO app.task_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Gewerk', 101);
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES
  ('${field.phase}', '${ws.own}', NULL, 'Bauphase', 'single_select'), ('${field.day}', '${ws.own}', NULL, 'Stichtag', 'date'),
  ('${field.person}', '${ws.own}', NULL, 'Polier', 'person'), ('${field.own}', '${ws.own}', '${project}', 'Notiz', 'text'),
  ('${field.site}', '${ws.own}', '${project}', 'Ort', 'text');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES ('${option}', '${ws.own}', '${field.phase}', 'Planung', 'red', 1);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required, default_value) VALUES
  ('${ws.own}', '${project}', '${field.phase}', 'task', 1, true, '"${option}"'),
  ('${ws.own}', '${project}', '${field.day}', 'task', 2, false, '"${DAY}"'),
  ('${ws.own}', '${project}', '${field.person}', 'task', 3, false, '"${ids.colleague}"'),
  ('${ws.own}', '${project}', '${field.own}', 'task', 4, false, NULL),
  ('${ws.own}', '${project}', '${field.site}', 'project', 5, false, NULL);
UPDATE app.project_field SET always_shown = true WHERE project_id = '${project}' AND definition_id = '${field.own}';
INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, text_value) VALUES
  ('${ws.own}', '${field.site}', 'text', '${project}', 'Halle 3');
BEGIN;
INSERT INTO app.task (id, workspace_id, title, description, status_id, type_id, priority, milestone, assignee_id, deadline_date, created_by, created_at) VALUES
  ('${T.walls}', '${ws.own}', 'Wände', 'Mit :mention[Erika Muster]{account="${ids.colleague}"} nach :ref[Dachtitel]{task="${T.roof}"}, :ref[x]{page="${page}"}, [dort](${address}) und :ref[${HIDDEN}]{task="${T.hidden}"}',
   ${done}, '${type}', 'high', false, '${ids.colleague}', '${DAY}', '${ids.colleague}', '2026-01-01'),
  ('${T.bricks}', '${ws.own}', 'Steine', '', ${done}, NULL, 'none', false, NULL, NULL, '${ids.colleague}', '2026-01-03'),
  ('${T.roof}', '${ws.own}', 'Dach', '', ${done}, NULL, 'low', true, NULL, NULL, '${ids.colleague}', '2026-01-02'),
  ('${T.hidden}', '${ws.own}', '${HIDDEN} Aufgabe', '', ${done}, NULL, 'none', false, NULL, NULL, '${ids.colleague}', '2026-01-04'),
  ('${T.blocker}', '${ws.own}', '${HIDDEN} Vorher', '', ${done}, NULL, 'none', false, NULL, NULL, '${ids.colleague}', '2026-01-05');
INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id, position) VALUES
  ('${T.roof}', '${project}', '${ws.own}', NULL, 1), ('${T.walls}', '${project}', '${ws.own}', '${section}', 2),
  ('${T.bricks}', '${project}', '${ws.own}', '${section}', 3), ('${T.hidden}', '${secret}', '${ws.own}', NULL, 1),
  ('${T.blocker}', '${secret}', '${ws.own}', NULL, 2);
COMMIT;
INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES ('${T.walls}', '${label.red}', '${ws.own}'), ('${T.walls}', '${label.blue}', '${ws.own}');
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES ('${T.bricks}', '${T.walls}', '${ws.own}'), ('${T.hidden}', '${T.walls}', '${ws.own}');
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES ('${T.roof}', '${T.walls}', '${ws.own}'), ('${T.roof}', '${T.blocker}', '${ws.own}');
INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id) VALUES ('${T.walls}', '${ws.own}', '${project}', '${plan}');
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, option_id) VALUES ('${ws.own}', '${field.phase}', 'single_select', '${T.walls}', '${option}');
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value) VALUES ('${ws.own}', '${field.own}', 'text', '${T.walls}', 'Nassraum');
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, date_value) VALUES ('${ws.own}', '${field.day}', 'date', '${T.walls}', '${DAY}');
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, account_id) VALUES ('${ws.own}', '${field.person}', 'person', '${T.walls}', '${ids.colleague}');
INSERT INTO app.task_comment (task_id, workspace_id, created_by, body) VALUES ('${T.walls}', '${ws.own}', '${ids.colleague}', 'Randbemerkung');
INSERT INTO app.saved_view (workspace_id, project_id, created_by, shared, name, presentation, options, position) VALUES
  ('${ws.own}', '${project}', '${ids.colleague}', true, 'Nur Eiliges', 'list', '${view({ etikett: [label.red] })}', 1),
  ('${ws.own}', '${project}', '${ids.colleague}', true, 'Einer Person', 'list', '${view({ zustaendig: [ids.colleague] })}', 2),
  ('${ws.own}', '${project}', '${ids.member}', false, 'Eigene', 'list', '${view({})}', 3);
INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret) VALUES
  ('${secret}', '${ws.own}', '${project}', '${ids.member}', 'https://example.org/', '{task.created}', 'geheim');
INSERT INTO app.automation (workspace_id, place_id, account_id, ${RULE_COLUMNS}, created_at) VALUES
  ('${ws.own}', '${project}', '${ids.member}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "create_task", projectId: project, title: "Prüfen {Name}" } })}, now()),
  ('${ws.own}', '${project}', '${ids.member}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "notify", accountId: ids.colleague } })}, now() + interval '1 second'),
  ('${ws.own}', '${project}', '${ids.member}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "call_webhook", webhookId: secret } })}, now() + interval '2 seconds');`);
}, 180_000);
beforeEach(() => {
  sql(
    `DELETE FROM app.rate_limit_counter WHERE split_part(key, ':', 2) IN
  (SELECT id::text FROM app.api_token WHERE user_id = ANY ('{${Object.values(ids).join(",")}}'))`,
  );
});
afterEach(() => {
  admin(`DELETE FROM app.template WHERE workspace_id = '${ws.own}';`);
});
afterAll(tearDown);

describe("a template of a project", () => {
  it("holds the project, but nobody, no day and nothing that was hidden", async () => {
    const template = await saved({ projectId: project, name: "Umbau" });
    expect(template).toMatchObject({
      ...{ kind: "project", parts: 3, tasks: 3, files: 1, leavesOut: [] },
      hidden: { subtasks: 1, parents: 0, dependencies: 1 },
      omitted: [
        { kind: "view", name: "Einer Person" },
        { kind: "rule", name: "task.created, notify" },
        { kind: "rule", name: "task.created, call_webhook" },
      ],
    });
    const held = sql(
      `SELECT string_agg(title || details::text || content::text, ' ') FROM app.template_part WHERE template_id = '${template.id}'`,
    );
    for (const gone of [
      ...[ids.colleague, ids.member, "Erika Muster", DAY, "Randbemerkung"],
      ...[HIDDEN, T.hidden, T.blocker, secret, "geheim", "Eigene"],
      // What it was saved from.
      ...[project, page, subpage, plan, ...Object.values(T)],
    ]) {
      expect(held, gone).not.toContain(gone);
    }
    // Whoever saved it was told once.
    const read = await ok(call("friend", "GET", `/templates/${template.id}`));
    expect(read).not.toHaveProperty("hidden");
    expect(read).not.toHaveProperty("omitted");
    expect(read.outline).toMatchObject([
      { kind: "page", title: "Ablauf" },
      { kind: "page", title: "Anhang" },
      { kind: "board", title: "Skizze" },
    ]);
    const first = await ok<{ data: Doc[]; nextCursor: string }>(
      call("friend", "GET", `/templates/${template.id}/tasks?limit=2`),
    );
    expect(first.data).toMatchObject([{ title: "Dach" }, { title: "Wände" }]);
    const rest = await ok(
      call(
        "friend",
        "GET",
        `/templates/${template.id}/tasks?limit=2&cursor=${first.nextCursor}`,
      ),
    );
    expect(rest).toMatchObject({
      data: [{ title: "Steine", parentId: first.data[1]!.id }],
      nextCursor: null,
    });
  });

  it("makes one like it, of which nobody hears", async () => {
    const { id: template } = await saved({ projectId: project });
    const before = noise();
    const result = await made(template, " Umbau  Süd ");
    const { id } = result;
    expect(result).toEqual({
      ...{ kind: "project", id: expect.any(String), tasks: 3, pages: 2 },
      ...{ files: 1, entries: 0 },
      // A token does not write them.
      omitted: [{ kind: "instructions", name: "Umbau Süd" }],
    });
    expect(structure(id)).toEqual(structure(project));
    expect(noise()).toBe(before);

    expect(
      sql(`SELECT concat_ws(' ', name, color, sharing, hides_short_ids, lead_id IS NULL, target_date IS NULL,
             web_links ->> 0) FROM app.project WHERE id = '${id}'`),
    ).toBe(
      'Umbau Süd green managers t t t {"url": "https://example.org/", "label": "Amt"}',
    );
    const walls = titleOf(id, "Wände");
    expect(sql(`SELECT description FROM app.project WHERE id = '${id}'`)).toBe(
      `Von , siehe :ref[Aufgabe]{task="${walls}"}`,
    );
    const root = sql(
      `SELECT id FROM app.page WHERE place_id = '${id}' AND parent_id IS NULL`,
    );
    expect(sql(`SELECT description FROM app.task WHERE id = '${walls}'`)).toBe(
      `Mit  nach :ref[Aufgabe]{task="${titleOf(id, "Dach")}"}, :ref[Seite]{page="${root}"}, [dort](${ORIGIN}/workspaces/${ws.own}/projekte/${id}/aufgaben/${titleOf(id, "Steine")}) und (Aufgabe nicht übernommen)`,
    );
    // New work of whoever made it, all of it open.
    expect(
      sql(`SELECT DISTINCT concat_ws(' ', t.created_by, s.category, t.assignee_id, t.deadline_date, t.version > 0)
             FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id JOIN app.task_status s ON s.id = t.status_id
            WHERE tp.project_id = '${id}'`),
    ).toBe(`${ids.member} open t`);
    expect(
      sql(`SELECT concat_ws(' ', user_id, r.key) FROM app.place_member m JOIN app.role r ON r.id = m.role_id
            WHERE m.place_id = '${id}'`),
    ).toBe(`${ids.member} project_manager`);
    expect(
      sql(`SELECT string_agg(concat_ws(' ', f.name, f.id = ANY ('{${Object.values(field).join(",")}}'), b.required, b.always_shown, b.default_value), ', ' ORDER BY b.position)
             FROM app.project_field b JOIN app.field_definition f ON f.id = b.definition_id WHERE b.project_id = '${id}'`),
    ).toBe(
      `Bauphase t t f "${option}", Stichtag t f f, Polier t f f, Notiz f f t, Ort f f f`,
    );
    expect(
      sql(`SELECT text_value FROM app.field_value WHERE project_id = '${id}'`),
    ).toBe("Halle 3");
    expect(
      sql(
        `SELECT string_agg(concat_ws(' ', name, shared, created_by), ', ' ORDER BY position) FROM app.saved_view WHERE project_id = '${id}'`,
      ),
    ).toBe(`Nur Eiliges t ${ids.member}`);
    expect(
      sql(
        `SELECT concat_ws(' ', action ->> 'type', action ->> 'projectId', paused_at IS NOT NULL, pause_reason) FROM app.automation WHERE place_id = '${id}'`,
      ),
    ).toBe(`create_task ${id} t manual`);
    expect(
      sql(`SELECT count(*) FROM app.webhook WHERE project_id = '${id}'`),
    ).toBe("0");
    // The image of the page and the file in its folder are the same new one.
    const file = sql(
      `SELECT concat_ws(' ', f.id, d.name) FROM app.file f JOIN app.file_folder d ON d.id = f.folder_id WHERE f.project_id = '${id}'`,
    );
    expect(file).toMatch(/ Pläne$/);
    const copy = file.split(" ")[0]!;
    expect(copy).not.toBe(plan);
    const content = await call("member", "GET", `/files/${copy}/content`);
    expect(await content.text()).toBe("Inhalt des Plans");
    const child = sql(`SELECT id FROM app.page WHERE parent_id = '${root}'`);
    const shown = await call("member", "GET", `/pages/${child}/content`);
    expect(await shown.text()).toContain(copy);
    // Whoever follows the changes gets every task.
    expect(
      sql(
        `SELECT count(DISTINCT object_id) FROM app.change WHERE project_id = '${id}' AND object_type = 'task'`,
      ),
    ).toBe("3");
    expect(await uploads()).toBe("0");
    // Neither does anybody hear of it a little later, when the worker looks at the new pages.
    expect(noise()).toBe(before);
  });

  it("takes the workflows along, with what of them is not published yet", async () => {
    const finished = sql(`SELECT ${done}`);
    const published = (title: string) =>
      workflowOfRule({
        trigger: { type: "task.status_changed", value: finished },
        action: { type: "create_task", projectId: project, title },
      });
    const start = { id: "start", type: "task.created", settings: {} };
    const draft: Workflow = {
      version: 1,
      steps: [
        start,
        {
          id: "planned",
          type: "flow.if",
          settings: {
            match: "all",
            conditions: [
              {
                data: `start.task.customFields.${field.phase}`,
                ...{ comparison: "eq", values: [option] },
              },
              {
                data: "start.task.labels",
                ...{ comparison: "ne", values: [label.blue] },
              },
            ],
          },
          position: { x: 40, y: 80 },
        },
        {
          id: "follow",
          type: "task.create",
          settings: {
            projectId: project,
            title: `{{start.task.title}}: {{start.task.customFields.${field.own}}}`,
          },
        },
        {
          id: "mark",
          type: "task.set_field",
          settings: {
            task: "follow.task",
            field: "labels",
            value: [label.red],
          },
        },
        {
          id: "tell",
          type: "notification.send",
          settings: {
            to: { data: "start.task.assignee" },
            about: "follow.task",
          },
        },
      ],
      connections: [
        { from: "start", outlet: "next", to: "planned" },
        { from: "planned", outlet: "met", to: "follow" },
        { from: "follow", outlet: "next", to: "mark" },
        { from: "mark", outlet: "next", to: "tell" },
      ],
    };
    const calls: Workflow = {
      version: 1,
      steps: [
        start,
        {
          id: "call",
          type: "webhook.call",
          settings: { webhookId: secret, about: "start.task" },
        },
      ],
      connections: [{ from: "start", outlet: "next", to: "call" }],
    };
    const row = (name: string, what: Workflow | null, change: Workflow) =>
      `(${[ws.own, project, ids.member, name]
        .map((one) => `'${one}'`)
        .join(", ")}, ${what ? `'${JSON.stringify(what)}', 1` : "NULL, NULL"},
        '${JSON.stringify(change)}', now(), 'manual')`;
    const names = "'Nachfassen', 'Mit Webhook', 'Nur Webhook'";
    admin(`INSERT INTO app.automation (workspace_id, place_id, account_id, name, ${RULE_COLUMNS}, draft, paused_at, pause_reason) VALUES
  ${row("Nachfassen", published("Prüfen {Name}"), draft)}, ${row("Mit Webhook", published("Melden"), calls)},
  ${row("Nur Webhook", null, calls)};`);
    try {
      const template = await saved({
        ...{ projectId: project, leaveOut: ["tasks", "pages", "boards"] },
      });
      expect(
        template.omitted
          .filter(({ kind }) => kind.startsWith("workflow"))
          .map(({ kind, name }) => `${kind}: ${name}`)
          .sort(),
      ).toEqual(["workflow_draft: Mit Webhook", "workflow_draft: Nur Webhook"]);
      const { id, omitted } = await made(template.id, "Mit Workflows");
      expect(omitted.map(({ kind }) => kind)).toEqual(["instructions"]);
      const own = sql(
        `SELECT id FROM app.field_definition WHERE project_id = '${id}' AND name = 'Notiz'`,
      );
      const there = <T>(value: T): T =>
        JSON.parse(
          JSON.stringify(value)
            .replaceAll(project, id)
            .replaceAll(field.own, own),
        );
      const found = JSON.parse(
        sql(`SELECT json_agg(json_build_object('name', name, 'published', published, 'draft', draft, 'account', account_id,
          'number', published_number, 'paused', pause_reason) ORDER BY name)
           FROM app.automation WHERE place_id = '${id}' AND name <> ''`),
      );
      const its = { account: ids.member, number: 1, paused: "manual" };
      expect(found).toEqual([
        {
          ...{ ...its, name: "Mit Webhook", draft: null },
          published: there(published("Melden")),
        },
        {
          ...{ ...its, name: "Nachfassen", draft: there(draft) },
          published: there(published("Prüfen {Name}")),
        },
      ]);
    } finally {
      admin(
        `DELETE FROM app.automation WHERE place_id = '${project}' AND name IN (${names});`,
      );
    }
  });

  it("leaves out what was not to be saved, and shows its images all the same", async () => {
    const template = await saved({
      projectId: project,
      leaveOut: ["tasks", "boards", "files"],
    });
    expect(template).toMatchObject({
      ...{ parts: 2, tasks: 0, files: 1, version: 1 },
      leavesOut: ["tasks", "boards", "files"],
    });
    const anew = await ok<Saved>(
      call("member", "POST", `/templates/${template.id}/replace`, {
        version: 1,
      }),
    );
    expect(anew).toMatchObject({ parts: 2, tasks: 0, files: 1, version: 2 });
    const { id } = await made(template.id, "Nur Wissen");
    expect(
      sql(
        `SELECT concat_ws(' ', count(*), count(folder_id)) FROM app.file WHERE project_id = '${id}'`,
      ),
    ).toBe("1 0");
  });

  it("gives its instructions to a person", async () => {
    const template = await saved({
      ...{ projectId: project, leaveOut: ["pages", "boards", "files"] },
    });
    const created = await ok<Made>(
      fetch(new URL(`/api/v1/templates/${template.id}/use`, baseUrl), {
        method: "POST",
        headers: {
          ...{ Cookie: signedIn("member"), Origin: ORIGIN },
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify({ name: "Von Hand" }),
      }),
      201,
    );
    expect(created.omitted).toEqual([]);
    expect(
      sql(
        `SELECT text FROM app.instructions WHERE project_id = '${created.id}'`,
      ),
    ).toBe("Kurz antworten.");
  });
});

describe("what is gone since", () => {
  const change = (active: boolean) =>
    admin(`UPDATE app.label SET active = ${active} WHERE id IN ('${label.red}', '${label.blue}');
UPDATE app.task_type SET active = ${active} WHERE id = '${type}';
UPDATE app.field_definition SET archived = ${!active} WHERE id = '${field.phase}';`);

  it("is found by its name, stays out or is made by whoever administers the catalogs, but for types", async () => {
    const { id: template } = await saved({
      ...{ projectId: project, leaveOut: ["pages", "boards", "files"] },
    });
    const twin = randomUUID();
    change(false);
    try {
      admin(
        `INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${twin}', '${ws.own}', 'eilig', 103, 'green');`,
      );
      const { id, omitted } = await made(template, "Ohne Rest");
      expect(omitted).toEqual([
        ...[{ kind: "label", name: "Ruht" }],
        { kind: "field", name: "Bauphase" },
        { kind: "instructions", name: "Ohne Rest" },
      ]);
      expect(
        structure(id).find(({ title }) => title === "Wände"),
      ).toMatchObject({
        ...{ labels: ["eilig"], type: "Gewerk", values: ["Notiz Nassraum"] },
      });
      expect(
        sql(
          `SELECT options -> 'filters' -> 'etikett' ->> 0 FROM app.saved_view WHERE project_id = '${id}'`,
        ),
      ).toBe(twin);

      // In a list that the project has for itself, for none of the workspace has it any more.
      const typeList = (of: string) =>
        sql(
          `SELECT l.project_id FROM app.type_list l JOIN app.project p ON p.type_list_id = l.id WHERE p.id = '${of}'`,
        );
      expect(typeList(id)).toBe(id);

      const whole = await made(template, "Mit Rest", "owner");
      expect(typeList(whole.id)).toBe(whole.id);
      expect(
        whole.omitted.filter(
          ({ kind }) => !["instructions", "rule"].includes(kind),
        ),
      ).toEqual([]);
      expect(
        structure(whole.id).find(({ title }) => title === "Wände"),
      ).toMatchObject({
        labels: expect.arrayContaining(["Ruht", "eilig"]),
        type: "Gewerk",
        values: ["Bauphase Planung", "Notiz Nassraum"],
      });
    } finally {
      admin(`DELETE FROM app.task_label WHERE label_id = '${twin}';`);
      change(true);
    }
  });
});

describe("a template of a teamspace", () => {
  it("makes one with its pages", async () => {
    const { id: origin } = await ok(
      call("member", "POST", `/workspaces/${ws.own}/teamspaces`, {
        ...{ name: "Handbuch Bau", description: "Alles zum Bau" },
      }),
      201,
    );
    const root = await post(`/teamspaces/${origin}/pages`, { title: "Start" });
    await post(`/teamspaces/${origin}/pages`, {
      ...{
        title: "Weiter",
        parentId: root,
        content: `:ref[x]{page="${root}"}`,
      },
    });
    const template = await saved({ teamspaceId: origin });
    expect(template).toMatchObject({ kind: "teamspace", parts: 2, tasks: 0 });
    const result = await made(template.id, "Handbuch Süd");
    expect(result).toMatchObject({ kind: "teamspace", pages: 2, omitted: [] });
    expect(
      sql(
        `SELECT concat_ws(', ', name, description) FROM app.teamspace WHERE id = '${result.id}'`,
      ),
    ).toBe("Handbuch Süd, Alles zum Bau");
    const [first, second] = sql(
      `SELECT id FROM app.page WHERE place_id = '${result.id}' ORDER BY parent_id NULLS FIRST`,
    ).split("\n");
    const text = await call("member", "GET", `/pages/${second}/content`);
    expect(await text.text()).toContain(first);
  });
});

describe("the rights", () => {
  it("save only what somebody manages and create only where somebody may", async () => {
    await refused(save({ projectId: project }, "colleague"), 403);
    await refused(save({ projectId: project }, "friend"), 404);
    await refused(save({ projectId: secret }), 404);
    await refused(save({ projectId: randomUUID() }), 404);
    await refused(
      call("member", "POST", `/workspaces/${ws.other}/templates`, {
        ...{ projectId: project, name: "X" },
      }),
      404,
    );
    await refused(save({ projectId: project, pageId: page }), 400);
    await refused(save({ pageId: page, leaveOut: ["tasks"] }), 400);

    const { id } = await saved({
      ...{ projectId: project, leaveOut: ["pages", "boards", "files"] },
    });
    const before = places();
    for (const who of ["guest", "outsider", "instance"] as const) {
      await refused(apply(id, { name: "X" }, who), 404);
      await refused(call(who, "GET", `/templates/${id}/tasks`), 404);
    }
    await refused(apply(id, { name: " " }), 400);
    await refused(apply(id, { projectId: team.project }), 400);
    await refused(apply(id, { name: "X", projectId: team.project }), 400);
    const { id: single } = await saved({ pageId: page });
    await refused(apply(single, { name: "X" }), 400);

    admin(
      `UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'guest')
        WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
    );
    try {
      await refused(apply(id, { name: "X" }, "friend"), 404);
    } finally {
      admin(
        `UPDATE app.workspace_member SET role_id = ${role("member")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
      );
    }
    expect(places()).toBe(before);
  });

  it("of a token end with its level", async () => {
    const { id } = await saved({
      ...{ projectId: project, leaveOut: ["pages", "boards", "files"] },
    });
    const none = tokenWith(levels("none", "manage"));
    await refused(call(none, "GET", `/templates/${id}`), 404);
    await refused(apply(id, { name: "X" }, none), 404);
    const editing = tokenWith(levels("edit", "manage"));
    await refused(apply(id, { name: "X" }, editing), 403);
    await refused(save({ projectId: project }, editing), 403);
    // One for projects alone needs nothing of knowledge.
    const managing = tokenWith(levels("manage", "none"));
    const { omitted } = await made(id, "Vom Agenten", managing);
    // It may not automate.
    expect(omitted.map(({ kind }) => kind)).toEqual(["instructions", "rule"]);
  });
});

describe("files of other places", () => {
  type Case = {
    origin: "project" | "teamspace";
    elsewhere: "project" | "teamspace" | "base" | "personal-area";
    /** Of a token that sees the original, and what it lacks for the place of the file. */
    narrow: Record<string, string>;
    whole: Record<string, string>;
  };
  const all = { ...levels("manage", "manage"), bases_level: "'read'" };
  const cases: Case[] = [
    {
      ...{ origin: "project", elsewhere: "teamspace" },
      ...{ narrow: levels("manage", "none"), whole: levels("manage", "read") },
    },
    {
      ...{ origin: "teamspace", elsewhere: "project" },
      ...{ narrow: levels("none", "manage"), whole: levels("read", "manage") },
    },
    {
      ...{ origin: "project", elsewhere: "base" },
      ...{ narrow: levels("manage", "manage"), whole: all },
    },
    {
      ...{ origin: "project", elsewhere: "personal-area" },
      ...{ narrow: { ...all, excludes_personal: "true" }, whole: all },
    },
  ];
  /** A new place with a page that shows the file. */
  const withPage = async (kind: Case["origin"], file: string) => {
    const place = await post(`/workspaces/${ws.own}/${kind}s`, {
      name: "Bilderbuch",
    });
    await post(`/${kind}s/${place}/pages`, {
      ...{ title: "Bild", content: `::image[Bild]{file="${file}"}` },
    });
    return place;
  };
  const filesOf = (template: string) =>
    sql(`SELECT id FROM app.file WHERE template_id = '${template}'`);
  const read = (template: string, who: Who) =>
    call(who, "GET", `/templates/${template}`);
  const load = (file: string, who: Who) =>
    call(who, "GET", `/files/${file}/content`);

  it.each(cases)(
    "come from a $elsewhere into a $origin and to whoever reaches both",
    async ({ origin, elsewhere, narrow, whole }) => {
      const at =
        elsewhere === "personal-area"
          ? (
              await ok(
                call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
              )
            ).id
          : team[elsewhere];
      const image = await post(
        `/${elsewhere}s/${at}/files?name=Bild.png`,
        "Inhalt des Bilds",
      );
      await filesScanned(ws.own);
      const body = { [`${origin}Id`]: await withPage(origin, image) };
      const template = await saved(body);
      expect(template).toMatchObject({ kind: origin, files: 1 });
      const copy = filesOf(template.id);

      const less = tokenWith(narrow);
      await refused(read(template.id, less), 404);
      await refused(load(copy, less), 404);
      await refused(apply(template.id, { name: "X" }, less), 404);
      const replace = (of: Saved, who: Who) =>
        call(who, "POST", `/templates/${of.id}/replace`, {
          version: of.version,
        });
      await refused(replace(template, less), 404);
      const list = `${TEMPLATES}?limit=100`;
      expect(await ok(call(less, "GET", list))).toMatchObject({ data: [] });
      for (const who of ["friend", tokenWith(whole)] as const) {
        expect((await ok(read(template.id, who))).files).toBe(1);
        expect(await (await load(copy, who)).text()).toBe("Inhalt des Bilds");
      }

      // What it saves itself goes without the file, and it can go on with that.
      const own = await saved(body, less);
      expect(own.files).toBe(0);
      const content = sql(
        `SELECT content FROM app.template_part WHERE template_id = '${own.id}' AND kind = 'page'`,
      );
      expect(content).not.toContain(image);
      const anew = await ok<Saved>(replace(own, less));
      expect(anew).toMatchObject({ files: 0, version: 2 });
      expect(await made(own.id, "Ohne Bild", less)).toMatchObject({ files: 0 });
      expect(await ok(replace(anew, "member"))).toMatchObject({ files: 1 });
      await refused(read(own.id, less), 404);
    },
    120_000,
  );

  it("leave a template alone that has only its own", async () => {
    const template = await saved({ projectId: project });
    const token = tokenWith(levels("manage", "none"));
    expect((await ok(read(template.id, token))).files).toBe(1);
    const content = await load(filesOf(template.id), token);
    expect(await content.text()).toBe("Inhalt des Plans");
    expect(await saved({ projectId: project }, token)).toMatchObject({
      files: 1,
    });
  });
});

describe("a large template", () => {
  const large = randomUUID();
  const TASKS = 2_000;
  const PAGES = 200;
  let template = "";
  const state = (id: string, who: Who = "member") =>
    ok<Order>(call(who, "GET", `/template-uses/${id}`));
  const ended = (id: string, who: Who = "member") =>
    waitFor(
      () => state(id, who),
      ({ status }) => status !== "pending",
      240_000,
      1000,
    );
  const named = (name: string) =>
    sql(
      `SELECT count(*) FROM app.project WHERE workspace_id = '${ws.own}' AND name = '${name}'`,
    );

  beforeAll(async () => {
    const task = (n: string) => `md5('${large}' || ${n})::uuid`;
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${large}', '${ws.own}', 'Werk');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${large}', '${ws.own}', 'project', '${ids.member}', ${role("project_manager")});
BEGIN;
INSERT INTO app.task (id, workspace_id, title, description, status_id, created_at)
  SELECT ${task("n")}, '${ws.own}', 'Schritt ' || n, CASE WHEN n % 10 = 0 THEN 'Nach :ref[x]{task="' || ${task("(n - 1)")} || '"}' ELSE repeat('Text ', 40) END,
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' ORDER BY position LIMIT 1),
         timestamptz '2026-01-01' + n * interval '1 minute' FROM generate_series(1, ${TASKS}) n;
INSERT INTO app.task_project (task_id, project_id, workspace_id, position)
  SELECT ${task("n")}, '${large}', '${ws.own}', n FROM generate_series(1, ${TASKS}) n;
COMMIT;
INSERT INTO app.task_label (task_id, label_id, workspace_id) SELECT ${task("n")}, '${label.red}', '${ws.own}' FROM generate_series(1, ${TASKS}) n;
INSERT INTO app.task_parent (task_id, parent_id, workspace_id)
  SELECT ${task("n")}, ${task("(n - n % 5)")}, '${ws.own}' FROM generate_series(5, ${TASKS}) n WHERE n % 5 > 0;
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id)
  SELECT ${task("n")}, ${task("(n - 1)")}, '${ws.own}' FROM generate_series(2, ${TASKS}, 2) n;`);
    admin(
      pageRows(
        ws.own,
        Array.from({ length: PAGES }, (_, i) => ({
          ...{ id: randomUUID(), place: large, title: `Blatt ${i}` },
        })),
      ),
    );
  }, 120_000);
  // Every other test takes the templates of the workspace away.
  beforeEach(async () => {
    template = (await saved({ projectId: large })).id;
  }, 120_000);

  it("is made by the worker and appears once it is finished", async () => {
    const before = noise();
    const order = await ok<Order>(
      apply(template, { name: "Zweites Werk" }),
      202,
    );
    expect(order).toMatchObject({
      ...{ status: "pending", reason: null, result: null, kind: "project" },
      name: "Zweites Werk",
    });
    await refused(call("owner", "GET", `/template-uses/${order.id}`), 404);
    const token = tokenWith(levels("manage", "manage"));
    await refused(call(token, "GET", `/template-uses/${order.id}`), 404);
    // Whatever is there of the project is there as a whole.
    const seen = new Set<string>();
    const end = await waitFor(
      async () => {
        seen.add(
          sql(`SELECT count(tp.task_id) FROM app.project p LEFT JOIN app.task_project tp ON tp.project_id = p.id
                WHERE p.workspace_id = '${ws.own}' AND p.name = 'Zweites Werk' GROUP BY p.id`),
        );
        return state(order.id);
      },
      ({ status }) => status !== "pending",
      240_000,
      500,
    );
    expect(end).toMatchObject({ status: "done", reason: null });
    expect(
      [...seen].filter((count) => !["", String(TASKS)].includes(count)),
    ).toEqual([]);
    expect(end.result).toMatchObject({ tasks: TASKS, pages: PAGES });
    const { id } = end.result!;
    expect(structure(id)).toEqual(structure(large));
    expect(sql(`SELECT count(*) FROM app.page WHERE place_id = '${id}'`)).toBe(
      String(PAGES),
    );
    expect(noise()).toBe(before);
    // Within two minutes, far below the time after which a job counts as abandoned.
    const { createdAt, finishedAt } = end as unknown as Record<string, string>;
    expect(Date.parse(finishedAt!) - Date.parse(createdAt!)).toBeLessThan(
      120_000,
    );
  }, 300_000);

  it("is there once when the worker crashes while it makes it", async () => {
    const order = await ok<Order>(
      apply(template, { name: "Drittes Werk" }),
      202,
    );
    await waitFor(
      async () =>
        sql(
          "SELECT count(*) FROM app.job WHERE type = 'templates.use' AND status = 'running'",
        ),
      (count) => count !== "0",
      60_000,
      50,
    );
    await killWorker();
    try {
      expect(named("Drittes Werk")).toBe("0");
      expect(await state(order.id)).toMatchObject({ status: "pending" });
      // The job is taken over after minutes, so let them have passed.
      sql(
        `UPDATE app.job SET locked_at = now() - interval '1 hour' WHERE type = 'templates.use' AND status = 'running'`,
      );
    } finally {
      await startWorker();
    }
    expect(await ended(order.id)).toMatchObject({ status: "done" });
    expect(named("Drittes Werk")).toBe("1");
  }, 360_000);

  it("is not made with a right, a token or a template that has ended", async () => {
    const token = tokenWith(levels("manage", "manage"));
    await killWorker();
    let byToken: Order;
    let withoutRight: Order;
    try {
      byToken = await ok<Order>(apply(template, { name: "Token" }, token), 202);
      withoutRight = await ok<Order>(
        apply(template, { name: "Gast" }, "friend"),
        202,
      );
      admin(`UPDATE app.api_token SET revoked_at = now() WHERE id = '${token.id}';
UPDATE app.workspace_member SET role_id = ${role("guest")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`);
    } finally {
      await startWorker();
    }
    expect(await ended(withoutRight.id, "friend")).toMatchObject({
      ...{ status: "failed", result: null, reason: "not_found" },
    });
    admin(
      `UPDATE app.workspace_member SET role_id = ${role("member")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
    );
    // Nobody can ask for that of a token that is gone, so the next cleanup ends it.
    await waitFor(
      async () =>
        sql(
          `SELECT status FROM app.job WHERE type = 'templates.use' AND payload ->> 'useId' = '${byToken.id}'`,
        ),
      (status) => status === "done",
      60_000,
      200,
    );
    sql("SELECT app.clean_template_uses()");
    expect(
      sql(
        `SELECT concat_ws(' ', status, reason) FROM app.template_use WHERE id = '${byToken.id}'`,
      ),
    ).toBe("failed internal");
    expect([named("Token"), named("Gast")]).toEqual(["0", "0"]);
    // What ended long ago is forgotten.
    sql(
      `UPDATE app.template_use SET finished_at = now() - interval '8 days' WHERE id = '${byToken.id}'`,
    );
    sql("SELECT app.clean_template_uses()");
    expect(
      sql(`SELECT count(*) FROM app.template_use WHERE id = '${byToken.id}'`),
    ).toBe("0");
  }, 360_000);
});
