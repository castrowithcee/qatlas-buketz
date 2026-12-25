import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { appEntryEndpoints } from "@/lib/api/endpoints/app-entries";
import {
  changeAppEntry,
  createBaseApp,
  deleteBaseApp,
  endAppAccess,
  getAppEntry,
  giveAppAccess,
  listAppEntries,
  openApp,
  publishBaseApp,
  restoreBaseApp,
  saveBaseAppDraft,
  summarizeAppView,
  type AppEntry,
  type AppLevel,
  type AppPlace,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import { createBaseAutomation } from "@/lib/automations";
import {
  changeBaseEntry,
  changeBaseView,
  createBase,
  createBaseFieldOption,
  createBaseView,
  deleteBaseEntry,
  getBaseEntry,
} from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got, type Table } from "./bases-papierkorb-daten";
import { addEntry, addField, newTable } from "./bases-persoenlich-daten";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { psqlConnection, psqlSession, waitFor } from "./stack";

// Changing entries through an app. The operations run against the runtime role through psql-db.ts. The guest and the
// friend each are the contact of one customer and may edit, the colleague may only read, the admin edits the base,
// the owner manages it, and the member has nothing.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const guest = actor("guest");
const friend = actor("friend");
const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };
/** In the hidden field of every entry. */
const SECRET = `geheim${run}`;

let base: string;
let orders: Table;
let customers: Table;
const field = {} as Record<
  | "amount"
  | "note"
  | "secret"
  | "state"
  | "must"
  | "who"
  | "customer"
  | "double"
  | "contact",
  string
>;
const option = {} as Record<"open" | "done" | "old" | "later", string>;
const view = {} as Record<"open" | "board", string>;
const customer = {} as Record<"own" | "rival", string>;
/** Two of the guest, one of the friend. */
const order = {} as Record<"o1" | "o2" | "r1", string>;
let app: string;
let version = 1;
const access = {} as Record<Name, { id: string; version: number }>;

const page = {
  orders: createBlockId(),
  customers: createBlockId(),
  views: createBlockId(),
  hidden: createBlockId(),
};
const block = {
  own: createBlockId(),
  board: createBlockId(),
  read: createBlockId(),
  hidden: createBlockId(),
};
const frame = (y: number, id = createBlockId()) => ({
  ...{ id, x: 0, y, w: 12, h: 1 },
});

/** The fields in editable are changed in the list, all of the others there are only read. */
function portal({
  editable = ["amount", "state", "must", "who", "customer"],
  shown = ["amount", "note", "state", "must", "who", "double", "customer"],
}: {
  editable?: (keyof typeof field)[];
  shown?: (keyof typeof field)[];
} = {}) {
  const own = [field.customer, field.contact];
  const details = shown.map((name, y) => ({
    ...{ ...frame(y), type: "field", fieldId: field[name] },
    ...(editable.includes(name) && { editable: true }),
  }));
  return {
    version: 1,
    pages: [
      {
        ...{ id: page.orders, name: "Bestellungen", kind: "list" },
        ...{ tableId: orders.id, own, blocks: details },
      },
      {
        ...{ id: page.customers, name: "Kunden", kind: "list" },
        tableId: customers.id,
        blocks: [
          { ...frame(0), type: "field", fieldId: customers.name },
          {
            ...{ ...frame(1), type: "field", fieldId: field.contact },
            editable: true,
          },
        ],
      },
      {
        ...{ id: page.hidden, name: "Verborgen", kind: "list" },
        ...{
          tableId: orders.id,
          visibleTo: [],
          blocks: details.map((it) => ({ ...it, id: createBlockId() })),
        },
      },
      {
        ...{ id: page.views, name: "Ansichten", kind: "free" },
        blocks: [
          {
            ...{ ...frame(0, block.own), type: "view", viewId: view.open, own },
            editable: [field.amount, field.state, field.secret, field.customer],
          },
          {
            ...{ ...frame(1, block.board), type: "view", viewId: view.board },
            ...{ own, editable: [field.state] },
          },
          { ...frame(2, block.read), type: "view", viewId: view.open, own },
          {
            ...{ ...frame(3, block.hidden), type: "view", viewId: view.open },
            ...{ visibleTo: [], editable: [field.amount] },
          },
        ],
      },
    ],
  } as unknown as AppDocument;
}

const at = (pageId: string, blockId: string | null = null): AppPlace => ({
  appId: app,
  pageId,
  blockId,
});
const LIST = () => at(page.orders);
const VIEW = () => at(page.views, block.own);
const read = async (who: Actor, entryId: string, place = LIST()) => {
  if (place.blockId === null) return (await getAppEntry(who, place, entryId))!;
  const listed = await listAppEntries(who, place, { limit: 50, after: null });
  return got(listed, "ok").items.find(({ id }) => id === entryId)!;
};
/** With the state that the entry has right now for whoever changes it. */
async function change(
  who: Actor,
  entryId: string,
  values: Record<string, unknown>,
  place = LIST(),
) {
  const { state = "none" } = (await read(who, entryId, place)) ?? {};
  return changeAppEntry(who, place, entryId, { state, values });
}
const changed = async (...asked: Parameters<typeof change>) =>
  got(await change(...asked), "changed").entry;
const stored = (entryId: string) =>
  JSON.parse(
    sql(
      `SELECT json_build_object('version', version, 'doc', doc, 'by', updated_by) FROM app.base_entry WHERE id = '${entryId}'`,
    ),
  ) as { version: number; doc: Record<string, unknown>; by: string };
/** By whoever edits the base. */
const inBase = async (entryId: string, values: Record<string, unknown>) =>
  got(
    await changeBaseEntry(owner, base, orders.id, entryId, {
      ...{ version: stored(entryId).version, values },
    }),
    "changed",
  );
async function publish(document: AppDocument) {
  got(await saveBaseAppDraft(owner, base, app, { version, document }), "saved");
  got(
    await publishBaseApp(owner, base, app, { version: version + 1 }),
    "published",
  );
  version += 1;
}
const give = async (n: Name, level: AppLevel) => {
  access[n] = got(
    await giveAppAccess(owner, base, app, {
      ...{ holder: { accountId: ids[n] }, level },
    }),
    "granted",
  ).grant;
};
const take = async (n: Name) =>
  got(
    await endAppAccess(owner, base, app, access[n].id, access[n].version),
    "ended",
  );

beforeAll(async () => {
  // Of the operations that run here. The app has its own.
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  base = got(await createBase(owner, ws.own, { name: "Vertrieb" }), "created")
    .base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_editor")});`);
  customers = await newTable(owner, base, "Kunden");
  orders = await newTable(owner, base, "Bestellungen");
  const add = async (
    table: Table,
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
  ) => {
    field[key] = (
      await addField(owner, table, { name: `Feld ${key}`, ...input })
    ).id;
  };
  await add(customers, "contact", { type: "person" });
  await add(orders, "amount", { type: "number" });
  await add(orders, "note", { type: "text" });
  await add(orders, "secret", { type: "text" });
  await add(orders, "state", { type: "single_select" });
  await add(orders, "must", { type: "text" });
  await add(orders, "who", { type: "person" });
  await add(orders, "customer", {
    type: "link",
    link: { kind: "entry", tableId: customers.id, multiple: false },
  });
  await add(orders, "double", {
    type: "formula",
    formula: { stored: `{#${field.amount}} * 2` },
  });
  for (const name of ["open", "done", "old", "later"] as const) {
    const made = got(
      await createBaseFieldOption(owner, base, orders.id, field.state, {
        ...{ name: `Stand ${name}`, color: "red" },
      }),
      "created",
    ).option;
    option[name] = made.id;
  }
  const addCustomer = (name: string, contact: string) =>
    addEntry(owner, customers, {
      ...{ [customers.name]: name, [field.contact]: contact },
    });
  customer.own = await addCustomer("Hotel Seeblick", ids.guest);
  customer.rival = await addCustomer("Hotel Bergblick", ids.friend);
  const addOrder = (name: string, of: string, more = {}) =>
    addEntry(owner, orders, {
      [orders.name]: name,
      [field.amount]: 10,
      [field.secret]: SECRET,
      [field.must]: "da",
      [field.customer]: [of],
      [field.state]: option.open,
      ...more,
    });
  order.o1 = await addOrder("Eigen 1", customer.own);
  order.o2 = await addOrder("Eigen 2", customer.own, {
    [field.who]: ids.colleague,
  });
  order.r1 = await addOrder("Fremd 1", customer.rival, {
    [field.who]: ids.member,
  });
  admin(`UPDATE app.base_field_with_trash SET required = true WHERE id = '${field.must}';
UPDATE app.base_field_option SET active = false WHERE id = '${option.old}';`);

  const addView = async (
    key: keyof typeof view,
    presentation: "table" | "board",
    options: object,
  ) => {
    const made = got(
      await createBaseView(owner, base, orders.id, {
        name: key,
        presentation,
        options: { fields: [field.amount, field.state], ...options },
      } as Parameters<typeof createBaseView>[3]),
      "created",
    ).view;
    view[key] = got(
      await changeBaseView(owner, base, orders.id, made.id, {
        ...{ version: made.version, shared: true },
      }),
      "changed",
    ).view.id;
  };
  await addView("open", "table", {
    filter: {
      match: "all",
      conditions: [
        { fieldId: field.state, comparison: "ne", values: [option.done] },
      ],
    },
  });
  await addView("board", "board", { group: { fieldId: field.state } });
  app = got(
    await createBaseApp(owner, base, { name: "Portal", document: portal() }),
    "created",
  ).app.id;
  got(await publishBaseApp(owner, base, app, { version }), "published");
  await give("guest", "edit");
  await give("friend", "edit");
  await give("colleague", "view");
}, 120_000);
afterAll(tearDown);

describe("whoever has access to edit", () => {
  it("changes the fields that the app marks, at the own entries", async () => {
    const entry = await changed(guest, order.o1, {
      [field.amount]: 12,
      [field.state]: option.later,
    });
    expect(entry).toEqual({
      ...{ id: order.o1, name: "Eigen 1", state: expect.any(String) },
      values: {
        [field.amount]: 12,
        // Calculated in the same moment, although the account does not see what it takes for that.
        [field.double]: 24,
        [field.state]: { id: option.later, name: "Stand later", color: "red" },
        [field.must]: "da",
        [field.customer]: ["Hotel Seeblick"],
      },
    });
    expect(await read(guest, order.o1)).toEqual(entry);
    expect(stored(order.o1)).toMatchObject({
      by: ids.guest,
      doc: { [field.amount]: 12, [field.secret]: SECRET, [field.double]: 24 },
    });
    expect(
      await changed(guest, order.o1, { [field.amount]: 10 }, VIEW()),
    ).toMatchObject({ values: { [field.amount]: 10 } });
  });

  it("and nobody else changes anything, at any other entry", async () => {
    const before = [order.o1, order.o2, order.r1].map(stored);
    const values = { [field.amount]: 99 };
    const { state } = await read(guest, order.o1);
    const tried = (who: Actor, entryId: string, place = LIST()) =>
      changeAppEntry(who, place, entryId, { state: state!, values });
    for (const place of [LIST(), VIEW()]) {
      // Whoever only reads, and who edits or manages the base, has no grant to edit, whatever the entry.
      for (const n of ["colleague", "admin", "owner"] as const) {
        for (const id of [order.o1, order.r1, randomUUID()]) {
          expect(await tried(actor(n), id, place), n).toEqual(FORBIDDEN);
        }
      }
      for (const n of ["member", "outsider", "instance"] as const) {
        expect(await tried(actor(n), order.o1, place), n).toEqual(NOT_FOUND);
      }
      for (const id of [order.r1, randomUUID(), customer.own, "keine"]) {
        expect(await tried(guest, id, place), id).toEqual(NOT_FOUND);
      }
      expect(await tried(friend, order.o1, place)).toEqual(NOT_FOUND);
    }
    for (const place of [
      at(page.hidden),
      at(page.views, block.hidden),
      at(page.views, createBlockId()),
      at(page.views),
      at(createBlockId()),
      { ...LIST(), appId: randomUUID() },
    ]) {
      expect(await tried(guest, order.o1, place)).toEqual(NOT_FOUND);
    }
    expect([order.o1, order.o2, order.r1].map(stored)).toEqual(before);
  });

  it("hears the same of a field that is read, held back, or never was", async () => {
    const refusals = async (place: AppPlace, fieldIds: string[]) => {
      for (const id of fieldIds) {
        expect(await change(guest, order.o1, { [id]: "x" }, place)).toEqual({
          status: "invalid_value",
          fieldId: id,
          message: "Not a field that can be changed here.",
        });
      }
    };
    const never = [field.secret, field.customer, orders.name, randomUUID()];
    await refusals(LIST(), [...never, field.note, field.double]);
    await refusals(VIEW(), [...never, field.must, field.contact, "__proto__"]);
    await refusals(at(page.views, block.read), [...never, field.amount]);
    // With one of them nothing of the others is written.
    const mixed = { [field.amount]: 77, [field.secret]: "x" };
    expect(await change(guest, order.o1, mixed)).toMatchObject({
      status: "invalid_value",
    });
    expect(stored(order.o1).doc).toMatchObject({
      ...{ [field.amount]: 10, [field.secret]: SECRET },
    });
  });

  it("never changes what says whose an entry is", async () => {
    // The app marks it, and still nobody gives it to somebody.
    const place = at(page.customers);
    const entry = await read(guest, customer.rival, place);
    expect(entry).not.toHaveProperty("state");
    expect(
      await change(
        guest,
        customer.rival,
        { [field.contact]: ids.guest },
        place,
      ),
    ).toMatchObject({ status: "invalid_value", fieldId: field.contact });
    const opened = (await openApp(guest, app))!.pages.find(
      ({ id }) => id === page.customers,
    )!;
    expect(JSON.stringify(opened)).not.toContain("editable");
  });
});

describe("the values", () => {
  it("are checked as in the base", async () => {
    const wrong = async (fieldId: string, value: unknown) =>
      expect(
        await change(guest, order.o2, { [fieldId]: value }),
        String(value),
      ).toMatchObject({ status: "invalid_value", fieldId });
    await wrong(field.must, null);
    await wrong(field.must, "  ");
    await wrong(field.amount, "12");
    await wrong(field.state, option.old);
    await wrong(field.state, randomUUID());
    await wrong(field.who, "niemand");
    const emptied = await changed(guest, order.o2, { [field.state]: null });
    expect(emptied!.values).not.toHaveProperty(field.state);
    await inBase(order.o2, { [field.state]: option.open });
    // One that nobody can choose any more may stay.
    admin(
      `UPDATE app.base_entry_with_trash SET doc = doc || '{"${field.state}": "${option.old}"}' WHERE id = '${order.o2}';`,
    );
    expect(
      await changed(guest, order.o2, {
        ...{ [field.state]: option.old, [field.amount]: 11 },
      }),
    ).toMatchObject({ values: { [field.state]: { id: option.old } } });
    await inBase(order.o2, { [field.state]: option.open });
  });

  it("name as a person the own account, or one that is there already", async () => {
    const set = (id: string | null) =>
      change(guest, order.o1, { [field.who]: id });
    // Not whoever stands at the entry of somebody else, nor anybody of the workspace or of another one.
    const refused = [];
    for (const n of ["member", "owner", "outsider"] as const) {
      refused.push(await set(ids[n]));
    }
    refused.push(await set(randomUUID()));
    expect(new Set(refused.map((it) => JSON.stringify(it))).size).toBe(1);
    expect(refused[0]).toMatchObject({ status: "invalid_value" });
    for (const n of ["colleague", "guest"] as const) {
      expect(got(await set(ids[n]), "changed").entry!.values).toMatchObject({
        [field.who]: { id: ids[n], name: `Konto ${n}` },
      });
    }
    expect(got(await set(null), "changed").entry!.values).not.toHaveProperty(
      field.who,
    );
  });

  it("can take the entry out of what is shown", async () => {
    const done = { [field.state]: option.done };
    expect(await change(guest, order.o1, done, VIEW())).toEqual({
      ...{ status: "changed", entry: null },
    });
    expect(await read(guest, order.o1, VIEW())).toBeUndefined();
    expect((await read(guest, order.o1))!.values).toMatchObject({
      [field.state]: { id: option.done },
    });
    await inBase(order.o1, { [field.state]: option.open });
  });
});

describe("the state of an entry", () => {
  it("is there where the account can change something, and nowhere else", async () => {
    const statesOf = async (who: Actor, place: AppPlace) =>
      got(
        await listAppEntries(who, place, { limit: 50, after: null }),
        "ok",
      ).items.map(({ state }) => state);
    expect(await statesOf(guest, VIEW())).toEqual([
      expect.any(String),
      expect.any(String),
    ]);
    expect(await statesOf(guest, at(page.views, block.read))).toEqual([
      ...[undefined, undefined],
    ]);
    expect(await statesOf(guest, LIST())).toEqual([undefined, undefined]);
    admin(
      `UPDATE app.base_entry_with_trash SET doc = doc || '{"${field.contact}": "${ids.colleague}"}' WHERE id = '${customer.own}';`,
    );
    try {
      expect(await statesOf(actor("colleague"), VIEW())).toEqual([
        ...[undefined, undefined],
      ]);
    } finally {
      admin(
        `UPDATE app.base_entry_with_trash SET doc = doc || '{"${field.contact}": "${ids.guest}"}' WHERE id = '${customer.own}';`,
      );
    }
  });

  it("does not tell of a change of what is held back or only read", async () => {
    const before = await read(guest, order.o1, VIEW());
    await inBase(order.o1, {
      ...{ [field.secret]: "anders", [field.note]: "neu", [field.must]: "neu" },
    });
    expect(await read(guest, order.o1, VIEW())).toEqual(before);
    got(
      await changeAppEntry(guest, VIEW(), order.o1, {
        ...{ state: before.state!, values: { [field.amount]: 13 } },
      }),
      "changed",
    );
    await inBase(order.o1, { [field.secret]: SECRET });
    // Nor what an option is called.
    const { state } = await read(guest, order.o1);
    admin(
      `UPDATE app.base_field_option SET name = 'Umbenannt' WHERE id = '${option.open}';`,
    );
    expect((await read(guest, order.o1)).state).toBe(state);
    admin(
      `UPDATE app.base_field_option SET name = 'Stand open' WHERE id = '${option.open}';`,
    );
  });

  it("refuses a change of what somebody else has changed, with the entry as it is", async () => {
    const { state } = await read(guest, order.o1);
    await inBase(order.o1, { [field.amount]: 50 });
    const mine = (values: object) =>
      changeAppEntry(guest, LIST(), order.o1, {
        ...{ state: state!, values: values as Record<string, unknown> },
      });
    const conflict = await mine({
      ...{ [field.amount]: 14, [field.must]: "meins" },
    });
    expect(conflict).toEqual({
      ...{ status: "conflict", entry: await read(guest, order.o1) },
    });
    expect(stored(order.o1).doc[field.amount]).toBe(50);
    // Another field than that.
    expect(await mine({ [field.must]: "meins" })).toMatchObject({
      ...{ status: "changed", entry: { values: { [field.amount]: 50 } } },
    });
    // It is of this entry in this place alone.
    const { state: other } = await read(guest, order.o1, VIEW());
    const { state: next } = await read(guest, order.o2);
    for (const foreign of [other!, next!, "x", "x".repeat(4000)]) {
      expect(
        await changeAppEntry(guest, LIST(), order.o1, {
          ...{ state: foreign, values: { [field.amount]: 1 } },
        }),
      ).toMatchObject({ status: "conflict" });
    }
  });
});

describe("a change", () => {
  it("is one like any other for rules, history and followers", async () => {
    const rule = got(
      await createBaseAutomation(owner, base, {
        trigger: {
          type: "entry.field_changed",
          tableId: orders.id,
          fieldId: field.amount,
        },
        action: { type: "set_field", fieldId: field.note, value: "gesehen" },
      }),
      "created",
    ).automation;
    const seq = sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    );
    const token = createApiTokenValue();
    const tokenId = sql(
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.guest}', 'Agent ${run}', '${token.hash}', '${token.displayPrefix}') RETURNING id`,
    );
    await changed({ ...guest, tokenId }, order.o2, { [field.amount]: 31 });
    expect(
      sql(`SELECT l.created_by || ' ' || l.created_by_token || ' ' || (c.before ->> '${field.amount}') || ' ' || (c.after ->> '${field.amount}')
  FROM app.base_history_change c JOIN app.base_history_line l ON l.id = c.line_id
 WHERE c.entry_id = '${order.o2}' AND l.created_by_token = '${tokenId}'`),
    ).toBe(`${ids.guest} ${tokenId} 11 31`);
    expect(
      Number(
        sql(`SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${seq}
 AND object_type = 'base_entry' AND object_id = '${order.o2}' AND project_id = '${base}'`),
      ),
    ).toBeGreaterThan(0);
    // It acts with the rights of its own person, in a field that the guest cannot change.
    expect(
      await waitFor(
        async () => stored(order.o2).doc[field.note],
        (note) => note === "gesehen",
        30_000,
        200,
      ),
    ).toBe("gesehen");
    sql(`DELETE FROM app.automation WHERE id = '${rule.id}'`);
    // The same values again are none.
    const before = stored(order.o2).version;
    await changed(guest, order.o2, { [field.amount]: 31 });
    expect(stored(order.o2).version).toBe(before);
  });

  it("of a value that is still to be converted stays as it was written", async () => {
    const conversion = randomUUID();
    // Without a job that goes on with it.
    admin(`SET session_replication_role = replica;
INSERT INTO app.base_conversion (id, workspace_id, base_id, table_id, field_id, from_type, options, total, may_empty, account_id)
  VALUES ('${conversion}', '${ws.own}', '${base}', '${orders.id}', '${field.must}', 'number', '[]', 3, 0, '${ids.owner}');
UPDATE app.base_field_with_trash SET conversion_id = '${conversion}' WHERE id = '${field.must}';`);
    try {
      const entry = await read(guest, order.o1);
      expect(entry.values).not.toHaveProperty(field.must);
      const written = got(
        await changeAppEntry(guest, LIST(), order.o1, {
          ...{ state: entry.state!, values: { [field.must]: "neu" } },
        }),
        "changed",
      ).entry!;
      expect(written.values).toHaveProperty(field.must, "neu");
      expect(
        sql(`SELECT converted FROM app.base_entry WHERE id = '${order.o1}'`),
      ).toContain(conversion);
      expect(
        await change(guest, order.o2, { [field.must]: null }),
      ).toMatchObject({ status: "invalid_value" });
    } finally {
      admin(`UPDATE app.base_field_with_trash SET conversion_id = NULL WHERE id = '${field.must}';
DELETE FROM app.base_conversion WHERE id = '${conversion}';`);
    }
  });

  it("is refused to a token that only reads or that is restricted to places", async () => {
    const newToken = (columns: string, values: string): Actor => {
      const token = createApiTokenValue();
      const tokenId = sql(
        `INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${columns}) VALUES ('${ids.guest}', 't', '${token.hash}', '${token.displayPrefix}', ${values}) RETURNING id`,
      );
      return { ...guest, tokenId };
    };
    const { state } = await read(guest, order.o1);
    const tried = (who: Actor) =>
      changeAppEntry(who, LIST(), order.o1, {
        ...{ state: state!, values: { [field.amount]: 98 } },
      });
    expect(await tried(newToken("read_only", "true"))).toEqual(FORBIDDEN);
    expect(
      await tried(
        newToken(
          "workspace_ids, project_ids",
          `'{}', ARRAY['${base}']::uuid[]`,
        ),
      ),
    ).toEqual(NOT_FOUND);
    expect(stored(order.o1).doc[field.amount]).not.toBe(98);
  });
});

describe("what ends in the meantime", () => {
  const values = () => ({ [field.amount]: 66 });
  /** The answer to a change that was read before. */
  async function after(end: () => Promise<unknown>, back: () => unknown) {
    const { state } = await read(guest, order.o1);
    const before = stored(order.o1);
    await end();
    try {
      return await changeAppEntry(guest, LIST(), order.o1, {
        ...{ state: state!, values: values() },
      });
    } finally {
      expect(stored(order.o1)).toEqual(before);
      await back();
    }
  }

  it("ends the way to change: access, its level, entry and app", async () => {
    expect(
      await after(
        () => take("guest"),
        () => give("guest", "edit"),
      ),
    ).toEqual(NOT_FOUND);
    expect(
      await after(
        async () => {
          await take("guest");
          await give("guest", "view");
        },
        async () => {
          await take("guest");
          await give("guest", "edit");
        },
      ),
    ).toEqual(FORBIDDEN);
    const state = (table: string, id: string, set: string) =>
      admin(`UPDATE app.${table} SET ${set} WHERE id = '${id}';`);
    expect(
      await after(
        async () => state("base", base, "archived_at = now()"),
        () => state("base", base, "archived_at = NULL"),
      ),
    ).toEqual(FORBIDDEN);
    const known = Number(
      sql(`SELECT version FROM app.base_app WHERE id = '${app}'`),
    );
    let gone = known;
    expect(
      await after(
        async () => {
          gone = got(await deleteBaseApp(owner, base, app, known), "deleted")
            .app.version;
        },
        async () =>
          got(await restoreBaseApp(owner, base, app, gone), "restored"),
      ),
    ).toEqual(NOT_FOUND);
    const deleted = await addEntry(owner, orders, {
      ...{ [orders.name]: "Weg", [field.must]: "da" },
      [field.customer]: [customer.own],
    });
    const { state: last } = await read(guest, deleted);
    got(await deleteBaseEntry(owner, base, orders.id, deleted, 1), "deleted");
    expect(
      await changeAppEntry(guest, LIST(), deleted, {
        ...{ state: last!, values: values() },
      }),
    ).toEqual(NOT_FOUND);
  });

  it("ends with a version that leaves out the field or what marks it", async () => {
    const missing = {
      ...{ status: "invalid_value", fieldId: field.amount },
      message: "Not a field that can be changed here.",
    };
    for (const document of [
      portal({ editable: ["state"] }),
      portal({ shown: ["state", "must"] }),
    ]) {
      expect(
        await after(
          () => publish(document),
          () => publish(portal()),
        ),
      ).toEqual(missing);
    }
  });

  it("waits for a change that has been judged already", async () => {
    const session = psqlConnection();
    let said = "";
    session.stdout!.setEncoding("utf8");
    session.stdout!.on("data", (chunk: string) => (said += chunk));
    session.stdin!.write(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.guest}', true);
SELECT 'held ' || (app.hold_app_entry('${app}', '${page.orders}', NULL, '${order.o1}') ? 'fields');\n`);
    try {
      await waitFor(
        async () => said,
        (text) => text.includes("held true"),
        20_000,
        100,
      );
      for (const statement of [
        `DELETE FROM app.base_app_access WHERE id = '${access.guest.id}'`,
        `UPDATE app.base_app_access SET level = 'view' WHERE id = '${access.guest.id}'`,
        `SELECT 1 FROM app.base_app_draft WHERE id = '${app}' FOR UPDATE`,
        `UPDATE app.base SET archived_at = now() WHERE id = '${base}'`,
        `SELECT 1 FROM app.base_entry WHERE id = '${order.o1}' FOR UPDATE`,
      ]) {
        expect(
          psqlSession(
            "postgres",
            `BEGIN; SET LOCAL lock_timeout = '300ms'; ${statement}; ROLLBACK;`,
          ),
          statement,
        ).toContain("lock timeout");
      }
    } finally {
      session.stdin!.end("ROLLBACK;\n");
    }
  });

  it("neither blocks nor is blocked by a group that is deleted meanwhile", async () => {
    const group = randomUUID();
    const elsewhere = got(
      await createBase(owner, ws.own, { name: "Einkauf" }),
      "created",
    ).base.id;
    admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Gruppe ${group}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.guest}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${elsewhere}', '${ws.own}', 'base', '${group}', ${role("project_viewer")});`);
    got(
      await giveAppAccess(owner, base, app, {
        ...{ holder: { groupId: group }, level: "edit" },
      }),
      "granted",
    );
    const changing = psqlConnection("postgres");
    const deleting = psqlConnection("postgres");
    let said = "";
    changing.stdout!.setEncoding("utf8");
    changing.stdout!.on("data", (chunk: string) => (said += chunk));
    const hears = (text: string) =>
      waitFor(
        async () => said,
        (heard) => heard.includes(text) || heard.includes("ERROR"),
        20_000,
        100,
      );
    try {
      changing.stdin!.write(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.guest}', true);
SELECT 'held ' || (app.hold_app_entry('${app}', '${page.orders}', NULL, '${order.o1}') ? 'fields');\n`);
      expect(await hears("held true")).toContain("held true");
      deleting.stdin!.end(
        `DELETE FROM app.account_group WHERE id = '${group}';\n`,
      );
      await waitFor(
        async () =>
          sql(
            `SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%account_group WHERE id = ''${group}%'`,
          ),
        (count) => count === "1",
        20_000,
        100,
      );
      // Every change takes it at its end.
      changing.stdin!.write(`SET LOCAL lock_timeout = '2s';
SELECT 'head ' || count(*) FROM (SELECT 1 FROM app.change_head WHERE workspace_id = '${ws.own}' FOR UPDATE) h;\n`);
      expect(await hears("head ")).toContain("head 1");
    } finally {
      changing.stdin!.end("ROLLBACK;\n");
    }
    expect(
      await waitFor(
        async () =>
          sql(`SELECT count(*) FROM app.account_group WHERE id = '${group}'`),
        (count) => count === "0",
        20_000,
        100,
      ),
    ).toBe("0");
  });
});

describe("the open app", () => {
  it("offers what can be chosen to those who may, and only for that", async () => {
    const optionsOf = async (who: Actor) =>
      Object.entries((await openApp(who, app))!.fields).flatMap(
        ([id, { options }]) => (options ? [[id, options]] : []),
      );
    expect(await optionsOf(guest)).toEqual([
      [
        field.state,
        (["open", "done", "later"] as const).map((name) => ({
          ...{ id: option[name], name: `Stand ${name}`, color: "red" },
        })),
      ],
    ]);
    for (const n of ["colleague", "admin", "owner"] as const) {
      expect(await optionsOf(actor(n)), n).toEqual([]);
    }
    const opened = (await openApp(guest, app))!;
    const views = opened.pages.find(({ id }) => id === page.views)!.blocks;
    expect(views).toMatchObject([
      { id: block.own, editable: [field.amount, field.state] },
      { id: block.board, editable: [field.state] },
      { id: block.read },
    ]);
    expect(views[2]).not.toHaveProperty("editable");
    // A link is only read, also where the app marks it.
    const list = opened.pages.find(({ id }) => id === page.orders)!.blocks;
    expect(
      list.flatMap((it) =>
        it.type === "field" && it.editable ? it.fieldId : [],
      ),
    ).toEqual([field.amount, field.state, field.must, field.who]);
  });

  it("has the empty columns of a board where an entry can be brought there", async () => {
    const columns = async (who: Actor) =>
      got(
        await summarizeAppView(
          who,
          { ...at(page.views), blockId: block.board },
          {},
        ),
        "ok",
      ).groups.map(({ value, count }) => [
        (value as { id: string } | null)?.id ?? null,
        count,
      ]);
    expect(await columns(guest)).toEqual([
      [option.open, 2],
      [option.done, 0],
      [option.later, 0],
      [null, 0],
    ]);
    expect(await columns(actor("owner"))).toEqual([]);
  });
});

describe("over the API", () => {
  const PATHS = () => ({
    list: `/apps/${app}/pages/${page.orders}/entries`,
    view: `/apps/${app}/pages/${page.views}/blocks/${block.own}/entries`,
  });
  const state = async (entryId: string) =>
    (await ok<AppEntry>(call("guest", "GET", `${PATHS().list}/${entryId}`)))
      .state;

  it("is changed as described, once per key", async () => {
    const answer = appEntryEndpoints.find(
      ({ method, path }) => method === "PATCH" && path.includes("/blocks/"),
    )!.responses[200] as z.ZodType;
    const key = { "Idempotency-Key": randomUUID() };
    const body = {
      ...{ state: await state(order.o1), values: { [field.amount]: 41 } },
    };
    const path = `${PATHS().list}/${order.o1}`;
    const first = await ok(call("guest", "PATCH", path, body, key));
    expect(answer.parse(first)).toEqual(first);
    expect(first).toMatchObject({
      ...{ entry: { id: order.o1, values: { [field.double]: 82 } } },
    });
    const { version: known } = stored(order.o1);
    expect(await ok(call("guest", "PATCH", path, body, key))).toEqual(first);
    expect(stored(order.o1).version).toBe(known);
    // The state is of before, so a new request is refused with the entry as it is now.
    const refused = await call("guest", "PATCH", path, body);
    expect(refused.status).toBe(409);
    const { error } = (await refused.json()) as { error: object };
    expect(error).toMatchObject({ code: "state_conflict", ...first });
    for (const hidden of [SECRET, base, orders.id, "version", field.secret]) {
      expect(JSON.stringify([first, error]), hidden).not.toContain(hidden);
    }
  });

  it("tells nothing any more to a repetition once the access is gone", async () => {
    const path = `${PATHS().list}/${order.o1}`;
    const keys = [randomUUID(), randomUUID()].map((key) => ({
      "Idempotency-Key": key,
    }));
    const body = {
      ...{ state: await state(order.o1), values: { [field.amount]: 42 } },
    };
    const wrong = { "Idempotency-Key": randomUUID() };
    const refused = { ...body, values: { [field.secret]: "x" } };
    await ok(call("guest", "PATCH", path, body, keys[0]));
    await ok(call("guest", "PATCH", path, body, keys[1]), 409);
    await ok(call("guest", "PATCH", path, refused, wrong), 400);
    expect(
      sql(
        `SELECT string_agg(COALESCE(response_body, ''), '') FROM app.idempotency_key WHERE key IN ('${keys.map((it) => it["Idempotency-Key"]).join("','")}')`,
      ),
    ).not.toContain("Eigen");
    await take("guest");
    try {
      const answers = await Promise.all(
        [...keys, { "Idempotency-Key": randomUUID() }].map(async (key) => {
          const response = await call("guest", "PATCH", path, body, key);
          return JSON.stringify([response.status, await response.text()]);
        }),
      );
      const again = await call("guest", "PATCH", path, refused, wrong);
      answers.push(JSON.stringify([again.status, await again.text()]));
      expect(new Set(answers).size).toBe(1);
      expect(answers[0]).toContain("404");
    } finally {
      await give("guest", "edit");
    }
  });

  it("is refused with the same words, whatever is behind it", async () => {
    const said = async (response: Response) =>
      JSON.stringify([response.status, await response.text()]);
    const values = { [field.amount]: 5 };
    const body = { state: await state(order.o1), values };
    const strangers = await Promise.all(
      [order.r1, randomUUID(), customer.own].flatMap((id) =>
        Object.values(PATHS()).map(async (path) =>
          said(await call("guest", "PATCH", `${path}/${id}`, body)),
        ),
      ),
    );
    expect(new Set(strangers).size).toBe(1);
    const unnamed = await Promise.all(
      [field.secret, field.note, field.customer, randomUUID()].map(async (id) =>
        (
          await said(
            await call("guest", "PATCH", `${PATHS().list}/${order.o1}`, {
              ...{ ...body, values: { [id]: "x" } },
            }),
          )
        ).replaceAll(id, "field"),
      ),
    );
    expect(new Set(unnamed).size).toBe(1);
    expect(unnamed[0]).toContain("400");
    const path = `${PATHS().list}/${order.o1}`;
    expect((await call("colleague", "PATCH", path, body)).status).toBe(403);
    expect((await call("member", "PATCH", path, body)).status).toBe(404);
    expect((await call("outsider", "PATCH", path, body)).status).toBe(404);
    // Nor does the way of the base open.
    expect(
      (
        await call(
          "guest",
          "PATCH",
          `/bases/${base}/tables/${orders.id}/entries/${order.o1}`,
          { version: 1, values },
        )
      ).status,
    ).toBe(404);
  });
});

describe("in the database", () => {
  it("nobody reaches past it, whatever they call", async () => {
    const reach = `ROW('${base}', '{}', NULL)::app.base_reach`;
    const change = `'[{"id": "${order.r1}", "version": 1, "values": {}}]'`;
    for (const call of [
      `app.hold_table_of_entries('${orders.id}')`,
      `app.change_entries('${orders.id}', ${change})`,
      `app.mark_entries_converted('${orders.id}', '[]')`,
      `app.formula_sources_of_entries('{${order.r1}}', false, ${reach})`,
      `app.keep_results_of_entries('${orders.id}', 1, '[]')`,
      `app.hold_entry_of_app('${app}', '${page.orders}', NULL, '${order.o1}')`,
      `app.app_offers_person(NULL, '${field.who}', '""')`,
      `app.app_own_fields('{}')`,
    ]) {
      expect(acting("guest", `SELECT ${call};`), call).toContain(
        "permission denied",
      );
    }
    const values = (id: string, value: unknown) =>
      `'${JSON.stringify({ [id]: value })}'`;
    const place = `'${app}', '${page.orders}', NULL`;
    const written = (who: Name, entryId: string, vals: string) =>
      acting(
        who,
        `SELECT app.change_app_entry(${place}, '${entryId}', ${vals});`,
      );
    expect(written("guest", order.r1, values(field.amount, 1))).toBe(
      '{"refused": "not_found"}',
    );
    expect(written("colleague", order.o1, values(field.amount, 1))).toBe(
      '{"refused": "forbidden"}',
    );
    for (const id of [field.secret, field.customer, field.double]) {
      expect(written("guest", order.o1, values(id, "x")), id).toContain(
        "not a field that the account changes here",
      );
    }
    expect(written("guest", order.o1, values(field.who, ids.member))).toContain(
      '"refused": "person"',
    );
    // Results are kept of nothing but what the transaction itself has written through the app.
    const results = `'${JSON.stringify([{ id: order.o1, values: { [field.double]: 1 }, errors: null }])}'`;
    const keep = `SELECT app.keep_app_results('${app}', '${orders.id}', (SELECT formula_revision FROM app.base_table WHERE id = '${orders.id}'), ${results});`;
    for (const n of ["guest", "colleague", "member"] as const) {
      expect(acting(n, keep), n).toContain("not an entry that was changed");
    }
    for (const call of [
      `app.change_base_entries('${orders.id}', ${change})`,
      `app.mark_base_converted('${orders.id}', '[]')`,
      `app.keep_base_results('${orders.id}', 1, '[]')`,
    ]) {
      expect(acting("guest", `SELECT ${call};`), call).toMatch(
        /may not write|does not see/,
      );
    }
    expect(
      acting(
        "guest",
        `SELECT count(*) FROM app.base_formula_sources('{${order.o1}}', false);`,
      ),
    ).toBe("0");
    expect(
      (await getBaseEntry(owner, base, orders.id, order.r1))!.values,
    ).toMatchObject({
      [field.amount]: 10,
    });
  });
});
