import { z } from "zod";
import {
  BASE_VIEW_PRESENTATIONS,
  LOOKUP_AGGREGATIONS,
} from "@/lib/bases/rules";
import { COLORS } from "@/lib/catalogs/rules";
import {
  LONG_TEXT_VALUE_MAX_LENGTH,
  MAX_ENTRY_FILES,
  MAX_LINKS,
  type BaseFieldType,
} from "@/lib/fields/value";
import { FILE_NAME_MAX_LENGTH } from "@/lib/files/rules";
import { HIDDEN_TARGET } from "@/lib/pages/format/types";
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
  MAX_BASE_FORMULAS,
  MAX_BASE_FOLDERS,
  MAX_BASE_LINKS,
  MAX_BASE_PERSONS,
  MAX_BASE_TABLES,
  MAX_ENTRY_BYTES,
  MAX_FIELD_OPTIONS,
  MAX_FORMULA_CHARACTERS,
  MAX_STRUCTURE_BYTES,
  MAX_TABLE_FIELDS,
  MAX_TABLE_VIEWS,
  type BaseFileGap,
} from "./rules";

/**
 * The open format for a base: its tables with fields, options, entries and links, and the files at the
 * entries. Values stay as the source calls them: what they are in Qatlas One is decided by the mapping,
 * not here. Without database access.
 *
 * It is either this JSON alone, or a ZIP with it as base.json beside the contents of the files under
 * files/, as an export makes it (archive.ts).
 *
 * No id in it is one of the instance that reads it. Whatever lies outside of the file is told by its
 * name and with the id that it had, and what the account did not see is only a number.
 */

export const BASE_FORMAT = "qatlas-one-base";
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
    description:
      "The color in Qatlas One. Whoever reads the source translates it.",
  }),
  icon: z.string().max(60).optional().meta({
    description:
      "Name of a symbol of Qatlas One beside the color. One it does not have is left out.",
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

const counts = z.record(z.string(), z.int().min(0)).optional();
const personSchema = z.object({
  id: longId("Unique among the persons."),
  name: nameField("As shown."),
});
const NOT_IMPORTED = "The import does not take it over.";
const FROM_ARCHIVE =
  "Only an import of the ZIP takes it over, not that of base.json alone.";
const loose = (description: string) =>
  z.record(z.string(), z.unknown()).meta({ description });
const HIDDEN = `In the place of the id of something that the account did not see stands ${HIDDEN_TARGET}.`;

/** What an export tells of the base beside its tables. What of it no import takes over is in NOT_TAKEN. */
const viewSchema = z.object({
  id: longId("Unique among the views."),
  name: nameField("As shown."),
  shared: z.boolean().meta({
    description: "false: only of the account that made the file.",
  }),
  own: z.boolean().meta({ description: "Whether that account created it." }),
  presentation: nameField("table, list, gallery, board or chart."),
  options: loose(
    `filter, sort, group, fields, widths, summaries, imageField, cardSize and chart, in the form of the views in the API, with fields and options by their id. ${HIDDEN}`,
  ),
});
const commentSchema = z.object({
  id: longId("Unique among the comments."),
  entry: longId("Id of the entry of the table."),
  author: z.object({
    type: z.enum(["agent", "account"]),
    tokenName: z.string().nullable(),
    account: z.object({ id: z.string(), name: z.string() }).nullable(),
  }),
  body: z
    .string()
    .nullable()
    .meta({
      description: `Markdown, null once it is deleted. ${HIDDEN}`,
    }),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
});
const appDocument = loose(
  `Pages and blocks in the format of the apps, with tables, fields, views and rules by their id. ${HIDDEN}`,
);
const appViews = loose(
  "The views that the document names, by their id, as they were when it was published.",
);
const automationSchema = z.object({
  id: longId("Unique among the rules."),
  active: z.boolean(),
  pauseReason: z.string().nullable(),
  account: personSchema.nullable().meta({
    description: "For whom the rule acts.",
  }),
  createdAt: z.string(),
  trigger: loose(
    "What sets it off, in the form of the rules of a base in the API.",
  ),
  action: loose(
    "What it does, likewise. projectId and webhookId are null when the account did not see them.",
  ),
});
const workflowDocument = z.record(z.string(), z.unknown()).nullable().meta({
  description:
    "Its steps and connections, in the form of the workflows in the API. projectId and webhookId are null when the account did not see them.",
});
const workflowSchema = automationSchema
  .omit({ trigger: true, action: true })
  .extend({
    id: longId("Unique among the workflows. A rule has the same one."),
    name: z.string().meta({ description: "Empty for one without." }),
    account: personSchema.nullable().meta({
      description:
        "For whom it acts, of one that was never published who created it.",
    }),
    published: workflowDocument,
    draft: workflowDocument,
  });
const webhookSchema = z.object({
  id: longId("Unique among the webhooks."),
  origin: z.string().meta({
    description:
      "Scheme, host and port of its address. Path and query can hold a secret, so they are left out like the secret itself.",
  }),
  events: z.array(z.string()),
  tableIds: z.array(z.string()).nullable().meta({
    description: "null for all tables.",
  }),
  active: z.boolean(),
  pauseReason: z.string().nullable(),
  account: personSchema.nullable().meta({
    description: "For whom the webhook runs.",
  }),
  createdAt: z.string(),
});
const appSchema = z.object({
  id: longId("Unique among the apps."),
  name: nameField("As shown."),
  description: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  publishedAt: z.string().nullable(),
  published: z
    .object({ document: appDocument, views: appViews })
    .nullable()
    .meta({
      description:
        "What whoever uses it gets, without conditions and fixed values. null while it is not published, which only those who manage the base learn.",
    }),
  draft: z
    .object({ document: appDocument, updatedAt: z.string() })
    .nullable()
    .meta({ description: "null unless the account manages the base." }),
  versions: z
    .array(
      z.object({
        number: z.int(),
        publishedAt: z.string(),
        publishedBy: commentSchema.shape.author,
        document: appDocument,
        views: appViews,
      }),
    )
    .nullable()
    .meta({
      description:
        "Every published version as it was published, the last one first. null unless the account manages the base.",
    }),
});
const folderSchema = z.object({
  id: longId("Unique among the folders."),
  name: z
    .string()
    .min(1)
    .max(FILE_NAME_MAX_LENGTH)
    .refine(storable)
    .meta({ description: "As shown." }),
  parentId: longId(
    "Id of the folder that it lies in, null at the top.",
  ).nullable(),
});
const conversionSchema = z
  .object({
    from: nameField("The former type."),
    status: z.enum(["running", "blocked"]),
    total: z.int().min(0),
    done: z.int().min(0),
  })
  .meta({
    description: `Only while the values, or those that a lookup reads, are converted to type: how far it is, as the API of the base tells it. Entries whose value still has the former type have none. ${NOT_IMPORTED}`,
  });
const trashed = z.int().min(0);
const notIncludedSchema = z.object({
  parts: z.array(z.string()).meta({
    description:
      "What the base has and the file never does: trash, history, earlier_file_versions, automation_runs, webhook_deliveries, diagram_layout (the arrangement of the diagram of relations), access (members, groups and roles, and who has access to an app).",
  }),
  trash: z
    .object({
      tables: trashed,
      fields: trashed,
      entries: trashed,
      apps: trashed.nullable().meta({
        description: "null unless the account manages the base.",
      }),
    })
    .nullable()
    .meta({
      description:
        "How many objects the trash of the base holds, null unless the account may look into it. What went with a deleted table is not counted.",
    }),
});

/**
 * The format. An import only takes so much of each list, which is no part of what the format means: an export
 * writes all there is.
 */
function schemasOf(isImport: boolean) {
  const upTo = <T extends z.ZodType>(entry: T, max: number) =>
    isImport
      ? listOf(entry, max)
      : (z.array(entry) as unknown as ReturnType<typeof listOf<T>>);
  const most = (sentence: string) => (isImport ? ` ${sentence}` : "");

  const value = z
    .union([scalar, upTo(z.union([scalar, outsideTarget]), MAX_LINKS)])
    .nullable()
    .meta({
      description:
        "Text, number, true or false. date: YYYY-MM-DD. single_select: id of an option of the field, multi_select: a list of them. person: id of an entry of persons, or a list of them. file: a list of ids of files. link: a list in its order, with the ids of the linked entries, or { id, name } for whatever is not in the file. lookup, formula and other computed types: the value as it was, where an option or a person that a lookup reads is { id, name }. null or an empty list for an empty value.",
    });
  const field = z.object({
    id: idField("Unique within the table."),
    name: nameField("As shown."),
    description,
    type: nameField(
      "text, long_text, number, date, checkbox, single_select, multi_select, person, url, email, link, lookup, file, button, created_at, updated_at, created_by or updated_by. Any other type is taken as text, such as datetime and list, which only formulas result in. A button has no value.",
    ),
    sourceType: nameField(
      "What the source calls the type. formula without a formula: the account did not see all that it reads.",
    ).optional(),
    format: numberFormat.nullable().optional().meta({
      description: "How a number is shown, plain without it.",
    }),
    required: z.boolean().optional(),
    defaultValue: value.optional(),
    options: upTo(optionSchema, MAX_FIELD_OPTIONS)
      .optional()
      .meta({
        description: `Of single_select and multi_select, in their order.${most(`At most ${MAX_FIELD_OPTIONS}.`)}`,
      }),
    formula: text
      .nullable()
      .optional()
      .meta({
        description: `The formula as the source writes it, in Qatlas One with the ids of the fields. type is that of its result then, and the values are the results. Only one of a base of Qatlas One, as source tells it, is calculated here. Any other one stays text${isImport ? `, and so do those behind the first ${MAX_BASE_FORMULAS} and behind the first ${MAX_FORMULA_CHARACTERS} characters of all of them together` : ""}.`,
      }),
    link: linkSchema
      .nullable()
      .optional()
      .meta({ description: "Only of link." }),
    lookup: lookupSchema
      .nullable()
      .optional()
      .meta({ description: "Only of lookup." }),
    label: z.string().optional().meta({
      description:
        "What a button says. The import does not take over the rule that it sets off.",
    }),
    conversion: conversionSchema.optional(),
  });
  const entry = z.object({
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
        "By the id of a link, lookup or file field: how many linked targets or files the account did not see. A field without any that it saw has no value then.",
    }),
    more: counts.meta({
      description:
        "By the id of a lookup field: how many values its list lacks at the end.",
    }),
    unavailable: counts.meta({
      description:
        "By the id of a file field: how many more files are in the trash.",
    }),
    formulas: z
      .record(
        z.string(),
        z.object({
          status: z.enum(["error", "unavailable", "not_calculated"]),
          code: z.string().optional(),
          message: z.string().optional(),
        }),
      )
      .optional()
      .meta({
        description:
          "By the id of a field with a formula: why it has no value although it is not empty. unavailable: it depends on something that the account did not see, or that is gone.",
      }),
    attachments: z
      .object({
        files: upTo(longId("Id of a file."), MAX_ENTRY_FILES),
        hidden: z.int().min(0),
        unavailable: z.int().min(0),
      })
      .optional()
      .meta({
        description: `The files attached to the entry itself, in their order, with how many more the account did not see and how many are in the trash. ${FROM_ARCHIVE}`,
      }),
    createdAt: instant("When it was created."),
    createdBy: longId("Id of an entry of persons.").nullable().optional(),
    updatedAt: instant("When it was changed last."),
    updatedBy: longId("Id of an entry of persons.").nullable().optional(),
  });
  const table = z.object({
    id: idField("Unique among the tables."),
    name: nameField("As shown."),
    description,
    fields: upTo(field, MAX_TABLE_FIELDS).meta({
      description: `In their order, the first one names an entry.${most(`At most ${MAX_TABLE_FIELDS}.`)}`,
    }),
    entries: upTo(entry, MAX_BASE_ENTRIES)
      .default([])
      .meta({
        description: `In their order.${most(`At most ${MAX_BASE_ENTRIES} in all tables together, each with at most ${MAX_ENTRY_BYTES} bytes, and at most ${MAX_BASE_LINKS} links.`)}`,
      }),
    comments: z
      .array(commentSchema)
      .optional()
      .meta({
        description: `On the entries, those of one behind each other by their time. ${NOT_IMPORTED}`,
      }),
    views: z
      .array(viewSchema)
      .optional()
      .meta({
        description: `The saved views in their order, shared ones and those of the account that made the file. An import adds them for whoever imports, without whatever they name that does not come. Each comes only once into a base from the same source, also when another member has imported it.${most(`At most ${MAX_TABLE_VIEWS}.`)}`,
      }),
  });
  const file = z.object({
    id: longId("Unique among the files."),
    name: z
      .string()
      .min(1)
      .max(FILE_NAME_MAX_LENGTH)
      .refine(storable)
      .meta({ description: "With its extension." }),
    size: z
      .int()
      .min(0)
      .nullable()
      .optional()
      .meta({ description: "In bytes." }),
    contentType: nameField("Media type.").nullable().optional(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable()
      .optional(),
    path: z
      .string()
      .max(500)
      .regex(/^files\/[^\\]{1,1024}$/)
      .refine(
        (path) =>
          storable(path) &&
          path.split("/").every((part) => !["", ".", ".."].includes(part)),
        "Not a path below files/.",
      )
      .nullable()
      .optional()
      .meta({
        description:
          "In the ZIP, below files/. An archive of Qatlas One names in missing.json what it could not add there. null for a file without a released version, and in the export of a personal area for one of another place.",
      }),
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
    version: z.int().optional().meta({
      description: "Number of the version that all of this is about.",
    }),
    folderId: longId(
      `Only of a file of the base itself: the id of its folder, null at the top. ${FROM_ARCHIVE}`,
    )
      .nullable()
      .optional(),
  });
  const base = z.object({
    name: nameField("As shown."),
    description,
    id: longId("Its id in the source.").optional(),
    archived: z.boolean().optional(),
    timeZone: z
      .string()
      .optional()
      .meta({
        description: `IANA name. What times in the formulas read as. ${NOT_IMPORTED}`,
      }),
    symbol: loose(
      `What stands beside the name: icon, color, showsImage and image with contentType and data as Base64. null without one. ${NOT_IMPORTED}`,
    )
      .nullable()
      .optional(),
  });
  const document = z.object({
    format: z.literal(BASE_FORMAT),
    formatVersion: z.literal(BASE_FORMAT_VERSION),
    exportedAt: instant("When the file was made."),
    exportedBy: personSchema.optional().meta({
      description: "The account whose rights decided about the content.",
    }),
    source: nameField(
      "Where the base comes from, for example seatable:inventory. The same at every import from there, because the ids only count within it. qatlas-one: with the id of the base is what an export of Qatlas One says, and that its formulas are in the language of Qatlas One.",
    ),
    base,
    notIncluded: notIncludedSchema.optional().meta({
      description: "What is missing in an export of Qatlas One.",
    }),
    tables: upTo(table, MAX_BASE_TABLES).meta({
      description: `In their order.${most(`At most ${MAX_BASE_TABLES}.`)}`,
    }),
    automations: z
      .array(automationSchema)
      .nullable()
      .optional()
      .meta({
        description: `The rules of the base, the oldest first: of its workflows those that are a trigger and a single action, as they are published. null unless the account manages the base. ${NOT_IMPORTED}`,
      }),
    workflows: z
      .array(workflowSchema)
      .nullable()
      .optional()
      .meta({
        description: `All workflows of the base with what is published and what is being changed, null for none, the oldest first. null unless the account manages the base. ${NOT_IMPORTED}`,
      }),
    webhooks: z
      .array(webhookSchema)
      .nullable()
      .optional()
      .meta({
        description: `Without their secrets, the oldest first. null unless a signed-in person who manages the base made the file. ${NOT_IMPORTED}`,
      }),
    apps: z
      .array(appSchema)
      .optional()
      .meta({
        description: `In their order, for whoever does not manage the base only those that are published. ${NOT_IMPORTED}`,
      }),
    persons: upTo(personSchema, MAX_BASE_PERSONS)
      .default([])
      .meta({
        description: `Whom the entries name.${most(`At most ${MAX_BASE_PERSONS}.`)}`,
      }),
    folders: z
      .array(folderSchema)
      .optional()
      .meta({
        description: `The folders for the files of the base. ${FROM_ARCHIVE}`,
      }),
    files: upTo(file, MAX_BASE_FILES)
      .default([])
      .meta({
        description: `Those that the entries name, in an export also all others of the base.${most(`At most ${MAX_BASE_FILES}.`)}`,
      }),
  });
  return { value, field, entry, table, file, base, document };
}
const described = schemasOf(true);

const isLink = (field: { type: string }) => field.type === "link";

/** What the ids of the structure have to be to each other. */
function checkStructure(
  file: {
    persons: { id: string }[];
    files: { id: string }[];
    folders?: { id: string }[];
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
  once(file.folders ?? [], ["folders"]);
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

/** The whole file, as it is described for whoever makes one to import it. */
export const baseFormatSchema = described.document
  .superRefine((file, ctx) => checkStructure(file, ctx))
  .meta({
    description: `A base in the open format ${BASE_FORMAT}. At most ${MAX_BASE_FILE_BYTES / 1024 / 1024} MiB, of which everything but the entries, comments and apps at most ${MAX_STRUCTURE_BYTES / 1024 / 1024} MiB. A property that is not described here is ignored, and the import tells its name. An entry with files names them by their id, a ZIP holds this as base.json and the files at their path. What it holds below files/ has to be named here, and a file whose content has another size or checksum than files says stays out.`,
  });
export type BaseFile = z.output<typeof baseFormatSchema>;

/** The same as an export writes it, without the limits of an import. */
export const baseExportSchema = schemasOf(false)
  .document.superRefine((file, ctx) => checkStructure(file, ctx))
  .meta({
    description: `A base in the open format ${BASE_FORMAT}, base.json of its export.`,
  });

/** What the import reads. The rest it neither checks nor keeps, so nothing in there refuses a file. */
export const entrySchema = described.entry.omit({
  attachments: true,
  formulas: true,
  unavailable: true,
});
/** The same of an entry in an archive, which brings its files along. */
export const archivedEntrySchema = described.entry.omit({ formulas: true });
const fieldSchema = described.field
  .omit({ conversion: true })
  // Nothing about a button refuses a file.
  .extend({ label: z.string().refine(storable).optional().catch(undefined) });

const storedViewSchema = viewSchema
  .pick({ id: true, name: true, shared: true, options: true })
  .extend({ presentation: z.enum(BASE_VIEW_PRESENTATIONS) });
export type SourceView = z.output<typeof storedViewSchema>;
/** Of a value as it was parsed. No view is nested any deeper. */
const isStorable = (value: unknown, depth = 20): boolean =>
  typeof value === "string"
    ? storable(value)
    : typeof value !== "object" ||
      value === null ||
      (depth > 0 &&
        Object.entries(value).every(
          ([key, one]) => storable(key) && isStorable(one, depth - 1),
        ));
const viewsIn = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : []);
/** One that is not as described stays out, as when nothing was read of any. */
function readViews(raw: unknown): SourceView[] {
  const views = new Map<string, SourceView>();
  for (const one of viewsIn(raw).slice(0, MAX_TABLE_VIEWS)) {
    const { data } = storedViewSchema.safeParse(one);
    if (data && isStorable(data.options) && !views.has(data.id))
      views.set(data.id, data);
  }
  return [...views.values()];
}
const tableSchema = described.table
  .omit({ comments: true })
  .extend({ views: z.unknown().transform(readViews).optional() });

const restSchema = described.document
  .omit({
    exportedBy: true,
    notIncluded: true,
    automations: true,
    workflows: true,
    webhooks: true,
    apps: true,
    folders: true,
  })
  .extend({
    base: described.base
      .pick({ name: true, description: true })
      // Only for what formulas result in.
      .extend({
        timeZone: z.string().refine(storable).optional().catch(undefined),
      }),
    files: listOf(
      described.file.omit({ version: true, folderId: true }),
      MAX_BASE_FILES,
    ).default([]),
    tables: listOf(
      tableSchema.extend({
        fields: listOf(fieldSchema, MAX_TABLE_FIELDS),
        entries: z.array(z.never()).optional(),
      }),
      MAX_BASE_TABLES,
    ),
  });
/** The file without its entries, which are cut out before it is parsed. */
export const structureSchema = restSchema.superRefine((file, ctx) =>
  checkStructure(file, ctx),
);
/** The same of the one in an archive. */
export const archivedStructureSchema = restSchema
  .extend({
    files: listOf(
      described.file.omit({ version: true }),
      MAX_BASE_FILES,
    ).default([]),
    folders: listOf(folderSchema, MAX_BASE_FOLDERS).default([]),
  })
  .superRefine((file, ctx) => checkStructure(file, ctx));

export type SourceEntry = z.output<typeof archivedEntrySchema>;
export type SourceValue = z.output<typeof described.value>;
export type SourceField = z.output<typeof fieldSchema> & {
  /** Calculated in the source, which is a base of Qatlas One: its formula is in the language of Qatlas One. */
  ownFormula?: true;
};
export type SourceOption = z.output<typeof optionSchema>;
export type SourcePerson = z.output<typeof personSchema>;
export type SourceFile = Omit<z.output<typeof described.file>, "version"> & {
  /** Only of an archive: why it does not bring the content along. */
  gap?: BaseFileGap;
};
export type SourceFolder = z.output<typeof folderSchema>;
export type SourceTable = {
  id: string;
  name: string;
  description?: string;
  fields: SourceField[];
  entryCount: number;
  views?: SourceView[];
};
/** What is kept of a file beside its entries. */
export type BaseStructure = {
  base: { name: string; description?: string; timeZone?: string };
  persons: SourcePerson[];
  files: SourceFile[];
  tables: SourceTable[];
  /**
   * Only of an archive: the folders of its files. Without it only the names of files are known, so that they
   * become text.
   */
  folders?: SourceFolder[];
  /** Properties that this version does not know. */
  ignored: string[];
  /** Properties of the format that no import takes over and the file has, such as tables.views. */
  notTaken: string[];
};

const known: Record<string, z.ZodObject> = {
  "": described.document,
  base: described.base,
  tables: described.table,
  fields: described.field,
  options: optionSchema,
  link: linkSchema,
  lookup: lookupSchema,
  entries: described.entry,
};
/**
 * Of these, what the import does not take over. false: only about the file or the entry, nobody misses it.
 * What an archive changes about it is in FROM_ARCHIVES.
 */
const NOT_TAKEN: Record<string, Record<string, boolean>> = {
  "": {
    exportedBy: false,
    notIncluded: false,
    automations: true,
    workflows: true,
    webhooks: true,
    apps: true,
    folders: true,
  },
  base: { id: false, archived: false, timeZone: true, symbol: true },
  tables: { comments: true },
  fields: { conversion: false },
  entries: { attachments: true, formulas: false, unavailable: false },
};
/** Of these, what only comes with an archive, as LeftOut names it. */
export const FROM_ARCHIVES = ["entries.attachments", "folders"] as const;
const holdsNothing = (value: unknown) =>
  value === null || (Array.isArray(value) && value.length === 0);

/** Properties of a file that do not come, by their name with where they are. */
export type LeftOut = {
  /** The format does not know them. */
  unknown: Set<string>;
  notTaken: Set<string>;
};
/** Adds them. at is a key of known. */
export function collectLeftOut(
  raw: unknown,
  at: keyof typeof known,
  names: LeftOut,
): void {
  if (Array.isArray(raw)) {
    for (const entry of raw) collectLeftOut(entry, at, names);
    return;
  }
  if (typeof raw !== "object" || raw === null) return;
  const properties = known[at]!.shape;
  for (const [key, inside] of Object.entries(raw)) {
    const isTold = (NOT_TAKEN[at] ?? {})[key];
    if (!Object.hasOwn(properties, key)) {
      if (names.unknown.size < 100) {
        const name = key.replaceAll("\0", "").slice(0, 100).toWellFormed();
        names.unknown.add(at === "" ? name : `${at}.${name}`);
      }
    } else if (isTold !== undefined) {
      if (isTold && !holdsNothing(inside)) {
        names.notTaken.add(at === "" ? key : `${at}.${key}`);
      }
    } else if (Object.hasOwn(known, key)) {
      collectLeftOut(inside, key, names);
    }
  }
}

/** Whether some of the views are not those that readViews has found. */
export const lacksViews = (
  raw: unknown,
  tables: readonly Pick<SourceTable, "views">[],
): boolean =>
  viewsIn((raw as { tables?: unknown }).tables).some(
    (table, i) =>
      viewsIn((table as { views?: unknown }).views).length >
      (tables[i]?.views?.length ?? 0),
  );

/** What an export of Qatlas One names as the source, see src/lib/export/base.ts. */
const EXPORTED = /^qatlas-one:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isExport = ({ source }: { source: string }) =>
  EXPORTED.test(source);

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
  for (const part of ["values", "hidden", "more", "unavailable"] as const) {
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
  "button",
] satisfies BaseFieldType[]);
