import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import {
  admin,
  call,
  setUp,
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  entry,
  first,
  give,
  newProject,
  newTask,
  share,
  withOwnLists,
  type Lists,
} from "./status-lists-data";

// Statuses and types of several lists in the exports. The colleague sees the open project only, the member both.

let open: string;
let secret: string;
let openLists: Lists;
let secretLists: Lists;
/** Created in the hidden project and shared with the open one, so the lists of the hidden one apply. */
let shared: Doc;

beforeAll(async () => {
  setUp();
  open = newProject("Offen");
  secret = newProject("Verborgenes Projekt", { member: "project_manager" });
  openLists = withOwnLists(open);
  secretLists = withOwnLists(secret);
  admin(`UPDATE app.status_list SET name = 'Verborgene Liste' WHERE id = '${secretLists.status}';
UPDATE app.type_list SET name = 'Verborgene Typen' WHERE id = '${secretLists.type}';`);
  shared = await newTask(secret);
  await share(shared, open);
  give(shared, secretLists, "Idee", "Kampagne");
  const done = await newTask(open);
  give(done, openLists, "Erledigt", "Fehler");
  admin(
    `UPDATE app.task_status SET active = false WHERE id = '${entry("status", openLists.status, "Erledigt")}';`,
  );
});
afterAll(tearDown);

type Exported = z.infer<typeof workspaceExportSchema>;
async function exported(who: Name) {
  const response = await call(who, "GET", `/workspaces/${ws.own}/export`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  const raw = JSON.parse(text) as Exported;
  expect(workspaceExportSchema.parse(raw)).toEqual(raw);
  return { text, ...raw };
}
const byId = <T extends { id?: unknown }>(entries: T[], id: string) =>
  entries.find((found) => found.id === id);

describe("the export with several lists", () => {
  it("has the lists of the account, the entries with theirs and both lists of each project", async () => {
    const all = await exported("member");
    expect(byId(all.entryLists.statuses, secretLists.status)).toEqual({
      id: secretLists.status,
      name: "Verborgene Liste",
      projectId: secret,
    });
    expect(byId(all.entryLists["task-types"], first().type)).toMatchObject({
      projectId: null,
    });
    expect(byId(all.projects, open)).toMatchObject({
      statusListId: openLists.status,
      typeListId: openLists.type,
    });
    expect(
      byId(
        all.catalogs.statuses,
        entry("status", openLists.status, "Erledigt"),
      ),
    ).toMatchObject({ listId: openLists.status, active: false });
  });

  it("has the entry of a hidden list at a task, and nothing of the list or its project", async () => {
    const seen = await exported("colleague");
    const status = entry("status", secretLists.status, "Idee");
    const type = entry("type", secretLists.type, "Kampagne");
    expect(byId(seen.tasks, shared.id)).toMatchObject({ status, type });
    expect(byId(seen.catalogs.statuses, status)).toMatchObject({
      name: "Idee",
      listId: secretLists.status,
    });
    expect(byId(seen.catalogs["task-types"], type)).toMatchObject({
      name: "Kampagne",
    });
    expect(byId(seen.entryLists.statuses, secretLists.status)).toBeUndefined();
    expect(
      byId(seen.entryLists["task-types"], secretLists.type),
    ).toBeUndefined();
    expect(seen.text).not.toContain(secret);
    expect(seen.text).not.toMatch(/Verborgen/);
  });

  it("names status and type of each task in the CSV from its own list", async () => {
    const response = await call(
      "colleague",
      "GET",
      `/projects/${open}/export/tasks`,
    );
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(text).toMatch(/"Idee"[;,]"Kampagne"/);
    expect(text).toMatch(/"Erledigt"[;,]"Fehler"/);
    expect(text).not.toMatch(/Verborgene (Liste|Typen)|Verborgenes Projekt/);
  });
});
