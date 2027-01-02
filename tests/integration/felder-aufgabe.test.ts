import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addTaskField, getProjectFields, type FieldType } from "@/lib/fields";
import { changeTask } from "@/lib/tasks";
import {
  actor,
  admin,
  role,
  setRole,
  setUp,
  sql,
  team,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";

// Own fields that are added from a task: the manager takes one over or makes one, in one step.
vi.mock("@/lib/db", async () => import("./psql-db"));

const second = randomUUID();
const hidden = randomUUID();
const shared = randomUUID();
const archived = randomUUID();
const foreign = randomUUID();

beforeAll(() => {
  setUp();
  setRole("member", "project_manager", team.project);
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${second}', '${ws.own}', 'Zweites'), ('${hidden}', '${ws.own}', 'Verborgen');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, p.workspace_id, p.kind, '${actor("member").accountId}', ${role("project_manager")} FROM app.place p WHERE p.id = '${second}';
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${team.task}', '${second}', '${ws.own}');
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type, archived) VALUES
  ('${shared}', '${ws.own}', NULL, 'Kunde', 'text', false),
  ('${archived}', '${ws.own}', NULL, 'Alt', 'text', true),
  ('${foreign}', '${ws.own}', '${hidden}', 'Fremd', 'text', false);`);
});
afterAll(tearDown);

const add = (
  who: "member" | "colleague",
  input: Parameters<typeof addTaskField>[3],
  project = team.project,
  task = team.task,
) => addTaskField(actor(who), project, task, input);
const created = (name: string, type: FieldType = "text") => ({ name, type });
const bound = async (project: string) =>
  (await getProjectFields(actor("member"), project, "task")).map(
    ({ name, own, required, alwaysShown }) => ({
      name,
      own,
      required,
      alwaysShown,
    }),
  );
const count = () =>
  sql(
    "SELECT (SELECT count(*) FROM app.field_definition) || '/' || (SELECT count(*) FROM app.project_field)",
  );
const versionOf = () =>
  Number(sql(`SELECT version FROM app.task WHERE id = '${team.task}'`));

describe("a field added at a task", () => {
  it("is refused to whoever only edits the task, and nothing is written", async () => {
    const before = count();
    for (const input of [created("Nein"), { fieldId: shared }]) {
      expect(await add("colleague", input)).toEqual({ status: "forbidden" });
    }
    expect(count()).toBe(before);
  });

  it("is created for the chosen project and can be filled at once", async () => {
    const result = await add("member", created("Aufwand", "number"), second);
    if (result.status !== "added") throw new Error(result.status);
    expect(await bound(second)).toEqual([
      { name: "Aufwand", own: true, required: false, alwaysShown: false },
    ]);
    expect(await bound(team.project)).toEqual([]);
    const changed = await changeTask(actor("member"), team.task, {
      version: versionOf(),
      customFields: { [result.fieldId]: 3 },
    });
    expect(changed.status).toBe("changed");
  });

  it("is created with its options", async () => {
    const result = await add("member", {
      name: "Stufe",
      type: "single_select",
      options: ["Eins", " ", "Zwei", "Eins"],
    });
    if (result.status !== "added") throw new Error(result.status);
    expect(
      sql(
        `SELECT string_agg(name, ',' ORDER BY position) FROM app.field_option WHERE definition_id = '${result.fieldId}'`,
      ),
    ).toBe("Eins,Zwei");
  });

  it("is created with options that name color and icon, or neither", async () => {
    const result = await add("member", {
      name: "Bereich",
      type: "multi_select",
      options: [
        { name: "Garten", color: "teal", icon: "wine" },
        "Haus",
        { name: "Haus", icon: "rocket" },
        { name: "Hof", icon: null },
        { name: "  " },
      ],
    });
    if (result.status !== "added") throw new Error(result.status);
    expect(
      sql(
        `SELECT string_agg(name || ':' || color || ':' || COALESCE(icon, '-'), ',' ORDER BY position)
           FROM app.field_option WHERE definition_id = '${result.fieldId}'`,
      ),
    ).toBe("Garten:teal:wine,Haus:orange:-,Hof:yellow:-");
  });

  it("is refused with an icon that is none, without a trace", async () => {
    const before = count();
    expect(
      await add("member", {
        name: "X",
        type: "single_select",
        options: [{ name: "A" }, { name: "B", icon: "no-such-icon" }],
      }),
    ).toEqual({ status: "invalid_icon" });
    expect(count()).toBe(before);
  });

  it("is taken over from the workspace, once", async () => {
    expect(await add("member", { fieldId: shared })).toEqual({
      status: "added",
      fieldId: shared,
    });
    expect(await add("member", { fieldId: shared })).toEqual({
      status: "already_bound",
    });
  });

  it("is refused for what does not belong together, without a trace", async () => {
    const before = count();
    expect(await add("member", { fieldId: archived })).toEqual({
      status: "archived",
    });
    expect(await add("member", { fieldId: foreign })).toEqual({
      status: "invalid_field",
    });
    expect(
      await add("member", created("X"), team.project, randomUUID()),
    ).toEqual({ status: "not_found" });
    expect(await add("member", created("X"), hidden)).toEqual({
      status: "not_found",
    });
    expect(await add("member", created("  "))).toEqual({
      status: "invalid_name",
    });
    expect(
      await add("member", { name: "X", type: "multi_select", options: [] }),
    ).toEqual({ status: "invalid_options" });
    expect(count()).toBe(before);
  });
});
