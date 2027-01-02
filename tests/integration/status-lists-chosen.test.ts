import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  getListChoices,
  getNewProjectLists,
  previewProjectList,
} from "@/lib/catalogs/lists";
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
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  assign,
  both,
  entry,
  first,
  give,
  newLists,
  newProject,
  newTask,
  share,
  usedBy,
  versionOf,
  withOwnLists,
  type Lists,
} from "./status-lists-data";
import { baseUrl } from "./stack";

// Choosing another list with a say in what the tasks get, and the list that new projects begin with. The member manages
// the projects here and the colleague edits them, the admin manages the catalogs and sees no project without being put
// into it. The lists hold Idee, Live (of the checkbox), Erledigt and Verworfen, and Kampagne and Fehler, and the first
// ones of the workspace Offen, In Arbeit, In Prüfung, Erledigt and Verworfen, and Aufgabe and Fehler.

vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.admin}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.admin}';`);
});
afterAll(tearDown);

type Refusal = { error: { code: string; field?: string; message: string } };
async function refused(answer: Promise<Response>, status: number) {
  const { error } = await ok<Refusal>(answer, status);
  return [error.code, error.field].filter(Boolean).join(" ");
}
const switchTo = (n: Name, project: string, body: object) =>
  call(n, "PATCH", `/projects/${project}/catalogs`, {
    version: Number(versionOf("project", project)),
    ...body,
  });
/** Names of the status and type of the task. */
const valuesOf = (task: Doc) =>
  sql(`SELECT s.name || '|' || COALESCE(y.name, '-') FROM app.task t
  JOIN app.task_status s ON s.id = t.status_id LEFT JOIN app.task_type y ON y.id = t.type_id WHERE t.id = '${task.id}'`);
const catalog = (of: "statuses" | "task-types") =>
  `/workspaces/${ws.own}/catalogs/${of}`;
const change = (
  n: Name,
  list: string,
  body: object,
  of: "statuses" | "task-types" = "statuses",
) =>
  call(n, "PATCH", `${catalog(of)}/lists/${list}`, {
    version: Number(
      versionOf(of === "statuses" ? "status_list" : "type_list", list),
    ),
    ...body,
  });
/** The default lists of a kind, which should be one. */
const defaults = (kind: "status" | "type" = "status") =>
  sql(
    `SELECT string_agg(id::text, ',') FROM app.${kind}_list WHERE workspace_id = '${ws.own}' AND is_default`,
  );
const lastEntry = () => sql("SELECT COALESCE(max(id), 0) FROM app.audit_entry");
/** What the audit log tells of lists of statuses since then. */
const loggedSince = (last: string) =>
  JSON.parse(
    sql(`SELECT json_agg(json_build_object('title', i.title, 'place', i.place_id, 'before', i.before, 'after', i.after))
           FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
          WHERE e.workspace_id = '${ws.own}' AND e.id > ${last} AND e.object_kind = 'status_list'`),
  ) as object[];
/** Takes the place of the default ones for a test, and gives it back. */
async function withDefault(test: () => Promise<void>) {
  const before = first();
  try {
    await test();
  } finally {
    admin(`UPDATE app.status_list SET is_default = false WHERE workspace_id = '${ws.own}' AND is_default;
UPDATE app.status_list SET is_default = true WHERE id = '${before.status}';
UPDATE app.type_list SET is_default = false WHERE workspace_id = '${ws.own}' AND is_default;
UPDATE app.type_list SET is_default = true WHERE id = '${before.type}';`);
  }
}

describe("another list with a mapping", () => {
  it("gives the tasks what it says, and by the rule what it does not name", async () => {
    const project = newProject("Zugeordnet");
    const own = withOwnLists(project);
    const next = first();
    const tasks: Doc[] = [];
    for (const values of [
      ["Idee", "Kampagne"],
      ["Live", "Fehler"],
      ["Erledigt", "Fehler"],
      ["Verworfen", "Kampagne"],
    ]) {
      const task = await newTask(project);
      give(task, own, ...values);
      tasks.push(task);
    }
    await ok(
      call("member", "DELETE", `/tasks/${tasks[0]!.id}`, undefined, {
        "If-Match": versionOf("task", tasks[0]!.id),
      }),
    );
    await ok(
      switchTo("member", project, {
        ...{ statusListId: next.status, typeListId: next.type },
        statusMapping: {
          [entry("status", own.status, "Idee").toUpperCase()]: entry(
            ...(["status", next.status, "In Prüfung"] as const),
          ),
        },
        typeMapping: {
          [entry("type", own.type, "Kampagne")]: entry(
            ...(["type", next.type, "Aufgabe"] as const),
          ),
          [entry("type", own.type, "Fehler")]: null,
        },
      }),
    );
    expect(tasks.map(valuesOf)).toEqual([
      ...["In Prüfung|Aufgabe", "Erledigt|-", "Erledigt|-"],
      "Verworfen|Aufgabe",
    ]);
    expect(usedBy(project)).toBe(both(next));
    expect(
      sql(`SELECT string_agg(concat_ws(' ', field, old_value #>> '{}', COALESCE(new_value #>> '{}', '-')), ',' ORDER BY seq)
             FROM app.task_history WHERE task_id = '${tasks[1]!.id}' AND field IN ('status', 'type')`),
    ).toBe(
      [
        `status ${entry("status", own.status, "Live")} ${entry("status", next.status, "Erledigt")}`,
        `type ${entry("type", own.type, "Fehler")} -`,
      ].join(","),
    );
  });

  it("is refused as a whole where an entry cannot become the other one", async () => {
    const project = newProject("Abgelehnt");
    const own = withOwnLists(project);
    const [next, foreign] = [newLists(), withOwnLists(newProject("Fremdes"))];
    const task = await newTask(project);
    give(task, own, "Idee", "Kampagne");
    const idea = entry("status", own.status, "Idee");
    const gone = entry("status", next.status, "Erledigt");
    admin(`UPDATE app.task_status SET active = false WHERE id = '${gone}';`);
    const before = versionOf("project", project);
    for (const [from, to] of [
      // Another category would change whether the task is done.
      [idea, entry("status", next.status, "Live")],
      [entry("status", own.status, "Live"), gone],
      [
        entry("status", own.status, "Verworfen"),
        entry("status", next.status, "Live"),
      ],
      [idea, entry("status", first().status, "Offen")],
      [idea, entry("status", foreign.status, "Idee")],
      [
        entry("status", foreign.status, "Idee"),
        entry("status", next.status, "Idee"),
      ],
      [randomUUID(), entry("status", next.status, "Idee")],
    ] as const) {
      expect(
        await refused(
          switchTo("member", project, {
            ...{ statusListId: next.status, statusMapping: { [from]: to } },
          }),
          400,
        ),
      ).toBe("invalid_request statusMapping");
    }
    expect(
      await refused(
        switchTo("member", project, {
          typeListId: next.type,
          typeMapping: {
            [entry("type", own.type, "Kampagne")]: entry(
              ...(["type", own.type, "Fehler"] as const),
            ),
          },
        }),
        400,
      ),
    ).toBe("invalid_request typeMapping");
    // A task is never without a status, and a mapping says nothing without its list.
    for (const body of [
      { statusListId: next.status, statusMapping: { [idea]: null } },
      { typeListId: next.type, statusMapping: {} },
    ]) {
      await ok(switchTo("member", project, body), 400);
    }
    expect(usedBy(project)).toBe(both(own));
    expect(valuesOf(task)).toBe("Idee|Kampagne");
    expect(versionOf("project", project)).toBe(before);
  });

  it("takes a discarded task as done only where the list has no discarded status", async () => {
    const project = newProject("Ohne Verworfen");
    const own = withOwnLists(project);
    const next = newLists();
    admin(
      `UPDATE app.task_status SET active = false WHERE id = '${entry("status", next.status, "Verworfen")}';`,
    );
    const task = await newTask(project);
    give(task, own, "Verworfen", "Fehler");
    const to = (name: string) =>
      switchTo("member", project, {
        statusListId: next.status,
        statusMapping: {
          [entry("status", own.status, "Verworfen")]: entry(
            ...(["status", next.status, name] as const),
          ),
        },
      });
    expect(await refused(to("Erledigt"), 400)).toBe(
      "invalid_request statusMapping",
    );
    await ok(to("Live"));
    expect(valuesOf(task)).toBe("Live|Fehler");
  });
});

describe("the preview of another list", () => {
  it("counts all tasks that it would change, also those that stay untold", async () => {
    const project = newProject("Vorschau");
    const own = withOwnLists(project);
    const next = first();
    const taskWith = async (...values: string[]) => {
      const task = await newTask(project);
      give(task, own, ...values);
      return task;
    };
    await taskWith("Idee", "Kampagne");
    const trashed = await taskWith("Idee", "Kampagne");
    await taskWith("Live", "Fehler");
    await ok(
      call("member", "DELETE", `/tasks/${trashed.id}`, undefined, {
        "If-Match": versionOf("task", trashed.id),
      }),
    );
    // One that only came into the project keeps the lists of the other one.
    await share(await newTask(newProject("Woanders")), project);

    const look = (n: Name, of: "statuses" | "task-types", list: string) =>
      previewProjectList(actor(n), project, of, list);
    expect(await look("member", "statuses", next.status)).toMatchObject({
      status: "ok",
      preview: {
        version: Number(versionOf("project", project)),
        used: [
          {
            ...{ name: "Idee", category: "open", tasks: 2 },
            becomes: entry("status", next.status, "Offen"),
          },
          {
            ...{ name: "Live", category: "done", tasks: 1 },
            becomes: entry("status", next.status, "Erledigt"),
          },
        ],
        list: { id: next.status, name: "Standard" },
      },
    });
    expect(await look("member", "task-types", next.type)).toMatchObject({
      preview: {
        used: [
          { name: "Kampagne", tasks: 2, becomes: null },
          {
            ...{ name: "Fehler", tasks: 1 },
            becomes: entry("type", next.type, "Fehler"),
          },
        ],
      },
    });
    expect(await look("colleague", "statuses", next.status)).toEqual({
      status: "forbidden",
    });
    expect(await look("guest", "statuses", next.status)).toEqual({
      status: "not_found",
    });
    const foreign = withOwnLists(newProject("Fremdes"));
    for (const list of [foreign.status, next.type, randomUUID()]) {
      expect(await look("member", "statuses", list)).toEqual({
        status: "invalid_list",
      });
    }
    expect(
      acting(
        "colleague",
        `SELECT count(*) FROM app.count_listed_tasks('${project}');`,
      ),
    ).toBe("0");
  });

  it("is one query for thousands of tasks", async () => {
    const project = newProject("Viele");
    const own = withOwnLists(project);
    admin(`WITH new AS (SELECT gen_random_uuid() AS id FROM generate_series(1, 5000)),
  placed AS (INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${project}', '${ws.own}' FROM new)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT id, '${ws.own}', 'Eine von vielen', '${entry("status", own.status, "Live")}' FROM new;`);
    const start = performance.now();
    const answer = await previewProjectList(
      ...[actor("member"), project, "statuses" as const, first().status],
    );
    expect(performance.now() - start).toBeLessThan(5_000);
    expect(answer).toMatchObject({
      preview: { used: [{ name: "Live", tasks: 5000 }] },
    });
    // Whether someone outside the project may see its list depends on its tasks.
    const since = performance.now();
    const { data } = await ok<{ data: { listId: string }[] }>(
      call("guest", "GET", `${catalog("statuses")}?limit=100`),
    );
    expect(performance.now() - since).toBeLessThan(5_000);
    expect(data.map(({ listId }) => listId)).not.toContain(own.status);
  }, 90_000);
});

describe("the list that new projects begin with", () => {
  const create = (n: Name, body: object = {}) =>
    call(n, "POST", `/workspaces/${ws.own}/projects`, {
      ...{ name: `Neu ${randomUUID()}`, ...body },
    });
  const listsOf = async (n: Name) =>
    (
      await ok<{ data: { id: string; isDefault: boolean }[] }>(
        call(n, "GET", `${catalog("statuses")}/lists?fields=id,isDefault`),
      )
    ).data;

  it("is another one of the workspace from then on, and existing projects keep theirs", () =>
    withDefault(async () => {
      const before = first();
      const next = newLists();
      const existing = newProject("War schon da");
      expect(defaults()).toBe(before.status);
      for (const [n, status, code] of [
        ["member", 403, "forbidden"],
        ["owner", 403, "totp_required"],
        ["outsider", 404, "not_found"],
      ] as const) {
        expect(
          await refused(change(n, next.status, { isDefault: true }), status),
        ).toBe(code);
      }
      expect(
        await refused(
          change("admin", next.status, { isDefault: true, version: 99 }),
          409,
        ),
      ).toBe("version_conflict version");
      expect(defaults()).toBe(before.status);

      const last = lastEntry();
      const version = Number(versionOf("status_list", before.status));
      expect(
        await ok(change("admin", next.status, { isDefault: true })),
      ).toMatchObject({
        ...{ id: next.status, isDefault: true, projectId: null, version: 2 },
      });
      expect(Number(versionOf("status_list", before.status))).toBe(version + 1);
      expect(defaults()).toBe(next.status);
      expect(defaults("type")).toBe(before.type);
      expect((await listsOf("guest"))[0]).toEqual({
        ...{ id: next.status, isDefault: true },
      });
      const { data } = await ok<{ data: { listId: string }[] }>(
        call("guest", "GET", `${catalog("statuses")}?limit=1`),
      );
      expect(data[0]!.listId).toBe(next.status);
      expect(loggedSince(last)).toEqual([
        {
          ...{ title: "Liste", place: null },
          before: { name: "Liste", isDefault: false },
          after: { name: "Liste", isDefault: true },
        },
      ]);

      const made = await ok(create("member"), 201);
      expect(usedBy(made.id)).toBe(
        both({ status: next.status, type: before.type }),
      );
      expect(usedBy(existing)).toBe(both(before));
    }));

  it("can be the one a project had for itself, which goes on with it", () =>
    withDefault(async () => {
      const project = newProject("Vorbild");
      const own = withOwnLists(project);
      const task = await newTask(project);
      give(task, own, "Live", "Kampagne");
      const version = versionOf("task", task.id);
      const idea = entry("status", own.status, "Idee");
      const body = { isDefault: true, name: " Für  alle " };
      // Managing the project is not enough, and neither is managing the catalogs.
      expect(await refused(change("member", own.status, body), 403)).toBe(
        "forbidden",
      );
      expect(await refused(change("admin", own.status, body), 404)).toBe(
        "not_found",
      );
      admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${project}', '${ws.own}', 'project', '${ids.admin}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor';`);
      expect(await refused(change("admin", own.status, body), 403)).toBe(
        "forbidden",
      );
      expect(defaults()).not.toBe(own.status);
      setRole("admin", "project_manager", project);

      const last = lastEntry();
      const path = `/workspaces/${ws.own}/changes`;
      const { nextCursor } = await ok<{ nextCursor: string }>(
        call("guest", "GET", path),
      );
      expect(await ok(change("admin", own.status, body))).toMatchObject({
        ...{ id: own.status, name: "Für alle", projectId: null },
        ...{ isDefault: true, projects: [project] },
      });
      expect(defaults()).toBe(own.status);
      expect(usedBy(project)).toBe(both(own));
      expect(valuesOf(task)).toBe("Live|Kampagne");
      expect(versionOf("task", task.id)).toBe(version);
      expect(
        sql(
          `SELECT status_list_owner_id FROM app.project WHERE id = '${project}'`,
        ),
      ).toBe(ws.own);
      expect(loggedSince(last)).toEqual([
        {
          ...{ title: "Für alle", place: null },
          before: { name: "Liste", scope: "project", isDefault: false },
          after: { name: "Für alle", scope: "workspace", isDefault: true },
        },
      ]);
      // Everyone in the workspace has its entries now.
      const { data } = await ok<{
        data: { type: string; kind: string; id: string }[];
      }>(call("guest", "GET", `${path}?limit=100&after=${nextCursor}`));
      const told = data.map(({ type, kind, id }) => `${type} ${kind} ${id}`);
      expect(told).toContain(`status_list upsert ${own.status}`);
      expect(told).toContain(`task_status upsert ${idea}`);
      expect(told.join()).not.toContain(project);
      expect((await listsOf("guest"))[0]!.id).toBe(own.status);

      const made = await ok(create("member"), 201);
      expect(usedBy(made.id).split(" ")[0]).toBe(own.status);
      // The project can go on to another one like any other now.
      await ok(
        switchTo("member", project, { statusListId: newLists().status }),
      );
    }));

  it("is the oldest other one when it is deleted, and then there is one again", () =>
    withDefault(async () => {
      const before = first();
      const next = newLists();
      await ok(change("admin", next.status, { isDefault: true }));
      const user = newProject("Nutzt sie");
      assign(user, { ...before, status: next.status });
      await ok(
        call(
          ...(["admin", "DELETE"] as const),
          `${catalog("statuses")}/lists/${next.status}`,
          undefined,
          { "If-Match": versionOf("status_list", next.status) },
        ),
        204,
      );
      // The project has it for itself now, and that one is no default.
      expect(defaults()).toBe(before.status);
      expect(usedBy(user).split(" ")[0]).toBe(next.status);
      const made = await ok(create("member"), 201);
      expect(usedBy(made.id).split(" ")[0]).toBe(before.status);
    }));

  it("stays one where the former version of the app writes", () =>
    withDefault(async () => {
      const before = first();
      const next = newLists();
      expect(defaults()).toBe(before.status);
      admin(`UPDATE app.status_list SET is_default = false WHERE id = '${before.status}';
UPDATE app.status_list SET is_default = true WHERE id = '${next.status}';`);
      const user = newProject("Nutzt sie");
      assign(user, { ...before, status: next.status });
      // It deletes and switches with the functions alone.
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.admin}', true);
SELECT lists FROM app.delete_entry_list('status', '${next.status}');
COMMIT;`);
      expect(defaults()).toBe(before.status);
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true);
SELECT app.use_entry_lists('${user}', '${before.status}', NULL);
COMMIT;`);
      expect(usedBy(user)).toBe(both(before));
      // A list of a project can never be it, nor can there be two.
      admin(
        `INSERT INTO app.type_list (workspace_id, project_id, name, is_default) VALUES ('${ws.own}', '${user}', 'Eigen', true);`,
      );
      expect(defaults("type")).toBe(before.type);
    }));

  it("can be another one for a single project", async () => {
    const next = newLists();
    const body = { statusListId: next.status, typeListId: next.type };
    const made = await ok(create("member", body), 201);
    expect(usedBy(made.id)).toBe(both(next));
    const alone = await ok(create("member", { typeListId: next.type }), 201);
    expect(usedBy(alone.id)).toBe(both({ ...first(), type: next.type }));
    const personal = await ok(
      create("member", { personal: true, ...body }),
      201,
    );
    expect(usedBy(personal.id)).toBe(both(next));

    const own: Lists = withOwnLists(newProject("Behält sie"));
    for (const more of [{}, { personal: true }]) {
      for (const list of [own.type, next.status, randomUUID()]) {
        expect(
          await refused(create("member", { typeListId: list, ...more }), 400),
        ).toBe("invalid_request typeListId");
      }
    }
  });
});

describe("what the pages offer", () => {
  it("are the lists of the workspace and those of the project alone", async () => {
    const next = newLists();
    const project = newProject("Auswahl");
    const own = withOwnLists(project);
    const foreign = withOwnLists(newProject("Fremdes"));
    const choices = (await getListChoices(actor("colleague"), project))!;
    expect(choices.statuses.used).toBe(own.status);
    const offered = choices.statuses.lists.map(({ id }) => id);
    expect(offered[0]).toBe(first().status);
    expect(offered).toContain(next.status);
    expect(offered.at(-1)).toBe(own.status);
    expect(offered).not.toContain(foreign.status);
    expect(choices.statuses.lists.at(-1)).toEqual({
      ...{ id: own.status, name: "Liste", version: 1 },
      ...{ isOwn: true, isDefault: false },
    });
    expect(await getListChoices(actor("guest"), project)).toBeNull();

    const begin = (await getNewProjectLists(actor("member"), ws.own))!;
    expect(begin["task-types"][0]!.id).toBe(first().type);
    expect(begin["task-types"].map(({ id }) => id)).not.toContain(own.type);
    expect(await getNewProjectLists(actor("outsider"), ws.own)).toBeNull();
  });
});
