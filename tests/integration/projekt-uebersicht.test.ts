import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// The projects of a workspace with filter, sort, progress and counts, through the API. Everything
// is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, member of no project
  "editor", // edits every project
  "guest", // a member of bravo, and of charlie through a group
  "outsider", // owner of another workspace
] as const;
type Name = (typeof names)[number];
// The token "single" belongs to the editor and reaches alpha only.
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
  alpha: randomUUID(),
  bravo: randomUUID(),
  charlie: randomUUID(),
  delta: randomUUID(), // archived
  foreign: randomUUID(),
};
type Title = keyof typeof project;
const group = { responsible: randomUUID(), guests: randomUUID() };
const field = randomUUID();
const option = { first: randomUUID(), second: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

type Item = {
  name: string;
  progress: { done: number; total: number };
  members?: { id: string; name: string }[];
};
type Page = { data: Item[]; nextCursor: string | null };
type Group = { value: string | boolean | null; count: number };

const request = (path: string, query: object, who: Who, id = ws.own) =>
  fetch(
    new URL(
      `/api/v1/workspaces/${id}/${path}?${new URLSearchParams(query as Record<string, string>)}`,
      baseUrl,
    ),
    { headers: { Authorization: `Bearer ${tokens[who].token}` } },
  );
async function ok<T>(path: string, query: object, who: Who): Promise<T> {
  const response = await request(path, query, who);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}
async function refusedField(path: string, query: object, field: string) {
  const response = await request(path, query, "owner");
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(400);
  expect(body.error.field).toBe(field);
}
/** Every page of one entry each, so that each sort crosses all page boundaries. */
async function all(query: object = {}, who: Who = "owner") {
  const items: Item[] = [];
  let cursor: string | null = null;
  do {
    const page: Page = await ok<Page>(
      "projects",
      {
        fields: "name,progress,members",
        limit: "1",
        ...query,
        ...(cursor ? { cursor } : {}),
      },
      who,
    );
    items.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor && items.length < 20);
  return items;
}
const found = async (query: object = {}, who?: Who) =>
  (await all(query, who)).map(({ name }) => name);
const count = async (groupBy: string, query: object = {}, who: Who = "owner") =>
  Object.fromEntries(
    (
      await ok<{ data: Group[] }>("project-counts", { groupBy, ...query }, who)
    ).data.map(({ value, count }) => [String(value), count]),
  );
const statusId = (name: string, workspace = ws.own) =>
  psql(
    "postgres",
    `SELECT id FROM app.project_status WHERE workspace_id = '${workspace}' AND name = '${name}'`,
  );
/** Projects without a value come last, ordered by their id in the direction asked for. */
const byId = (titles: Title[], descending = false) => {
  const sorted = [...titles].sort((a, b) =>
    project[a].localeCompare(project[b]),
  );
  return descending ? sorted.reverse() : sorted;
};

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
  const status = (name: string) =>
    `(SELECT id FROM app.project_status WHERE workspace_id = '${ws.own}' AND name = '${name}')`;
  const member = (title: Title, n: Name, workspace = ws.own) =>
    `('${project[title]}', '${workspace}', '${ids[n]}', ${role("project_editor")})`;
  const task = (title: Title, done: boolean, deleted = false) => {
    const id = randomUUID();
    return `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project[title]}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id, deleted_at)
  SELECT '${id}', '${ws.own}', 'x', id, ${deleted ? "now()" : "NULL"} FROM app.task_status
   WHERE workspace_id = '${ws.own}' AND ${done ? "is_default_done" : "category = 'open'"} ORDER BY position LIMIT 1;
COMMIT;`;
  };
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-uebersicht-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Uebersicht 1 ${run}'), ('${ws.other}', 'Uebersicht 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.owner}', ${role("owner")}), ('${ws.own}', '${ids.editor}', ${role("member")}),
  ('${ws.own}', '${ids.guest}', ${role("guest")}), ('${ws.other}', '${ids.outsider}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name, status_id, target_date, archived_at) VALUES
  ('${project.alpha}', '${ws.own}', 'Alpha', ${status("Neu")}, '${day(-1)}', NULL),
  ('${project.bravo}', '${ws.own}', 'bravo', ${status("Im Plan")}, '${day(10)}', NULL),
  ('${project.charlie}', '${ws.own}', 'Charlie', NULL, NULL, NULL),
  ('${project.delta}', '${ws.own}', 'delta', ${status("Gefährdet")}, '${day(30)}', now()),
  ('${project.foreign}', '${ws.other}', 'Fremd', NULL, NULL, NULL);
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[member("alpha", "editor"), member("bravo", "editor"), member("charlie", "editor"), member("delta", "editor"), member("bravo", "guest"), member("foreign", "outsider", ws.other)].join(",")};
UPDATE app.project SET lead_id = '${ids.editor}' WHERE id = '${project.alpha}';
UPDATE app.project SET lead_id = '${ids.guest}' WHERE id = '${project.bravo}';
INSERT INTO app.account_group (id, workspace_id, name) VALUES
  ('${group.responsible}', '${ws.own}', 'Verantwortlich'), ('${group.guests}', '${ws.own}', 'Gäste');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES
  ('${group.guests}', '${ws.own}', '${ids.guest}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible) VALUES
  ('${project.alpha}', '${ws.own}', 'project', '${group.responsible}', ${role("project_viewer")}, true),
  ('${project.charlie}', '${ws.own}', 'project', '${group.guests}', ${role("project_viewer")}, false);
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Phase', 'single_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES
  ('${option.first}', '${ws.own}', '${field}', 'Eins', 'red', 1), ('${option.second}', '${ws.own}', '${field}', 'Zwei', 'red', 2);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position)
  SELECT '${ws.own}', p.id, '${field}', 'project', 1 FROM app.project p WHERE p.workspace_id = '${ws.own}';
INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, option_id) VALUES
  ('${ws.own}', '${field}', 'single_select', '${project.alpha}', '${option.second}'),
  ('${ws.own}', '${field}', 'single_select', '${project.bravo}', '${option.first}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'alle ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.editor}', 'alle single ${run}', '${tokens.single.hash}', '${tokens.single.displayPrefix}', '{}', ARRAY['${project.alpha}']::uuid[]);
${task("alpha", true)}
${task("alpha", false)}
${task("alpha", false, true)}
${task("bravo", true)}
${task("bravo", true)}
${task("charlie", false)}`,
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

describe("the project overview", () => {
  it("shows an owner all projects with progress and members", async () => {
    const items = await all();
    expect(items.map(({ name, progress }) => [name, progress])).toEqual([
      ["Alpha", { done: 1, total: 2 }],
      ["bravo", { done: 2, total: 2 }],
      ["Charlie", { done: 0, total: 1 }],
      ["delta", { done: 0, total: 0 }],
    ]);
    expect(items[1]!.members).toEqual([
      { id: ids.editor, name: "Konto editor" },
      { id: ids.guest, name: "Konto guest" },
    ]);
    expect(items[2]!.members?.map(({ id }) => id)).toEqual([
      ids.editor,
      ids.guest,
    ]);
  });

  it("shows a guest and a restricted token their projects only, also in the counts", async () => {
    expect(await found({}, "guest")).toEqual(["bravo", "Charlie"]);
    expect(await found({ sort: "progress" }, "guest")).toEqual([
      "Charlie",
      "bravo",
    ]);
    expect(await count("status", {}, "guest")).toEqual({
      [statusId("Im Plan")]: 1,
      null: 1,
    });
    expect(await count("responsibleGroup", {}, "guest")).toEqual({ null: 2 });
    expect(await found({}, "single")).toEqual(["Alpha"]);
    expect(await count("lead", {}, "single")).toEqual({ [ids.editor]: 1 });
    expect((await request("projects", {}, "outsider")).status).toBe(404);
    expect(
      (await request("project-counts", { groupBy: "status" }, "outsider"))
        .status,
    ).toBe(404);
  });

  it("filters", async () => {
    const neu = statusId("Neu");
    const cases: [object, string[], Who?][] = [
      [{ status: neu }, ["Alpha"]],
      [{ status: "none" }, ["Charlie"]],
      [{ status: `${neu},none` }, ["Alpha", "Charlie"]],
      [{ status: statusId("Neu", ws.other) }, []],
      [{ lead: "me" }, ["Alpha"], "editor"],
      [{ lead: "none" }, ["Charlie", "delta"]],
      [{ member: ids.guest }, ["bravo", "Charlie"]],
      [{ member: "me" }, ["bravo", "Charlie"], "guest"],
      [{ member: ids.outsider }, []],
      [{ responsibleGroupId: group.responsible }, ["Alpha"]],
      [{ responsibleGroupId: "none" }, ["bravo", "Charlie", "delta"]],
      [{ responsibleGroupId: randomUUID() }, []],
      [{ targetDate: "overdue" }, ["Alpha"]],
      [{ targetDate: "none" }, ["Charlie"]],
      [{ targetDate: day(10) }, ["Alpha", "bravo"]],
      [{ archive: "active" }, ["Alpha", "bravo", "Charlie"]],
      [{ archive: "archived" }, ["delta"]],
      [{ customFields: JSON.stringify({ [field]: option.first }) }, ["bravo"]],
      [
        {
          customFields: JSON.stringify({ [field]: [option.second, null] }),
        },
        ["Alpha", "Charlie", "delta"],
      ],
      [{ lead: "me", status: "none" }, [], "editor"],
    ];
    for (const [query, expected, who] of cases) {
      expect(await found(query, who), JSON.stringify(query)).toEqual(expected);
    }
  });

  it("sorts in both directions over page boundaries, missing values last", async () => {
    const sorts: [string, Title[], Title[]][] = [
      [
        "name",
        ["alpha", "bravo", "charlie", "delta"],
        ["delta", "charlie", "bravo", "alpha"],
      ],
      [
        "status",
        ["alpha", "bravo", "delta", "charlie"],
        ["delta", "bravo", "alpha", "charlie"],
      ],
      [
        "lead",
        ["alpha", "bravo", ...byId(["charlie", "delta"])],
        ["bravo", "alpha", ...byId(["charlie", "delta"], true)],
      ],
      [
        "progress",
        ["charlie", "alpha", "bravo", "delta"],
        ["bravo", "alpha", "charlie", "delta"],
      ],
      [
        "targetDate",
        ["alpha", "bravo", "delta", "charlie"],
        ["delta", "bravo", "alpha", "charlie"],
      ],
      [
        `customFields.${field}`,
        ["bravo", "alpha", ...byId(["charlie", "delta"])],
        ["alpha", "bravo", ...byId(["charlie", "delta"], true)],
      ],
    ];
    const ordered = async (sort: string, order: string) =>
      (await found({ sort, order })).map((name) => name.toLowerCase());
    for (const [sort, ascending, descending] of sorts) {
      expect(await ordered(sort, "asc"), sort).toEqual(ascending);
      expect(await ordered(sort, "desc"), sort).toEqual(descending);
    }
  });

  it("counts by each group with the filters of the list", async () => {
    expect(await count("status")).toEqual({
      [statusId("Neu")]: 1,
      [statusId("Im Plan")]: 1,
      [statusId("Gefährdet")]: 1,
      null: 1,
    });
    expect(await count("lead", { archive: "active" })).toEqual({
      [ids.editor]: 1,
      [ids.guest]: 1,
      null: 1,
    });
    expect(await count("responsibleGroup")).toEqual({
      [group.responsible]: 1,
      null: 3,
    });
    expect(await count(`customFields.${field}`)).toEqual({
      [option.first]: 1,
      [option.second]: 1,
      null: 2,
    });
  });

  it("refuses a cursor of another order and a field it does not know", async () => {
    const { nextCursor } = await ok<Page>("projects", { limit: "1" }, "owner");
    await refusedField(
      "projects",
      { cursor: nextCursor!, sort: "status" },
      "cursor",
    );
    await refusedField(
      "projects",
      { sort: `customFields.${randomUUID()}` },
      "sort",
    );
    await refusedField(
      "project-counts",
      { groupBy: `customFields.${randomUUID()}` },
      "groupBy",
    );
    await refusedField(
      "projects",
      { customFields: JSON.stringify({ [randomUUID()]: null }) },
      "customFields",
    );
  });

  it("answers as TOON", async () => {
    const response = await request(
      "projects",
      { fields: "name,progress", sort: "progress", format: "toon" },
      "owner",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/toon");
    expect(await response.text()).toContain("Charlie");
  });
});
