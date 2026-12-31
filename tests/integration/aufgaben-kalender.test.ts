import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DeadlineAnswer } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/deadline-actions";
import type { Actor } from "@/lib/auth/actor";
import {
  listCalendar,
  type CalendarPlace,
  type CalendarQuery,
} from "@/lib/tasks";
import { callAction, formOf, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The tasks by the day of their deadline: the query against the runtime role through psql-db.ts,
// moving a deadline and the saved views through the app. The days lie far ahead, so nothing here
// depends on the clock. Everything is created and removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits both projects, in the default time zone
  "abroad", // the same from New York
  "reader", // only reads the first project
  "plain", // member of the workspace without a project
  "stranger", // member of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const actor = (name: Name): Actor => ({ accountId: ids[name] });
const ws = { own: randomUUID(), other: randomUUID() };
const project = {
  first: randomUUID(),
  second: randomUUID(),
  foreign: randomUUID(),
};
type Project = keyof typeof project;
const BERLIN = "Europe/Berlin";
const NEW_YORK = "America/New_York";

const onDay = (day: string) => `deadline_date = '${day}'`;
const at = (moment: string, zone: string) =>
  `deadline_at = '${moment}', deadline_time_zone = '${zone}'`;
// March 2031 shows the weeks from 24 February to 6 April. The clock changes on the 9th in New York
// and on the 30th in Berlin.
const tasks: Record<string, { in: Project[]; set: string }> = {
  before: { in: ["first"], set: onDay("2031-02-23") },
  firstDay: { in: ["first"], set: onDay("2031-02-24") },
  lastDay: { in: ["first"], set: onDay("2031-04-06") },
  behind: { in: ["first"], set: onDay("2031-04-07") },
  allDay: { in: ["first"], set: onDay("2031-03-15") },
  // 00:30 on the 15th in Berlin, the evening of the 14th in New York.
  late: { in: ["first"], set: at("2031-03-14T23:30:00Z", "UTC") },
  // The 16th in Berlin, 23:00 on the 15th in New York.
  early: { in: ["first"], set: at("2031-03-16T03:00:00Z", BERLIN) },
  finished: {
    in: ["first"],
    set: `${onDay("2031-03-15")}, status_id = (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND is_default_done)`,
  },
  hidden: { in: ["second"], set: onDay("2031-03-15") },
  shared: { in: ["first", "second"], set: onDay("2031-03-18") },
  undated: { in: ["first"], set: "priority = 'low'" },
  undatedToo: { in: ["first"], set: "priority = 'high'" },
  foreign: { in: ["foreign"], set: onDay("2031-03-15") },
  ...Object.fromEntries(
    Array.from({ length: 8 }, (_, n) => [
      `full${n}`,
      {
        in: ["first" as const],
        set: `${onDay("2031-03-20")}, priority = '${n === 5 ? "urgent" : "none"}'`,
      },
    ]),
  ),
};
const taskId = Object.fromEntries(
  Object.keys(tasks).map((title) => [title, randomUUID()]),
);
const wsOf = (place: Project) => (place === "foreign" ? ws.other : ws.own);

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (name: Name, place: Project, is = "editor") =>
    `('${project[place]}', '${wsOf(place)}', '${ids[name]}', ${role(`project_${is}`)})`;
  const inserts = Object.entries(tasks).map(([title, { in: places, set }]) => {
    const id = taskId[title]!;
    const workspace = wsOf(places[0]!);
    return `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES
  ${places.map((place) => `('${id}', '${project[place]}', '${workspace}')`).join(",")};
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${id}', '${workspace}', '${title}', s.id FROM app.task_status s
   WHERE s.workspace_id = '${workspace}' AND s.category = 'open' ORDER BY s.position LIMIT 1;
UPDATE app.task SET ${set} WHERE id = '${id}';
COMMIT;`;
  });
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-kalender-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.account_time_zone (account_id, time_zone, chosen) VALUES ('${ids.abroad}', '${NEW_YORK}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Kalender 1 ${run}'), ('${ws.other}', 'Kalender 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "stranger" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${(Object.keys(project) as Project[]).map((key) => `('${project[key]}', '${wsOf(key)}', 'P-${key}')`).join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    member("editor", "first"),
    member("editor", "second"),
    member("abroad", "first"),
    member("abroad", "second"),
    member("reader", "first", "viewer"),
    member("stranger", "foreign"),
  ].join(",")};
${inserts.join("\n")}`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const accounts = names.map((n) => `'${ids[n]}'`).join(",");
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.account_time_zone WHERE account_id IN (${accounts});
DELETE FROM app.auth_user WHERE id IN (${accounts});
DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN (${accounts});`,
  );
  expect(out).not.toContain("ERROR");
});

const FIRST: CalendarPlace = { projectId: project.first };
const ALL: CalendarPlace = { workspaceId: ws.own };

/** The titles of each day as "<day>: <title>, ... (<count>)". */
async function month(
  who: Name,
  place: CalendarPlace,
  query: Partial<CalendarQuery> = {},
) {
  const result = await listCalendar(actor(who), place, {
    filter: { statusCategory: ["open"] },
    sort: "priority",
    descending: true,
    from: "2031-02-24",
    to: "2031-04-06",
    timeZone: BERLIN,
    perDay: 3,
    undated: 50,
    fields: ["title"],
    ...query,
  });
  if (result.status !== "ok") return result.status;
  return Object.fromEntries(
    result.days.map(({ day, count, tasks }) => [
      day ?? "none",
      { count, titles: tasks.map(({ title }) => title!) },
    ]),
  );
}
const sorted = (found: Awaited<ReturnType<typeof month>>, day: string) =>
  typeof found === "string" ? found : found[day]?.titles.sort();

describe("the tasks of a month", () => {
  it("stand on the days of the reader, and end with the shown weeks", async () => {
    const berlin = await month("editor", FIRST);
    expect(Object.keys(berlin)).toEqual([
      "2031-02-24",
      "2031-03-15",
      "2031-03-16",
      "2031-03-18",
      "2031-03-20",
      "2031-04-06",
      "none",
    ]);
    expect(sorted(berlin, "2031-03-15")).toEqual(["allDay", "late"]);
    expect(sorted(berlin, "2031-03-16")).toEqual(["early"]);
    const newYork = await month("editor", FIRST, { timeZone: NEW_YORK });
    expect(sorted(newYork, "2031-03-14")).toEqual(["late"]);
    expect(sorted(newYork, "2031-03-15")).toEqual(["allDay", "early"]);
  });

  it("are counted in full and read in part, in the asked order", async () => {
    const full = async (query: Partial<CalendarQuery> = {}) => {
      const found = await month("editor", FIRST, query);
      if (typeof found === "string") throw new Error(found);
      const { count, titles } = found["2031-03-20"]!;
      return { count, read: titles.length, first: titles[0], days: found };
    };
    expect(await full()).toMatchObject({ count: 8, read: 3, first: "full5" });
    const { days, ...chosen } = await full({
      chosen: { day: "2031-03-20", limit: 6 },
      undated: 1,
    });
    expect(chosen).toEqual({ count: 8, read: 6, first: "full5" });
    expect(days["2031-03-15"]).toMatchObject({ count: 2 });
    expect(days.none).toEqual({ count: 2, titles: ["undatedToo"] });
    // The menu of one day.
    const alone = await full({
      from: "2031-03-20",
      to: "2031-03-20",
      perDay: 50,
      undated: 0,
    });
    expect(alone).toMatchObject({ count: 8, read: 8 });
    expect(Object.keys(alone.days)).toEqual(["2031-03-20"]);
  });

  it("follow the filter like every other view", async () => {
    expect(
      sorted(await month("editor", FIRST, { filter: {} }), "2031-03-15"),
    ).toEqual(["allDay", "finished", "late"]);
    expect(
      await month("editor", FIRST, { filter: { priority: ["urgent"] } }),
    ).toEqual({ "2031-03-20": { count: 1, titles: ["full5"] } });
    for (const sort of [
      "position",
      "deadline",
      "createdAt",
      "updatedAt",
    ] as const) {
      for (const place of [FIRST, ALL]) {
        expect(await month("editor", place, { sort }), sort).toMatchObject({
          "2031-03-20": { count: 8 },
        });
      }
    }
  });

  it("are those the account sees, over all projects each of them once", async () => {
    const all = await month("editor", ALL, { perDay: 10 });
    expect(sorted(all, "2031-03-15")).toEqual(["allDay", "hidden", "late"]);
    expect(all).toMatchObject({
      "2031-03-18": { count: 1, titles: ["shared"] },
    });
    const reader = await month("reader", ALL, { perDay: 10 });
    expect(reader).toMatchObject({ "2031-03-15": { count: 2 } });
    expect(sorted(reader, "2031-03-15")).toEqual(["allDay", "late"]);
    expect(await month("reader", FIRST)).toMatchObject({
      "2031-03-18": { count: 1 },
    });
    expect(await month("reader", { projectId: project.second })).toBe(
      "not_found",
    );
    expect(await month("plain", FIRST)).toBe("not_found");
    expect(await month("plain", ALL)).toEqual({});
    expect(await month("stranger", FIRST)).toBe("not_found");
    expect(await month("stranger", ALL)).toBe("not_found");
  });
});

const PATH = `/workspaces/${ws.own}/projekte/${project.first}`;
const CALENDAR = "?darstellung=kalender&monat=2031-03";
const open = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function page(path: string, who: Name = "editor") {
  const response = await open(path, who);
  expect(response.status, path).toBe(200);
  return (await response.text()).replace(/<script[\s\S]*?<\/script>/g, "");
}
const read = (sql: string) => psql("postgres", sql);
const versionOf = (title: string) =>
  read(`SELECT version FROM app.task WHERE id = '${taskId[title]}'`);
const deadlineOf = (title: string) =>
  read(
    `SELECT coalesce(deadline_date::text,
              to_char(deadline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') || ' ' || deadline_time_zone,
              'none') FROM app.task WHERE id = '${taskId[title]}'`,
  );

async function send(title: string, entered: Entered, who: Name = "editor") {
  const text = await callAction(
    PATH + CALENDAR,
    cookies[who],
    formOf(await page(PATH + CALENDAR), "data-deadline-move"),
    { projectId: project.first, taskId: taskId[title]!, ...entered },
  );
  const answer = text
    .split("\n")
    .map((row) => /^[0-9a-f]+:(\{.*"status":.*\})$/.exec(row)?.[1])
    .find((row) => row !== undefined);
  expect(answer, text).toBeDefined();
  return JSON.parse(answer!) as DeadlineAnswer & { undo?: string };
}
const move = (title: string, day: string, who?: Name) =>
  send(title, { version: versionOf(title), day }, who);

describe("the calendar of a page", () => {
  it("shows the month, and lets only whoever may edit drag", async () => {
    const html = await page(PATH + CALENDAR);
    expect(html).toContain("März 2031");
    expect(html).toContain('data-drag-list="2031-03-15"');
    expect(html).toContain(`data-drag-item="${taskId.allDay}"`);
    expect(html).toContain("Donnerstag, 20. März, 8 Aufgaben");
    expect(html).not.toContain(taskId.behind);
    const seen = await page(PATH + CALENDAR, "reader");
    expect(seen).toContain("Donnerstag, 20. März, 8 Aufgaben");
    for (const mark of [
      "data-drag-item",
      "data-drag-list",
      "data-deadline-move",
      "Aktionen für",
    ]) {
      expect(seen, mark).not.toContain(mark);
    }
    for (const who of ["plain", "stranger"] as const) {
      expect((await open(PATH + CALENDAR, who)).status).toBe(404);
    }
  });

  it("follows the time zone of the account", async () => {
    expect(await page(PATH + CALENDAR, "abroad")).toContain(
      "Freitag, 14. März, 1 Aufgabe",
    );
    expect(await page(PATH + CALENDAR)).toContain(
      "Freitag, 14. März, keine Aufgaben",
    );
  });

  it("ignores a month and a day that are none", async () => {
    for (const query of ["&tag=2031-02-30", "&tag=x"]) {
      expect(await page(PATH + CALENDAR + query)).toContain("März 2031");
    }
    await page(`${PATH}?darstellung=kalender&monat=2031-13`);
  });
});

describe("moving a deadline", () => {
  it("keeps its time and zone and lands on the day of whoever moves it", async () => {
    // Behind the change of the clock in Berlin.
    const answer = await move("late", "2031-03-31");
    expect(answer).toMatchObject({
      status: "moved",
      message: "„late“ ist jetzt am Montag, 31. März fällig.",
    });
    expect(deadlineOf("late")).toBe("2031-03-30T23:30 UTC");
    expect((await move("late", "2031-03-14", "abroad")).status).toBe("moved");
    expect(deadlineOf("late")).toBe("2031-03-14T23:30 UTC");
    const back = await move("early", "2031-03-15", "abroad");
    expect(back.status).toBe("moved");
    expect(deadlineOf("early")).toBe("2031-03-16T03:00 Europe/Berlin");
  });

  it("removes it and takes that back", async () => {
    const answer = await move("allDay", "");
    expect(answer.message).toBe("„allDay“ hat keine Deadline mehr.");
    expect(deadlineOf("allDay")).toBe("none");
    for (const who of ["reader", "plain", "stranger"] as const) {
      expect((await send("allDay", { undo: answer.undo! }, who)).status).toBe(
        "refused",
      );
    }
    expect(await send("allDay", { undo: answer.undo! })).toEqual({
      status: "moved",
      message: "„allDay“ ist jetzt am Samstag, 15. März fällig.",
    });
    expect(deadlineOf("allDay")).toBe("2031-03-15");
  });

  it("overwrites nothing that somebody else changed", async () => {
    const stale = versionOf("shared");
    const answer = await move("shared", "2031-03-19", "abroad");
    const late = await send("shared", { version: stale, day: "2031-03-25" });
    expect(late.status).toBe("refused");
    expect(late.message).toContain("inzwischen geändert");
    expect(deadlineOf("shared")).toBe("2031-03-19");

    expect((await move("shared", "2031-03-21")).status).toBe("moved");
    const back = await send("shared", { undo: answer.undo! }, "abroad");
    expect(back.status).toBe("refused");
    expect(back.message).toContain("seitdem geändert");
    expect(deadlineOf("shared")).toBe("2031-03-21");
  });

  it("is refused without the right and for what is no day", async () => {
    const before = deadlineOf("firstDay");
    for (const [who, reason] of [
      ["reader", "fehlt die Berechtigung"],
      ["plain", "gibt es hier nicht mehr"],
      ["stranger", "gibt es hier nicht mehr"],
    ] as const) {
      const answer = await move("firstDay", "2031-03-03", who);
      expect(answer.status, who).toBe("refused");
      expect(answer.message, who).toContain(reason);
    }
    for (const day of ["2031-02-30", "morgen", "2031-3-1"]) {
      expect((await move("firstDay", day)).status, day).toBe("refused");
    }
    for (const undo of ["x", "{}", '{"version":1,"deadline":{"date":1}}']) {
      expect((await send("firstDay", { undo })).status, undo).toBe("refused");
    }
    expect(deadlineOf("firstDay")).toBe(before);
  });
});

describe("a saved view as a calendar", () => {
  const request = (method: string, path: string, body?: object) =>
    fetch(new URL(`/api/v1${path}`, baseUrl), {
      method,
      headers: {
        Cookie: cookies.editor,
        Origin: new URL(baseUrl).origin,
        "Content-Type": "application/json",
        ...(body && { "Idempotency-Key": randomUUID() }),
      },
      body: body && JSON.stringify(body),
    });
  const view = { name: "Termine", presentation: "calendar", options: {} };

  for (const [place, path] of [
    ["a project", `/projects/${project.first}/views`],
    ["the own tasks", `/workspaces/${ws.own}/my-task-views`],
  ] as const) {
    it(`is stored for ${place} and stays one when a client changes the rest`, async () => {
      const created = await request("POST", path, view);
      expect(created.status).toBe(201);
      const { id, version } = await created.json();
      const changed = await request("PATCH", `${path}/${id}`, {
        version,
        name: "Fristen",
      });
      expect(changed.status).toBe(200);
      const found = await request("GET", `${path}/${id}`);
      expect(await found.json()).toMatchObject({
        name: "Fristen",
        presentation: "calendar",
        resolved: {
          query: expect.stringContaining("darstellung=kalender"),
          ignored: [],
        },
      });
      const page = path.startsWith("/projects")
        ? PATH
        : `/workspaces/${ws.own}/aufgaben`;
      const html = await open(`${page}?ansicht=${id}&monat=2031-03`, "editor");
      expect(html.status).toBe(200);
    });
  }

  it("does not exist for the project overview", async () => {
    const path = `/workspaces/${ws.own}/project-views`;
    expect((await request("POST", path, view)).status).toBe(400);
  });
});
