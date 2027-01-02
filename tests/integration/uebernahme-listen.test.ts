import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  admin,
  call,
  ok,
  setUp,
  sql,
  tearDown,
  ws,
  type Doc,
} from "./persoenlicher-bereich-daten";
import {
  entry,
  give,
  newProject,
  newTask,
  share,
  withOwnLists,
  type Lists,
} from "./status-lists-data";
import { waitFor } from "./stack";

// Imports into a project with lists of its own, and onto tasks whose lists are those of another project.

let target: string;
let home: string;
let targetLists: Lists;
let homeLists: Lists;

beforeAll(() => {
  setUp();
  target = newProject("Ziel", { member: "project_manager" });
  home = newProject("Herkunft", { member: "project_manager" });
  targetLists = withOwnLists(target);
  homeLists = withOwnLists(home);
  // Only the list of the target has these.
  admin(`INSERT INTO app.task_status (workspace_id, list_id, name, position, category)
  VALUES ('${ws.own}', '${targetLists.status}', 'Recherche', 105, 'open');
INSERT INTO app.task_type (workspace_id, list_id, name, position)
  VALUES ('${ws.own}', '${targetLists.type}', 'Studie', 105);`);
});
afterAll(tearDown);

type Ref = { id: string; version: number; status: string };
type Item = {
  id: string;
  outcome: string;
  changes: { field: string; newValue: unknown }[];
};

const read = (id: string) => ok<Ref>(call("member", "GET", `/imports/${id}`));
const settled = (id: string, status: string) =>
  waitFor(
    async () =>
      sql(`SELECT status FROM app.task_import WHERE id = '${id}'`) !== status,
    Boolean,
    90_000,
  );

async function preview(source: string, tasks: object[]) {
  const created = await ok<Ref>(
    call("member", "POST", `/projects/${target}/imports`, {
      formatVersion: 1,
      source,
      tasks,
    }),
    201,
  );
  await ok(
    call("member", "POST", `/imports/${created.id}/preview`, undefined, {
      "If-Match": `"${created.version}"`,
    }),
  );
  await settled(created.id, "previewing");
  const state = await read(created.id);
  expect(state.status).toBe("previewed");
  const { data } = await ok<{ data: Item[] }>(
    call(
      "member",
      "GET",
      `/imports/${created.id}/preview?limit=100&fields=id,outcome,changes`,
    ),
  );
  return { state, items: Object.fromEntries(data.map((i) => [i.id, i])) };
}
async function execute({ id, version }: Ref) {
  await ok(
    call(
      "member",
      "POST",
      `/imports/${id}/execution`,
      { overwrite: "different" },
      { "If-Match": `"${version}"` },
    ),
  );
  await settled(id, "executing");
  expect((await read(id)).status).toBe("executed");
}
const namesOf = (task: string) =>
  sql(`SELECT concat_ws('|', s.name, y.name, s.list_id) FROM app.task t
  JOIN app.task_status s ON s.id = t.status_id LEFT JOIN app.task_type y ON y.id = t.type_id WHERE t.id = '${task}'`);
const imported = (source: string, id: string) =>
  sql(
    `SELECT task_id FROM app.task_origin WHERE project_id = '${target}' AND source = '${source}' AND origin_id = '${id}'`,
  );
/** A task that the import knows and whose lists are those of the other project. */
async function known(source: string, id: string): Promise<Doc> {
  const task = await newTask(home);
  give(task, homeLists, "Idee", "Fehler");
  await share(task, target);
  admin(`INSERT INTO app.task_origin (workspace_id, project_id, source, origin_id, task_id)
  VALUES ('${ws.own}', '${target}', '${source}', '${id}', '${task.id}');`);
  return task;
}

describe("an import into a project with its own lists", () => {
  it("gives new tasks only statuses and types of these", async () => {
    const source = `neu-${randomUUID()}`;
    const { state } = await preview(source, [
      { id: "named", title: "A", status: "Recherche", type: "Studie" },
      // Names of the first list of the workspace, which this project does not use.
      { id: "foreign", title: "B", status: "Offen", type: "Aufgabe" },
    ]);
    await execute(state);
    expect(namesOf(imported(source, "named"))).toBe(
      `Recherche|Studie|${targetLists.status}`,
    );
    expect(namesOf(imported(source, "foreign"))).toBe(
      `Idee|${targetLists.status}`,
    );
  });

  it("translates into the lists of a task that is there, without naming a difference again", async () => {
    const source = `da-${randomUUID()}`;
    const kept = await known(source, "kept");
    const moved = await known(source, "moved");
    const tasks = [
      // No status of that name there: the first open one, which it has. No such type: it keeps its own.
      { id: "kept", title: "Aufgabe", status: "Recherche", type: "Studie" },
      { id: "moved", title: "Aufgabe", status: "Live", type: "Kampagne" },
    ];
    const before = await preview(source, tasks);
    expect(before.items.kept).toMatchObject({ outcome: "same", changes: [] });
    expect(before.items.moved!.changes).toMatchObject([
      {
        field: "status",
        newValue: entry("status", homeLists.status, "Live"),
      },
      {
        field: "type",
        newValue: entry("type", homeLists.type, "Kampagne"),
      },
    ]);
    await execute(before.state);
    expect(namesOf(kept.id)).toBe(`Idee|Fehler|${homeLists.status}`);
    expect(namesOf(moved.id)).toBe(`Live|Kampagne|${homeLists.status}`);

    const again = await preview(source, tasks);
    expect(again.items.kept).toMatchObject({ outcome: "same" });
    expect(again.items.moved).toMatchObject({ outcome: "same" });
  });
});
