import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { currentActor } from "@/app/(app)/own-workspaces";
import {
  loadContents,
  restoreContents,
} from "@/app/(app)/workspaces/[id]/protokoll/actions";
import { CONTENTS_PER_PAGE } from "@/app/(app)/workspaces/[id]/protokoll/data";
import { deleteTask, restoreTask } from "@/lib/tasks";
import {
  admin,
  enter,
  ids,
  newPlace,
  remove,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./ort-loeschen-daten";

// Restoring from the audit log of a workspace. The server actions are called directly, against the runtime role
// through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/app/(app)/own-workspaces", () => ({ currentActor: vi.fn() }));

const as = (who: Name) =>
  vi.mocked(currentActor).mockResolvedValue({ accountId: ids[who] });

const version = (id: string) =>
  Number(sql(`SELECT version FROM app.task WHERE id = '${id}'`));
const deleted = (tasks: string[]) =>
  Number(
    sql(
      `SELECT count(*) FROM app.task WHERE deleted_at IS NOT NULL AND id IN (${tasks.map((id) => `'${id}'`).join(",")})`,
    ),
  );

/** A project of its own, so that its deletions make a line of their own, with tasks that the owner deleted. */
async function discarded(count: number) {
  const { id: project } = await newPlace("project", `Ort ${randomUUID()}`);
  enter("project", project, "owner", "manager");
  enter("project", project, "admin", "viewer");
  const tasks = Array.from({ length: count }, () => randomUUID());
  for (const [index, id] of tasks.entries()) {
    admin(`BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${id}', '${ws.own}', 'Aufgabe ${index}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1);
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project}', '${ws.own}');
COMMIT;`);
    expect(
      await deleteTask({ accountId: ids.owner }, id, version(id)),
    ).toMatchObject({ status: "deleted" });
  }
  const line = sql(
    `SELECT e.line_id FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
      WHERE i.object_id = '${tasks[0]}' LIMIT 1`,
  );
  return { project, tasks, line };
}

async function states(line: string, who: Name = "owner") {
  as(who);
  const page = await loadContents(ws.own, line, null);
  return page!.items.map(({ trash }) => trash?.state).sort();
}
async function restore(line: string, who: Name = "owner") {
  as(who);
  const outcomes = await restoreContents(ws.own, line, null);
  return outcomes!.map(({ outcome }) => outcome.restored);
}

beforeAll(async () => {
  await setUp();
  secure("owner", "admin", "member", "plain", "stranger", "outsider");
});
afterAll(tearDown);

describe("restoring from the audit log", () => {
  it("brings back all of a line", async () => {
    const { tasks, line } = await discarded(2);
    expect(await states(line)).toEqual(["open", "open"]);
    expect(await restore(line)).toEqual([true, true]);
    expect(deleted(tasks)).toBe(0);
    expect(await states(line)).toEqual(["missing", "missing"]);
    expect(await restore(line)).toEqual([]);
  });

  it("tells what is restored or deleted for good already", async () => {
    const { tasks, line } = await discarded(3);
    const [back, gone, open] = tasks as [string, string, string];
    expect(
      await restoreTask({ accountId: ids.owner }, back, version(back)),
    ).toMatchObject({ status: "restored" });
    admin(`DELETE FROM app.task WHERE id = '${gone}';`);
    expect(await states(line)).toEqual(["gone", "missing", "open"]);
    expect(await restore(line)).toEqual([true]);
    expect(deleted([open])).toBe(0);
  });

  it("restores nothing without the right, even with audit.view", async () => {
    const { tasks, line } = await discarded(2);
    expect(await states(line, "admin")).toEqual(["right", "right"]);
    expect(await restore(line, "admin")).toEqual([]);
    expect(deleted(tasks)).toBe(2);
  });

  it("restores nothing in a deleted place, but the place itself", async () => {
    const { project, tasks, line } = await discarded(1);
    expect((await remove("project", project, "owner")).status).toBe(200);
    expect(await states(line)).toEqual(["place"]);
    expect(await restore(line)).toEqual([]);
    const own = sql(
      `SELECT e.line_id FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
        WHERE i.object_id = '${project}' AND e.action = 'deleted' LIMIT 1`,
    );
    expect(await states(own, "admin")).toEqual(["right"]);
    expect(await restore(own)).toEqual([true]);
    expect(deleted(tasks)).toBe(1);
  });

  it("goes page by page through a long line", async () => {
    const { tasks, line } = await discarded(CONTENTS_PER_PAGE + 2);
    as("owner");
    const first = (await loadContents(ws.own, line, null))!;
    expect(first.items).toHaveLength(CONTENTS_PER_PAGE);
    expect(first.restorable).toBe(true);
    expect(await restore(line)).toHaveLength(CONTENTS_PER_PAGE);
    expect(deleted(tasks)).toBe(2);
    as("owner");
    expect(await restoreContents(ws.own, line, first.next)).toHaveLength(2);
    expect(deleted(tasks)).toBe(0);
    expect((await loadContents(ws.own, line, null))!.restorable).toBe(false);
  });

  it.each<Name>(["member", "plain", "stranger", "outsider"])(
    "gives %s nothing and restores nothing",
    async (who) => {
      const { tasks, line } = await discarded(1);
      as(who);
      expect(await loadContents(ws.own, line, null)).toBeNull();
      expect(await restoreContents(ws.own, line, null)).toBeNull();
      expect(await restoreContents(ws.other, line, null)).toBeNull();
      expect(deleted(tasks)).toBe(1);
    },
  );
});
