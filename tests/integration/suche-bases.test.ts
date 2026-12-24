import { Ajv2020 } from "ajv/dist/2020";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeBaseEntry,
  changeBaseField,
  changeBaseFieldOption,
  createBaseFieldOption,
  deleteBaseEntries,
  getBase,
  getBaseField,
  restoreBaseEntries,
  writeBaseEntries,
} from "@/lib/bases";
import { deletePlace, restorePlace } from "@/lib/places";
import { search, type SearchFilter, type SearchHit } from "@/lib/search";
import {
  acting,
  actor,
  addEntry,
  addField,
  change,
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
  shop,
  sql,
  tearDown,
  ws,
  type Name,
} from "./bases-papierkorb-daten";
import { waitFor } from "./stack";

// The entries of bases in the search of everything: by what they are found, where the hit says it stands,
// and that nobody learns of an entry in a base without access.
vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(setUp);
afterAll(tearDown);

const look = (text: string, who: Name = "manager", filter: SearchFilter = {}) =>
  search(actor(who), {
    text,
    filter: { kind: ["base_entry"], ...filter },
    limit: 100,
    after: null,
    counts: true,
  });
const found = async (text: string, who?: Name, filter?: SearchFilter) =>
  (await look(text, who, filter)).items.map(({ id }) => id).sort();

/** Until the worker has indexed what waits for it. */
async function indexed(): Promise<void> {
  const left = await waitFor(
    async () =>
      sql(`SELECT (SELECT count(*) FROM app.search_waiting_entry)
              + (SELECT count(*) FROM app.search_rebuild WHERE kind = 'base_entry')`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left, "entries that wait for the search").toBe("0");
}

/** A table with a field of every type that holds something, and one entry. */
async function goods() {
  const base = await newBase("Lager", { editor: "editor", reader: "viewer" });
  const table = await newTable(base, "Artikel");
  const field = async (
    name: string,
    input: Partial<Parameters<typeof addField>[1]> & { type: string },
  ) =>
    (
      await addField(table, { name, ...input } as Parameters<
        typeof addField
      >[1])
    ).id;
  const option = async (fieldId: string, name: string) =>
    got(
      await createBaseFieldOption(manager, base, table.id, fieldId, {
        name,
        color: "blue",
      }),
      "created",
    ).option;
  const fields = {
    text: await field("Hersteller", { type: "text" }),
    long: await field("Notiz", { type: "long_text" }),
    url: await field("Adresse", { type: "url" }),
    email: await field("Kontakt", { type: "email" }),
    number: await field("Preis", { type: "number" }),
    single: await field("Stoff", { type: "single_select" }),
    multi: await field("Arten", { type: "multi_select" }),
    date: await field("Datum", { type: "date" }),
    check: await field("Geprüft", { type: "checkbox" }),
    person: await field("Zuständig", { type: "person" }),
    formula: await field("Anzeige", {
      type: "formula",
      formula: 'CONCATENATE(Hersteller, "formelwort")',
    }),
    link: await field("Ersatz", {
      type: "link",
      link: { kind: "entry", tableId: table.id, multiple: true },
    }),
  };
  const metal = await option(fields.single, "Messing");
  const [plain, shiny] = [
    await option(fields.multi, "Unbehandelt"),
    await option(fields.multi, "Verchromt"),
  ];
  const target = await addEntry(table, { [table.name]: "Zielname" });
  const entry = await addEntry(table, {
    [table.name]: "Kugelhahn",
    [fields.text]: "Armaturenwerk",
    [fields.long]: "Erste Zeile\nDichtung zweimal jährlich tauschen",
    [fields.url]: "https://bezug.invalid/katalogseite",
    [fields.email]: "vertrieb@example.test",
    [fields.number]: 1234.5,
    [fields.single]: metal.id,
    [fields.multi]: [plain.id, shiny.id],
    [fields.date]: "2031-07-19",
    [fields.check]: true,
    [fields.person]: ids.editor,
    [fields.link]: [target],
  });
  const { version } = await readEntry(table, entry);
  got(
    await changeBaseEntry(manager, base, table.id, entry, {
      version,
      description: { text: "Liegt im Hochregal", revision: 0 },
    }),
    "changed",
  );
  return { base, table, fields, metal, entry, target };
}

describe("an entry", () => {
  let made: Awaited<ReturnType<typeof goods>>;
  beforeAll(async () => {
    made = await goods();
  });

  it.each([
    ["its name", "Kugelhahn", null],
    ["a text", "Armaturenwerk", "text"],
    ["a long text", "jährlich", "long"],
    ["an address", "katalogseite", "url"],
    ["an email", "vertrieb@example.test", "email"],
    ["a number with a comma", "1234,5", "number"],
    ["a number with a point", "1234.5", "number"],
    ["an option", "Messing", "single"],
    ["one of several options", "Verchromt", "multi"],
    ["its description", "Hochregal", "description"],
  ] as const)("is found by %s", async (_, text, where) => {
    const { base, table, fields, entry } = made;
    const { items, counts } = await look(text, "manager", { place: [base] });
    expect(counts!.base_entry).toEqual({ count: 1, more: false });
    const id = where === "description" ? where : where && fields[where];
    const field =
      id && where !== "description"
        ? (await getBaseField(manager, base, table.id, id))!.name
        : "Beschreibung";
    expect(items).toMatchObject([
      {
        kind: "base_entry",
        id: entry,
        title: "Kugelhahn",
        place: { id: base, kind: "base", name: "Lager", archived: false },
        parent: { kind: "base_table", id: table.id },
        path: [{ id: table.id, title: "Artikel" }],
        section: id && { id, text: field },
      },
    ]);
    const [hit] = items as [SearchHit];
    if (where === null) expect(hit.titleMatches).toEqual([[0, 9]]);
    else expect(hit.excerpt!.matches).not.toEqual([]);
  });

  it.each([
    ["a date", "19.07.2031"],
    ["a date as it is stored", "2031-07-19"],
    ["a person", '"Konto editor"'],
    ["the result of a formula", "Armaturenwerkformelwort"],
    ["the name of a field", "Hersteller"],
    ["a checkbox", "true | Ja"],
  ])("is not found by %s", async (_, text) => {
    expect(await found(text, "manager", { place: [made.base] })).toEqual([]);
  });

  it("is not found by the name of what it is linked with, which its text does not hold", async () => {
    const { base, entry, target } = made;
    expect(await found("Zielname", "manager", { place: [base] })).toEqual([
      target,
    ]);
    const stored = sql(
      `SELECT concat_ws(' ', e.title, e.body, e.words, p.plain) FROM app.search_entry e
         JOIN app.search_plain p USING (kind, object_id) WHERE e.object_id = '${entry}'`,
    );
    expect(stored).toContain("Kugelhahn");
    expect(stored.toLowerCase()).not.toContain("zielname");
  });

  it("names the field as it is called now", async () => {
    const { base, table, fields } = made;
    const { version } = (await getBaseField(
      manager,
      base,
      table.id,
      fields.text,
    ))!;
    got(
      await changeBaseField(manager, base, table.id, fields.text, {
        version,
        name: "Marke",
      }),
      "changed",
    );
    const { items } = await look("Armaturenwerk", "manager", { place: [base] });
    expect(items[0]!.section).toEqual({ id: fields.text, text: "Marke" });
  });

  it("without a name has an empty title", async () => {
    const { table, fields } = made;
    const entry = await addEntry(table, { [fields.text]: "Namenlos" });
    expect((await look("Namenlos")).items).toMatchObject([
      { id: entry, title: "", titleMatches: [] },
    ]);
  });
});

describe("a change", () => {
  it("of values counts at once, and one of links and results alone writes nothing", async () => {
    const { table, fields, entry, target } = await goods();
    const at = () =>
      sql(`SELECT xmin FROM app.search_entry WHERE object_id = '${entry}'`);
    const before = at();
    got(await change(table, entry, { [fields.link]: [] }), "changed");
    got(await change(table, entry, { [fields.link]: [target] }), "changed");
    sql(`UPDATE app.base_entry SET doc = doc || '{"${fields.formula}": "x"}' WHERE id = '${entry}';
UPDATE app.base_entry SET version = version + 1 WHERE id = '${entry}'`);
    expect(at()).toBe(before);
    got(await change(table, entry, { [fields.text]: "Ventilbau" }), "changed");
    expect(await found("Ventilbau")).toContain(entry);
    expect(
      await found("Armaturenwerk", "manager", { place: [table.base] }),
    ).toEqual([]);
    got(
      await changeBaseEntry(manager, table.base, table.id, entry, {
        description: { text: "Liegt im Tiefgeschoss", revision: 1 },
      }),
      "changed",
    );
    expect(await found("Tiefgeschoss")).toContain(entry);
    expect(
      sql(`SELECT s.changed_at = e.updated_at FROM app.search_entry s JOIN app.base_entry e ON e.id = s.object_id
            WHERE e.id = '${entry}'`),
    ).toBe("t");
    expect(
      await found("Hochregal", "manager", { place: [table.base] }),
    ).toEqual([]);
  });

  it("of the name of an option reaches its entries", async () => {
    const { base, table, fields, metal, entry } = await goods();
    got(
      await changeBaseFieldOption(
        manager,
        base,
        table.id,
        fields.single,
        metal.id,
        { version: metal.version, name: "Rotguss" },
      ),
      "changed",
    );
    await indexed();
    const place = [base];
    expect(await found("Messing", "manager", { place })).toEqual([]);
    expect(await found("Rotguss", "manager", { place })).toEqual([entry]);
  });

  it("of the first field changes the name", async () => {
    const { base, table, fields, entry } = await goods();
    const { version } = (await getBaseField(
      manager,
      base,
      table.id,
      fields.text,
    ))!;
    got(
      await changeBaseField(manager, base, table.id, fields.text, {
        version,
        after: null,
      }),
      "changed",
    );
    await indexed();
    const place = [base];
    expect((await look("Kugelhahn", "manager", { place })).items).toMatchObject(
      [{ id: entry, title: "Armaturenwerk", section: { id: table.name } }],
    );
  });

  it("of many entries is up to the worker, but what is deleted is gone at once", async () => {
    const base = await newBase("Viele");
    const table = await newTable(base, "Teile");
    const written = got(
      await writeBaseEntries(
        manager,
        base,
        table.id,
        Array.from({ length: 120 }, (_, n) => ({
          values: { [table.name]: `Mengenteil ${n}` },
        })),
      ),
      "written",
    ).results.flatMap((one) => ("id" in one ? [one] : []));
    expect(written).toHaveLength(120);
    await indexed();
    const count = async (deleted = false) =>
      (await look("Mengenteil", "manager", { place: [base], deleted })).counts!
        .base_entry.count;
    expect(await count()).toBe(120);
    const deleted = got(
      await deleteBaseEntries(manager, base, table.id, written),
      "written",
    ).results.flatMap((one) => ("version" in one ? [one] : []));
    expect([await count(), await count(true)]).toEqual([0, 120]);
    got(await restoreBaseEntries(manager, base, table.id, deleted), "written");
    expect(await count(true)).toBe(0);
    await indexed();
    expect(await count()).toBe(120);
  });
});

describe("the trash", () => {
  /** What is found by its name, by a mistyped one, and how many are counted. */
  const everywhere = async (place: string) => {
    const filter = { place: [place] };
    const { items, counts } = await look("Kugelhahn", "manager", filter);
    return [
      items.length,
      counts!.base_entry.count,
      (await found("Kugelhann", "manager", filter)).length,
      (await found("contains:gelhah", "manager", filter)).length,
    ];
  };
  const [gone, there] = [
    [0, 0, 0, 0],
    [1, 1, 1, 1],
  ];

  it("takes an entry, a table and a base out of the search until they are back", async () => {
    const { base, table, entry } = await goods();
    expect(await everywhere(base)).toEqual(there);

    const deletedEntry = await remove.entry(table, entry);
    expect(await everywhere(base)).toEqual(gone);
    expect(await found("Kugelhahn", "manager", { deleted: true })).toContain(
      entry,
    );
    await restore.entry(table, deletedEntry);
    expect(await everywhere(base)).toEqual(there);

    const deletedTable = await remove.table(table);
    expect(await everywhere(base)).toEqual(gone);
    // The second limit, whatever app.search returns.
    expect(
      acting(
        "manager",
        `SELECT count(*) FROM search_entry WHERE parent_id = '${table.id}';`,
      ),
    ).toBe("0");
    await restore.table(table, deletedTable);
    expect(await everywhere(base)).toEqual(there);

    const { version } = (await getBase(manager, base))!;
    const place = got(
      await deletePlace("base", manager, base, version),
      "deleted",
    ).place;
    expect(await everywhere(base)).toEqual(gone);
    expect(await found("Kugelhahn")).not.toContain(entry);
    got(await restorePlace("base", manager, base, place.version), "restored");
    expect(await everywhere(base)).toEqual(there);
  });

  it("takes a field with its values", async () => {
    const { base, table, fields, entry } = await goods();
    const place = [base];
    const field = await remove.field(table, fields.long);
    await indexed();
    expect(await found("jährlich", "manager", { place })).toEqual([]);
    expect(await found("Kugelhahn", "manager", { place })).toEqual([entry]);
    await restore.field(table, field);
    await indexed();
    expect(await found("jährlich", "manager", { place })).toEqual([entry]);
  });

  it("leaves nothing in the index when a table ends", async () => {
    const { table } = await goods();
    const left = () =>
      sql(
        `SELECT count(*) FROM app.search_entry WHERE kind = 'base_entry' AND parent_id = '${table.id}'`,
      );
    expect(left()).toBe("2");
    await remove.table(table);
    expire("table", table.id);
    await purge(["table", table.id]);
    expect(left()).toBe("0");
  });
});

describe("a base without access", () => {
  const HIDDEN = ["half", "plain", "stranger", "outsider"] as const;

  it("is found by its members alone", async () => {
    const { base, entry } = await goods();
    const place = [base];
    for (const who of ["editor", "reader"] as const) {
      expect(await found("Kugelhahn", who, { place }), who).toEqual([entry]);
    }
    for (const who of HIDDEN) {
      for (const text of [
        "Kugelhahn",
        // Neither does a word that is only similar tell that this one exists.
        "Kugelhann",
        "contains:gelhah",
        '"Dichtung zweimal"',
        "",
      ]) {
        const { items, counts } = await look(text, who);
        const label = `${who}: ${text}`;
        expect(
          items.map(({ id }) => id),
          label,
        ).not.toContain(entry);
        if (text) expect(counts!.base_entry.count, label).toBe(0);
        // The same as for a place that does not exist.
        expect(await found(text, who, { place }), label).toEqual([]);
      }
    }
  });

  it("is not told by an entry that is linked with one of it", async () => {
    // half manages the orders and does not see the goods.
    const { goods: hidden, orders, link, first } = await shop();
    const target = await addEntry(hidden, {
      [hidden.name]: "Geheimware",
    });
    got(await change(orders, first, { [link]: [target] }), "changed");
    expect(await found("Geheimware", "editor")).toEqual([target]);
    for (const text of ["Geheimware", "Geheimwaer", "contains:heimwar"]) {
      expect((await look(text, "half")).counts!.base_entry.count, text).toBe(0);
    }
    expect(await found("erster", "half")).toContain(first);
  });

  it("names who made an entry only with the right to the history", async () => {
    const { base } = await goods();
    const place = [base];
    const [seen] = (await look("Kugelhahn", "manager", { place })).items;
    expect(seen!.person).toMatchObject({ account: { id: ids.manager } });
    const [hit] = (await look("Kugelhahn", "reader", { place })).items;
    expect(hit).toMatchObject({ person: null, updatedAt: null });
    expect(await found("", "reader", { place, person: [ids.manager] })).toEqual(
      [],
    );
  });
});

it("is filtered by kind and place over the API as well", async () => {
  const { base, table, fields, entry } = await goods();
  const other = await newTable(await newBase("Werkstatt"), "Teile");
  const elsewhere = await addEntry(other, { [other.name]: "Kugelhahn" });
  const get = async (query: Record<string, string>, who: Name = "manager") => {
    const params = new URLSearchParams({
      workspace: ws.own,
      place: `${base},${other.base}`,
      ...query,
    });
    const response = await send("GET", `/search?${params}`, who);
    expect(response.status).toBe(200);
    return (await response.json()) as {
      data: SearchHit[];
      counts: Record<string, { count: number }>;
    };
  };
  const listed = async (query: Record<string, string>, who?: Name) =>
    (await get(query, who)).data.map(({ id }) => id).sort();
  const both = [entry, elsewhere].sort();
  expect(await listed({ q: "Kugelhahn" })).toEqual(both);
  expect(await listed({ q: "Kugelhahn", kind: "base_entry" })).toEqual(both);
  expect(await listed({ q: "Kugelhahn", kind: "task" })).toEqual([]);
  expect(await listed({ q: "Kugelhahn", place: base })).toEqual([entry]);
  expect(await listed({ q: "Kugelhahn" }, "editor")).toEqual([entry]);
  expect(await listed({ q: "Kugelhahn", state: "deleted" })).toEqual([]);

  const answer = await get({ q: "Messing", place: base });
  expect(answer.counts.base_entry).toMatchObject({ count: 1 });
  expect(answer.data).toMatchObject([
    {
      kind: "base_entry",
      place: { id: base },
      parent: { kind: "base_table", id: table.id },
      path: [{ id: table.id, title: "Artikel" }],
      section: { id: fields.single, text: "Stoff" },
    },
  ]);
  const document = await (await send("GET", "/openapi.json")).json();
  const validate = new Ajv2020({
    strict: false,
    validateFormats: false,
  }).compile(
    document.paths["/api/v1/search"].get.responses[200].content[
      "application/json"
    ].schema,
  );
  expect(validate(answer), JSON.stringify(validate.errors)).toBe(true);
});
