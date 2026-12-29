import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  admin,
  call,
  get,
  ids,
  KINDS,
  largeProject,
  ok,
  pathOf,
  place,
  post,
  refusal,
  remove,
  restore,
  role,
  setUp,
  sql,
  tearDown,
  trash,
  ws,
  type Kind,
  type Who,
} from "./ort-loeschen-daten";
import { heldBy, isStored, keysIn, MAY_NAME, rowsNaming } from "./nothing-left";
import {
  filesScanned,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// The end of the trash for places: the worker deletes them with everything in them, in steps that can
// stop anywhere, and nobody else can.

beforeAll(setUp);
afterAll(tearDown);

type Item = Record<string, unknown> & { id: string; version: number };

const isTrashed = (id: string) =>
  sql(`SELECT count(*) FROM app.trashed_place WHERE place_id = '${id}'`) ===
  "1";
const exists = (table: string, id: string) =>
  sql(`SELECT count(*) FROM app.${table} WHERE id = '${id}'`) === "1";
const deletedAgo = (id: string, ago: string) =>
  sql(
    `UPDATE app.trashed_place SET deleted_at = now() - interval '${ago}' WHERE place_id = '${id}'`,
  );
const expire = (...places: string[]) =>
  places.forEach((id) => deletedAgo(id, "30 days 1 minute"));
const keepFor = (days: number | null) =>
  sql(
    `UPDATE app.workspace_setting SET trash_days = ${days ?? "NULL"} WHERE workspace_id = '${ws.own}'`,
  );
const enqueue = (type: string) =>
  psql("buketz_app", `INSERT INTO job (type) VALUES ('${type}')`);

/** Lets the worker delete what is over, until none of these places is left. */
async function purge(...places: string[]) {
  enqueue("places.purge");
  const left = await waitFor(
    async () => places.filter(isTrashed),
    (still) => still.length === 0,
    60_000,
    200,
  );
  expect(left).toEqual([]);
}
/** One step as the worker takes it: the runtime role without an account. t while there is more. */
const step = (id: string, most: number) =>
  psqlSession("buketz_app", `SELECT app.purge_place('${id}', ${most});`);

/** A session of the database that stays open, to hold a transaction beside others. */
function session(role: "postgres" | "buketz_app") {
  const { stdin, stdout } = psqlConnection(role);
  let output = "";
  let arrived = () => {};
  stdout!.setEncoding("utf8");
  stdout!.on("data", (chunk: string) => {
    output += chunk;
    arrived();
  });
  return {
    async run(text: string): Promise<string> {
      stdin!.write(`${text}\n\\echo @@\n`);
      while (!output.includes("@@\n")) {
        await new Promise<void>((resolve) => (arrived = resolve));
      }
      const end = output.indexOf("@@\n");
      const said = output.slice(0, end).trim();
      output = output.slice(end + 3);
      return said;
    },
    close: () => stdin!.end(),
  };
}

/** Deletes the place for good and shows that nothing of it is left. */
async function leavesNothing(kind: Kind, id: string, tables: string[]) {
  await filesScanned(ws.own);
  const keys = keysIn(id);
  expect(keys.every(isStored)).toBe(true);
  const held = heldBy(id);
  // The place has been filled with all of that.
  expect(Object.keys(rowsNaming(held))).toEqual(
    expect.arrayContaining([kind, "place", "place_member", ...tables]),
  );
  await ok(await remove(kind, id));
  expire(id);
  await purge(id);
  enqueue("files.cleanup");
  const left = await waitFor(
    async () =>
      Object.keys(rowsNaming(held)).filter((name) => !MAY_NAME.includes(name)),
    (names) => names.length === 0,
    30_000,
    500,
  );
  expect(left).toEqual([]);
  expect(keys.filter(isStored)).toEqual([]);
  return keys.length;
}

const newTask = (project: string, title: string, more: object = {}) =>
  post<Item>(`/projects/${project}/tasks`, { title, ...more });
const share = async (task: Item, project: string) =>
  ok<Item>(
    await call("PUT", `/tasks/${task.id}/projects/${project}`, "manager", {
      version: (await get(`/tasks/${task.id}`)).version,
    }),
  );
const discard = async (path: string) =>
  ok(
    await call("DELETE", path, "manager", undefined, {
      "If-Match": String((await get(path)).version),
    }),
  );
const newPage = (kind: Kind, id: string, title: string, more: object = {}) =>
  post<Item>(`${pathOf(kind, id)}/pages`, {
    title,
    type: sql(
      `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position, id LIMIT 1`,
    ),
    ...more,
  });
/** A table of a base with the path to it and its first field. */
async function newTable(base: string, name: string) {
  const { id } = await post(`/bases/${base}/tables`, { name });
  const path = `/bases/${base}/tables/${id}`;
  const { data } = await get<{ data: Item[] }>(`${path}/fields`);
  return { id, path, name: data[0]!.id };
}
const statusOf = async (path: string, who: Who = "manager") =>
  (await call("GET", path, who)).status;

describe("nothing is left", () => {
  it("of a project", async () => {
    const project = await place("project", "Endet", "member");
    const other = await place("project", "Bleibt daneben");
    const base = await place("base", "Verweist");
    const path = pathOf("project", project);
    const [task, child, gone] = [
      await newTask(project, "Erste", {
        description: "Text",
        assignee: ids.member,
      }),
      await newTask(project, "Zweite"),
      await newTask(project, "Vorher gelöscht"),
    ];
    const outside = await newTask(other, "Hängt daran");
    await ok(await call("PUT", `/tasks/${outside.id}/blocked-by/${task.id}`));
    await ok(
      await call("PUT", `/tasks/${child.id}/parent`, "manager", {
        version: child.version,
        parent: task.id,
      }),
    );
    await post(`/tasks/${task.id}/comments`, { body: "Kommentar" }, "member");
    await post(`${path}/sections`, { name: "Abschnitt" });
    await post(
      `/tasks/${task.id}/projects/${project}/attachments?name=a.txt`,
      "Anhang",
    );
    const page = await newPage("project", project, "Seite", {
      content: "# Titel\n\nText",
    });
    await newPage("project", project, "Unterseite", { parentId: page.id });
    const oldPage = await newPage("project", project, "Alte Seite");
    await ok(await call("PUT", `/pages/${page.id}/links/task/${task.id}`));
    await ok(await call("PUT", `/tasks/${outside.id}/links/page/${page.id}`));
    await post(`${path}/files?name=b.txt`, "Datei");
    const table = await newTable(base, "T");
    const link = await post<Item>(`${table.path}/fields`, {
      name: "Aufgaben",
      type: "link",
      link: { kind: "task" },
    });
    const entry = await post<Item>(`${table.path}/entries`, {
      values: { [table.name]: "E", [link.id]: [task.id, outside.id] },
    });
    await discard(`/tasks/${gone.id}`);
    await discard(`/pages/${oldPage.id}`);
    const own = `'${ws.own}', '${project}'`;
    const by = `'${ids.manager}'`;
    const [field, hook, pages, tasks] = Array.from({ length: 4 }, () =>
      randomUUID(),
    );
    admin(`BEGIN;
SELECT set_config('buketz.acting_account', ${by}, true) \\g /dev/null
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES ('${field}', ${own}, 'Feld', 'number');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES (${own}, '${field}', 'task', 1);
INSERT INTO app.field_value (workspace_id, task_id, definition_id, type, number_value)
  VALUES ('${ws.own}', '${task.id}', '${field}', 'number', 7);
INSERT INTO app.saved_view (workspace_id, project_id, name, presentation, options, position, shared)
  VALUES (${own}, 'Ansicht', 'list', '{}', 1, true);
INSERT INTO app.file_folder (workspace_id, place_id, name) VALUES (${own}, 'Ordner');
INSERT INTO app.watch (account_id, task_id, state) VALUES ('${ids.plain}', '${task.id}', 'watching');
INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
  VALUES ('${hook}', ${own}, ${by}, 'https://example.com/', '{task.updated}', 's');
INSERT INTO app.webhook_delivery (webhook_id, workspace_id, event, status) VALUES ('${hook}', '${ws.own}', 'task.updated', 'delivered');
INSERT INTO app.page_import (id, workspace_id, place_id, created_by, source) VALUES ('${pages}', ${own}, ${by}, 'test');
INSERT INTO app.page_import_item (import_id, workspace_id, number, kind, path, title)
  VALUES ('${pages}', '${ws.own}', 1, 'page', 'x.md', 'x');
INSERT INTO app.page_import_origin (workspace_id, place_id, source, kind, path, title, page_id)
  VALUES (${own}, 'test', 'page', 'x.md', 'x', '${page.id}');
INSERT INTO app.task_import (id, workspace_id, project_id, created_by, source, format_version, task_count, comment_count)
  VALUES ('${tasks}', ${own}, ${by}, 'test', 1, 1, 0);
INSERT INTO app.task_import_item (import_id, workspace_id, number, data) VALUES ('${tasks}', '${ws.own}', 1, '{}');
INSERT INTO app.task_origin (workspace_id, project_id, source, origin_id, task_id) VALUES (${own}, 'test', '1', '${task.id}');
COMMIT;`);

    const files = await leavesNothing("project", project, [
      "task",
      "task_project",
      "task_comment",
      "task_dependency",
      "task_parent",
      "task_history",
      "task_version",
      "task_attachment",
      "task_origin",
      "task_import",
      "task_import_item",
      "field_definition",
      "field_value",
      "project_field",
      "project_section",
      "saved_view",
      "watch",
      "object_link",
      "webhook",
      "webhook_delivery",
      "page",
      "page_head",
      "page_version",
      "page_import",
      "page_import_item",
      "page_import_origin",
      "file",
      "file_folder",
      "file_version",
      "base_entry_link_with_trash",
      "search_entry",
      "search_trash_entry",
    ]);
    expect(files).toBe(2);

    // What pointed there is still there and says no more than for one that was deleted alone.
    expect(await get(`/tasks/${outside.id}`)).toMatchObject({
      blocked: false,
      blockedBy: [],
      hiddenDependencies: { blockedBy: 0, blocks: 0 },
    });
    expect(await get(`/tasks/${outside.id}/links`)).toMatchObject({
      data: [],
      hidden: 0,
    });
    expect(await get(`${table.path}/entries/${entry.id}`)).toMatchObject({
      values: { [link.id]: [outside.id] },
    });
    for (const id of [project, task.id, child.id, gone.id, page.id]) {
      const known = `SELECT count(*) FROM app.purged WHERE id = '${id}';`;
      expect(acting("member", known)).toBe("1");
      for (const who of ["stranger", "outsider"] as const) {
        expect(acting(who, known), who).toBe("0");
      }
    }
  });

  it("of a teamspace", async () => {
    const teamspace = await place("teamspace", "Endet", "member");
    const task = await newTask(await place("project", "Verweist"), "Siehe");
    const page = await newPage("teamspace", teamspace, "Handbuch", {
      content: "Text",
    });
    await newPage("teamspace", teamspace, "Kapitel", { parentId: page.id });
    await ok(await call("PUT", `/tasks/${task.id}/links/page/${page.id}`));
    await post(`${pathOf("teamspace", teamspace)}/files?name=b.txt`, "Datei");
    const files = await leavesNothing("teamspace", teamspace, [
      "page",
      "page_version",
      "object_link",
      "file",
      "file_version",
      "search_entry",
    ]);
    expect(files).toBe(1);
    expect(exists("purged", teamspace)).toBe(true);
    expect(await get(`/tasks/${task.id}/links`)).toMatchObject({
      data: [],
      hidden: 0,
    });
  });

  it("of a base, and what was linked with it can still be read", async () => {
    const base = await place("base", "Endet", "member");
    const other = await place("base", "Verknüpft");
    const customers = await newTable(base, "Kunden");
    const contracts = await newTable(other, "Verträge");
    const field = (body: object) =>
      post<Item>(`${contracts.path}/fields`, body);
    const link = await field({
      name: "Kunden",
      type: "link",
      link: {
        kind: "entry",
        tableId: customers.id,
        otherSide: { name: "Verträge" },
      },
    });
    const [names, count] = [
      await field({
        name: "Namen",
        type: "lookup",
        lookup: {
          linkFieldId: link.id,
          aggregation: "list",
          fieldId: customers.name,
        },
      }),
      await field({
        name: "Anzahl",
        type: "lookup",
        lookup: { linkFieldId: link.id, aggregation: "count" },
      }),
    ];
    const customer = await post<Item>(`${customers.path}/entries`, {
      values: { [customers.name]: "Kunde" },
      description: "Seit 2020",
    });
    await post(`${customers.path}/entries/${customer.id}/comments`, {
      body: "Rückfrage",
    });
    const contract = await post<Item>(`${contracts.path}/entries`, {
      values: { [contracts.name]: "Vertrag", [link.id]: [customer.id] },
    });
    const folder = await post(`/bases/${base}/file-folders`, {
      name: "Belege",
    });
    const file = await post(
      `/bases/${base}/files?name=b.txt&folder=${folder.id}`,
      "Datei",
    );
    await post(`${customers.path}/entries/${customer.id}/attachments`, {
      file: file.id,
    });
    const app = await post<Item>(`/bases/${base}/apps`, { name: "Kartei" });
    await ok(
      await call("POST", `/bases/${base}/apps/${app.id}/publish`, "manager", {
        version: 1,
      }),
    );
    admin(`INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, user_id, level)
  VALUES (gen_random_uuid(), '${ws.own}', '${base}', '${app.id}', '${ids.member}', 'edit');`);
    const hook = randomUUID();
    admin(`INSERT INTO app.webhook (id, workspace_id, base_id, account_id, url, events, table_ids, secret)
  VALUES ('${hook}', '${ws.own}', '${base}', '${ids.manager}', 'https://example.com/', '{entry.deleted}', '{${customers.id}}', 's');
INSERT INTO app.webhook_delivery (webhook_id, workspace_id, event, status) VALUES ('${hook}', '${ws.own}', 'entry.deleted', 'delivered');`);
    const files = await leavesNothing("base", base, [
      "base_app",
      "base_app_draft",
      "base_app_version",
      "base_app_access",
      "base_table_with_trash",
      "base_field_with_trash",
      "base_link_with_trash",
      "base_lookup_with_trash",
      "base_entry_with_trash",
      "base_entry_link_with_trash",
      "base_comment",
      "base_entry_description",
      "base_entry_file",
      "webhook",
      "webhook_delivery",
      "file",
      "file_folder",
      "file_version",
      "search_entry",
    ]);
    expect(files).toBe(1);
    const left = await get<Item & { values: Record<string, unknown> }>(
      `${contracts.path}/entries/${contract.id}`,
    );
    expect(left.values[contracts.name]).toBe("Vertrag");
    expect(left.values[link.id]).toBeUndefined();
    // Nothing can be counted over a link that leads nowhere any more.
    expect(left.values[count.id]).toBeUndefined();
    for (const by of [link, names, count]) {
      const { data } = await get<{ data: Item[] }>(
        `${contracts.path}/entries?sort=values.${by.id}&limit=10`,
      );
      expect(data.map(({ id }) => id)).toEqual([contract.id]);
    }
  });
});

describe("a task in two projects", () => {
  const both = async () => {
    const [a, b] = [
      await place("project", "Eins", "member"),
      await place("project", "Zwei", "member"),
    ];
    const task = await newTask(a, "In beiden");
    await share(task, b);
    await post(`/tasks/${task.id}/comments`, { body: "Bleibt" });
    await newTask(a, "Nur in eins");
    await newTask(b, "Nur in zwei");
    return { a, b, task };
  };

  it.each([
    ["the first deleted ends first", false],
    ["the last deleted ends first", true],
  ])("stays until the other one ends too: %s", async (_, turned) => {
    const { a, b, task } = await both();
    await ok(await remove("project", a));
    await ok(await remove("project", b));
    const [first, second] = turned ? [b, a] : [a, b];
    expire(first);
    await purge(first);
    expect(exists("project", first)).toBe(false);
    expect(exists("task", task.id)).toBe(true);
    expect(await statusOf(`/tasks/${task.id}`)).toBe(404);

    // Back with the other project, as if it had never been in the first.
    await ok(await restore("project", second));
    for (const who of ["manager", "member"] as const) {
      expect(await get(`/tasks/${task.id}`, who), who).toMatchObject({
        title: "In beiden",
        projects: [{ id: second }],
        hiddenProjects: 0,
      });
    }
    const comments = await get<{ data: { body: string }[] }>(
      `/tasks/${task.id}/comments`,
    );
    expect(comments.data.map(({ body }) => body)).toEqual(["Bleibt"]);

    await ok(await remove("project", second));
    expire(second);
    await purge(second);
    expect(exists("task", task.id)).toBe(false);
    expect(exists("purged", task.id)).toBe(true);
  });

  it("goes when both end at once, and stays where it was deleted alone", async () => {
    const { a, b, task } = await both();
    await ok(await remove("project", a));
    await ok(await remove("project", b));
    expire(a, b);
    await purge(a, b);
    expect(exists("task", task.id)).toBe(false);

    const next = await both();
    await discard(`/tasks/${next.task.id}`);
    await ok(await remove("project", next.a));
    expire(next.a);
    await purge(next.a);
    const { data } = await get<{ data: Item[] }>(
      `${pathOf("project", next.b)}/trash/tasks`,
    );
    expect(data.map(({ id }) => id)).toEqual([next.task.id]);
  });
});

describe("the steps", () => {
  const filled = async () => {
    const id = await place("project", "In Schritten", "member");
    for (const title of ["A", "B", "C"]) await newTask(id, title);
    await newPage("project", id, "Seite");
    return id;
  };
  const tasksIn = (id: string) =>
    sql(`SELECT count(*) FROM app.task_project WHERE project_id = '${id}'`);
  const isLost = async (id: string) => {
    await refusal(await restore("project", id), 404, "not_found");
    const { data } = await trash();
    expect(data.map((entry) => entry.id)).not.toContain(id);
  };

  it("leave all as it was when one is aborted, and go on where they stopped", async () => {
    const id = await filled();
    await ok(await remove("project", id));
    expire(id);
    expect(
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT app.purge_place('${id}', 1); ROLLBACK;`,
      ),
    ).toBe("t");
    expect(tasksIn(id)).toBe("3");
    deletedAgo(id, "29 days");
    await ok(await restore("project", id));
    expect(await statusOf(pathOf("project", id))).toBe(200);

    await ok(await remove("project", id));
    expire(id);
    expect(step(id, 1)).toBe("t");
    expect(tasksIn(id)).toBe("2");
    await isLost(id);
    try {
      // Whoever keeps the trash for longer now does not get back a part of it.
      keepFor(null);
      await isLost(id);
      await purge(id);
    } finally {
      keepFor(30);
    }
    expect(exists("project", id)).toBe(false);
    expect(step(id, 1)).toBe("f");
  });

  it("and a restoration at the same moment never meet half way", async () => {
    const [first, second] = [await filled(), await filled()];
    for (const id of [first, second]) await ok(await remove("project", id));
    const holder = session("buketz_app");
    try {
      expire(first);
      expect(
        await holder.run(`BEGIN; SELECT app.purge_place('${first}', 1);`),
      ).toBe("t");
      const answer = restore("project", first);
      // By the time it may look, the place would not have ended yet.
      keepFor(null);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await holder.run("COMMIT;");
      await refusal(await answer, 404, "not_found");
    } finally {
      keepFor(30);
      holder.close();
    }
    await purge(first);

    const [restorer, worker] = [session("postgres"), session("buketz_app")];
    try {
      await restorer.run(`BEGIN; SELECT app.lock_place_members('${second}');
SELECT set_config('buketz.acting_account', '${ids.manager}', true);
SELECT app.restore_place('${second}');`);
      const answer = worker.run(`SELECT app.purge_place('${second}', 1);`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await restorer.run("COMMIT;");
      expect(await answer).toBe("f");
    } finally {
      restorer.close();
      worker.close();
    }
    expect(tasksIn(second)).toBe("3");
    expect(await statusOf(pathOf("project", second))).toBe(200);
  });

  it.each(["page_editor", "page_share"])(
    "never wait in a circle with whoever takes somebody off %s",
    async (list) => {
      const waits = (query: string) =>
        waitFor(
          async () =>
            sql(
              `SELECT count(*) FROM pg_stat_activity
                WHERE wait_event_type = 'Lock' AND query LIKE '%${query}%'`,
            ),
          (count) => count !== "0",
          30_000,
          50,
        );
      for (const ends of ["account_group", "workspace_member"]) {
        // The order in which the names go is that in which they came.
        for (const order of ["ASC", "DESC"]) {
          const id = await place("teamspace", "Mit Listen");
          const pages = [
            (await newPage("teamspace", id, "Erste")).id,
            (await newPage("teamspace", id, "Zweite")).id,
          ];
          const group = randomUUID();
          const named = ends === "account_group" ? group : ids.plain;
          const column = ends === "account_group" ? "group_id" : "user_id";
          const more =
            list === "page_share"
              ? {
                  names: "id, place_id, role_id,",
                  values: `gen_random_uuid(), place_id, ${role("project_editor")},`,
                }
              : { names: "", values: "" };
          admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', '${group}');
UPDATE app.page SET restricted = true WHERE place_id = '${id}';
INSERT INTO app.${list} (${more.names} page_id, workspace_id, ${column})
  SELECT ${more.values} id, workspace_id, '${named}' FROM app.page WHERE place_id = '${id}'
   ORDER BY position ${order};`);
          await ok(await remove("teamspace", id));
          expire(id);

          const [holder, worker, person] = [
            session("postgres"),
            session("buketz_app"),
            session("postgres"),
          ];
          try {
            // Stops both on their way through the names, wherever each begins.
            await holder.run(
              `BEGIN; SELECT 1 FROM app.${list} WHERE page_id = '${pages[0]}' FOR UPDATE;`,
            );
            const purged = worker.run(
              `SELECT app.purge_place('${id}', 100);\n`.repeat(3),
            );
            await waits(`app.purge_place(''${id}`);
            const ended = person.run(
              ends === "account_group"
                ? `DELETE FROM app.account_group WHERE id = '${group}';`
                : `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${named}';`,
            );
            await waits(`DELETE FROM app.${ends} `);
            await holder.run("COMMIT;");
            expect(await ended, `${ends} ${order}`).toBe("");
            expect(await purged, `${ends} ${order}`).toBe("t\nt\nf");
          } finally {
            for (const one of [holder, worker, person]) one.close();
          }
          expect(exists("teamspace", id)).toBe(false);
          admin(`DELETE FROM app.account_group WHERE id = '${group}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${ws.own}', '${ids.plain}', ${role("member")}) ON CONFLICT DO NOTHING;`);
        }
      }
    },
  );

  it("of 20,000 tasks hold up no other job", async () => {
    const { large, other } = await largeProject();
    await ok(await remove("project", large));
    expire(large);
    enqueue("places.purge");
    await waitFor(async () => tasksIn(large) !== "20000", Boolean, 30_000, 50);
    const noop = psql(
      "buketz_app",
      "INSERT INTO job (type) VALUES ('noop') RETURNING id",
    );
    await waitFor(
      async () => sql(`SELECT status FROM app.job WHERE id = ${noop}`),
      (status) => status === "done",
      30_000,
      50,
    );
    expect(isTrashed(large)).toBe(true);
    await waitFor(
      async () => isTrashed(large),
      (is) => !is,
      110_000,
      500,
    );
    expect(isTrashed(large)).toBe(false);
    expect(tasksIn(other)).toBe("1000");
    expect(
      sql(
        `SELECT count(*) FROM app.task t WHERE t.workspace_id = '${ws.own}' AND NOT EXISTS (
           SELECT 1 FROM app.task_project tp WHERE tp.task_id = t.id)`,
      ),
    ).toBe("0");
    // As long as its waits together.
  }, 200_000);
});

describe("the database", () => {
  it.each(KINDS)(
    "lets nobody but the worker end a %s, and only when it is over",
    async (kind) => {
      const live = await place(kind, "Lebt", "member");
      const young = await place(kind, "Noch da", "member");
      const over = await place(kind, "Vorbei", "member");
      for (const id of [young, over]) await ok(await remove(kind, id));
      deletedAgo(young, "29 days 23 hours");
      expire(over);
      const all = [live, young, over];
      const written = (statement: string) =>
        `SELECT set_config('buketz.place_trash', 'on', true) \\g /dev/null
WITH x AS (${statement} RETURNING 1) SELECT count(*) FROM x;`;
      const writes = [
        written(
          `DELETE FROM app.${kind} WHERE id IN (${all.map((id) => `'${id}'`).join(",")})`,
        ),
        written("DELETE FROM app.place"),
        written("DELETE FROM app.trashed_place"),
        written("UPDATE app.trashed_place SET purge_started_at = now()"),
        written("UPDATE app.trashed_place SET deleted_at = '2020-01-01'"),
      ];
      for (const who of [
        "manager",
        "member",
        "owner",
        "managerAgent",
        "stranger",
        "outsider",
      ] as const) {
        for (const id of all) {
          expect(
            acting(who, `SELECT app.purge_place('${id}', 10);`),
            who,
          ).toContain("only the worker deletes for good");
        }
        for (const write of writes) expect(acting(who, write), who).toBe("0");
      }
      // Without an account, as the worker.
      for (const write of writes) {
        expect(psqlSession("buketz_app", `BEGIN;\n${write}\nCOMMIT;`)).toBe(
          "0",
        );
      }
      const reached = psqlSession(
        "buketz_app",
        "SELECT place_id FROM app.trashed_place;",
      );
      expect(reached).toContain(over);
      expect(reached).not.toContain(young);
      for (const id of [live, young]) expect(step(id, 10)).toBe("f");
      expect(all.map((id) => exists(kind, id))).toEqual([true, true, true]);
      expect(isTrashed(young)).toBe(true);
      await ok(await restore(kind, young));
      await refusal(await restore(kind, over), 404, "not_found");
      await purge(over);
      expect(exists(kind, over)).toBe(false);
    },
  );

  it("counts a place once when the time gets shorter, whatever is in it", async () => {
    const loss = () =>
      Number(
        sql(
          `SELECT app.unconfirmed_trash_loss('${ws.own}', 29, '365', true, NULL)`,
        ),
      );
    const before = loss();
    const id = await place("project", "Zählt einmal");
    for (const title of ["A", "B"]) await newTask(id, title);
    await ok(await remove("project", id));
    expect(loss()).toBe(before);
    deletedAgo(id, "29 days 1 hour");
    expect(loss()).toBe(before + 1);
    // What is over does not count any more.
    expire(id);
    expect(loss()).toBe(before);
    expect(step(id, 1)).toBe("t");
    keepFor(60);
    expect(loss()).toBe(before);
    keepFor(30);
    await purge(id);
  });
});
