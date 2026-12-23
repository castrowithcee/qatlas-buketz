import { z } from "zod";
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_FILES,
  MAX_IMPORT_ITEMS,
  PAGE_IMPORT_CHANGES,
  PAGE_IMPORT_ERRORS,
  PAGE_IMPORT_KINDS,
  PAGE_IMPORT_STATUSES,
  SOURCE_MAX_LENGTH,
  TYPE_MAX_LENGTH,
} from "@/lib/import/pages/rules";
import { PREVIEW_OUTCOMES } from "@/lib/import/rules";
import { CONTENT_MAX_BYTES } from "@/lib/pages/rules";
import { MAX_ENTRY_BYTES, MAX_INPUT_BYTES } from "@/lib/reader/protocol";
import { versionField, type Endpoint } from "../contract";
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
      "uploading: takes an archive or files. reading: they are being read. read: has no preview for its current mapping. previewing: the preview is being made. previewed: the preview is complete. failed: see errorCode. Reading and a preview that make no progress for minutes can be requested again.",
  }),
  errorCode: z.enum(PAGE_IMPORT_ERRORS).nullable().meta({
    description:
      "Why it failed, null otherwise. archive_password, archive_damaged, archive_too_large, archive_unreadable: the archive cannot be read. unsafe_path: a path is absolute, leads out of the collection or is too long. too_many_entries, no_markdown: what the collection holds. content_missing: a content is not in the storage any more. For all of these, upload again into a new import. parent_missing: the page to import under is not in the place any more, and no_page_type: the workspace has no active page type. Correct that and request the preview again. internal: request the same step again.",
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
      "ISO 8601 in UTC. An import that is not executed by then is deleted with everything uploaded. Requesting its next step extends it.",
  }),
};
/** The answer to a write. It is stored for repetitions, so it carries nothing that was uploaded. */
export const pageImportStateSchema = z.object(stateShape);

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
  source: z.string().meta({ description: "As sent. Untrusted content." }),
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
    description:
      "Page type of the pages that name none or one without a counterpart. null, or a type that is not active any more: the first active one of the workspace.",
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
      changedInBuketz: z.int().meta({
        description:
          "Those of the different ones that somebody changed in Buketz since the last import.",
      }),
      openLinks: z.int().meta({
        description: "Links that have no target and stay as text.",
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
          "Pages whose type has no counterpart, which get defaultType.",
      }),
    })
    .nullable()
    .meta({
      description:
        "Totals of the preview, null while there is no complete one for the current mapping.",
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
      description: `Name of the collection, 1 to ${SOURCE_MAX_LENGTH} characters. The same at every import of it into this place, because pages and files are found again by it and their path.`,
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

const typeEntryShape = {
  source: z.string().meta({
    description: "The type as the front matter names it. Untrusted content.",
  }),
  target: z.uuid().nullable().meta({
    description:
      "Id of an active page type of the workspace. null: the pages get defaultType.",
  }),
  decided: z.boolean().meta({
    description:
      "false: nobody decided, the target is the only one of the same name.",
  }),
  pages: z.int().meta({ description: "Number of pages that name it." }),
};
export const PAGE_TYPE_FIELDS = Object.keys(typeEntryShape);
export const pageTypeListQuerySchema = listQuery(
  PAGE_TYPE_FIELDS,
  PAGE_TYPE_FIELDS,
);
/** Of the types and the preview. */
export const pageImportNumberSchema = z.object({ number: z.int().min(1) });

const MAX_DECISIONS = 1000;
export const pageMappingChangeSchema = z.strictObject({
  version: versionField,
  types: z
    .array(
      z.strictObject({
        source: z.string().min(1).max(TYPE_MAX_LENGTH),
        target: typeEntryShape.target,
      }),
    )
    .max(MAX_DECISIONS)
    .optional()
    .meta({
      description: `At most ${MAX_DECISIONS}. Types that are not named stay as they are.`,
    }),
  defaultType: z.uuid().nullable().optional().meta({
    description:
      "Id of an active page type, for pages that name no type or one without a counterpart. null for the first active one.",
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
  sourceType: z.string().nullable().meta({
    description: "The type that the front matter names. Untrusted content.",
  }),
  type: z.uuid().nullable().meta({
    description: "The page type it gets, null for a file.",
  }),
  outcome: z.enum(PREVIEW_OUTCOMES).meta({
    description:
      "new: comes with this import. same: nothing differs. different: see changes. trashed: imported before and in the trash now. invalid: see error and blockedBy, nothing comes and what is there stays.",
  }),
  objectId: z.uuid().nullable().meta({
    description:
      "The page or file of an earlier import, null when there is none.",
  }),
  changedInBuketz: z.boolean().nullable().meta({
    description:
      "Only for a different one: true when somebody changed it in Buketz since the last import, false when only the source did.",
  }),
  changes: z
    .array(
      z.object({
        field: z.enum(PAGE_IMPORT_CHANGES).meta({
          description:
            "title is the name of a file. parent is the page above. content tells of any change of the text or the bytes.",
        }),
        oldValue: z.string().nullable().meta({
          description:
            "In Buketz: a title, or the id of a type or page. null for a content and for the top of the place.",
        }),
        newValue: z.string().nullable().meta({
          description:
            "From the source likewise, null also for a page that comes with this import.",
        }),
        changedInBuketz: z.boolean(),
      }),
    )
    .meta({
      description: "What an overwriting would change, empty for a new one.",
    }),
  openLinks: z
    .array(
      z.object({
        line: z.int().meta({ description: "In the file, from 1." }),
        text: z.string().meta({
          description: "As written, shortened. Untrusted content.",
        }),
        kind: z.enum(["page", "file", "image", "issue"]),
        reason: z.enum(["dead", "ambiguous", "trashed", "invalid"]).meta({
          description:
            "dead: there is no such target. For an issue that is no task from it in the place that the account sees. ambiguous: there are several. trashed: it is in the trash. invalid: the target cannot be taken over.",
        }),
      }),
    )
    .meta({
      description:
        "Links that stay as text, at most the first hundred. One with several places in the page can stand here once.",
    }),
  openLinkCount: z.int(),
  notes: z
    .array(
      z.object({
        code: z.string().meta({
          description:
            "Such as image_as_link, html_as_text, address_removed or unknown_directive. shown_as_code: the whole text stands as one code block.",
        }),
        line: z.int().meta({ description: "In the file, from 1." }),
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
          "Such as markdown_too_large, not_utf8, too_many_blocks, file_too_large or invalid_name.",
      }),
      line: z.int().optional(),
      limit: z.int().optional(),
    })
    .nullable()
    .meta({
      description:
        "Why its content cannot be taken over. The page of a folder comes without content then.",
    }),
  blockedBy: z.enum(["parent_trashed", "parent_missing"]).nullable().meta({
    description:
      "Why a page without an error does not come: the page above is in the trash or does not come either.",
  }),
};
export const PAGE_PREVIEW_CORE_FIELDS = [
  "number",
  "kind",
  "path",
  "parent",
  "title",
  "outcome",
  "changedInBuketz",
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
  finding: z
    .enum(["links", "notes", "error", "changedInBuketz"])
    .optional()
    .meta({
      description:
        "Only those with openLinks, notes or an error, or that somebody changed in Buketz.",
    }),
});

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
    summary: "Discard an import of pages",
    description: `Deletes it with everything uploaded. ${ownOnly}`,
    params: pageImportParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${IMPORT}/archive`,
    summary: "Upload a collection as a ZIP",
    description: `Folders become pages with subpages, README.md or index.md in one becomes its content, and a single folder around everything is left out. At most ${MAX_INPUT_BYTES / MB} MiB and the size limit of the instance for a file, else 413. When it is read, at most ${MAX_IMPORT_ITEMS} entries with ${MAX_IMPORT_BYTES / MB} MiB unpacked count; an entry beyond ${MAX_ENTRY_BYTES / MB} MiB is left out. Another archive takes the place of the one before. ${content} ${ownOnly}`,
    params: pageImportParamsSchema,
    body: "binary",
    responses: { 201: uploadedSchema },
    errors: [409, 413],
  },
  {
    method: "POST",
    path: `${IMPORT}/files`,
    summary: "Upload one file of a collection",
    description: `For a few files, Markdown and what it shows, with their paths. At most ${MAX_IMPORT_FILES} with ${MAX_IMPORT_BYTES / MB} MiB together, and each within the size limit of the instance, else 413; a ZIP takes more. A file whose path is there already takes its place. An absolute path or one that leads upwards answers 400. ${content} ${ownOnly}`,
    params: pageImportParamsSchema,
    query: pageImportFileQuerySchema,
    body: "binary",
    responses: { 201: uploadedSchema },
    errors: [409, 413],
  },
  {
    method: "POST",
    path: `${IMPORT}/reading`,
    summary: "Request the reading of what was uploaded",
    description: `Ends the upload. The tree of pages, their titles, types and links are read in the background; the status of the import tells when that is done. A Markdown file beyond ${CONTENT_MAX_BYTES} bytes or that is not UTF-8 is no error of the import, the preview tells of it. 409 when nothing was uploaded or it was read already. ${ownOnly}`,
    params: pageImportParamsSchema,
    responses: { 200: pageImportStateSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${IMPORT}/mapping`,
    summary: "The page types of an import",
    description: `Every type that the front matter of the pages names, once, with what it is in Buketz. A type goes to the only one of the same name until somebody decides otherwise. defaultType, parentId and keepOriginals are fields of the import. 409 until it was read. ${ownOnly}`,
    params: pageImportParamsSchema,
    query: pageTypeListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(typeEntryShape).partial()),
        ...pageShape,
      }),
    },
    errors: [409],
  },
  {
    method: "PATCH",
    path: `${IMPORT}/mapping`,
    summary: "Set the mapping of an import of pages",
    description: `Changes what is sent, everything else stays. A preview no longer counts afterwards, also one that is being made. 409 until it was read and while it is being executed. ${ownOnly}`,
    params: pageImportParamsSchema,
    body: pageMappingChangeSchema,
    responses: { 200: pageImportStateSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${IMPORT}/preview`,
    summary: "Request the preview of an import of pages",
    description: `The preview is made in the background with the rights of whoever requests it here, and changes no page. The status of the import tells when it is complete. 409 until it was read and while it is being executed. ${ownOnly}`,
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
];
