import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Filters and counts of the tasks of a project, through the API. Everything is created and removed
// with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits all projects
  "reader", // reads the projects
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
// The first holds the fixtures, the second tasks that must not count, the third the overdue ones.
const projects = [randomUUID(), randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const label = { a: randomUUID(), b: randomUUID() };
const section = randomUUID();
const field = {
  select: randomUUID(),
  person: randomUUID(),
  checkbox: randomUUID(),
  text: randomUUID(),
  elsewhere: randomUUID(), // a single_select of the second project only
};
const option = { a: randomUUID(), b: randomUUID() };
let done = "";
let type = "";

type Task = Record<string, unknown> & {
  id: string;
  title: string;
  version: number;
  customFields: Record<string, unknown>;
};
type Group = { value: string | boolean | null; count: number };

const request = (
  method: "GET" | "POST" | "DELETE",
  url: string,
  who: Name = "editor",
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(
  url: string,
  status: number,
  field?: string,
  who: Name = "editor",
) {
  const response = await request("GET", url, who);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  if (field) expect(body.error.field).toBe(field);
}

const tasks = (project: string) => `/projects/${project}/tasks`;
const counts = (project: string) => `/projects/${project}/task-counts`;
const create = async (
  project: string,
  body: { title: string } & Record<string, unknown>,
) => ok<Task>(await request("POST", tasks(project), "editor", body), 201);
const query = (filter: Record<string, string>) =>
  new URLSearchParams(filter).toString();
const listed = async (
  filter: Record<string, string> = {},
  who: Name = "editor",
  project: string = projects[0],
) =>
  (
    await ok<{ data: Task[] }>(
      await request(
        "GET",
        `${tasks(project)}?${query(filter)}&limit=100&fields=id,title,section,status,assignee,priority,type,customFields`,
        who,
      ),
    )
  ).data;
const titles = async (
  filter: Record<string, string>,
  project: string = projects[0],
) => (await listed(filter, "editor", project)).map(({ title }) => title).sort();
const counted = async (
  groupBy: string,
  filter: Record<string, string> = {},
  who: Name = "editor",
) =>
  (
    await ok<{ data: Group[] }>(
      await request(
        "GET",
        `${counts(projects[0])}?${query({ ...filter, groupBy })}`,
        who,
      ),
    )
  ).data;

/** The groups as they follow from the list. */
function tally(rows: Task[], groupBy: string): Group[] {
  const groups = new Map<Group["value"], number>();
  for (const row of rows) {
    const value = (
      groupBy.startsWith("customFields.")
        ? (row.customFields[groupBy.slice("customFields.".length)] ?? null)
        : row[groupBy]
    ) as Group["value"];
    groups.set(value, (groups.get(value) ?? 0) + 1);
  }
  return [...groups].map(([value, count]) => ({ value, count }));
}
const sorted = (groups: Group[]) =>
  [...groups].sort((a, b) => String(a.value).localeCompare(String(b.value)));

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const instant = (minutes: number) => ({
  at: new Date(Date.now() + minutes * 60_000).toISOString(),
  timeZone: "Europe/Berlin",
});
const utc = (at: string) => ({ at, timeZone: "UTC" });

beforeAll(async () => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name) =>
    `('${workspace}', '${ids[n]}', ${role("member")})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-filter-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Filter 1 ${run}'), ('${ws.other}', 'Filter 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["editor", "reader", "member"] as const).map((n) => member(ws.own, n)),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${projects.map((id) => `('${id}', '${ws.own}', 'P')`).join(",")}, ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    ...projects.flatMap((id) => [
      projectMember(id, ws.own, "editor", "project_editor"),
      projectMember(id, ws.own, "reader", "project_viewer"),
    ]),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label.a}', '${ws.own}', 'A', 1, 'red'), ('${label.b}', '${ws.own}', 'B', 2, 'red');
INSERT INTO app.project_section (id, workspace_id, project_id, name, position)
  VALUES ('${section}', '${ws.own}', '${projects[0]}', 'S', 1);
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${field.select}', '${ws.own}', 'Stufe', 'single_select'), ('${field.person}', '${ws.own}', 'Prüfer', 'person'),
  ('${field.checkbox}', '${ws.own}', 'Geprüft', 'checkbox'), ('${field.text}', '${ws.own}', 'Notiz', 'text'),
  ('${field.elsewhere}', '${ws.own}', 'Fremd', 'single_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES
  ('${option.a}', '${ws.own}', '${field.select}', 'Eins', 'red', 1), ('${option.b}', '${ws.own}', '${field.select}', 'Zwei', 'red', 2);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws.own}', '${projects[0]}', '${field.select}', 'task', 1),
  ('${ws.own}', '${projects[0]}', '${field.person}', 'task', 2),
  ('${ws.own}', '${projects[0]}', '${field.checkbox}', 'task', 3),
  ('${ws.own}', '${projects[0]}', '${field.text}', 'task', 4),
  ('${ws.own}', '${projects[1]}', '${field.elsewhere}', 'task', 1);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'filter ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
  done = psql(
    "postgres",
    `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'done'`,
  );
  type = psql(
    "postgres",
    `SELECT id FROM app.task_type WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1`,
  );

  const a = await create(projects[0], {
    title: "a",
    priority: "high",
    type,
    labels: [label.a],
    assignee: ids.editor,
    deadline: { date: "2030-01-15" },
    customFields: {
      [field.select]: option.a,
      [field.person]: ids.reader,
      [field.checkbox]: true,
    },
  });
  await create(projects[0], {
    title: "b",
    priority: "low",
    status: done,
    labels: [label.a, label.b],
    deadline: utc("2030-01-15T23:59:59.999Z"),
    customFields: { [field.select]: option.b, [field.checkbox]: false },
  });
  await create(projects[0], {
    title: "c",
    labels: [label.b],
    deadline: utc("2030-01-16T00:00:00.000Z"),
  });
  await create(projects[0], { title: "d", deadline: { date: "2030-01-16" } });
  const e = await create(projects[0], { title: "e" });
  await create(projects[1], { title: "only elsewhere", priority: "high" });
  const gone = await create(projects[0], {
    title: "deleted",
    priority: "high",
    labels: [label.a],
    customFields: { [field.checkbox]: true },
  });
  const removed = await request(
    "DELETE",
    `/tasks/${gone.id}`,
    "editor",
    undefined,
    {
      "If-Match": `"${gone.version}"`,
    },
  );
  expect(removed.status).toBe(200);
  // e is in two projects, a has a section.
  psql(
    "postgres",
    `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${e.id}', '${projects[1]}', '${ws.own}')`,
  );
  psql(
    "postgres",
    `UPDATE app.task_project SET section_id = '${section}' WHERE task_id = '${a.id}' AND project_id = '${projects[0]}'`,
  );

  const overdue = projects[2];
  await create(overdue, { title: "yesterday", deadline: { date: day(-1) } });
  await create(overdue, { title: "today", deadline: { date: day(0) } });
  await create(overdue, { title: "just passed", deadline: instant(-1) });
  await create(overdue, { title: "ahead", deadline: instant(60) });
  await create(overdue, {
    title: "done",
    status: done,
    deadline: { date: day(-1) },
  });
  await create(overdue, { title: "without" });
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("filtering tasks", () => {
  it("filters by priority", async () => {
    expect(await titles({ priority: "high" })).toEqual(["a"]);
    expect(await titles({ priority: "high,low" })).toEqual(["a", "b"]);
    expect(await titles({ priority: "none" })).toEqual(["c", "d", "e"]);
  });

  it("filters by the empty value, also together with values", async () => {
    expect(await titles({ assignee: "none" })).toEqual(["b", "c", "d", "e"]);
    expect(await titles({ assignee: `none,${ids.editor}` })).toHaveLength(5);
    expect(await titles({ type: "none" })).toEqual(["b", "c", "d", "e"]);
    expect(await titles({ type })).toEqual(["a"]);
    expect(await titles({ label: "none" })).toEqual(["d", "e"]);
    expect(await titles({ label: label.b })).toEqual(["b", "c"]);
    expect(await titles({ label: `none,${label.b}` })).toEqual([
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("cuts a deadline at the end of the day in UTC, all day or timed", async () => {
    expect(await titles({ deadline: "2030-01-14" })).toEqual([]);
    expect(await titles({ deadline: "2030-01-15" })).toEqual(["a", "b"]);
    expect(await titles({ deadline: "2030-01-16" })).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(await titles({ deadline: "none" })).toEqual(["e"]);
  });

  it("counts as overdue only open tasks whose deadline has passed", async () => {
    expect(await titles({ deadline: "overdue" }, projects[2])).toEqual([
      "just passed",
      "yesterday",
    ]);
  });

  it("keeps filters while following the cursor", async () => {
    const filter = { deadline: "2030-01-16", label: `none,${label.b}` };
    const url = `${tasks(projects[0])}?${query(filter)}&sort=deadline&limit=1&fields=title`;
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const next: { data: Task[]; nextCursor: string | null } = await ok(
        await request("GET", cursor ? `${url}&cursor=${cursor}` : url),
      );
      seen.push(...next.data.map(({ title }) => title));
      cursor = next.nextCursor;
    } while (cursor);
    expect(seen).toEqual(["b", "c", "d"]);
  });

  it("refuses what is no valid filter", async () => {
    // A list names the value that is wrong by its place.
    for (const [name, value, field] of [
      ["priority", "highest", "priority.0"],
      ["deadline", "soon", "deadline"],
      ["deadline", "2030-02-30", "deadline"],
      ["deadline", "0000-01-01", "deadline"],
    ] as const) {
      await refusal(`${tasks(projects[0])}?${name}=${value}`, 400, field);
      await refusal(
        `${counts(projects[0])}?groupBy=status&${name}=${value}`,
        400,
        field,
      );
    }
  });
});

describe("counting tasks", () => {
  const groupings = [
    "section",
    "status",
    "assignee",
    "priority",
    "type",
    `customFields.${field.select}`,
    `customFields.${field.person}`,
    `customFields.${field.checkbox}`,
  ];

  it("gives the groups of the list with the same filters, for every member", async () => {
    const filters: Record<string, string>[] = [
      {},
      { label: `none,${label.a}` },
      { deadline: "2030-01-15", statusCategory: "open" },
      { priority: "none", assignee: "none", type: "none", section: "none" },
      {
        customFields: JSON.stringify({ [field.checkbox]: [false, null] }),
        blocked: "false",
        claimed: "false",
      },
    ];
    for (const who of ["editor", "reader"] as const) {
      for (const filter of filters) {
        const rows = await listed(filter, who);
        expect(rows.length).toBeGreaterThan(0);
        for (const groupBy of groupings) {
          expect(
            sorted(await counted(groupBy, filter, who)),
            `${who} ${groupBy} ${JSON.stringify(filter)}`,
          ).toEqual(sorted(tally(rows, groupBy)));
        }
      }
    }
  });

  it("forms a group of the empty values and leaves out deleted and other tasks", async () => {
    expect(sorted(await counted(`customFields.${field.checkbox}`))).toEqual(
      sorted([
        { value: true, count: 1 },
        { value: false, count: 1 },
        { value: null, count: 3 },
      ]),
    );
    expect(sorted(await counted("priority"))).toEqual(
      sorted([
        { value: "high", count: 1 },
        { value: "low", count: 1 },
        { value: "none", count: 3 },
      ]),
    );
    expect(sorted(await counted("section"))).toEqual(
      sorted([
        { value: section, count: 1 },
        { value: null, count: 4 },
      ]),
    );
    expect(await counted("status", { deadline: "overdue" })).toEqual([]);
  });

  it("is 404 for who does not see the project", async () => {
    for (const who of ["member", "outsider"] as const) {
      await refusal(
        `${counts(projects[0])}?groupBy=status`,
        404,
        undefined,
        who,
      );
      await refusal(tasks(projects[0]), 404, undefined, who);
    }
    await refusal(`${counts(foreignProject)}?groupBy=status`, 404);
  });

  it("names the grouping that is not possible", async () => {
    for (const groupBy of [
      "label",
      "title",
      "customFields.x",
      `customFields.${field.text}`,
      `customFields.${field.elsewhere}`,
      `customFields.${randomUUID()}`,
    ]) {
      await refusal(
        `${counts(projects[0])}?groupBy=${groupBy}`,
        400,
        "groupBy",
      );
    }
    await refusal(counts(projects[0]), 400, "groupBy");
    await refusal(
      `${counts(projects[0])}?groupBy=status&limit=1`,
      400,
      "limit",
    );
  });

  it("is described by OpenAPI with the filters of the list", async () => {
    const doc = await ok<{
      paths: Record<string, { get: { parameters: { name: string }[] } }>;
    }>(await request("GET", "/openapi.json"));
    const parameters = (path: string) =>
      doc.paths[`/api/v1/projects/{projectId}/${path}`]!.get.parameters.map(
        ({ name }) => name,
      );
    for (const name of ["priority", "deadline", "assignee", "type", "label"]) {
      expect(parameters("tasks")).toContain(name);
      expect(parameters("task-counts")).toContain(name);
    }
    expect(parameters("task-counts")).toContain("groupBy");
  });
});
