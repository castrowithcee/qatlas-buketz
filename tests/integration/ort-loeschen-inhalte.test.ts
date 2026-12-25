import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  admin,
  call,
  get,
  ids,
  newPlace,
  ok,
  pathOf,
  place,
  post,
  preview,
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
import { filesScanned, waitFor } from "./stack";

// What a deleted place takes along, what of it others still see, and that all of it comes back.

beforeAll(setUp);
afterAll(tearDown);

type Item = Record<string, unknown> & { id: string; version: number };

/** The answers of the API for these paths. */
async function read(paths: string[], who: Who = "manager") {
  const answers: Record<string, unknown> = {};
  for (const path of paths) answers[path] = await get<unknown>(path, who);
  return answers;
}
const statusOf = async (path: string, who: Who = "manager") =>
  (await call("GET", path, who)).status;

/** The rows of the workspace as they are, but what only tells of changes and what the worker derives. */
const TABLES = [
  "place",
  "place_member",
  "place_group",
  "project",
  "project_section",
  "project_field",
  "field_definition",
  "field_value",
  "saved_view",
  "task",
  "task_project",
  "task_comment",
  "task_history",
  "task_dependency",
  "task_parent",
  "task_attachment",
  "teamspace",
  "page",
  "page_head",
  "page_change",
  "page_version",
  "page_share",
  "object_link",
  "file_folder",
  "file",
  "file_version",
  "board",
  "board_head",
  "board_change",
  "board_state",
  "board_version",
  "base",
  "base_table",
  "base_field",
  "base_field_option",
  "base_link",
  "base_lookup",
  "base_entry",
  "base_app",
  "base_app_draft",
  "base_app_version",
  "base_app_access",
];
const rows = () =>
  Object.fromEntries(
    sql(
      `${TABLES.map(
        (table) =>
          `SELECT '${table} ' || md5(coalesce(string_agg(t::text, ';' ORDER BY t::text), '')) || ' ' || count(*) FROM app.${table} t WHERE workspace_id = '${ws.own}'`,
      ).join(" UNION ALL ")}
       UNION ALL SELECT 'base_entry_link ' || md5(coalesce(string_agg(l::text, ';' ORDER BY l::text), '')) || ' ' || count(*)
         FROM app.base_entry_link l JOIN app.base b ON b.id = l.base_id WHERE b.workspace_id = '${ws.own}'`,
    )
      .split("\n")
      .map((line) => {
        const [table, ...state] = line.split(" ");
        return [table, state.join(" ")];
      }),
  );

/** Deletes and restores the place and compares everything of it, row by row and over the API. */
async function comesBackAsItWas(
  kind: Kind,
  id: string,
  inside: string[],
  meanwhile: () => Promise<void> = async () => {},
) {
  await filesScanned(ws.own);
  const paths = [pathOf(kind, id), ...inside];
  const before = {
    rows: rows(),
    manager: await read(paths),
    member: await read(paths, "member"),
  };
  await ok(await remove(kind, id));
  for (const path of paths) {
    for (const who of ["manager", "member", "owner", "managerAgent"] as const) {
      expect(await statusOf(path, who), `${who} ${path}`).toBe(404);
    }
  }
  expect(rows()).toEqual(before.rows);
  await meanwhile();
  await ok(await restore(kind, id));
  expect({
    rows: rows(),
    manager: await read(paths),
    member: await read(paths, "member"),
  }).toEqual(before);
}

const share = async (task: Item, project: string) =>
  ok<Item>(
    await call("PUT", `/tasks/${task.id}/projects/${project}`, "manager", {
      version: (await get(`/tasks/${task.id}`)).version,
    }),
  );
const newTask = (project: string, title: string, more: object = {}) =>
  post<Item>(`/projects/${project}/tasks`, { title, ...more });
const block = async (task: Item, blocker: Item) =>
  ok(await call("PUT", `/tasks/${task.id}/blocked-by/${blocker.id}`));
const below = async (task: Item, parent: Item) =>
  ok(
    await call("PUT", `/tasks/${task.id}/parent`, "manager", {
      version: (await get(`/tasks/${task.id}`)).version,
      parent: parent.id,
    }),
  );
const discard = async (path: string) =>
  ok(
    await call("DELETE", path, "manager", undefined, {
      "If-Match": String((await get(path)).version),
    }),
  );
const pageType = () =>
  sql(
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position, id LIMIT 1`,
  );
const newPage = (
  kind: Kind,
  id: string,
  title: string,
  more: object = {},
): Promise<Item> =>
  post<Item>(`${pathOf(kind, id)}/pages`, { title, type: pageType(), ...more });

describe("a project", () => {
  it("comes back with everything in it, and with its own trash", async () => {
    const project = await place("project", "Alles", "member");
    const path = pathOf("project", project);
    const [first, second, gone] = [
      await newTask(project, "Erste", {
        description: "**Text**",
        assignee: ids.member,
        priority: "high",
      }),
      await newTask(project, "Zweite"),
      await newTask(project, "Vorher gelöscht"),
    ];
    await block(second, first);
    const child = await newTask(project, "Darunter");
    await below(child, first);
    await post(`/tasks/${first.id}/comments`, { body: "Kommentar" }, "member");
    await post(`${path}/sections`, { name: "Abschnitt" });
    await post(
      `/tasks/${first.id}/projects/${project}/attachments?name=a.txt`,
      "Anhang",
    );
    const page = await newPage("project", project, "Seite", {
      content: "# Titel\n\nText",
    });
    const sub = await newPage("project", project, "Unterseite", {
      parentId: page.id,
    });
    const oldPage = await newPage("project", project, "Alte Seite");
    await ok(await call("PUT", `/pages/${page.id}/links/task/${first.id}`));
    admin(`WITH field AS (
  INSERT INTO app.field_definition (id, workspace_id, project_id, name, type)
    VALUES (gen_random_uuid(), '${ws.own}', '${project}', 'Feld', 'number') RETURNING id),
bound AS (
  INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position)
    SELECT '${ws.own}', '${project}', id, 'task', 1 FROM field)
INSERT INTO app.field_value (workspace_id, task_id, definition_id, type, number_value)
  SELECT '${ws.own}', '${first.id}', id, 'number', 7 FROM field;`);
    await discard(`/tasks/${gone.id}`);
    await discard(`/pages/${oldPage.id}`);
    const board = await post(`${path}/boards`, { name: "Ablauf" });
    await ok(
      await call("POST", `/boards/${board.id}/elements`, "manager", {
        add: [{ type: "rectangle", text: "Start" }],
      }),
    );
    const oldBoard = await post(`${path}/boards`, { name: "Alter Ablauf" });
    await discard(`/boards/${oldBoard.id}`);

    expect(await ok(await preview("project", project))).toEqual({
      tasks: 3,
      tasksElsewhere: 0,
      pages: 2,
      files: 1,
      boards: 1,
      tables: 0,
      entries: 0,
      restorableUntil: expect.any(String),
    });
    await comesBackAsItWas(
      "project",
      project,
      [
        `${path}/tasks?limit=100`,
        `${path}/tasks?blocked=true`,
        ...[first, second, child].flatMap(({ id }) => [
          `/tasks/${id}`,
          `/tasks/${id}/comments`,
          `/tasks/${id}/links`,
        ]),
        `${path}/sections`,
        `${path}/fields`,
        `${path}/pages`,
        `${path}/files`,
        `${path}/boards`,
        `/boards/${board.id}`,
        `/boards/${board.id}/elements`,
        `${path}/trash/tasks`,
        `${path}/trash/pages`,
        `${path}/trash/boards`,
        ...[page, sub].flatMap(({ id }) => [
          `/pages/${id}`,
          `/pages/${id}/content?format=json`,
          `/pages/${id}/links`,
        ]),
      ],
      async () => {
        // What goes with the project is in no trash of its own.
        const { data } = await trash();
        expect(data.map(({ id }) => id)).toContain(project);
        await refusal(
          await call("POST", `/tasks/${gone.id}/restore`, "manager", {
            version: gone.version,
          }),
          404,
          "not_found",
        );
      },
    );
    const { data } = await get<{ data: Item[] }>(`${path}/trash/tasks`);
    expect(data.map(({ id }) => id)).toEqual([gone.id]);
  });

  it("leaves the tasks that are in another project there, as if it were not", async () => {
    const stays = await place("project", "Bleibt", "member");
    const goes = await place("project", "Geht");
    const shared = await newTask(stays, "Geteilt");
    await share(shared, goes);
    const blocker = await newTask(goes, "Blockiert");
    const child = await newTask(goes, "Darunter");
    const parent = await newTask(goes, "Darüber");
    await block(shared, blocker);
    await below(child, shared);
    await below(shared, parent);
    admin(`WITH field AS (
  INSERT INTO app.field_definition (id, workspace_id, name, type)
    VALUES (gen_random_uuid(), '${ws.own}', 'Pflicht ${goes}', 'text') RETURNING id)
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required)
  SELECT '${ws.own}', '${goes}', id, 'task', 1, true FROM field;`);

    // The member sees only the other project, and that there is more.
    const path = `/tasks/${shared.id}`;
    const before = await read([path], "member");
    expect(before[path]).toMatchObject({
      projects: [{ id: stays }],
      hiddenProjects: 1,
      blocked: true,
      hiddenDependencies: { blockedBy: 1, blocks: 0 },
      hiddenParent: true,
      hiddenSubtasks: 1,
      openSubtasks: 1,
      incomplete: true,
    });
    const blocked = async () =>
      (
        await get<{ data: Item[] }>(
          `/workspaces/${ws.own}/tasks?blocked=true&limit=100`,
          "member",
        )
      ).data.some(({ id }) => id === shared.id);
    expect(await blocked()).toBe(true);
    const managed = await read([path]);

    expect(await ok(await preview("project", goes))).toMatchObject({
      tasks: 4,
      tasksElsewhere: 1,
    });
    await ok(await remove("project", goes));
    for (const who of ["member", "manager", "owner"] as const) {
      expect(await get(path, who), who).toMatchObject({
        projects: [{ id: stays }],
        hiddenProjects: 0,
        blocked: false,
        blockedBy: [],
        hiddenDependencies: { blockedBy: 0, blocks: 0 },
        parent: null,
        hiddenParent: false,
        subtasks: [],
        hiddenSubtasks: 0,
        openSubtasks: 0,
        incomplete: false,
        missingFields: [],
      });
    }
    expect(await blocked()).toBe(false);
    // The other one is its last project now.
    await refusal(
      await call(
        "DELETE",
        `/tasks/${shared.id}/projects/${stays}`,
        "manager",
        undefined,
        { "If-Match": String((await get(path)).version) },
      ),
      409,
      "conflict",
    );
    await ok(await restore("project", goes));
    expect(await read([path], "member")).toEqual(before);
    expect(await read([path])).toEqual(managed);
    expect(await blocked()).toBe(true);
  });

  it("does not tell of other projects that its manager does not see", async () => {
    const goes = await place("project", "Mit Verborgenem");
    const { id: hidden } = await newPlace("project", "Verborgen", "leaver");
    const task = await newTask(goes, "Auch verborgen");
    sql(
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task.id}', '${hidden}', '${ws.own}')`,
    );
    expect(await ok(await preview("project", goes))).toMatchObject({
      tasks: 1,
      tasksElsewhere: 0,
    });
    expect(await ok(await preview("project", goes, "owner"))).toMatchObject({
      tasks: 1,
      tasksElsewhere: 1,
    });
  });

  it("and the other project of a task come back in any order", async () => {
    const [a, b] = [
      await place("project", "Eins", "member"),
      await place("project", "Zwei", "member"),
    ];
    const task = await newTask(a, "In beiden", { description: "Beides" });
    await share(task, b);
    await newTask(a, "Nur in eins");
    await newTask(b, "Nur in zwei");
    const paths = [
      `/tasks/${task.id}`,
      ...[a, b].map((id) => `${pathOf("project", id)}/tasks?limit=100`),
    ];
    const before = await read(paths, "member");
    for (const order of [
      [a, b],
      [b, a],
    ]) {
      for (const back of [order, order.toReversed()]) {
        for (const id of order) await ok(await remove("project", id));
        expect(await statusOf(paths[0]!, "member")).toBe(404);
        await ok(await restore("project", back[0]!));
        expect(await get(paths[0]!, "member")).toMatchObject({
          projects: [{ id: back[0] }],
          hiddenProjects: 0,
        });
        await ok(await restore("project", back[1]!));
        expect(await read(paths, "member")).toEqual(before);
      }
    }
  });

  it("does not keep a task from being deleted in another one", async () => {
    const stays = await place("project", "Hier gelöscht", "member");
    const goes = await place("project", "Vorher weg");
    const task = await newTask(stays, "Erst teilweise, dann ganz");
    await share(task, goes);
    const { version } = await get(`/tasks/${task.id}`, "member");
    const attempt = () =>
      call("DELETE", `/tasks/${task.id}`, "member", undefined, {
        "If-Match": String(version),
      });
    await refusal(await attempt(), 403, "forbidden");
    await ok(await remove("project", goes));
    await ok(await attempt());
    await ok(await restore("project", goes));
    expect(await statusOf(`/tasks/${task.id}`)).toBe(404);
    for (const id of [stays, goes]) {
      const { data } = await get<{ data: Item[] }>(
        `${pathOf("project", id)}/trash/tasks`,
      );
      expect(data.map((entry) => entry.id)).toEqual([task.id]);
    }
  });

  it("with 20,000 tasks goes and comes back in seconds", async () => {
    const large = await place("project", "Groß");
    const other = await place("project", "Teilt sich tausend");
    admin(`CREATE TEMP TABLE many AS SELECT gen_random_uuid() AS id, n FROM generate_series(1, 20000) n;
BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT m.id, '${ws.own}', 'Aufgabe ' || m.n,
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' ORDER BY position LIMIT 1)
    FROM many m;
INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${large}', '${ws.own}' FROM many;
INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${other}', '${ws.own}' FROM many WHERE n <= 1000;
COMMIT;
ANALYZE app.task; ANALYZE app.task_project;`);
    const timed = async (action: () => Promise<Response>, most: number) => {
      const start = Date.now();
      const answer = await ok(await action());
      expect(Date.now() - start).toBeLessThan(most);
      return answer;
    };
    expect(await timed(() => preview("project", large), 5_000)).toMatchObject({
      tasks: 20_000,
      tasksElsewhere: 1000,
    });
    const count = async (id: string) =>
      (
        await get<{ data: { count: number }[] }>(
          `${pathOf("project", id)}/task-counts?groupBy=status`,
        )
      ).data.reduce((sum, group) => sum + group.count, 0);
    await timed(() => remove("project", large), 5_000);
    expect(await statusOf(pathOf("project", large))).toBe(404);
    expect(await count(other)).toBe(1000);
    await timed(() => restore("project", large), 5_000);
    expect(await count(large)).toBe(20_000);
    expect(await count(other)).toBe(1000);
  });
});

describe("a teamspace", () => {
  it("comes back with its pages and files, and links to them rest", async () => {
    const teamspace = await place("teamspace", "Wissen", "member");
    const project = await place("project", "Verweist", "member");
    const path = pathOf("teamspace", teamspace);
    const page = await newPage("teamspace", teamspace, "Handbuch", {
      content: "Text",
    });
    const sub = await newPage("teamspace", teamspace, "Kapitel", {
      parentId: page.id,
    });
    await post(`${path}/files?name=b.txt`, "Datei");
    const task = await newTask(project, "Siehe Handbuch");
    await ok(await call("PUT", `/tasks/${task.id}/links/page/${page.id}`));
    const links = `/tasks/${task.id}/links`;
    // Somebody who sees the project alone knows only that there is a link.
    sql(
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
       SELECT '${project}', '${ws.own}', 'project', '${ids.plain}', role_id FROM app.place_member
        WHERE place_id = '${project}' AND user_id = '${ids.member}'`,
    );
    const outside = await read([links], "plain");
    expect(outside[links]).toMatchObject({ data: [], hidden: 1 });

    expect(await ok(await preview("teamspace", teamspace))).toMatchObject({
      tasks: 0,
      pages: 2,
      files: 1,
      entries: 0,
    });
    const linked = await read([links]);
    await comesBackAsItWas(
      "teamspace",
      teamspace,
      [
        `${path}/pages`,
        `${path}/files`,
        ...[page, sub].flatMap(({ id }) => [
          `/pages/${id}`,
          `/pages/${id}/content?format=json`,
        ]),
        `/pages/${page.id}/links`,
      ],
      async () => {
        for (const who of ["manager", "plain"] as const) {
          expect(await get(links, who), who).toMatchObject({
            data: [],
            hidden: 0,
          });
        }
      },
    );
    expect(await read([links])).toEqual(linked);
    expect(await read([links], "plain")).toEqual(outside);
  });
});

describe("a base", () => {
  const table = async (base: string, name: string) => {
    const { id } = await post(`/bases/${base}/tables`, { name });
    const path = `/bases/${base}/tables/${id}`;
    const { data } = await get<{ data: Item[] }>(`${path}/fields`);
    return { id, path, name: data[0]!.id };
  };
  type Table = Awaited<ReturnType<typeof table>>;
  const field = (at: Table, body: object) =>
    post<Item>(`${at.path}/fields`, body);
  const entry = (at: Table, title: string, values: object = {}) =>
    post<Item>(`${at.path}/entries`, {
      values: { [at.name]: title, ...values },
    });

  it("comes back with its tables, entries and links in all directions", async () => {
    const base = await place("base", "Kunden", "member");
    const other = await place("base", "Verträge", "member");
    const project = await place("project", "Verknüpft", "member");
    const customers = await table(base, "Kunden");
    const contacts = await table(base, "Kontakte");
    const contracts = await table(other, "Verträge");

    const task = await newTask(project, "Verknüpfte Aufgabe");
    const page = await newPage("project", project, "Verknüpfte Seite");
    const within = await field(customers, {
      name: "Kontakte",
      type: "link",
      link: {
        kind: "entry",
        tableId: contacts.id,
        otherSide: { name: "Kunde", multiple: false },
      },
    });
    const outward = await field(contracts, {
      name: "Kunden",
      type: "link",
      link: {
        kind: "entry",
        tableId: customers.id,
        otherSide: { name: "Verträge" },
      },
    });
    const amount = await field(customers, { name: "Umsatz", type: "number" });
    const [total, number] = [
      await field(contracts, {
        name: "Summe",
        type: "lookup",
        lookup: {
          linkFieldId: outward.id,
          aggregation: "sum",
          fieldId: amount.id,
        },
      }),
      await field(contracts, {
        name: "Anzahl",
        type: "lookup",
        lookup: { linkFieldId: outward.id, aggregation: "count" },
      }),
    ];
    const toTask = await field(customers, {
      name: "Aufgaben",
      type: "link",
      link: { kind: "task" },
    });
    const toPage = await field(customers, {
      name: "Seiten",
      type: "link",
      link: { kind: "page" },
    });
    const toProject = await field(customers, {
      name: "Projekte",
      type: "link",
      link: { kind: "project" },
    });

    const contact = await entry(contacts, "Kontakt");
    const [one, two] = [
      await entry(customers, "Kunde eins", {
        [within.id]: [contact.id],
        [amount.id]: 40,
        [toTask.id]: [task.id],
        [toPage.id]: [page.id],
        [toProject.id]: [project],
      }),
      await entry(customers, "Kunde zwei", { [amount.id]: 2 }),
    ];
    const contract = await entry(contracts, "Vertrag", {
      [outward.id]: [one.id, two.id],
    });

    const app = await post<Item>(`/bases/${base}/apps`, {
      name: "Kundenkartei",
    });
    await post(`/bases/${base}/apps`, { name: "In Arbeit" });
    await ok(
      await call("POST", `/bases/${base}/apps/${app.id}/publish`, "manager", {
        version: 1,
      }),
    );
    admin(`INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, user_id, level)
  VALUES (gen_random_uuid(), '${ws.own}', '${base}', '${app.id}', '${ids.member}', 'edit');`);

    expect(await ok(await preview("base", base))).toMatchObject({
      tasks: 0,
      pages: 0,
      files: 0,
      boards: 0,
      tables: 2,
      entries: 3,
    });
    const outside = [
      `${contracts.path}/entries/${contract.id}`,
      `/tasks/${task.id}/base-entries`,
      `/pages/${page.id}/base-entries`,
      `/projects/${project}/base-entries`,
    ];
    const seen = await read(outside);
    expect(seen[outside[0]!]).toMatchObject({
      values: {
        [outward.id]: [one.id, two.id],
        [total.id]: 42,
        [number.id]: 2,
      },
    });
    // Somebody who sees the other base alone knows only how much there is.
    sql(
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
       SELECT '${other}', '${ws.own}', 'base', '${ids.plain}', role_id FROM app.place_member
        WHERE place_id = '${other}' AND user_id = '${ids.member}'`,
    );
    const hidden = await read([outside[0]!], "plain");
    expect(hidden[outside[0]!]).toMatchObject({
      links: { [outward.id]: { targets: [], hidden: 2 } },
    });

    await comesBackAsItWas(
      "base",
      base,
      [
        `/bases/${base}/tables?fields=id,name,entryCount,version`,
        `/bases/${base}/members`,
        `/bases/${base}/apps`,
        `/bases/${base}/apps/${app.id}/published`,
        `/apps/${app.id}`,
        ...[customers, contacts].flatMap(({ path }) => [
          `${path}/fields?fields=id,name,type,link,lookup,version`,
          `${path}/entries?limit=100`,
        ]),
        `${customers.path}/entries/${one.id}`,
        `${customers.path}/entries/${two.id}`,
        `${contacts.path}/entries/${contact.id}`,
      ],
      async () => {
        for (const who of ["manager", "plain"] as const) {
          const left = await get<Item & { values: Record<string, unknown> }>(
            outside[0]!,
            who,
          );
          expect(left.values[contracts.name]).toBe("Vertrag");
          expect(left.values[outward.id], who).toBeUndefined();
          expect(left.values[total.id], who).toBeUndefined();
          expect(left.values[number.id], who).toBe(0);
          expect(JSON.stringify(left), who).not.toMatch(/"hidden":[1-9]/);
        }
        for (const path of outside.slice(1)) {
          expect(await get(path), path).toMatchObject({ data: [], hidden: 0 });
        }
        // The links are still there: the field cannot take one alone as long as there are two.
        const { version } = await get(`${contracts.path}/fields/${outward.id}`);
        await refusal(
          await call(
            "PATCH",
            `${contracts.path}/fields/${outward.id}`,
            "manager",
            { version, link: { multiple: false } },
          ),
          409,
          "several_links",
        );
      },
    );
    expect(await read(outside)).toEqual(seen);
    expect(await read([outside[0]!], "plain")).toEqual(hidden);

    // A change of the entry meanwhile leaves them alone as well.
    await ok(await remove("base", base));
    const { version } = await get(outside[0]!);
    await ok(
      await call("PATCH", outside[0]!, "manager", {
        version,
        values: { [contracts.name]: "Geändert" },
      }),
    );
    await ok(await restore("base", base));
    expect(await get(outside[0]!)).toMatchObject({
      name: "Geändert",
      values: {
        [outward.id]: [one.id, two.id],
        [total.id]: 42,
        [number.id]: 2,
      },
    });
  });

  it("links to a deleted project and what is in it as if they were not", async () => {
    const base = await place("base", "Verknüpft Aufgaben");
    const goes = await place("project", "Ziele");
    const stays = await place("project", "Auch Ziele");
    const at = await table(base, "T");
    const [task, shared, page] = [
      await newTask(goes, "Geht mit"),
      await newTask(goes, "Bleibt daneben"),
      await newPage("project", goes, "Geht mit"),
    ];
    await share(shared, stays);
    const link = async (kind: string) =>
      (await field(at, { name: kind, type: "link", link: { kind } })).id;
    const [tasks, pages, projects] = [
      await link("task"),
      await link("page"),
      await link("project"),
    ];
    const made = await entry(at, "E", {
      [tasks]: [task.id, shared.id],
      [pages]: [page.id],
      [projects]: [goes, stays],
    });
    const path = `${at.path}/entries/${made.id}`;
    const before = await read([path]);
    await ok(await remove("project", goes));
    const left = await get<
      Item & {
        values: Record<string, unknown>;
        links: Record<string, { hidden: number }>;
      }
    >(path);
    expect(left.values[tasks]).toEqual([shared.id]);
    expect(left.values[pages]).toBeUndefined();
    expect(left.values[projects]).toEqual([stays]);
    expect(Object.values(left.links).map(({ hidden }) => hidden)).toEqual([
      0, 0,
    ]);
    await ok(await restore("project", goes));
    expect(await read([path])).toEqual(before);
  });
});

it("nothing of a deleted place is found or listed anywhere", async () => {
  const project = await place("project", "Unauffindbar", "member");
  const task = await newTask(project, "Zugewiesen", { assignee: ids.member });
  const lists = [
    `/workspaces/${ws.own}/tasks?limit=100`,
    `/workspaces/${ws.own}/tasks?limit=100&assignee=${ids.member}`,
    `/workspaces/${ws.own}/projects?limit=100`,
    `/notifications?limit=100`,
  ];
  const named = async (path: string, who: Who) => {
    const text = JSON.stringify(await get<unknown>(path, who));
    return [project, task.id].some((id) => text.includes(id));
  };
  // The worker writes the notification about the assignment.
  await waitFor(
    () => named("/notifications?limit=100", "member"),
    Boolean,
    30_000,
    300,
  );
  for (const path of lists)
    expect(await named(path, "member"), path).toBe(true);
  await ok(await remove("project", project));
  for (const path of lists) {
    for (const who of ["member", "memberAgent", "owner"] as const) {
      expect(await named(path, who), `${who} ${path}`).toBe(false);
    }
  }
  // Neither is it named as left out.
  expect(
    acting(
      "owner",
      `SELECT projects + teamspaces FROM app.places_left_out('${ws.own}');`,
    ),
  ).toBe("0");
  await ok(await restore("project", project));
  for (const path of lists)
    expect(await named(path, "member"), path).toBe(true);
});

it("a share reaches nothing in a deleted place, and does again when it is back", async () => {
  const teamspace = await place("teamspace", "Geteilt");
  const page = await newPage("teamspace", teamspace, "Für Gäste");
  admin(`INSERT INTO app.page_share (id, workspace_id, place_id, page_id, user_id, role_id)
VALUES (gen_random_uuid(), '${ws.own}', '${teamspace}', '${page.id}', '${ids.plain}', ${role("project_editor")});`);
  const reached = () =>
    acting(
      "plain",
      `SELECT count(*) FROM app.shared_pages('project.view') UNION ALL SELECT count(*) FROM app.shared_pages('project.edit');`,
    );
  expect(reached()).toBe("1\n1");
  await ok(await remove("teamspace", teamspace));
  expect(reached()).toBe("0\n0");
  await ok(await restore("teamspace", teamspace));
  expect(reached()).toBe("1\n1");
});
