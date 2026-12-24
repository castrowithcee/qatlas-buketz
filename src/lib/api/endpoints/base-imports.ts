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
  BASE_IMPORT_ERRORS,
  BASE_IMPORT_FORMATS,
  BASE_IMPORT_STATUSES,
  BASE_MAPPING_ACTIONS,
  BASE_MAPPING_KINDS,
  BASE_MAPPING_REASONS,
  BASE_NOTICES,
  BASE_PREVIEW_OUTCOMES,
  MAX_BASE_ENTRIES,
  MAX_BASE_FILE_BYTES,
  SOURCE_MAX_LENGTH,
} from "@/lib/import/bases/rules";
import { CSV_DELIMITERS, CSV_MAX_COLUMNS } from "@/lib/import/csv";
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
      "uploading: takes the file. reading: it is being read. analyzed: the columns of a CSV file are known, and it waits to be read with those that were chosen. read: has no preview for its current mapping. previewing: the preview is being made. previewed: the preview is complete. executing, executed: it is being or was written. failed: see errorCode. A step that makes no progress for minutes can be requested again.",
  }),
  errorCode: z.enum(BASE_IMPORT_ERRORS).nullable().meta({
    description:
      "Why it failed, null otherwise. invalid_json, invalid_format, invalid_csv, too_large: see error. format_newer: the file has a newer version of the format. content_missing: it is not in the storage any more. base_archived: bring the base back. internal: request the same step again. A file that is wrong goes into a new import, a CSV file can also be read again with other settings.",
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
      "Needed to change or discard it. Counts every change of the status too, but not the content while it is uploading.",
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
      "Properties of the file that this version does not know and leaves out, such as tables.views. Untrusted content.",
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
        description: "Between several options in a value, a comma without it.",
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
    "Of a new field, null otherwise. A text takes any value, everything else has to fit the type in the source.",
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
      "formula: the results come as values and the formula into the description. unknown_type: the type is not known here, the values come as text. computed_type: Buketz fills such a field itself, so the values of the source come as a date or text. files: the names of the files come as text, with their address if there is one. outside_link: it leads out of the file, so the names of what it links to come as text. lookup_as_text: what it reads does not come, the values come as text. target_left_out: it links to a table that is left out and is left out as well. other_side_apart: the field and the one on the other side do not belong together in the base, each shows the links on its own. text_shortened: name or description is too long. name_field_added: no field of the table can name an entry, so one is added in front.",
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
      "new: comes with this import. same: nothing that the source mentions differs. different: see changes. invalid: it cannot come, see exceptions with reason required. skipped: its table is left out.",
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
            "Id of the field in the source, null for the description. Untrusted content.",
        }),
        fieldId: z.uuid().nullable().meta({
          description:
            "The field in the base, null for the description and for a field that comes with the import.",
        }),
        oldValue: z.unknown().meta({ description: "In the base." }),
        newValue: z.unknown().meta({
          description:
            "From the source, as the API carries it. An option or entry that only comes with the import stands as { originId } in the place of an id. Untrusted content.",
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
            "Id of the field in the source, null for the description or a field that the source does not have. Untrusted content.",
        }),
        reason: z.enum(BASE_EXCEPTIONS).meta({
          description:
            "invalid_value: it does not fit the type, see message. not_mapped: the option or person has no counterpart. unknown_option, unknown_person, unknown_file: the file does not hold it. inactive_option: the option is out of use in the base. missing_link: the linked entry is neither in the file nor imported before. too_many_links: the field takes one. link_taken: several entries name an entry that takes only one. outside_link: number of targets out of the file, whose names come as text. hidden: number of links that the source did not show to whoever exported it. required: the base requires a value of the field.",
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
  table: z.string().max(200).optional().meta({
    description: "Only entries of this table, by its id in the source.",
  }),
  outcome: z.enum(BASE_PREVIEW_OUTCOMES).optional(),
  exceptions: z.enum(["true"]).optional().meta({
    description: "Only entries with an exception.",
  }),
});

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
    summary: "Begin an import into a base",
    description: `Needs the permission to edit in the base, which has to be there: create a new one first. Changes nothing in it. Then upload the file, request the reading, set the mapping if needed, and request the preview. An import from a source that was imported into this base before starts with the mapping of that import. An archived base answers 409 base_archived.`,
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
    summary: "Discard an import into a base",
    description: `Deletes it with everything uploaded. That ends its execution, and what was created until then stays. ${ownOnly}`,
    params: baseImportParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${IMPORT}/content`,
    summary: "Upload the file of an import into a base",
    description: `The body is the file itself, neither a form nor encoded; its Content-Type is ignored. For an import of the format ${BASE_FORMAT} it is the JSON described here, in version ${BASE_FORMAT_VERSION}, and for csv the bytes of a CSV file in UTF-8, with or without byte order mark. At most ${MAX_BASE_FILE_BYTES / MB} MiB and the size limit of the instance for a file, else 413, and at most ${MAX_BASE_ENTRIES} entries. The file is only checked when it is read. Another one takes the place of the one before, 409 once the reading was requested. A repetition with the same Idempotency-Key has to send it again and gets the first answer. ${ownOnly}`,
    params: baseImportParamsSchema,
    body: "binary",
    jsonFile: baseFormatSchema,
    responses: { 201: baseContentSchema },
    errors: [409, 413],
  },
  {
    method: "POST",
    path: `${IMPORT}/reading`,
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
    description: `Every table, field and option of the source and every person, once, with what it is in the base, in the order of the source. Without a decision that is what an earlier import from this source made of it, else the only one of the same name, else a new one; a person without a counterpart is left out. The same source is found again by the ids it gives. 409 until it was read. ${ownOnly}`,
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
];
