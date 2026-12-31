import { z } from "zod";
import {
  CSV_ATTRIBUTES,
  CSV_DATE_FORMATS,
  CSV_VALUE_TYPES,
} from "@/lib/import/columns";
import {
  PAGE_ARCHIVE_FORMAT,
  PAGE_ARCHIVE_FORMAT_VERSION,
} from "@/lib/export/page-format";
import { CSV_DELIMITERS, CSV_MAX_COLUMNS } from "@/lib/import/csv";
import {
  IMPORT_FORMAT_VERSION,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_TASKS,
  importFormatSchema,
} from "@/lib/import/format";
import {
  EXECUTION_RESULTS,
  IMPORT_STATUSES,
  MAPPING_KINDS,
  PREVIEW_OUTCOMES,
  PROBLEM_CODES,
  RECONCILED_OUTCOMES,
  UNMAPPED_REASONS,
} from "@/lib/import/rules";
import { normalizeTaskDate, PRIORITIES } from "@/lib/tasks/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { pageParamsSchema, teamspaceParamsSchema } from "./projektwissen";
import { workspaceExportEndpoints } from "./workspace-export";
import { projectParamsSchema } from "./zugriff";

export const pageArchiveQuerySchema = z.object({
  subpages: z
    .enum(["true", "false"])
    .default("false")
    .meta({ description: "true takes all subpages along." }),
});

const PAGE_ARCHIVE = `A ZIP in the format ${PAGE_ARCHIVE_FORMAT} in version ${PAGE_ARCHIVE_FORMAT_VERSION}: pages/page-N/ holds content.json with the blocks, page.md and page.html of each page, files/file-N/ the newest released version of every file their content shows, and manifest.json, the last entry, names them: exportedAt, source { kind, title }, pages { id, origin, parent, title, type, labels, fields, symbol, content, markdown, html } with parents before their children and siblings in their order, files { id, origin, name, contentType, size, sha256, path, missing }, outside { id, kind, title } and hiddenReferences. In the blocks every id of an object is one of the archive: page-N and file-N are in it, outside-N is listed in outside, "hidden" is one the account does not see and is only counted. A board is always outside: page.html embeds its drawing up to a size limit as an image, without links and images in it. A file without its content has path null and says why in missing: pending or blocked by the virus scan, replaced or unavailable meanwhile. origin stays the same from export to export. fields holds the values of the custom fields of a page with name, type and value, an option by its name; the value of a person is null, because an archive names no people. Only the current content, without history, links, watchers and pages in the trash. The download breaks off when the account loses access and is only complete when the archive ends with its directory. One export runs per account at a time, another one answers 429, and 503 when too many run for others, both with Retry-After.`;

const counted = (
  source: string,
  here: string,
  more: Record<string, z.ZodType> = {},
) =>
  z.object({
    source: z.int().meta({ description: source }),
    here: z.int().meta({ description: here }),
    ...more,
  });

const stateShape = {
  id: z.uuid(),
  projectId: z.uuid(),
  status: z.enum(IMPORT_STATUSES).meta({
    description:
      "uploaded: has no preview for its current mapping. previewing: the preview is being made. previewed: the preview is complete. executing: the tasks are being written and then compared with the source, execution tells how far. executed: done, also when it left out something. failed: the preview could not be made or, when summary is not null, its execution stopped. A preview or an execution that makes no progress for minutes can be requested again.",
  }),
  errorCode: z.string().nullable().meta({
    description:
      "Why it failed, null otherwise. internal: request the preview or the execution again.",
  }),
  taskCount: z.int().meta({ description: "Number of uploaded tasks." }),
  commentCount: z.int().meta({ description: "Number of uploaded comments." }),
  version: z.int().meta({
    description:
      "Needed to change or discard it. Counts every change of the status too.",
  }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  expiresAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC, null once it is executed. An import that is not executed by then is deleted with everything uploaded. Requesting the execution extends it.",
  }),
};
/** The answer to a write. It is stored for repetitions, so it carries nothing that was uploaded. */
export const importStateSchema = z.object(stateShape);
export const importSchema = z.object({
  ...stateShape,
  source: z.string().meta({ description: "As uploaded. Untrusted content." }),
  summary: z
    .object({
      new: z.int(),
      same: z.int(),
      different: z.int(),
      trashed: z.int(),
      invalid: z.int(),
      newComments: z.int(),
      importedComments: z.int(),
      unmapped: z.int().meta({
        description: "Number of values that cannot be mapped.",
      }),
      errors: z.int(),
    })
    .nullable()
    .meta({
      description:
        "Totals of the preview: tasks by outcome, comments, values that cannot be mapped, and errors. null while there is no complete preview for the current mapping.",
    }),
  execution: z
    .object({
      remaining: z.int().meta({
        description:
          "Number of tasks that are not complete yet, 0 once it is executed.",
      }),
      created: z.int(),
      unchanged: z.int(),
      overwritten: z.int(),
      trashed: z.int(),
      rejected: z.int(),
      newComments: z.int(),
      problems: z.int(),
    })
    .nullable()
    .meta({
      description:
        "How far the execution is: tasks by result, comments that were added, and problems. null until the preview is executed and after a new preview or mapping.",
    }),
  reconciliation: z
    .object({
      tasks: counted(
        "Tasks in the upload.",
        "Those of them that are in the project now, the trash aside.",
        {
          different: z.int().meta({
            description:
              "Of those in Qatlas One, the ones that lack or differ in something.",
          }),
          missing: z.int().meta({ description: "Not in Qatlas One at all." }),
          trashed: z.int().meta({ description: "In the trash." }),
        },
      ),
      subtasks: counted(
        "Uploaded tasks that name a parent.",
        "Uploaded tasks that are below another one, where the upload says something about the parent.",
      ),
      dependencies: counted(
        "Tasks named in blockedBy, each once per task.",
        "Tasks that the uploaded ones wait for, where the upload has a blockedBy.",
      ),
      fieldValues: counted(
        "Values of custom fields that are not empty. Several options of one field are one value.",
        "Values in the fields that the upload names for the task and that its value could be mapped to.",
      ),
      comments: counted(
        "Comments in the upload.",
        "Those of them that are at a task now.",
        {
          deleted: z.int().meta({
            description: "Imported and deleted in Qatlas One since then.",
          }),
        },
      ),
      unmapped: z.int().meta({
        description:
          "Values of the source that have no counterpart in Qatlas One.",
      }),
      absentTasks: z.object({ tasks: z.int(), trashed: z.int() }).meta({
        description:
          "Tasks of earlier imports from the same source that this upload does not name, and further ones of them in the trash. Nothing happens to them.",
      }),
    })
    .nullable()
    .meta({
      description:
        "What the upload holds and what is in Qatlas One, read from the tasks themselves when the execution was over. Once a complete import left nothing out, source and here are the same everywhere. What the account does not see and what is in the trash or connects to it does not count in Qatlas One. null while the import is not executed. Rows of a CSV file that were left out are not part of the upload, see csv.skippedRows.",
    }),
  csv: z
    .object({
      unmappedColumns: z.array(z.string()).meta({
        description:
          "Names of the columns that are not taken over. Untrusted content.",
      }),
      missingOriginId: z.boolean().meta({
        description:
          "true: no column is mapped to originId, so another import of this file creates every task again.",
      }),
      skippedRows: z.int().meta({
        description:
          "Rows of the file that are not in the upload, see /api/v1/imports/{importId}/skipped-rows.",
      }),
    })
    .nullable()
    .meta({ description: "null unless a CSV file was uploaded." }),
});
export const IMPORT_FIELDS = Object.keys(importSchema.shape);
export const IMPORT_CORE_FIELDS = [
  "id",
  "source",
  "status",
  "taskCount",
  "version",
] as const;

export const importListQuerySchema = listQuery(
  IMPORT_FIELDS,
  IMPORT_CORE_FIELDS,
);
export const importCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
export const importParamsSchema = z.object({ importId: z.uuid() });

const sourceValueShape = {
  kind: z.enum(MAPPING_KINDS).meta({
    description:
      "status, type, label, field (a custom field), option (of a custom field) or person (assignees and values of person fields).",
  }),
  source: z.string().meta({
    description: "As the source calls it. Untrusted content.",
  }),
};
const targetDescription =
  "Id of the active status, task type or label of the workspace, of the field of the tasks in the project, of the active option of the field that this one is mapped to, or of the account that may edit in the project.";
const mappingEntryShape = {
  ...sourceValueShape,
  field: z.string().nullable().meta({
    description:
      "Only for an option: the name of its custom field in the source.",
  }),
  target: z
    .uuid()
    .nullable()
    .meta({
      description: `${targetDescription} null: the value cannot be mapped, because nothing was chosen, it was left out on purpose, or the target can no longer be chosen.`,
    }),
  decided: z.boolean().meta({
    description:
      "false: nobody decided, the target is the only one of the same name.",
  }),
};
export const MAPPING_FIELDS = Object.keys(mappingEntryShape);
export const mappingListQuerySchema = listQuery(MAPPING_FIELDS, MAPPING_FIELDS);
export const mappingCursorSchema = z.object({ after: z.string().max(100) });

const MAX_DECISIONS = 1000;
export const mappingChangeSchema = z.strictObject({
  version: versionField,
  entries: z
    .array(
      z.strictObject({
        ...sourceValueShape,
        field: z.string().nullable().default(null).meta({
          description:
            "Required for an option: the name of its custom field in the source.",
        }),
        target: z
          .uuid()
          .nullable()
          .meta({
            description: `${targetDescription} null leaves the value out.`,
          }),
      }),
    )
    .min(1)
    .max(MAX_DECISIONS)
    .meta({
      description: `At most ${MAX_DECISIONS}. Values that are not named stay as they are.`,
    }),
});

export const executionSchema = z.strictObject({
  version: versionField,
  overwrite: z
    .union([
      z.literal("different"),
      z.array(z.string()).min(1).max(IMPORT_MAX_TASKS),
    ])
    .optional()
    .meta({
      description:
        "Which tasks of earlier imports get what the source says: different for all with this outcome in the preview, or a list of their ids in the source. None without it. Needs the permission to manage the project.",
    }),
});

const linkField = z.enum(["parent", "blockedBy"]);
const changeSchema = z.object({
  field: z.string().meta({
    description: "A field of the task or customFields.<fieldId>.",
  }),
  oldValue: z.unknown().meta({
    description: "In Qatlas One, in the form the task carries it.",
  }),
  newValue: z.unknown().meta({
    description:
      "From the source, mapped. parent and blockedBy name tasks as { originId, taskId, hidden }: taskId is null for a task that is not in Qatlas One yet, originId for one that is not from this source, and both are for the present parent when the account does not see it.",
  }),
});
const unmappedSchema = z.object({
  field: z.string().meta({ description: "Property in the format." }),
  name: z.string().nullable().meta({
    description: "Name of the custom field in the source.",
  }),
  value: z.unknown().meta({
    description: "As uploaded. Untrusted content.",
  }),
  reason: z.enum(UNMAPPED_REASONS).meta({
    description:
      "not_mapped: the mapping has no target for it. invalid_value: it does not fit the type of the field, see message. trashed: it refers to a task in the trash.",
  }),
  message: z.string().nullable(),
});
const previewItemShape = {
  number: z.int().meta({ description: "From 1, in the order of the upload." }),
  id: z.string().meta({ description: "Id in the source. Untrusted content." }),
  title: z.string().meta({ description: "As uploaded. Untrusted content." }),
  outcome: z.enum(PREVIEW_OUTCOMES).meta({
    description:
      "new: not imported yet. same: nothing that the source mentions differs, new comments do not count. different: see changes. trashed: imported before and in the trash now. invalid: see errors.",
  }),
  taskId: z.uuid().nullable().meta({
    description: "The task of an earlier import, null for a new one.",
  }),
  changes: z.array(changeSchema).meta({
    description:
      "What differs, for a new task everything it would hold. A property that the source does not mention never differs. Empty for a task in the trash.",
  }),
  unmapped: z.array(unmappedSchema).meta({
    description:
      "Every value that would not be taken over, each option and label on its own.",
  }),
  errors: z
    .array(
      z.object({
        code: z.enum(["missing_reference", "cycle", "forbidden"]).meta({
          description:
            "missing_reference: neither in the upload nor imported before. cycle: the tasks would wait for or lie below each other, together with what is in Qatlas One. forbidden: the task was imported before and the account no longer sees it.",
        }),
        field: linkField.nullable().meta({
          description: "null for the task itself, only with code forbidden.",
        }),
        references: z.array(z.string()).meta({
          description: "The ids in the source that cause it.",
        }),
      }),
    )
    .meta({ description: "Why the task cannot be imported like this." }),
  comments: z
    .array(z.object({ id: z.string(), outcome: z.enum(["new", "imported"]) }))
    .meta({ description: "The comments by their id in the source." }),
};
export const PREVIEW_CORE_FIELDS = [
  "number",
  "id",
  "title",
  "outcome",
  "taskId",
] as const;
export const previewListQuerySchema = listQuery(
  Object.keys(previewItemShape),
  PREVIEW_CORE_FIELDS,
).extend({
  outcome: z.enum(PREVIEW_OUTCOMES).optional().meta({
    description: "Only tasks with this outcome.",
  }),
});
const executionItemShape = {
  number: previewItemShape.number,
  id: previewItemShape.id,
  title: previewItemShape.title,
  result: z.enum(EXECUTION_RESULTS).nullable().meta({
    description:
      "null: still to come. created: a new task. unchanged: it was there already and stays as it is, also where the source differs. One that was chosen to be overwritten tells the reason in problems. overwritten: it has the values that the preview showed, except for what problems names. trashed: imported before and in the trash, nothing was changed. rejected: not created, see problems.",
  }),
  taskId: z.uuid().nullable().meta({
    description: "The task, null for a rejected one.",
  }),
  newComments: z.int().meta({ description: "Number of comments added." }),
  problems: z
    .array(
      z.object({
        code: z.enum(PROBLEM_CODES).meta({
          description:
            "missing_reference: the other task was not created or left the project. cycle: the tasks would wait for or lie below each other. trashed: the task, or the one it refers to, is in the trash. invalid_value: the value cannot be chosen any more, see message. incomplete: a required field is empty and the status is done. conflict: somebody changed the task or what it waits for since the preview, and that stays. forbidden: the account may not do this at the task, or no longer manages the project and may not overwrite. stale_preview: the task is no longer what the preview saw, make a new one.",
        }),
        field: z.string().nullable().meta({
          description:
            "A field of the task, customFields.<fieldId> or comments. null for the whole task.",
        }),
        message: z.string().nullable(),
        references: z.array(z.string()).meta({
          description: "The ids in the source that cause it.",
        }),
      }),
    )
    .meta({
      description:
        "Why the task was rejected or not overwritten, or what it lacks.",
    }),
};
export const EXECUTION_CORE_FIELDS = [
  "number",
  "id",
  "result",
  "taskId",
  "problems",
] as const;
export const executionListQuerySchema = listQuery(
  Object.keys(executionItemShape),
  EXECUTION_CORE_FIELDS,
).extend({
  result: z.enum(EXECUTION_RESULTS).optional().meta({
    description: "Only tasks with this result.",
  }),
});
const reconciledItemShape = {
  number: previewItemShape.number,
  id: previewItemShape.id,
  title: previewItemShape.title,
  outcome: z.enum(RECONCILED_OUTCOMES).meta({
    description:
      "complete: everything that the source says is in Qatlas One. different: something is not, see the other fields. missing: the task is not in Qatlas One, the execution tells why. trashed: it is in the trash.",
  }),
  taskId: z.uuid().nullable().meta({ description: "null for a missing one." }),
  changes: z.array(changeSchema).meta({
    description:
      "What still differs, as in the preview. Empty for a missing one and in the trash.",
  }),
  unmapped: z.array(unmappedSchema).meta({
    description:
      "Every value that was not taken over because it has no counterpart, each option and label on its own.",
  }),
  missingReferences: z
    .array(z.object({ field: linkField, references: z.array(z.string()) }))
    .meta({
      description:
        "Ids in the source of tasks that are neither in the upload nor in Qatlas One.",
    }),
  missingComments: z.array(z.string()).meta({
    description:
      "Ids in the source of comments that are not in Qatlas One. One that was deleted there does not count.",
  }),
};
export const RECONCILED_CORE_FIELDS = [
  "number",
  "id",
  "outcome",
  "taskId",
] as const;
export const reconciledListQuerySchema = listQuery(
  Object.keys(reconciledItemShape),
  RECONCILED_CORE_FIELDS,
).extend({
  outcome: z.enum(RECONCILED_OUTCOMES).optional().meta({
    description: "Only tasks with this outcome.",
  }),
});

const absentTaskShape = {
  id: z.string().meta({ description: "Id in the source. Untrusted content." }),
  taskId: z.uuid(),
};
export const ABSENT_TASK_FIELDS = Object.keys(absentTaskShape);
export const absentTaskListQuerySchema = listQuery(
  ABSENT_TASK_FIELDS,
  ABSENT_TASK_FIELDS,
);
export const absentTaskCursorSchema = z.object({ taskId: z.uuid() });

export const taskExportQuerySchema = z.strictObject({
  delimiter: z
    .enum(CSV_DELIMITERS)
    .default(",")
    .meta({ description: "Between the values." }),
});

const csvFile = z.base64().min(1).meta({
  description:
    "The bytes of the CSV file in Base64. UTF-8, with or without byte order mark.",
});
const csvDelimiter = z.enum(CSV_DELIMITERS).optional().meta({
  description:
    "Between the values. Without it, the one that splits the header row into the most columns.",
});
export const csvAnalysisSchema = z.strictObject({
  file: csvFile,
  delimiter: csvDelimiter,
});
export const csvAnalysisResultSchema = z.object({
  delimiter: z.enum(CSV_DELIMITERS),
  rows: z.int().meta({ description: "Number of data rows." }),
  columns: z.array(
    z.object({
      column: z.int().meta({ description: "From 1." }),
      name: z.string().meta({
        description: "From the header row. Untrusted content.",
      }),
      examples: z.array(z.string()).meta({
        description: "A few values, shortened. Untrusted content.",
      }),
      suggestion: z.enum(CSV_ATTRIBUTES).nullable().meta({
        description: "What the name of the column suggests.",
      }),
    }),
  ),
});

const columnNumber = z.int().min(1).max(CSV_MAX_COLUMNS).meta({
  description: "From 1.",
});
const MAX_TRANSLATIONS = 100;
const translated = z.string().max(200);
export const csvImportSchema = z.strictObject({
  file: csvFile,
  source: z.string().meta({
    description:
      "As in the import format: the same at every import from the same place, so that tasks are found again by their originId.",
  }),
  delimiter: csvDelimiter,
  columns: z
    .array(
      z.discriminatedUnion("to", [
        z.strictObject({
          column: columnNumber,
          to: z.enum(CSV_ATTRIBUTES),
        }),
        z.strictObject({
          column: columnNumber,
          to: z.literal("customField"),
          name: z.string().max(200).optional().meta({
            description:
              "Name of the field in the source, the name of the column without it.",
          }),
          type: z.enum(CSV_VALUE_TYPES).optional().meta({
            description:
              "How the text is read, text without it. text also for options and persons by name, list for several options. It has to fit the field that the mapping gives it.",
          }),
        }),
      ]),
    )
    .min(1)
    .max(CSV_MAX_COLUMNS)
    .meta({
      description:
        "title is required, parent and blockedBy also need originId. Columns that are not named are not taken over.",
    }),
  dateFormat: z.enum(CSV_DATE_FORMATS).default("yyyy-mm-dd").meta({
    description:
      "Of dates. A time may follow, as HH:MM or HH:MM:SS with an optional Z or offset.",
  }),
  timeZone: z
    .string()
    .max(100)
    .refine(
      (timeZone) =>
        normalizeTaskDate({ at: "2000-01-01T00:00:00Z", timeZone }) !== null,
      "Not an IANA time zone.",
    )
    .optional()
    .meta({
      description:
        "IANA name. Needed for values with a time, which are local times in it unless they have an offset.",
    }),
  listSeparator: z.string().min(1).max(5).default(",").meta({
    description: "Between several labels, dependencies or options in a value.",
  }),
  decimalSeparator: z.enum([".", ","]).default("."),
  priorityValues: z
    .array(z.strictObject({ source: translated, priority: z.enum(PRIORITIES) }))
    .max(MAX_TRANSLATIONS)
    .default([])
    .meta({
      description:
        "Values of the source for priorities, besides the priorities themselves and common English and German words.",
    }),
  booleanValues: z
    .array(z.strictObject({ source: translated, value: z.boolean() }))
    .max(MAX_TRANSLATIONS)
    .default([])
    .meta({
      description:
        "Values of the source for true and false, for milestone and boolean custom fields, besides ja, yes, true, 1, x and nein, no, false, 0.",
    }),
});

const skippedRowShape = {
  line: z.int().meta({
    description: "Line of the file in which the row starts, from 1.",
  }),
  column: z.int().nullable().meta({
    description: "From 1, null when it concerns the whole row.",
  }),
  name: z.string().nullable().meta({
    description: "Name of the column. Untrusted content.",
  }),
  reason: z.string(),
};
export const skippedRowSchema = z.object(skippedRowShape);
export const SKIPPED_ROW_FIELDS = Object.keys(skippedRowShape);
export const skippedRowListQuerySchema = listQuery(
  SKIPPED_ROW_FIELDS,
  SKIPPED_ROW_FIELDS,
);

/** Cursor of the preview, the execution, the reconciliation and the skipped rows. */
export const previewCursorSchema = z.object({ number: z.int().min(1) });

const pageShape = {
  nextCursor: z.string().nullable().meta({
    description: "Cursor of the next page, null on the last page.",
  }),
  version: z.int().meta({
    description:
      "The version of the import. When it changes between two pages, start again.",
  }),
};

const IMPORTS = "/api/v1/projects/{projectId}/imports";
const IMPORT = "/api/v1/imports/{importId}";
const ownOnly =
  "An import is only visible to whoever uploaded it, with the same token or in person, and only while the account may edit in the project.";

export const uebernahmeEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/projects/{projectId}/export/tasks",
    right: "export",
    summary: "Download the tasks of a project as CSV",
    description:
      "Needs project.view. UTF-8 with byte order mark, one row per task with a column per custom field, readable again by the CSV import. Values that a spreadsheet would run as a formula start with an apostrophe. Parents and blocking tasks outside the project have columns of their own, hidden ones are only counted. Attachments are not part of it.",
    params: projectParamsSchema,
    query: taskExportQuerySchema,
    limit: "exports",
    responses: { 200: "binary" },
  },
  {
    method: "GET",
    path: "/api/v1/projects/{projectId}/export/pages",
    right: "export",
    summary: "Download the pages and boards of a project as a ZIP",
    description:
      "Needs project.view. One Markdown file per page with title, type, labels, id and the values of its custom fields as front matter, the current content only. Projekt.md holds status, lead, period, color and links of the project as front matter, then its description. Each board is an .excalidraw file, whose images name their file by id only. One whose content cannot be read is a text file that says so.",
    params: projectParamsSchema,
    limit: "exports",
    responses: { 200: "binary" },
  },
  ...workspaceExportEndpoints,
  {
    method: "GET",
    path: "/api/v1/pages/{pageId}/export/archive",
    right: "export",
    summary: "Download a page, or it with its subpages, as an archive",
    description: `Needs project.view in the place of the page. ${PAGE_ARCHIVE}`,
    params: pageParamsSchema,
    query: pageArchiveQuerySchema,
    limit: "exports",
    responses: { 200: "binary" },
    errors: [503],
  },
  {
    method: "GET",
    path: "/api/v1/teamspaces/{teamspaceId}/export/archive",
    right: "export",
    summary: "Download the pages of a teamspace as an archive",
    description: `Needs project.view in the teamspace. ${PAGE_ARCHIVE}`,
    params: teamspaceParamsSchema,
    limit: "exports",
    responses: { 200: "binary" },
    errors: [503],
  },
  {
    method: "GET",
    path: "/api/v1/teamspaces/{teamspaceId}/export/pages",
    right: "export",
    summary: "Download the pages and boards of a teamspace as a ZIP",
    description:
      "Needs project.view in the teamspace. One Markdown file per page with title, type, labels, id and the values of its custom fields as front matter, the current content only. Each board is an .excalidraw file, whose images name their file by id only. One whose content cannot be read is a text file that says so.",
    params: teamspaceParamsSchema,
    limit: "exports",
    responses: { 200: "binary" },
  },
  {
    method: "GET",
    path: IMPORTS,
    summary: "The own imports into a project",
    description: `Needs the permission to edit in the project. ${ownOnly} The last one comes first.`,
    params: projectParamsSchema,
    query: importListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(importSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: IMPORTS,
    right: "import",
    summary: "Upload tasks for an import into a project",
    description: `Needs the permission to edit in the project. Creates no task: the upload is kept for the mapping of its values and the preview. The body is the open import format in version ${IMPORT_FORMAT_VERSION}, another version answers 422 unsupported_format_version. Beyond ${IMPORT_MAX_BYTES / 1024 / 1024} MiB the answer is 413. What is not executed in time is deleted, see expiresAt.`,
    params: projectParamsSchema,
    body: importFormatSchema,
    responses: { 201: importStateSchema },
    errors: [413],
  },
  {
    method: "POST",
    path: `${IMPORTS}/csv/analysis`,
    right: "import",
    summary: "Look at a CSV file before an import",
    description: `Needs the permission to edit in the project. Tells the delimiter, the columns with a few values and what their names suggest. Changes nothing and keeps nothing of the file. The body is at most ${IMPORT_MAX_BYTES / 1024 / 1024} MiB, else 413.`,
    params: projectParamsSchema,
    body: csvAnalysisSchema,
    storesNothing: true,
    responses: { 200: csvAnalysisResultSchema },
    errors: [413],
  },
  {
    method: "POST",
    path: `${IMPORTS}/csv`,
    right: "import",
    summary: "Upload a CSV file for an import into a project",
    description: `Needs the permission to edit in the project. The rows are translated into the open import format, and the import goes on like any other. A row that cannot be used, such as one with another number of values, an empty title or an invalid date, is left out and listed under skipped-rows, the others are kept. A file that cannot be read or has no usable row answers 400. The body is at most ${IMPORT_MAX_BYTES / 1024 / 1024} MiB and at most ${IMPORT_MAX_TASKS} rows, else 413 or 400. A file of the task export is recognized by its first column: its formula protection is taken back, its lists are split at '|' and its times name their time zone, whatever listSeparator says.`,
    params: projectParamsSchema,
    body: csvImportSchema,
    responses: { 201: importStateSchema },
    errors: [413],
  },
  {
    method: "GET",
    path: `${IMPORT}/skipped-rows`,
    summary: "Rows of a CSV file that an import left out",
    description: `In the order of the file, empty for another import. ${ownOnly}`,
    params: importParamsSchema,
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
    path: IMPORT,
    summary: "Where an import stands",
    description: ownOnly,
    params: importParamsSchema,
    responses: { 200: importSchema },
  },
  {
    method: "DELETE",
    path: IMPORT,
    right: "import",
    summary: "Discard an import",
    description: `Deletes it with everything uploaded. That ends its execution, and what was created until then stays. ${ownOnly}`,
    params: importParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/mapping`,
    summary: "The mapping of an import",
    description: `Every value that the source names, once, with what it is in Qatlas One. A value goes to the only one of the same name until somebody decides otherwise. Options and persons of a custom field appear once the field is mapped to one that has them. ${ownOnly}`,
    params: importParamsSchema,
    query: mappingListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(mappingEntryShape).partial()),
        ...pageShape,
      }),
    },
  },
  {
    method: "PATCH",
    path: `${IMPORT}/mapping`,
    right: "import",
    summary: "Set the mapping of an import",
    description: `Decides about the named values. A field takes the values of one field of the source, everything else can take several. When a field is mapped to another one, earlier decisions about its options end. A preview no longer counts afterwards, also one that is being made. 409 while the import is being executed. ${ownOnly}`,
    params: importParamsSchema,
    body: mappingChangeSchema,
    responses: { 200: importStateSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${IMPORT}/preview`,
    right: "import",
    summary: "Request the preview of an import",
    description: `The preview is made in the background with the rights of whoever requests it here, and changes no task. The status of the import tells when it is complete. 409 while the import is being executed. ${ownOnly}`,
    params: importParamsSchema,
    responses: { 200: importStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/preview`,
    summary: "The preview of an import, task by task",
    description: `In the order of the upload. Answers 409 while there is no complete preview for the current mapping. ${ownOnly}`,
    params: importParamsSchema,
    query: previewListQuerySchema,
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
    summary: "Execute the preview of an import",
    description: [
      "Needs a complete preview, and its version. The tasks are written in the background with the rights that whoever requests it here has at that time. Creates the new tasks with everything the preview names, connects them with each other and with those already there, and adds new comments under the name and time of the source. A task that is there already keeps everything it has, also where the source differs, unless overwrite names it. Nothing in the trash is changed. What cannot be taken over is kept as a problem of its task and does not stop the others. The status and execution of the import tell how far it is, its reconciliation what arrived.",
      "overwrite needs the permission to manage the project, 403 without it. Such a task gets exactly the changes that the preview shows, emptied values, its parent and the dependencies it loses included. Everything else about it stays, its other projects and dependencies on tasks that the account does not see as well. When anybody changed the task or what it waits for since the preview, or the permission is gone by then, it stays as it is. An id that is not in the import, or whose task has not the outcome different, answers 400 and starts nothing.",
      "Request it again with the current version and without overwrite when it failed or makes no progress: it goes on where it stopped with the tasks chosen first, and does nothing twice. Naming overwrite then answers 409. To choose others, make a new preview once the execution is over or has failed. A new mapping or preview after a failure gives up the rest instead: what was written then counts as present, and links it still lacks only show as differences.",
      ownOnly,
    ].join("\n\n"),
    params: importParamsSchema,
    body: executionSchema,
    optionalBody: true,
    responses: { 200: importStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/execution`,
    summary: "What became of the tasks of an import",
    description: `In the order of the upload, also while the import is being executed. Answers 409 when the current preview was not executed. ${ownOnly}`,
    params: importParamsSchema,
    query: executionListQuerySchema,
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
    summary: "What of an import is in Qatlas One, task by task",
    description: `Every task of the upload compared with the one in Qatlas One at the end of the execution, in the order of the upload. The totals are in the reconciliation of the import. Answers 409 while the import is not executed. ${ownOnly}`,
    params: importParamsSchema,
    query: reconciledListQuerySchema,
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
    path: `${IMPORT}/absent-tasks`,
    summary: "Tasks of earlier imports that an import does not name",
    description: `Tasks in the project from the same source whose id is not in the upload, as they are now, those in the trash aside. They may be gone in the source. Nothing happens to them. Answers 409 while the import is not executed. ${ownOnly}`,
    params: importParamsSchema,
    query: absentTaskListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(absentTaskShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
];
