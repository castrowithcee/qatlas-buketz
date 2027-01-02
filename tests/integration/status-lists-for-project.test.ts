import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  editForProject,
  type ProjectEdit,
} from "@/lib/catalogs/edit-for-project";
import { getTaskLists } from "@/lib/tasks";
import {
  actor,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  assign,
  both,
  entry,
  first,
  give,
  leave,
  newLists,
  newProject,
  newTask,
  share,
  usedBy,
  withOwnLists,
} from "./status-lists-data";
import { baseUrl } from "./stack";

// What an open task asks about its lists, and changing an entry of a shared list for one project alone. The member
// manages the projects here and the colleague edits them. The lists hold Idee, Live (of the checkbox), Erledigt and
// Verworfen, and Kampagne and Fehler.

vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
});
afterAll(tearDown);

/** Two projects with the same lists of the workspace. */
function twoProjects() {
  const shared = newLists();
  const [project, other] = [newProject("Hier"), newProject("Daneben")];
  assign(project, shared);
  assign(other, shared);
  return { shared, project, other };
}
const review: ProjectEdit = {
  add: { catalog: "statuses", name: "Review", category: "open" },
};
const edit = (
  n: Name,
  project: string,
  listId: string,
  what: ProjectEdit,
  taskId?: string,
) =>
  editForProject(actor(n), project, "statuses", {
    ...{ listId, taskId, edit: what },
  });
/** The entries of a list in their order, with a mark for those that are off. */
const entriesOf = (list: string, kind: "status" | "type" = "status") =>
  sql(`SELECT string_agg(name || CASE WHEN active THEN '' ELSE '-' END, ',' ORDER BY position)
         FROM app.task_${kind} WHERE list_id = '${list}'`);
const listOf = (project: string) => usedBy(project).split(" ")[0]!;
const ownLists = (project: string) =>
  sql(`SELECT count(*) FROM app.status_list WHERE project_id = '${project}'`);

describe("changing a list of several projects for one of them", () => {
  it("adds to a copy that the project uses from then on", async () => {
    const { shared, project, other } = twoProjects();
    const task = await newTask(project);
    give(task, shared, "Live", "Fehler");
    const result = await edit(
      "member",
      project,
      shared.status,
      review,
      task.id,
    );
    const own = listOf(project);
    expect(own).not.toBe(shared.status);
    expect(result).toMatchObject({
      status: "created",
      entry: { name: "Review", category: "open", listId: own },
    });
    expect(entriesOf(own)).toBe("Idee,Live,Erledigt,Verworfen,Review");
    expect(
      sql(
        `SELECT s.name || ' ' || s.list_id FROM app.task t JOIN app.task_status s ON s.id = t.status_id WHERE t.id = '${task.id}'`,
      ),
    ).toBe(`Live ${own}`);
    // The others stay as they are, and so do the types.
    expect(entriesOf(shared.status)).toBe("Idee,Live,Erledigt,Verworfen");
    expect(usedBy(other)).toBe(both(shared));
    expect(usedBy(project)).toBe(`${own} ${shared.type}`);
  });

  it("changes and moves the copies of the entries that are named", async () => {
    const { shared, project } = twoProjects();
    const [idea, done] = ["Idee", "Erledigt"].map((name) =>
      entry("status", shared.status, name),
    );
    expect(
      await edit("member", project, shared.status, {
        entryId: idea!,
        change: { version: 1, name: "Einfall", color: "pink", after: done },
      }),
    ).toMatchObject({ status: "changed", entry: { name: "Einfall" } });
    expect(entriesOf(listOf(project))).toBe("Live,Erledigt,Einfall,Verworfen");
    expect(entriesOf(shared.status)).toBe("Idee,Live,Erledigt,Verworfen");

    const types = newProject("Nur Typen");
    assign(types, shared);
    expect(
      await editForProject(actor("member"), types, "task-types", {
        listId: shared.type,
        edit: {
          entryId: entry("type", shared.type, "Kampagne"),
          change: { version: 1, active: false },
        },
      }),
    ).toMatchObject({ status: "changed", entry: { active: false } });
    const [statuses, own] = usedBy(types).split(" ");
    expect(statuses).toBe(shared.status);
    expect(entriesOf(own!, "type")).toBe("Kampagne-,Fehler");
    expect(entriesOf(shared.type, "type")).toBe("Kampagne,Fehler");
  });

  it("leaves no list behind when the change is refused", async () => {
    const { shared, project } = twoProjects();
    const at = (name: string) => entry("status", shared.status, name);
    for (const [what, status] of [
      [{ add: { ...review.add, name: " " } }, "invalid_name"],
      [
        { entryId: at("Live"), change: { version: 1, active: false } },
        "default_done",
      ],
      [
        { entryId: at("Idee"), change: { version: 1, active: false } },
        "last_open",
      ],
      [
        { entryId: at("Idee"), change: { version: 1, after: randomUUID() } },
        "invalid_after",
      ],
      [
        { entryId: at("Idee"), change: { version: 2, name: "X" } },
        "version_conflict",
      ],
      [
        {
          entryId: entry("status", first().status, "Offen"),
          change: { version: 1, name: "X" },
        },
        "not_found",
      ],
    ] as [ProjectEdit, string][]) {
      expect(
        (await edit("member", project, shared.status, what)).status,
        status,
      ).toBe(status);
    }
    expect(usedBy(project)).toBe(both(shared));
    expect(ownLists(project)).toBe("0");
  });

  it("is up to whoever manages the project, and only for the list it uses", async () => {
    const { shared, project } = twoProjects();
    for (const [n, status] of [
      ["colleague", "forbidden"],
      // Its right to the lists of the workspace is none in the project.
      ["admin", "not_found"],
      ["guest", "not_found"],
      ["outsider", "not_found"],
    ] as const) {
      expect((await edit(n, project, shared.status, review)).status, n).toBe(
        status,
      );
    }
    for (const list of [first().status, newLists(null, ws.other).status, "x"]) {
      expect((await edit("member", project, list, review)).status).toBe(
        "other_list",
      );
    }
    expect(usedBy(project)).toBe(both(shared));

    const own = withOwnLists(project);
    expect((await edit("member", project, own.status, review)).status).toBe(
      "other_list",
    );
    expect(ownLists(project)).toBe("1");
  });

  it("is refused at a task that another project decides for", async () => {
    const { shared, project, other } = twoProjects();
    const task = await newTask(other);
    await share(task, project);
    expect(
      (await edit("member", project, shared.status, review, task.id)).status,
    ).toBe("not_at_task");
    expect(ownLists(project)).toBe("0");
    expect(
      (await edit("member", other, shared.status, review, task.id)).status,
    ).toBe("created");
  });
});

describe("what an open task tells of its lists", () => {
  it("names the project they are from to whoever manages it", async () => {
    const { shared, project, other } = twoProjects();
    const task = await newTask(project);
    await share(task, other);
    const its = {
      status: { id: shared.status, isOwn: false },
      type: { id: shared.type, isOwn: false },
    };
    expect(await getTaskLists(actor("member"), task.id)).toEqual({
      ...its,
      manages: { id: project, name: "Hier" },
    });
    expect(await getTaskLists(actor("colleague"), task.id)).toEqual({
      ...its,
      manages: null,
    });
    expect(await getTaskLists(actor("guest"), task.id)).toBeNull();

    // Where it was created is no longer among them.
    await leave(task, project);
    expect(
      (await getTaskLists(actor("member"), task.id))?.manages,
    ).toMatchObject({ id: other });

    const own = withOwnLists(other);
    expect(await getTaskLists(actor("member"), task.id)).toEqual({
      status: { id: own.status, isOwn: true },
      type: { id: own.type, isOwn: true },
      manages: { id: other, name: "Daneben" },
    });
  });

  it("does not take a project for the one of a hidden list", async () => {
    const managers = {
      member: "project_manager",
      colleague: "project_manager",
    };
    const hidden = newProject("Verborgen", { member: "project_manager" });
    const seen = newProject("Sichtbar", managers);
    const task = await newTask(hidden);
    await share(task, seen);
    for (const own of [false, true]) {
      const lists = own ? withOwnLists(hidden) : first();
      expect(await getTaskLists(actor("colleague"), task.id)).toEqual({
        status: { id: lists.status, isOwn: own },
        type: { id: lists.type, isOwn: own },
        manages: null,
      });
      expect((await getTaskLists(actor("member"), task.id))?.manages?.id).toBe(
        hidden,
      );
    }
  });
});
