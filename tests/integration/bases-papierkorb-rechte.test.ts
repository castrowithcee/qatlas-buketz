import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  deleteBaseEntries,
  deleteBaseEntry,
  deleteBaseField,
  deleteBaseTable,
  findTrashedBaseEntry,
  getBase,
  getBaseEntry,
  getBaseField,
  getBaseTable,
  listBaseFields,
  listBaseTrash,
  previewBaseEntriesDeletion,
  previewBaseFieldDeletion,
  previewBaseTableDeletion,
  restoreBaseEntries,
  restoreBaseEntry,
  restoreBaseField,
  restoreBaseTable,
} from "@/lib/bases";
import { changeCursorAt } from "./change-cursor";
import {
  acting,
  actor,
  addField,
  admin,
  change,
  got,
  manager,
  readEntry,
  remove,
  restore,
  send,
  setUp,
  shop,
  sql,
  tearDown,
  trashOf,
  ws,
  type Name,
} from "./bases-papierkorb-daten";

// Who may delete, restore and look into the trash of a base: by the operations, by the functions of the
// database alone, and over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(setUp);
afterAll(tearDown);

const all = { limit: 100, after: null };
const UNKNOWN = ["plain", "stranger", "outsider"] as const;

describe("the operations", () => {
  it("delete nothing for those who may not", async () => {
    const { orders, amount, first } = await shop();
    const at = [orders.base, orders.id] as const;
    const tries = (n: Name) => ({
      table: () => deleteBaseTable(actor(n), ...at, 1),
      tablePreview: () => previewBaseTableDeletion(actor(n), ...at),
      field: () => deleteBaseField(actor(n), ...at, amount, 1),
      fieldPreview: () => previewBaseFieldDeletion(actor(n), ...at, amount),
      entry: () => deleteBaseEntry(actor(n), ...at, first, 1),
      entries: () =>
        deleteBaseEntries(actor(n), ...at, [{ id: first, version: 1 }]),
      entriesPreview: () =>
        previewBaseEntriesDeletion(actor(n), ...at, [first]),
      list: () => listBaseTrash(actor(n), orders.base, all),
    });
    for (const [name, attempt] of Object.entries(tries("reader"))) {
      expect(await attempt(), name).toEqual({ status: "forbidden" });
    }
    for (const n of UNKNOWN) {
      for (const [name, attempt] of Object.entries(tries(n))) {
        expect(await attempt(), `${n} ${name}`).toEqual({
          status: "not_found",
        });
      }
    }
    // Whoever edits deletes entries, but neither fields nor tables.
    const edits = tries("editor");
    for (const attempt of [
      edits.table,
      edits.tablePreview,
      edits.field,
      edits.fieldPreview,
    ]) {
      expect(await attempt()).toEqual({ status: "forbidden" });
    }
    expect(await trashOf(orders.base)).toEqual([]);
    got(await edits.entriesPreview(), "ok");
    got(await edits.entry(), "deleted");
    expect(await trashOf(orders.base)).toEqual([`entry ${first}`]);
  });

  it("tell of an entry in the trash only who may restore it", async () => {
    const { orders, first, second } = await shop();
    const find = (n: Name, id = first, table = orders.id) =>
      findTrashedBaseEntry(actor(n), orders.base, table, id);
    expect(await find("editor")).toBeNull();
    const { version } = await remove.entry(orders, first);
    for (const n of ["manager", "editor"] as const) {
      expect(await find(n), n).toEqual({ version });
    }
    for (const n of ["reader", ...UNKNOWN] as const) {
      expect(await find(n), n).toBeNull();
    }
    for (const id of [second, randomUUID(), "x"]) {
      expect(await find("editor", id)).toBeNull();
    }
    expect(await find("editor", first, randomUUID())).toBeNull();
    const other = await shop();
    expect(
      await findTrashedBaseEntry(
        actor("editor"),
        other.orders.base,
        orders.id,
        first,
      ),
    ).toBeNull();
  });

  it("restore nothing for those who may not", async () => {
    const { orders, amount, first, second } = await shop();
    const entry = await remove.entry(orders, first);
    const field = await remove.field(orders, amount);
    const { id: extra } = await remove.entry(orders, second);
    const attempt = (n: Name) => ({
      entry: () =>
        restoreBaseEntry(actor(n), orders.base, null, first, entry.version),
      entries: () =>
        restoreBaseEntries(actor(n), orders.base, orders.id, [
          { id: first, version: entry.version },
        ]),
      field: () =>
        restoreBaseField(actor(n), orders.base, null, amount, field.version),
    });
    const refused = async (n: Name, status: string) => {
      for (const [name, run] of Object.entries(attempt(n))) {
        expect(await run(), `${n} ${name}`).toEqual({ status });
      }
    };
    await refused("reader", "forbidden");
    for (const n of UNKNOWN) await refused(n, "not_found");
    expect(await attempt("editor").field()).toEqual({ status: "forbidden" });
    got(await attempt("editor").entry(), "restored");

    const table = await remove.table(orders);
    for (const [n, status] of [
      ["reader", "forbidden"],
      ["editor", "forbidden"],
      ["plain", "not_found"],
      ["stranger", "not_found"],
      ["outsider", "not_found"],
    ] as const) {
      expect(
        await restoreBaseTable(actor(n), orders.base, orders.id, table.version),
        n,
      ).toEqual({ status });
    }
    await restore.table(orders, table);
    expect(await trashOf(orders.base)).toEqual([
      `entry ${extra}`,
      `field ${amount}`,
    ]);
  });

  it("tell nothing of another base that somebody does not see", async () => {
    const { orders, goods, link, back, a, first, second } = await shop();
    const half = actor("half");
    const at = [half, orders.base, orders.id] as const;
    const field = (await getBaseField(...at, link))!;
    // A link has two sides, and both go.
    for (const result of [
      await deleteBaseField(...at, link, field.version),
      await previewBaseFieldDeletion(...at, link),
    ]) {
      expect(result).toEqual({ status: "other_forbidden" });
    }
    // Hidden like unknown.
    for (const id of [back, randomUUID()]) {
      expect(await deleteBaseField(...at, id, 1)).toEqual({
        status: "not_found",
      });
      expect(await previewBaseFieldDeletion(...at, id)).toEqual({
        status: "not_found",
      });
    }
    for (const id of [goods.id, randomUUID()]) {
      expect(await deleteBaseTable(half, orders.base, id, 1)).toEqual({
        status: "not_found",
      });
    }
    for (const id of [a, randomUUID()]) {
      expect(await deleteBaseEntry(...at, id, 1)).toEqual({
        status: "no_entry",
      });
    }
    const preview = got(await previewBaseTableDeletion(...at), "ok");
    expect(preview).toMatchObject({ linkFields: [], hiddenLinkFields: 1 });
    expect(JSON.stringify(preview)).not.toMatch(/Lager|Waren|Nur meine/);

    const gone = await remove.field(orders, link);
    for (const [id, status] of [
      [link, "other_forbidden"],
      [back, "not_found"],
      [randomUUID(), "not_found"],
    ] as const) {
      expect(await restoreBaseField(...at, id, gone.version)).toEqual({
        status,
      });
    }
    // Neither from the other side nor from another base or table.
    for (const [base, table, id] of [
      [goods.base, goods.id, back],
      [goods.base, null, link],
      [orders.base, goods.id, link],
    ] as const) {
      expect(
        await restoreBaseField(manager, base, table, id, gone.version),
      ).toEqual({ status: "not_found" });
    }
    await restore.field(orders, gone);

    // What took the place of a link meanwhile is only counted.
    const place = await addField(goods, {
      name: "Platz",
      type: "link",
      link: {
        kind: "entry",
        tableId: orders.id,
        multiple: false,
        otherSide: { name: "Am Platz", multiple: true },
      },
    });
    got(await change(goods, a, { [place.id]: [first] }), "changed");
    const entry = await remove.entry(orders, first);
    got(await change(goods, a, { [place.id]: [second] }), "changed");
    expect(await restoreBaseEntry(...at, first, entry.version)).toMatchObject({
      status: "restored",
      takenLinks: [],
      hiddenTakenLinks: 1,
    });
  });

  it("change nothing in an archived base", async () => {
    const { orders, amount, first, second } = await shop();
    const entry = await remove.entry(orders, first);
    const at = [manager, orders.base, orders.id] as const;
    admin(
      `UPDATE app.base SET archived_at = now() WHERE id = '${orders.base}';`,
    );
    for (const result of [
      await deleteBaseTable(...at, 1),
      await previewBaseTableDeletion(...at),
      await deleteBaseField(...at, amount, 1),
      await previewBaseFieldDeletion(...at, amount),
      await deleteBaseEntry(...at, second, 1),
      await restoreBaseEntry(...at, first, entry.version),
      await restoreBaseTable(...at, 1),
    ]) {
      expect(result).toEqual({ status: "archived" });
    }
    // What is in the trash can still be looked at.
    expect(await trashOf(orders.base)).toEqual([`entry ${first}`]);
  });
});

describe("the database", () => {
  it("checks the rights in every function and row by itself", async () => {
    const { orders, link, total, first } = await shop();
    await remove.entry(orders, first);
    const open =
      "SELECT set_config('buketz.base_trash', 'on', true) \\g /dev/null\n";
    const found = (n: Name, query: string) =>
      acting(n, `${open}SELECT count(*) > 0 FROM ${query};`);
    for (const query of [
      `app.trashed_base_entries('${orders.id}', ARRAY['${first}']::uuid[])`,
      `app.base_other_side('${link}')`,
      `app.settled_base_formula_fields('${orders.id}', ARRAY['${total}']::uuid[])`,
      `app.base_entry_with_trash WHERE table_id = '${orders.id}'`,
      `app.base_table_with_trash WHERE id = '${orders.id}'`,
      `(SELECT app.base_deletion_effect('${orders.id}', NULL, NULL) AS effect) x WHERE effect IS NOT NULL`,
    ]) {
      expect(found("manager", query), query).toBe("t");
      for (const n of UNKNOWN) expect(found(n, query), query).toBe("f");
    }
    // The setting opens the trash for no more than whoever may restore from it.
    const trashed = `app.base_entry_with_trash WHERE id = '${first}'`;
    expect(found("editor", trashed)).toBe("t");
    expect(found("reader", trashed)).toBe("f");
    expect(acting("manager", `SELECT count(*) FROM ${trashed};`)).toBe("0");

    for (const call of [
      `app.trash_base_table('${orders.id}')`,
      `app.trash_base_field('${link}')`,
      `app.restore_base_table('${orders.id}')`,
      `app.restore_base_field('${link}')`,
      `app.trash_base_entries('${orders.id}', '[]')`,
      `app.restore_base_entries('${orders.id}', '[]')`,
      `app.resettle_base_formulas('${orders.id}', '[]', '{}')`,
    ]) {
      for (const n of ["reader", ...UNKNOWN] as const) {
        expect(acting(n, `SELECT * FROM ${call};`), `${n} ${call}`).toMatch(
          /ERROR: .*(may not|not write)/,
        );
      }
    }
    for (const call of [
      "app.expired_base_trash()",
      `app.begin_base_purge('table', '${orders.id}')`,
      `app.purge_base_entries('${orders.id}', 1)`,
      `app.purge_base_values('${link}', 0, '${link}', 1)`,
      `app.end_base_purge('table', '${orders.id}')`,
    ]) {
      expect(acting("manager", `SELECT * FROM ${call};`), call).toContain(
        "only the worker",
      );
    }
    for (const statement of [
      `SELECT app.settle_base_trash('${ws.own}');`,
      `SELECT app.hold_base_links('${orders.id}');`,
      "UPDATE app.base_table_with_trash SET deleted_at = now();",
      "UPDATE app.base_field_with_trash SET lacks = false;",
      "UPDATE app.base_entry_with_trash SET deleted_at = NULL;",
      "DELETE FROM app.base_entry_with_trash;",
    ]) {
      expect(acting("manager", statement), statement).toContain(
        "permission denied",
      );
    }
    expect(await trashOf(orders.base)).toEqual([`entry ${first}`]);
  });

  it("tells whether an entry is gone, with its table and its base as well", async () => {
    const { orders, goods, first, second, a } = await shop();
    const isGone = (id: string) =>
      sql(`SELECT app.is_base_entry_gone('${id}')`) === "t";
    await remove.entry(orders, first);
    expect([first, second, randomUUID()].map(isGone)).toEqual([
      true,
      false,
      true,
    ]);
    await remove.table(orders);
    expect(isGone(second)).toBe(true);
    expect(isGone(a)).toBe(false);
    sql(`INSERT INTO app.trashed_place (place_id, workspace_id, kind)
  VALUES ('${goods.base}', '${ws.own}', 'base')`);
    expect(isGone(a)).toBe(true);
  });
});

describe("over the API", () => {
  async function ok<T>(answer: Promise<Response>): Promise<T> {
    const response = await answer;
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body as T;
  }
  async function refused(
    answer: Promise<Response>,
    status: number,
    code: string,
  ) {
    const response = await answer;
    const { error } = await response.json();
    expect([response.status, error.code]).toEqual([status, code]);
    return error;
  }
  type Row = Record<string, unknown> & { id: string; version: number };

  it("an agent deletes, looks into the trash and restores", async () => {
    const { orders, amount, first, second, twice } = await shop();
    const path = `/bases/${orders.base}/tables/${orders.id}`;
    const entry = `${path}/entries/${first}`;
    const { version } = await readEntry(orders, first);
    expect(
      await ok(
        send("POST", `${path}/entries/delete/preview`, "manager", {
          ids: [first],
        }),
      ),
    ).toMatchObject({ entryCount: 1, linkCount: 3 });
    await refused(send("DELETE", entry), 400, "invalid_request");
    await refused(
      send("DELETE", entry, "manager", undefined, version + 7),
      409,
      "version_conflict",
    );
    const gone = await ok<Row>(
      send("DELETE", entry, "manager", undefined, version),
    );
    expect(gone).toMatchObject({
      kind: "entry",
      id: first,
      name: "erster",
      table: { id: orders.id, name: "Aufträge" },
      deletedBy: { type: "agent" },
    });
    await refused(send("GET", entry), 404, "not_found");
    const trash = `/bases/${orders.base}/trash`;
    expect(await ok(send("GET", `${trash}?kind=entry&fields=id,name`))).toEqual(
      { data: [{ id: first, name: "erster" }], nextCursor: null },
    );
    const again = { version: gone.version };
    await refused(
      send("POST", `${entry}/restore`, "reader", again),
      403,
      "forbidden",
    );
    for (const n of UNKNOWN) {
      await refused(
        send("POST", `${entry}/restore`, n, again),
        404,
        "not_found",
      );
      await refused(send("GET", trash, n), 404, "not_found");
    }
    expect(
      await ok(send("POST", `${entry}/restore`, "manager", again)),
    ).toMatchObject({ id: first, takenLinks: [], lostLinks: 0 });

    // Several at once, each with its own answer.
    const many = await ok<{ results: Row[] }>(
      send("POST", `${path}/entries/delete`, "manager", {
        entries: [
          { id: first, version: (await readEntry(orders, first)).version },
          { id: second, version: 99 },
          { id: randomUUID(), version: 1 },
        ],
      }),
    );
    expect(many.results).toMatchObject([
      { index: 0, status: 200, id: first },
      { index: 1, status: 409, error: { code: "version_conflict" } },
      { index: 2, status: 404, error: { code: "not_found" } },
    ]);
    const { results } = await ok<{ results: Row[] }>(
      send("POST", `${path}/entries/restore`, "manager", {
        entries: [{ id: first, version: many.results[0]!.version }],
      }),
    );
    expect(results).toMatchObject([{ index: 0, status: 200, id: first }]);

    // Fields and the table itself.
    const field = `${path}/fields/${amount}`;
    const preview = await ok<{ dependents: Row[] }>(
      send("GET", `${field}/deletion-preview`),
    );
    expect(preview.dependents.map(({ id }) => id)).toContain(twice);
    await refused(
      send(
        "DELETE",
        `${path}/fields/${orders.name}`,
        "manager",
        undefined,
        (await getBaseField(manager, orders.base, orders.id, orders.name))!
          .version,
      ),
      409,
      "name_field",
    );
    const { version: at } = (await getBaseField(
      manager,
      orders.base,
      orders.id,
      amount,
    ))!;
    const goneField = await ok<Row>(
      send("DELETE", field, "manager", undefined, at),
    );
    expect(
      await ok(
        send("POST", `${field}/restore`, "manager", {
          version: goneField.version,
        }),
      ),
    ).toMatchObject({ id: amount, unavailable: [] });
    expect(await ok(send("GET", `${path}/deletion-preview`))).toMatchObject({
      entryCount: 2,
    });
    const own = (await getBaseTable(manager, orders.base, orders.id))!;
    const goneTable = await ok<Row>(
      send("DELETE", path, "manager", undefined, own.version),
    );
    expect(goneTable).toMatchObject({ kind: "table", table: null });
    await refused(send("GET", path), 404, "not_found");
    expect(
      await ok(
        send("POST", `${path}/restore`, "manager", {
          version: goneTable.version,
        }),
      ),
    ).toMatchObject({ id: orders.id, unavailable: [] });
    expect((await getBase(manager, orders.base))!.tables).toHaveLength(1);
  });

  it("the changes name what went and what looks different because of it", async () => {
    const { orders, goods, link, back, total, most, first, a, b, c } =
      await shop();
    type Change = {
      type: string;
      id: string;
      kind: string;
      version: number | null;
    };
    const since = async (fn: () => Promise<unknown>) => {
      const seq = Number(
        sql(
          `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
        ),
      );
      await fn();
      const { data } = await ok<{ data: Change[] }>(
        send(
          "GET",
          `/workspaces/${ws.own}/changes?limit=100&after=${changeCursorAt(ws.own, seq)}`,
        ),
      );
      return (
        data
          // Without the results that the worker has calculated meanwhile.
          .filter(({ version }) => version !== null)
          .map(({ kind, type, id }) => `${kind} ${type} ${id}`)
          .sort()
      );
    };
    const told = (kind: string, type: string, ...objects: string[]) =>
      objects.map((id) => `${kind} ${type} ${id}`);
    let entry: Awaited<ReturnType<typeof remove.entry>>;
    expect(
      await since(async () => (entry = await remove.entry(orders, first))),
    ).toEqual(
      [
        ...told("delete", "base_entry", first),
        ...told("upsert", "base_entry", a, b, c),
      ].sort(),
    );
    expect(await since(() => restore.entry(orders, entry))).toEqual(
      told("upsert", "base_entry", first, a, b, c).sort(),
    );
    let field: Awaited<ReturnType<typeof remove.field>>;
    expect(
      await since(async () => (field = await remove.field(orders, link))),
    ).toEqual(
      [
        ...told("delete", "base_field", link, back),
        ...told("upsert", "base_field", total, most),
      ].sort(),
    );
    expect(await since(() => restore.field(orders, field))).toEqual(
      told("upsert", "base_field", link, back, total, most).sort(),
    );
    const changes = await since(() => remove.table(goods));
    expect(changes).toEqual(
      [
        ...told("delete", "base_table", goods.id),
        ...told("upsert", "base_field", link, total, most),
      ].sort(),
    );
    // Whoever follows the changes has the same versions as whoever reads.
    const fields = await listBaseFields(manager, orders.base, orders.id, all);
    for (const { id, version } of fields!.items) {
      expect(
        sql(
          `SELECT version FROM app.change WHERE object_id = '${id}' ORDER BY seq DESC LIMIT 1`,
        ),
      ).toBe(String(version));
    }
    expect(
      await getBaseEntry(manager, orders.base, orders.id, first),
    ).not.toBeNull();
  });
});
