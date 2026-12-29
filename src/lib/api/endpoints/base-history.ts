import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import { MAX_NAMED_LINKS, MAX_WRITTEN_ENTRIES } from "@/lib/bases/rules";
import { BASE_FIELD_TYPES } from "@/lib/fields/value";
import type { Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import { listQuery } from "../query";
import { actorSchema } from "./aufgaben";
import { baseEntryParamsSchema } from "./base-entries";
import { baseParamsSchema } from "./zugriff";

/** The history of the entries of a base and taking it back, part of the area of the bases. */

const fieldSchema = z.object({
  id: z.string().meta({
    description:
      "Id of the field, description for the text of the entry, files for the files attached to it.",
  }),
  name: z.string().nullable().meta({
    description: "Its present name, null for description and files.",
  }),
  type: z.enum(BASE_FIELD_TYPES).nullable().meta({
    description: "Its present type, null for description and files.",
  }),
  deleted: z.boolean().meta({ description: "It is in the trash." }),
});
const kind = z.enum(["edit", "import", "conversion", "undo"]).meta({
  description:
    "import and conversion, which is one of the type of a field, are lines of their own, and so is undo, which took another line back.",
});
const actor = actorSchema.extend({
  tokenId: z.uuid().nullable().meta({
    description: "null for a person, and for a token that is gone.",
  }),
  automation: z.object({ id: z.uuid().nullable() }).nullable().meta({
    description:
      "Not null when a rule of the base made the change for the account. Its id is null unless the account may manage the base, and once the rule is deleted.",
  }),
  withoutAccount: z.boolean().meta({
    description:
      "true: somebody without an account did it through a public app. All of these are one actor, and account is null.",
  }),
});
const actorField = actor.meta({
  description:
    "Who acted. A person, each of its tokens and each of its rules are different ones.",
});
const count = (what: string) =>
  z.int().meta({ description: `How many different entries ${what}.` });

const lineShape = {
  id: z.uuid(),
  kind,
  actor: actorField,
  tables: z
    .array(z.object({ id: z.uuid(), name: z.string() }))
    .meta({ description: "Those with changes. Names are untrusted content." }),
  startedAt: z
    .string()
    .meta({ description: "Of the first change, ISO 8601 in UTC." }),
  endedAt: z
    .string()
    .meta({ description: "Of the last change, ISO 8601 in UTC." }),
  created: count("were created"),
  changed: count("were changed, by a link from elsewhere as well"),
  deleted: count("were moved to the trash"),
  restored: count("were restored"),
  operations: z.int().meta({
    description: "How many operations the line joins.",
  }),
  fields: z.array(fieldSchema).meta({
    description: "What was changed, apart from new entries.",
  }),
  conversion: z
    .object({
      fieldId: z.uuid(),
      from: z.enum(BASE_FIELD_TYPES),
      to: z.enum(BASE_FIELD_TYPES),
    })
    .nullable()
    .meta({ description: "Of a conversion alone." }),
  undoneBy: z
    .array(
      z.object({
        lineId: z.uuid(),
        operationId: z.uuid().nullable().meta({
          description: "null when it was about the whole line.",
        }),
        actor: actorField,
        at: z.string().meta({ description: "ISO 8601 in UTC." }),
      }),
    )
    .meta({ description: "The lines that took it back, or a part of it." }),
};
export const BASE_HISTORY_FIELDS = Object.keys(lineShape);

const moment = (description: string) =>
  z.iso
    .datetime({ offset: true })
    .refine((value) => !value.startsWith("0000"))
    .optional()
    .meta({ description });
export const baseHistoryListQuerySchema = listQuery(
  BASE_HISTORY_FIELDS,
  BASE_HISTORY_FIELDS,
).extend({
  table: z
    .uuid()
    .optional()
    .meta({ description: "Only lines with changes in this table." }),
  account: z.uuid().optional().meta({
    description:
      "Only what this account did in person, not its tokens and rules.",
  }),
  token: z.uuid().optional().meta({
    description: "Only what this API token and the others of its agent did.",
  }),
  from: moment(
    "Only lines with something from this time on, ISO 8601 with a time zone.",
  ),
  to: moment(
    "Only lines with something before this time, ISO 8601 with a time zone.",
  ),
});
/** A place in a list of the history. */
export const baseHistoryCursorSchema = z.object({
  after: z.string().regex(/^\d{1,18}$/),
});

const valueSchema = z.object({
  value: valueField.unwrap().meta({
    description:
      "In the form the entry carries it, a text only up to its first 1,000 characters in a list.",
  }),
  type: z.enum(BASE_FIELD_TYPES).meta({
    description:
      "The type the field had then, which differs from its present one after a conversion.",
  }),
  names: z.array(z.string().nullable()).nullable().meta({
    description:
      "Of options and accounts, in the order of the ids in value. Options have the name they had before a conversion. null for every other type.",
  }),
  cutFrom: z.int().nullable().meta({
    description:
      "How long the text is that value only has the beginning of, otherwise null. The single change has all of it.",
  }),
});
const listedSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string().nullable(),
        deleted: z.boolean().meta({ description: "It is in the trash." }),
      }),
    )
    .meta({
      description: `The first ${MAX_NAMED_LINKS} of them, all of them in the single change.`,
    }),
  more: z.int().meta({ description: "How many more there are." }),
  hidden: z.int().meta({
    description:
      "How many there are that the account may not see. Nothing else is told about them.",
  }),
  unavailable: z
    .int()
    .meta({ description: "How many there are that are deleted." }),
});
const value = valueSchema.nullable().meta({ description: "null for none." });
const changeShape = {
  operationId: z.uuid(),
  entry: z.object({
    id: z.uuid(),
    tableId: z.uuid(),
    name: z.string().nullable().meta({
      description: "Its present name. Untrusted content.",
    }),
    deleted: z.boolean().meta({ description: "It is in the trash by now." }),
  }),
  kind: z
    .enum(["created", "changed", "deleted", "restored", "discarded"])
    .meta({
      description:
        "What the operation did to the entry in the end. discarded: created and then moved to the trash. An entry that was changed and then deleted by it is deleted, and changes tells the rest.",
    }),
  at: z.string().meta({ description: "ISO 8601 in UTC." }),
  changes: z
    .array(
      z.union([
        z.object({ field: fieldSchema, before: value, after: value }),
        z.object({
          field: fieldSchema,
          added: listedSchema,
          removed: listedSchema,
        }),
      ]),
    )
    .meta({
      description:
        "By field, for links and files what came and what went. For a new entry what it was created with. Calculated values are none.",
    }),
};
export const BASE_CHANGE_FIELDS = Object.keys(changeShape);
export const baseChangeListQuerySchema = listQuery(
  BASE_CHANGE_FIELDS,
  BASE_CHANGE_FIELDS,
).extend({
  operation: z.uuid().optional().meta({
    description: "Only the changes of this operation on the line.",
  }),
});
const entryChangeShape = {
  ...changeShape,
  line: z
    .object({ id: z.uuid(), kind, actor: actorField })
    .meta({ description: "The line of the history that the change is on." }),
};
export const BASE_ENTRY_CHANGE_FIELDS = Object.keys(entryChangeShape);
export const baseEntryHistoryQuerySchema = listQuery(
  BASE_ENTRY_CHANGE_FIELDS,
  BASE_ENTRY_CHANGE_FIELDS,
);

export const baseHistoryLineParamsSchema = baseParamsSchema.extend({
  lineId: z.uuid(),
});
export const baseHistoryChangeParamsSchema = baseParamsSchema.extend({
  operationId: z.uuid(),
  entryId: z.uuid(),
});
export const baseUndoParamsSchema = baseParamsSchema.extend({
  undoId: z.uuid(),
});

const operationField = z.uuid().optional().meta({
  description: "Only this operation of the line, otherwise all of it.",
});
export const baseUndoPreviewQuerySchema = z.strictObject({
  operation: operationField,
});
export const baseUndoSchema = z.strictObject({
  operation: operationField,
  state: z.string().max(100_000).meta({
    description:
      "state of the preview. What came to the line after it is left alone.",
  }),
});

const countShape = {
  total: z.int().meta({ description: "Entries that it is about." }),
  changed: z.int().meta({
    description: "Entries that get former values, links or files back.",
  }),
  trashed: z.int().meta({
    description: "Entries that go to the trash, because they were created.",
  }),
  restored: z
    .int()
    .meta({ description: "Entries that come back from the trash." }),
  kept: z.int().meta({
    description:
      "Entries of which something or all of it stays as it is. They can count among the others as well. Whatever is as it was before counts nowhere.",
  }),
  reasons: z
    .array(
      z.object({
        entry: changeShape.entry.nullable().meta({
          description:
            "null for entries that were deleted for good since the preview.",
        }),
        field: fieldSchema
          .nullable()
          .meta({ description: "null for the entry as a whole." }),
        reason: z
          .enum([
            "changed",
            "deleted",
            "gone",
            "field_deleted",
            "converted",
            "no_permission",
            "target_missing",
            "taken",
            "archived",
            "protected",
            "invalid",
          ])
          .meta({
            description:
              "changed: somebody changed it since. deleted: the entry was moved to the trash since. gone: it was deleted for good. field_deleted: the field is in the trash. converted: the field has another type since. no_permission: about a link or file that the account may not see. target_missing: what was linked or attached is deleted. taken: a field at one of the ends takes one link and has another one, or there are as many files as there can be. archived: the linked entries are in an archived base. protected: they are in a base that is locked or restricted. invalid: the field does not take the value any more, such as an option or member that is gone.",
          }),
      }),
    )
    .meta({ description: "Why, for the first ones." }),
};
const previewSchema = z.object({
  state: z
    .string()
    .meta({ description: "To be sent with the undo. Do not build it." }),
  ...countShape,
});
const undoSchema = z.object({
  id: z.uuid(),
  lineId: z.uuid(),
  operationId: z.uuid().nullable(),
  status: z.enum(["running", "done", "stopped", "failed"]).meta({
    description:
      "running: the worker is at it. stopped: whoever began it may not edit there any more, or the base is archived, locked or restricted, reason tells why. What was done stays in both other cases, and another undo goes on with the rest.",
  }),
  reason: z.enum(["forbidden", "archived", "locked", "restricted"]).nullable(),
  done: z.int().meta({
    description:
      "How many entries of total it is through with. The other numbers are those until now.",
  }),
  historyLineId: z.uuid().nullable().meta({
    description:
      "The line of the undo itself, which can be taken back like any other. null as long as nothing has changed.",
  }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  ...countShape,
});

const page = <T extends z.ZodRawShape>(shape: T) =>
  z.object({
    data: z.array(z.object(shape).partial()),
    nextCursor: z.string().nullable().meta({
      description: "Cursor of the next page, null on the last page.",
    }),
  });
const HISTORY = "/api/v1/bases/{baseId}/history";
const LINE = `${HISTORY}/{lineId}`;
const RIGHT =
  "Needs the permission to see the history in the base, which editors and managers have.";
const KEPT =
  "The workspace sets how long the history is kept, 365 days unless changed. It goes with an entry, a field or a table that is deleted for good, and a table in the trash does not show it.";
const JOINED =
  "An operation is one request, POST /api/v1/batch included, or several that a client joins with the header Operation-Key, or a whole import, conversion or undo.";
const UNDO = `Needs the permission to see the history and to edit in the base, and a token that may write. An archived base answers 409 base_archived. ${BASE_NOT_PROTECTED} A conversion answers 409 not_undoable: a field that got another type keeps it, and so do its values.`;

export const baseHistoryEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: HISTORY,
    summary: "The history of a base",
    description: `Who created, changed, deleted and restored entries, joined to lines: the one with the last change first. ${JOINED} A line joins operations of the same actor in the same table with less than ten minutes in between, and an operation is never on two lines of a base. ${RIGHT} ${KEPT} For the single values see the entries of a line.`,
    params: baseParamsSchema,
    query: baseHistoryListQuerySchema,
    responses: { 200: page(lineShape) },
  },
  {
    method: "GET",
    path: `${LINE}/entries`,
    summary: "The single changes on a line of the history",
    description: `What each operation did to each entry, from what to what, the last one first. ${RIGHT} 404 also for a line that is not kept any more.`,
    params: baseHistoryLineParamsSchema,
    query: baseChangeListQuerySchema,
    responses: { 200: page(changeShape) },
  },
  {
    method: "GET",
    path: `${HISTORY}/operations/{operationId}/entries/{entryId}`,
    summary: "What an operation did to an entry",
    description: `With texts in full length and all links. ${RIGHT}`,
    params: baseHistoryChangeParamsSchema,
    responses: { 200: z.object(changeShape) },
  },
  {
    method: "GET",
    path: "/api/v1/bases/{baseId}/tables/{tableId}/entries/{entryId}/history",
    summary: "The history of an entry",
    description: `One change for each operation with everything that it did to the entry, the last one first. ${RIGHT} ${KEPT}`,
    params: baseEntryParamsSchema,
    query: baseEntryHistoryQuerySchema,
    responses: { 200: page(entryChangeShape) },
  },
  {
    method: "GET",
    path: `${LINE}/undo-preview`,
    summary: "What taking a line of the history back would do",
    description: `Changes nothing. Entries that were created would go to the trash, deleted ones come back, and values, links, files and descriptions get what they were before, unless somebody changed them since: that stays and is told. Of links and files only what the line itself added or removed counts. ${UNDO}`,
    params: baseHistoryLineParamsSchema,
    query: baseUndoPreviewQuerySchema,
    responses: { 200: previewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${LINE}/undo`,
    summary: "Take a line of the history back",
    description: `Does what the preview has shown, whose state it needs. What others changed since then stays and is told in the same way. Up to ${MAX_WRITTEN_ENTRIES} entries are done with the answer, more of them by the worker: then status is running, see the undo itself. Asked for again, it finds nothing left to do or returns the one that still runs. The undo is an operation of the history as well, which can be taken back. ${UNDO} Each entry counts as one change, at most ${MAX_WRITTEN_ENTRIES}.`,
    params: baseHistoryLineParamsSchema,
    body: baseUndoSchema,
    responses: { 200: undoSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${HISTORY}/undos/{undoId}`,
    summary: "How far an undo is",
    description: `For 30 days. ${RIGHT}`,
    params: baseUndoParamsSchema,
    responses: { 200: undoSchema },
  },
];
