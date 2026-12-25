import { z } from "zod";
import { LOOKUP_AGGREGATIONS } from "@/lib/bases/rules";
import { COLORS } from "@/lib/catalogs/rules";
import {
  LONG_TEXT_VALUE_MAX_LENGTH,
  MAX_LINKS,
  type BaseFieldType,
} from "@/lib/fields/value";
import {
  checked,
  listOf,
  nameField,
  normalizeInstant,
  storable,
} from "../format";
import {
  MAX_BASE_ENTRIES,
  MAX_BASE_FILE_BYTES,
  MAX_BASE_FILES,
  MAX_BASE_LINKS,
  MAX_BASE_PERSONS,
  MAX_BASE_TABLES,
  MAX_ENTRY_BYTES,
  MAX_FIELD_OPTIONS,
  MAX_STRUCTURE_BYTES,
  MAX_TABLE_FIELDS,
} from "./rules";

/**
 * The open format for a base: its tables with fields, options, entries and links, and the files at the
 * entries. Values stay as the source calls them: what they are in Buketz is decided by the mapping,
 * not here. Without database access.
 *
 * It is either this JSON alone, or a ZIP with it as base.json beside the contents of the files under
 * files/. The import does not take a ZIP yet.
 *
 * No id in it is one of the instance that reads it. Whatever lies outside of the file is told by its
 * name and with the id that it had, and what the account did not see is only a number.
 */

export const BASE_FORMAT = "buketz-base";
/** Goes up when a property changes its meaning or goes away, not when one is added. */
export const BASE_FORMAT_VERSION = 1;

/** Those of tables, fields and options. Short, because several of them are in one key of an index. */
const ID_MAX_LENGTH = 100;
const LONG_ID_MAX_LENGTH = 200;
const DESCRIPTION_MAX_LENGTH = 100_000;

const idField = (description: string, max = ID_MAX_LENGTH) =>
  z
    .string()
    .refine(
      (id) => id !== "" && id.length <= max && id.trim() === id && storable(id),
      `Expected 1 to ${max} characters without spaces around them.`,
    )
    .meta({ description: `${description} 1 to ${max} characters.` });
const longId = (description: string) =>
  idField(description, LONG_ID_MAX_LENGTH);
const description = z
  .string()
  .max(DESCRIPTION_MAX_LENGTH)
  .refine(storable, "The text holds characters that cannot be stored.")
  .optional()
  .meta({ description: "Plain text, may have several lines." });
const text = z
  .string()
  .max(LONG_TEXT_VALUE_MAX_LENGTH)
  .refine(storable, "The text holds characters that cannot be stored.");
const instant = (what: string) =>
  checked(normalizeInstant, "Expected ISO 8601 with Z or an offset.")
    .nullable()
    .optional()
    .meta({ description: `${what} ISO 8601 with Z or an offset.` });

/** Something that is not in the file. */
const outsideTarget = z.object({
  id: longId("The id it had. It never leads to an object again.").optional(),
  name: text.nullable().meta({ description: "null when it has none." }),
});
const outsidePlace = z
  .object({
    base: outsideTarget,
    table: outsideTarget,
    field: outsideTarget.optional(),
  })
  .meta({
    description:
      "What lies in another base. Not there when the account did not see it.",
  });

const scalar = z.union([text, z.number(), z.boolean()]);
const value = z
  .union([scalar, listOf(z.union([scalar, outsideTarget]), MAX_LINKS)])
  .nullable()
  .meta({
    description:
      "Text, number, true or false. date: YYYY-MM-DD. single_select: id of an option of the field, multi_select: a list of them. person: id of an entry of persons, or a list of them. file: a list of ids of files. link: a list in its order, with the ids of the linked entries, or { id, name } for whatever is not in the file. lookup, formula and other computed types: the value as it was. null or an empty list for an empty value.",
  });

const numberFormat = z
  .object({
    kind: z.enum(["plain", "currency", "percent"]),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional()
      .meta({ description: "ISO 4217, only and always for currency." }),
  })
  .refine(
    ({ kind, currency }) => (kind === "currency") === (currency !== undefined),
    "A currency needs its code, and only it has one.",
  );

const optionSchema = z.object({
  id: idField("Unique within the field."),
  name: nameField("As shown."),
  color: z.enum(COLORS).optional().meta({
    description: "The color in Buketz. Whoever reads the source translates it.",
  }),
  active: z.boolean().optional().meta({
    description:
      "false: kept for old values and no longer offered. Without it true.",
  }),
});

const linkSchema = z.object({
  kind: z.enum(["entry", "task", "project", "page"]).meta({
    description: "What the field links to, always one of them.",
  }),
  multiple: z.boolean().meta({
    description: "Whether an entry takes several links.",
  }),
  table: idField("The table of the file whose entries it links to.")
    .nullable()
    .optional()
    .meta({
      description:
        "Id of the table of the file whose entries it links to. null or missing when it leads out of the file, see outside.",
    }),
  otherSide: idField("The field of the other side.")
    .nullable()
    .optional()
    .meta({
      description:
        "Id of the field in that table that shows the same links from the other side, null without one. Either side may name the links, or both.",
    }),
  outside: outsidePlace.optional(),
});
const lookupSchema = z.object({
  link: idField("The link field of the same table that it reads through."),
  aggregation: z.enum(LOOKUP_AGGREGATIONS).nullable().meta({
    description: "null when the account did not see what it reads.",
  }),
  field: idField("The field it reads.").nullable().optional().meta({
    description:
      "Id of the field it reads in the linked table of the file. null for a count, and when it lies outside.",
  }),
  outside: outsidePlace.optional(),
  type: nameField(
    "Type of the field it reads, when that lies outside.",
  ).optional(),
});

const fieldSchema = z.object({
  id: idField("Unique within the table."),
  name: nameField("As shown."),
  description,
  type: nameField(
    "text, long_text, number, date, checkbox, single_select, multi_select, person, url, email, link, lookup, file, created_at, updated_at, created_by or updated_by. Any other type is taken as text.",
  ),
  sourceType: nameField("What the source calls the type.").optional(),
  format: numberFormat.nullable().optional().meta({
    description: "How a number is shown, plain without it.",
  }),
  required: z.boolean().optional(),
  defaultValue: value.optional(),
  options: listOf(optionSchema, MAX_FIELD_OPTIONS)
    .optional()
    .meta({
      description: `Of single_select and multi_select, in their order. At most ${MAX_FIELD_OPTIONS}.`,
    }),
  formula: text.nullable().optional().meta({
    description:
      "The formula as the source writes it. type is that of its result then, and the values are the results.",
  }),
  link: linkSchema.nullable().optional().meta({ description: "Only of link." }),
  lookup: lookupSchema
    .nullable()
    .optional()
    .meta({ description: "Only of lookup." }),
});

const counts = z.record(z.string(), z.int().min(0)).optional();
export const entrySchema = z.object({
  id: longId(
    "Unique within the table. Together with source and table it finds the entry again at the next import into the same base.",
  ),
  description: description.meta({
    description: "Markdown, may have several lines.",
  }),
  values: z.record(z.string(), value).default({}).meta({
    description:
      "By the id of the field. A field that is not named says nothing, while null or an empty list says that it is empty in the source.",
  }),
  hidden: counts.meta({
    description:
      "By the id of a link, lookup or file field: how many linked targets or files the account did not see.",
  }),
  more: counts.meta({
    description:
      "By the id of a lookup field: how many values its list lacks at the end.",
  }),
  createdAt: instant("When it was created."),
  createdBy: longId("Id of an entry of persons.").nullable().optional(),
  updatedAt: instant("When it was changed last."),
  updatedBy: longId("Id of an entry of persons.").nullable().optional(),
});
/** With what only an export has. The import tells that it leaves these out. */
const exportedEntrySchema = entrySchema.extend({
  notCalculated: listOf(idField("Id of a field."), MAX_TABLE_FIELDS)
    .optional()
    .meta({
      description:
        "Ids of the formulas without a value here because calculating them took too long. An empty result is not among them.",
    }),
  attachments: listOf(longId("Id of an entry of files."), MAX_BASE_FILES)
    .optional()
    .meta({
      description:
        "Files attached to the entry itself, in their order. The import leaves them out.",
    }),
  hiddenAttachments: z.int().min(0).optional().meta({
    description: "How many more there are that the account did not see.",
  }),
  comments: z
    .array(
      z.object({
        id: longId("Unique among the comments."),
        author: longId("Id of an entry of persons.").nullable(),
        agent: nameField(
          "Name of the token, when an agent wrote it.",
        ).optional(),
        createdAt: instant("When it was written."),
        editedAt: instant("When it was changed last."),
        body: text.meta({ description: "Markdown." }),
      }),
    )
    .optional()
    .meta({
      description:
        "The comments, the oldest first, without deleted ones. The import leaves them out.",
    }),
});

const tableSchema = z.object({
  id: idField("Unique among the tables."),
  name: nameField("As shown."),
  description,
  fields: listOf(fieldSchema, MAX_TABLE_FIELDS).meta({
    description: `In their order, the first one names an entry. At most ${MAX_TABLE_FIELDS}.`,
  }),
  entries: listOf(entrySchema, MAX_BASE_ENTRIES)
    .default([])
    .meta({
      description: `In their order. At most ${MAX_BASE_ENTRIES} in all tables together, each with at most ${MAX_ENTRY_BYTES} bytes, and at most ${MAX_BASE_LINKS} links.`,
    }),
});

const personSchema = z.object({
  id: longId("Unique among the persons."),
  name: nameField("As shown."),
});
const fileSchema = z.object({
  id: longId("Unique among the files."),
  name: nameField("With its extension."),
  size: z.int().min(0).nullable().optional().meta({ description: "In bytes." }),
  contentType: nameField("Media type.").nullable().optional(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .optional(),
  path: z
    .string()
    .max(500)
    .regex(/^files\/[^\\]+$/)
    .refine(
      (path) =>
        storable(path) &&
        path.split("/").every((part) => !["", ".", ".."].includes(part)),
      "Not a path below files/.",
    )
    .nullable()
    .optional()
    .meta({ description: "In the ZIP, below files/." }),
  address: z
    .string()
    .max(2048)
    .regex(/^https?:\/\/\S+$/i)
    .refine(storable)
    .nullable()
    .optional()
    .meta({
      description: "Where the source has it, when it is not in the ZIP.",
    }),
});

const shape = {
  format: z.literal(BASE_FORMAT),
  formatVersion: z.literal(BASE_FORMAT_VERSION),
  exportedAt: instant("When the file was made."),
  source: nameField(
    "Where the base comes from, for example seatable:inventory. The same at every import from there, because the ids only count within it.",
  ),
  base: z.object({ name: nameField("As shown."), description }),
  persons: listOf(personSchema, MAX_BASE_PERSONS)
    .default([])
    .meta({
      description: `Whom the entries name, at most ${MAX_BASE_PERSONS}.`,
    }),
  files: listOf(fileSchema, MAX_BASE_FILES)
    .default([])
    .meta({ description: `At most ${MAX_BASE_FILES}.` }),
};

const readFormat = z.object(shape).extend({
  tables: listOf(tableSchema, MAX_BASE_TABLES).meta({
    description: `In their order, at most ${MAX_BASE_TABLES}.`,
  }),
});

const isLink = (field: { type: string }) => field.type === "link";

/** What the ids of the structure have to be to each other. */
function checkStructure(
  file: {
    persons: { id: string }[];
    files: { id: string }[];
    tables: Pick<SourceTable, "id" | "fields">[];
  },
  ctx: z.RefinementCtx,
): void {
  const refuse = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  const once = (entries: { id: string }[], path: (string | number)[]) => {
    const seen = new Set<string>();
    for (const [index, { id }] of entries.entries()) {
      if (seen.has(id)) refuse([...path, index, "id"], "It is there twice.");
      seen.add(id);
    }
  };
  once(file.persons, ["persons"]);
  once(file.files, ["files"]);
  once(file.tables, ["tables"]);
  const tables = new Map(
    file.tables.map(({ id, fields }) => [
      id,
      new Map(fields.map((field) => [field.id, field])),
    ]),
  );
  for (const [t, { id: table, fields }] of file.tables.entries()) {
    once(fields, ["tables", t, "fields"]);
    for (const [f, field] of fields.entries()) {
      const at = ["tables", t, "fields", f];
      once(field.options ?? [], [...at, "options"]);
      if (isLink(field) !== Boolean(field.link)) {
        refuse([...at, "link"], "A field of type link has it, and no other.");
      }
      if ((field.type === "lookup") !== Boolean(field.lookup)) {
        refuse([...at, "lookup"], "One of type lookup has it, and no other.");
      }
      if (field.link) {
        const { kind, table: to, otherSide } = field.link;
        const target = to == null ? undefined : tables.get(to);
        if (to != null && (!target || kind !== "entry")) {
          refuse([...at, "link", "table"], "Not a table of the file.");
        }
        if (otherSide != null) {
          const other = target?.get(otherSide);
          const back = other?.link;
          if (
            other === field ||
            back?.table !== table ||
            (back.otherSide ?? field.id) !== field.id ||
            fields.some(
              (one) =>
                one !== field &&
                one.link?.table === to &&
                one.link?.otherSide === otherSide,
            )
          ) {
            refuse(
              [...at, "link", "otherSide"],
              "Not a link field that leads back here, or one that has another side already.",
            );
          }
        }
      }
      if (field.lookup) {
        const through = tables.get(table)?.get(field.lookup.link);
        if (!through?.link) {
          refuse([...at, "lookup", "link"], "Not a link field of the table.");
        } else if (
          field.lookup.field != null &&
          !tables.get(through.link.table ?? "")?.has(field.lookup.field)
        ) {
          refuse(
            [...at, "lookup", "field"],
            "Not a field of the linked table of the file.",
          );
        }
      }
    }
  }
}

/** The whole file, as it is described and as an export writes it. */
export const baseFormatSchema = readFormat
  .extend({
    tables: listOf(
      tableSchema.extend({
        entries: listOf(exportedEntrySchema, MAX_BASE_ENTRIES)
          .default([])
          .meta(tableSchema.shape.entries.meta()!),
      }),
      MAX_BASE_TABLES,
    ).meta(readFormat.shape.tables.meta()!),
  })
  .superRefine((file, ctx) => checkStructure(file, ctx))
  .meta({
    description: `A base in the open format ${BASE_FORMAT}. At most ${MAX_BASE_FILE_BYTES / 1024 / 1024} MiB, of which everything but the entries at most ${MAX_STRUCTURE_BYTES / 1024 / 1024} MiB. A property that is not described here is ignored, and the import tells its name. An entry with files names them by their id, a ZIP holds this as base.json and the files at their path.`,
  });
export type BaseFile = z.output<typeof baseFormatSchema>;

/** The file without its entries, which are cut out before it is parsed. */
export const structureSchema = readFormat
  .extend({
    tables: listOf(
      tableSchema.extend({
        entries: z.array(z.never()).optional(),
      }),
      MAX_BASE_TABLES,
    ),
  })
  .superRefine((file, ctx) => checkStructure(file, ctx));

export type SourceEntry = z.output<typeof entrySchema>;
export type SourceValue = z.output<typeof value>;
export type SourceField = z.output<typeof fieldSchema>;
export type SourceOption = z.output<typeof optionSchema>;
export type SourcePerson = z.output<typeof personSchema>;
export type SourceFile = z.output<typeof fileSchema>;
export type SourceTable = {
  id: string;
  name: string;
  description?: string;
  fields: SourceField[];
  entryCount: number;
};
/** What is kept of a file beside its entries. */
export type BaseStructure = {
  base: { name: string; description?: string };
  persons: SourcePerson[];
  files: SourceFile[];
  tables: SourceTable[];
  /** Properties that this version does not know, such as tables.views. */
  ignored: string[];
};

const known: Record<string, z.ZodObject> = {
  "": readFormat,
  base: shape.base,
  tables: tableSchema,
  fields: fieldSchema,
  options: optionSchema,
  link: linkSchema,
  lookup: lookupSchema,
  entries: entrySchema,
};
/** Adds the names of properties that the format does not know. at is a key of known. */
export function collectUnknown(
  raw: unknown,
  at: keyof typeof known,
  names: Set<string>,
): void {
  if (Array.isArray(raw)) {
    for (const entry of raw) collectUnknown(entry, at, names);
    return;
  }
  if (typeof raw !== "object" || raw === null) return;
  const properties = known[at]!.shape;
  for (const [key, inside] of Object.entries(raw)) {
    if (!Object.hasOwn(properties, key)) {
      if (names.size < 100) {
        const name = key.replaceAll("\0", "").slice(0, 100).toWellFormed();
        names.add(at === "" ? name : `${at}.${name}`);
      }
    } else if (Object.hasOwn(known, key)) {
      collectUnknown(inside, key, names);
    }
  }
}

/** The values of an entry by the id of their field. */
export const valuesOf = ({ values }: Pick<SourceEntry, "values">) =>
  new Map(Object.entries(values));

export const isEmpty = (raw: SourceValue): boolean =>
  raw === null ||
  (typeof raw === "string" && raw.trim() === "") ||
  (Array.isArray(raw) && raw.length === 0);

/** Whether the field links to entries of a table of the file. */
export const linksInside = (
  field: SourceField,
): field is SourceField & { link: { table: string } } =>
  typeof field.link?.table === "string";

/** What is wrong about an entry of a table with these fields. Null when nothing is. */
export function checkEntry(
  fields: ReadonlyMap<string, SourceField>,
  entry: SourceEntry,
): { path: string[]; message: string } | null {
  for (const part of ["values", "hidden", "more"] as const) {
    for (const id of Object.keys(entry[part] ?? {})) {
      if (!fields.has(id)) {
        return { path: [part, id], message: "Not a field of the table." };
      }
    }
  }
  for (const [id, raw] of valuesOf(entry)) {
    const isIds = () =>
      Array.isArray(raw) &&
      raw.every(
        (to) => typeof to === "string" && to.length <= LONG_ID_MAX_LENGTH,
      );
    if (linksInside(fields.get(id)!) && raw !== null && !isIds()) {
      return {
        path: ["values", id],
        message: "Expected a list of ids of entries.",
      };
    }
  }
  return null;
}

export type LinkEnd = {
  /** Number of the link: that of the one of its two fields that comes first in the file. */
  link: number;
  /** Whether this is that field. */
  outgoing: boolean;
  /** Of the entries at the other end. */
  table: string;
  /** Whether one of those takes several links. */
  otherMultiple: boolean;
};
export const keyOf = (...ids: string[]) => JSON.stringify(ids);

/** The key of the field on the other side of a link, by that of each. Only one of the two may name the other. */
export function otherSides(
  tables: readonly Pick<SourceTable, "id" | "fields">[],
): Map<string, string> {
  const others = new Map<string, string>();
  for (const { id: table, fields } of tables) {
    for (const field of fields) {
      if (!linksInside(field) || field.link.otherSide == null) continue;
      const key = keyOf(table, field.id);
      const other = keyOf(field.link.table, field.link.otherSide);
      others.set(key, other);
      others.set(other, key);
    }
  }
  return others;
}

/** The fields that link to entries of the file, by keyOf(table, field). */
export function linkEnds(
  tables: readonly Pick<SourceTable, "id" | "fields">[],
): Map<string, LinkEnd> {
  const numbers = new Map<string, number>();
  const all = new Map<string, { table: string; field: SourceField }>();
  for (const { id: table, fields } of tables) {
    for (const field of fields) {
      numbers.set(keyOf(table, field.id), numbers.size);
      all.set(keyOf(table, field.id), { table, field });
    }
  }
  const others = otherSides(tables);
  const ends = new Map<string, LinkEnd>();
  for (const [key, { field }] of all) {
    if (!linksInside(field)) continue;
    const other = others.get(key);
    const own = numbers.get(key)!;
    const link = Math.min(own, other === undefined ? own : numbers.get(other)!);
    ends.set(key, {
      link,
      outgoing: link === own,
      table: field.link.table,
      otherMultiple:
        other === undefined || (all.get(other)!.field.link?.multiple ?? true),
    });
  }
  return ends;
}

/** The types of the format that a field of a base has likewise. */
export const isKnownType = (type: string): type is BaseFieldType =>
  KNOWN_TYPES.has(type);
const KNOWN_TYPES = new Set<string>([
  "text",
  "long_text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
  "url",
  "email",
  "link",
  "lookup",
  "created_at",
  "updated_at",
  "created_by",
  "updated_by",
  "file",
] satisfies BaseFieldType[]);
