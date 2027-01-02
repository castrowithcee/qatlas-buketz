import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  LinkAnswer,
  ScheduleAnswer,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/schedule-actions";
import { SCHEDULE_MAX_TASKS } from "@/lib/tasks/schedule";
import { createApiTokenValue } from "@/lib/tokens/token";
import { callByName } from "./forms";
import {
  baseUrl,
  compose,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// Moving tasks in time with those that wait for them, through the API, and the chart that shows them.
// Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const roles = {
  lead: { a: "editor", b: "editor", c: "editor", hidden: "editor" },
  editor: { a: "editor", b: "editor", c: "viewer" },
  second: { a: "editor", b: "editor" },
  reader: { a: "viewer" },
  outsider: { foreign: "editor" }, // member of another workspace
  stranger: {}, // member of none
} as const satisfies Record<string, Partial<Record<Project, string>>>;
type Name = keyof typeof roles;
type Project = "a" | "b" | "c" | "hidden" | "foreign";
const names = Object.keys(roles) as Name[];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const projects: Record<Project, string> = {
  a: randomUUID(),
  b: randomUUID(),
  c: randomUUID(),
  hidden: randomUUID(),
  foreign: randomUUID(),
};
const workspaceOf = (project: Project) =>
  project === "foreign" ? ws.other : ws.own;

type Dates = {
  planned: { date: string } | null;
  deadline: { date: string } | null;
};
type Task = Dates & { id: string; title: string; version: number };
type Outcome = {
  tasks: (Dates & { id: string; version: number; former: Dates })[];
  movedAlong: number;
  conflicts: { taskId: string; blockerId: string; reason: string }[];
  hiddenNotMoved: number;
};
type Undo = {
  version: number;
  revert: {
    tasks: (Dates & { id: string; version: number })[];
    proof: string;
  };
};
type Result = Outcome & { undo: Undo | null };

const request = (
  method: "GET" | "POST" | "PUT" | "PATCH",
  url: string,
  who: Name,
  body?: object,
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": key }),
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}

/** Far enough away that no deadline is near. */
const on = (day: number) => ({
  date: new Date(Date.UTC(2041, 0, day)).toISOString().slice(0, 10),
});
const dates = (start: number, end: number): Dates => ({
  planned: on(start),
  deadline: on(end),
});
const create = async (
  title: string,
  start: number,
  end: number,
  project: Project = "a",
) =>
  ok<Task>(
    await request(
      "POST",
      `/api/v1/projects/${projects[project]}/tasks`,
      "lead",
      { title: `${title} ${run}`, ...dates(start, end) },
    ),
    201,
  );
const wait = async (task: Task, ...blockers: Task[]) => {
  for (const blocker of blockers) {
    await ok(
      await request(
        "PUT",
        `/api/v1/tasks/${task.id}/blocked-by/${blocker.id}`,
        "lead",
      ),
    );
  }
};
/** Each waits for the one before. */
const chain = async (...tasks: Task[]) => {
  for (const [index, task] of tasks.slice(1).entries()) {
    await wait(task, tasks[index]!);
  }
  return tasks;
};
const schedule = (task: { id: string }) => `/api/v1/tasks/${task.id}/schedule`;
const move = (
  task: { id: string; version: number },
  change: object,
  who: Name = "editor",
) => request("POST", schedule(task), who, { version: task.version, ...change });
const preview = (task: { id: string }, change: object, who: Name = "editor") =>
  request("POST", `${schedule(task)}/preview`, who, change);
const moved = async (task: Task, change: object, who?: Name) =>
  ok<Result>(await move(task, change, who));
const revert = (task: Task, undo: Undo, who: Name = "editor") =>
  request("POST", schedule(task), who, undo);
/** Dates and version in the database. */
const stored = (...tasks: { id: string }[]) =>
  tasks.map(({ id }) =>
    psql(
      "postgres",
      `SELECT concat_ws(' ', planned_date, deadline_date, version) FROM app.task WHERE id = '${id}'`,
    ),
  );
const state = (start: number, end: number, version: number) =>
  `${on(start).date} ${on(end).date} ${version}`;

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const userList = names.map((n) => `'${ids[n]}'`).join(",");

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
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-gantt-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Gantt 1 ${run}'), ('${ws.other}', 'Gantt 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "stranger")
    .map(
      (n) =>
        `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`,
    )
    .join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${(Object.keys(projects) as Project[]).map((p) => `('${projects[p]}', '${workspaceOf(p)}', '${p}')`).join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${names
    .flatMap((n) =>
      Object.entries(roles[n]).map(
        ([p, key]) =>
          `('${projects[p as Project]}', '${workspaceOf(p as Project)}', '${ids[n]}', ${role(`project_${key}`)})`,
      ),
    )
    .join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'gantt ${run}', '${tokens[n].hash}', 'p')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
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

/** The page of the app as the account sees it, with its session. */
const page = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
/** Without the data of the scripts, which name also what is not rendered. */
const rendered = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, "");
const text = async (path: string, who: Name) => {
  const response = await page(path, who);
  expect(response.status, path).toBe(200);
  return response.text();
};

describe("the chart of a page", () => {
  const CHART = "?darstellung=gantt";
  const path = (project: Project) =>
    `/workspaces/${ws.own}/projekte/${projects[project]}${CHART}`;
  const barOf = (task: { id: string }) => `data-gantt-bar="${task.id}"`;

  it("shows only what the account sees, and the rest as a number", async () => {
    const shown = await create("Sichtbar", 1, 3);
    const secret = await create("Geheim", 4, 5, "hidden");
    const away = await create("Anderswo", 4, 5, "b");
    const last = await create("Danach", 2, 9);
    await wait(last, shown, secret, away);

    const html = await text(path("a"), "editor");
    for (const task of [shown, last]) expect(html).toContain(barOf(task));
    expect(html).toContain(`wartet auf „${shown.title}“`);
    expect(html).toContain(
      "2 Abhängigkeiten zu Aufgaben, die hier nicht gezeigt werden",
    );
    for (const task of [secret, away]) expect(html).not.toContain(task.title);
    expect(html).not.toContain(secret.id);
    expect(rendered(html)).toContain("data-drag-item");

    // Who only reads sees no way to change anything.
    const read = await text(path("a"), "reader");
    expect(read).toContain(barOf(last));
    expect(read).not.toContain(secret.id);
    expect(read).not.toContain(secret.title);
    for (const mark of ["data-drag-item", "Termin setzen", "Aktionen für"]) {
      expect(rendered(read), mark).not.toContain(mark);
    }
    expect(await text(path("hidden"), "lead")).toContain(barOf(secret));
    for (const [project, who] of [
      ["hidden", "editor"],
      ["b", "reader"],
      ["a", "outsider"],
      ["a", "stranger"],
    ] as const) {
      expect((await page(path(project), who)).status, who).toBe(404);
    }
  });

  it("has the own tasks alone over all projects", async () => {
    const own = await create("Meine", 1, 3, "b");
    const other = await create("Fremde", 1, 3, "b");
    psql(
      "postgres",
      `UPDATE app.task SET assignee_id = '${ids.editor}' WHERE id = '${own.id}'`,
    );
    const mine = `/workspaces/${ws.own}/aufgaben${CHART}`;
    const html = await text(mine, "editor");
    expect(html).toContain(barOf(own));
    expect(html).not.toContain(other.id);
    expect(await text(mine, "second")).not.toContain(own.id);
    for (const who of ["outsider", "stranger"] as const) {
      expect((await page(mine, who)).status, who).toBe(404);
    }
  });
});

describe("a saved view as a Gantt chart", () => {
  const view = {
    name: "Zeitplan",
    presentation: "gantt",
    options: { group: "status", rule: "overlap", skipWeekends: true },
  };
  const RULES = "&abhaengige=ueberschneidung&wochenenden=ohne";
  type View = { id: string; version: number; options: object };

  for (const [place, path, order] of [
    ["a project", `/api/v1/projects/${projects.a}/views`, ""],
    [
      "the own tasks",
      `/api/v1/workspaces/${ws.own}/my-task-views`,
      "&spalten=kategorie&sortierung=deadline",
    ],
  ] as const) {
    it(`keeps for ${place} what moving a task does`, async () => {
      const created = await ok<View>(
        await request("POST", path, "editor", view),
        201,
      );
      expect(created.options).toMatchObject(view.options);
      const one = `${path}/${created.id}`;
      const found = await ok<object>(await request("GET", one, "editor"));
      expect(found).toMatchObject({
        presentation: "gantt",
        options: view.options,
        resolved: {
          query: `?darstellung=gantt&gruppe=status${order}${RULES}`,
          options: view.options,
          ignored: [],
        },
      });
      // One from before knows none of it, and can be made one.
      const plain = await ok<View>(
        await request("POST", path, "editor", {
          name: "Früher",
          presentation: "list",
          options: {},
        }),
        201,
      );
      expect(plain.options).not.toHaveProperty("rule");
      const changed = await ok<View>(
        await request("PATCH", `${path}/${plain.id}`, "editor", {
          version: plain.version,
          presentation: "gantt",
          options: { rule: "gap" },
        }),
      );
      expect(changed.options).toMatchObject({ rule: "gap" });
      await refusal(
        await request("PATCH", one, "editor", {
          version: created.version,
          options: { rule: "always" },
        }),
        400,
        "invalid_request",
      );
      // Personal: for others in the same place it does not exist.
      for (const who of ["second", "outsider", "stranger"] as const) {
        await refusal(await request("GET", one, who), 404, "not_found");
      }
    });
  }

  it("has no rule in the project overview, where nothing waits", async () => {
    const path = `/api/v1/workspaces/${ws.own}/project-views`;
    const table = { name: "Tabelle", presentation: "table", options: {} };
    for (const refused of [
      { ...table, presentation: "calendar" },
      { ...table, presentation: "gantt", options: { rule: "gap" } },
    ]) {
      const response = await request("POST", path, "editor", refused);
      await refusal(response, 400, "invalid_request");
    }
  });
});

describe("the rules", () => {
  it("changes the named task alone unless told otherwise", async () => {
    const [first, next] = await chain(
      await create("allein", 1, 3),
      await create("danach", 4, 5),
    );
    const result = await moved(first!, dates(3, 5));
    expect(result).toMatchObject({
      tasks: [{ id: first!.id, version: 2, ...dates(3, 5) }],
      movedAlong: 0,
      conflicts: [
        { taskId: next!.id, blockerId: first!.id, reason: "overlap" },
      ],
      hiddenNotMoved: 0,
    });
    expect(result.tasks[0]!.former).toEqual(dates(1, 3));
    expect(stored(first!, next!)).toEqual([state(3, 5, 2), state(4, 5, 1)]);
  });

  it("moves who overlaps, over projects, like any other change of a task", async () => {
    const tasks = await chain(
      await create("eins", 1, 3),
      await create("zwei", 4, 5, "b"),
      await create("drei", 6, 6),
      await create("weit weg", 20, 21, "b"),
    );
    const result = await moved(tasks[0]!, {
      deadline: on(5),
      rule: "overlap",
    });
    expect(result).toMatchObject({ movedAlong: 2, conflicts: [] });
    expect(stored(...tasks)).toEqual([
      state(1, 5, 2),
      state(6, 7, 2),
      state(8, 8, 2),
      state(20, 21, 1),
    ]);
    const [, second] = tasks;
    const history = await ok<{
      data: { field: string; oldValue: unknown; newValue: unknown }[];
    }>(
      await request(
        "GET",
        `/api/v1/tasks/${second!.id}/history?order=desc&fields=field,oldValue,newValue`,
        "editor",
      ),
    );
    expect(history.data.slice(0, 2)).toEqual([
      { field: "deadline", oldValue: on(5), newValue: on(7) },
      { field: "planned", oldValue: on(4), newValue: on(6) },
    ]);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.change WHERE project_id = '${projects.b}'
            AND object_type = 'task' AND object_id = '${second!.id}' AND version = 2`,
      ),
    ).toBe("1");
  });

  it("keeps the distance forward as well", async () => {
    const tasks = await chain(
      await create("vor", 10, 12),
      await create("vor zwei", 14, 15, "b"),
      await create("vor drei", 20, 20),
    );
    const result = await moved(tasks[0]!, { ...dates(6, 8), rule: "gap" });
    expect(result.movedAlong).toBe(2);
    expect(stored(...tasks)).toEqual([
      state(6, 8, 2),
      state(10, 11, 2),
      state(16, 16, 2),
    ]);
  });

  it("counts in the days of the account", async () => {
    const [first, next] = await chain(
      await create("spät", 1, 3),
      await create("morgens", 5, 5),
    );
    // Shortly after midnight on the 5th in Berlin, the zone of an account that chose none.
    const late = {
      at: "2041-01-04T23:30:00.000Z",
      timeZone: "Europe/London",
    };
    const result = await moved(first!, { deadline: late, rule: "overlap" });
    expect(result.tasks.map(({ deadline }) => deadline)).toEqual([late, on(6)]);
    expect(stored(next!)).toEqual([state(6, 6, 2)]);
  });

  it("refuses what is no change", async () => {
    const task = await create("ungültig", 4, 6);
    const invalid = (change: object) =>
      move(task, change).then((r) => refusal(r, 400, "invalid_request"));
    expect(await invalid({})).toHaveProperty("message");
    expect(await invalid({ planned: on(7) })).toMatchObject({
      field: "planned",
    });
    expect(await invalid({ deadline: { date: "2041-02-30" } })).toMatchObject({
      field: "deadline",
    });
    await refusal(
      await move({ ...task, version: 2 }, dates(5, 6)),
      409,
      "version_conflict",
    );
    expect(await moved(task, dates(4, 6))).toMatchObject({
      tasks: [],
      undo: null,
    });
    expect(stored(task)).toEqual([state(4, 6, 1)]);
  });
});

describe("the preview", () => {
  it("answers the same and changes nothing", async () => {
    const tasks = await chain(
      await create("Vorschau", 1, 3),
      await create("Vorschau zwei", 4, 5, "b"),
    );
    const before = stored(...tasks);
    const change = { ...dates(2, 4), rule: "overlap" };
    const foreseen = await ok<Outcome>(await preview(tasks[0]!, change));
    expect(foreseen).not.toHaveProperty("undo");
    expect(stored(...tasks)).toEqual(before);
    const { undo, ...done } = await moved(tasks[0]!, change);
    expect(undo).not.toBeNull();
    const plain = ({ tasks: all, ...rest }: Outcome) => ({
      ...rest,
      tasks: all.map((task) => ({ ...task, version: 0 })),
    });
    expect(plain(foreseen)).toEqual(plain(done));
  });
});

describe("rights", () => {
  it("only counts who waits in a hidden project, and nothing moves over it", async () => {
    const [first, hidden, last] = await chain(
      await create("offen", 1, 3),
      await create("geheim", 4, 5, "hidden"),
      await create("dahinter", 6, 7, "b"),
    );
    const change = { ...dates(3, 5), rule: "gap" };
    for (const response of [
      await preview(first!, change),
      await move(first!, change),
    ]) {
      const text = await response.text();
      expect(response.status, text).toBe(200);
      expect(text).not.toContain("geheim");
      expect(text).not.toContain(hidden!.id);
      expect(JSON.parse(text)).toMatchObject({
        movedAlong: 0,
        conflicts: [],
        hiddenNotMoved: 1,
      });
    }
    expect(stored(hidden!, last!)).toEqual([state(4, 5, 1), state(6, 7, 1)]);

    const result = await moved(
      { ...first!, version: 2 },
      { ...dates(4, 6), rule: "gap" },
      "lead",
    );
    expect(result).toMatchObject({ movedAlong: 2, hiddenNotMoved: 0 });
  });

  it("leaves a task that may not be edited, and names it as a conflict", async () => {
    const [first, fixed, last] = await chain(
      await create("beweglich", 1, 3),
      await create("fest", 4, 5, "c"),
      await create("hinter fest", 6, 7),
    );
    const result = await moved(first!, { ...dates(3, 5), rule: "overlap" });
    expect(result).toMatchObject({
      movedAlong: 0,
      conflicts: [
        { taskId: fixed!.id, blockerId: first!.id, reason: "not_editable" },
      ],
      hiddenNotMoved: 0,
    });
    expect(stored(fixed!, last!)).toEqual([state(4, 5, 1), state(6, 7, 1)]);
  });

  it("refuses everybody who may not edit the task", async () => {
    const [first, next] = await chain(
      await create("geschützt", 1, 3),
      await create("geschützt zwei", 4, 5, "b"),
    );
    const change = { ...dates(2, 4), rule: "overlap" };
    const { undo, tasks } = await moved(first!, change);
    const now = { id: first!.id, version: tasks[0]!.version };
    const before = stored(first!, next!);
    for (const [who, status, code] of [
      ["reader", 403, "forbidden"],
      ["outsider", 404, "not_found"],
      ["stranger", 404, "not_found"],
    ] as const) {
      await refusal(await move(now, dates(5, 6), who), status, code);
      await refusal(await preview(now, dates(5, 6), who), status, code);
      await refusal(await revert(first!, undo!, who), status, code);
    }
    expect(stored(first!, next!)).toEqual(before);
    // Another member with the same rights may move it, but not take back what it did not do.
    await ok(await preview(now, dates(5, 6), "second"));
    await refusal(
      await revert(first!, undo!, "second"),
      400,
      "invalid_request",
    );
    expect(stored(first!, next!)).toEqual(before);
    await ok(await revert(first!, undo!));
  });
});

describe("taking it back", () => {
  const change = { ...dates(3, 5), rule: "overlap" };
  const three = async (name: string) =>
    chain(
      await create(name, 1, 3),
      await create(`${name} zwei`, 4, 5, "b"),
      await create(`${name} drei`, 6, 7),
    );

  it("restores all dates, and that can be taken back as well", async () => {
    const tasks = await three("zurück");
    const { undo } = await moved(tasks[0]!, change);
    const back = await ok<Result>(await revert(tasks[0]!, undo!));
    expect(back).toMatchObject({ movedAlong: 2, conflicts: [] });
    expect(stored(...tasks)).toEqual([
      state(1, 3, 3),
      state(4, 5, 3),
      state(6, 7, 3),
    ]);
    // Once is enough.
    await refusal(await revert(tasks[0]!, undo!), 409, "version_conflict");
    await ok(await revert(tasks[0]!, back.undo!));
    expect(stored(...tasks)).toEqual([
      state(3, 5, 4),
      state(6, 7, 4),
      state(8, 9, 4),
    ]);
  });

  it("overwrites nothing after a change by somebody else", async () => {
    const tasks = await three("fremd");
    const { undo } = await moved(tasks[0]!, change);
    await ok(
      await request("PATCH", `/api/v1/tasks/${tasks[2]!.id}`, "second", {
        version: 2,
        deadline: on(30),
      }),
    );
    const before = stored(...tasks);
    await refusal(await revert(tasks[0]!, undo!), 409, "conflict");
    expect(stored(...tasks)).toEqual(before);
  });

  it("is no way around the rules or the rights", async () => {
    const tasks = await three("gefälscht");
    const { undo } = await moved(tasks[0]!, change);
    const before = stored(...tasks);
    const [own, ...others] = undo!.revert.tasks;
    const forged = [
      { ...undo!.revert, tasks: [{ ...own!, ...dates(9, 1) }, ...others] },
      { ...undo!.revert, tasks: [own!] },
      { ...undo!.revert, proof: "x".repeat(undo!.revert.proof.length) },
    ];
    for (const entry of forged) {
      await refusal(
        await revert(tasks[0]!, { ...undo!, revert: entry }),
        400,
        "invalid_request",
      );
    }
    // Of another task, and together with another change.
    await refusal(await revert(tasks[1]!, undo!), 400, "invalid_request");
    await refusal(
      await move(tasks[0]!, { ...undo!, planned: on(1) }),
      400,
      "invalid_request",
    );
    expect(stored(...tasks)).toEqual(before);

    const setRole = (key: string) =>
      psql(
        "postgres",
        `UPDATE app.project_member SET role_id = ${role(key)}
          WHERE project_id = '${projects.b}' AND user_id = '${ids.editor}'`,
      );
    setRole("project_viewer");
    try {
      await refusal(await revert(tasks[0]!, undo!), 403, "forbidden");
    } finally {
      setRole("project_editor");
    }
    expect(stored(...tasks)).toEqual(before);
  });
});

describe("moving and connecting in the app", () => {
  /** Calls an action of the chart as its page does. */
  async function call<Answer>(
    action: string,
    task: { id: string },
    fields: Record<string, string>,
    who: Name = "editor",
    project: Project = "a",
  ): Promise<Answer> {
    const text = await callByName(
      action,
      `/workspaces/${ws.own}/projekte/${projects[project]}?darstellung=gantt`,
      cookies[who],
      Object.entries({
        workspaceId: ws.own,
        projectId: projects[project],
        taskId: task.id,
        ...fields,
      }),
    );
    const answer = text
      .split("\n")
      .map(
        (row) =>
          /^[0-9a-f]+:(\{"status":"(?:moved|refused|changed)".*\})$/.exec(
            row,
          )?.[1],
      )
      .find((row) => row !== undefined);
    expect(answer, text).toBeDefined();
    return JSON.parse(answer!) as Answer;
  }
  const send = (task: { id: string }, change: object | string, who?: Name) =>
    call<ScheduleAnswer>(
      "rescheduleAction",
      task,
      { change: typeof change === "string" ? change : JSON.stringify(change) },
      who,
    );
  const undoOf = (answer: ScheduleAnswer) => {
    expect(answer.status, answer.message).toBe("moved");
    return (answer as { undo: string }).undo;
  };
  const change = { version: 1, ...dates(3, 5), rule: "overlap" };
  const pair = (name: string) =>
    Promise.all([
      create(name, 1, 3),
      create(`${name} zwei`, 4, 5, "b"),
      create(`${name} drei`, 6, 7),
    ]).then((tasks) => chain(...tasks));

  it("follows the rule it is told, says what came of it and takes it back", async () => {
    const tasks = await pair("Balken");
    const answer = await send(tasks[0]!, change);
    expect(answer).toMatchObject({
      status: "moved",
      version: 2,
      message: `„${tasks[0]!.title}“: 3. Jan. 2041 bis 5. Jan. 2041. 2 abhängige Aufgaben mitgezogen.`,
    });
    expect(stored(...tasks)).toEqual([
      state(3, 5, 2),
      state(6, 7, 2),
      state(8, 9, 2),
    ]);
    const back = await send(tasks[0]!, undoOf(answer));
    expect(back).toMatchObject({ status: "moved", undo: null });
    expect(back.message).toContain("wieder 1. Jan. 2041 bis 3. Jan. 2041");
    expect(stored(...tasks)).toEqual([
      state(1, 3, 3),
      state(4, 5, 3),
      state(6, 7, 3),
    ]);
    // Another view, another rule: here nothing follows, and the conflict is said.
    const alone = await send(tasks[0]!, {
      ...change,
      version: 3,
      rule: "none",
    });
    expect(alone.message).toContain("1 Konflikt bleibt.");
    expect(stored(tasks[1]!)).toEqual([state(4, 5, 3)]);
    // The 4th of 2041 is a Friday.
    const free = await create("Wochenende", 1, 4);
    await send(free, { version: 1, deadline: on(5), skipWeekends: true });
    expect(stored(free)).toEqual([state(1, 7, 2)]);
  });

  it("overwrites nothing that somebody else changed", async () => {
    const tasks = await pair("Zugleich");
    const answer = await send(tasks[0]!, change);
    await ok(
      await request("PATCH", `/api/v1/tasks/${tasks[2]!.id}`, "second", {
        version: 2,
        deadline: on(30),
      }),
    );
    const before = stored(...tasks);
    const back = await send(tasks[0]!, undoOf(answer));
    expect(back.status).toBe("refused");
    expect(back.message).toContain("seitdem geändert");
    const late = await send(tasks[0]!, change);
    expect(late).toMatchObject({
      status: "refused",
      current: { version: 2, ...dates(3, 5) },
    });
    expect(late.message).toContain("inzwischen geändert");
    expect(stored(...tasks)).toEqual(before);
  });

  it("only counts what stays, and names no hidden task", async () => {
    const first = await create("Anfang", 1, 3);
    const secret = await create("Verborgen", 4, 5, "hidden");
    const fixed = await create("Fest", 4, 5, "c");
    await wait(secret, first);
    await wait(fixed, first);
    const answer = await send(first, { ...change, rule: "gap" });
    expect(answer.message).toContain(
      "1 abhängige Aufgabe bleibt stehen, weil du sie nicht bearbeiten darfst.",
    );
    expect(answer.message).toContain(
      "1 abhängige Aufgabe ohne Zugriff bleibt stehen.",
    );
    expect(JSON.stringify(answer)).not.toContain(secret.title);
    expect(JSON.stringify(answer)).not.toContain(secret.id);
    expect(stored(secret, fixed)).toEqual([state(4, 5, 1), state(4, 5, 1)]);
  });

  it("refuses everybody who may not edit, and what is no change", async () => {
    const tasks = await pair("Verboten");
    const undo = undoOf(await send(tasks[0]!, change));
    const before = stored(...tasks);
    const next = { ...change, version: 2, ...dates(8, 9) };
    for (const [who, reason] of [
      ["reader", "fehlt die Berechtigung"],
      ["outsider", "gibt es hier nicht mehr"],
      ["stranger", "gibt es hier nicht mehr"],
    ] as const) {
      for (const sent of [next, undo]) {
        const answer = await send(tasks[0]!, sent, who);
        expect(answer.status, who).toBe("refused");
        expect(answer.message, who).toContain(reason);
      }
    }
    // With the same rights, but it was not the own change.
    expect((await send(tasks[0]!, undo, "second")).status).toBe("refused");
    for (const wrong of [
      "x",
      "{}",
      { version: 2 },
      { version: 2, ...dates(9, 8) },
      { version: 2, ...dates(1, 2), rule: "always" },
      dates(1, 2),
    ]) {
      const answer = await send(tasks[0]!, wrong);
      expect(answer.status, JSON.stringify(wrong)).toBe("refused");
    }
    expect(stored(...tasks)).toEqual(before);
    expect((await send(tasks[0]!, next, "second")).status).toBe("moved");
  });

  it("connects what the account may, over projects, without a circle", async () => {
    const first = await create("Zuerst", 1, 3);
    const next = await create("Danach", 4, 5, "b");
    const secret = await create("Fremd", 4, 5, "hidden");
    const link = (
      task: Task,
      blocker: Task,
      intent: "add" | "remove" = "add",
      who?: Name,
      project?: Project,
    ) =>
      call<LinkAnswer>(
        "linkTasksAction",
        task,
        { blockerId: blocker.id, intent },
        who,
        project,
      );
    const linked = () =>
      psql(
        "postgres",
        `SELECT count(*) FROM app.task_dependency
          WHERE task_id IN ('${first.id}', '${next.id}', '${secret.id}')`,
      );
    for (const [who, reason] of [
      ["reader", "fehlt die Berechtigung"],
      ["outsider", "gibt es hier nicht mehr"],
      ["stranger", "gibt es hier nicht mehr"],
    ] as const) {
      const answer = await link(first, next, "add", who);
      expect(answer.status, who).toBe("refused");
      expect(answer.message, who).toContain(reason);
    }
    const hidden = await link(first, secret);
    expect(hidden.status).toBe("refused");
    expect(hidden.message).not.toContain(secret.title);
    expect(linked()).toBe("0");

    expect(await link(next, first, "add", "editor", "b")).toEqual({
      status: "changed",
      message: `„${next.title}“ wartet jetzt auf „${first.title}“.`,
    });
    // Who comes second did not do it, and is not offered to take it back.
    const again = await link(next, first, "add", "second", "b");
    expect(again.status).toBe("refused");
    expect(again.message).toContain("wartet schon");
    const circle = await link(first, next);
    expect(circle.status).toBe("refused");
    expect(circle.message).toContain("Kreis");
    expect(linked()).toBe("1");
    expect(await link(next, first, "remove", "editor", "b")).toMatchObject({
      status: "changed",
    });
    expect(linked()).toBe("0");
    const gone = await link(next, first, "remove", "editor", "b");
    expect(gone.status).toBe("refused");
  });

  it("offers it on the page only to who may edit", async () => {
    // Ten years earlier: a bar beyond the end of the chart has no end to take.
    const task = await create("Griffe", -3650, -3648);
    const path = `/workspaces/${ws.own}/projekte/${projects.a}?darstellung=gantt&gruppe=keine&sortierung=deadline`;
    const part = 'data-gantt-part="link"';
    expect(rendered(await text(path, "editor"))).toContain(part);
    const read = rendered(await text(path, "reader"));
    expect(read).toContain(`data-gantt-bar="${task.id}"`);
    for (const mark of ["data-gantt-part", "Shift+ArrowLeft"]) {
      expect(read, mark).not.toContain(mark);
    }
  });
});

it("works on what a change at the same time leaves", async () => {
  const tasks = await chain(
    await create("gleichzeitig", 1, 3),
    await create("gleichzeitig zwei", 4, 5),
    await create("gleichzeitig drei", 6, 7),
  );
  const session = psqlConnection("postgres");
  let output = "";
  session.stdout!.on("data", (chunk) => (output += String(chunk)));
  let pid = "";
  let moving: Promise<Response>;
  try {
    session.stdin!.write(
      `BEGIN; UPDATE app.task SET planned_date = '${on(10).date}', deadline_date = '${on(12).date}' WHERE id = '${tasks[1]!.id}'; SELECT 'pid=' || pg_backend_pid() || ';';\n`,
    );
    await waitFor(
      async () => (pid = /pid=(\d+);/.exec(output)?.[1] ?? ""),
      (found) => found !== "",
      20_000,
      50,
    );
    expect(pid).not.toBe("");
    moving = move(tasks[0]!, { ...dates(4, 6), rule: "overlap" });
    const blocked = await waitFor(
      async () =>
        psql(
          "postgres",
          `SELECT count(*) FROM pg_stat_activity WHERE ${pid} = ANY (pg_blocking_pids(pid))`,
        ),
      (count) => count === "1",
      20_000,
      100,
    );
    expect(blocked).toBe("1");
  } finally {
    session.stdin!.end("COMMIT;\n");
  }
  // The second one no longer overlaps, so neither it nor the third moves.
  expect(await ok<Result>(await moving)).toMatchObject({
    movedAlong: 0,
    conflicts: [],
  });
  expect(stored(...tasks)).toEqual([
    state(4, 6, 2),
    state(10, 12, 2),
    state(6, 7, 1),
  ]);
});

it("runs once per key, and in a batch", async () => {
  const [first, next] = await chain(
    await create("Stapel", 1, 3),
    await create("Stapel zwei", 4, 5),
  );
  const key = randomUUID();
  const body = { version: 1, ...dates(2, 4), rule: "gap" };
  const send = () => request("POST", schedule(first!), "editor", body, key);
  const answer = await ok<Result>(await send());
  expect(await ok<Result>(await send())).toEqual(answer);
  expect(stored(first!, next!)).toEqual([state(2, 4, 2), state(5, 6, 2)]);

  const batch = await ok<{ results: { status: number; body: Result }[] }>(
    await request("POST", "/api/v1/batch", "editor", {
      operations: [
        { method: "POST", path: schedule(first!), body: answer.undo! },
      ],
    }),
  );
  expect(batch.results[0]).toMatchObject({
    status: 200,
    body: { movedAlong: 1 },
  });
  expect(stored(first!, next!)).toEqual([state(1, 3, 3), state(4, 5, 3)]);
});

describe("many tasks", () => {
  /** A chain of one-day tasks behind this one, day after day from start on. */
  const grow = (first: Task, start: number, count: number) =>
    psql(
      "postgres",
      `WITH new AS MATERIALIZED (SELECT gen_random_uuid() AS id, n FROM generate_series(1, ${count}) AS n),
  placed AS (INSERT INTO app.task_project (task_id, project_id, workspace_id)
             SELECT id, '${projects.b}', '${ws.own}' FROM new),
  made AS (INSERT INTO app.task (id, workspace_id, title, status_id, planned_date, deadline_date)
           SELECT new.id, '${ws.own}', 'Kette ' || n, t.status_id,
                  DATE '${on(start).date}' + n - 1, DATE '${on(start).date}' + n - 1
             FROM new, app.task t WHERE t.id = '${first.id}'),
  kept AS (SELECT string_agg(id::text, ',' ORDER BY n) AS ids FROM new)
SELECT ids FROM kept`,
    )
      .split(",")
      .map((id) => id.trim());
  const link = (chained: string[]) =>
    psql(
      "postgres",
      `INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id)
       SELECT c.id, c.blocker, '${ws.own}'
         FROM (SELECT id, lag(id) OVER (ORDER BY n) AS blocker
                 FROM unnest(ARRAY[${chained.map((id) => `'${id}'`).join(",")}]::uuid[]) WITH ORDINALITY AS t (id, n)) c
        WHERE c.blocker IS NOT NULL`,
    );

  it("moves a chain of 500 and takes it back", async () => {
    const first = await create("lange Kette", 1, 1);
    const others = grow(first, 2, 500);
    link([first.id, ...others]);
    const last = { id: others.at(-1)! };
    const result = await moved(first, { ...dates(1, 3), rule: "overlap" });
    expect(result.movedAlong).toBe(500);
    expect(result.conflicts).toEqual([]);
    expect(stored(first, last)).toEqual([state(1, 3, 2), state(503, 503, 2)]);
    expect(
      psql(
        "postgres",
        `SELECT count(DISTINCT h.task_id) || ' ' || count(DISTINCT c.object_id)
           FROM app.task t
           LEFT JOIN app.task_history h ON h.task_id = t.id AND h.field = 'deadline'
           LEFT JOIN app.change c ON c.workspace_id = t.workspace_id AND c.object_id = t.id AND c.version = 2
          WHERE t.id = ANY (ARRAY[${others.map((id) => `'${id}'`).join(",")}]::uuid[])`,
      ),
    ).toBe("500 500");
    await ok(await revert(first, result.undo!));
    expect(stored(first, last)).toEqual([state(1, 1, 3), state(501, 501, 3)]);
  });

  it("refuses more than the limit, but not for the task alone", async () => {
    const first = await create("zu viele", 1, 1);
    const others = grow(first, 2, SCHEDULE_MAX_TASKS + 1);
    link([first.id, ...others]);
    const change = { ...dates(1, 2), rule: "gap" };
    for (const response of [
      await preview(first, change),
      await move(first, change),
    ]) {
      const error = await refusal(response, 409, "conflict");
      expect(error.message).toContain(String(SCHEDULE_MAX_TASKS));
    }
    expect(stored(first)).toEqual([state(1, 1, 1)]);
    await moved(first, dates(1, 2));
  });
});
