import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { taskPath } from "@/lib/auth/routes";
import {
  changeBaseEntry,
  changeBaseField,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseTable,
  createOwnBase,
  deleteBaseEntry,
  deleteBaseField,
  deleteBaseTable,
  getBase,
  getBaseEntry,
  getBaseField,
  getBaseTable,
  listBaseEntries,
  listBaseFields,
  listBaseTrash,
  listFormulasUsing,
  listLackingBaseFields,
  listLinkingEntries,
  previewBaseConversion,
  previewBaseEntriesDeletion,
  previewBaseFieldDeletion,
  previewBaseTableDeletion,
  readBaseChart,
  restoreBaseEntry,
  restoreBaseField,
  restoreBaseTable,
  summarizeBaseEntries,
} from "@/lib/bases";
import {
  deletePlace,
  listTrashedPlaces,
  restorePlace,
} from "@/lib/places/trash";
import { listLinks } from "@/lib/links";
import { listChanges } from "@/lib/sync";
import {
  actor,
  admin,
  ids,
  role,
  setUp,
  sql,
  tearDown,
  team,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { got, type Table } from "./bases-papierkorb-daten";
import { baseUrl } from "./stack";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// A base of the team that is linked with one in a personal area. Whoever sees the base of the team alone
// learns that something is hidden, but not how much, not what formulas and lookups make of it, and nothing
// of its trash. The operations run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const member = actor("member");
const colleague = actor("colleague");
/** Manager of the base of the team, and owner of the workspace. */
const others = ["colleague", "owner"] as const satisfies readonly Name[];
const ALL = { limit: 100, after: null };

async function newTable(base: string, name: string): Promise<Table> {
  const { id } = got(
    await createBaseTable(member, base, { name }),
    "created",
  ).table;
  const fields = await listBaseFields(member, base, id, ALL);
  return { base, id, name: fields!.items[0]!.id };
}
const addField = async (
  { base, id }: Table,
  input: Parameters<typeof createBaseField>[3],
) => got(await createBaseField(member, base, id, input), "created").field;
const addEntry = async ({ base, id }: Table, values: Record<string, unknown>) =>
  got(await createBaseEntry(member, base, id, { values }), "created").entry.id;

let orders: Table; // of the team
let notes: Table; // in the personal area
let plain = ""; // orders to notes, without a field for the other side
let both = ""; // orders to notes, with one
let back = ""; // the other side of it
let price = ""; // of the notes
let sum = ""; // lookup of the price
let formula = ""; // of the sum
let amount = ""; // of the orders
let twice = ""; // formula of the orders
let reading = ""; // formula of the notes, reads both of them
let many = ""; // an order with several notes
let one = ""; // with a single one
let none = ""; // with none, but a note links to it
const note: string[] = [];
let leading = ""; // the note that links to it, and in its text to a task of the team
let start = 0;

/** All that the operations tell of the table of the team. */
async function seen(n: Name) {
  const who = actor(n);
  const at = [who, orders.base, orders.id] as const;
  const query = (fieldId: string) =>
    Promise.all([
      summarizeBaseEntries(...at, {
        groupBy: { fieldId },
        fieldIds: [fieldId],
      }),
      readBaseChart(...at, {
        value: { summary: "sum", fieldId: amount },
        groupBy: [
          { fieldId, most: 1 },
          { fieldId: plain, most: 1 },
        ],
      }),
      listBaseEntries(...at, { ...ALL, sort: [{ fieldId, descending: true }] }),
      listBaseEntries(...at, {
        ...ALL,
        filter: [{ fieldId, comparison: "eq", values: [null] }],
      }),
      listBaseEntries(...at, {
        ...ALL,
        filter: [{ fieldId, comparison: "ne", values: [null] }],
      }),
      getBaseField(...at, fieldId),
      previewBaseFieldDeletion(...at, fieldId),
    ]);
  const changes = await listChanges(who, ws.own, { after: start, limit: 1000 });
  const told = [
    await listBaseFields(...at, ALL),
    await listBaseEntries(...at, ALL),
    await getBaseEntry(...at, many),
    await query(plain),
    await query(both),
    await query(sum),
    await query(formula),
    await previewBaseTableDeletion(...at),
    await previewBaseEntriesDeletion(...at, [many, one]),
    await listBaseTrash(who, orders.base, ALL),
    await listLinkingEntries(who, "task", team.task, ALL),
    await listLinks(who, "task", team.task, ALL),
    await listFormulasUsing(...at, amount, ALL),
    got(changes, "ok").items,
  ];
  return JSON.stringify(told, null, 1).replaceAll(
    /"restorableUntil": "[^"]*"/g,
    "",
  );
}
/** What the others are told before something of the member is in the trash, meanwhile and afterwards. */
async function throughTrash(
  remove: () => Promise<unknown>,
  bringBack: () => Promise<unknown>,
) {
  const look = () => Promise.all(others.map(seen));
  const before = await look();
  await remove();
  const meanwhile = await look();
  await bringBack();
  expect(meanwhile).toEqual(before);
  expect(await look()).toEqual(before);
}
const trashedVersion = async (id: string) =>
  got(await listBaseTrash(member, notes.base, ALL), "ok").items.find(
    (one) => one.id === id,
  )!.version;

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  const { base } = got(
    await createBase(member, ws.own, { name: "Verkauf" }),
    "created",
  );
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base.id}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_manager")});`);
  orders = await newTable(base.id, "Aufträge");
  amount = (await addField(orders, { name: "Menge", type: "number" })).id;
  twice = (
    await addField(orders, {
      name: "Zweifach",
      type: "formula",
      formula: "Menge * 2",
    })
  ).id;
  const own = got(
    await createOwnBase(member, ws.own, { name: "Geheim" }),
    "created",
  );
  notes = await newTable(own.base.id, "Notizen");
  price = (await addField(notes, { name: "Preis", type: "number" })).id;
  const link = { kind: "entry", tableId: notes.id, multiple: true } as const;
  plain = (await addField(orders, { name: "Nur hier", type: "link", link })).id;
  const made = await addField(orders, {
    name: "Beidseitig",
    type: "link",
    link: { ...link, otherSide: { name: "Aufträge", multiple: true } },
  });
  both = made.id;
  back = made.link!.target!.fieldId!;
  sum = (
    await addField(orders, {
      name: "Preise",
      type: "lookup",
      lookup: { linkFieldId: both, aggregation: "sum", fieldId: price },
    })
  ).id;
  formula = (
    await addField(orders, {
      name: "Doppelt",
      type: "formula",
      formula: "Preise * 2",
    })
  ).id;
  for (const value of [7, 14, 21]) {
    note.push(
      await addEntry(notes, { [notes.name]: `Notiz ${value}`, [price]: value }),
    );
  }
  many = await addEntry(orders, {
    [orders.name]: "viele",
    [amount]: 2,
    [plain]: note,
    [both]: [note[0], note[1]],
  });
  one = await addEntry(orders, {
    [orders.name]: "eine",
    [amount]: 1,
    [plain]: [note[0]],
    [both]: [note[2]],
  });
  none = await addEntry(orders, { [orders.name]: "keine", [amount]: 5 });
  // What leads out of the personal area without another side.
  const out = await addField(notes, {
    name: "Auftrag",
    type: "link",
    link: { kind: "entry", tableId: orders.id, multiple: true },
  });
  leading = got(
    await createBaseEntry(member, notes.base, notes.id, {
      values: { [notes.name]: "Ausgang", [out.id]: [none] },
      description: `Siehe [Aufgabe](${new URL(taskPath(ws.own, team.project, team.task), baseUrl)})`,
    }),
    "created",
  ).entry.id;
  await addField(notes, {
    name: "Mengen",
    type: "lookup",
    lookup: { linkFieldId: out.id, aggregation: "sum", fieldId: amount },
  });
  reading = (
    await addField(notes, {
      name: "Rechnung",
      type: "formula",
      formula: "SUM({Auftrag.Zweifach}) + SUM({Auftrag.Menge})",
    })
  ).id;
  start = Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
}, 120_000);
afterAll(() => {
  tearDown();
  vi.unstubAllEnvs();
});

describe("a link into a personal area", () => {
  it("needs the right to both bases", async () => {
    const link = { kind: "entry", tableId: notes.id, multiple: true } as const;
    for (const n of others) {
      expect(
        await createBaseField(actor(n), orders.base, orders.id, {
          name: "Geraten",
          type: "link",
          link,
        }),
        n,
      ).toEqual({ status: "unknown_target" });
    }
  });

  it("shows whoever sees both what it leads to", async () => {
    const entry = (await getBaseEntry(member, orders.base, orders.id, many))!;
    expect(entry.values).toMatchObject({
      [plain]: note,
      [sum]: 21,
      [formula]: 42,
    });
    expect(entry.links![plain]!.hidden).toBe(0);
  });

  it("tells everybody else that something is hidden, not how much", async () => {
    for (const n of others) {
      const at = [actor(n), orders.base, orders.id] as const;
      for (const id of [many, one]) {
        const entry = (await getBaseEntry(...at, id))!;
        for (const field of [plain, both]) {
          expect(entry.links![field], n).toEqual({ targets: [], hidden: 1 });
        }
        expect(entry.lookups![sum], n).toEqual({ hidden: 1, more: 0 });
        for (const field of [plain, both, sum, formula]) {
          expect(entry.values, n).not.toHaveProperty(field);
        }
        expect(entry.formulas![formula], n).toEqual({ status: "unavailable" });
      }
      const empty = (await getBaseEntry(...at, none))!;
      expect(empty.links?.[plain], n).toBeUndefined();
      expect(empty.lookups?.[sum], n).toBeUndefined();
      for (const field of [plain, both, sum]) {
        expect(
          await summarizeBaseEntries(...at, {
            groupBy: { fieldId: field },
            fieldIds: [field],
          }),
          n,
        ).toMatchObject({
          count: 3,
          groups: [{ value: null, count: 3 }],
          hidden: 1,
          summary: { [field]: { filled: 0, hidden: 1 } },
        });
        expect(
          await readBaseChart(...at, {
            value: { summary: "sum", fieldId: sum },
            groupBy: [
              { fieldId: field, most: 5 },
              { fieldId: both, most: 5 },
            ],
          }),
          n,
        ).toMatchObject({
          count: 3,
          amount: null,
          groups: [{ value: null, count: 3, split: [{ count: 3 }] }],
          hidden: { value: 1, group: 1, secondGroup: 1 },
        });
      }
    }
  });

  it("orders and filters by nothing that is hidden", async () => {
    for (const n of others) {
      const at = [actor(n), orders.base, orders.id] as const;
      for (const fieldId of [plain, both, sum]) {
        for (const descending of [true, false]) {
          const { items } = got(
            await listBaseEntries(...at, {
              ...ALL,
              sort: [{ fieldId, descending }],
            }),
            "ok",
          );
          expect(
            items.map(({ id }) => id),
            n,
          ).toEqual([many, one, none]);
        }
      }
      const text = await seen(n);
      for (const secret of [notes.base, notes.id, back, price, ...note]) {
        expect(text, n).not.toContain(secret);
      }
      expect(text, n).not.toMatch(/Notiz|Geheim|Preis\b/);
    }
  });

  it("tells whoever may delete no more than that something goes along", async () => {
    const at = [colleague, orders.base, orders.id] as const;
    expect(await previewBaseEntriesDeletion(...at, [many])).toMatchObject({
      linkCount: 1,
      linkFields: [],
      hiddenLinkFields: 0,
      hiddenDependents: 0,
    });
    expect(await previewBaseEntriesDeletion(...at, [none])).toMatchObject({
      linkCount: 0,
      hiddenLinkFields: 0,
    });
    expect(await previewBaseFieldDeletion(...at, plain)).toMatchObject({
      linkCount: 1,
      hiddenLinkFields: 0,
      hiddenDependents: 0,
    });
    expect(await previewBaseFieldDeletion(...at, amount)).toMatchObject({
      dependents: [{ id: twice }],
      hiddenDependents: 0,
    });
    expect(await previewBaseTableDeletion(...at)).toMatchObject({
      linkCount: 1,
      linkFields: [],
      hiddenLinkFields: 0,
      hiddenDependents: 0,
    });
  });

  it("answers a write alike, whether the entry is there or not", async () => {
    for (const id of [note[0], none, randomUUID()]) {
      expect(
        await createBaseEntry(colleague, orders.base, orders.id, {
          values: { [both]: [id] },
        }),
      ).toEqual(
        await createBaseEntry(colleague, orders.base, orders.id, {
          values: { [both]: [randomUUID()] },
        }),
      );
    }
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry WHERE table_id = '${orders.id}'`,
      ),
    ).toBe("3");
  });
});

describe("what the personal area does with the base of the team", () => {
  it("is neither named nor counted there", async () => {
    for (const n of others) {
      const at = [actor(n), orders.base, orders.id] as const;
      const first = { limit: 10, after: null };
      expect(
        (await listFormulasUsing(...at, amount, first))!.items.map(
          ({ id }) => id,
        ),
        n,
      ).toEqual([twice]);
      for (const id of [amount, twice]) {
        expect((await listFormulasUsing(...at, id, first))!.hidden, n).toBe(0);
      }
      expect((await getBaseEntry(...at, none))!.links, n).toEqual({});
    }
  });
});

describe("the trash of the personal area", () => {
  it("of an entry changes nothing for anybody else", async () => {
    for (const id of [note[0]!, leading]) {
      const at = [member, notes.base, notes.id, id] as const;
      await throughTrash(
        async () =>
          got(
            await deleteBaseEntry(...at, (await getBaseEntry(...at))!.version),
            "deleted",
          ),
        async () =>
          got(
            await restoreBaseEntry(...at, await trashedVersion(at[3])),
            "restored",
          ),
      );
    }
    const { hidden } = (await listLinks(
      actor("owner"),
      "task",
      team.task,
      ALL,
    ))!;
    expect(hidden).toBe(0);
    const own = await listLinks(member, "task", team.task, ALL);
    expect(own!.items).toMatchObject([{ kind: "base_entry", id: leading }]);
  }, 60_000);

  it("of a field and of a table neither", async () => {
    await throughTrash(
      async () => {
        const at = [member, notes.base, notes.id, price] as const;
        const { version } = (await getBaseField(...at))!;
        got(await deleteBaseField(...at, version), "deleted");
      },
      async () =>
        got(
          await restoreBaseField(
            member,
            notes.base,
            notes.id,
            price,
            await trashedVersion(price),
          ),
          "restored",
        ),
    );
    await throughTrash(
      async () => {
        const { version } = (await getBaseTable(member, notes.base, notes.id))!;
        got(
          await deleteBaseTable(member, notes.base, notes.id, version),
          "deleted",
        );
        // Whoever has it sees that it is gone.
        const entry = await getBaseEntry(member, orders.base, orders.id, many);
        expect(entry!.links?.[plain]).toBeUndefined();
      },
      async () =>
        got(
          await restoreBaseTable(
            member,
            notes.base,
            notes.id,
            await trashedVersion(notes.id),
          ),
          "restored",
        ),
    );
    const entry = (await getBaseEntry(member, orders.base, orders.id, many))!;
    expect(entry.values).toMatchObject({ [sum]: 21, [formula]: 42 });
  }, 60_000);

  it("of the whole base neither", async () => {
    await throughTrash(
      async () => {
        const { version } = (await getBase(member, notes.base))!;
        got(await deletePlace("base", member, notes.base, version), "deleted");
      },
      async () => {
        const { version } = (await listTrashedPlaces(
          member,
          ws.own,
          ALL,
        ))!.items.find(({ id }) => id === notes.base)!;
        got(
          await restorePlace("base", member, notes.base, version),
          "restored",
        );
      },
    );
  }, 60_000);
});

describe("a link that is set in the personal area", () => {
  it("tells the others neither how often nor by whom", async () => {
    // Nor does it set off a rule or a webhook there, which would count the links.
    const [rule, hook] = [randomUUID(), randomUUID()];
    admin(`INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS})
  VALUES ('${rule}', '${ws.own}', '${orders.base}', '${ids.colleague}', ${ruleValues({ trigger: { type: "entry.field_changed", tableId: orders.id, fieldId: both }, action: { type: "notify", accountId: ids.colleague } })});
INSERT INTO app.webhook (id, workspace_id, base_id, account_id, url, events, secret)
  VALUES ('${hook}', '${ws.own}', '${orders.base}', '${ids.colleague}', 'https://example.invalid/', '{entry.changed}', 'x');`);
    expect(
      sql(`SELECT app.may_run_webhook('${ids.colleague}', '${orders.base}')`),
    ).toBe("t");
    const before = await Promise.all(others.map(seen));
    for (const id of [note[2]!, leading]) {
      const at = [member, notes.base, notes.id, id] as const;
      const { version } = (await getBaseEntry(...at))!;
      const links = (await getBaseEntry(...at))!.links?.[back]?.targets ?? [];
      got(
        await changeBaseEntry(...at, {
          version,
          values: { [back]: [...links.map(({ id }) => id), many] },
        }),
        "changed",
      );
    }
    expect(await Promise.all(others.map(seen))).toEqual(before);
    const entry = await getBaseEntry(member, orders.base, orders.id, many);
    expect(entry!.values[both]).toHaveLength(4);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.automation_run WHERE automation_id = '${rule}')
              + (SELECT count(*) FROM app.webhook_delivery WHERE webhook_id = '${hook}')`,
      ),
    ).toBe("0");
    admin(`DELETE FROM app.automation WHERE id = '${rule}';
DELETE FROM app.webhook WHERE id = '${hook}';`);
  }, 60_000);
});

describe("an entry of the team that comes back", () => {
  it("tells that a hidden link was taken, not how many", async () => {
    const at = [colleague, orders.base, orders.id] as const;
    const { version } = (await getBaseEntry(...at, many))!;
    got(await deleteBaseEntry(...at, many, version), "deleted");
    // The notes take one order from now on, and have another one.
    admin(`UPDATE app.base_field_with_trash SET multiple = false WHERE id = '${back}';
INSERT INTO app.base_entry_link_with_trash (field_id, base_id, entry_id, target_base_id, target_entry_id, position, target_position)
  SELECT '${both}', '${orders.base}', '${none}', '${notes.base}', n::uuid, 1, 1 FROM unnest(ARRAY['${note[0]}', '${note[1]}']) n;`);
    const trashed = got(
      await listBaseTrash(colleague, orders.base, ALL),
      "ok",
    ).items.find(({ id }) => id === many)!;
    expect(await restoreBaseEntry(...at, many, trashed.version)).toMatchObject({
      status: "restored",
      takenLinks: [],
      hiddenTakenLinks: 1,
      waitingLinks: 0,
      lostLinks: 0,
    });
  });
});

describe("a change of the team", () => {
  it("counts no formula of a personal area when it converts a field", async () => {
    for (const n of others) {
      const { preview } = got(
        await previewBaseConversion(
          actor(n),
          orders.base,
          orders.id,
          amount,
          "text",
        ),
        "ok",
      );
      expect(preview.formulas, n).toMatchObject({
        fields: [{ id: twice }],
        hidden: 0,
      });
    }
  });

  it("is not held up by a formula in a personal area, which then no longer fits", async () => {
    const at = [colleague, orders.base, orders.id] as const;
    const lacks = async () =>
      (await listLackingBaseFields(member, notes.base, notes.id)).has(reading);
    expect(await lacks()).toBe(false);
    // The sum of texts is none.
    const { version } = (await getBaseField(...at, twice))!;
    got(
      await changeBaseField(...at, twice, {
        version,
        formula: 'IF(Menge > 1, "viel", "wenig")',
      }),
      "changed",
    );
    expect(await lacks()).toBe(true);

    const field = (await getBaseField(...at, amount))!;
    expect(await deleteBaseField(...at, amount, field.version)).toMatchObject({
      status: "deleted",
    });
    expect(await lacks()).toBe(true);
    // Nothing of the personal area is told to the others by that.
    const told = JSON.stringify(
      await listChanges(colleague, ws.own, { after: start, limit: 1000 }),
    );
    expect(told).not.toContain(notes.base);
  });
});
