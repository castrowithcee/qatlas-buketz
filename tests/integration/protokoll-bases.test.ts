import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createBaseApp,
  deleteBaseApp,
  getBaseApp,
  restoreBaseApp,
} from "@/lib/apps";
import { EMPTY_APP } from "@/lib/apps/format";
import {
  addBaseComment,
  deleteBaseEntries,
  deleteBaseComment,
  getBaseUndo,
  listBaseHistory,
  previewBaseUndo,
  undoBaseHistory,
} from "@/lib/bases";
import {
  acting,
  addEntry,
  addField,
  admin,
  expire,
  got,
  ids,
  manager,
  newBase,
  newTable,
  purge,
  readEntry,
  remove,
  restore,
  send,
  setUp,
  sql,
  tearDown,
  ws,
  type Table,
} from "./bases-papierkorb-daten";
import { lines, loggedBy, type Logged } from "./protokoll-daten";
import { waitFor } from "./stack";

// What the audit log keeps of bases: their tables, fields, entries, comments and apps. The operations run against the
// runtime role through psql-db.ts, the worker is the one of the stack.
vi.mock("@/lib/db", async () => import("./psql-db"));

let base: string;
let table: Table;
beforeAll(async () => {
  setUp();
  base = await newBase("Lager", { editor: "editor" });
  table = await newTable(base, "Waren");
});
afterAll(tearDown);

const told = (fn: () => unknown) => loggedBy(ws.own, fn);
const byManager = (more: Partial<Logged>) =>
  expect.objectContaining({
    ...{ action: "deleted", actor: "person", account: ids.manager },
    ...{ channel: "app", reason: null, final: false, place: base },
    ...more,
  });
const byWorker = (more: Partial<Logged>) =>
  expect.objectContaining({
    ...{ action: "deleted", actor: "system", account: null, channel: "app" },
    ...{ reason: "trash_expired", final: true, place: base },
    ...more,
  });

describe("deleted, restored and gone for good", () => {
  it("an entry by its name", async () => {
    const id = await addEntry(table, { [table.name]: "Schraube" });
    const its = { kind: "base_entry", id, title: "Schraube" };
    let trashed!: Awaited<ReturnType<typeof remove.entry>>;
    expect(
      await told(async () => (trashed = await remove.entry(table, id))),
    ).toEqual([byManager(its)]);
    expect(await told(() => restore.entry(table, trashed))).toEqual([
      byManager({ ...its, action: "restored" }),
    ]);
    await remove.entry(table, id);
    expire("entry", id);
    expect(await told(() => purge(["entry", id]))).toEqual([byWorker(its)]);
  });

  it("a field, and what is in entries is not told with it", async () => {
    const field = await addField(table, { name: "Farbe", type: "text" });
    await addEntry(table, { [table.name]: "Dose", [field.id]: "rot" });
    const its = { kind: "base_field", id: field.id, title: "Farbe" };
    let trashed!: Awaited<ReturnType<typeof remove.field>>;
    expect(
      await told(async () => (trashed = await remove.field(table, field.id))),
    ).toEqual([byManager(its)]);
    expect(await told(() => restore.field(table, trashed))).toEqual([
      byManager({ ...its, action: "restored" }),
    ]);
    await remove.field(table, field.id);
    expire("field", field.id);
    expect(await told(() => purge(["field", field.id]))).toEqual([
      byWorker(its),
    ]);
  });

  it("a table alone, with how many entries it has", async () => {
    const other = await newTable(base, "Kunden");
    const [, gone] = [
      await addEntry(other, { [other.name]: "A" }),
      await addEntry(other, { [other.name]: "B" }),
      await addEntry(other, { [other.name]: "C" }),
    ];
    await remove.entry(other, gone!);
    const its = { kind: "base_table", id: other.id, title: "Kunden" };
    let trashed!: Awaited<ReturnType<typeof remove.table>>;
    expect(
      await told(async () => (trashed = await remove.table(other))),
    ).toEqual([byManager({ ...its, contents: 2 })]);
    expect(await told(() => restore.table(other, trashed))).toEqual([
      byManager({ ...its, action: "restored", contents: 2 }),
    ]);
    await remove.table(other);
    expire("table", other.id);
    // With the one that was in the trash before.
    expect(await told(() => purge(["table", other.id]))).toEqual([
      byWorker({ ...its, contents: 3 }),
    ]);
  });

  it("an app", async () => {
    const app = got(
      await createBaseApp(manager, base, {
        name: "Portal",
        document: EMPTY_APP,
      }),
      "created",
    ).app;
    const its = { kind: "app", id: app.id, title: "Portal" };
    const version = async () =>
      (await getBaseApp(manager, base, app.id))!.management!.version;
    const discard = async () =>
      got(
        await deleteBaseApp(manager, base, app.id, await version()),
        "deleted",
      ).app;
    let trashed!: Awaited<ReturnType<typeof discard>>;
    expect(await told(async () => (trashed = await discard()))).toEqual([
      byManager(its),
    ]);
    expect(
      await told(async () =>
        got(
          await restoreBaseApp(manager, base, app.id, trashed.version),
          "restored",
        ),
      ),
    ).toEqual([byManager({ ...its, action: "restored" })]);
    await discard();
    sql(
      `UPDATE app.base_app SET deleted_at = now() - interval '9999 days' WHERE id = '${app.id}'`,
    );
    expect(
      await told(async () => {
        admin("INSERT INTO app.job (type) VALUES ('bases.purge');");
        await waitFor(
          async () =>
            sql(`SELECT count(*) FROM app.base_app WHERE id = '${app.id}'`),
          (count) => count === "0",
          60_000,
          200,
        );
      }),
    ).toEqual([byWorker(its)]);
  });

  it("a comment by its entry, without its text", async () => {
    const entry = await addEntry(table, { [table.name]: "Besprochen" });
    const at = { baseId: base, tableId: table.id, entryId: entry };
    const { comment } = got(
      await addBaseComment(manager, at, "Vertraulich"),
      "created",
    );
    const logged = await told(async () =>
      got(
        await deleteBaseComment(manager, at, comment.id, comment.version),
        "deleted",
      ),
    );
    expect(logged).toEqual([
      byManager({
        ...{ kind: "entry_comment", id: comment.id },
        ...{ title: "Besprochen", final: true },
      }),
    ]);
    expect(JSON.stringify(logged)).not.toContain("Vertraulich");
  });
});

describe("other ways", () => {
  it("an agent through the API, many entries in one call", async () => {
    const entries: { id: string; version: number }[] = [];
    for (const name of ["Eins", "Zwei", "Drei"]) {
      const id = await addEntry(table, { [table.name]: name });
      entries.push({ id, version: (await readEntry(table, id)).version });
    }
    const path = `/bases/${base}/tables/${table.id}/entries`;
    const logged = await told(async () => {
      const answer = await send("POST", `${path}/delete`, "manager", {
        entries,
      });
      expect(answer.status, await answer.text()).toBe(200);
    });
    expect(logged).toEqual(
      ["Eins", "Zwei", "Drei"].map((title) =>
        byManager({ actor: "token", channel: "api", title }),
      ),
    );
    expect(lines(logged).size).toBe(1);
    expect(
      sql(
        `SELECT objects FROM app.audit_entry WHERE line_id = '${logged[0]!.line}'`,
      ),
    ).toBe("3");
  });

  it("taking the history back deletes what was created and restores what was deleted", async () => {
    const editor = { accountId: ids.editor };
    const taken = await newTable(base, "Zurückgenommen");
    const id = await addEntry(taken, { [taken.name]: "Weg" });
    got(
      await deleteBaseEntries(editor, base, taken.id, [
        { id, version: (await readEntry(taken, id)).version },
      ]),
      "written",
    );
    const [line] = got(
      await listBaseHistory(editor, base, {
        ...{ accountId: ids.editor, limit: 1, after: null },
      }),
      "ok",
    ).items;
    const { state } = got(
      await previewBaseUndo(manager, base, { lineId: line!.id }),
      "ok",
    ).preview;
    const logged = await told(async () => {
      const { undo } = got(
        await undoBaseHistory(manager, base, { lineId: line!.id, state }),
        "ok",
      );
      await waitFor(
        async () =>
          got(await getBaseUndo(manager, base, undo.id), "ok").undo!.status,
        (status) => status === "done",
        60_000,
        200,
      );
    });
    expect(logged).toEqual([
      byManager({ action: "restored", kind: "base_entry", id, title: "Weg" }),
    ]);
  });

  /** Deletes the entry as the runtime role with these settings, which keep it from rules and webhooks. */
  const trashWith = async (name: string, settings: string) => {
    const id = await addEntry(table, { [table.name]: name });
    const { version } = await readEntry(table, id);
    return told(() =>
      expect(
        acting(
          "manager",
          `SELECT ${settings} \\g /dev/null
SELECT count(*) FROM app.trash_base_entries('${table.id}', '[{"id": "${id}", "version": ${version}}]');`,
        ),
      ).not.toContain("ERROR"),
    );
  };

  it("a rule is an actor of its own", async () => {
    const rule = randomUUID();
    expect(
      await trashWith(
        "Durch Regel",
        `set_config('buketz.automation', '${rule}', true)`,
      ),
    ).toEqual([
      byManager({
        ...{ actor: "automation", automation: rule },
        title: "Durch Regel",
      }),
    ]);
  });

  it("an import is told although it is quiet for others", async () => {
    expect(
      await trashWith(
        "Durch Import",
        `set_config('buketz.webhooks', 'off', true), set_config('buketz.operation_kind', 'import', true),
         set_config('buketz.operation', '${randomUUID()}', true)`,
      ),
    ).toEqual([byManager({ title: "Durch Import" })]);
  });

  it("an entry that is taken back while it is created is not told", async () => {
    const logged = await told(() =>
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true) \\g /dev/null
WITH made AS (
  INSERT INTO app.base_entry_with_trash (workspace_id, base_id, table_id, position)
  VALUES ('${ws.own}', '${base}', '${table.id}', 999) RETURNING id)
SELECT id FROM made \\gset
DELETE FROM app.base_entry_with_trash WHERE id = :'id';
COMMIT;`),
    );
    expect(logged).toEqual([]);
  });
});
