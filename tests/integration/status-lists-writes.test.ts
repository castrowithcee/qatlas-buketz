import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAutomation } from "@/lib/automations";
import { statusMark } from "@/lib/catalogs/rules";
import {
  createChatChannel,
  createTaskFromChatMessage,
  writeChatMessage,
} from "@/lib/chat";
import { loadTargets } from "@/lib/import/assign";
import { getLinkOverview } from "@/lib/links";
import { readTargetTitles } from "@/lib/pages/content-titles";
import { getInProjectLists, getTypeLists } from "@/lib/tasks";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  ok,
  setRole,
  setUp,
  sql,
  team,
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  assign,
  entry,
  first,
  give,
  leave,
  newLists,
  newProject,
  newTask,
  share,
  versionOf,
  withOwnLists,
  type Lists,
} from "./status-lists-data";
import { baseUrl } from "./stack";

// Whatever writes a status or type at a task takes one of the lists that apply to it, and a task that comes under other
// lists follows them. The first lists of the workspace hold Offen, In Arbeit, In Prüfung, Erledigt and Verworfen, and
// Aufgabe and Fehler. Those made here hold Idee, Live (of the checkbox), Erledigt and Verworfen, and Kampagne and Fehler.

// The operations that no request reaches run here, against the runtime role.
vi.mock("@/lib/db", async () => import("./psql-db"));

const origin = new URL(baseUrl).origin;

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
});
afterAll(tearDown);

const UNKNOWN = {
  status: "Not an active status of this workspace.",
  type: "Not an active task type of this workspace.",
};
const personalProject = (name: string) =>
  ok(
    call("member", "POST", `/workspaces/${ws.own}/projects`, {
      name,
      personal: true,
    }),
    201,
  );
const change = (task: Doc, body: object, n: Name = "member") =>
  call(n, "PATCH", `/tasks/${task.id}`, {
    version: Number(versionOf("task", task.id)),
    ...body,
  });
const addBelow = (task: Doc, body: object = {}, n: Name = "member") =>
  call(n, "POST", `/tasks/${task.id}/subtasks`, {
    title: "Darunter",
    ...body,
  });
/** The message of a refused value of this field. */
async function refused(
  answer: Promise<Response>,
  field: string,
): Promise<string> {
  const { error } = await ok<{ error: { message: string; field: string } }>(
    answer,
    400,
  );
  expect(error.field).toBe(field);
  return error.message;
}
/** Names of status and type, and the category. */
const valuesOf = (id: string) =>
  sql(`SELECT concat_ws('|', s.name, COALESCE(y.name, '-'), s.category) FROM app.task t
  JOIN app.task_status s ON s.id = t.status_id LEFT JOIN app.task_type y ON y.id = t.type_id WHERE t.id = '${id}'`);
/** Whether the status of the task is of the list that applies to it. */
const fits = (id: string) =>
  acting(
    "member",
    `SELECT l.status_list_id = s.list_id FROM app.task_lists('{${id}}') l, task t JOIN task_status s ON s.id = t.status_id
      WHERE t.id = '${id}';`,
  ) === "t";
const fieldsTold = (id: string) =>
  sql(
    `SELECT string_agg(field, ',' ORDER BY seq) FROM app.task_history WHERE task_id = '${id}'`,
  );
const move = (task: Doc, from: string, to: string, body: object = {}) =>
  ok<Doc & { undo: { revert: object } }>(
    call("member", "POST", `/tasks/${task.id}/projects/${from}/move`, {
      version: Number(versionOf("task", task.id)),
      to,
      ...body,
    }),
  );
const CHANGES = `/workspaces/${ws.own}/changes`;
/** Afterwards tells the last that the account has heard of a task since: what, and in which version. */
async function listen(n: Name) {
  const { nextCursor } = await ok<{ nextCursor: string }>(
    call(n, "GET", CHANGES),
  );
  return async (id: string) => {
    const { data } = await ok<{
      data: { id: string; kind: string; version: number }[];
    }>(call(n, "GET", `${CHANGES}?limit=100&after=${nextCursor}`));
    const last = data.findLast((it) => it.id === id);
    return last && `${last.kind} ${last.version}`;
  };
}
const current = (task: Doc) => `upsert ${versionOf("task", task.id)}`;

describe("a status or type of another list", () => {
  it("is refused for a new and a changed task, with what can be chosen", async () => {
    const project = newProject("Werbung");
    const own = withOwnLists(project);
    const named = (field: "status" | "type", names: string[]) =>
      names
        .map((name) => `${name} (${entry(field, own[field], name)})`)
        .join(", ");
    const cases = [
      [
        { status: entry("status", first().status, "In Arbeit") },
        `Not in the list of statuses that applies here. Choose one of: ${named("status", ["Idee", "Live", "Erledigt", "Verworfen"])}.`,
      ],
      [
        { type: entry("type", first().type, "Aufgabe") },
        `Not in the list of task types that applies here. Choose one of: ${named("type", ["Kampagne", "Fehler"])}.`,
      ],
    ] as const;
    const task = await newTask(project);
    const before = versionOf("task", task.id);
    for (const [value, message] of cases) {
      for (const answer of [
        change(task, value),
        addBelow(task, value),
        call("member", "POST", `/projects/${project}/tasks`, {
          title: "Neu",
          ...value,
        }),
      ]) {
        expect(await refused(answer, Object.keys(value)[0]!)).toBe(message);
      }
    }
    expect(valuesOf(task.id)).toBe("Idee|-|open");
    expect(versionOf("task", task.id)).toBe(before);

    await ok(
      change(task, {
        status: entry("status", own.status, "Live"),
        type: entry("type", own.type, "Kampagne"),
      }),
    );
    expect(valuesOf(task.id)).toBe("Live|Kampagne|done");
  });

  it("is told apart from one that is unknown, inactive or hidden, which are all alike", async () => {
    const project = newProject("Streng");
    const own = withOwnLists(project);
    const hidden = withOwnLists(
      newProject("Verschlossen", { member: "project_manager" }),
    );
    const inactive = {
      status: entry("status", own.status, "Erledigt"),
      type: entry("type", own.type, "Fehler"),
    };
    const task = await newTask(project);
    give(task, own, "Erledigt", "Fehler");
    admin(`UPDATE app.task_status SET active = false WHERE id = '${inactive.status}';
UPDATE app.task_type SET active = false WHERE id = '${inactive.type}';`);
    // What the task has stays valid.
    await ok(change(task, { ...inactive, title: "Umbenannt" }, "colleague"));
    give(task, own, "Idee", "Kampagne");
    for (const [field, name] of [
      ["status", "Idee"],
      ["type", "Kampagne"],
    ] as const) {
      for (const id of [
        randomUUID(),
        inactive[field],
        entry(field, hidden[field], name),
      ]) {
        expect(
          await refused(change(task, { [field]: id }, "colleague"), field),
        ).toBe(UNKNOWN[field]);
      }
    }
  });

  it("is refused where the lists come from a hidden project, without a word on that", async () => {
    const name = `Geheim ${randomUUID()}`;
    const hidden = newProject(name, { member: "project_manager" });
    const own = withOwnLists(hidden);
    const task = await newTask(hidden);
    await share(task, newProject("Offen für alle"));
    const foreign = { status: entry("status", first().status, "Offen") };
    const message = await refused(change(task, foreign, "colleague"), "status");
    expect(message).toContain(`Idee (${entry("status", own.status, "Idee")})`);
    for (const secret of [name, hidden, own.status]) {
      expect(message).not.toContain(secret);
    }
    const live = { status: entry("status", own.status, "Live") };
    await ok(change(task, live, "colleague"));
    expect(valuesOf(task.id)).toBe("Live|-|done");

    // A task below it is only where the colleague may edit, and has the lists there.
    expect(
      await refused(addBelow(task, live, "colleague"), "status"),
    ).toContain(`Offen (${foreign.status})`);
    const below = await ok(addBelow(task, {}, "colleague"), 201);
    expect(valuesOf(below.id)).toBe("Offen|-|open");
  });

  it("is refused before the required fields of a done one count", async () => {
    const project = newProject("Pflicht");
    const own = withOwnLists(project);
    const field = randomUUID();
    admin(`INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES
  ('${field}', '${ws.own}', '${project}', 'Ergebnis', 'text');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required)
  VALUES ('${ws.own}', '${project}', '${field}', 'task', 1, true);`);
    const task = await newTask(project);
    await refused(
      change(task, { status: entry("status", first().status, "Erledigt") }),
      "status",
    );
    const done = { status: entry("status", own.status, "Live") };
    expect(await ok(change(task, done), 409)).toMatchObject({
      error: { code: "required_fields_missing" },
    });
    await ok(change(task, { ...done, customFields: { [field]: "Gut" } }));
    expect(valuesOf(task.id)).toBe("Live|-|done");
  });

  it("is refused in a rule and not offered to an import", async () => {
    const project = newProject("Regeln");
    const own = withOwnLists(project);
    const foreign = entry("status", first().status, "Erledigt");
    const idea = entry("status", own.status, "Idee");
    const rule = (when: string, then: string) =>
      createAutomation(actor("member"), project, {
        trigger: { type: "task.status_changed", value: when },
        action: { type: "set_field", field: "status", value: then },
      });
    for (const [field, made] of [
      ["trigger", await rule(foreign, idea)],
      ["action", await rule(idea, foreign)],
    ] as const) {
      expect(made).toEqual({
        status: "invalid",
        field,
        message: expect.stringContaining(`Idee (${idea})`),
      });
    }
    expect(await rule(idea, entry("status", own.status, "Live"))).toMatchObject(
      { status: "created" },
    );

    const targets = await loadTargets(actor("member"), {
      projectId: project,
      workspaceId: ws.own,
    });
    const names = (of: { name: string }[]) => of.map(({ name }) => name);
    expect(names(targets!.status)).toEqual([
      "Idee",
      "Live",
      "Erledigt",
      "Verworfen",
    ]);
    expect(names(targets!.type)).toEqual(["Kampagne", "Fehler"]);
  });
});

describe("the first open status", () => {
  it("is that of the lists of the new task, also below one in several projects", async () => {
    const [one, two] = [newProject("Zwei"), newProject("Mehr")];
    withOwnLists(one);
    assign(two, newLists());
    const shared = await newTask(one);
    await share(shared, two);
    const personal = await personalProject("Nur für mich");
    withOwnLists(personal.id);
    const own = await newTask(personal.id);
    await share(own, newProject("Vom Team"));

    const below = await ok(addBelow(shared), 201);
    expect(fits(below.id)).toBe(true);
    const belowOwn = await ok(addBelow(own), 201);
    expect(fits(belowOwn.id)).toBe(true);
    // Next to a project of the team the one in the personal area is not where it was created.
    expect(valuesOf(belowOwn.id)).toBe("Offen|-|open");
  });

  it("is that of the project for a task from the chat", async () => {
    const project = newProject("Aus dem Chat");
    withOwnLists(project);
    const who = actor("member");
    const made = await createChatChannel(who, ws.own, {
      name: "Runde",
      kind: "open",
    });
    if (made.status !== "created") throw new Error(made.status);
    const { id: channel } = made.channel;
    const message = { id: randomUUID(), body: "Plakat drucken" };
    expect(await writeChatMessage(who, ws.own, channel, message)).toMatchObject(
      { status: "created" },
    );
    const task = await createTaskFromChatMessage(
      who,
      ws.own,
      channel,
      message.id,
      project,
    );
    if (task.status !== "created") throw new Error(task.status);
    expect(valuesOf(task.taskId)).toBe("Idee|-|open");
  });

  it("is that of a project made of a template, which has the same lists", async () => {
    const project = newProject("Vorbild");
    const own = withOwnLists(project);
    for (const type of ["Kampagne", "Fehler"]) {
      give(await newTask(project), own, "Live", type);
    }
    const template = await ok(
      call("member", "POST", `/workspaces/${ws.own}/templates`, {
        name: "Vorlage",
        projectId: project,
      }),
      201,
    );
    const made = await ok<Doc & { omitted: object[] }>(
      call("member", "POST", `/templates/${template.id}/use`, {
        name: "Daraus",
      }),
      201,
    );
    expect(made.omitted).toEqual([]);
    const tasks = sql(
      `SELECT task_id FROM app.task_project WHERE project_id = '${made.id}' ORDER BY position`,
    ).split("\n");
    expect(tasks.map(valuesOf)).toEqual([
      ...["Idee|Kampagne|open", "Idee|Fehler|open"],
    ]);
    expect(tasks.every(fits)).toBe(true);
  });
});

describe("a task that comes under other lists", () => {
  it("follows them when it moves, and says so", async () => {
    const [standard, other, poor] = [first(), newLists(), newLists()];
    admin(
      `DELETE FROM app.task_status WHERE list_id = '${poor.status}' AND category = 'discarded';`,
    );
    const cases: [Lists, [string, string], Lists, string][] = [
      [standard, ["In Arbeit", "Aufgabe"], other, "Idee|-|open"],
      [standard, ["Erledigt", "Fehler"], other, "Erledigt|Fehler|done"],
      [standard, ["Verworfen", "Aufgabe"], other, "Verworfen|-|discarded"],
      [standard, ["Verworfen", "Aufgabe"], poor, "Live|-|done"],
      [other, ["Idee", "Fehler"], standard, "Offen|Fehler|open"],
      [other, ["Live", "Kampagne"], standard, "Erledigt|-|done"],
    ];
    for (const [before, values, after, expected] of cases) {
      const [from, to] = [newProject("Von"), newProject("Nach")];
      assign(from, before);
      assign(to, after);
      const task = await newTask(from);
      give(task, before, ...values);
      const heard = await listen("colleague");
      const moved = await move(task, from, to);
      expect(valuesOf(task.id)).toBe(expected);
      const now = entry("status", after.status, expected.split("|")[0]!);
      expect(moved).toMatchObject({
        status: now,
        version: Number(versionOf("task", task.id)),
      });
      expect(fieldsTold(task.id)).toBe("created,projects,projects,status,type");
      expect(
        sql(`SELECT concat_ws(' ', old_value #>> '{}', new_value #>> '{}', created_by) FROM app.task_history
  WHERE task_id = '${task.id}' AND field = 'status'`),
      ).toBe(
        `${entry("status", before.status, values[0])} ${now} ${ids.member}`,
      );
      expect(await heard(task.id)).toBe(current(task));
    }
  });

  it("keeps what it has where the lists are the same", async () => {
    const [from, to] = [newProject("Gleich"), newProject("Ebenso")];
    const task = await newTask(from);
    give(task, first(), "In Arbeit", "Fehler");
    await move(task, from, to);
    expect(valuesOf(task.id)).toBe("In Arbeit|Fehler|open");
    expect(fieldsTold(task.id)).toBe("created,projects,projects");
  });

  it("takes those below along, but for one that another project had before, and comes back with them", async () => {
    const [from, to] = [newProject("Baum"), newProject("Neuer Baum")];
    withOwnLists(to);
    const task = await newTask(from);
    const [moves, stays] = [
      await ok(addBelow(task), 201),
      await ok(addBelow(task), 201),
    ];
    give(moves, first(), "Erledigt", "Fehler");
    await share(stays, newProject("Hatte sie schon"));
    const names = () => [task, moves, stays].map(({ id }) => valuesOf(id));
    const { undo } = await move(task, from, to);
    expect(names()).toEqual([
      "Idee|-|open",
      "Erledigt|Fehler|done",
      "Offen|-|open",
    ]);
    await move(task, to, from, { revert: undo.revert });
    expect(names()).toEqual([
      "Offen|-|open",
      "Erledigt|Fehler|done",
      "Offen|-|open",
    ]);
  });

  it("follows them when it leaves the project of its lists and when it comes back there", async () => {
    const [origin, next] = [newProject("Heimat"), newProject("Danach")];
    const lists = withOwnLists(origin);
    const task = await newTask(origin);
    give(task, lists, "Live", "Kampagne");
    await share(task, next);
    expect(valuesOf(task.id)).toBe("Live|Kampagne|done");
    const heard = await listen("colleague");
    await leave(task, origin);
    expect(valuesOf(task.id)).toBe("Erledigt|-|done");
    expect(await heard(task.id)).toBe(current(task));
    await share(task, origin);
    expect(fits(task.id)).toBe(true);
    expect(await heard(task.id)).toBe(current(task));
    // Nothing changes without a project whose lists do not apply.
    await leave(task, next);
    expect(fieldsTold(task.id)).toBe(
      "created,projects,projects,status,type,projects,status,projects",
    );
  });

  it("follows them out of a personal area and back, also for who only reads it in the team", async () => {
    const own = await personalProject("Entwurf");
    const lists = withOwnLists(own.id);
    const shared = newProject("Im Team", {
      member: "project_manager",
      friend: "project_manager",
      colleague: "project_editor",
    });
    const task = await newTask(own.id);
    give(task, lists, "Live", "Fehler");
    await share(task, shared);
    setRole("member", "project_viewer", shared);
    const heard = await listen("colleague");
    await leave(task, own.id);
    expect(valuesOf(task.id)).toBe("Erledigt|Fehler|done");
    expect(await heard(task.id)).toBe(current(task));

    setRole("member", "project_manager", shared);
    give(task, first(), "In Arbeit", "Fehler");
    await share(task, own.id);
    expect(valuesOf(task.id)).toBe("Idee|Fehler|open");
    expect(await heard(task.id)).toBe(current(task));
  });

  it("follows them when it is restored in another project", async () => {
    const [from, to] = [newProject("Weg"), newProject("Ziel")];
    const lists = withOwnLists(from);
    const task = await newTask(from);
    give(task, lists, "Live", "Fehler");
    await ok(
      call("member", "DELETE", `/tasks/${task.id}`, undefined, {
        "If-Match": versionOf("task", task.id),
      }),
    );
    const heard = await listen("colleague");
    const restored = await ok(
      call("member", "POST", `/tasks/${task.id}/restore`, {
        version: Number(versionOf("task", task.id)),
        projectId: to,
      }),
    );
    expect(valuesOf(task.id)).toBe("Erledigt|Fehler|done");
    expect(restored.status).toBe(entry("status", first().status, "Erledigt"));
    expect(fieldsTold(task.id)).toBe(
      "created,deleted,restored,projects,projects,status,type",
    );
    expect(await heard(task.id)).toBe(current(task));
  });

  it("is given no other values by who is not in its workspace", async () => {
    const task = await newTask(newProject("Fremd"));
    const fit = `SELECT count(*) FROM app.fit_moved_tasks('{${task.id}}');`;
    expect(acting("member", fit)).toBe("0");
    expect(acting("outsider", fit)).toContain("no member of the workspace");
    expect(
      acting("member", `SELECT app.fit_tasks_to_lists('{${task.id}}');`),
    ).toContain("permission denied");
  });
});

describe("what the pages ask about the lists", () => {
  it("is answered for what the account sees, and for nothing else", async () => {
    const hidden = newProject("Nur für eine", { member: "project_manager" });
    const own = withOwnLists(hidden);
    const shown = newProject("Für beide");
    const [secret, open] = [await newTask(hidden), await newTask(shown)];
    const tasks = [secret.id, open.id];
    expect(await getTypeLists(actor("member"), tasks)).toEqual({
      [secret.id]: own.type,
      [open.id]: first().type,
    });
    expect(await getTypeLists(actor("colleague"), tasks)).toEqual({
      [open.id]: first().type,
    });

    const wanted = {
      status: entry("status", first().status, "In Arbeit"),
      type: entry("type", first().type, "Fehler"),
    };
    expect(await getInProjectLists(actor("member"), hidden, wanted)).toEqual({
      // The first open one, as there is none of that name.
      status: entry("status", own.status, "Idee"),
      type: entry("type", own.type, "Fehler"),
    });
    expect(
      await getInProjectLists(actor("member"), hidden, {
        status: entry("status", first().status, "Erledigt"),
        type: entry("type", first().type, "Aufgabe"),
      }),
    ).toEqual({ status: entry("status", own.status, "Erledigt"), type: null });
    expect(await getInProjectLists(actor("colleague"), hidden, wanted)).toEqual(
      { status: null, type: null },
    );
  });
});

describe("the sign of a status", () => {
  it("follows from the order in its own list", async () => {
    const project = newProject("Zeichen");
    withOwnLists(project);
    const task = await newTask(project);
    expect(
      await readTargetTitles(actor("member"), team.page, [
        { kind: "task", id: task.id },
      ]),
    ).toMatchObject([{ status: "Idee", statusMark: "open" }]);

    const other = await newTask(project);
    await ok(
      change(other, {
        description: `Siehe ${origin}/workspaces/${ws.own}/projekte/${project}/aufgaben/${task.id}`,
      }),
    );
    const overview = await getLinkOverview(actor("member"), "task", task.id);
    const { id, category } = overview!.entries[0]!.status!;
    expect(statusMark(overview!.statuses, id, category)).toBe("open");
  });
});
