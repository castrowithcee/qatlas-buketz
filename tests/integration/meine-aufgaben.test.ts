import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  countWorkspaceTaskGroups,
  getMyTaskSetup,
  getProjectPeople,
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
} from "@/lib/views/my-tasks";
import { psql, psqlSession } from "./stack";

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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-meine-${run}@buketz.test', true)`).join(",")};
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
UPDATE app.project SET archived_at = now() WHERE id = '${project.archived}';`,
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
    expect(setup!.people).toEqual([{ id: ids.me, name: "me" }]);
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
    expect(
      await getProjectPeople(actor("me"), [project.first, project.hidden]),
    ).toEqual({
      [project.first]: [
        { id: ids.me, name: "me", assignable: true },
        { id: ids.other, name: "other", assignable: true },
      ],
      [project.hidden]: [],
    });
    expect(await getProjectPeople(actor("me"), [])).toEqual({});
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
});
