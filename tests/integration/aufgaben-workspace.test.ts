import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// The tasks of all projects in a workspace and their counts, through the API. Everything is created
// and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits every project
  "reader", // reads the first project only
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
// The token "single" belongs to the editor and reaches the first project only.
type Who = Name | "single";
const byName = <T>(make: () => T) =>
  Object.fromEntries([...names, "single"].map((n) => [n, make()])) as Record<
    Who,
    T
  >;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = {
  open: randomUUID(),
  hidden: randomUUID(), // from the reader and the restricted token
  archived: randomUUID(),
  foreign: randomUUID(),
};
const section = { open: randomUUID(), hidden: randomUUID() };
const label = { a: randomUUID(), foreign: randomUUID() };
const field = {
  number: randomUUID(), // in the open project
  options: randomUUID(), // in the open project
  hidden: randomUUID(), // a checkbox of the hidden project only
};
const option = { first: randomUUID(), second: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = Record<string, unknown> & { id: string; title: string };
type Group = { value: string | boolean | null; count: number };
type Page = { data: Task[]; nextCursor: string | null };

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

// Created in this order, a minute apart.
const tasks = {
  both: {
    in: { open: section.open, hidden: section.hidden },
    values: `assignee_id = '${ids.editor}', priority = 'high', deadline_date = '${day(-3)}'`,
  },
  plain: {
    in: { open: null },
    values: `priority = 'urgent', deadline_date = '${day(0)}'`,
  },
  aside: {
    in: { hidden: null },
    values: `deadline_date = '${day(40)}'`,
  },
  shelved: { in: { archived: null }, values: "priority = 'low'" },
  partly: {
    in: { open: null, archived: null },
    values: `deadline_at = '${day(7)}T10:00:00Z', deadline_time_zone = 'UTC'`,
  },
  finished: {
    in: { open: null, hidden: null },
    values: `deadline_date = '${day(-1)}', status_id = (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND is_default_done)`,
  },
  deleted: { in: { open: section.open }, values: "deleted_at = now()" },
  foreign: { in: { foreign: null }, values: "priority = 'high'" },
} satisfies Record<
  string,
  {
    in: Partial<Record<keyof typeof project, string | null>>;
    values: string;
  }
>;
type Title = keyof typeof tasks;
const titles = Object.keys(tasks) as Title[];
const taskId = Object.fromEntries(
  titles.map((title) => [title, randomUUID()]),
) as Record<Title, string>;
/** What an account finds without a filter, in the order of creation. */
const VISIBLE: Partial<Record<Who, Title[]>> = {
  editor: ["both", "plain", "aside", "partly", "finished"],
  reader: ["both", "plain", "partly", "finished"],
  single: ["both", "plain", "partly", "finished"],
  member: [],
};

const request = (url: string, who: Who = "editor") =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    headers: { Authorization: `Bearer ${tokens[who].token}` },
  });
async function ok<T>(url: string, who?: Who): Promise<T> {
  const response = await request(url, who);
  const body = await response.json();
  expect(response.status, `${url} ${JSON.stringify(body)}`).toBe(200);
  return body;
}
async function refusal(url: string, status: number, who?: Who) {
  const response = await request(url, who);
  const body = await response.json();
  expect(response.status, `${url} ${JSON.stringify(body)}`).toBe(status);
  return body.error as { message: string; field?: string };
}
type Filter = Record<string, string>;
const url = (path: "tasks" | "task-counts", query: Filter, id = ws.own) =>
  `/workspaces/${id}/${path}?${new URLSearchParams(query)}`;
const list = async (query: Filter = {}, who?: Who) =>
  (await ok<Page>(url("tasks", { limit: "100", ...query }), who)).data;
const found = async (query: Filter = {}, who?: Who) =>
  (await list({ fields: "title", ...query }, who)).map(({ title }) => title);
const count = async (groupBy: string, filter: Filter = {}, who?: Who) =>
  (await ok<{ data: Group[] }>(url("task-counts", { ...filter, groupBy }), who))
    .data;
const sorted = (groups: Group[]) =>
  [...groups].sort((a, b) => String(a.value).localeCompare(String(b.value)));

const forgetRequests = () =>
  psql(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
beforeEach(() => {
  forgetRequests();
});

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const workspaceOf = (name: string) =>
    name === "foreign" ? ws.other : ws.own;
  const placements = titles.flatMap((title) =>
    Object.entries(tasks[title].in).map(([name, sectionId]) => ({
      title,
      name: name as keyof typeof project,
      sectionId,
    })),
  );
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-workspace-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Alle 1 ${run}'), ('${ws.other}', 'Alle 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${project.open}', '${ws.own}', 'Offen', NULL), ('${project.hidden}', '${ws.own}', 'Verborgen', NULL),
  ('${project.archived}', '${ws.own}', 'Archiv', now()), ('${project.foreign}', '${ws.other}', 'Fremd', NULL);
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${(["open", "hidden", "archived"] as const).map((name) => `('${project[name]}', '${ws.own}', '${ids.editor}', ${role("project_editor")})`).join(",")},
  ('${project.open}', '${ws.own}', '${ids.reader}', ${role("project_viewer")}),
  ('${project.foreign}', '${ws.other}', '${ids.outsider}', ${role("project_editor")});
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label.a}', '${ws.own}', 'A', 1, 'red'), ('${label.foreign}', '${ws.other}', 'A', 1, 'red');
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${section.open}', '${ws.own}', '${project.open}', 'S', 1), ('${section.hidden}', '${ws.own}', '${project.hidden}', 'S', 1);
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${field.number}', '${ws.own}', 'Aufwand', 'number'), ('${field.options}', '${ws.own}', 'Kanal', 'multi_select');
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES
  ('${field.hidden}', '${ws.own}', '${project.hidden}', 'Geheim', 'checkbox');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES
  ('${option.first}', '${ws.own}', '${field.options}', 'Eins', 'red', 1), ('${option.second}', '${ws.own}', '${field.options}', 'Zwei', 'red', 2);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required) VALUES
  ('${ws.own}', '${project.open}', '${field.number}', 'task', 1, true),
  ('${ws.own}', '${project.open}', '${field.options}', 'task', 2, false),
  ('${ws.own}', '${project.hidden}', '${field.hidden}', 'task', 1, false);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'alle ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.editor}', 'alle single ${run}', '${tokens.single.hash}', '${tokens.single.displayPrefix}', '{}', ARRAY['${project.open}']::uuid[]);
BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id, position) VALUES
  ${placements.map(({ title, name, sectionId }, i) => `('${taskId[title]}', '${project[name]}', '${workspaceOf(name)}', ${sectionId ? `'${sectionId}'` : "NULL"}, ${100 - i})`).join(",")};
INSERT INTO app.task (id, workspace_id, title, status_id, created_at) VALUES
  ${titles
    .map((title, i) => {
      const workspace = title === "foreign" ? ws.other : ws.own;
      return `('${taskId[title]}', '${workspace}', '${title}',
    (SELECT id FROM app.task_status WHERE workspace_id = '${workspace}' AND category = 'open' ORDER BY position LIMIT 1),
    now() - interval '1 day' + interval '${i} minutes')`;
    })
    .join(",")};
COMMIT;
${titles.map((title) => `UPDATE app.task SET ${tasks[title].values} WHERE id = '${taskId[title]}';`).join("\n")}
INSERT INTO app.task_label (task_id, workspace_id, label_id) VALUES
  ('${taskId.both}', '${ws.own}', '${label.a}'), ('${taskId.aside}', '${ws.own}', '${label.a}'),
  ('${taskId.deleted}', '${ws.own}', '${label.a}'), ('${taskId.foreign}', '${ws.other}', '${label.foreign}');
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, number_value, option_ids, boolean_value) VALUES
  ('${ws.own}', '${field.number}', 'number', '${taskId.both}', 8, NULL, NULL),
  ('${ws.own}', '${field.number}', 'number', '${taskId.partly}', 3, NULL, NULL),
  ('${ws.own}', '${field.options}', 'multi_select', '${taskId.partly}', NULL, ARRAY['${option.second}']::uuid[], NULL),
  ('${ws.own}', '${field.options}', 'multi_select', '${taskId.plain}', NULL, ARRAY['${option.second}', '${option.first}']::uuid[], NULL),
  ('${ws.own}', '${field.hidden}', 'checkbox', '${taskId.both}', NULL, NULL, true);
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES
  ('${taskId.plain}', '${taskId.aside}', '${ws.own}'), ('${taskId.partly}', '${taskId.finished}', '${ws.own}');
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES
  ('${taskId.plain}', '${taskId.both}', '${ws.own}'), ('${taskId.partly}', '${taskId.aside}', '${ws.own}');
BEGIN;
SELECT set_config('buketz.acting_account', '${ids.editor}', true) \\g /dev/null
INSERT INTO app.task_claim (task_id, workspace_id, expires_at) VALUES
  ('${taskId.both}', '${ws.own}', now() + interval '1 hour');
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  forgetRequests();
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("the tasks of a workspace", () => {
  it("come from every project the account sees, each of them once", async () => {
    for (const [who, expected] of Object.entries(VISIBLE)) {
      expect(await found({}, who as Who), who).toEqual(expected);
    }
  });

  it("name the visible projects only, and how many others there are", async () => {
    const both = async (who: Who) =>
      (await list({ fields: "title,projects,hiddenProjects" }, who)).find(
        ({ title }) => title === "both",
      );
    const open = { id: project.open, name: "Offen" };
    expect(await both("editor")).toEqual({
      title: "both",
      projects: [open, { id: project.hidden, name: "Verborgen" }],
      hiddenProjects: 0,
    });
    for (const who of ["reader", "single"] as const) {
      expect(await both(who), who).toEqual({
        title: "both",
        projects: [open],
        hiddenProjects: 1,
      });
    }
  });

  it("are 404 for who is no member of the workspace", async () => {
    for (const [id, who] of [
      [ws.own, "outsider"],
      [ws.other, "editor"],
      [ws.other, "single"],
      [randomUUID(), "editor"],
    ] as const) {
      await refusal(url("tasks", {}, id), 404, who);
      await refusal(url("task-counts", { groupBy: "status" }, id), 404, who);
    }
    expect(await count("status", {}, "member")).toEqual([]);
  });

  it("leave out archived projects unless one is asked for", async () => {
    expect(await found({ project: project.archived })).toEqual([
      "shelved",
      "partly",
    ]);
    expect(
      await found({ project: `${project.archived},${project.hidden}` }),
    ).toEqual(["both", "aside", "shelved", "partly", "finished"]);
    expect(await count("project", { project: project.archived })).toEqual([
      { value: project.archived, count: 2 },
    ]);
    const partly = (await list({ fields: "title,projects" })).find(
      ({ title }) => title === "partly",
    );
    expect(partly!.projects).toEqual([
      { id: project.archived, name: "Archiv" },
      { id: project.open, name: "Offen" },
    ]);
  });

  it("have the core fields and the projects without a projection", async () => {
    expect(Object.keys((await list())[0]!).sort()).toEqual([
      "id",
      "projects",
      "status",
      "title",
      "version",
    ]);
    const all = await list({ fields: "missingFields,description" }, "reader");
    expect(Object.keys(all[1]!).sort()).toEqual([
      "description",
      "missingFields",
    ]);
    expect(all[1]!.missingFields).toMatchObject([{ id: field.number }]);
    await refusal(url("tasks", { fields: "section" }), 400);
  });
});

describe("filtering the tasks of a workspace", () => {
  it("matches the same as in a project", async () => {
    const custom = (id: string, value: unknown) => ({
      customFields: JSON.stringify({ [id]: value }),
    });
    for (const [filter, expected] of [
      [{ assignee: "me" }, ["both"]],
      [{ assignee: ids.editor }, ["both"]],
      [{ assignee: ids.reader }, []],
      [{ assignee: "none" }, ["plain", "aside", "partly", "finished"]],
      [
        { assignee: "me,none" },
        ["both", "plain", "aside", "partly", "finished"],
      ],
      [{ priority: "high,urgent" }, ["both", "plain"]],
      [{ statusCategory: "done" }, ["finished"]],
      [{ statusCategory: "discarded" }, []],
      [{ label: label.a }, ["both", "aside"]],
      [
        { label: `none,${label.a}` },
        ["both", "plain", "aside", "partly", "finished"],
      ],
      [{ label: "none" }, ["plain", "partly", "finished"]],
      [{ blocked: "true" }, ["plain"]],
      [{ blocked: "false" }, ["both", "aside", "partly", "finished"]],
      [{ claimed: "true" }, ["both"]],
      [{ milestone: "true" }, []],
      [{ incomplete: "true" }, ["plain", "finished"]],
      [{ incomplete: "false" }, ["both", "aside", "partly"]],
      [{ parent: taskId.both }, ["plain"]],
      [{ parent: "none" }, ["both", "aside", "finished"]],
      [{ section: section.open }, ["both"]],
      [{ section: "none" }, ["plain", "aside", "partly", "finished"]],
      [custom(field.number, 8), ["both"]],
      [
        custom(field.number, [3, null]),
        ["plain", "aside", "partly", "finished"],
      ],
      [custom(field.options, option.second), ["plain", "partly"]],
      [custom(field.hidden, true), ["both"]],
      [{ deadline: "none" }, []],
      [{ deadline: "overdue" }, ["both"]],
      [{ deadline: "past" }, ["finished"]],
      [{ deadline: "today" }, ["plain"]],
      [{ deadline: "later" }, ["aside"]],
      // Seven days ahead is always in the next week.
      [{ deadline: "nextWeek" }, ["partly"]],
      [{ deadline: day(0) }, ["both", "plain", "finished"]],
    ] as [Filter, Title[]][]) {
      expect(await found(filter), JSON.stringify(filter)).toEqual(expected);
    }
    // What is mine depends on who asks.
    expect(await found({ assignee: "me" }, "single")).toEqual(["both"]);
    expect(await found({ assignee: "me" }, "reader")).toEqual([]);
  });

  it("treats an id the account does not see like an unknown one", async () => {
    for (const filter of ["project", "section", "parent", "status", "label"]) {
      const hidden = {
        project: project.hidden,
        section: section.hidden,
        parent: taskId.aside,
        status: randomUUID(),
        label: label.foreign,
      }[filter]!;
      for (const id of [hidden, randomUUID()]) {
        for (const who of ["reader", "single"] as const) {
          expect(await found({ [filter]: id }, who), filter).toEqual([]);
          expect(await count("project", { [filter]: id }, who)).toEqual([]);
        }
      }
    }
    expect(await found({ project: project.foreign })).toEqual([]);
    // A section counts only in the project that is asked for.
    expect(
      await found({ project: project.hidden, section: section.open }),
    ).toEqual([]);
    // The parent is hidden, but there is one.
    expect(await found({ parent: "none" }, "reader")).toEqual([
      "both",
      "finished",
    ]);
  });

  it("refuses a field of a hidden project like an unknown one", async () => {
    const attempts = (id: string) => [
      url("tasks", { customFields: `{"${id}": true}` }),
      url("tasks", { sort: `customFields.${id}` }),
      url("task-counts", { groupBy: `customFields.${id}` }),
    ];
    const known = attempts(field.hidden);
    const unknown = attempts(randomUUID());
    for (const who of ["reader", "single"] as const) {
      for (const [i, attempt] of known.entries()) {
        const strip = ({
          message,
          field,
        }: Awaited<ReturnType<typeof refusal>>) =>
          [message.replace(/'[0-9a-f-]{36}'/, ""), field] as const;
        expect(strip(await refusal(attempt, 400, who))).toEqual(
          strip(await refusal(unknown[i]!, 400, who)),
        );
      }
    }
    for (const attempt of known) await ok(attempt);
  });

  it("refuses what is no valid filter", async () => {
    for (const [name, value] of [
      ["deadline", "soon"],
      ["priority", "highest"],
      ["project", "x"],
      ["assignee", "you"],
    ] as const) {
      expect(
        (await refusal(url("tasks", { [name]: value }), 400)).field,
      ).toMatch(new RegExp(`^${name}`));
    }
  });
});

describe("the order of the tasks of a workspace", () => {
  it("puts empty values last and pages without gap or duplicate", async () => {
    for (const [sort, asc, desc] of [
      [
        "createdAt",
        ["both", "plain", "aside", "partly", "finished"],
        ["finished", "partly", "aside", "plain", "both"],
      ],
      ["priority", null, ["plain", "both"]],
      [
        "deadline",
        ["both", "finished", "plain", "partly", "aside"],
        ["aside", "partly", "plain", "finished", "both"],
      ],
      ["position", ["finished", "partly", "aside", "plain", "both"], null],
      ["updatedAt", null, null],
      [`customFields.${field.number}`, ["partly", "both"], ["both", "partly"]],
      [
        `customFields.${field.options}`,
        ["plain", "partly"],
        ["partly", "plain"],
      ],
    ] as [string, Title[] | null, Title[] | null][]) {
      for (const [order, expected] of [
        ["asc", asc],
        ["desc", desc],
      ] as const) {
        const all = await found({ sort, order });
        expect([...all].sort()).toEqual([...VISIBLE.editor!].sort());
        expect(all.slice(0, expected?.length ?? 0), `${sort} ${order}`).toEqual(
          expected ?? [],
        );
        const paged: string[] = [];
        let cursor: string | null = null;
        do {
          const page: Page = await ok(
            url("tasks", {
              sort,
              order,
              limit: "2",
              fields: "title",
              ...(cursor ? { cursor } : {}),
            }),
          );
          paged.push(...page.data.map(({ title }) => title));
          cursor = page.nextCursor;
        } while (cursor && paged.length < 20);
        expect(paged, `${sort} ${order}`).toEqual(all);
      }
      forgetRequests();
    }
  });

  it("tells who may not edit no time in the cursor", async () => {
    const key = async (sort: string, who: Who) => {
      const { nextCursor } = await ok<Page>(
        url("tasks", { sort, limit: "1" }),
        who,
      );
      return JSON.parse(Buffer.from(nextCursor!, "base64url").toString()).key;
    };
    expect(await key("createdAt", "reader")).toBeNull();
    // Days since 1970, not microseconds.
    expect(await key("updatedAt", "reader")).toMatch(/^\d{5}$/);
    expect(await key("updatedAt", "editor")).toMatch(/^\d{16}$/);
  });

  it("refuses a cursor of another order", async () => {
    const { nextCursor } = await ok<Page>(url("tasks", { limit: "1" }));
    for (const query of [
      { sort: "deadline", cursor: nextCursor! },
      { cursor: "x" },
    ] as Filter[]) {
      expect((await refusal(url("tasks", query), 400)).field).toBe("cursor");
    }
  });
});

describe("counting the tasks of a workspace", () => {
  it("counts by project and section without telling of hidden ones", async () => {
    expect(sorted(await count("project"))).toEqual(
      sorted([
        { value: project.open, count: 4 },
        { value: project.hidden, count: 3 },
      ]),
    );
    expect(sorted(await count("section"))).toEqual(
      sorted([
        { value: section.open, count: 1 },
        { value: section.hidden, count: 1 },
        // In two projects without a section, but one task.
        { value: null, count: 4 },
      ]),
    );
    for (const who of ["reader", "single"] as const) {
      expect(await count("project", {}, who), who).toEqual([
        { value: project.open, count: 4 },
      ]);
      expect(sorted(await count("section", {}, who)), who).toEqual(
        sorted([
          { value: section.open, count: 1 },
          { value: null, count: 3 },
        ]),
      );
    }
  });

  it("gives as many as the list with the filter of the group, for every member", async () => {
    const byField = `customFields.${field.hidden}`;
    const filters: Filter[] = [
      {},
      { statusCategory: "open", priority: "high,urgent,none" },
      { label: `none,${label.a}`, blocked: "false" },
      { project: `${project.open},${project.archived}` },
    ];
    for (const who of ["editor", "reader", "single"] as const) {
      for (const filter of filters) {
        for (const groupBy of [
          "project",
          "section",
          "status",
          "assignee",
          "priority",
          "type",
          "deadline",
          ...(who === "editor" ? [byField] : []),
        ]) {
          // Else the filter of the group would take the place of the other.
          if (groupBy in filter) continue;
          for (const { value, count: expected } of await count(
            groupBy,
            filter,
            who,
          )) {
            const narrowed =
              groupBy === byField
                ? { customFields: JSON.stringify({ [field.hidden]: value }) }
                : { [groupBy]: String(value ?? "none") };
            expect(
              await found({ ...filter, ...narrowed }, who),
              `${who} ${groupBy} ${value} ${JSON.stringify(filter)}`,
            ).toHaveLength(expected);
          }
        }
        forgetRequests();
      }
    }
  });

  it("puts every deadline in one period", async () => {
    expect(sorted(await count("deadline"))).toEqual(
      sorted([
        { value: "overdue", count: 1 },
        { value: "past", count: 1 },
        { value: "today", count: 1 },
        { value: "nextWeek", count: 1 },
        { value: "later", count: 1 },
      ]),
    );
    expect(await count("deadline", { priority: "low" })).toEqual([]);
    expect(await count("deadline", { project: project.archived })).toEqual(
      expect.arrayContaining([{ value: null, count: 1 }]),
    );
  });

  it("names the grouping that is not possible", async () => {
    for (const groupBy of ["label", `customFields.${field.number}`]) {
      expect((await refusal(url("task-counts", { groupBy }), 400)).field).toBe(
        "groupBy",
      );
    }
  });
});

describe("the views behind it", () => {
  const VIEWS = ["visible_task", "visible_task_label", "visible_task_value"];
  const as = (who: Name | null, sql: string) =>
    psqlSession(
      "buketz_app",
      `BEGIN;
SELECT set_config('buketz.acting_account', '${who ? ids[who] : ""}', true) \\g /dev/null
${sql}
ROLLBACK;`,
    );

  it("show what the tables show the account", () => {
    const own = `workspace_id IN ('${ws.own}', '${ws.other}')`;
    const inOwn = `task_id IN (SELECT id FROM app.task WHERE ${own})`;
    const seen = Object.fromEntries(
      [...names, null].map((who) => [
        who ?? "nobody",
        as(
          who,
          `SELECT count(*) FROM app.visible_task WHERE ${own};
SELECT count(*) FROM app.task WHERE ${own};
SELECT count(*) FROM app.visible_task_label WHERE label_id IN ('${label.a}', '${label.foreign}');
SELECT count(*) FROM app.task_label WHERE label_id IN ('${label.a}', '${label.foreign}');
SELECT count(*) FROM app.visible_task_value WHERE ${inOwn};
SELECT count(*) FROM app.field_value WHERE ${inOwn};`,
        ).split("\n"),
      ]),
    );
    expect(seen).toEqual({
      editor: ["6", "6", "2", "2", "5", "5"],
      reader: ["4", "4", "1", "1", "5", "5"],
      member: ["0", "0", "0", "0", "0", "0"],
      outsider: ["1", "1", "1", "1", "0", "0"],
      nobody: ["0", "0", "0", "0", "0", "0"],
    });
  });

  it("cannot be written through", () => {
    for (const view of VIEWS) {
      expect(as("editor", `DELETE FROM app.${view};`)).toContain(
        `permission denied for view ${view}`,
      );
    }
    expect(
      as("editor", "UPDATE app.visible_task SET milestone = true;"),
    ).toContain("permission denied for view visible_task");
  });
});
