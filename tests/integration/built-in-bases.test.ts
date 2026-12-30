import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseEntry,
  countBaseTrash,
  createBaseEntry,
  deleteBaseEntry,
  endBaseExamples,
  getBase,
  hasBaseExamples,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  listBaseHistory,
  listBaseViews,
  protectBase,
  type BaseField,
} from "@/lib/bases";
import { BUILT_INS } from "@/lib/templates/built-in";
import { builtInTemplateId } from "@/lib/templates/built-in/lookup";
import {
  entriesOf,
  type EntriesPart,
  type PartBaseTable,
} from "@/lib/templates/parts";
import { got } from "./bases-papierkorb-daten";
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
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";

// The bases that come with the app: that each has everything of its file and calculates it, and that its examples can be
// deleted at once. Made over HTTP by a member who administers nothing, looked at with the operations through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const member = actor("member");
const ALL = { limit: 100, after: null };
const IDS = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

const BASES = BUILT_INS.flatMap(({ name, parts, ...template }) => {
  const base = parts.find((part) => part.kind === "base");
  if (!base) return [];
  const entries = parts.filter((part) => part.kind === "base_entries");
  const count = entries.reduce((sum, part) => sum + part.count, 0);
  const { tables } = base.base;
  return [{ template: { ...template, name }, name, tables, entries, count }];
});
type BuiltInBase = (typeof BASES)[number];
const each = BASES.map((base) => [base.name, base] as const);
const base = (name: string) => BASES.find((it) => it.name === name)!;

/** What linked entries and formulas make of the examples: by table and entry. */
const RESULTS: Record<string, [string, string, Record<string, unknown>][]> = {
  "Kontakte und Kunden": [
    ["Firmen", "Musterladen", { "Letztes Gespräch": "2026-12-01" }],
  ],
  Inventar: [
    ["Gegenstände", "Laptop 14 Zoll", { Wert: 3596, Hinweis: "Genug da" }],
    ["Gegenstände", "Schrauben 4 x 40, Packung", { Hinweis: "Nachbestellen" }],
    ["Orte", "Büro", { Anzahl: 3, Gesamtwert: 6537 }],
  ],
  Haushaltsbuch: [
    ["Buchungen", "Miete", { Saldo: -890 }],
    ["Kategorien", "Einkommen", { Anzahl: 3, Saldo: 4965 }],
    ["Kategorien", "Wohnen", { Anzahl: 2, Saldo: -1780 }],
  ],
};

async function make(
  { template, name, count }: BuiltInBase,
  { who = "member" as Name, personal = false } = {},
): Promise<string> {
  const made = await ok<{ id: string }>(
    call(
      ...([who, "POST"] as const),
      `/templates/${builtInTemplateId(ws.own, template)}/use`,
      { name, ...(personal && { personal }) },
    ),
    201,
  );
  expect(made).toMatchObject({ kind: "base", entries: count, omitted: [] });
  return made.id;
}

/** With names in the place of all ids, so that what was made is equal to its template. */
const named = <T>(value: T, names: ReadonlyMap<string, string>): T =>
  JSON.parse(
    JSON.stringify(value).replace(IDS, (id) => names.get(id) ?? id),
  ) as T;
const withoutId = <T extends { id: string }>(one: T): Omit<T, "id"> => ({
  ...one,
  id: undefined,
});
type Shown = {
  values: Record<string, unknown>;
  links: Record<string, string[]>;
};

/** The file as shapeOf tells of the base. Links stand at one of their ends there. */
function shapeOfFile({ tables, entries }: BuiltInBase) {
  const names = new Map<string, string>();
  const shown = new Map<string, Shown>();
  const others = new Map<string, string>();
  const partsOf = ({ id }: PartBaseTable) =>
    entries
      .filter(({ table }: EntriesPart) => table === id)
      .flatMap((part) => entriesOf(part));
  for (const table of tables) {
    names.set(table.id, table.name);
    for (const { id, name, options = [], link } of table.fields) {
      names.set(id, `${table.name}.${name}`);
      for (const option of options) names.set(option.id, option.name);
      if (link?.otherId) others.set(id, link.otherId);
    }
    for (const { id, values = {} } of partsOf(table)) {
      names.set(id, String(values[table.fields[0]!.id]));
      shown.set(id, { values, links: {} });
    }
  }
  const link = (from: string, field: string, to: string) =>
    (shown.get(from)!.links[field] ??= []).push(names.get(to)!);
  for (const { id, links = {} } of tables.flatMap(partsOf)) {
    for (const [field, targets] of Object.entries(links)) {
      for (const target of targets) {
        link(id, field, target);
        const other = others.get(field);
        if (other) link(target, other, id);
      }
    }
  }
  return named(
    tables.map((table) => ({
      ...{ name: table.name, description: table.description },
      fields: table.fields.map(({ options, ...field }) => ({
        ...withoutId(field),
        ...(options && { options: options.map(withoutId) }),
      })),
      views: table.views.map(withoutId),
      entries: partsOf(table).map(({ id }) => sorted(shown.get(id)!)),
    })),
    names,
  );
}
const sorted = ({ values, links }: Shown): Shown => ({
  values,
  links: Object.fromEntries(
    Object.entries(links).map(([field, some]) => [field, some.toSorted()]),
  ),
});

const fieldInFile = (field: BaseField, options: object[]) => {
  const { name, description, type, required, defaultValue } = field;
  const { format, link, lookup, formula } = field;
  return {
    ...{ name, description, type, required, defaultValue },
    ...(format && { format }),
    ...(options.length > 0 && { options }),
    ...(link && {
      link: {
        ...{ kind: link.kind, multiple: link.multiple },
        tableId: link.target?.tableId ?? null,
        otherId: link.target?.fieldId ?? null,
      },
    }),
    ...(lookup && {
      lookup: {
        linkId: lookup.linkFieldId,
        aggregation: lookup.aggregation,
        fieldId: lookup.target?.fieldId ?? null,
      },
    }),
    ...(formula && { formula: formula.stored }),
  };
};

/** What the actor sees of a base, and by table and entry what is calculated. */
async function shapeOf(who: Actor, baseId: string) {
  const names = new Map<string, string>();
  const results: Record<string, Record<string, unknown>> = {};
  const tables = [];
  for (const table of (await getBase(who, baseId))!.tables) {
    const { id, name } = table;
    names.set(id, name);
    const description = sql(
      `SELECT description FROM app.base_table WHERE id = '${id}'`,
    );
    const { items } = (await listBaseFields(who, baseId, id, ALL))!;
    const fields = [];
    for (const field of items) {
      names.set(field.id, `${name}.${field.name}`);
      const found = await listBaseFieldOptions(who, baseId, id, field.id, ALL);
      for (const option of found!.items) names.set(option.id, option.name);
      const options = found!.items.map(({ name, color, active }) => ({
        ...{ name, color, active },
      }));
      fields.push(fieldInFile(field, options));
    }
    const views = (await listBaseViews(who, baseId, id, ALL))!.items;
    const page = got(await listBaseEntries(who, baseId, id, ALL), "ok");
    const entries = page.items.map((entry) => {
      // Neither an error nor anything that nobody has calculated.
      expect(entry.formulas ?? {}, entry.name!).toEqual({});
      const shown: Shown = { values: {}, links: {} };
      const result: Record<string, unknown> = {};
      for (const field of items) {
        const value = entry.values[field.id];
        if (value === undefined) continue;
        if (field.lookup || field.formula) result[field.name] = value;
        else if (!field.link) shown.values[field.id] = value;
        else {
          const { targets } = entry.links![field.id]!;
          shown.links[field.id] = targets.map((target) => target.name!);
        }
      }
      results[`${name}: ${entry.name}`] = result;
      return sorted(shown);
    });
    tables.push({
      ...{ name, description, fields, entries },
      views: views.map(({ name, presentation, options }) => ({
        ...{ name, presentation, options },
      })),
    });
  }
  return { shape: named(tables, names), results };
}

/** The names of all entries, by table. */
async function entryNames(baseId: string) {
  const { shape } = await shapeOf(member, baseId);
  return Object.fromEntries(
    shape.map(({ name, fields, entries }) => [
      name,
      entries.map(({ values }) => values[`${name}.${fields[0]!.name}`]),
    ]),
  ) as Record<string, string[]>;
}
/** The table, its fields by name and its entries by theirs. */
async function open(baseId: string, tableName: string) {
  const { tables } = (await getBase(member, baseId))!;
  const { id } = tables.find(({ name }) => name === tableName)!;
  const { items } = (await listBaseFields(member, baseId, id, ALL))!;
  const page = got(await listBaseEntries(member, baseId, id, ALL), "ok");
  return {
    id,
    field: (name: string) => items.find((field) => field.name === name)!.id,
    entry: (name: string) => page.items.find((entry) => entry.name === name)!,
  };
}
const end = (who: Name, baseId: string, deletes = true) =>
  endBaseExamples(actor(who), baseId, { deletes });
const join = (who: Name, baseId: string, key: string) =>
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${baseId}', '${ws.own}', 'base', '${ids[who]}', ${role(key)});`);
const refusedTo = async (who: Name, baseId: string, status: string) => {
  expect(await hasBaseExamples(actor(who), baseId), who).toBe(false);
  for (const deletes of [true, false]) {
    expect(await end(who, baseId, deletes), who).toEqual({ status });
  }
};

beforeAll(setUp);
afterAll(tearDown);

describe("each base", () => {
  it.each(each)(
    "%s has all of its file and calculates it",
    async (name, file) => {
      const id = await make(file);
      const { shape, results } = await shapeOf(member, id);
      expect(shape).toEqual(shapeOfFile(file));
      expect(RESULTS[name]).toBeDefined();
      for (const [table, entry, values] of RESULTS[name]!) {
        expect(results[`${table}: ${entry}`], entry).toMatchObject(values);
      }
    },
    120_000,
  );

  it.each(each)(
    "%s is empty and still whole without its examples",
    async (_, file) => {
      const id = await make(file);
      expect(await hasBaseExamples(member, id)).toBe(true);
      expect(await end("member", id)).toEqual({
        ...{ status: "ended", deleted: file.count, kept: 0 },
      });
      const { shape } = await shapeOf(member, id);
      expect(shape).toEqual(
        shapeOfFile(file).map((table) => ({ ...table, entries: [] })),
      );
      // As if somebody had deleted them one by one.
      expect(await countBaseTrash(member, id)).toMatchObject({
        ...{ entries: file.count, tables: 0, fields: 0 },
      });
      const history = got(await listBaseHistory(member, id, ALL), "ok");
      expect(history.items).toMatchObject([
        { kind: "edit", deleted: file.count, created: 0, operations: 1 },
      ]);
      expect(await hasBaseExamples(member, id)).toBe(false);
      expect(await end("member", id)).toEqual({
        ...{ status: "ended", deleted: 0, kept: 0 },
      });
    },
    120_000,
  );
});

it("shows in a view what a formula says", async () => {
  const id = await make(base("Inventar"));
  const { id: table } = await open(id, "Gegenstände");
  const views = (await listBaseViews(member, id, table, ALL))!.items;
  const { filter } = views.find(
    ({ name }) => name === "Nachbestellen",
  )!.options;
  const page = got(
    await listBaseEntries(member, id, table, { ...ALL, filter }),
    "ok",
  );
  expect(page.items.map(({ name }) => name).sort()).toEqual([
    ...["Druckerpapier, Karton", "Schrauben 4 x 40, Packung"],
  ]);
});

describe("the examples", () => {
  it("that somebody has changed stay with what is their own", async () => {
    const file = base("Kontakte und Kunden");
    const id = await make(file);
    const people = await open(id, "Personen");
    const companies = await open(id, "Firmen");
    const max = people.entry("Max Muster");
    got(
      await changeBaseEntry(member, id, people.id, max.id, {
        version: max.version,
        values: { [people.field("Telefon")]: "12345" },
      }),
      "changed",
    );
    got(
      await createBaseEntry(member, id, people.id, {
        values: {
          [people.field("Name")]: "Eigene Person",
          [people.field("Firma")]: [companies.entry("Musterladen").id],
        },
      }),
      "created",
    );
    // A file changes nothing at the entry itself.
    admin(`INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, file_id, position)
  VALUES ('${ws.own}', '${id}', '${companies.entry("Büroservice Probe").id}', '${team.file}', 1);`);
    // Those that were linked with it are no less examples.
    const petra = people.entry("Petra Probe");
    got(
      await deleteBaseEntry(member, id, people.id, petra.id, petra.version),
      "deleted",
    );

    expect(await end("member", id)).toEqual({
      ...{ status: "ended", deleted: file.count - 4, kept: 3 },
    });
    expect(await entryNames(id)).toEqual({
      Firmen: ["Musterladen", "Büroservice Probe"],
      Personen: ["Max Muster", "Eigene Person"],
      Gespräche: [],
    });
    const { shape } = await shapeOf(member, id);
    expect(shape[0]!.entries[0]!.links).toEqual({
      "Firmen.Personen": ["Eigene Person", "Max Muster"],
    });
    expect(await hasBaseExamples(member, id)).toBe(false);
  }, 120_000);

  it("can be kept, and then are entries like all others", async () => {
    const file = base("Haushaltsbuch");
    const id = await make(file);
    const before = await shapeOf(member, id);
    expect(await end("member", id, false)).toEqual({
      ...{ status: "ended", deleted: 0, kept: file.count },
    });
    expect(await hasBaseExamples(member, id)).toBe(false);
    expect(await end("member", id)).toEqual({
      ...{ status: "ended", deleted: 0, kept: 0 },
    });
    expect(await shapeOf(member, id)).toEqual(before);
  }, 120_000);

  it("are deleted only by who may delete entries there now", async () => {
    const file = base("Inventar");
    const id = await make(file);
    join("colleague", id, "project_viewer");
    join("friend", id, "project_editor");
    await refusedTo("colleague", id, "forbidden");
    for (const who of ["guest", "outsider", "instance"] as const) {
      await refusedTo(who, id, "not_found");
    }
    expect(await end("member", randomUUID())).toEqual({ status: "not_found" });
    expect(
      acting("colleague", `SELECT * FROM app.end_base_examples('${id}');`),
    ).toContain("may not write entries");
    expect(await hasBaseExamples(actor("friend"), id)).toBe(true);

    got(await protectBase(member, id, "locked"), "changed");
    for (const deletes of [true, false]) {
      expect(await end("friend", id, deletes)).toEqual({ status: "locked" });
    }
    got(await protectBase(member, id, "none"), "changed");
    const archive = async (archived: boolean) => {
      const { version } = (await getBase(member, id))!;
      got(await changeBase(member, id, { version, archived }), "changed");
    };
    await archive(true);
    for (const deletes of [true, false]) {
      expect(await end("friend", id, deletes)).toEqual({ status: "archived" });
    }
    await archive(false);
    expect(await hasBaseExamples(actor("friend"), id)).toBe(true);

    // Two at the same moment.
    const both = await Promise.all([end("friend", id), end("member", id)]);
    expect(
      both.map((one) => ("deleted" in one ? one.deleted : one.status)).sort(),
    ).toEqual([0, file.count]);
    expect(await countBaseTrash(member, id)).toMatchObject({
      entries: file.count,
    });
  }, 120_000);

  it("are deleted in a personal area as well, by its owner alone", async () => {
    const file = base("Haushaltsbuch");
    const id = await make(file, { personal: true });
    for (const who of ["owner", "colleague"] as const) {
      await refusedTo(who, id, "not_found");
    }
    expect(await hasBaseExamples(member, id)).toBe(true);
    expect(await end("member", id)).toEqual({
      ...{ status: "ended", deleted: file.count, kept: 0 },
    });
    expect(await hasBaseExamples(member, id)).toBe(false);
  }, 120_000);

  it("are none in a base from a template that somebody has saved", async () => {
    const file = base("Kontakte und Kunden");
    const id = await make(file);
    const saved = await ok(
      call("member", "POST", `/workspaces/${ws.own}/templates`, {
        ...{ baseId: id, name: "Gespeichert", withEntries: true },
      }),
      201,
    );
    const made = await ok(
      call("member", "POST", `/templates/${saved.id}/use`, { name: "Kopie" }),
      201,
    );
    expect(made.entries).toBe(file.count);
    expect(await hasBaseExamples(member, made.id)).toBe(false);
    expect(await end("member", made.id)).toEqual({
      ...{ status: "ended", deleted: 0, kept: 0 },
    });
    expect(await hasBaseExamples(member, id)).toBe(true);
  }, 120_000);
});
