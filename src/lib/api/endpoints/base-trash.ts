import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import { MAX_WRITTEN_ENTRIES } from "@/lib/bases/rules";
import { errorSchema, versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { actorSchema } from "./aufgaben";
import { baseEntryParamsSchema } from "./base-entries";
import {
  baseFieldParamsSchema,
  baseFieldTableParamsSchema,
  dependentFieldSchema,
} from "./base-fields";

const kind = z.enum(["table", "field", "entry", "app"]);
const restorableUntil = z.string().nullable();
const trashedShape = {
  kind,
  id: z.uuid(),
  name: z.string().meta({
    description:
      "Of an entry the value of the first field as text, empty without one. Untrusted content.",
  }),
  table: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    description:
      "The table it was deleted in and comes back to, null for a table and an app.",
  }),
  deletedAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. null unless the account may see the history in the base.",
  }),
  deletedOn: z
    .string()
    .meta({ description: "Date of the deletion in UTC, YYYY-MM-DD." }),
  deletedBy: actorSchema.nullable().meta({
    description: "null like deletedAt.",
  }),
  restorableUntil: restorableUntil.meta({
    description:
      "ISO 8601 in UTC. After that it is deleted for good. Where deletedAt is null, only the day, at 00:00 UTC. null when the workspace keeps its trash without an end.",
  }),
  version: z.int().meta({ description: "Needed to restore it." }),
};
export const trashedSchema = z.object(trashedShape);
export const BASE_TRASH_FIELDS = Object.keys(trashedShape);
export const baseTrashListQuerySchema = listQuery(
  BASE_TRASH_FIELDS,
  BASE_TRASH_FIELDS,
).extend({
  kind: kind.optional().meta({ description: "Only these. All without it." }),
});
export const baseTrashCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  kind,
  id: z.uuid(),
});
export const baseRestorationSchema = z.strictObject({ version: versionField });

const hiddenNumber = z.int().meta({
  description: "How many more there are that the account may not see.",
});
export const shownOnSchema = z.object({
  pageCount: z.int().meta({
    description:
      "Pages that show it and no longer do, until it is restored. Those in personal areas are not counted anywhere here.",
  }),
  pages: z.array(z.object({ id: z.uuid(), title: z.string() })).meta({
    description: "The first 10 that the account sees, by title.",
  }),
  hiddenPageCount: z.int().meta({
    description: "How many of pageCount the account may not see.",
  }),
  publicCount: z.int().meta({
    description:
      "How often it is shown to everybody on a page with a public link. That ends for good and does not come back with a restoration.",
  }),
});
const previewSchema = z.object({
  restorableUntil: restorableUntil.meta({
    description:
      "Until when it could be restored, ISO 8601 in UTC. null when the workspace keeps its trash without an end.",
  }),
  entryCount: z.int().meta({
    description:
      "Entries that go, or that have a value or a link in the field. All those with links into a base in a personal area that the account does not see count as one.",
  }),
  linkCount: z.int().meta({
    description:
      "Links between entries that are gone then. All links into bases in personal areas that the account does not see count as one.",
  }),
  commentCount: z.int().meta({
    description:
      "Comments on the entries that go. They come back with these. Files that entries name stay where they are.",
  }),
  otherSide: dependentFieldSchema.nullable().meta({
    description:
      "Of a link field the field of the other side, which goes along with it, otherwise null.",
  }),
  linkFields: z.array(dependentFieldSchema).meta({
    description: "Link fields that stay and lose these links.",
  }),
  hiddenLinkFields: hiddenNumber,
  dependents: z
    .array(dependentFieldSchema.extend({ type: z.enum(["formula", "lookup"]) }))
    .meta({
      description:
        "Formulas and lookups that read what goes, also over others. Without a table or a field they are unavailable until it is restored, without an entry they result in something else.",
    }),
  hiddenDependents: hiddenNumber,
  views: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        tableId: z.uuid(),
        shared: z.boolean(),
      }),
    )
    .meta({
      description:
        "Saved views that go with the table, or that name the field and apply without it until it is restored.",
    }),
  hiddenViews: z.int().meta({
    description:
      "How many more there are that the account may not see, personal ones of others included.",
  }),
  appCount: z.int().meta({
    description:
      "Apps, published or not, that name what goes. They stay, and show nothing in its place until it is restored. Only those in bases that the account may manage. Always 0 for entries.",
  }),
  ruleCount: z.int().meta({
    description:
      "Rules of the base that rest until the table is restored, or that need the field, itself or through a formula, and are halted without it. 0 for entries.",
  }),
  shownOn: shownOnSchema.nullable().meta({
    description: "Of a table where pages show it, otherwise null.",
  }),
});

const restoredShape = {
  unavailable: z
    .array(
      dependentFieldSchema.extend({
        reason: z.enum(["missing", "unfit"]).meta({
          description:
            "missing: what it leads to or reads is deleted. unfit: what it reads was changed meanwhile so that it no longer fits. Then a formula needs another text, and a lookup has to be created again.",
        }),
      }),
    )
    .meta({ description: "Fields that came back but still do not work." }),
  hiddenUnavailable: hiddenNumber,
  lostLinks: z.int().meta({
    description:
      "Links that did not come back, because the other entry was deleted for good.",
  }),
};
const restoredEntryShape = {
  id: z.uuid(),
  version: z.int().meta({ description: "Needed to change the entry." }),
  takenLinks: z
    .array(
      z.object({
        field: z.object({ id: z.uuid(), name: z.string() }).meta({
          description:
            "The link field of the entry, or that of the other table when only that has one.",
        }),
        kind: z.enum(["entry", "task", "project", "page"]),
        id: z.uuid(),
        name: z.string().nullable(),
        shortId: z.string().nullable().meta({
          description:
            "Of a task its short id, such as WEB-12. null for others.",
        }),
      }),
    )
    .meta({
      description:
        "Links that did not come back, because a field at one of the ends takes one link and has another one by now, which stays.",
    }),
  hiddenTakenLinks: hiddenNumber.meta({
    description:
      "How many more there are that the account may not see. All of one field into a base in a personal area count as one.",
  }),
  waitingLinks: z.int().meta({
    description:
      "Links whose other entry is in the trash. They come back with that one.",
  }),
  lostLinks: restoredShape.lostLinks,
};

const list = <T extends z.ZodType>(entry: T) =>
  z.array(entry).min(1).max(MAX_WRITTEN_ENTRIES);
export const baseEntryListSchema = z.strictObject({
  entries: list(
    z.strictObject({
      id: z.uuid(),
      version: z.int().min(1).max(999_999_999).meta({
        description: "The version this is based on.",
      }),
    }),
  ).meta({ description: `1 to ${MAX_WRITTEN_ENTRIES} entries of the table.` }),
});
export const baseEntryIdListSchema = z.strictObject({
  ids: list(z.uuid()).meta({
    description: `1 to ${MAX_WRITTEN_ENTRIES} entries of the table. Unknown ones do not count.`,
  }),
});
const resultsSchema = <T extends z.ZodRawShape>(shape: T) =>
  z.object({
    results: z
      .array(
        z.object({
          index: z
            .int()
            .meta({ description: "Place in the entries sent, from 0." }),
          status: z.int().meta({
            description: "HTTP status of the single call, 200 when it worked.",
          }),
          ...z.object(shape).partial().shape,
          error: errorSchema.shape.error.optional().meta({
            description: "Why it did not work, as in the single call.",
          }),
        }),
      )
      .meta({ description: "One per entry in the order sent." }),
  });

const TABLE = "/api/v1/bases/{baseId}/tables/{tableId}";
const FIELD = `${TABLE}/fields/{fieldId}`;
const ENTRIES = `${TABLE}/entries`;
const ENTRY = `${ENTRIES}/{entryId}`;
const RULE = {
  table: `Needs the permission to manage the base. An archived base answers 409 base_archived. ${BASE_NOT_PROTECTED}`,
  field: `Needs the permission to manage the base, of a link field with another side also the base of that. An archived one answers 409 base_archived. ${BASE_NOT_PROTECTED}`,
  entry: `Needs the permission to edit in the base. An archived base answers 409 base_archived. ${BASE_NOT_PROTECTED}`,
};
const TRASH =
  "Needs the version in If-Match. Until restorableUntil it can be restored, meanwhile only the trash shows it.";
const PREVIEW = "Changes nothing, and is refused like the deletion.";
const RESTORE =
  "404 for one that is not in the trash, not any more, or whose table is in the trash itself.";
const MANY = `Takes up to ${MAX_WRITTEN_ENTRIES} entries of one table and counts as one request, each entry as one change. A wrong one does not stop the others: the answer is 200 as soon as the call itself is valid, so read the status of each result.`;

export const baseTrashEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/bases/{baseId}/trash",
    summary: "The deleted tables, fields, entries and apps of a base",
    description:
      "Needs the permission to edit in the base, and apps are only listed for whoever may manage it. The last deleted one comes first. What was deleted in a table that is in the trash itself is listed again once that is restored. The workspace sets how long one stays, 30 days unless changed.",
    params: baseFieldTableParamsSchema.pick({ baseId: true }),
    query: baseTrashListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(trashedSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "DELETE",
    path: TABLE,
    right: "delete",
    summary: "Move a table to the trash",
    description: `${RULE.table} Its fields, entries and saved views go along. A link field of another table that leads to it stays without links, and formulas and lookups that read it are unavailable. ${TRASH}`,
    params: baseFieldTableParamsSchema,
    responses: { 200: trashedSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${TABLE}/deletion-preview`,
    summary: "What deleting a table would change",
    description: `${RULE.table} ${PREVIEW}`,
    params: baseFieldTableParamsSchema,
    responses: { 200: previewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${TABLE}/restore`,
    summary: "Restore a table from the trash",
    description: `${RULE.table} It comes back with everything as it was, where it stood. What had been deleted in it before stays in the trash. ${RESTORE}`,
    params: baseFieldTableParamsSchema,
    body: baseRestorationSchema,
    responses: {
      200: z.object({
        id: z.uuid(),
        name: z.string(),
        version: z.int().meta({ description: "Needed to change the table." }),
        ...restoredShape,
      }),
    },
    versioned: true,
  },
  {
    method: "DELETE",
    path: FIELD,
    right: "delete",
    summary: "Move a field to the trash",
    description: `${RULE.field} Its values go along, and with a link field that of the other side. Formulas and lookups that read it stay and are unavailable. The first field names the entries and answers 409 name_field: put another one in front first. ${TRASH}`,
    params: baseFieldParamsSchema,
    responses: { 200: trashedSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${FIELD}/deletion-preview`,
    summary: "What deleting a field would change",
    description: `${RULE.field} ${PREVIEW}`,
    params: baseFieldParamsSchema,
    responses: { 200: previewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${FIELD}/restore`,
    summary: "Restore a field from the trash",
    description: `${RULE.field} It comes back with its values, where it stood, and a link field together with that of the other side. Another field may have the same name by now. ${RESTORE}`,
    params: baseFieldParamsSchema,
    body: baseRestorationSchema,
    responses: {
      200: z.object({
        id: z.uuid(),
        version: z.int().meta({ description: "Needed to change the field." }),
        ...restoredShape,
      }),
    },
    versioned: true,
  },
  {
    method: "DELETE",
    path: ENTRY,
    right: "delete",
    summary: "Move an entry to the trash",
    operationKey: true,
    description: `${RULE.entry} Its comments go along, the files that it names stay where they are. At the entries that it is linked with, these links are gone meanwhile. Needs the current version, an older one answers 409 version_conflict. ${TRASH}`,
    params: baseEntryParamsSchema,
    responses: { 200: trashedSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${ENTRY}/restore`,
    summary: "Restore an entry from the trash",
    operationKey: true,
    description: `${RULE.entry} It comes back with its values, links, comments and files, where it stood. A file that was deleted meanwhile counts as unavailable. What was linked meanwhile stays as it is. ${RESTORE}`,
    params: baseEntryParamsSchema,
    body: baseRestorationSchema,
    responses: { 200: z.object(restoredEntryShape) },
    versioned: true,
  },
  {
    method: "POST",
    path: `${ENTRIES}/delete`,
    right: "delete",
    summary: "Move many entries to the trash",
    operationKey: true,
    description: `${RULE.entry} ${MANY}`,
    params: baseFieldTableParamsSchema,
    body: baseEntryListSchema,
    responses: {
      200: resultsSchema({
        id: z.uuid(),
        version: trashedShape.version,
      }),
    },
    errors: [409],
  },
  {
    method: "POST",
    path: `${ENTRIES}/delete/preview`,
    summary: "What deleting entries would change",
    description: `${RULE.entry} ${PREVIEW} 404 when none of them is in the table.`,
    params: baseFieldTableParamsSchema,
    body: baseEntryIdListSchema,
    responses: { 200: previewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${ENTRIES}/restore`,
    summary: "Restore many entries from the trash",
    operationKey: true,
    description: `${RULE.entry} ${MANY}`,
    params: baseFieldTableParamsSchema,
    body: baseEntryListSchema,
    responses: { 200: resultsSchema(restoredEntryShape) },
    errors: [409],
  },
];
