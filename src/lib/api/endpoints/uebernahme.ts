import { z } from "zod";
import {
  IMPORT_FORMAT_VERSION,
  IMPORT_MAX_BYTES,
  importFormatSchema,
} from "@/lib/import/format";
import {
  EXECUTION_RESULTS,
  IMPORT_STATUSES,
  MAPPING_KINDS,
  PREVIEW_OUTCOMES,
  PROBLEM_CODES,
  UNMAPPED_REASONS,
} from "@/lib/import/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { projectParamsSchema } from "./zugriff";

const stateShape = {
  id: z.uuid(),
  projectId: z.uuid(),
  status: z.enum(IMPORT_STATUSES).meta({
    description:
      "uploaded: has no preview for its current mapping. previewing: the preview is being made. previewed: the preview is complete. executing: the tasks are being created, execution tells how far. executed: done, also when it left out something. failed: the preview could not be made or, when summary is not null, its execution stopped. A preview or an execution that makes no progress for minutes can be requested again.",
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

const linkField = z.enum(["parent", "blockedBy"]);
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
  changes: z
    .array(
      z.object({
        field: z.string().meta({
          description: "A field of the task or customFields.<fieldId>.",
        }),
        oldValue: z.unknown().meta({
          description: "In Buketz, in the form the task carries it.",
        }),
        newValue: z.unknown().meta({
          description:
            "From the source, mapped. parent and blockedBy name tasks as { originId, taskId, hidden }: taskId is null for a task that is not in Buketz yet, originId for one that is not from this source, and both are for the present parent when the account does not see it.",
        }),
      }),
    )
    .meta({
      description:
        "What differs, for a new task everything it would hold. A property that the source does not mention never differs. Empty for a task in the trash.",
    }),
  unmapped: z
    .array(
      z.object({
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
      }),
    )
    .meta({
      description:
        "Every value that would not be taken over, each option and label on its own.",
    }),
  errors: z
    .array(
      z.object({
        code: z.enum(["missing_reference", "cycle"]).meta({
          description:
            "missing_reference: neither in the upload nor imported before. cycle: the tasks would wait for or lie below each other, together with what is in Buketz.",
        }),
        field: linkField,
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
      "null: still to come. created: a new task. unchanged: it was there already and stays as it is, also where the source differs. trashed: imported before and in the trash, nothing was changed. rejected: not created, see problems.",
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
            "missing_reference: the other task was not created or left the project. cycle: the tasks would wait for or lie below each other. trashed: the task, or the one it refers to, is in the trash. invalid_value: the value cannot be chosen any more, see message. incomplete: a required field is empty and the status is done. conflict: somebody changed the task meanwhile, and that stays. forbidden: the account may not do this at the task. stale_preview: the task is no longer what the preview saw, make a new one.",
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
        "Why the task was rejected, or what a created or unchanged one lacks.",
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
/** Cursor of the preview and the execution. */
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
    summary: "Upload tasks for an import into a project",
    description: `Needs the permission to edit in the project. Creates no task: the upload is kept for the mapping of its values and the preview. The body is the open import format in version ${IMPORT_FORMAT_VERSION}, another version answers 422 unsupported_format_version. Beyond ${IMPORT_MAX_BYTES / 1024 / 1024} MiB the answer is 413. What is not executed in time is deleted, see expiresAt.`,
    params: projectParamsSchema,
    body: importFormatSchema,
    responses: { 201: importStateSchema },
    errors: [413],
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
    description: `Every value that the source names, once, with what it is in Buketz. A value goes to the only one of the same name until somebody decides otherwise. Options and persons of a custom field appear once the field is mapped to one that has them. ${ownOnly}`,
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
    summary: "Execute the preview of an import",
    description: `Needs a complete preview, and its version. The tasks are written in the background with the rights that whoever requests it here has at that time. Creates the new tasks with everything the preview names, connects them with each other and with those already there, and adds new comments under the name and time of the source. A task that is there already keeps everything it has, also where the source differs, and nothing in the trash is changed. What cannot be taken over is kept as a problem of its task and does not stop the others. The status and execution of the import tell how far it is. Request it again with the current version when it failed or makes no progress: it goes on where it stopped and creates nothing twice. A new mapping or preview after a failure gives up the rest instead: what was created then counts as present, and links it still lacks only show as differences. ${ownOnly}`,
    params: importParamsSchema,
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
];
