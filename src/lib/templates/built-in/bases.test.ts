import { describe, expect, it } from "vitest";
import {
  FITS,
  fitsResult,
  settleFormulas,
  type PlannedField,
} from "@/lib/bases/formula-plan";
import { calculateEntries } from "@/lib/bases/formula-values";
import type { BaseFieldLookup } from "@/lib/bases/fields";
import {
  BASE_VIEW_PRESENTATIONS,
  normalizeBaseDescription,
  normalizeBaseName,
} from "@/lib/bases/rules";
import {
  baseViewOptionsSchema,
  entryField,
  resolveBaseViewOptions,
} from "@/lib/bases/view-options";
import { COLORS, normalizeEntryName } from "@/lib/catalogs/rules";
import {
  BASE_FIELD_TYPES,
  checkFieldValue,
  hasOptions,
  type FieldValue,
} from "@/lib/fields/value";
import { normalizeViewName } from "@/lib/views/rules";
import { readsOf } from "../base-structure";
import {
  entriesOf,
  type BaseContent,
  type EntriesPart,
  type PartBaseField,
  type PartBaseTable,
  type PartEntry,
} from "../parts";
import { BUILT_INS } from "./index";

// What a file with a base could have wrong, and that each base shows what bases can do. Whatever does not fit would come
// as a text or not at all.

const BASES = BUILT_INS.flatMap(({ name, parts }) => {
  const base = parts.find((part) => part.kind === "base");
  const entries = parts.filter((part) => part.kind === "base_entries");
  return base ? [[name, base.base, entries] as const] : [];
});
const BASE = "base";

const optionsOf = ({ options = [] }: PartBaseField) =>
  new Set(options.map(({ id }) => id));

function checkValue(field: PartBaseField, value: FieldValue) {
  const { type, name } = field;
  const known = { optionIds: optionsOf(field), accountIds: new Set<string>() };
  expect(checkFieldValue(type, value, known), name).toEqual({
    ...{ ok: true, value },
  });
}

/** All fields as formulas see them, each behind those that it reads. */
function plan({ tables }: BaseContent): Map<string, PlannedField> {
  const planned = new Map<string, PlannedField>();
  let open = tables.flatMap((table) =>
    table.fields.map((field) => ({ field, tableId: table.id })),
  );
  while (open.length > 0) {
    const ready = open.filter(({ field }) =>
      [...readsOf(field)].every((id) => planned.has(id)),
    );
    expect(ready, "fields that read each other or nothing").not.toEqual([]);
    for (const { field, tableId } of ready) {
      planned.set(field.id, planOne(field, tableId, planned));
    }
    open = open.filter(({ field }) => !planned.has(field.id));
  }
  return planned;
}

function planOne(
  { id, name, type, format, link, lookup, formula }: PartBaseField,
  tableId: string,
  planned: Map<string, PlannedField>,
): PlannedField {
  const target = link?.tableId
    ? { baseId: BASE, tableId: link.tableId, fieldId: link.otherId }
    : null;
  const field: PlannedField = {
    ...{ id, tableId, baseId: BASE, name, type, version: 1 },
    format: format ?? null,
    link: link ? { kind: link.kind, multiple: link.multiple, target } : null,
    lookup: lookup ? planLookup(lookup, tableId, planned) : null,
    formula:
      formula === undefined
        ? null
        : { source: formula, result: null, stored: false, bases: [], uses: [] },
  };
  if (field.formula) {
    const settled = settleFormulas([...planned.values()], field);
    expect(settled, name).toMatchObject({ status: "ok" });
    expect(field.formula.result, name).not.toBeNull();
  }
  return field;
}

function planLookup(
  { linkId, aggregation, fieldId }: NonNullable<PartBaseField["lookup"]>,
  tableId: string,
  planned: Map<string, PlannedField>,
): BaseFieldLookup {
  const through = planned.get(linkId)!;
  expect(through).toMatchObject({ type: "link", tableId });
  expect(fieldId === null).toBe(aggregation === "count");
  if (fieldId === null || aggregation === "count") {
    return { linkFieldId: linkId, aggregation, target: null };
  }
  const read = planned.get(fieldId)!;
  expect(read.tableId).toBe(through.link!.target!.tableId);
  const result = read.formula?.result ?? null;
  expect(
    read.formula
      ? read.formula.stored && fitsResult(aggregation, result)
      : FITS[aggregation](read.type),
    read.name,
  ).toBe(true);
  const { type } = read;
  return {
    ...{ linkFieldId: linkId, aggregation },
    target: { baseId: BASE, tableId: read.tableId, fieldId, type, result },
  };
}

function checkField(field: PartBaseField, { tables }: BaseContent) {
  const { id, name, description, type, link, options = [] } = field;
  expect(normalizeEntryName(name)).toBe(name);
  expect(normalizeBaseDescription(description)).toBe(description);
  expect(BASE_FIELD_TYPES).toContain(type);
  // It would be about somebody who is not there.
  expect(type).not.toBe("person");
  expect(options.length > 0, name).toBe(hasOptions(type));
  for (const option of options) {
    expect(normalizeEntryName(option.name)).toBe(option.name);
    expect(COLORS).toContain(option.color);
  }
  if (field.defaultValue !== null) checkValue(field, field.defaultValue);
  expect(link !== undefined, name).toBe(type === "link");
  expect(field.lookup !== undefined, name).toBe(type === "lookup");
  expect(field.formula !== undefined, name).toBe(type === "formula");
  if (!link) return;
  // Nothing outside of the base.
  expect(link.kind).toBe("entry");
  const target = tables.find((table) => table.id === link.tableId)!;
  if (link.otherId === null) return;
  const own = tables.find(({ fields }) => fields.includes(field))!;
  expect(
    target.fields.find((other) => other.id === link.otherId)?.link,
    name,
  ).toMatchObject({ kind: "entry", tableId: own.id, otherId: id });
}

function checkViews(
  { fields, views }: PartBaseTable,
  planned: Map<string, PlannedField>,
) {
  const source = {
    fields: fields.map(({ id }) => {
      const { type, lookup, formula } = planned.get(id)!;
      return entryField({
        ...{ id, type, lookup },
        formula: formula && {
          ...{ text: null, stored: formula.source },
          ...{ result: formula.result, kept: formula.stored },
        },
      });
    }),
    optionIds: new Map(fields.map((field) => [field.id, optionsOf(field)])),
    gone: new Set<string>(),
  };
  for (const { name, presentation, options } of views) {
    expect(normalizeViewName(name)).toBe(name);
    expect(BASE_VIEW_PRESENTATIONS).toContain(presentation);
    expect(baseViewOptionsSchema.parse(options), name).toEqual(options);
    expect(
      resolveBaseViewOptions(options, source, presentation).ignored,
      name,
    ).toEqual([]);
  }
}

/** The results of those formulas that the entries of a table keep. */
async function calculate(
  { id: tableId, fields }: PartBaseTable,
  entries: PartEntry[],
  planned: Map<string, PlannedField>,
) {
  const at = "2026-07-01T10:00:00Z";
  return calculateEntries(
    {
      ...{ tableId, revision: 1, timeZone: "Europe/Berlin", accounts: {} },
      fields: fields.map(({ id }) => planned.get(id)!),
      options: Object.fromEntries(
        fields.flatMap(({ options = [] }) =>
          options.map(({ id, name }) => [id, name]),
        ),
      ),
      entries: entries.map(({ id, values = {} }) => ({
        ...{ id, values, createdAt: at, updatedAt: at },
        ...{ createdBy: null, updatedBy: null },
      })),
    },
    Infinity,
  );
}

describe.each(BASES)("%s", (_, base, parts) => {
  const { tables } = base;
  const entriesIn = ({ id }: PartBaseTable) =>
    parts.filter(({ table }: EntriesPart) => table === id).flatMap(entriesOf);
  const planned = plan(base);

  it("is made of what a base takes", () => {
    expect(normalizeBaseDescription(base.description)).toBe(base.description);
    expect(base.timeZone).toBeNull();
    for (const table of tables) {
      const { name, description, fields } = table;
      expect(normalizeBaseName(name)).toBe(name);
      expect(normalizeBaseDescription(description)).toBe(description);
      const names = fields.map((field) => field.name.toLowerCase());
      expect(new Set(names).size, name).toBe(names.length);
      expect(fields[0]!.type).toBe("text");
      for (const field of fields) checkField(field, base);
      checkViews(table, planned);
    }
  });

  it("shows what bases can do", () => {
    const types = tables.flatMap(({ fields }) => fields.map((it) => it.type));
    expect(types).toContain("link");
    expect(types.includes("formula") || types.includes("lookup")).toBe(true);
    expect(tables.flatMap(({ views }) => views).length).toBeGreaterThan(1);
    for (const table of tables) expect(entriesIn(table)).not.toEqual([]);
  });

  it("has entries that fit its fields", async () => {
    for (const { table, count, entries } of parts) {
      expect(tables.map(({ id }) => id)).toContain(table);
      expect(JSON.parse(entries)).toHaveLength(count);
    }
    const used = new Set<string>();
    for (const table of tables) {
      const entries = entriesIn(table);
      const fields = new Map(table.fields.map((field) => [field.id, field]));
      for (const { id, values = {}, links = {}, ...more } of entries) {
        // Neither files nor a description, in which an address could stand.
        expect(more).toEqual({});
        expect(values, id).toHaveProperty([table.fields[0]!.id]);
        for (const [field, value] of Object.entries(values)) {
          expect(["link", "file"]).not.toContain(fields.get(field)!.type);
          checkValue(fields.get(field)!, value);
        }
        for (const [field, targets] of Object.entries(links)) {
          used.add(field);
          const { link } = fields.get(field)!;
          const there = tables.find((it) => it.id === link!.tableId)!;
          const known = entriesIn(there).map((entry) => entry.id);
          expect(known).toEqual(expect.arrayContaining(targets));
          if (!link!.multiple) expect(targets).toHaveLength(1);
        }
      }
      for (const result of await calculate(table, entries, planned)) {
        expect(result).toMatchObject({ errors: null });
        expect(result).not.toHaveProperty("unavailable");
      }
    }
    // Each link stands at one of its ends alone.
    const others = tables.flatMap(({ fields }) =>
      fields.flatMap(({ id, link }) =>
        used.has(id) && link?.otherId ? [link.otherId] : [],
      ),
    );
    expect(others.filter((id) => used.has(id))).toEqual([]);
  });
});
