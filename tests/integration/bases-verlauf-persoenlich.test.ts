import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeBaseEntry,
  getBaseEntry,
  listBaseEntryHistory,
  listBaseHistory,
  listBaseHistoryChanges,
  previewBaseUndo,
  undoBaseHistory,
} from "@/lib/bases";
import { got, type Table } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  ALL,
  member,
  newOwnBase,
  newTable,
  newTeamBase,
} from "./bases-persoenlich-daten";
import {
  actor,
  admin,
  ids,
  role,
  setUp,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";

// A base of the team that is linked with one in a personal area: its history tells nobody of these links, not
// even whoever sees both. The operations run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const manager = actor("colleague");
let orders: Table; // of the team
let notes: Table; // in the personal area
let amount = "";
let both = ""; // orders to notes, with a field for the other side
let back = ""; // that one
let plain = ""; // orders to notes, without one
let order = "";
let note = "";

async function set(
  { base, id }: Table,
  entry: string,
  values: Record<string, unknown>,
) {
  const { version } = (await getBaseEntry(member, base, id, entry))!;
  return got(
    await changeBaseEntry(member, base, id, entry, { version, values }),
    "changed",
  );
}

/** The whole history of the base of the team, with its numbers and what taking each line back would do. */
async function told() {
  const all = [];
  for (const who of [member, manager]) {
    const { items } = got(await listBaseHistory(who, orders.base, ALL), "ok");
    for (const line of items) {
      const target = { lineId: line.id };
      const { preview } = got(
        await previewBaseUndo(who, orders.base, target),
        "ok",
      );
      all.push({
        line,
        changes: got(
          await listBaseHistoryChanges(who, orders.base, line.id, ALL),
          "ok",
        ).items,
        preview: { ...preview, state: undefined },
      });
    }
    all.push(
      got(
        await listBaseEntryHistory(
          who,
          { baseId: orders.base, tableId: orders.id, entryId: order },
          ALL,
        ),
        "ok",
      ).items,
    );
  }
  return all;
}

beforeAll(async () => {
  setUp();
  const team = await newTeamBase(member, "Verkauf");
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${team}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_manager")});`);
  orders = await newTable(member, team, "Aufträge");
  notes = await newTable(member, await newOwnBase(member, "Geheim"), "Notizen");
  amount = (await addField(member, orders, { name: "Menge", type: "number" }))
    .id;
  const link = { kind: "entry", tableId: notes.id, multiple: true } as const;
  const made = await addField(member, orders, {
    name: "Beidseitig",
    type: "link",
    link: { ...link, otherSide: { name: "Aufträge", multiple: true } },
  });
  both = made.id;
  back = made.link!.target!.fieldId!;
  plain = (
    await addField(member, orders, { name: "Nur hier", type: "link", link })
  ).id;
  note = await addEntry(member, notes, { [notes.name]: "Fagott" });
  order = await addEntry(member, orders, {
    [orders.name]: "Auftrag",
    [amount]: 1,
  });
  await set(orders, order, { [amount]: 2 });
}, 120_000);
afterAll(tearDown);

describe("the history of a base of the team", () => {
  it("tells nobody of links with a personal base, in no number and no preview", async () => {
    const before = await told();
    expect(before.length).toBeGreaterThan(2);
    // From the personal base, and off again.
    await set(notes, note, { [back]: [order] });
    expect(await told()).toEqual(before);
    await set(notes, note, { [back]: [] });
    expect(await told()).toEqual(before);
    // From the base of the team.
    for (const field of [both, plain]) {
      await set(orders, order, { [field]: [note] });
      expect(await told()).toEqual(before);
      await set(orders, order, { [field]: [] });
      expect(await told()).toEqual(before);
    }
    // In the personal base its owner finds them.
    const own = got(
      await listBaseEntryHistory(
        member,
        { baseId: notes.base, tableId: notes.id, entryId: note },
        ALL,
      ),
      "ok",
    ).items;
    expect(
      own.filter(({ changes }) => changes.some((one) => one.field.id === back)),
    ).not.toEqual([]);
  });

  it("says nothing of them at an entry that is created with one, and leaves them when that is taken back", async () => {
    const linked = await addEntry(member, orders, {
      [orders.name]: "Verknüpft",
      [both]: [note],
      [plain]: [note],
    });
    for (const who of [member, manager]) {
      const [created] = got(
        await listBaseEntryHistory(
          who,
          { baseId: orders.base, tableId: orders.id, entryId: linked },
          ALL,
        ),
        "ok",
      ).items;
      expect(created!.changes.map(({ field }) => field.id)).toEqual([
        orders.name,
      ]);
    }
    await set(notes, note, { [back]: [linked, order] });
    const change = got(
      await listBaseEntryHistory(
        member,
        { baseId: orders.base, tableId: orders.id, entryId: order },
        ALL,
      ),
      "ok",
    ).items[0]!;
    const target = {
      lineId: change.line.id,
      operationId: change.operationId,
    };
    const { preview } = got(
      await previewBaseUndo(manager, orders.base, target),
      "ok",
    );
    expect(preview).toMatchObject({ total: 1, changed: 1, kept: 0 });
    got(
      await undoBaseHistory(manager, orders.base, {
        ...target,
        state: preview.state,
      }),
      "ok",
    );
    const after = (await getBaseEntry(member, orders.base, orders.id, order))!;
    expect(after.values).toMatchObject({ [amount]: 1, [both]: [note] });
  });
});
