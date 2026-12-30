import { z } from "zod";
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_FILES,
  MAX_IMPORT_ITEMS,
  PAGE_EXECUTION_RESULTS,
  PAGE_IMPORT_CHANGES,
  PAGE_IMPORT_ERRORS,
  PAGE_IMPORT_FORMATS,
  PAGE_IMPORT_KINDS,
  PAGE_IMPORT_STATUSES,
  PAGE_PROBLEM_CODES,
  SOURCE_MAX_LENGTH,
  TYPE_MAX_LENGTH,
} from "@/lib/import/pages/rules";
import { DROPPED_FIELD_REASONS } from "@/lib/import/pages/fields";
import { PREVIEW_OUTCOMES, RECONCILED_OUTCOMES } from "@/lib/import/rules";
import { CONTENT_MAX_BYTES } from "@/lib/pages/rules";
import { MAX_ENTRY_BYTES, MAX_INPUT_BYTES } from "@/lib/reader/protocol";
import { versionField, type Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import { listQuery } from "../query";
import { teamspaceParamsSchema } from "./projektwissen";
import { projectParamsSchema } from "./zugriff";

const MB = 1024 * 1024;

const stateShape = {
  id: z.uuid(),
  projectId: z.uuid().nullable().meta({
    description: "null for an import into a teamspace.",
  }),
  teamspaceId: z.uuid().nullable().meta({
    description: "null for an import into a project.",
  }),
  status: z.enum(PAGE_IMPORT_STATUSES).meta({
    description:
      "uploading: takes an archive or files. reading: they are being read. read: has no preview for its current mapping. previewing: the preview is being made. previewed: the preview is complete. executing: pages and files are being written and then compared with the source, execution tells how far. executed: done, also when it left out something. failed: see errorCode; when execution is not null, the execution stopped. A step that makes no progress for minutes can be requested again.",
  }),
  errorCode: z.enum(PAGE_IMPORT_ERRORS).nullable().meta({
    description:
      "Why it failed, null otherwise. archive_password, archive_damaged, archive_too_large, archive_unreadable: the archive cannot be read. archive_newer: the archive of pages comes from a newer version of Qatlas One. archive_invalid: its manifest is damaged or contradicts itself. archive_entries: entries are missing, additional or there twice. unsafe_path: a path is absolute, leads out of the collection or is too long. too_many_entries, no_markdown: what the collection holds. content_missing: a content is not in the storage any more. For all of these, upload again into a new import. parent_missing: the page to import under is not in the place any more, and no_page_type: no longer used. Correct that and request the same step again. place_archived: the place was archived during the execution; bring it back and request the execution again. storage_limit_reached: the workspace has reached the limit of its storage, make room or ask an instance admin for a higher one, then request the same step again. internal: request the same step again.",
  }),
  pageCount: z.int().nullable().meta({
    description:
      "Pages in the collection, folders included. null until it was read.",
  }),
  fileCount: z.int().nullable().meta({
    description: "Files in the collection that are no Markdown, null likewise.",
  }),
  version: z.int().meta({
    description:
      "Needed to change or discard it. Counts every change of the status too, but not the contents while it is uploading.",
  }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  expiresAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC, null once it is executed. An import that is not executed by then is deleted with everything uploaded. Requesting its next step extends it.",
  }),
};
/** The answer to a write. It is stored for repetitions, so it carries nothing that was uploaded. */
export const pageImportStateSchema = z.object(stateShape);

const both = (description: string, more: z.ZodRawShape = {}) =>
  z.object({ source: z.int(), here: z.int(), ...more }).meta({ description });
const objects = (description: string) =>
  both(description, {
    different: z.int().meta({
      description: "Of those in Qatlas One, the ones that differ in something.",
    }),
    missing: z.int().meta({ description: "Not in Qatlas One at all." }),
    trashed: z.int().meta({ description: "In the trash." }),
  });

const outcomes = (description: string) =>
  z
    .object(
      Object.fromEntries(
        PREVIEW_OUTCOMES.map((outcome) => [outcome, z.int()]),
      ) as Record<(typeof PREVIEW_OUTCOMES)[number], z.ZodInt>,
    )
    .meta({ description });

export const pageImportSchema = z.object({
  ...stateShape,
  source: z.string().meta({
    description:
      "As sent, qatlas-one-page once an archive of pages was read. Untrusted content.",
  }),
  format: z.enum(PAGE_IMPORT_FORMATS).meta({
    description:
      "What the import holds, told by its content once it was read, markdown until then. markdown: a collection of Markdown files. qatlas-one-page: an archive of pages that Qatlas One has exported. Its pages and files are identified by their id in the instance of the archive, which their path is.",
  }),
  uploaded: z
    .object({
      files: z.int(),
      bytes: z.int(),
      archive: z.boolean().meta({
        description: "true while it holds an archive that was not read yet.",
      }),
    })
    .meta({ description: "The contents that it holds." }),
  parentId: z.uuid().nullable().meta({
    description: "The page under which it goes, null for the top of the place.",
  }),
  defaultType: z.uuid().nullable().meta({
    deprecated: true,
    description:
      "As it was sent: the label, or the page type from before pages had labels, for pages that would get no label otherwise. null, or one that is not active any more: they get none.",
  }),
  keepOriginals: z.boolean().meta({
    description:
      "Whether the Markdown files also become files of the place, as they are.",
  }),
  skipped: z
    .object({
      macos: z.int().meta({ description: "Entries that macOS adds." }),
      hidden: z.int().meta({
        description: "Files and folders with a dot in front.",
      }),
      system: z.int().meta({ description: "Thumbs.db and desktop.ini." }),
      duplicates: z.array(z.string()).meta({
        description:
          "The first hundred paths that came more than once. The first entry of each counts. Untrusted content.",
      }),
      duplicateCount: z.int(),
    })
    .nullable()
    .meta({ description: "What was left out, null until it was read." }),
  summary: z
    .object({
      pages: outcomes("Pages by outcome."),
      files: outcomes(
        "Files by outcome, with the Markdown files if keepOriginals is set.",
      ),
      changedHere: z.int().meta({
        description:
          "Those of the different ones that somebody changed in Qatlas One since the last import.",
      }),
      unfilled: z.int().meta({
        description:
          "Those of the different ones that are empty pages of an interrupted import. They get their content without overwrite.",
      }),
      openLinks: z.int().meta({
        description:
          "Links that have no target and stay as they are, issueLinks included.",
      }),
      issueLinks: z.int().meta({
        description:
          "Of openLinks, those to issues, which are no task that the account sees or several. They still lead to their address.",
      }),
      hiddenLinks: z.int().meta({
        description:
          "Of openLinks, those in an archive of pages whose target was hidden from the account that exported it. They are only counted.",
      }),
      notes: z.int().meta({
        description:
          "Places that a page will not hold as the Markdown says them.",
      }),
      errors: z.int().meta({
        description:
          "Pages and files whose content cannot be taken over. A folder still becomes a page then, without content.",
      }),
      unmappedTypes: z.int().meta({
        description:
          "Pages with a label without a counterpart, which is left out.",
      }),
      unmappedFields: z.int().optional().meta({
        description:
          "Pages with a value of a custom field without a counterpart, which is left out. See droppedFields in the preview. Missing in a preview from before pages had custom fields.",
      }),
    })
    .nullable()
    .meta({
      description:
        "Totals of the preview, null while there is no complete one for the current mapping.",
    }),
  execution: z
    .object({
      total: z.int().meta({ description: "Pages and files in all." }),
      remaining: z.int().meta({
        description: "Those that are not complete yet, 0 once it is executed.",
      }),
      ...(Object.fromEntries(
        PAGE_EXECUTION_RESULTS.map((result) => [result, z.int()]),
      ) as Record<(typeof PAGE_EXECUTION_RESULTS)[number], z.ZodInt>),
      problems: z.int(),
    })
    .nullable()
    .meta({
      description:
        "How far the execution is: pages and files by result, and problems. null until the preview is executed.",
    }),
  reconciliation: z
    .object({
      pages: objects(
        "Pages in the source and in Qatlas One, folders included.",
      ),
      files: objects(
        "Files likewise, with the Markdown files if keepOriginals is set.",
      ),
      subpages: both(
        "Pages that lie below another one of the source, and those that lie below the same one in Qatlas One.",
      ),
      links: both(
        "Links of the source to pages, files and issues, and those that lead to their target in Qatlas One. The rest are openLinks of the execution.",
      ),
      absent: z
        .object({ pages: z.int(), files: z.int(), trashed: z.int() })
        .meta({
          description:
            "Pages and files of earlier imports from the same source that it does not hold any more, and further pages of them in the trash. Nothing happens to them. Always 0 for an archive of pages, which may be a part of them.",
        }),
    })
    .nullable()
    .meta({
      description:
        "What the source holds and what is in Qatlas One, read from the pages and files themselves when the execution was over. What the account does not see and what is in the trash does not count in Qatlas One. null while the import is not executed.",
    }),
});
export const PAGE_IMPORT_FIELDS = Object.keys(pageImportSchema.shape);
export const PAGE_IMPORT_CORE_FIELDS = [
  "id",
  "source",
  "status",
  "pageCount",
  "fileCount",
  "version",
] as const;
export const pageImportListQuerySchema = listQuery(
  PAGE_IMPORT_FIELDS,
  PAGE_IMPORT_CORE_FIELDS,
);
export const pageImportCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
export const pageImportParamsSchema = z.object({ importId: z.uuid() });

export const pageImportCreationSchema = z.strictObject({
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
      description: `Name of the collection, 1 to ${SOURCE_MAX_LENGTH} characters. The same at every import of it into this place, because pages and files are found again by it and their path. An archive of pages brings its own, which takes the place of this one.`,
    }),
});

export const pageImportFileQuerySchema = z.strictObject({
  path: z.string().meta({
    description:
      "Path in the collection with the name of the file, percent-encoded UTF-8, folders separated by a slash. Only text, never a path on the server.",
  }),
});
export const uploadedSchema = z.object({
  files: z.int().meta({ description: "Contents that the import holds now." }),
  bytes: z.int(),
});

const labelEntryShape = {
  source: z.string().meta({
    description:
      "A label as the source names it, in labels of the front matter or of an archive of pages, or as its type. Untrusted content.",
  }),
  label: z.uuid().nullable().meta({
    description:
      "Id of an active label of the workspace. null: it is left out.",
  }),
  target: z.uuid().nullable().meta({
    deprecated: true,
    description: "Use label. The same as an entry of the catalog page-types.",
  }),
  decided: z.boolean().meta({
    description:
      "false: nobody decided, the label is the only one of the same name.",
  }),
  pages: z.int().meta({ description: "Number of pages that name it." }),
};
export const IMPORT_LABEL_FIELDS = Object.keys(labelEntryShape);
export const importLabelListQuerySchema = listQuery(
  IMPORT_LABEL_FIELDS,
  IMPORT_LABEL_FIELDS,
);
/** Of the labels, the preview and the execution. */
export const pageImportNumberSchema = z.object({ number: z.int().min(1) });

const MAX_DECISIONS = 1000;
const mappingList = z
  .array(
    z.strictObject({
      source: z.string().min(1).max(TYPE_MAX_LENGTH),
      target: z.uuid().nullable().meta({
        description:
          "Id of an active label of the workspace. null: it is left out.",
      }),
    }),
  )
  .max(MAX_DECISIONS)
  .optional();
export const pageMappingChangeSchema = z.strictObject({
  version: versionField,
  labels: mappingList.meta({
    description: `At most ${MAX_DECISIONS}. Labels that are not named stay as they are.`,
  }),
  types: mappingList.meta({
    deprecated: true,
    description: "Use labels, which takes the same.",
  }),
  defaultType: z.uuid().nullable().optional().meta({
    deprecated: true,
    description:
      "Id of an active label of the workspace, or of a page type from before, for pages that would get no label otherwise. null for none.",
  }),
  parentId: z.uuid().nullable().optional().meta({
    description:
      "A page of the same place under which the import goes, null for the top.",
  }),
  keepOriginals: z.boolean().optional().meta({
    description:
      "Whether the Markdown files also become files of the place, as they are.",
  }),
});

const previewItemShape = {
  number: z.int().meta({
    description:
      "From 1: the pages with every parent before its children, then the files, then the Markdown files if keepOriginals is set.",
  }),
  kind: z.enum(PAGE_IMPORT_KINDS).meta({
    description:
      "page, file, or original for a Markdown file that is also kept as it is.",
  }),
  path: z.string().meta({
    description:
      "In the source, what identifies it at the next import. For a page that stands for a folder, that of the folder. Untrusted content.",
  }),
  parent: z.int().nullable().meta({
    description:
      "Number of the page above, null for a file and at the top of the import.",
  }),
  title: z.string().meta({
    description:
      "Of the page, or the name of the file. Untrusted content of the source.",
  }),
  sourceLabels: z.array(z.string()).meta({
    description: "The labels that the source names. Untrusted content.",
  }),
  labels: z.array(z.uuid()).nullable().meta({
    description:
      "Ids of the labels it gets. null for a file, and when the source says nothing about labels: a new page gets none then, and one that is there keeps its own.",
  }),
  customFields: z.record(z.uuid(), valueField).nullable().meta({
    description:
      "Values of custom fields that a new page gets, or that one that is there gets instead of its own, by field id. null as a value: the field is emptied. Fields and options of an archive of pages go to those of the same name, a field also needs the same type, and a page can have those of the workspace and of its project. A field that is there but not named here keeps its value. null for a file, and when the source says nothing about any.",
  }),
  droppedFields: z
    .array(
      z.object({
        name: z.string().meta({
          description: "As the source names the field. Untrusted content.",
        }),
        reason: z.enum(DROPPED_FIELD_REASONS).meta({
          description:
            "person: an archive names no people, so the value of such a field is not in it. no_field: no field that is not archived, or several, have this name and type. no_option: the field has no active option of the names in options, or several. invalid: the value cannot be read.",
        }),
        options: z.array(z.string()).meta({
          description:
            "Only with no_option: the names of those that are missing. The others of a field with several still count. Untrusted content.",
        }),
      }),
    )
    .meta({
      description:
        "Values that the source names and that are left out. The import creates no fields and no options.",
    }),
  sourceType: z.string().nullable().meta({
    deprecated: true,
    description: "Use sourceLabels. The first of them.",
  }),
  type: z.uuid().nullable().meta({
    deprecated: true,
    description:
      "Use labels. The page type that stands for them, null for a file.",
  }),
  outcome: z.enum(PREVIEW_OUTCOMES).meta({
    description:
      "new: comes with this import. same: nothing differs. different: see changes. trashed: imported before and in the trash now. invalid: see error and blockedBy, nothing comes and what is there stays.",
  }),
  objectId: z.uuid().nullable().meta({
    description:
      "The page or file of an earlier import, null when there is none.",
  }),
  changedHere: z.boolean().nullable().meta({
    description:
      "Only for a different one: true when somebody changed it in Qatlas One since the last import, false when only the source did.",
  }),
  changes: z
    .array(
      z.object({
        field: z.enum(PAGE_IMPORT_CHANGES).meta({
          description:
            "title is the name of a file. parent is the page above. content tells of any change of the text or the bytes. type is deprecated and only appears in imports from before pages had labels, which have labels instead. customFields are those of the values that differ.",
        }),
        oldValue: z.string().nullable().meta({
          description:
            "In Qatlas One: a title, the id of a page, the ids of labels, joined with commas, or the differing values of custom fields as a JSON object by field id, null for an empty one. null for a content, for the top of the place and for no label.",
        }),
        newValue: z.string().nullable().meta({
          description:
            "From the source likewise, null also for a page that comes with this import.",
        }),
        changedHere: z.boolean(),
      }),
    )
    .meta({
      description: "What an overwriting would change, empty for a new one.",
    }),
  openLinks: z
    .array(
      z.object({
        line: z.int().meta({
          description:
            "In the file, from 1. In an archive of pages the number of the block at the top level of the page.",
        }),
        text: z.string().meta({
          description:
            "As written, shortened. In an archive of pages the title of the target, empty when there is none. Untrusted content.",
        }),
        kind: z.enum([
          "page",
          "file",
          "image",
          "issue",
          "task",
          "project",
          "teamspace",
          "base",
          "app",
          "board",
          "account",
        ]),
        reason: z
          .enum([
            "dead",
            "no_task",
            "ambiguous",
            "trashed",
            "invalid",
            "outside",
          ])
          .meta({
            description:
              "outside: the target lies outside of the archive of pages. dead: the source holds no such page or file. no_task: no task of the workspace that the account sees came from the issue, and the link still leads to its address. ambiguous: there are several targets; for an issue a task of the place itself comes first. trashed: the target is in the trash. invalid: it cannot be taken over.",
          }),
      }),
    )
    .meta({
      description:
        "Links that stay as they are, at most the first hundred. One with several places in the page can stand here once. In an archive of pages these are references, mentions and blocks that show an object, and a text with the title takes their place.",
    }),
  openLinkCount: z.int(),
  isUnfilled: z.boolean().meta({
    description:
      "An empty page of an import that was interrupted, and nobody has changed it. It gets its content without overwrite.",
  }),
  notes: z
    .array(
      z.object({
        code: z.string().meta({
          description:
            "Such as image_as_link, html_as_text, address_removed or unknown_directive. shown_as_code: the whole text stands as one code block. unknown_block: this version does not know a block of an archive of pages and keeps it as it is.",
        }),
        line: z.int().meta({ description: "As in openLinks." }),
        value: z.string().optional().meta({
          description: "What it is about, shortened. Untrusted content.",
        }),
      }),
    )
    .meta({
      description:
        "What the page will not hold as the Markdown says it, at most the first hundred.",
    }),
  noteCount: z.int(),
  error: z
    .object({
      code: z.string().meta({
        description:
          "Such as markdown_too_large, not_utf8, too_many_blocks, file_too_large or invalid_name. In an archive of pages also no_content, invalid_content or newer_format for a page, and for a file file_differs when it is not what the archive says, or file_pending, file_blocked, file_replaced or file_unavailable when the export left it out.",
      }),
      line: z.int().optional(),
      limit: z.int().optional(),
    })
    .nullable()
    .meta({
      description:
        "Why its content cannot be taken over. The page of a folder comes without content then.",
    }),
  blockedBy: z
    .enum(["parent_trashed", "parent_missing", "unavailable"])
    .nullable()
    .meta({
      description:
        "Why one without an error does not come: the page above is in the trash or does not come either, or the file cannot be taken over at the moment.",
    }),
};
export const PAGE_PREVIEW_CORE_FIELDS = [
  "number",
  "kind",
  "path",
  "parent",
  "title",
  "outcome",
  "changedHere",
  "objectId",
] as const;
export const pagePreviewListQuerySchema = listQuery(
  Object.keys(previewItemShape),
  PAGE_PREVIEW_CORE_FIELDS,
).extend({
  kind: z.enum(PAGE_IMPORT_KINDS).optional(),
  outcome: z.enum(PREVIEW_OUTCOMES).optional().meta({
    description: "Only those with this outcome.",
  }),
  finding: z.enum(["links", "notes", "error", "changedHere"]).optional().meta({
    description:
      "Only those with openLinks, notes or an error, or that somebody changed in Qatlas One.",
  }),
});

export const pageExecutionSchema = z.strictObject({
  version: versionField,
  overwrite: z
    .union([
      z.literal("different"),
      z.array(z.int().min(1)).min(1).max(MAX_IMPORT_ITEMS),
    ])
    .optional()
    .meta({
      description:
        "Which pages and files of earlier imports get what the source says: different for all with this outcome in the preview, or a list of their numbers there. None without it. Needs the permission to manage the place.",
    }),
});

const { number, kind, path, parent, title } = previewItemShape;
const { sourceLabels, labels, sourceType, type } = previewItemShape;
const { customFields, droppedFields } = previewItemShape;
const { error, notes, noteCount } = previewItemShape;
const executionItemShape = {
  number,
  kind,
  path,
  parent,
  title,
  sourceLabels,
  labels,
  customFields,
  droppedFields,
  sourceType,
  type,
  result: z.enum(PAGE_EXECUTION_RESULTS).nullable().meta({
    description:
      "null: still to come. created: a new page or file. filled: an empty page of an interrupted import got its content. unchanged: it was there already and stays as it is, also where the source differs. One that was chosen to be overwritten tells the reason in problems. overwritten: it has what the source says, except for what problems names; a page keeps what was there as a version, a file has a new version. trashed: the page is in the trash, nothing was changed. rejected: not created, see problems.",
  }),
  objectId: z.uuid().nullable().meta({
    description: "The page or file, null for a rejected one.",
  }),
  problems: z
    .array(
      z.object({
        code: z.enum(PAGE_PROBLEM_CODES).meta({
          description:
            "content_error: the content cannot be taken over, see error if the preview knew it already. content_missing: it is not in the storage any more. parent_trashed, parent_missing: the page above is in the trash or was not created. cycle: it would lie below itself. invalid_type: the type or a label is not active any more. invalid_value: a value of a custom field cannot be chosen any more since the preview, the others count. invalid_title: the title or name cannot be used. trashed: the page came into the trash meanwhile. conflict: somebody changed it since the preview, and that stays. restricted: only certain people may change the page or add pages below the one above it. locked: the page is locked against changes, and that stays. forbidden: the account no longer manages the place and may not overwrite. unavailable: the file cannot be taken over at the moment, a later import may do it. stale_preview: it is no longer what the preview saw, begin a new import.",
        }),
        field: z.enum(PAGE_IMPORT_CHANGES).nullable().meta({
          description: "The part that it concerns, null for all of it.",
        }),
      }),
    )
    .meta({
      description: "Why it was rejected or not overwritten, or what it lacks.",
    }),
  outcome: z.enum(RECONCILED_OUTCOMES).nullable().meta({
    description:
      "How it compares with the source, null until the import is executed. complete: it is what the source says. different: see changes. missing: it is not in Qatlas One, problems tell why. trashed: it is in the trash.",
  }),
  changes: previewItemShape.changes.nullable().meta({
    description:
      "What still differs, as in the preview. null until the import is executed.",
  }),
  openLinks: previewItemShape.openLinks.nullable().meta({
    description:
      "Links that have no target now, as in the preview. null until the import is executed.",
  }),
  openLinkCount: z.int().nullable(),
  error,
  notes,
  noteCount,
};
export const PAGE_EXECUTION_CORE_FIELDS = [
  "number",
  "kind",
  "path",
  "title",
  "result",
  "objectId",
  "problems",
  "outcome",
] as const;
export const pageExecutionListQuerySchema = listQuery(
  Object.keys(executionItemShape),
  PAGE_EXECUTION_CORE_FIELDS,
).extend({
  kind: z.enum(PAGE_IMPORT_KINDS).optional(),
  result: z.enum(PAGE_EXECUTION_RESULTS).optional().meta({
    description: "Only those with this result.",
  }),
  outcome: z.enum(RECONCILED_OUTCOMES).optional().meta({
    description: "Only those with this outcome, none before it is executed.",
  }),
  finding: z.enum(["problems", "links", "notes"]).optional().meta({
    description: "Only those with problems, openLinks or notes.",
  }),
});

const absentEntryShape = {
  objectId: z.uuid(),
  kind,
  path: z.string().meta({
    description: "In the source. Untrusted content.",
  }),
};
export const ABSENT_ENTRY_FIELDS = Object.keys(absentEntryShape);
export const absentEntryListQuerySchema = listQuery(
  ABSENT_ENTRY_FIELDS,
  ABSENT_ENTRY_FIELDS,
);
export const absentEntryCursorSchema = z.object({ objectId: z.uuid() });

const pageShape = {
  nextCursor: z.string().nullable().meta({
    description: "Cursor of the next page, null on the last page.",
  }),
  version: z.int().meta({
    description:
      "The version of the import. When it changes between two pages, start again.",
  }),
};
const importListResponse = z.object({
  data: z.array(pageImportSchema.partial()),
  nextCursor: pageShape.nextCursor,
});

const PROJECT_IMPORTS = "/api/v1/projects/{projectId}/page-imports";
const TEAMSPACE_IMPORTS = "/api/v1/teamspaces/{teamspaceId}/page-imports";
const IMPORT = "/api/v1/page-imports/{importId}";
const ownOnly =
  "An import is only visible to whoever made it, with the same token or in person, and only while the account may edit in the place.";
const creation =
  "Creates no page. Then upload an archive or files, request the reading, set the mapping if needed, and request the preview. An import from a source that was imported into this place before starts with the mapping of that import.";
const content =
  "The body is the content itself, neither a form nor encoded; its Content-Type is ignored. A repetition with the same Idempotency-Key has to send the content again and gets the first answer. 409 once the reading was requested, and for files beside an archive.";

export const seitenimportEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: PROJECT_IMPORTS,
    summary: "The own imports of pages into a project",
    description: `Needs the permission to edit in the project. ${ownOnly} The last one comes first.`,
    params: projectParamsSchema,
    query: pageImportListQuerySchema,
    responses: { 200: importListResponse },
  },
  {
    method: "POST",
    path: PROJECT_IMPORTS,
    right: "import",
    summary: "Begin an import of pages into a project",
    description: `Needs the permission to edit in the project. ${creation} 409 for an archived project.`,
    params: projectParamsSchema,
    body: pageImportCreationSchema,
    responses: { 201: pageImportStateSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: TEAMSPACE_IMPORTS,
    summary: "The own imports of pages into a teamspace",
    description: `Needs the permission to edit in the teamspace. ${ownOnly} The last one comes first.`,
    params: teamspaceParamsSchema,
    query: pageImportListQuerySchema,
    responses: { 200: importListResponse },
  },
  {
    method: "POST",
    path: TEAMSPACE_IMPORTS,
    right: "import",
    summary: "Begin an import of pages into a teamspace",
    description: `Needs the permission to edit in the teamspace. ${creation} 409 for an archived teamspace.`,
    params: teamspaceParamsSchema,
    body: pageImportCreationSchema,
    responses: { 201: pageImportStateSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: IMPORT,
    summary: "Where an import of pages stands",
    description: ownOnly,
    params: pageImportParamsSchema,
    responses: { 200: pageImportSchema },
  },
  {
    method: "DELETE",
    path: IMPORT,
    right: "import",
    summary: "Discard an import of pages",
    description: `Deletes it with everything uploaded. That ends its execution, and what was created until then stays. ${ownOnly}`,
    params: pageImportParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${IMPORT}/archive`,
    right: "import",
    summary: "Upload a collection or an archive of pages as a ZIP",
    description: `An archive of pages that Qatlas One has exported is recognised by its content and takes no part in what follows about folders; it has to be as it was exported, and one of a newer version of Qatlas One ends the reading with archive_newer. In a collection of Markdown files, folders become pages with subpages, README.md or index.md in one becomes its content, and a single folder around everything is left out. At most ${MAX_INPUT_BYTES / MB} MiB and the size limit of the instance for a file, else 413. When it is read, at most ${MAX_IMPORT_ITEMS} entries with ${MAX_IMPORT_BYTES / MB} MiB unpacked count; an entry beyond ${MAX_ENTRY_BYTES / MB} MiB is left out. Another archive takes the place of the one before. ${content} ${ownOnly}`,
    params: pageImportParamsSchema,
    body: "binary",
    responses: { 201: uploadedSchema },
    errors: [409, 413, 507],
  },
  {
    method: "POST",
    path: `${IMPORT}/files`,
    right: "import",
    summary: "Upload one file of a collection",
    description: `For a few files, Markdown and what it shows, with their paths. At most ${MAX_IMPORT_FILES} with ${MAX_IMPORT_BYTES / MB} MiB together, and each within the size limit of the instance, else 413; a ZIP takes more. A file whose path is there already takes its place. An absolute path or one that leads upwards answers 400. ${content} ${ownOnly}`,
    params: pageImportParamsSchema,
    query: pageImportFileQuerySchema,
    body: "binary",
    responses: { 201: uploadedSchema },
    errors: [409, 413, 507],
  },
  {
    method: "POST",
    path: `${IMPORT}/reading`,
    right: "import",
    summary: "Request the reading of what was uploaded",
    description: `Ends the upload. The tree of pages, their titles, types and links are read in the background; the status of the import tells when that is done. A Markdown file beyond ${CONTENT_MAX_BYTES} bytes or that is not UTF-8 is no error of the import, the preview tells of it. 409 when nothing was uploaded or it was read already. ${ownOnly}`,
    params: pageImportParamsSchema,
    responses: { 200: pageImportStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/mapping`,
    summary: "The labels that an import names",
    description: `Every label that the pages of the source name, once, with what it is in Qatlas One: those of labels in the front matter or in an archive of pages, without them its type as one label. A name goes to the only label of the same name until somebody decides otherwise, and one without a counterpart is left out. The import creates no labels. Values of custom fields in an archive of pages follow the names alone, see customFields and droppedFields in the preview. parentId and keepOriginals are fields of the import. 409 until it was read. ${ownOnly}`,
    params: pageImportParamsSchema,
    query: importLabelListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(labelEntryShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
  {
    method: "PATCH",
    path: `${IMPORT}/mapping`,
    right: "import",
    summary: "Set the mapping of an import of pages",
    description: `Changes what is sent, everything else stays. A preview no longer counts afterwards, also one that is being made. 409 until it was read and once its execution was requested. ${ownOnly}`,
    params: pageImportParamsSchema,
    body: pageMappingChangeSchema,
    responses: { 200: pageImportStateSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${IMPORT}/preview`,
    right: "import",
    summary: "Request the preview of an import of pages",
    description: `The preview is made in the background with the rights of whoever requests it here, and changes no page. The status of the import tells when it is complete. 409 until it was read and once its execution was requested: what was uploaded goes with that, so another preview needs a new import. ${ownOnly}`,
    params: pageImportParamsSchema,
    responses: { 200: pageImportStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/preview`,
    summary: "The preview of an import of pages, entry by entry",
    description: `The tree of pages and the files, in the order of their numbers. Answers 409 while there is no complete preview for the current mapping. ${ownOnly}`,
    params: pageImportParamsSchema,
    query: pagePreviewListQuerySchema,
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
    summary: "Execute the preview of an import of pages",
    description: [
      "Needs a complete preview, and its version. Pages and files are written in the background with the rights that whoever requests it here has at that time. First all new pages come, every one below its parent and in the order of the source, and all files, which go through the virus scan like any upload; then the contents, with links to pages, files and tasks in place of those of the source. A page or file that is there already stays as it is, also where the source differs, unless overwrite names it. Nothing in the trash is changed. What cannot be taken over is kept as a problem of its entry and does not stop the others. The status and execution of the import tell how far it is, its reconciliation what arrived. No webhook and no notification tells of it.",
      "The blocks of an archive of pages arrive as they are. Only pages and files of the archive become targets again; a text takes the place of whatever points to anything else. A page at the top of the archive that is there already stays below its page.",
      "overwrite needs the permission to manage the place, 403 without it. Such a page gets exactly the changes that the preview shows, and what was there stays as a version. A file gets a new version. When anybody changed it since the preview, or the permission is gone by then, it stays as it is. A number that is not in the import, or whose outcome is not different, answers 400 and starts nothing.",
      "Request it again with the current version and without overwrite when it failed or makes no progress: it goes on where it stopped with what was chosen first, and does nothing twice. Naming overwrite then answers 409. An import takes no other mapping or preview from here on. A new one from the same source finds again what was written, also after an execution that was given up, and gives pages their content that are still empty.",
      ownOnly,
    ].join("\n\n"),
    params: pageImportParamsSchema,
    body: pageExecutionSchema,
    optionalBody: true,
    responses: { 200: pageImportStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/execution`,
    summary: "What became of the pages and files of an import",
    description: `In the order of their numbers, also while the import is being executed. Once it is, every entry was compared with the source again. Answers 409 when the preview was not executed. ${ownOnly}`,
    params: pageImportParamsSchema,
    query: pageExecutionListQuerySchema,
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
    path: `${IMPORT}/absent-entries`,
    summary:
      "Pages and files of earlier imports that the source no longer holds",
    description: `Those in the place from the same source whose path is not in this import, as they are now, pages in the trash aside. Nothing happens to them. Answers 409 while the import is not executed. ${ownOnly}`,
    params: pageImportParamsSchema,
    query: absentEntryListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(absentEntryShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
];
