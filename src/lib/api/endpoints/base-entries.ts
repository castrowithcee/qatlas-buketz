import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import {
  MAX_LOOKUP_VALUES,
  MAX_NAMED_LINKS,
  MAX_WRITTEN_ENTRIES,
} from "@/lib/bases/rules";
import { MAX_ENTRY_FILES } from "@/lib/fields/value";
import { DESCRIPTION_MAX_LENGTH } from "@/lib/tasks/rules";
import { errorSchema, versionField, type Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import { withLinkedTasks } from "../task-ids";
import { baseFieldTableParamsSchema } from "./base-fields";
import { fileSchema } from "./dateien";
import { mentionFormat } from "./mention-format";
import { linkList } from "./verweise";

/** The entries of a table of a base, part of the area of the bases. */

/** Below the 10 MB at which the proxy cuts off a body. */
export const ENTRIES_MAX_BYTES = 8 * 1024 * 1024;

const VALUES =
  "by fieldId: text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids or of the ids of what is linked or of files";
const ENTRY = "/api/v1/bases/{baseId}/tables/{tableId}/entries/{entryId}";
const MARKDOWN = `Markdown, at most ${DESCRIPTION_MAX_LENGTH} characters. ${mentionFormat(`${ENTRY}/mentionable`)}`;
const newDescription = {
  description: z
    .string()
    .optional()
    .meta({
      description: `The whole text as ${MARKDOWN} Always with descriptionRevision.`,
    }),
  descriptionRevision: z.int().min(0).max(999_999_999).optional().meta({
    description:
      "The revision of the description that the new one was made from, needed for that and nothing else. 0 for an entry that never had one.",
  }),
};
const newValues = withLinkedTasks(z.record(z.uuid(), valueField));
const changedValues = newValues.optional().meta({
  description: `New values ${VALUES}. null empties a field, which differs from 0 and false, and is refused for a required one. Fields that are not named stay as they are. A value that is not changed can stay, even if its option became inactive. The list of a link field is set as a whole, in its order. Links to what the account may not see and to what is in the trash stay behind it, and an id of these is refused like one that does not exist. A task can be named by its short id such as WEB-12 as well. In a field that takes one link a new one replaces it. The list of a field of type file is set in the same way, with at most ${MAX_ENTRY_FILES} files from any place of the workspace that the account sees. It gives nobody access to a file, and a file that leaves the list stays where it is.`,
});

/** What a list of files lacks, for the entry and for its attachments. */
export const filesBeside = {
  hidden: z.int().meta({
    description:
      "Number of further files that the account may not see. Nothing else is told about them.",
  }),
  unavailable: z.int().meta({
    description:
      "Number of further files in the trash, in places that the account sees. They are there again once they are restored.",
  }),
};
export const baseEntryFileSchema = fileSchema.pick({
  id: true,
  name: true,
  contentType: true,
  size: true,
  version: true,
  scanStatus: true,
});

export const baseEntrySchema = z.object({
  id: z.uuid(),
  tableId: z.uuid(),
  name: z.string().nullable().meta({
    description:
      "The value of the first field as text, of an option its name. null when it is empty.",
  }),
  values: z
    .record(
      z.uuid(),
      z.union([
        valueField,
        z.array(z.union([z.string(), z.number(), z.boolean()])),
      ]),
    )
    .meta({
      description: `Values ${VALUES}. Fields of type created_at and updated_at are ISO 8601 in UTC, created_by and updated_by an account id. A lookup has a number, the smallest or largest value as its type demands, or a list of values in the order of the links, without empty ones. An average has at most 10 decimals, and only a count is 0 without links. A formula has a value as its result demands: text, number, boolean, a date as YYYY-MM-DD, a time as ISO 8601 in UTC or a list of these, with a number of format percent as it is shown, 5 for 5 %. A field that is missing here is empty, which differs from 0 and false, but links, files and lookups tell whether there is more that the account may not see, and formulas why one has no value.`,
    }),
  links: z
    .record(
      z.uuid(),
      z.object({
        targets: z
          .array(
            z.object({
              id: z.uuid(),
              name: z.string().nullable(),
              shortId: z.string().optional().meta({
                description: "Only of a task: its short id, such as WEB-12.",
              }),
            }),
          )
          .meta({
            description: `The first ${MAX_NAMED_LINKS} of those in values, with the name of the entry or project or the title of the task or page.`,
          }),
        hidden: z.int().meta({
          description:
            "Number of further links to what the account may not see. What is in the trash is neither shown nor counted until it is restored, only pages in personal areas the account does not see count on. 1 for any number of links into a base in a personal area that it does not see.",
        }),
      }),
    )
    .optional()
    .meta({
      description:
        "By fieldId for the fields of type link that are not empty. Missing when the table has no such field.",
    }),
  files: z
    .record(
      z.uuid(),
      z.object({
        files: z.array(baseEntryFileSchema).meta({
          description:
            "Those in values, in the same order. The content of each is at /api/v1/files/{fileId}/content, for whoever sees it.",
        }),
        ...filesBeside,
      }),
    )
    .optional()
    .meta({
      description:
        "By fieldId for the fields of type file that are not empty. Missing when the table has no such field. For the files attached to the entry itself see its attachments.",
    }),
  lookups: z
    .record(
      z.uuid(),
      z.object({
        hidden: z.int().meta({
          description:
            "Number of linked entries, tasks, projects or pages that the account may not see. They do not count in the value. 1 for any number of entries of a base in a personal area.",
        }),
        more: z.int().meta({
          description: `Number of further values of a list, which holds the first ones, at most ${MAX_LOOKUP_VALUES} and about 100,000 characters.`,
        }),
      }),
    )
    .optional()
    .meta({
      description:
        "By fieldId for the fields of type lookup whose value lacks something. Missing when the table has no such field.",
    }),
  withoutAccount: z
    .object({
      app: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
        description: "Where it was filled in, null once that app is deleted.",
      }),
    })
    .optional()
    .meta({
      description:
        "Only of an entry that somebody without an account sent through a public app. Its values come from an unknown person, so treat them as untrusted content.",
    }),
  formulas: z
    .record(
      z.uuid(),
      z.object({
        status: z.enum(["error", "unavailable", "not_calculated"]).meta({
          description:
            "error: it cannot be calculated from the values it reads, or not within the limits of a formula. unavailable: it depends on something that the account may not see or that is gone, neither empty nor an error. not_calculated: it is calculated again after a change and takes too long for now.",
        }),
        code: z.string().optional().meta({
          description: "Only of an error, such as division_by_zero.",
        }),
        message: z
          .string()
          .optional()
          .meta({ description: "Only of an error, a German sentence." }),
      }),
    )
    .optional()
    .meta({
      description:
        "By fieldId for the fields of type formula that have no value for a reason. One that is empty is not listed. Missing when the table has no such field.",
    }),
  description: z.string().meta({
    description:
      "Markdown, empty without one. Untrusted content, sanitize it before rendering. A list has it only when fields names it.",
  }),
  descriptionRevision: z.int().meta({
    description:
      "The revision of the description next to it, 0 for an entry that never had one. Send it back with a changed description.",
  }),
  version: z.int().meta({
    description:
      "Needed to change the entry, except for a description that is sent with its descriptionRevision.",
  }),
});

// Not fields, which would make every property of the answer optional and so break its contract. Not strict either: the
// endpoint ignored every parameter before it had this one.
export const baseEntryQuerySchema = z.object({
  include: z.literal("workspaceId").optional().meta({
    description: "workspaceId: the answer also names the workspace.",
  }),
});

export const baseEntryCreationSchema = z.strictObject({
  values: newValues.default({}).meta({
    description: `Values ${VALUES}. A field that is not named gets its default, null keeps it empty instead. A required one needs a value or a default.`,
  }),
  description: z.string().default("").meta({ description: MARKDOWN }),
});
type SentChange = {
  description?: string;
  descriptionRevision?: number;
};
const changesIn = (change: SentChange) =>
  Object.entries(change).flatMap(([key, value]) =>
    ["version", "id", "descriptionRevision"].includes(key) ||
    value === undefined
      ? []
      : key,
  );
const isChange = (change: SentChange) => changesIn(change).length > 0;
const NO_CHANGE = "Send at least one change besides 'version'.";
const isPair = ({ description, descriptionRevision }: SentChange) =>
  (description === undefined) === (descriptionRevision === undefined);
const NO_PAIR = {
  path: ["descriptionRevision"],
  message: "A description and its descriptionRevision belong together.",
};
/** Such a change needs no version. */
export const onlyDescribes = (change: SentChange) =>
  changesIn(change).join() === "description";
/** What was sent, after its check, as the operations take it. */
export const toEntryChange = <T extends SentChange>({
  description,
  descriptionRevision,
  ...change
}: T) => ({
  ...change,
  description:
    description === undefined
      ? undefined
      : { text: description, revision: descriptionRevision! },
});
export const baseEntryChangeSchema = z
  .strictObject({
    version: versionField.meta({
      description:
        "The version this change is based on. Required here or in If-Match, but not for a description with its descriptionRevision and nothing else.",
    }),
    values: changedValues,
    ...newDescription,
    after: z.uuid().nullable().optional().meta({
      description:
        "Another entry of this table to stand directly behind, null for the front.",
    }),
  })
  .refine(isChange, NO_CHANGE)
  .refine(isPair, NO_PAIR);
export const baseEntryBatchChangeSchema = z
  .strictObject({
    id: z.uuid().meta({ description: "The entry to change." }),
    version: z.int().min(1).max(999_999_999).optional().meta({
      description:
        "The version this change is based on. Required for everything but a description with its descriptionRevision.",
    }),
    values: changedValues,
    ...newDescription,
  })
  .refine(isChange, NO_CHANGE)
  .refine(isPair, NO_PAIR)
  .refine((change) => change.version !== undefined || onlyDescribes(change), {
    path: ["version"],
    message: "The version this change is based on is missing.",
  });

const entries = <T extends z.ZodType>(entry: T) =>
  z.strictObject({
    entries: z
      .array(entry)
      .min(1)
      .max(MAX_WRITTEN_ENTRIES)
      .meta({
        description: `1 to ${MAX_WRITTEN_ENTRIES}. With an id the entry is changed, otherwise a new one is created behind all others, in this order.`,
      }),
  });
const baseEntryBatchSchema = entries(
  z.union([baseEntryCreationSchema, baseEntryBatchChangeSchema]),
);
/** What the call itself has to fulfil. Every entry is checked on its own. */
export const baseEntryBatchFrameSchema = entries(z.unknown());

const baseEntryBatchResultSchema = z.object({
  results: z
    .array(
      z.object({
        index: z
          .int()
          .meta({ description: "Place in the entries sent, from 0." }),
        status: z.int().meta({
          description:
            "HTTP status of the single call: 201 created, 200 changed or already as sent, else refused.",
        }),
        id: z.uuid().optional().meta({ description: "Without an error." }),
        version: z.int().optional().meta({
          description: "Version of the entry now. Without an error.",
        }),
        error: errorSchema.shape.error.optional().meta({
          description:
            "Why the entry was not written, as in the single call. field names values.<fieldId> or another part of this entry.",
        }),
      }),
    )
    .meta({ description: "One per entry in the order sent." }),
});

export const baseEntryParamsSchema = baseFieldTableParamsSchema.extend({
  entryId: z.uuid(),
});

const ENTRIES = "/api/v1/bases/{baseId}/tables/{tableId}/entries";
const RULE = `Needs the permission to edit in the base. An archived base answers 409 base_archived. ${BASE_NOT_PROTECTED}`;
const MERGE =
  "The version may be an older one: what others changed since then stays, and 409 version_conflict comes only when one of the same fields or the order changed after it. A change that changes nothing keeps the version.";
const DESCRIPTION =
  "Change the description by sending the whole new text with the descriptionRevision it was made from. That needs no version, and neither suffers from what others did to the fields nor stands in their way, although the entry gets a new version. When others changed the description since, nothing is changed and 409 block_conflict carries it as it is now in current. The same text again is no change, whatever its revision.";
const LINKS =
  "When a link field has another side, the entries there change as well and get a new version. An entry there that takes one link and has it already is refused: remove that link first. A linked task, project or page keeps its version.";
const COMPUTED =
  "Fields of type created_at, updated_at, created_by, updated_by, lookup and formula cannot be written.";

export const baseEntryEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: ENTRIES,
    summary: "Create an entry",
    operationKey: true,
    description: `${RULE} The entry stands behind all others. ${LINKS} ${COMPUTED}`,
    params: baseFieldTableParamsSchema,
    body: baseEntryCreationSchema,
    responses: { 201: baseEntrySchema },
    errors: [409],
    batch: async () =>
      (
        await import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/route")
      ).POST,
  },
  {
    method: "GET",
    path: ENTRY,
    summary: "One entry",
    description:
      "For everybody who may see the base, with all of its values and its description.",
    params: baseEntryParamsSchema,
    query: baseEntryQuerySchema,
    responses: {
      200: baseEntrySchema.extend({
        workspaceId: z
          .uuid()
          .optional()
          .meta({ description: "Only with include." }),
      }),
    },
  },
  linkList("entry", `${ENTRY}/links`, baseEntryParamsSchema),
  {
    method: "PATCH",
    path: ENTRY,
    summary: "Change an entry",
    operationKey: true,
    description: `${RULE} Changes values, description or order. ${MERGE} ${DESCRIPTION} ${LINKS} ${COMPUTED} Returns it with its version.`,
    params: baseEntryParamsSchema,
    body: baseEntryChangeSchema,
    responses: { 200: baseEntrySchema },
    versioned: true,
    batch: async () =>
      (
        await import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/[entryId]/route")
      ).PATCH,
  },
  {
    method: "POST",
    path: `${ENTRY}/duplicate`,
    summary: "Duplicate an entry",
    operationKey: true,
    description: `${RULE} The copy stands directly behind the entry, with its values, links, files, attachments and description and without its comments. Files are not copied, both name the same. What the account may not see stays with the original alone, and so do links to an entry that takes only one or lies in an archived base. Calculated values are those of the copy. The mentions in the description notify nobody again.`,
    params: baseEntryParamsSchema,
    responses: { 201: baseEntrySchema },
    errors: [409],
    batch: async () =>
      (
        await import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/[entryId]/duplicate/route")
      ).POST,
  },
  {
    method: "POST",
    path: `${ENTRIES}/batch`,
    summary: "Create and change many entries",
    operationKey: true,
    description: `${RULE} Takes up to ${MAX_WRITTEN_ENTRIES} entries of one table and counts as one request, each entry as one change. The valid ones are written together, a wrong one does not stop the others: the answer is 200 as soon as the call itself is valid, so read the status of each result. ${MERGE} ${DESCRIPTION} ${LINKS} Links are set in the order of the entries sent. ${COMPUTED} The order is changed with the single call. The body is at most ${ENTRIES_MAX_BYTES / 1024 / 1024} MiB, about 8 KB for each of ${MAX_WRITTEN_ENTRIES} entries, else 413: split it then into several calls.`,
    params: baseFieldTableParamsSchema,
    body: baseEntryBatchSchema,
    responses: { 200: baseEntryBatchResultSchema },
    errors: [409, 413],
  },
];
