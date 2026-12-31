import { randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeProject,
  countProjectGroups,
  listProjectGroups,
  listProjectMilestones,
  listProjectsPage,
  type ProjectGrouping,
  type ProjectOrder,
} from "@/lib/projects";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  changeProjectView,
  createProjectView,
  listProjectViews,
  removeProjectView,
  type ProjectView,
} from "@/lib/views/projects";
import { baseUrl, psql, psqlSession } from "./stack";

// The projects of a workspace with filter, sort, progress and counts, through the API, and its
// saved views through the operations against the runtime role (psql-db.ts). Everything is created
// and removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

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
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-uebersicht-${run}@qatlas-one.test', true)`).join(",")};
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
      [{ editable: "true" }, ["bravo"], "guest"],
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

describe("the groups of the project overview", () => {
  const groupings: (ProjectGrouping | null)[] = [
    null,
    "status",
    "lead",
    "responsibleGroup",
    { fieldId: field },
  ];
  const sorts: ProjectOrder[] = ["name", "progress", "lead"];

  it("agree with the list and its counts, also for a guest", async () => {
    for (const who of ["owner", "guest"] as const) {
      const actor = { accountId: ids[who] };
      for (const sort of sorts) {
        for (const groupBy of groupings) {
          const input = { sort, descending: true };
          const listed = await listProjectsPage(actor, ws.own, {
            ...input,
            limit: 20,
            after: null,
            members: true,
          });
          const found = await listProjectGroups(actor, ws.own, {
            ...input,
            groupBy,
            perGroup: 20,
            rows: 100,
            members: true,
          });
          if (listed.status !== "ok" || found.status !== "ok") {
            throw new Error(`${listed.status} ${found.status}`);
          }
          const counted =
            groupBy &&
            (await countProjectGroups(actor, ws.own, { filter: {}, groupBy }));
          if (counted && counted.status !== "ok") {
            throw new Error(counted.status);
          }
          const groups = counted
            ? counted.groups
            : [{ value: null, count: listed.items.length }];
          expect(
            found.groups.map(({ value, count }) => ({ value, count })),
          ).toEqual(expect.arrayContaining(groups));
          expect(found.groups).toHaveLength(groups.length);
          // Every group holds its projects as the list has them, in its order.
          const items = found.groups.flatMap(({ items }) => items);
          expect(items).toHaveLength(listed.items.length);
          for (const group of found.groups) {
            expect(group.items).toEqual(
              listed.items.filter(({ id }) =>
                group.items.some((item) => item.id === id),
              ),
            );
          }
        }
      }
    }
  });

  it("show fewer projects when there are many groups, and more on demand", async () => {
    const found = await listProjectGroups({ accountId: ids.owner }, ws.own, {
      groupBy: "lead",
      perGroup: 50,
      rows: 1,
      more: { null: 5 },
    });
    if (found.status !== "ok") throw new Error(found.status);
    expect(
      Object.fromEntries(
        found.groups.map(({ value, count, items }) => [
          String(value),
          [count, items.length],
        ]),
      ),
    ).toEqual({ [ids.editor]: [1, 1], [ids.guest]: [1, 1], null: [2, 2] });
  });

  it("puts projects without a target date last for a chart, in both directions", async () => {
    for (const descending of [false, true]) {
      const found = await listProjectGroups({ accountId: ids.owner }, ws.own, {
        groupBy: null,
        descending,
        perGroup: 50,
        rows: 100,
        datedFirst: true,
      });
      if (found.status !== "ok") throw new Error(found.status);
      const dated = ["Alpha", "bravo", "delta"];
      expect(found.groups[0]!.items.map(({ name }) => name)).toEqual([
        ...(descending ? dated.reverse() : dated),
        "Charlie",
      ]);
    }
  });
});

describe("a chart of the projects", () => {
  const shown = [project.alpha, project.bravo, project.foreign];
  const milestonesFor = async (who: Name, timeZone = "Europe/Berlin") =>
    (
      await listProjectMilestones({ accountId: ids[who] }, shown, {
        timeZone,
        perProject: 2,
      })
    ).map(({ title, day }) => [title, day]);

  it("shows the milestones an account sees, in its own days", async () => {
    const add = (title: string, place: Title, more: string) => {
      const id = randomUUID();
      return `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project[place]}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id, milestone, deadline_date, deadline_at, deadline_time_zone, deleted_at)
  SELECT '${id}', '${ws.own}', '${title}', id, ${more} FROM app.task_status
   WHERE workspace_id = '${ws.own}' AND category = 'open' ORDER BY position LIMIT 1;
COMMIT;`;
    };
    const out = psqlSession(
      "postgres",
      [
        add("Spät", "alpha", "true, '2031-05-01', NULL, NULL, NULL"),
        add("Früh", "alpha", "true, '2031-03-01', NULL, NULL, NULL"),
        add("Dritter", "alpha", "true, '2031-06-01', NULL, NULL, NULL"),
        add("Keiner", "alpha", "false, '2031-03-01', NULL, NULL, NULL"),
        add("Gelöscht", "alpha", "true, '2031-01-01', NULL, NULL, now()"),
        add(
          "Nachts",
          "bravo",
          "true, NULL, '2031-04-01T22:30:00Z', 'Europe/Berlin', NULL",
        ),
      ].join("\n"),
    );
    expect(out).not.toContain("ERROR");
    const alpha = [
      ["Früh", "2031-03-01"],
      ["Spät", "2031-05-01"],
    ];
    const bravo = ["Nachts", "2031-04-02"];
    const all = expect.arrayContaining([...alpha, bravo]);
    expect(await milestonesFor("editor")).toEqual(all);
    expect(await milestonesFor("editor")).toHaveLength(3);
    // A member of bravo alone.
    expect(await milestonesFor("guest")).toEqual([bravo]);
    expect(await milestonesFor("guest", "UTC")).toEqual([
      ["Nachts", "2031-04-01"],
    ]);
    expect(await milestonesFor("outsider")).toEqual([]);
  });

  it("is moved only by who manages the project, and never ends before it begins", async () => {
    const id = project.bravo;
    const change = (who: Name, version: number, period: object) =>
      changeProject({ accountId: ids[who] }, id, { version, ...period });
    const version = Number(
      psql("postgres", `SELECT version FROM app.project WHERE id = '${id}'`),
    );
    const period = { startDate: "2031-03-03", targetDate: "2031-03-07" };
    for (const [who, status] of [
      ["editor", "forbidden"],
      ["guest", "forbidden"],
      ["outsider", "not_found"],
    ] as const) {
      expect(await change(who, version, period)).toEqual({ status });
    }
    expect(
      await change("owner", version, { ...period, targetDate: "2031-03-01" }),
    ).toEqual({ status: "invalid_period" });
    expect(await change("owner", version, period)).toMatchObject({
      status: "changed",
      project: period,
    });
    expect((await change("owner", version, period)).status).toBe(
      "version_conflict",
    );
  });
});

describe("the views of the project overview", () => {
  const actor = (name: Name): Actor => ({ accountId: ids[name] });
  const single = (): Actor => ({
    accountId: ids.editor,
    tokenId: psql(
      "postgres",
      `SELECT id FROM app.api_token WHERE token_hash = '${tokens.single.hash}'`,
    ),
  });
  const list = async (who: Name) =>
    (await listProjectViews(actor(who), ws.own))!.items;
  const names = async (who: Name) => (await list(who)).map(({ name }) => name);
  async function create(who: Name, name: string): Promise<ProjectView> {
    const result = await createProjectView(actor(who), ws.own, {
      name,
      presentation: "table",
      options: {},
    });
    if (result.status !== "created") throw new Error(result.status);
    return result.view;
  }
  async function change(
    who: Name,
    view: ProjectView,
    input: Omit<Parameters<typeof changeProjectView>[3], "version">,
  ): Promise<ProjectView> {
    const result = await changeProjectView(actor(who), ws.own, view.id, {
      version: view.version,
      ...input,
    });
    if (result.status !== "changed") throw new Error(result.status);
    return result.view;
  }

  beforeEach(() => {
    psql(
      "postgres",
      `DELETE FROM app.project_list_view WHERE workspace_id = '${ws.own}'`,
    );
  });

  it("keep a personal view to its author, and share and take it back", async () => {
    const view = await create("editor", "Eigene");
    expect(view).toMatchObject({
      own: true,
      canChange: true,
      shared: false,
      options: { group: "keine", sort: "name", columns: "status" },
    });
    expect(await names("owner")).toEqual([]);
    expect(
      await changeProjectView(actor("owner"), ws.own, view.id, {
        version: 1,
        name: "x",
      }),
    ).toEqual({ status: "not_found" });

    const shared = await change("editor", view, { shared: true });
    expect((await list("guest"))[0]).toMatchObject({
      own: false,
      canChange: false,
    });
    expect(
      await changeProjectView(actor("guest"), ws.own, view.id, {
        version: shared.version,
        name: "x",
      }),
    ).toEqual({ status: "forbidden" });
    expect(
      await removeProjectView(actor("guest"), ws.own, view.id, shared.version),
    ).toEqual({ status: "forbidden" });

    // The owner manages the workspace and may take the sharing back.
    const back = await change("owner", shared, { shared: false });
    expect(back).toMatchObject({ shared: false, canChange: false });
    expect(back.version).toBeGreaterThan(shared.version);
    expect(await names("guest")).toEqual([]);
    expect(await names("editor")).toEqual(["Eigene"]);
  });

  it("let a guest keep views but not share them", async () => {
    expect((await listProjectViews(actor("guest"), ws.own))!.canShare).toBe(
      false,
    );
    expect((await listProjectViews(actor("editor"), ws.own))!.canShare).toBe(
      true,
    );
    const view = await create("guest", "Gast");
    expect(
      await changeProjectView(actor("guest"), ws.own, view.id, {
        version: view.version,
        shared: true,
      }),
    ).toEqual({ status: "forbidden" });
    const direct = psqlSession(
      "buketz_app",
      `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.guest}', true) \\g /dev/null
UPDATE app.project_list_view SET shared = true WHERE id = '${view.id}';
ROLLBACK;`,
    );
    expect(direct).toContain("may not be shared");
  });

  it("are nothing for another workspace and a token for single projects", async () => {
    const view = await change("editor", await create("editor", "Geteilt"), {
      shared: true,
    });
    expect(await listProjectViews(actor("outsider"), ws.own)).toBeNull();
    expect(await listProjectViews(single(), ws.own)).toBeNull();
    for (const who of [actor("outsider"), single()]) {
      expect(
        await createProjectView(who, ws.own, {
          name: "x",
          presentation: "table",
          options: {},
        }),
      ).toEqual({ status: "not_found" });
      expect(
        await removeProjectView(who, ws.own, view.id, view.version),
      ).toEqual({ status: "not_found" });
    }
    expect(
      await changeProjectView(actor("outsider"), ws.other, view.id, {
        version: view.version,
        name: "x",
      }),
    ).toEqual({ status: "not_found" });
  });

  it("refuse an outdated version and unusable input", async () => {
    const view = await create("editor", "A");
    await change("editor", view, { name: "B" });
    expect(
      await changeProjectView(actor("editor"), ws.own, view.id, {
        version: view.version,
        name: "C",
      }),
    ).toEqual({ status: "version_conflict", currentVersion: 2 });
    expect(
      await removeProjectView(actor("editor"), ws.own, view.id, view.version),
    ).toEqual({ status: "version_conflict", currentVersion: 2 });
    expect(
      await changeProjectView(actor("editor"), ws.own, view.id, {
        version: 2,
        options: { columns: "projekt" },
      }),
    ).toEqual({ status: "invalid_options", ignored: [] });
    expect(
      await changeProjectView(actor("editor"), ws.own, view.id, {
        version: 2,
        options: { sort: "unbekannt" },
      }),
    ).toEqual({
      status: "invalid_options",
      ignored: [{ key: "sortierung", value: "unbekannt" }],
    });
    expect(
      await removeProjectView(actor("editor"), ws.own, view.id, 2),
    ).toEqual({ status: "removed" });
  });

  it("are ordered behind one another", async () => {
    await create("editor", "A");
    const b = await create("editor", "B");
    const c = await create("editor", "C");
    const front = await change("editor", c, { after: null });
    expect(await names("editor")).toEqual(["C", "A", "B"]);
    await change("editor", front, { after: b.id });
    expect(await names("editor")).toEqual(["A", "B", "C"]);
    expect(
      await changeProjectView(actor("editor"), ws.own, b.id, {
        version: b.version,
        after: b.id,
      }),
    ).toEqual({ status: "invalid_after" });
  });

  it("outlive membership and account only when shared, and never return to the author", async () => {
    for (const end of ["membership", "account"] as const) {
      const id = randomUUID();
      const join = `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${id}', ${role("member")});`;
      const gone: Actor = { accountId: id };
      expect(
        psqlSession(
          "postgres",
          `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', 'weg', 'weg-${end}-${run}@qatlas-one.test', true);
${join}`,
        ),
      ).not.toContain("ERROR");
      const make = async (name: string) => {
        const result = await createProjectView(gone, ws.own, {
          name,
          presentation: "board",
          options: {},
        });
        if (result.status !== "created") throw new Error(result.status);
        return result.view;
      };
      await make("Privat");
      const shared = await make("Bleibt");
      await changeProjectView(gone, ws.own, shared.id, {
        version: shared.version,
        shared: true,
      });
      expect(
        psqlSession(
          "postgres",
          end === "membership"
            ? `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${id}';
${join}`
            : `DELETE FROM app.auth_user WHERE id = '${id}';`,
        ),
      ).not.toContain("ERROR");
      expect(
        psql(
          "postgres",
          `SELECT string_agg(name, ',') FROM app.project_list_view WHERE workspace_id = '${ws.own}'`,
        ),
      ).toBe("Bleibt");
      const [left] = await list("owner");
      expect(left).toMatchObject({ shared: true, own: false, canChange: true });
      expect(
        await changeProjectView(actor("owner"), ws.own, left!.id, {
          version: left!.version,
          shared: false,
        }),
      ).toEqual({ status: "author_gone" });
      if (end === "membership") {
        expect((await listProjectViews(gone, ws.own))!.items[0]).toMatchObject({
          own: false,
          canChange: false,
        });
        psql("postgres", `DELETE FROM app.auth_user WHERE id = '${id}'`);
      }
      await removeProjectView(actor("owner"), ws.own, left!.id, left!.version);
    }
  });

  const VIEWS = () => `/api/v1/workspaces/${ws.own}/project-views`;
  const send = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    who: Who,
    body?: object,
    headers: Record<string, string> = {},
  ) =>
    fetch(new URL(path, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${tokens[who].token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
  async function answer<T>(response: Response, status = 200): Promise<T> {
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(status);
    return body;
  }
  const changes = `/api/v1/workspaces/${ws.own}/changes`;
  const cursor = async (who: Who) =>
    (await answer<{ nextCursor: string }>(await send("GET", changes, who)))
      .nextCursor;
  const about = async (who: Who, after: string, id: string) =>
    (
      await answer<{ data: { type: string; id: string; kind: string }[] }>(
        await send("GET", `${changes}?limit=100&after=${after}`, who),
      )
    ).data
      .filter((entry) => entry.type === "project_list_view" && entry.id === id)
      .map(({ kind }) => kind);

  it("are managed through the API", async () => {
    const view = await answer<ProjectView>(
      await send("POST", VIEWS(), "editor", {
        name: "API",
        presentation: "gantt",
        options: { sort: "zieltermin", skipWeekends: true },
      }),
      201,
    );
    const one = `${VIEWS()}/${view.id}`;
    expect(await answer(await send("GET", one, "editor"))).toMatchObject({
      workspaceId: ws.own,
      presentation: "gantt",
      resolved: {
        options: { skipWeekends: true },
        query: expect.stringContaining("wochenenden=ohne"),
        ignored: [],
      },
    });
    expect(await answer(await send("GET", VIEWS(), "editor"))).toEqual({
      data: [{ id: view.id, name: "API", shared: false, version: 1 }],
      nextCursor: null,
    });
    await answer(await send("GET", one, "guest"), 404);
    await answer(await send("GET", one, "outsider"), 404);
    await answer(await send("GET", VIEWS(), "outsider"), 404);
    await answer(await send("GET", VIEWS(), "single"), 404);
    await answer(
      await send("PATCH", one, "editor", { version: 9, name: "x" }),
      409,
    );
    expect(
      (
        await send("DELETE", one, "editor", undefined, {
          "If-Match": "1",
        })
      ).status,
    ).toBe(204);
  });

  it("tell of their changes only to who may see them", async () => {
    const who = ["editor", "guest", "single"] as const;
    const since = async () =>
      Object.fromEntries(
        await Promise.all(who.map(async (w) => [w, await cursor(w)] as const)),
      ) as Record<(typeof who)[number], string>;
    const seen = async (after: Awaited<ReturnType<typeof since>>, id: string) =>
      Promise.all(who.map((w) => about(w, after[w], id)));

    let after = await since();
    const view = await create("editor", "Still");
    expect(await seen(after, view.id)).toEqual([["upsert"], [], []]);

    after = await since();
    const shared = await change("editor", view, { shared: true });
    expect(await seen(after, view.id)).toEqual([["upsert"], ["upsert"], []]);

    const whileShared = after;
    after = await since();
    const back = await change("editor", shared, { shared: false });
    expect(await seen(after, view.id)).toEqual([
      ["delete", "upsert"],
      ["delete"],
      [],
    ]);
    // The history does not tell the others of the view that became personal.
    expect(await about("guest", whileShared.guest, view.id)).toEqual([
      "delete",
    ]);

    after = await since();
    await removeProjectView(actor("editor"), ws.own, view.id, back.version);
    expect(await seen(after, view.id)).toEqual([["delete"], [], []]);
  });
});
