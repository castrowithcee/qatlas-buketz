import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  countWorkspaceTaskGroups,
  getMyTaskSetup,
  listProjectPeople,
  listMoveProjects,
  listWorkspaceTasksPage,
  type WorkspaceTaskFilter,
} from "@/lib/tasks";
import {
  changeMyView,
  createMyView,
  givenViews,
  listMyViews,
  removeMyView,
  type MyView,
} from "@/lib/views/my-tasks";
import { baseUrl, psql, psqlSession } from "./stack";

// The tasks of one account across the projects of a workspace and its saved views: the operations
// against the runtime role through psql-db.ts. Everything is created and removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "me", // member of the two open and the archived project
  "other", // member of the workspace and the first project, without tasks
  "stranger", // member of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const actor = (name: Name): Actor => ({ accountId: ids[name] });
// "single" belongs to "me" and reaches the first project only.
const tokens = {
  me: createApiTokenValue(),
  other: createApiTokenValue(),
  stranger: createApiTokenValue(),
  single: createApiTokenValue(),
};
type Who = keyof typeof tokens;
const ws = { own: randomUUID(), other: randomUUID() };
const project = {
  first: randomUUID(),
  second: randomUUID(),
  hidden: randomUUID(), // without access of "me"
  archived: randomUUID(),
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const moment = (offset: number, time: string) =>
  `deadline_at = '${day(offset)}T${time}Z', deadline_time_zone = 'Europe/Berlin'`;

const tasks = {
  both: {
    in: ["first", "second"],
    set: `deadline_date = '${day(-3)}'`,
  },
  beforeMidnight: { in: ["first"], set: moment(1, "23:30:00") },
  afterMidnight: { in: ["first"], set: moment(2, "00:30:00") },
  lastOfWeek: { in: ["second"], set: `deadline_date = '${day(7)}'` },
  later: { in: ["second"], set: `deadline_date = '${day(8)}'` },
  open: { in: ["first"], set: "priority = 'low'" },
  hidden: { in: ["hidden"], set: "priority = 'low'" },
  shelved: { in: ["archived"], set: "priority = 'low'" },
} satisfies Record<string, { in: (keyof typeof project)[]; set: string }>;
type Title = keyof typeof tasks;
const titles = Object.keys(tasks) as Title[];

const mine: WorkspaceTaskFilter = { assignee: ["me"] };
async function found(who: Name, filter: WorkspaceTaskFilter = mine) {
  const page = await listWorkspaceTasksPage(actor(who), ws.own, {
    filter,
    sort: "createdAt",
    descending: false,
    limit: 100,
    after: null,
    fields: ["title"],
  });
  if (page.status !== "ok") return page.status;
  return page.items.map(({ title }) => title).sort();
}
const count = async (
  groupBy: "due" | "project",
  filter: WorkspaceTaskFilter = mine,
) => {
  const counted = await countWorkspaceTaskGroups(actor("me"), ws.own, {
    filter,
    groupBy,
  });
  if (counted.status !== "ok") throw new Error(counted.status);
  return counted.groups;
};

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (name: Name, place: keyof typeof project) =>
    `('${project[place]}', '${ws.own}', '${ids[name]}', ${role("project_editor")})`;
  const inserts = titles.map((title) => {
    const id = randomUUID();
    return `BEGIN;
${tasks[title].in
  .map(
    (place) =>
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project[place as keyof typeof project]}', '${ws.own}');`,
  )
  .join("\n")}
INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id)
  SELECT '${id}', '${ws.own}', '${title}', s.id, '${ids.me}' FROM app.task_status s
   WHERE s.workspace_id = '${ws.own}' AND s.category = 'open' ORDER BY s.position LIMIT 1;
UPDATE app.task SET ${tasks[title].set} WHERE id = '${id}';
COMMIT;`;
  });
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-meine-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'MA 1 ${run}'), ('${ws.other}', 'MA 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.me}', ${role("member")}),
  ('${ws.own}', '${ids.other}', ${role("member")}),
  ('${ws.other}', '${ids.stranger}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${Object.entries(project)
    .map(([name, id]) => `('${id}', '${ws.own}', '${name}')`)
    .join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[member("me", "first"), member("me", "second"), member("me", "archived"), member("other", "first")].join(",")};
${inserts.join("\n")}
UPDATE app.project SET archived_at = now() WHERE id = '${project.archived}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'ma ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.me}', 'ma single ${run}', '${tokens.single.hash}', '${tokens.single.displayPrefix}', '{}', ARRAY['${project.first}']::uuid[]);`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
DELETE FROM app.account_event WHERE target_id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

const VISIBLE: Title[] = [
  "both",
  "beforeMidnight",
  "afterMidnight",
  "lastOfWeek",
  "later",
  "open",
];

describe("the own tasks of a workspace", () => {
  it("are listed once, without hidden and archived projects", async () => {
    expect(await found("me")).toEqual([...VISIBLE].sort());
    const setup = await getMyTaskSetup(actor("me"), ws.own);
    expect(setup!.projects.map(({ name }) => name)).toEqual([
      "first",
      "second",
    ]);
  });

  it("can move between the projects the account may edit in", async () => {
    const between = (who: Name) => listMoveProjects(actor(who), ws.own);
    expect(await between("me")).toEqual([
      { id: project.archived, name: "archived", archived: true },
      { id: project.first, name: "first", archived: false },
      { id: project.second, name: "second", archived: false },
    ]);
    expect((await between("other")).map(({ name }) => name)).toEqual(["first"]);
    expect(await between("stranger")).toEqual([]);
  });

  it("can name the people of a project the account sees", async () => {
    expect(await listProjectPeople(actor("me"), project.first)).toEqual([
      { id: ids.me, name: "me", assignable: true },
      { id: ids.other, name: "other", assignable: true },
    ]);
    expect(await listProjectPeople(actor("me"), project.hidden)).toBeNull();
  });

  it("are counted by the category of their status, hidden projects left out", async () => {
    const byCategory = async (filter: WorkspaceTaskFilter = mine) => {
      const counted = await countWorkspaceTaskGroups(actor("me"), ws.own, {
        filter,
        groupBy: "statusCategory",
      });
      return counted.status === "ok" ? counted.groups : counted.status;
    };
    const move = (moved: Title[], category: string) => {
      const out = psql(
        "postgres",
        `UPDATE app.task SET status_id = (SELECT id FROM app.task_status
           WHERE workspace_id = '${ws.own}' AND category = '${category}' ORDER BY position LIMIT 1)
          WHERE workspace_id = '${ws.own}' AND title IN (${moved.map((title) => `'${title}'`).join(",")})`,
      );
      expect(out).not.toContain("ERROR");
    };
    try {
      move(["both", "later", "hidden"], "done");
      move(["open"], "discarded");
      expect(await byCategory()).toEqual([
        { value: "discarded", count: 1 },
        { value: "done", count: 2 },
        { value: "open", count: 3 },
      ]);
      expect(await byCategory({ ...mine, project: [project.hidden] })).toEqual(
        [],
      );
    } finally {
      move(["both", "later", "hidden", "open"], "open");
    }
  });

  it("are nothing for another account or workspace", async () => {
    expect(await found("other")).toEqual([]);
    expect(await found("stranger")).toBe("not_found");
    expect(await getMyTaskSetup(actor("stranger"), ws.own)).toBeNull();
  });

  it("fall into the due groups by the day in UTC", async () => {
    const due = async (group: "overdue" | "soon" | "week" | "later" | "none") =>
      found("me", { ...mine, due: [group] });
    expect(await due("overdue")).toEqual(["both"]);
    expect(await due("soon")).toEqual(["beforeMidnight"]);
    expect(await due("week")).toEqual(["afterMidnight", "lastOfWeek"]);
    expect(await due("later")).toEqual(["later"]);
    expect(await due("none")).toEqual(["open"]);
  });

  it("are counted like they are listed", async () => {
    for (const { value, count: expected } of await count("due")) {
      const listed = await found("me", {
        ...mine,
        due: [value as "soon"],
      });
      expect(listed, String(value)).toHaveLength(expected);
    }
    const byProject = await count("project");
    expect(byProject.map(({ value }) => value).sort()).toEqual(
      [project.first, project.second].sort(),
    );
    for (const { value, count: expected } of byProject) {
      expect(
        await found("me", { ...mine, project: [value as string] }),
      ).toHaveLength(expected);
    }
  });
});

describe("the views of the own tasks", () => {
  const stored = () =>
    psql(
      "postgres",
      `SELECT count(*) FROM app.workspace_view WHERE workspace_id = '${ws.own}' AND kind = 'my_tasks'`,
    );
  const given = () => givenViews(actor("me"), ws.own);
  const names = async () =>
    (await listMyViews(actor("me"), ws.own))!.map(({ name }) => name);

  it("stand there without being stored", async () => {
    expect(await listMyViews(actor("me"), ws.own)).toEqual(given());
    expect(stored()).toBe("0");
  });

  it("are stored once when two changes come at the same time", async () => {
    const [first, , , fourth] = given();
    const results = await Promise.all([
      changeMyView(actor("me"), ws.own, first!.id, {
        version: 1,
        name: "Zu tun",
      }),
      createMyView(actor("me"), ws.own, {
        name: "Eigene",
        presentation: "list",
        options: {},
      }),
      changeMyView(actor("me"), ws.own, fourth!.id, {
        version: 1,
        after: null,
      }),
    ]);
    expect(results.map(({ status }) => status)).toEqual([
      "changed",
      "created",
      "changed",
    ]);
    expect(stored()).toBe("5");
    expect(await names()).toEqual([
      "Alle",
      "Zu tun",
      "Abgeschlossen",
      "Nach Projekt",
      "Eigene",
    ]);
  });

  it("are only their account's", async () => {
    const [view] = (await listMyViews(actor("me"), ws.own))!;
    for (const who of ["other", "stranger"] as const) {
      expect(
        await changeMyView(actor(who), ws.own, view!.id, {
          version: view!.version,
          name: "x",
        }),
      ).toEqual({ status: "not_found" });
      expect(
        await removeMyView(actor(who), ws.own, view!.id, view!.version),
      ).toEqual({ status: "not_found" });
    }
    expect(await listMyViews(actor("stranger"), ws.own)).toBeNull();
  });

  it("come back after the last one is removed", async () => {
    for (const { id, version } of (await listMyViews(actor("me"), ws.own))!) {
      expect(await removeMyView(actor("me"), ws.own, id, version)).toEqual({
        status: "removed",
      });
    }
    expect(await listMyViews(actor("me"), ws.own)).toEqual(given());
    expect(stored()).toBe("0");
  });

  const VIEWS = `/api/v1/workspaces/${ws.own}/my-task-views`;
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
  const list = async (query = "", who: Who = "me") =>
    answer<{ data: MyView[]; nextCursor: string | null }>(
      await send("GET", `${VIEWS}${query}`, who),
    );
  const remove = async (view: MyView, who: Who = "me") =>
    (
      await send("DELETE", `${VIEWS}/${view.id}`, who, undefined, {
        "If-Match": String(view.version),
      })
    ).status;

  it("are managed through the API like in the app", async () => {
    const core = given().map(({ id, name, version }) => ({
      id,
      name,
      given: true,
      version,
    }));
    expect(await list()).toEqual({ data: core, nextCursor: null });
    const page = await list("?limit=3");
    const rest = await list(
      `?limit=3&cursor=${encodeURIComponent(page.nextCursor!)}`,
    );
    expect([...page.data, ...rest.data]).toEqual(core);
    const [first] = given();
    expect(
      await answer(await send("GET", `${VIEWS}/${first!.id}`, "me")),
    ).toMatchObject({
      ...first,
      resolved: { query: expect.stringContaining("deadline"), ignored: [] },
    });
    expect(stored()).toBe("0");

    const key = { "Idempotency-Key": randomUUID() };
    const body = {
      name: "Agent",
      presentation: "board",
      options: { columns: "projekt", filters: { projekt: [project.second] } },
    };
    const view = await answer<MyView>(
      await send("POST", VIEWS, "me", body, key),
      201,
    );
    expect(view).toMatchObject({
      name: "Agent",
      given: false,
      presentation: "board",
      options: { ...body.options, group: "kategorie", sort: "deadline" },
      version: 1,
    });
    expect(
      await answer(await send("POST", VIEWS, "me", body, key), 201),
    ).toEqual(view);
    // The page reads the same.
    expect(await names()).toEqual([...core.map(({ name }) => name), "Agent"]);

    const moved = await answer<MyView>(
      await send("PATCH", `${VIEWS}/${view.id}`, "me", {
        version: 1,
        name: "Von mir",
        after: first!.id,
      }),
    );
    expect(moved).toMatchObject({ name: "Von mir", version: 2 });
    expect((await list()).data.map(({ name, given }) => [name, given])).toEqual(
      [
        ["Offen", true],
        ["Von mir", false],
        ["Abgeschlossen", true],
        ["Nach Projekt", true],
        ["Alle", true],
      ],
    );
    const renamed = await answer<MyView>(
      await send("PATCH", `${VIEWS}/${first!.id}`, "me", {
        version: 1,
        name: "Zu tun",
      }),
    );
    expect(renamed).toMatchObject({ given: false, version: 2 });
    await answer(
      await send("PATCH", `${VIEWS}/${view.id}`, "me", {
        version: 1,
        name: "x",
      }),
      409,
    );
    for (const filters of [
      { projekt: [project.hidden] },
      { unbekannt: ["x"] },
    ]) {
      const refused = await answer<{ error: { field: string } }>(
        await send("PATCH", `${VIEWS}/${view.id}`, "me", {
          version: 2,
          options: { filters },
        }),
        400,
      );
      expect(refused.error.field).toBe("options");
    }
    expect(await remove(moved)).toBe(204);
  });

  it("are out of reach of others and of a token for single projects", async () => {
    const view = await answer<MyView>(
      await send("POST", VIEWS, "me", {
        name: "Meine",
        presentation: "list",
        options: {},
      }),
      201,
    );
    expect((await list("", "other")).data.map(({ id }) => id)).toEqual(
      givenViews(actor("other"), ws.own).map(({ id }) => id),
    );
    for (const who of ["other", "stranger", "single"] as const) {
      const one = `${VIEWS}/${view.id}`;
      await answer(await send("GET", one, who), 404);
      await answer(
        await send("PATCH", one, who, { version: 1, name: "x" }),
        404,
      );
      expect(await remove(view, who)).toBe(404);
      if (who === "other") continue;
      await answer(await send("GET", VIEWS, who), 404);
      await answer(
        await send("POST", VIEWS, who, {
          name: "x",
          presentation: "list",
          options: {},
        }),
        404,
      );
    }
    expect((await list()).data.at(-1)).toMatchObject({ name: "Meine" });
  });
});
