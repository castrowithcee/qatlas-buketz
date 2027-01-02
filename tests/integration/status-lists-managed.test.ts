import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  admin,
  call,
  ids,
  ok,
  setUp,
  sql,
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
  newLists,
  newProject,
  newTask,
  share,
  usedBy,
  versionOf,
  withOwnLists,
  type Lists,
} from "./status-lists-data";

// The lists of statuses and types over the API: making, assigning and deleting them. What a new workspace has and what
// newLists makes is told in status-lists-writes.test.ts. The admin has a second factor and sees no project that it is
// not put into, the member manages the projects here without one.

beforeAll(() => {
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ('s', 'b', '${ids.admin}', true), ('s', 'b', '${ids.outsider}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN ('${ids.admin}', '${ids.outsider}');`);
});
afterAll(tearDown);

type Catalog = "statuses" | "task-types";
type List = Doc & { name: string; projectId: string | null };
type Entry = Doc & { name: string; listId: string; category?: string };
type Refusal = { error: { code: string; field?: string } };
type Applied = { listId: string; listName: string; isOwn: boolean } & {
  entries: { id: string; name: string }[];
};
type ProjectCatalogs = {
  version: number;
  statuses: Applied;
  taskTypes: Applied;
};

const catalog = (of: Catalog, workspace = ws.own) =>
  `/workspaces/${workspace}/catalogs/${of}`;
const listsOf = async (n: Name, of: Catalog = "statuses") =>
  (
    await ok<{ data: (List & { projects: string[] })[] }>(
      call(
        n,
        "GET",
        `${catalog(of)}/lists?limit=100&fields=id,name,projectId,projects,version`,
      ),
    )
  ).data;
const entriesOf = async (n: Name, of: Catalog, query = "limit=100") =>
  (await ok<{ data: Entry[] }>(call(n, "GET", `${catalog(of)}?${query}`))).data;
const names = (of: { name: string }[]) => of.map(({ name }) => name);
const add = (n: Name, body: object, of: Catalog = "statuses") =>
  call(n, "POST", `${catalog(of)}/lists`, body);
const remove = (n: Name, list: string, of: Catalog = "statuses") =>
  call(n, "DELETE", `${catalog(of)}/lists/${list}`, undefined, {
    "If-Match": versionOf(
      of === "statuses" ? "status_list" : "type_list",
      list,
    ),
  });
const applied = (n: Name, project: string) =>
  ok<ProjectCatalogs>(call(n, "GET", `/projects/${project}/catalogs`));
const use = (n: Name, project: string, body: object) =>
  call(n, "PATCH", `/projects/${project}/catalogs`, {
    version: Number(versionOf("project", project)),
    ...body,
  });
async function refused(
  answer: Promise<Response>,
  status: number,
): Promise<string> {
  const { error } = await ok<Refusal>(answer, status);
  return [error.code, error.field].filter(Boolean).join(" ");
}
/** Names of status and type of the task, and the list that the status is in. */
const valuesOf = (task: Doc) =>
  sql(`SELECT concat_ws('|', s.name, COALESCE(y.name, '-'), s.list_id) FROM app.task t
  JOIN app.task_status s ON s.id = t.status_id LEFT JOIN app.task_type y ON y.id = t.type_id WHERE t.id = '${task.id}'`);
const statusListOf = (project: string) =>
  sql(`SELECT status_list_id FROM app.project WHERE id = '${project}'`);
/** How many tasks of the workspace have a status or type that is not of the lists that apply. */
const misfits = () =>
  sql(`SELECT count(*) FROM app.task_homes(ARRAY(SELECT id FROM app.task WHERE workspace_id = '${ws.own}')) h
  JOIN app.project p ON p.id = h.project_id JOIN app.task t ON t.id = h.task_id
  JOIN app.task_status s ON s.id = t.status_id LEFT JOIN app.task_type y ON y.id = t.type_id
 WHERE s.list_id <> p.status_list_id OR y.list_id <> p.type_list_id`);
const toTrash = (task: Doc) =>
  ok(
    call("member", "DELETE", `/tasks/${task.id}`, undefined, {
      "If-Match": versionOf("task", task.id),
    }),
  );
/** What the account hears meanwhile, as type, kind and id. */
async function heard(n: Name, act: () => Promise<unknown>): Promise<string[]> {
  const path = `/workspaces/${ws.own}/changes`;
  const { nextCursor } = await ok<{ nextCursor: string }>(call(n, "GET", path));
  await act();
  const { data } = await ok<{
    data: { type: string; kind: string; id: string }[];
  }>(call(n, "GET", `${path}?limit=100&after=${nextCursor}`));
  return data.map(({ type, kind, id }) => `${type} ${kind} ${id}`);
}
/** What the audit log of the workspace keeps meanwhile. */
async function logged(act: () => Promise<unknown>) {
  const last = sql("SELECT COALESCE(max(id), 0) FROM app.audit_entry");
  await act();
  return JSON.parse(
    sql(`SELECT COALESCE(json_agg(json_build_object('kind', e.object_kind, 'title', i.title, 'place', i.place_id,
         'before', i.before, 'after', i.after) ORDER BY i.id), '[]')
    FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
   WHERE e.workspace_id = '${ws.own}' AND e.id > ${last} AND e.action = 'settings'`),
  ) as { kind: string; title: string; place: string | null }[];
}

describe("the catalogs as before", () => {
  it("name all entries, the first list in front, and take new ones into it", async () => {
    const further = newLists();
    const own = withOwnLists(newProject("Gelistet"));
    for (const [of, key] of [
      ["statuses", "status"],
      ["task-types", "type"],
    ] as const) {
      const all = await entriesOf("member", of);
      const lists = [...new Set(all.map(({ listId }) => listId))];
      expect(lists[0]).toBe(first()[key]);
      expect(lists).toContain(further[key]);
      expect(lists.indexOf(own[key])).toBeGreaterThan(
        lists.indexOf(further[key]),
      );
      // Page by page the same, across the lists.
      const paged: Entry[] = [];
      for (let cursor: string | null = ""; cursor !== null;) {
        const page: { data: Entry[]; nextCursor: string | null } = await ok(
          call(
            "member",
            "GET",
            `${catalog(of)}?limit=3${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
          ),
        );
        paged.push(...page.data);
        cursor = page.nextCursor;
      }
      expect(paged).toEqual(all);
      // Who does not see the project learns nothing of its list.
      const seen = await entriesOf("guest", of);
      expect(seen.some(({ listId }) => listId === own[key])).toBe(false);

      const body = { name: "Nachgereicht", category: "open" };
      const { category, ...plain } = body;
      const made = await ok<Entry>(
        call(
          "admin",
          "POST",
          catalog(of),
          of === "statuses" ? { ...plain, category } : plain,
        ),
        201,
      );
      expect(made.listId).toBe(first()[key]);
    }
  });
});

describe("a list of the workspace", () => {
  it("begins with the template or the active entries of another one", async () => {
    const source = newLists();
    admin(
      `UPDATE app.task_status SET active = false WHERE id = '${entry("status", source.status, "Erledigt")}';`,
    );
    for (const [copyOf, expected, kept] of [
      [
        undefined,
        ["Offen", "In Arbeit", "In Prüfung", "Erledigt", "Verworfen"],
        "Erledigt",
      ],
      [source.status, ["Idee", "Live", "Verworfen"], "Live"],
    ] as const) {
      const list = await ok<List>(
        add("admin", { name: " Mein  Team ", copyOf }),
        201,
      );
      expect(list).toMatchObject({
        ...{ name: "Mein Team", projectId: null, projects: [], version: 1 },
      });
      expect(
        sql(`SELECT string_agg(name, ',' ORDER BY position) || '|' || string_agg(name, ',') FILTER (WHERE is_default_done)
               FROM app.task_status WHERE list_id = '${list.id}'`),
      ).toBe(`${expected.join(",")}|${kept}`);
    }
    const types = await ok<List>(
      add("admin", { name: "Typen" }, "task-types"),
      201,
    );
    expect(
      names(
        (await entriesOf("guest", "task-types")).filter(
          ({ listId }) => listId === types.id,
        ),
      ),
    ).toEqual(["Aufgabe", "Fehler"]);
  });

  it("is renamed, and its entries change with the minimum of its own", async () => {
    const { id } = await ok<List>(add("admin", { name: "Vertrieb" }), 201);
    const path = `${catalog("statuses")}/lists/${id}`;
    expect(
      await ok(call("admin", "PATCH", path, { name: "Sales", version: 1 })),
    ).toMatchObject({ id, name: "Sales", version: 2 });
    expect(
      await refused(
        call("admin", "PATCH", path, { name: "X", version: 1 }),
        409,
      ),
    ).toBe("version_conflict version");

    const own = await ok<Entry>(
      call("admin", "POST", catalog("statuses"), {
        ...{ name: "Angebot", category: "open", listId: id },
      }),
      201,
    );
    expect(own.listId).toBe(id);
    const rest = (
      await entriesOf(
        "admin",
        "statuses",
        "limit=100&fields=id,version,listId,category",
      )
    ).filter((it) => it.listId === id && it.category === "open");
    const change = (it: Doc) =>
      call("admin", "PATCH", `${catalog("statuses")}/${it.id}`, {
        ...{ version: it.version, active: false },
      });
    for (const it of rest.slice(1)) await ok(change(it));
    expect(await refused(change(rest[0]!), 409)).toBe("conflict active");
  });

  it("is up to whoever manages the catalogs, with a second factor", async () => {
    const { status } = newLists();
    const entryId = entry("status", status, "Idee");
    for (const [n, code] of [
      ["member", "forbidden"],
      ["guest", "forbidden"],
      ["owner", "totp_required"],
    ] as const) {
      expect(await refused(add(n, { name: "X" }), 403)).toBe(code);
      expect(await refused(remove(n, status), 403)).toBe(code);
      expect(
        await refused(
          call(n, "PATCH", `${catalog("statuses")}/lists/${status}`, {
            ...{ name: "X", version: 1 },
          }),
          403,
        ),
      ).toBe(code);
      expect(
        await refused(
          call(n, "POST", catalog("statuses"), {
            ...{ name: "X", category: "open", listId: status },
          }),
          403,
        ),
      ).toBe(code);
      expect(
        await refused(
          call(n, "PATCH", `${catalog("statuses")}/${entryId}`, {
            ...{ name: "X", version: 1 },
          }),
          403,
        ),
      ).toBe(code);
    }
    expect(await refused(add("outsider", { name: "X" }), 404)).toBe(
      "not_found",
    );
    expect(await refused(remove("outsider", status), 404)).toBe("not_found");
    expect(
      await refused(add("admin", { name: "X", copyOf: randomUUID() }), 400),
    ).toBe("invalid_request copyOf");
    expect(await refused(add("admin", { name: " " }), 400)).toBe(
      "invalid_request name",
    );
  });
});

describe("a list of one project", () => {
  it("is up to whoever manages the project, and unknown to who does not see it", async () => {
    const project = newProject("Eigenes");
    const body = { name: "Nur hier", projectId: project };
    expect(await refused(add("colleague", body), 403)).toBe("forbidden");
    expect(await refused(add("guest", body), 400)).toBe(
      "invalid_request projectId",
    );
    const before = names((await applied("member", project)).statuses.entries);
    const list = await ok<List>(add("member", body), 201);
    expect(list).toMatchObject({ projectId: project, projects: [project] });
    expect(statusListOf(project)).toBe(list.id);

    const made = { name: "Entwurf", category: "open", listId: list.id };
    const status = await ok<Entry>(
      call("member", "POST", catalog("statuses"), made),
      201,
    );
    expect(
      await refused(call("colleague", "POST", catalog("statuses"), made), 403),
    ).toBe("forbidden");
    expect(
      await refused(call("guest", "POST", catalog("statuses"), made), 400),
    ).toBe("invalid_request listId");
    await ok(
      call("member", "PATCH", `${catalog("statuses")}/${status.id}`, {
        ...{ version: 1, name: "Skizze" },
      }),
    );
    expect(
      await refused(
        call("guest", "PATCH", `${catalog("statuses")}/${status.id}`, {
          ...{ version: 2, name: "X" },
        }),
        403,
      ),
    ).toBe("forbidden");
    expect((await listsOf("guest")).some(({ id }) => id === list.id)).toBe(
      false,
    );

    const catalogs = await applied("colleague", project);
    expect(catalogs.statuses).toMatchObject({
      ...{ listId: list.id, listName: "Nur hier", isOwn: true },
    });
    expect(names(catalogs.statuses.entries)).toEqual([...before, "Skizze"]);
    expect(catalogs.taskTypes).toMatchObject({
      ...{ listId: first().type, isOwn: false },
    });
    expect(
      await refused(call("guest", "GET", `/projects/${project}/catalogs`), 404),
    ).toBe("not_found");
  });

  it("begins as what the project has, and whatever names an entry goes on with the copy", async () => {
    const shared = newLists();
    const [project, other] = [newProject("Zieht aus"), newProject("Bleibt da")];
    assign(project, shared);
    assign(other, shared);
    const [task, trashed, elsewhere] = [
      await newTask(project),
      await newTask(project),
      await newTask(other),
    ];
    await share(elsewhere, project);
    const live = entry("status", shared.status, "Live");
    await ok(
      call("member", "PATCH", `/tasks/${task.id}`, {
        ...{ version: Number(versionOf("task", task.id)), status: live },
      }),
    );
    await toTrash(trashed);
    admin(
      `UPDATE app.task_status SET active = false WHERE id = '${entry("status", shared.status, "Erledigt")}';`,
    );
    const view = await ok(
      call("member", "POST", `/projects/${project}/views`, {
        ...{ name: "Fertig", presentation: "board" },
        options: { filters: { status: [live], typ: ["ohne"] } },
      }),
      201,
    );
    const all = await ok(
      call("member", "POST", `/workspaces/${ws.own}/task-views`, {
        ...{ name: "Überall", options: { status: live } },
      }),
      201,
    );
    const rule = randomUUID();
    admin(`INSERT INTO app.automation (id, workspace_id, place_id, account_id, trigger_type, trigger_value, action)
  VALUES ('${rule}', '${ws.own}', '${project}', '${ids.member}', 'task.status_changed', '"${live}"',
          '{"type": "set_field", "field": "status", "value": "${entry("status", shared.status, "Idee")}"}');`);
    const load = randomUUID();
    admin(`INSERT INTO app.task_import (id, workspace_id, project_id, created_by, source, format_version, task_count, comment_count, status, mapping)
  VALUES ('${load}', '${ws.own}', '${project}', '${ids.member}', 'alt', 1, 1, 0, 'previewed',
          '[{"field": "status", "source": "fertig", "target": "${live}"}]');
INSERT INTO app.task_import_item (import_id, workspace_id, number, data, outcome, result)
  VALUES ('${load}', '${ws.own}', 1, '{}', 'new', '{"status": "${live}"}');`);
    const entries = () =>
      sql(
        `SELECT string_agg(field, ',' ORDER BY seq) FROM app.task_history WHERE task_id = '${task.id}'`,
      );
    const before = { entries: entries(), version: versionOf("task", task.id) };

    let list: List;
    let told: string[] = [];
    const log = await logged(async () => {
      told = await heard("colleague", async () => {
        list = await ok<List>(
          add("member", { name: "Eigen", projectId: project }),
          201,
        );
      });
    });
    const copy = entry("status", list!.id, "Live");
    expect(valuesOf(task)).toBe(`Live|-|${list!.id}`);
    expect(valuesOf(trashed)).toBe(`Idee|-|${list!.id}`);
    expect(valuesOf(elsewhere)).toBe(`Idee|-|${shared.status}`);
    expect(
      sql(
        `SELECT active FROM app.task_status WHERE list_id = '${list!.id}' AND name = 'Erledigt'`,
      ),
    ).toBe("f");
    // Another version, but nothing new to read.
    expect(Number(versionOf("task", task.id))).toBe(Number(before.version) + 1);
    expect(entries()).toBe(before.entries);
    expect(
      sql(
        `SELECT new_value #>> '{}' FROM app.task_history WHERE task_id = '${task.id}' AND field = 'status'`,
      ),
    ).toBe(copy);
    expect(
      await ok(call("member", "GET", `/projects/${project}/views/${view.id}`)),
    ).toMatchObject({
      options: { filters: { status: [copy], typ: ["ohne"] } },
    });
    expect(
      await ok(
        call("member", "GET", `/workspaces/${ws.own}/task-views/${all.id}`),
      ),
    ).toMatchObject({ options: { status: `${live},${copy}` } });
    expect(
      sql(
        `SELECT (trigger_value #>> '{}') || ' ' || (action ->> 'value') || ' ' || version FROM app.automation WHERE id = '${rule}'`,
      ),
    ).toBe(`${copy} ${entry("status", list!.id, "Idee")} 2`);

    expect(
      sql(`SELECT (i.mapping #>> '{0,target}') || ' ' || (x.result ->> 'status') || ' ' || i.status
             FROM app.task_import i JOIN app.task_import_item x ON x.import_id = i.id WHERE i.id = '${load}'`),
    ).toBe(`${copy} ${copy} previewed`);

    expect(log).toEqual([
      {
        ...{ kind: "status_list", title: "Eigen", place: project },
        ...{ before: null, after: { name: "Eigen" } },
      },
    ]);
    expect(told).toEqual(
      expect.arrayContaining([
        `status_list upsert ${list!.id}`,
        `task_status upsert ${copy}`,
        `project upsert ${project}`,
        `task upsert ${task.id}`,
      ]),
    );
    expect(told.join()).not.toContain(trashed.id);
    expect(told.join()).not.toContain(view.id);
    expect(misfits()).toBe("0");
  });

  it("is deleted only once the project uses another one", async () => {
    const project = newProject("Räumt auf");
    const own = withOwnLists(project);
    expect(await refused(remove("member", own.status), 409)).toBe(
      "conflict listId",
    );
    await ok(use("member", project, { statusListId: first().status }));
    expect(await refused(remove("colleague", own.status), 403)).toBe(
      "forbidden",
    );
    await ok(remove("member", own.status), 204);
    expect(
      sql(`SELECT count(*) FROM app.status_list WHERE id = '${own.status}'`),
    ).toBe("0");
  });
});

describe("a project that uses other lists", () => {
  it("gives its tasks what is there, with their history, also in the trash", async () => {
    const project = newProject("Wechselt");
    const own = withOwnLists(project);
    const next = first();
    const tasks: Doc[] = [];
    for (const values of [
      ["Idee", "Kampagne"],
      ["Erledigt", "Fehler"],
      ["Live", "Fehler"],
      ["Verworfen", "Kampagne"],
    ]) {
      const task = await newTask(project);
      give(task, own, ...values);
      tasks.push(task);
    }
    await toTrash(tasks[3]!);
    const before = tasks.map(({ id }) => Number(versionOf("task", id)));
    const body = { statusListId: next.status, typeListId: next.type };
    for (const n of ["colleague", "admin", "guest"] as const) {
      expect(
        await refused(use(n, project, body), n === "colleague" ? 403 : 404),
      ).toBe(n === "colleague" ? "forbidden" : "not_found");
    }
    const foreign = withOwnLists(newProject("Fremdes"));
    expect(
      await refused(use("member", project, { typeListId: foreign.type }), 400),
    ).toBe("invalid_request typeListId");
    expect(
      await refused(use("member", project, { ...body, version: 99 }), 409),
    ).toBe("version_conflict version");

    let told: string[] = [];
    const log = await logged(async () => {
      told = await heard("colleague", async () => {
        const now = await ok<ProjectCatalogs>(use("member", project, body));
        expect([now.statuses.listId, now.taskTypes.listId]).toEqual([
          next.status,
          next.type,
        ]);
        expect(now.version).toBe(Number(versionOf("project", project)));
      });
    });
    expect(tasks.map(valuesOf)).toEqual(
      ["Offen|-", "Erledigt|Fehler", "Erledigt|Fehler", "Verworfen|-"].map(
        (values) => `${values}|${next.status}`,
      ),
    );
    expect(tasks.map(({ id }) => Number(versionOf("task", id)))).toEqual(
      before.map((version) => version + 1),
    );
    expect(
      sql(`SELECT string_agg(concat_ws(' ', field, old_value #>> '{}', new_value #>> '{}', created_by), ',' ORDER BY seq)
             FROM app.task_history WHERE task_id = '${tasks[2]!.id}' AND field IN ('status', 'type')`),
    ).toBe(
      [
        `status ${entry("status", own.status, "Live")} ${entry("status", next.status, "Erledigt")} ${ids.member}`,
        `type ${entry("type", own.type, "Fehler")} ${entry("type", next.type, "Fehler")} ${ids.member}`,
      ].join(","),
    );
    expect(log).toEqual([
      {
        ...{ kind: "project", title: "Wechselt", place: project },
        before: { statusList: "Liste", typeList: "Liste" },
        after: { statusList: "Standard", typeList: "Standard" },
      },
    ]);
    expect(told.filter((it) => it.startsWith("task "))).toEqual(
      tasks
        .slice(0, 3)
        .map(({ id }) => `task upsert ${id}`)
        .sort(),
    );
    expect(told).toContain(`project upsert ${project}`);
  });

  it("does so for thousands of tasks at once", async () => {
    // The worst the planner can believe: nothing in the search is a task. ANALYZE says so as long as there are only a few.
    admin(`ALTER TABLE app.search_entry SET (autovacuum_enabled = false);
ANALYZE app.workspace, app.search_entry;
SELECT pg_restore_attribute_stats('schemaname', 'app', 'relname', 'search_entry', 'attname', 'kind', 'inherited', false,
  'null_frac', 0::real, 'avg_width', 5, 'n_distinct', 1::real, 'most_common_vals', '{page}'::text,
  'most_common_freqs', '{1}'::real[]);`);
    onTestFinished(() => {
      admin(`ALTER TABLE app.search_entry RESET (autovacuum_enabled);
ANALYZE app.search_entry;`);
    });
    const project = newProject("Groß");
    const own = withOwnLists(project);
    const count = 5_000;
    admin(`WITH new AS (SELECT gen_random_uuid() AS id FROM generate_series(1, ${count})),
  placed AS (INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${project}', '${ws.own}' FROM new)
INSERT INTO app.task (id, workspace_id, title, status_id, type_id)
  SELECT id, '${ws.own}', 'Eine von vielen', '${entry("status", own.status, "Live")}', '${entry("type", own.type, "Kampagne")}' FROM new;`);
    const body = { statusListId: first().status, typeListId: first().type };
    const start = performance.now();
    await ok(use("member", project, body));
    // One by one it would take minutes, and comparing every task with every other one up to half a minute.
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(
      sql(`SELECT count(*), count(*) FILTER (WHERE s.name = 'Erledigt' AND t.type_id IS NULL AND t.version = 2),
                  sum((SELECT count(*) FROM app.task_history h WHERE h.task_id = t.id AND h.field IN ('status', 'type')))
             FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id JOIN app.task_status s ON s.id = t.status_id
            WHERE tp.project_id = '${project}'`),
    ).toBe(`${count}|${count}|${2 * count}`);
  }, 90_000);

  it("keeps every task in its lists while others come, go and it changes again", async () => {
    const [project, other] = [newProject("Umkämpft"), newProject("Nachbar")];
    const [a, b] = [newLists(), newLists()];
    assign(project, a);
    assign(other, newLists());
    const home: Doc[] = [];
    for (let i = 0; i < 3; i++) home.push(await newTask(project));
    const guests: Doc[] = [];
    for (let i = 0; i < 3; i++) guests.push(await newTask(other));
    const switchTo = ({ status, type }: Lists) =>
      call(
        "member",
        "PATCH",
        `/projects/${project}/catalogs`,
        { statusListId: status, typeListId: type },
        { "If-Match": versionOf("project", project) },
      );
    const move = ({ id, version }: Doc, from: string, to: string) =>
      call("member", "POST", `/tasks/${id}/projects/${from}/move`, {
        ...{ version, to },
      });
    for (const lists of [b, a]) {
      const answers = await Promise.all([
        switchTo(lists),
        switchTo(lists === a ? b : a),
        ...Array.from({ length: 4 }, () =>
          call("member", "POST", `/projects/${project}/tasks`, {
            title: "Kommt dazwischen",
          }),
        ),
        call("member", "POST", `/tasks/${home[0]!.id}/subtasks`, {
          title: "Darunter",
        }),
        ...(lists === b
          ? [
              ...guests.map((task) => move(task, other, project)),
              move(home[1]!, project, other),
              call("member", "PATCH", `/tasks/${home[2]!.id}`, {
                version: home[2]!.version,
                status: entry("status", a.status, "Live"),
              }),
            ]
          : []),
      ]);
      expect(
        answers.map(({ status }) => status).filter((it) => it >= 500),
      ).toEqual([]);
      expect(answers.some(({ status }) => status === 200)).toBe(true);
      expect(misfits()).toBe("0");
    }
  });
});

describe("deleting a list of the workspace", () => {
  it("leaves it to the project with most of its tasks, and a copy to each other one", async () => {
    const shared = newLists();
    const [few, most, none] = ["Wenige", "Viele", "Ohne"].map((name) =>
      newProject(name),
    ) as [string, string, string];
    for (const project of [few, most, none]) assign(project, shared);
    const some = await newTask(few);
    const many = [await newTask(most), await newTask(most)];
    give(some, shared, "Live", "Kampagne");
    const version = Number(versionOf("task", some.id));
    const kept = versionOf("task", many[0]!.id);
    const live = entry("status", shared.status, "Live");
    const all = await ok(
      call("colleague", "POST", `/workspaces/${ws.own}/task-views`, {
        ...{ name: "Überall", options: { status: live } },
      }),
      201,
    );
    let told: string[] = [];
    const log = await logged(async () => {
      told = await heard("colleague", () =>
        ok(remove("admin", shared.status), 204),
      );
    });

    expect(statusListOf(most)).toBe(shared.status);
    expect(
      sql(
        `SELECT project_id FROM app.status_list WHERE id = '${shared.status}'`,
      ),
    ).toBe(most);
    expect(valuesOf(many[0]!)).toBe(`Idee|-|${shared.status}`);
    expect(versionOf("task", many[0]!.id)).toBe(kept);
    const copies = [few, none].map(statusListOf) as [string, string];
    expect(new Set([...copies, shared.status]).size).toBe(3);
    expect(valuesOf(some)).toBe(`Live|Kampagne|${copies[0]}`);
    expect(Number(versionOf("task", some.id))).toBe(version + 1);
    for (const [project, list] of [
      [few, copies[0]],
      [most, shared.status],
      [none, copies[1]],
    ] as const) {
      const { statuses } = await applied("member", project);
      expect(statuses).toMatchObject({
        ...{ listId: list, listName: "Liste", isOwn: true },
      });
      expect(names(statuses.entries)).toEqual([
        ...["Idee", "Live", "Erledigt", "Verworfen"],
      ]);
    }
    const { options } = await ok<Doc & { options: { status: string } }>(
      call("colleague", "GET", `/workspaces/${ws.own}/task-views/${all.id}`),
    );
    expect(options.status.split(",").sort()).toEqual(
      [live, ...copies.map((list) => entry("status", list, "Live"))].sort(),
    );
    // Nothing of what becomes of it: the workspace loses a list.
    expect(log).toEqual([
      {
        ...{ kind: "status_list", title: "Liste", place: null },
        ...{ before: { name: "Liste" }, after: null },
      },
    ]);
    expect(told.indexOf(`task_status delete ${live}`)).toBeGreaterThan(-1);
    expect(told.indexOf(`task_status upsert ${live}`)).toBeGreaterThan(
      told.indexOf(`task_status delete ${live}`),
    );
    expect(told).toContain(`task upsert ${some.id}`);
    expect((await listsOf("guest")).map(({ id }) => id)).not.toContain(
      shared.status,
    );

    // The types are in another list, which still applies, and only one task has one of these.
    expect(usedBy(few).split(" ")[1]).toBe(shared.type);
    await ok(remove("admin", shared.type, "task-types"), 204);
    expect(
      sql(`SELECT project_id FROM app.type_list WHERE id = '${shared.type}'`),
    ).toBe(few);
    expect(valuesOf(some)).toBe(`Live|Kampagne|${copies[0]}`);
    expect(misfits()).toBe("0");
  });

  it("takes along one that nobody uses, but never the last, and the next oldest becomes the first", async () => {
    const path = `/workspaces/${ws.other}/catalogs/statuses`;
    const { data } = await ok<{ data: List[] }>(
      call("outsider", "GET", `${path}/lists?fields=id,version`),
    );
    const [only] = data;
    const drop = (list: string) =>
      call("outsider", "DELETE", `${path}/lists/${list}`, undefined, {
        "If-Match": versionOf("status_list", list),
      });
    expect(data).toHaveLength(1);
    expect(await refused(drop(only!.id), 409)).toBe("conflict listId");
    const [second, third] = [
      await ok<List>(
        call("outsider", "POST", `${path}/lists`, { name: "Zwei" }),
        201,
      ),
      await ok<List>(
        call("outsider", "POST", `${path}/lists`, { name: "Drei" }),
        201,
      ),
    ];
    await ok(drop(only!.id), 204);
    expect(sql(`SELECT app.first_status_list('${ws.other}')`)).toBe(second.id);
    expect(
      sql(
        `SELECT count(*) FROM app.task_status WHERE workspace_id = '${ws.other}'`,
      ),
    ).toBe("10");
    await ok(drop(second.id), 204);
    expect(await refused(drop(third.id), 409)).toBe("conflict listId");

    // A project that is made meanwhile gets the list that stays, or is there in time to keep the other one.
    const fourth = await ok<List>(
      call("outsider", "POST", `${path}/lists`, { name: "Vier" }),
      201,
    );
    const answers = await Promise.all([
      ...[1, 2, 3].map((n) =>
        call("outsider", "POST", `/workspaces/${ws.other}/projects`, {
          name: `Gleichzeitig ${n}`,
        }),
      ),
      drop(third.id),
      call("outsider", "POST", `/workspaces/${ws.other}/projects`, {
        name: "Gleichzeitig 4",
      }),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([
      ...[201, 201, 201, 204, 201],
    ]);
    expect(sql(`SELECT app.first_status_list('${ws.other}')`)).toBe(fourth.id);
  });

  it("says nothing of a project that the actor does not see", async () => {
    const [unused, hidden] = [newLists(), newLists()];
    const secret = newProject(`Geheim ${randomUUID()}`, {
      member: "project_manager",
    });
    assign(secret, hidden);
    const task = await newTask(secret);
    const personal = await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        ...{ name: "Nur für mich", personal: true },
      }),
      201,
    );
    assign(personal.id, hidden);
    const mine = await newTask(personal.id);

    /** All that the admin gets to know, with the ids of the list and its entries as what they are. */
    const seen = async ({ status }: Lists) => {
      const own = names(
        JSON.parse(
          sql(
            `SELECT json_agg(json_build_object('name', id) ORDER BY position) FROM app.task_status WHERE list_id = '${status}'`,
          ),
        ),
      );
      let answer = "";
      let told: string[] = [];
      const log = await logged(async () => {
        told = await heard("admin", async () => {
          const response = await remove("admin", status);
          answer = `${response.status} ${await response.text()}`;
        });
      });
      const all = JSON.stringify({
        ...{ answer, told, log },
        again: await refused(
          call(
            "admin",
            "DELETE",
            `${catalog("statuses")}/lists/${status}`,
            undefined,
            { "If-Match": "1" },
          ),
          404,
        ),
        lists: names(await listsOf("admin")).length,
      });
      return own.reduce(
        (text, id, at) => text.replaceAll(id, `entry ${at}`),
        all.replaceAll(status, "the list"),
      );
    };
    const without = await seen(unused);
    const withOne = (await seen(hidden)).replace(
      /"lists":(\d+)/,
      (_, count) => `"lists":${Number(count) + 1}`,
    );
    expect(withOne).toBe(without);

    expect(valuesOf(task)).toMatch(/^Idee/);
    expect(
      sql(
        `SELECT count(*) FROM app.status_list WHERE project_id IN ('${secret}', '${personal.id}')`,
      ),
    ).toBe("2");
    expect((await applied("member", personal.id)).statuses.entries.length).toBe(
      4,
    );
    expect(valuesOf(mine)).toMatch(/^Idee/);
    expect(misfits()).toBe("0");
  });
});
