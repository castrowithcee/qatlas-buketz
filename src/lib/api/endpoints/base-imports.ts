import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import { SLASH_DATES } from "@/lib/bases/cell-text";
import { BASE_FIELD_TYPES } from "@/lib/fields/value";
import { CSV_ENTRY_PARTS, CSV_FIELD_TYPES } from "@/lib/import/bases/csv";
import {
  BASE_FORMAT,
  BASE_FORMAT_VERSION,
  baseFormatSchema,
} from "@/lib/import/bases/format";
import {
  BASE_EXCEPTIONS,
  BASE_EXECUTION_RESULTS,
  BASE_FILE_STATES,
  BASE_IMPORT_ERRORS,
  BASE_IMPORT_FORMATS,
  BASE_IMPORT_STATUSES,
  BASE_MAPPING_ACTIONS,
  BASE_MAPPING_KINDS,
  BASE_MAPPING_REASONS,
  BASE_NOTICES,
  BASE_PREVIEW_OUTCOMES,
  BASE_PROBLEM_CODES,
  BASE_RECONCILED_OUTCOMES,
  BASE_STRUCTURE_GAPS,
  MAX_BASE_ENTRIES,
  MAX_BASE_FILE_BYTES,
  MAX_ENTRY_EXCEPTIONS,
  SOURCE_MAX_LENGTH,
} from "@/lib/import/bases/rules";
import { CSV_DELIMITERS, CSV_MAX_COLUMNS } from "@/lib/import/csv";
import { MAX_ARCHIVE_ENTRIES, MAX_INPUT_BYTES } from "@/lib/reader/protocol";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { numberFormatSchema } from "./base-fields";
import { skippedRowListQuerySchema, skippedRowSchema } from "./uebernahme";

const MB = 1024 * 1024;
const untrusted = (description: string) =>
  z.string().meta({ description: `${description} Untrusted content.` });

const stateShape = {
  id: z.uuid(),
  baseId: z.uuid(),
  format: z.enum(BASE_IMPORT_FORMATS),
  status: z.enum(BASE_IMPORT_STATUSES).meta({
    description:
      "uploading: takes the file. reading: it is being read. analyzed: the columns of a CSV file are known, and it waits to be read with those that were chosen. read: has no preview for its current mapping. previewing: the preview is being made. previewed: the preview is complete. executing: it is being written and then compared with the source, execution tells how far. executed: done, also when it left out something. failed: see errorCode; when summary is not null, its execution stopped and can be requested again. A step that makes no progress for minutes can be requested again.",
  }),
  errorCode: z.enum(BASE_IMPORT_ERRORS).nullable().meta({
    description:
      "Why it failed, null otherwise. invalid_json, invalid_format, invalid_csv, too_large: see error. format_newer: the file has a newer version of the format. archive_password, archive_damaged, archive_unreadable: the ZIP cannot be opened. archive_too_large: it has too many entries or unpacks to too much. archive_entries: it has a path twice, or files/ does not hold what base.json names. unsafe_path: a path is absolute, too long, leads upwards or holds what no path should, or an entry is a link. content_missing: it is not in the storage any more. base_archived: bring the base back. base_locked: unlock it. base_restricted: the account may not change the base. storage_limit_reached: the workspace has reached the limit of its storage, make room or ask an instance admin for a higher one, then request the same step again. internal: request the same step again. A file that is wrong goes into a new import, a CSV file can also be read again with other settings.",
  }),
  tableCount: z.int().nullable().meta({
    description: "Tables in the file, null until it was read.",
  }),
  entryCount: z.int().nullable().meta({
    description: "Entries of all tables, null likewise.",
  }),
  linkCount: z.int().nullable().meta({
    description:
      "Links between them, null likewise. One that both ends name counts once.",
  }),
  version: z.int().meta({
    description:
      "Needed to change or discard it. Counts every change of the status too, but not the content while it is uploading. It also goes up while the execution adds tables, fields and options.",
  }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  expiresAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC, null once it is executed. An import that is not executed by then is deleted with everything uploaded. Requesting its next step extends it.",
  }),
};
/** The answer to a write. It is stored for repetitions, so it carries nothing that was uploaded. */
export const baseImportStateSchema = z.object(stateShape);

const columnNumber = z.int().min(1).max(CSV_MAX_COLUMNS).meta({
  description: "From 1.",
});
const decimalSeparator = z.enum([",", "."]).meta({
  description: "Before the decimals. The other one stands between thousands.",
});
const slashDates = z.enum(SLASH_DATES).meta({
  description: "How a date with slashes is written.",
});
const columnSchema = z.discriminatedUnion("to", [
  z.strictObject({ column: columnNumber, to: z.enum(CSV_ENTRY_PARTS) }),
  z.strictObject({
    column: columnNumber,
    to: z.literal("field"),
    name: z.string().max(200).optional().meta({
      description: "Name of the field, that of the column without it.",
    }),
    type: z.enum(CSV_FIELD_TYPES).default("text"),
    format: numberFormatSchema.nullable().optional().meta({
      description: "Only of a number, plain without it.",
    }),
  }),
]);
const csvShape = {
  delimiter: z.enum(CSV_DELIMITERS),
  rows: z.int().meta({ description: "Number of data rows." }),
  decimalSeparator,
  slashDates,
  listSeparator: z.literal("|").optional().meta({
    description:
      "Only of a CSV export of Qatlas One, which separates the options of a value with | and writes \\| for one in a name.",
  }),
  columns: z
    .array(
      z.object({
        column: z.int(),
        name: untrusted("From the header row."),
        examples: z.array(z.string()).meta({
          description: "A few values, shortened. Untrusted content.",
        }),
        to: z.enum([...CSV_ENTRY_PARTS, "field"]),
        type: z.enum(CSV_FIELD_TYPES),
        format: numberFormatSchema.nullable(),
      }),
    )
    .meta({
      description:
        "With what name and values suggest: whether it holds the ids of the rows or becomes a field, and of which type.",
    }),
};
const outcomes = Object.fromEntries(
  BASE_PREVIEW_OUTCOMES.map((outcome) => [outcome, z.int()]),
) as Record<(typeof BASE_PREVIEW_OUTCOMES)[number], z.ZodInt>;

const both = (source: string, base: string) =>
  z.object({
    source: z.int().meta({ description: source }),
    base: z.int().meta({ description: base }),
  });
const countedShape = {
  entries: both("Entries in the source.", "Those of them that are in the base.")
    .extend({
      different: z.int(),
      missing: z.int(),
      skipped: z.int(),
    })
    .meta({
      description:
        "different: in the base, but lacks or differs in something. missing: not in the base, the execution tells why. skipped: in a table that is left out, or in the trash.",
    }),
  values: both(
    "Values that are not empty.",
    "Values in the fields that the source names for the entry.",
  ),
  links: both(
    "Links that the entries name, at each end that does.",
    "Links of the entries in the fields that the source names for them.",
  ),
  files: both(
    "Files that the entries name, in a field that takes files or attached to the entry, at each of them.",
    "Files of the entries there that the account sees.",
  )
    .optional()
    .meta({ description: "Not there for an import of an earlier release." }),
  exceptions: z.int().meta({
    description: "What did not come as the source says it, as in the preview.",
  }),
  absentEntries: z.int().meta({
    description:
      "Entries of earlier imports from the same source that this one does not name. Nothing happens to them.",
  }),
};

const FILE_STATES =
  "new: comes with the import. same: is there with the content that the source tells. different: is there with another content, which only overwriting replaces. missing_file: the archive has no content for it, or the import is no archive. damaged_file: its content has another size or checksum than the archive says. large_file: it is larger than this instance takes. unavailable_file: an earlier import made it, but the account does not see it now.";
const fileCounts = z
  .object(
    Object.fromEntries(
      BASE_FILE_STATES.map((state) => [state, z.int()]),
    ) as Record<(typeof BASE_FILE_STATES)[number], z.ZodInt>,
  )
  .optional()
  .meta({
    description: `The files that the entries name where files can come, and all that belong to the base of the source, each once, by their state in /api/v1/base-imports/{importId}/files. Not there for an import of an earlier release. ${FILE_STATES}`,
  });

export const baseImportSchema = z.object({
  ...stateShape,
  source: z.string().nullable().meta({
    description:
      "As sent, or as the file names it, null until it was read then. Untrusted content.",
  }),
  error: z
    .object({
      path: z.string().meta({
        description: "Names of the format and positions from 0, or a setting.",
      }),
      message: z.string(),
    })
    .nullable()
    .meta({
      description: "Where the file is wrong. May hold untrusted content.",
    }),
  sourceBase: z
    .object({ name: z.string(), description: z.string().nullable() })
    .nullable()
    .meta({
      description:
        "What the source calls the base. The base of the import keeps its name. Untrusted content.",
    }),
  ignored: z.array(z.string()).nullable().meta({
    description:
      "Properties of the file that this version does not know and leaves out, such as tables.color. Untrusted content.",
  }),
  notImported: z.array(z.string()).nullable().meta({
    description:
      "Properties of the format that the file has and an import does not take over, such as tables.comments, automations and apps. tables.views when some of them are not as described or too many. Without an archive also entries.attachments and folders.",
  }),
  csv: z
    .object({
      ...csvShape,
      reading: z
        .object({ columns: z.array(z.unknown()) })
        .loose()
        .nullable()
        .meta({
          description: "The settings it was read with, as in POST reading.",
        }),
      unmappedColumns: z.array(z.string()).nullable().meta({
        description:
          "Names of the columns that are not taken over. Untrusted content.",
      }),
      missingOriginId: z.boolean().nullable().meta({
        description:
          "true: no column is mapped to originId, so another import of this file creates every entry again.",
      }),
      skippedRows: z.int().nullable().meta({
        description:
          "Rows that were left out, see /api/v1/base-imports/{importId}/skipped-rows.",
      }),
    })
    .nullable()
    .meta({
      description:
        "null unless it is a CSV file that was looked at. The fields after columns are null until it was read as entries.",
    }),
  summary: z
    .object({
      ...outcomes,
      exceptions: z.int(),
      newTables: z.int(),
      newFields: z.int(),
      newOptions: z.int(),
      newViews: z.int().optional().meta({
        description:
          "Saved views that no import has added yet: each comes only once into a base from the same source, also when another member has imported it. Not there for an import of an earlier release.",
      }),
      files: fileCounts,
      needsManage: z.boolean().meta({
        description:
          "Whether the import adds tables, fields or options, which needs the permission to manage the base.",
      }),
      tables: z.array(
        z.object({
          table: untrusted("Id in the source."),
          name: untrusted("In the source."),
          action: z.enum(BASE_MAPPING_ACTIONS),
          target: z.uuid().nullable(),
          ...outcomes,
          exceptions: z.int(),
        }),
      ),
    })
    .nullable()
    .meta({
      description:
        "Totals of the preview: entries by outcome, exceptions of them, and what is added to the structure. The mapping lists that by action new. null while there is no complete preview for the current mapping.",
    }),
  execution: z
    .object({
      remaining: z.int().meta({
        description:
          "Entries that are not complete yet, 0 once it is executed.",
      }),
      created: z.int(),
      unchanged: z.int(),
      overwritten: z.int(),
      rejected: z.int(),
      skipped: z.int(),
      problems: z.int(),
    })
    .nullable()
    .meta({
      description:
        "How far the execution is: entries by result, and problems. null until the preview is executed.",
    }),
  reconciliation: z
    .object({
      ...countedShape,
      structure: z
        .array(
          z.object({
            kind: z.enum(BASE_MAPPING_KINDS),
            table: z.string().nullable(),
            field: z.string().nullable(),
            source: untrusted("Its id in the source."),
            name: untrusted("In the source."),
            reason: z.enum(BASE_STRUCTURE_GAPS).meta({
              description:
                "missing: it was not added. not_required, no_default, still_active: it is there without that setting of the source.",
            }),
          }),
        )
        .meta({
          description:
            "Tables, fields and options that the import was to add and that are not in the base as they should be. That happens when the permission to manage the base ends meanwhile, or for a default without a counterpart.",
        }),
      contents: both(
        "Files of an archive that come with it, each once.",
        "Those of them that the account sees in the base, or wherever they were moved.",
      )
        .extend({ different: z.int(), missing: z.int() })
        .optional()
        .meta({
          description:
            "The files themselves, whatever names them. different: there, but not with the size and checksum of the source. missing: not there for the account, see the state of the file. Not there for an import of an earlier release.",
        }),
      folders: both("Folders in the archive.", "Those of them in the base.")
        .optional()
        .meta({
          description: "Not there for an import of an earlier release.",
        }),
      views: both(
        "Saved views of the tables that come.",
        "Those of them that the account sees in the base.",
      )
        .extend({ incomplete: z.int() })
        .optional()
        .meta({
          description:
            "incomplete: those that name something without a counterpart in the base, which is left out of them, or that no table takes. Not there for an import of an earlier release.",
        }),
      results: z
        .object({ compared: z.int(), different: z.int() })
        .optional()
        .meta({
          description:
            "Results of formulas at the entries. Only those are compared for which the source says one, and that nothing decides about but entries that came as a whole: no time, person or other time zone. Each that differs is an exception other_result of its entry. Not there for an import of an earlier release.",
        }),
      tables: z.array(
        z.object({
          table: untrusted("Id in the source."),
          name: untrusted("In the source."),
          action: z.enum(BASE_MAPPING_ACTIONS),
          tableId: z.uuid().nullable(),
          ...countedShape,
          fields: z.array(
            z.object({
              field: untrusted("Id in the source."),
              name: untrusted("In the source."),
              action: z.enum(BASE_MAPPING_ACTIONS),
              fieldId: z.uuid().nullable(),
              source: z.int().meta({
                description:
                  "Entries with a value in the source, of a link field its links and of one with files these.",
              }),
              base: z.int().nullable().meta({
                description:
                  "The same in the base, only for entries where the source says something about the field. null for a field that Qatlas One fills itself.",
              }),
            }),
          ),
        }),
      ),
    })
    .nullable()
    .meta({
      description:
        "What the source holds and what is in the base, read from the base itself when the execution was over. Once a complete import left nothing out, source and base are the same everywhere. null while the import is not executed. Rows of a CSV file that were left out are not part of the source, see csv.skippedRows.",
    }),
});
export const BASE_IMPORT_FIELDS = Object.keys(baseImportSchema.shape);
export const BASE_IMPORT_CORE_FIELDS = [
  "id",
  "source",
  "format",
  "status",
  "entryCount",
  "version",
] as const;
export const baseImportListQuerySchema = listQuery(
  BASE_IMPORT_FIELDS,
  BASE_IMPORT_CORE_FIELDS,
);
export const baseImportCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
export const baseImportParamsSchema = z.object({ importId: z.uuid() });
/** Of the mapping, the preview and the skipped rows. */
export const baseImportNumberSchema = z.object({ number: z.int().min(1) });

export const baseImportCreationSchema = z.discriminatedUnion("format", [
  z.strictObject({
    format: z.literal(BASE_FORMAT).meta({
      description: "A file in the open format, which names its source itself.",
    }),
  }),
  z.strictObject({
    format: z.literal("csv"),
    source: z
      .string()
      .trim()
      .min(1)
      .max(SOURCE_MAX_LENGTH)
      .refine(
        (source) => source.isWellFormed() && !/\p{Cc}/u.test(source),
        "Without control characters.",
      )
      .meta({
        description: `Name of the table in the source, 1 to ${SOURCE_MAX_LENGTH} characters. The same at every import of it into this base, because fields, options and entries are found again by it.`,
      }),
  }),
]);
export const baseContentSchema = z.object({
  bytes: z.int().meta({ description: "Size of what the import holds now." }),
});

export const baseReadingSchema = z.strictObject({
  version: versionField,
  csv: z
    .strictObject({
      delimiter: z.enum(CSV_DELIMITERS).optional().meta({
        description:
          "Without it, the one of the last look at the file, or the one that splits the header row into the most columns.",
      }),
      decimalSeparator: decimalSeparator.optional(),
      slashDates: slashDates.optional(),
      listSeparator: z.string().min(1).max(5).optional().meta({
        description:
          "Between several options in a value. Without it | for a CSV export of Qatlas One, else a comma.",
      }),
      tableName: z.string().trim().min(1).max(200).optional().meta({
        description: "Name of a new table, the source without it.",
      }),
      columns: z
        .array(columnSchema)
        .min(1)
        .max(CSV_MAX_COLUMNS)
        .optional()
        .meta({
          description:
            "What the columns become, each once. Columns that are not named are not taken over. Without columns the file is only looked at.",
        }),
    })
    .optional()
    .meta({
      description:
        "Only for a CSV file. What is left out comes from the last look at it.",
    }),
});

const objectShape = {
  kind: z.enum(BASE_MAPPING_KINDS),
  table: z.string().max(200).nullable().meta({
    description:
      "Id of the table in the source, only for a field and an option. Untrusted content.",
  }),
  field: z.string().max(200).nullable().meta({
    description:
      "Id of the field in the source, only for an option. Untrusted content.",
  }),
  source: z.string().max(200).meta({
    description: "Its id in the source. Untrusted content.",
  }),
};
const actionField = z.enum(BASE_MAPPING_ACTIONS).meta({
  description:
    "new: the import adds it, never a person. existing: it is target. skip: it is left out, and so is everything in it; a value that names a skipped option or person has an exception.",
});
const targetField = z.uuid().nullable().meta({
  description:
    "Only for existing: id of a table of the base, of a field of the table that this one is mapped to, of an active option of that field, or of an account that sees the base. A table and a field take one of the source, options and persons several.",
});
const typeField = z.enum(BASE_FIELD_TYPES).nullable().meta({
  description:
    "Of a new field, null otherwise. A text takes any value, everything else has to fit the type in the source. file only from an archive and for a field with files, formula only for one of a base of Qatlas One, button only for a button.",
});
const mappingItemShape = {
  ...objectShape,
  name: untrusted("As the source calls it."),
  action: actionField,
  target: targetField,
  type: typeField,
  because: z.enum(BASE_MAPPING_REASONS).meta({
    description:
      "decision: somebody decided. origin: an earlier import from this source made it. name: the only one of the same name. other_side: the field on the other side of a link that is there. none: nothing was found, or its table is left out.",
  }),
  notices: z.array(z.enum(BASE_NOTICES)).meta({
    description:
      "formula: it is not calculated here, because it is in another language or names something that does not come. The results come as values and the formula into the description. formula_changed: the formula of the field in the base is another one than in the source, and stays. unknown_type: the type is not known here, the values come as text. computed_type: Qatlas One fills such a field itself, so the values of the source come as a date or text. files: the names of the files come as text, with their address if there is one, because the import is no archive or the field takes text. outside_link: it leads out of the file, so the names of what it links to come as text. lookup_as_text: what it reads does not come, the values come as text. target_left_out: it links to a table that is left out and is left out as well. other_side_apart: the field and the one on the other side do not belong together in the base, each shows the links on its own. text_shortened: name or description is too long. name_field_added: no field of the table can name an entry, so one is added in front.",
  }),
  newName: z.string().nullable().meta({
    description: "What a new table or field is called. Untrusted content.",
  }),
  newDescription: z.string().nullable().meta({
    description:
      "Its description, with the formula or the unknown type of the source. Untrusted content.",
  }),
};
export const BASE_MAPPING_FIELDS = Object.keys(mappingItemShape);
export const baseMappingListQuerySchema = listQuery(
  BASE_MAPPING_FIELDS,
  BASE_MAPPING_FIELDS,
).extend({
  kind: z.enum(BASE_MAPPING_KINDS).optional(),
  action: z.enum(BASE_MAPPING_ACTIONS).optional(),
  table: z.string().max(200).optional().meta({
    description: "Id of a table in the source: only it and what is in it.",
  }),
});

const MAX_DECISIONS = 1000;
export const baseMappingChangeSchema = z.strictObject({
  version: versionField,
  entries: z
    .array(
      z.strictObject({
        ...objectShape,
        table: objectShape.table.default(null),
        field: objectShape.field.default(null),
        action: actionField,
        target: targetField.default(null),
        type: typeField.default(null),
      }),
    )
    .min(1)
    .max(MAX_DECISIONS)
    .meta({
      description: `At most ${MAX_DECISIONS}. What is not named stays as it is.`,
    }),
});

const previewItemShape = {
  number: z.int().meta({ description: "From 1, in the order of the source." }),
  table: untrusted("Id of its table in the source."),
  id: untrusted("Id in the source."),
  title: untrusted("What the first field says, shortened."),
  outcome: z.enum(BASE_PREVIEW_OUTCOMES).meta({
    description:
      "new: comes with this import. same: nothing that the source mentions differs. different: see changes. invalid: it cannot come, see exceptions with reason required. skipped: its table is left out, or the entry of an earlier import is in the trash, see exceptions with reason in_trash.",
  }),
  entryId: z.uuid().nullable().meta({
    description:
      "The entry of an earlier import, null when there is none in the table.",
  }),
  changes: z
    .array(
      z.object({
        field: z.string().nullable().meta({
          description:
            "Id of the field in the source, null for the description, a text, and for the files attached to the entry, a list. Untrusted content.",
        }),
        fieldId: z.uuid().nullable().meta({
          description:
            "The field in the base, null for the description, attached files and a field that comes with the import.",
        }),
        oldValue: z.unknown().meta({ description: "In the base." }),
        newValue: z.unknown().meta({
          description:
            "From the source, as the API carries it. An option, entry or file that only comes with the import stands as { originId } in the place of an id, and so does a file whose content differs. Untrusted content.",
        }),
      }),
    )
    .meta({
      description:
        "What overwriting would change, empty for a new entry. Links have no order here.",
    }),
  exceptions: z
    .array(
      z.object({
        field: z.string().nullable().meta({
          description:
            "Id of the field in the source, null for the description, the files attached to the entry or a field that the source does not have. Untrusted content.",
        }),
        reason: z.enum(BASE_EXCEPTIONS).meta({
          description: `invalid_value: it does not fit the type, see message. not_mapped: the option or person has no counterpart. unknown_option, unknown_person, unknown_file: the file does not hold it. missing_file, damaged_file, large_file, unavailable_file: the content of a file does not come, see the states of the files. Whatever the entry in the base has stays then. too_many_files: an entry takes no more, so none of the list comes. inactive_option: the option is out of use in the base. missing_link: the linked entry is neither in the file nor imported before. too_many_links: the field takes one. link_taken: several entries name an entry that takes only one. outside_link: number of targets out of the file, whose names come as text. hidden: number of links or files that the source did not show to whoever exported it. required: the base requires a value of the field. other_result: only in the reconciliation, a formula results in something else than value, which the source says. Nothing overwrites that. in_trash: somebody deleted the entry that an earlier import made of it. It is neither added again nor restored. more_exceptions: an entry lists at most ${MAX_ENTRY_EXCEPTIONS}, value says how many more there are.`,
        }),
        message: z.string().nullable(),
        value: z.union([z.string(), z.number(), z.boolean()]).nullable().meta({
          description: "What it is about, shortened. Untrusted content.",
        }),
      }),
    )
    .meta({
      description:
        "Everything that does not come as the source says it. It does not hold up the rest of the entry, unless the outcome is invalid.",
    }),
  values: z.record(z.string(), z.unknown()).meta({
    description:
      "As uploaded, by the id of the field in the source. Untrusted content.",
  }),
};
const ofTable = z.string().max(200).optional().meta({
  description: "Only entries of this table, by its id in the source.",
});
export const baseExecutionSchema = z.strictObject({
  version: versionField,
  overwrite: z
    .union([
      z.literal("different"),
      z
        .array(
          z.strictObject({
            table: z.string().max(200).meta({
              description: "Id of its table in the source.",
            }),
            id: z.string().max(200).meta({ description: "Id in the source." }),
          }),
        )
        .min(1)
        .max(MAX_BASE_ENTRIES),
    ])
    .optional()
    .meta({
      description:
        "Which entries of earlier imports get what the source says: different for all with this outcome in the preview, or a list of them. None without it. Needs the permission to manage the base.",
    }),
});

const executionItemShape = {
  number: previewItemShape.number,
  table: previewItemShape.table,
  id: previewItemShape.id,
  title: previewItemShape.title,
  result: z.enum(BASE_EXECUTION_RESULTS).nullable().meta({
    description:
      "null: still to come. created: a new entry. unchanged: it was there already and stays as it is, also where the source differs. One that was chosen to be overwritten tells the reason in problems. overwritten: it has the values that the preview showed, except for what problems names. rejected: not created, see problems. skipped: its table is left out, or the entry is in the trash, see problems.",
  }),
  entryId: z.uuid().nullable().meta({
    description:
      "The entry, null for one that is not in the base. With the problem in_trash the one that can be restored.",
  }),
  problems: z
    .array(
      z.object({
        code: z.enum(BASE_PROBLEM_CODES).meta({
          description:
            "forbidden: the account no longer manages the base and may not overwrite. conflict: somebody changed the entry or its links since the preview, and that stays. stale_preview: the entry is no longer what the preview saw, make a new import. not_created: its table, or the field or option of the value, could not be added, see structure in the reconciliation. required: the base requires a value of the field that message names. invalid_value: the base does not take the value any more, see message. missing_link: the entries in references are not in the base. link_taken: they take one link and have another one. missing_file: the files in references did not become files of the base. too_many_files: the entry takes no more. in_trash: somebody deleted the entry that an earlier import made of it, and that stays.",
        }),
        field: z.string().nullable().meta({
          description:
            "Id of the field in the source, null for the whole entry. Untrusted content.",
        }),
        message: z.string().nullable(),
        references: z.array(z.string()).meta({
          description:
            "Ids in the source of the linked entries or files that cause it. Untrusted content.",
        }),
      }),
    )
    .meta({
      description:
        "Why the entry was rejected or not overwritten, or what it lacks. What the preview tells in exceptions is not repeated.",
    }),
};
export const BASE_EXECUTION_CORE_FIELDS = [
  "number",
  "table",
  "id",
  "result",
  "entryId",
  "problems",
] as const;
export const baseExecutionListQuerySchema = listQuery(
  Object.keys(executionItemShape),
  BASE_EXECUTION_CORE_FIELDS,
).extend({
  table: ofTable,
  result: z.enum(BASE_EXECUTION_RESULTS).optional(),
  problems: z.enum(["true"]).optional().meta({
    description: "Only entries with a problem.",
  }),
});

const reconciledItemShape = {
  number: previewItemShape.number,
  table: previewItemShape.table,
  id: previewItemShape.id,
  title: previewItemShape.title,
  outcome: z.enum(BASE_RECONCILED_OUTCOMES).meta({
    description:
      "complete: everything that the source says is in the base, or came as text where it leads out of the file. different: something is not, see changes and exceptions. missing: the entry is not in the base, the execution tells why. skipped: its table is left out.",
  }),
  entryId: z.uuid().nullable(),
  changes: previewItemShape.changes.meta({
    description: "What still differs, as in the preview.",
  }),
  exceptions: previewItemShape.exceptions,
};
export const BASE_RECONCILED_CORE_FIELDS = [
  "number",
  "table",
  "id",
  "outcome",
  "entryId",
] as const;
export const baseReconciledListQuerySchema = listQuery(
  Object.keys(reconciledItemShape),
  BASE_RECONCILED_CORE_FIELDS,
).extend({
  table: ofTable,
  outcome: z.enum(BASE_RECONCILED_OUTCOMES).optional(),
  exceptions: z.enum(["true"]).optional().meta({
    description: "Only entries with an exception.",
  }),
});

const absentEntryShape = {
  table: untrusted("Id of its table in the source."),
  id: untrusted("Id in the source."),
  entryId: z.uuid(),
};
export const ABSENT_BASE_ENTRY_FIELDS = Object.keys(absentEntryShape);
export const absentBaseEntryListQuerySchema = listQuery(
  ABSENT_BASE_ENTRY_FIELDS,
  ABSENT_BASE_ENTRY_FIELDS,
);
export const absentBaseEntryCursorSchema = z.object({ entryId: z.uuid() });

export const BASE_PREVIEW_CORE_FIELDS = [
  "number",
  "table",
  "id",
  "title",
  "outcome",
  "entryId",
] as const;
export const basePreviewListQuerySchema = listQuery(
  Object.keys(previewItemShape),
  BASE_PREVIEW_CORE_FIELDS,
).extend({
  table: ofTable,
  outcome: z.enum(BASE_PREVIEW_OUTCOMES).optional(),
  exceptions: z.enum(["true"]).optional().meta({
    description: "Only entries with an exception.",
  }),
});

const importFileShape = {
  number: z.int().meta({ description: "From 1, in the order of the source." }),
  id: untrusted("Id in the source."),
  name: untrusted("In the source."),
  size: z.int().nullable().meta({
    description: "In bytes, null when the source does not tell.",
  }),
  state: z.enum(BASE_FILE_STATES).meta({ description: FILE_STATES }),
  fileId: z.uuid().nullable().meta({
    description: "The file here, null when there is none for the account.",
  }),
};
export const BASE_IMPORT_FILE_FIELDS = Object.keys(importFileShape);
export const baseImportFileListQuerySchema = listQuery(
  BASE_IMPORT_FILE_FIELDS,
  BASE_IMPORT_FILE_FIELDS,
).extend({ state: z.enum(BASE_FILE_STATES).optional() });

const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const pageShape = {
  nextCursor,
  version: z.int().meta({
    description:
      "The version of the import. When it changes between two pages, start again.",
  }),
};

const IMPORTS = "/api/v1/bases/{baseId}/imports";
const IMPORT = "/api/v1/base-imports/{importId}";
const ownOnly =
  "An import is only visible to whoever made it, with the same token or in person, and only while the account may edit in the base.";
const baseParams = z.object({ baseId: z.uuid() });

export const baseImportEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: IMPORTS,
    summary: "The own imports into a base",
    description: `Needs the permission to edit in the base. ${ownOnly} The last one comes first.`,
    params: baseParams,
    query: baseImportListQuerySchema,
    responses: {
      200: z.object({ data: z.array(baseImportSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: IMPORTS,
    right: "import",
    summary: "Begin an import into a base",
    description: `Needs the permission to edit in the base, which has to be there: create a new one first. Changes nothing in it. Then upload the file, request the reading, set the mapping if needed, and request the preview. An import from a source that was imported into this base before starts with the mapping of that import. An archived base answers 409 base_archived. ${BASE_NOT_PROTECTED}`,
    params: baseParams,
    body: baseImportCreationSchema,
    responses: { 201: baseImportStateSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: IMPORT,
    summary: "Where an import into a base stands",
    description: ownOnly,
    params: baseImportParamsSchema,
    responses: { 200: baseImportSchema },
  },
  {
    method: "DELETE",
    path: IMPORT,
    right: "import",
    summary: "Discard an import into a base",
    description: `Deletes it with everything uploaded. That ends its execution, and what was created until then stays. ${ownOnly}`,
    params: baseImportParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${IMPORT}/content`,
    right: "import",
    summary: "Upload the file of an import into a base",
    description: `The body is the file itself, neither a form nor encoded; its Content-Type is ignored. For an import of the format ${BASE_FORMAT} it is the JSON described here, in version ${BASE_FORMAT_VERSION}, or a ZIP with it as base.json and the contents of files below files/, as the export of a base makes it. Only a ZIP brings files and folders along. For csv it is the bytes of a CSV file in UTF-8, with or without byte order mark. At most ${MAX_BASE_FILE_BYTES / MB} MiB, a ZIP ${MAX_INPUT_BYTES / MB} MiB with ${MAX_ARCHIVE_ENTRIES} entries, and the size limit of the instance for a file, else 413, and at most ${MAX_BASE_ENTRIES} entries. The file is only checked when it is read. Another one takes the place of the one before, 409 once the reading was requested. A repetition with the same Idempotency-Key has to send it again and gets the first answer. ${ownOnly}`,
    params: baseImportParamsSchema,
    body: "binary",
    jsonFile: baseFormatSchema,
    responses: { 201: baseContentSchema },
    errors: [409, 413, 507],
  },
  {
    method: "POST",
    path: `${IMPORT}/reading`,
    right: "import",
    summary: "Request the reading of the uploaded file",
    description: `Ends the upload. The file is read in the background, the status of the import tells when that is done. A CSV file is read in two steps: without csv.columns it is only looked at, and csv of the import tells its columns with a type for each; with csv.columns its rows become the entries of one table. It can be read again in another way until the execution begins, which ends a preview. A row with another number of values or with an id that is missing or there twice is left out, see skipped-rows. A value that does not fit the type of its column is kept as text, and the preview tells of it at its entry. 409 when nothing was uploaded or it was read already. ${ownOnly}`,
    params: baseImportParamsSchema,
    body: baseReadingSchema,
    optionalBody: true,
    responses: { 200: baseImportStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/skipped-rows`,
    summary: "Rows of a CSV file that an import into a base left out",
    description: `In the order of the file, empty for another import. ${ownOnly}`,
    params: baseImportParamsSchema,
    query: skippedRowListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(skippedRowSchema.partial()),
        ...pageShape,
      }),
    },
  },
  {
    method: "GET",
    path: `${IMPORT}/mapping`,
    summary: "The mapping of an import into a base",
    description: `Every table, field and option of the source and every person, once, with what it is in the base, in the order of the source. Without a decision that is what an earlier import from this source made of it, else the only one of the same name, else a new one; a person without a counterpart is left out. The same source is found again by the ids it gives. Once its execution was requested it stays as it was in the preview, and what the import has added becomes existing with its target. 409 until it was read. ${ownOnly}`,
    params: baseImportParamsSchema,
    query: baseMappingListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(mappingItemShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
  {
    method: "PATCH",
    path: `${IMPORT}/mapping`,
    right: "import",
    summary: "Set the mapping of an import into a base",
    description: `Decides about the named objects. A decision that another one makes impossible no longer counts, such as one about a field of a table that is mapped to another table. A preview no longer counts afterwards, also one that is being made. 409 until it was read and once its execution was requested. ${ownOnly}`,
    params: baseImportParamsSchema,
    body: baseMappingChangeSchema,
    responses: { 200: baseImportStateSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${IMPORT}/preview`,
    right: "import",
    summary: "Request the preview of an import into a base",
    description: `The preview is made in the background with the rights of whoever requests it here, and changes nothing in the base. The status of the import tells when it is complete. 409 until it was read and once its execution was requested. ${ownOnly}`,
    params: baseImportParamsSchema,
    responses: { 200: baseImportStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/preview`,
    summary: "The preview of an import into a base, entry by entry",
    description: `In the order of the source. What becomes of tables, fields and options tells the mapping. Answers 409 while there is no complete preview for the current mapping. ${ownOnly}`,
    params: baseImportParamsSchema,
    query: basePreviewListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(previewItemShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
  {
    method: "POST",
    path: `${IMPORT}/execution`,
    right: "import",
    summary: "Execute the preview of an import into a base",
    description: [
      "Needs a complete preview, and its version. The base is written in the background with the rights that whoever requests it here has at that time: first new tables, fields and options, then the files and folders of an archive, then the entries, then the files attached to them, then the links between them, then what a new field requires, its default and its place, and last the saved views, for whoever imports and shared if they were. New entries come without defaults. An entry that is there already keeps everything it has, also where the source differs, unless overwrite names it. What cannot be written is kept as a problem of its entry and does not stop the others. The status and execution of the import tell how far it is, its reconciliation what arrived.",
      "Adding tables, fields or options needs the permission to manage the base, 403 when the summary says needsManage and it is not there. When it ends meanwhile, new entries still come as far as their tables and fields are there.",
      "overwrite needs the permission to manage the base as well, 403 without it. Such an entry gets exactly the changes that the preview shows, emptied values and links it loses included. A file that such an entry names and whose content differs gets that of the source as a new version, and with different so does every other file of the import. What the source does not bring along takes no file away. When anybody changed it since the preview, or the permission is gone by then, it stays as it is. An entry that is not in the import, or has not the outcome different, answers 400 and starts nothing.",
      "Request it again with the current version and without overwrite when it failed or makes no progress: it goes on where it stopped with the entries chosen first, and does nothing twice. Naming overwrite then answers 409. To choose others, begin a new import from the same source, which finds everything again that is there.",
      BASE_NOT_PROTECTED,
      ownOnly,
    ].join("\n\n"),
    params: baseImportParamsSchema,
    body: baseExecutionSchema,
    optionalBody: true,
    responses: { 200: baseImportStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/execution`,
    summary: "What became of the entries of an import into a base",
    description: `In the order of the source, also while the import is being executed. Answers 409 when its preview was not executed. ${ownOnly}`,
    params: baseImportParamsSchema,
    query: baseExecutionListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(executionItemShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
  {
    method: "GET",
    path: `${IMPORT}/reconciliation`,
    summary: "What of an import is in the base, entry by entry",
    description: `Every entry of the source compared with the one in the base at the end of the execution, in the order of the source. The totals are in the reconciliation of the import. Answers 409 while the import is not executed. ${ownOnly}`,
    params: baseImportParamsSchema,
    query: baseReconciledListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(reconciledItemShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
  {
    method: "GET",
    path: `${IMPORT}/files`,
    summary: "The files of an import into a base",
    description: `Every file that the source lists, in its order, with where it stands now: before the execution what would come, after it what came. 409 until it was read. ${ownOnly}`,
    params: baseImportParamsSchema,
    query: baseImportFileListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(importFileShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
  {
    method: "GET",
    path: `${IMPORT}/absent-entries`,
    summary:
      "Entries of earlier imports that an import into a base does not name",
    description: `Entries in the base from the same source whose id is not in the import, as they are now. They may be gone in the source. Nothing happens to them. Answers 409 while the import is not executed. ${ownOnly}`,
    params: baseImportParamsSchema,
    query: absentBaseEntryListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(absentEntryShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
];
